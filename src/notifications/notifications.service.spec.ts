import { NotFoundException } from '@nestjs/common';
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { NotificationsController } from './notifications.controller';
import { ListNotificationsDto } from './dto/list-notifications.dto';
import {
  NotificationEntityType,
  NotificationReadFilter,
  NotificationType,
} from './notification.enums';
import { NotificationsService } from './notifications.service';

function makeService() {
  const insertBuilder = {
    insert: jest.fn().mockReturnThis(),
    into: jest.fn().mockReturnThis(),
    values: jest.fn().mockReturnThis(),
    orIgnore: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue(undefined),
  };
  const listBuilder = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([[{ id: 1 }], 45]),
  };
  const repo = {
    createQueryBuilder: jest
      .fn()
      .mockImplementation((alias?: string) =>
        alias ? listBuilder : insertBuilder,
      ),
    count: jest.fn().mockResolvedValue(3),
    findOne: jest.fn(),
    save: jest.fn().mockImplementation((n) => Promise.resolve(n)),
    update: jest.fn().mockResolvedValue({ affected: 4 }),
  };
  const approverBuilder = {
    leftJoin: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getRawMany: jest.fn().mockResolvedValue([{ id: '5' }, { id: 6 }]),
  };
  const users = {
    createQueryBuilder: jest.fn().mockReturnValue(approverBuilder),
  };
  const service = new NotificationsService(repo as never, users as never);
  return { service, repo, insertBuilder, listBuilder, approverBuilder };
}

const base = {
  type: NotificationType.CASE,
  title: 'Título',
  message: 'Mensaje',
  eventKey: 'evento:1',
};

describe('NotificationsService - generación', () => {
  it('crea una notificación por destinatario, sin repetidos ni vacíos', async () => {
    const { service, insertBuilder } = makeService();
    await service.notify({ ...base, recipientIds: [3, 3, null, undefined, 8] });
    const rows = insertBuilder.values.mock.calls[0][0] as Array<{
      userId: number;
      eventKey: string;
    }>;
    expect(rows.map((r) => r.userId)).toEqual([3, 8]);
    expect(rows.every((r) => r.eventKey === 'evento:1')).toBe(true);
  });

  it('nunca notifica a quien ejecutó la acción', async () => {
    const { service, insertBuilder } = makeService();
    await service.notify({ ...base, recipientIds: [3, 8], actorId: 3 });
    const rows = insertBuilder.values.mock.calls[0][0] as Array<{
      userId: number;
    }>;
    expect(rows.map((r) => r.userId)).toEqual([8]);

    insertBuilder.values.mockClear();
    await service.notify({ ...base, recipientIds: [3], actorId: 3 });
    expect(insertBuilder.values).not.toHaveBeenCalled();
  });

  it('evita duplicados: el mismo evento y destinatario se ignora (INSERT IGNORE)', async () => {
    const { service, insertBuilder } = makeService();
    await service.notify({ ...base, recipientIds: [3] });
    expect(insertBuilder.orIgnore).toHaveBeenCalled();
  });

  it('un error al guardar no se propaga a la operación principal', async () => {
    const { service, insertBuilder } = makeService();
    insertBuilder.execute.mockRejectedValueOnce(new Error('db caída'));
    await expect(
      service.notify({ ...base, recipientIds: [3] }),
    ).resolves.toBeUndefined();
  });

  it('no incluye datos fuera de los campos definidos y recorta los textos', async () => {
    const { service, insertBuilder } = makeService();
    await service.notify({
      ...base,
      title: 'x'.repeat(400),
      message: 'y'.repeat(900),
      recipientIds: [3],
      entityType: NotificationEntityType.CASE,
      entityId: 9,
      actionUrl: '/cases/detail/9',
    });
    const row = insertBuilder.values.mock.calls[0][0][0];
    expect(row.title).toHaveLength(150);
    expect(row.message).toHaveLength(500);
    expect(row.actionUrl).toBe('/cases/detail/9');
  });

  it('identifica a los aprobadores y tolera errores', async () => {
    const { service, approverBuilder } = makeService();
    await expect(service.findApproverIds(2)).resolves.toEqual([5, 6]);
    expect(approverBuilder.andWhere.mock.calls[0][1]).toMatchObject({
      countryId: 2,
    });
    approverBuilder.getRawMany.mockRejectedValueOnce(new Error('x'));
    await expect(service.findApproverIds(2)).resolves.toEqual([]);
  });
});

