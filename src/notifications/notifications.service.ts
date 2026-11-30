import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { UserStatus } from '../common/enums';
import { Role } from '../common/enums/role.enum';
import { User } from '../users/entities/user.entity';
import { ListNotificationsDto } from './dto/list-notifications.dto';
import { Notification } from './notification.entity';
import {
  NotificationEntityType,
  NotificationReadFilter,
  NotificationType,
} from './notification.enums';

export interface NotifyInput {
  /** Destinatarios; se descartan repetidos, vacíos y el autor de la acción. */
  recipientIds: Array<number | null | undefined>;
  /** Quien ejecutó la acción: nunca se notifica a sí mismo. */
  actorId?: number | null;
  type: NotificationType;
  title: string;
  message: string;
  entityType?: NotificationEntityType;
  entityId?: number;
  actionUrl?: string;
  /** Identifica el evento; junto con el destinatario evita duplicados. */
  eventKey: string;
}

/**
 * Centro de notificaciones. Los demás módulos solo llaman a `notify()` /
 * `findApproverIds()`: ninguno lanza errores, así que un fallo al notificar
 * no afecta la operación principal.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @InjectRepository(Notification)
    private readonly notifications: Repository<Notification>,
    @InjectRepository(User) private readonly users: Repository<User>,
  ) {}

  // ───────────────────────── Generación (uso interno) ─────────────────────────

  /** Crea una notificación por destinatario. No lanza errores. */
  async notify(input: NotifyInput): Promise<void> {
    try {
      const recipients = [
        ...new Set(
          input.recipientIds
            .map((id) => (id == null ? NaN : Number(id)))
            .filter((id) => Number.isInteger(id) && id > 0),
        ),
      ].filter((id) => id !== Number(input.actorId));
      if (recipients.length === 0) return;

      await this.notifications
        .createQueryBuilder()
        .insert()
        .into(Notification)
        .values(
          recipients.map((userId) => ({
            userId,
            type: input.type,
            title: input.title.slice(0, 150),
            message: input.message.slice(0, 500),
            entityType: input.entityType ?? null,
            entityId: input.entityId ?? null,
            actionUrl: input.actionUrl ?? null,
            eventKey: input.eventKey.slice(0, 120),
          })),
        )
        // El índice único (usuario, evento) descarta los duplicados sin error
        .orIgnore()
        .execute();
    } catch (error) {
      this.logger.error(
        `No se pudo crear la notificación "${input.eventKey}": ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }
  }

  /**
   * Quienes pueden aprobar transferencias: SUPERVISOR y ADMIN (todos los países)
   * y ADMIN_COUNTRY solo del país del caso. Misma regla que el endpoint de aprobación.
   */
  async findApproverIds(countryId?: number | null): Promise<number[]> {
    try {
      const rows = await this.users
        .createQueryBuilder('user')
        .leftJoin('user.role', 'role')
        .select('user.id', 'id')
        .where('user.status = :status', { status: UserStatus.ACTIVE })
        .andWhere(
          '(role.name IN (:...globalRoles) OR (role.name = :countryRole AND user.countryId = :countryId))',
          {
            globalRoles: [Role.ADMIN, Role.SUPERVISOR],
            countryRole: Role.ADMIN_COUNTRY,
            countryId: countryId ?? -1,
          },
        )
        .getRawMany<{ id: number }>();
      return rows.map((row) => Number(row.id));
    } catch (error) {
      this.logger.error(
        `No se pudieron identificar los aprobadores: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
      return [];
    }
  }

  // ───────────────── Consulta (siempre limitada al usuario del JWT) ─────────────────

  async list(userId: number, query: ListNotificationsDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const qb = this.notifications
      .createQueryBuilder('n')
      .where('n.userId = :userId', { userId })
      .andWhere('n.dismissedAt IS NULL')
      .orderBy('n.createdAt', 'DESC')
      .addOrderBy('n.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);

    if (query.status === NotificationReadFilter.UNREAD) {
      qb.andWhere('n.isRead = false');
    } else if (query.status === NotificationReadFilter.READ) {
      qb.andWhere('n.isRead = true');
    }
    if (query.type) qb.andWhere('n.type = :type', { type: query.type });
    if (query.from) {
      qb.andWhere('n.createdAt >= :from', { from: new Date(query.from) });
    }
    if (query.to) {
      qb.andWhere('n.createdAt <= :to', { to: new Date(query.to) });
    }

    const [items, total] = await qb.getManyAndCount();
    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async unreadCount(userId: number): Promise<{ count: number }> {
    const count = await this.notifications.count({
      where: { userId, isRead: false, dismissedAt: IsNull() },
    });
    return { count };
  }

  /** Solo se puede marcar una notificación propia; la de otro usuario se trata como inexistente. */
  async markAsRead(userId: number, id: number): Promise<Notification> {
    const notification = await this.findOwned(userId, id);
    if (!notification.isRead) {
      notification.isRead = true;
      notification.readAt = new Date();
      await this.notifications.save(notification);
    }
    return notification;
  }

  async markAllAsRead(userId: number): Promise<{ updated: number }> {
    const result = await this.notifications.update(
      { userId, isRead: false, dismissedAt: IsNull() },
      { isRead: true, readAt: new Date() },
    );
    return { updated: result.affected ?? 0 };
  }

  /** Oculta la notificación (el registro se conserva). */
  async dismiss(userId: number, id: number): Promise<void> {
    const notification = await this.findOwned(userId, id);
    notification.dismissedAt = new Date();
    if (!notification.isRead) {
      notification.isRead = true;
      notification.readAt = notification.dismissedAt;
    }
    await this.notifications.save(notification);
  }

  private async findOwned(userId: number, id: number): Promise<Notification> {
    const notification = await this.notifications.findOne({
      where: { id, userId, dismissedAt: IsNull() },
    });
    if (!notification) {
      throw new NotFoundException('Notificación no encontrada');
    }
    return notification;
  }
}
