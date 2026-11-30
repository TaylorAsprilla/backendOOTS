import { CaseStatus, CaseType } from '../common/enums';
import { CasesService } from './cases.service';
import {
  NotificationEntityType,
  NotificationType,
} from '../notifications/notification.enums';

/**
 * Eventos de notificación del flujo de casos. La operación principal se
 * simula (métodos *Internal); aquí se verifica a quién y cuándo se avisa.
 */
function setup() {
  const notifications = {
    notify: jest.fn().mockResolvedValue(undefined),
    findApproverIds: jest.fn().mockResolvedValue([20, 21]),
  };
  const caseRow = {
    id: 9,
    caseNumber: 'CASE-0009',
    caseType: CaseType.ACTIVE_CASE,
    participant: { countryId: 2 },
  };
  const caseRepository = { findOne: jest.fn().mockResolvedValue(caseRow) };
  const progressRepo = { count: jest.fn() };
  const dataSource = { getRepository: jest.fn().mockReturnValue(progressRepo) };
  const service = new CasesService(
    caseRepository as never,
    {} as never,
    dataSource as never,
    {} as never,
    notifications as never,
  );
  const internals = service as unknown as Record<string, jest.Mock>;
  return { service, notifications, internals, progressRepo, caseRepository };
}

describe('CasesService - notificaciones', () => {
  it('al solicitar una transferencia avisa al profesional que tiene el caso (no a quien la solicita)', async () => {
    const { service, notifications, internals } = setup();
    internals.transferCaseInternal = jest
      .fn()
      .mockResolvedValue({ id: 5, fromUserId: 3, toUserId: 4 });
    await service.transferCase(9, {} as never, 1);
    const call = notifications.notify.mock.calls[0][0];
    expect(call.recipientIds).toEqual([3]);
    expect(call.actorId).toBe(1);
    expect(call.type).toBe(NotificationType.TRANSFER);
    expect(call.actionUrl).toBe('/cases/transfer-reports');
    expect(call.eventKey).toBe('transfer:5:requested');
    // Sin datos personales: solo el número del caso
    expect(call.message).toContain('CASE-0009');
  });

  it('al entregar el informe avisa a los aprobadores del país del caso', async () => {
    const { service, notifications, internals } = setup();
    internals.submitTransferReportInternal = jest
      .fn()
      .mockResolvedValue({ id: 5 });
    await service.submitTransferReport(9, 5, {} as never, { id: 3 } as never);
    expect(notifications.findApproverIds).toHaveBeenCalledWith(2);
    const call = notifications.notify.mock.calls[0][0];
    expect(call.recipientIds).toEqual([20, 21]);
    expect(call.actorId).toBe(3);
    expect(call.actionUrl).toBe('/cases/transfer-approvals');
  });

  it('al aprobar avisa al nuevo responsable y al equipo que participó', async () => {
    const { service, notifications, internals } = setup();
    internals.approveTransferInternal = jest.fn().mockResolvedValue({
      id: 5,
      toUserId: 4,
      fromUserId: 3,
      reportedById: 3,
      transferredById: 1,
    });
    await service.approveTransfer(9, 5, { id: 30 } as never);
    const [assigned, approved] = notifications.notify.mock.calls.map(
      (c) => c[0],
    );
    expect(assigned.recipientIds).toEqual([4]);
    expect(assigned.entityType).toBe(NotificationEntityType.CASE);
    expect(assigned.actionUrl).toBe('/cases/detail/9');
    expect(approved.recipientIds).toEqual([3, 3, 1]);
    expect(approved.actorId).toBe(30);
  });

  it('al rechazar avisa a quien elaboró y a quien solicitó', async () => {
    const { service, notifications, internals } = setup();
    internals.rejectTransferInternal = jest.fn().mockResolvedValue({
      id: 5,
      fromUserId: 3,
      reportedById: 3,
      transferredById: 1,
    });
    await service.rejectTransfer(9, 5, { id: 30 } as never, 'motivo');
    const call = notifications.notify.mock.calls[0][0];
    expect(call.eventKey).toBe('transfer:5:rejected');
    expect(call.recipientIds).toEqual([3, 3, 1]);
  });

  it('avisa al responsable cuando otra persona cambia el estado o cierra el caso', async () => {
    const { service, notifications, internals } = setup();
    internals.updateStatusInternal = jest.fn().mockResolvedValue({
      id: 9,
      caseNumber: 'CASE-0009',
      caseType: CaseType.ACTIVE_CASE,
      status: CaseStatus.CLOSED,
      assignedToId: 3,
      createdById: 1,
    });
    await service.updateStatus(9, { status: CaseStatus.CLOSED }, 77);
    const call = notifications.notify.mock.calls[0][0];
    expect(call.recipientIds).toEqual([3, 1]);
    expect(call.actorId).toBe(77);
    expect(call.title).toBe('Caso cerrado');
    expect(call.eventKey).toBe('case:9:status:closed');
  });

  it('en una consulta breve el texto lo indica', async () => {
    const { service, notifications, internals } = setup();
    internals.updateStatusInternal = jest.fn().mockResolvedValue({
      id: 9,
      caseNumber: 'CASE-0009',
      caseType: CaseType.BRIEF_CONSULTATION,
      status: CaseStatus.IN_PROGRESS,
      assignedToId: 3,
      createdById: 3,
    });
    await service.updateStatus(9, { status: CaseStatus.IN_PROGRESS }, 77);
    expect(notifications.notify.mock.calls[0][0].message).toContain(
      'consulta breve',
    );
  });

  it('avisa de una nota de progreso solo si realmente hay una nueva', async () => {
    const { service, notifications, internals, progressRepo } = setup();
    internals.updateCaseInternal = jest.fn().mockResolvedValue({
      id: 9,
      caseNumber: 'CASE-0009',
      caseType: CaseType.ACTIVE_CASE,
      assignedToId: 3,
      createdById: 1,
    });
    const dto = { progressNotes: [{}, {}] } as never;

    progressRepo.count.mockResolvedValueOnce(2).mockResolvedValueOnce(3);
    await service.updateCase(9, dto, 77);
    expect(notifications.notify).toHaveBeenCalledTimes(1);
    expect(notifications.notify.mock.calls[0][0].eventKey).toBe(
      'case:9:notes:3',
    );

    // Misma cantidad de notas: edición irrelevante, sin aviso
    notifications.notify.mockClear();
    progressRepo.count.mockResolvedValueOnce(3).mockResolvedValueOnce(3);
    await service.updateCase(9, dto, 77);
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('una edición sin notas no consulta ni notifica', async () => {
    const { service, notifications, internals, progressRepo } = setup();
    internals.updateCaseInternal = jest.fn().mockResolvedValue({ id: 9 });
    await service.updateCase(9, { consultationReason: 'x' } as never, 77);
    expect(progressRepo.count).not.toHaveBeenCalled();
    expect(notifications.notify).not.toHaveBeenCalled();
  });

  it('funciona igual sin el módulo de notificaciones (dependencia opcional)', async () => {
    const service = new CasesService(
      { findOne: jest.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    (service as unknown as Record<string, jest.Mock>).updateStatusInternal =
      jest.fn().mockResolvedValue({ id: 9, status: CaseStatus.CLOSED });
    await expect(
      service.updateStatus(9, { status: CaseStatus.CLOSED }, 1),
    ).resolves.toMatchObject({ id: 9 });
  });
});