describe('NotificationsService - consulta y lectura (aislamiento por usuario)', () => {
  it('lista solo las del usuario, paginadas y de la más reciente a la más antigua', async () => {
    const { service, listBuilder } = makeService();
    const result = await service.list(7, { page: 2, limit: 20 });
    expect(listBuilder.where).toHaveBeenCalledWith('n.userId = :userId', {
      userId: 7,
    });
    expect(listBuilder.orderBy).toHaveBeenCalledWith('n.createdAt', 'DESC');
    expect(listBuilder.skip).toHaveBeenCalledWith(20);
    expect(listBuilder.take).toHaveBeenCalledWith(20);
    expect(result).toMatchObject({
      total: 45,
      page: 2,
      limit: 20,
      totalPages: 3,
    });
  });

  it('aplica filtros de estado, categoría y fechas', async () => {
    const { service, listBuilder } = makeService();
    await service.list(7, {
      status: NotificationReadFilter.UNREAD,
      type: NotificationType.TRANSFER,
      from: '2026-01-01T00:00:00Z',
      to: '2026-02-01T00:00:00Z',
    });
    const clauses = listBuilder.andWhere.mock.calls.map((c) => c[0]);
    expect(clauses).toEqual(
      expect.arrayContaining([
        'n.isRead = false',
        'n.type = :type',
        'n.createdAt >= :from',
        'n.createdAt <= :to',
      ]),
    );
  });

  it('cuenta las no leídas del usuario autenticado', async () => {
    const { service, repo } = makeService();
    await expect(service.unreadCount(7)).resolves.toEqual({ count: 3 });
    expect(repo.count.mock.calls[0][0].where).toMatchObject({
      userId: 7,
      isRead: false,
    });
  });

  it('marca como leída una notificación propia', async () => {
    const { service, repo } = makeService();
    repo.findOne.mockResolvedValue({ id: 1, userId: 7, isRead: false });
    const result = await service.markAsRead(7, 1);
    expect(result.isRead).toBe(true);
    expect(result.readAt).toBeInstanceOf(Date);
    expect(repo.findOne.mock.calls[0][0].where).toMatchObject({
      id: 1,
      userId: 7,
    });
  });

  it('rechaza (404) leer, marcar u ocultar la notificación de otro usuario', async () => {
    const { service, repo } = makeService();
    repo.findOne.mockResolvedValue(null); // la consulta incluye userId: no la encuentra
    await expect(service.markAsRead(8, 1)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.dismiss(8, 1)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('marcar todas como leídas solo afecta al usuario autenticado', async () => {
    const { service, repo } = makeService();
    await expect(service.markAllAsRead(7)).resolves.toEqual({ updated: 4 });
    expect(repo.update.mock.calls[0][0]).toMatchObject({
      userId: 7,
      isRead: false,
    });
  });

  it('ocultar conserva el registro (no lo borra)', async () => {
    const { service, repo } = makeService();
    const row = { id: 1, userId: 7, isRead: false } as Record<string, unknown>;
    repo.findOne.mockResolvedValue(row);
    await service.dismiss(7, 1);
    expect(row.dismissedAt).toBeInstanceOf(Date);
    expect(repo.save).toHaveBeenCalledWith(row);
  });
});

describe('NotificationsController', () => {
  it('toma siempre el usuario del JWT, nunca de la petición', async () => {
    const service = {
      list: jest.fn().mockResolvedValue({}),
      unreadCount: jest.fn(),
      markAsRead: jest.fn(),
      markAllAsRead: jest.fn(),
      dismiss: jest.fn(),
    };
    const controller = new NotificationsController(service as never);
    const user = { id: 11 } as never;
    controller.list(user, { page: 1 } as never);
    controller.unreadCount(user);
    controller.markAllAsRead(user);
    await controller.markAsRead(user, 5);
    await controller.dismiss(user, 5);
    expect(service.list).toHaveBeenCalledWith(11, { page: 1 });
    expect(service.unreadCount).toHaveBeenCalledWith(11);
    expect(service.markAllAsRead).toHaveBeenCalledWith(11);
    expect(service.markAsRead).toHaveBeenCalledWith(11, 5);
    expect(service.dismiss).toHaveBeenCalledWith(11, 5);
  });
});

describe('ListNotificationsDto', () => {
  const check = async (plain: Record<string, unknown>) =>
    validate(plainToInstance(ListNotificationsDto, plain));

  it('acepta parámetros válidos y limita el tamaño de página', async () => {
    expect(
      await check({ page: '2', limit: '20', status: 'unread' }),
    ).toHaveLength(0);
    expect(await check({ limit: '500' })).not.toHaveLength(0);
    expect(await check({ page: '0' })).not.toHaveLength(0);
  });

  it('rechaza categorías, estados y fechas inválidos', async () => {
    expect(await check({ type: 'OTRA' })).not.toHaveLength(0);
    expect(await check({ status: 'todos' })).not.toHaveLength(0);
    expect(await check({ from: 'ayer' })).not.toHaveLength(0);
  });
});
