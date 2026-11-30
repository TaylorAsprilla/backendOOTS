import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CaseStatus } from '../common/enums';
import {
  NotificationEntityType,
  NotificationType,
} from '../notifications/notification.enums';
import { NotificationsService } from '../notifications/notifications.service';
import { Case } from '../participants/entities/case.entity';
import { INACTIVE_DAYS, addDays } from './my-work.service';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/**
 * Recordatorios automáticos en la campana de notificaciones:
 * - cita de seguimiento de hoy o de mañana → al responsable del caso;
 * - casos abiertos sin nota en INACTIVE_DAYS días → un aviso semanal por profesional.
 *
 * Se revisa cada hora con un temporizador propio (sin dependencias nuevas).
 * Es seguro repetirlo y ejecutarlo en varias instancias: el índice único
 * (usuario, evento) de `notifications` descarta los duplicados.
 *
 * Variables: REMINDERS_ENABLED=false lo desactiva; REMINDERS_UTC_OFFSET_HOURS
 * (por defecto -5) define qué día es "hoy".
 */
@Injectable()
export class RemindersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RemindersService.name);
  private timer?: NodeJS.Timeout;
  private first?: NodeJS.Timeout;

  constructor(
    private readonly dataSource: DataSource,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    if (
      process.env.REMINDERS_ENABLED === 'false' ||
      process.env.NODE_ENV === 'test'
    ) {
      return;
    }
    const tick = () => void this.run();
    this.first = setTimeout(tick, 60_000);
    this.timer = setInterval(tick, HOUR_MS);
    this.first.unref();
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  /** Fecha local (YYYY-MM-DD) según el desfase configurado. */
  today(now = new Date()): string {
    const offset = Number(process.env.REMINDERS_UTC_OFFSET_HOURS ?? -5);
    const hours = Number.isFinite(offset) ? offset : -5;
    return new Date(now.getTime() + hours * HOUR_MS).toISOString().slice(0, 10);
  }

  /** Nunca lanza: un fallo aquí no debe afectar a la aplicación. */
  async run(now = new Date()): Promise<void> {
    try {
      const today = this.today(now);
      await this.remindAppointments(today);
      await this.remindInactiveCases(today);
    } catch (error) {
      this.logger.error(
        `No se pudieron generar los recordatorios: ${
          error instanceof Error ? error.message : 'error desconocido'
        }`,
      );
    }
  }

  private async remindAppointments(today: string): Promise<void> {
    const tomorrow = addDays(today, 1);
    const rows = await this.dataSource
      .getRepository(Case)
      .createQueryBuilder('c')
      .innerJoin('c.participant', 'p')
      .innerJoin('c.followUpPlans', 'fp')
      .where('c.status <> :closed', { closed: CaseStatus.CLOSED })
      .andWhere('fp.appointmentDate IN (:...days)', { days: [today, tomorrow] })
      .select('fp.id', 'planId')
      .addSelect("DATE_FORMAT(fp.appointmentDate, '%Y-%m-%d')", 'date')
      .addSelect('fp.appointmentTime', 'time')
      .addSelect('c.id', 'caseId')
      .addSelect('COALESCE(c.assignedToId, c.createdById)', 'userId')
      .addSelect('p.firstName', 'firstName')
      .addSelect('p.firstLastName', 'firstLastName')
      .getRawMany<Record<string, unknown>>();

    for (const row of rows) {
      const date = row.date as string;
      const when = date === today ? 'hoy' : 'mañana';
      const time = row.time ? ` a las ${String(row.time).slice(0, 5)}` : '';
      const name = [row.firstName, row.firstLastName].filter(Boolean).join(' ');
      await this.notifications.notify({
        recipientIds: [Number(row.userId)],
        type: NotificationType.CASE,
        title: `Cita de seguimiento ${when}`,
        message: `Tienes una cita con ${name} ${when}${time}.`,
        entityType: NotificationEntityType.CASE,
        entityId: Number(row.caseId),
        actionUrl: `/cases/detail/${Number(row.caseId)}`,
        // Un aviso por cita y día: el de mañana y el de hoy son distintos
        eventKey: `appointment:${Number(row.planId)}:${date}:${when}`,
      });
    }
  }

  private async remindInactiveCases(today: string): Promise<void> {
    const cutoff = new Date(
      new Date(`${today}T00:00:00Z`).getTime() - INACTIVE_DAYS * DAY_MS,
    );
    const rows = await this.dataSource
      .getRepository(Case)
      .createQueryBuilder('c')
      .leftJoin('c.progressNotes', 'pn')
      .where('c.status <> :closed', { closed: CaseStatus.CLOSED })
      .select('c.id', 'caseId')
      .addSelect('COALESCE(c.assignedToId, c.createdById)', 'userId')
      .addSelect('COALESCE(MAX(pn.createdAt), c.createdAt)', 'lastActivity')
      .groupBy('c.id')
      .having('lastActivity < :cutoff', { cutoff })
      .getRawMany<{ caseId: number; userId: number | null }>();

    const perUser = new Map<number, number>();
    for (const row of rows) {
      const userId = Number(row.userId);
      if (userId > 0) perUser.set(userId, (perUser.get(userId) ?? 0) + 1);
    }

    const week = this.weekKey(today);
    for (const [userId, count] of perUser) {
      await this.notifications.notify({
        recipientIds: [userId],
        type: NotificationType.CASE,
        title: 'Casos sin nota de progreso reciente',
        message:
          count === 1
            ? `Tienes 1 caso abierto sin nota en los últimos ${INACTIVE_DAYS} días.`
            : `Tienes ${count} casos abiertos sin nota en los últimos ${INACTIVE_DAYS} días.`,
        actionUrl: '/dashboard',
        eventKey: `inactive:${week}`,
      });
    }
  }

  /** Lunes de la semana (YYYY-MM-DD): un aviso de inactividad por semana. */
  weekKey(day: string): string {
    const date = new Date(`${day}T00:00:00Z`);
    const sinceMonday = (date.getUTCDay() + 6) % 7;
    return addDays(day, -sinceMonday);
  }
}
