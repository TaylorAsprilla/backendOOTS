import { CaseType } from '../common/enums';
import { CaseAttachmentsService } from '../case-attachments/case-attachments.service';
import { SupervisionService } from '../supervision/supervision.service';
import { ReviewType } from '../supervision/supervision.catalog';
import { NotificationType } from './notification.enums';

describe('Notificaciones - documentos y supervisión', () => {
  const notifications = { notify: jest.fn().mockResolvedValue(undefined) };
  beforeEach(() => notifications.notify.mockClear());

  describe('documentos adjuntos', () => {
    const makeService = () =>
      new CaseAttachmentsService(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        notifications as never,
      ) as unknown as {
        notifyUpload: (c: unknown, a: unknown, actor: number) => Promise<void>;
      };

    it('avisa al responsable del caso cuando otra persona adjunta un consentimiento', async () => {
      await makeService().notifyUpload(
        {
          id: 9,
          caseNumber: 'CASE-0009',
          caseType: CaseType.ACTIVE_CASE,
          assignedToId: 3,
          createdById: 1,
        },
        { id: 70, category: 'RELEASE_OF_LIABILITY' },
        99,
      );
      const call = notifications.notify.mock.calls[0][0];
      expect(call.recipientIds).toEqual([3, 1]);
      expect(call.actorId).toBe(99);
      expect(call.type).toBe(NotificationType.DOCUMENT);
      expect(call.message).toContain('Relevo de Responsabilidad');
      expect(call.eventKey).toBe('attachment:70:uploaded');
      // Sin nombre del participante ni del archivo
      expect(call.message).not.toMatch(/\.pdf|\.png/);
    });

    it('en una consulta breve lo indica y envía al expediente correcto', async () => {
      await makeService().notifyUpload(
        {
          id: 12,
          caseNumber: 'CASE-0012',
          caseType: CaseType.BRIEF_CONSULTATION,
          assignedToId: 3,
          createdById: 3,
        },
        { id: 71, category: 'CONFIDENTIALITY' },
        99,
      );
      const call = notifications.notify.mock.calls[0][0];
      expect(call.message).toContain('consulta breve');
      expect(call.actionUrl).toBe('/cases/detail/12');
    });
  });

  describe('revisión de supervisión', () => {
    const makeService = (caseRow: unknown) => {
      const service = Object.create(SupervisionService.prototype) as Record<
        string,
        unknown
      >;
      service.notifications = notifications;
      service.cases = { findOne: jest.fn().mockResolvedValue(caseRow) };
      return service as unknown as {
        notifySigned: (r: unknown, actor: number) => Promise<void>;
      };
    };

    it('avisa a la persona supervisada cuando se firma su revisión', async () => {
      await makeService(null).notifySigned(
        { id: 4, type: ReviewType.SUPERVISEE_FILE, superviseeId: 8 },
        2,
      );
      const call = notifications.notify.mock.calls[0][0];
      expect(call.recipientIds).toEqual([8]);
      expect(call.actorId).toBe(2);
      expect(call.eventKey).toBe('supervision:4:signed');
    });

    it('en la revisión de un expediente avisa a su responsable', async () => {
      await makeService({ assignedToId: 3, createdById: 1 }).notifySigned(
        { id: 5, type: ReviewType.CASE_FILE, caseId: 9 },
        2,
      );
      const call = notifications.notify.mock.calls[0][0];
      expect(call.recipientIds).toEqual([3, 1]);
      expect(call.actionUrl).toBe('/cases/detail/9');
    });
  });
});
