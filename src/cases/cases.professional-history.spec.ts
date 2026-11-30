import { CasesService } from './cases.service';
import { CaseTransfer, TransferStatus } from './entities/case-transfer.entity';
import { ProgressNote } from '../participants/entities/progress-note.entity';
import { InterventionPlan } from '../participants/entities/intervention-plan.entity';
import { FollowUpPlan } from '../participants/entities/follow-up-plan.entity';
import { User } from '../users/entities/user.entity';

const d = (iso: string) => new Date(iso);
const user = (id: number, firstName: string) => ({
  id,
  firstName,
  firstLastName: 'X',
  email: `${firstName}@x.org`,
  role: { name: 'PSICOLOGO' },
});

describe('CasesService.getProfessionalHistory', () => {
  const build = (transfers: Partial<CaseTransfer>[]) => {
    const rows = new Map<unknown, unknown[]>([
      [CaseTransfer, transfers],
      [
        ProgressNote,
        [
          { id: 1, createdAt: d('2026-01-10'), summary: 'A' },
          { id: 2, createdAt: d('2026-03-10'), summary: 'B' },
        ],
      ],
      [InterventionPlan, [{ id: 5, createdAt: d('2026-01-12') }]],
      [FollowUpPlan, []],
      [User, [user(7, 'Ana'), user(50, 'Beto')]],
    ]);
    const manager = {
      find: jest.fn((entity: unknown) => Promise.resolve(rows.get(entity))),
    };
    const service = Object.create(CasesService.prototype) as CasesService;
    Object.assign(service, {
      dataSource: { manager },
      findOne: jest.fn().mockResolvedValue({
        id: 4,
        participantId: 15,
        createdById: 7,
        assignedToId: 50,
        createdAt: d('2026-01-01'),
      }),
    });
    return service;
  };

  it('splits the work by professional using approved transfers', async () => {
    const service = build([
      {
        id: 9,
        status: TransferStatus.APPROVED,
        fromUserId: 7,
        toUserId: 50,
        createdAt: d('2026-02-01'),
        reviewedAt: d('2026-02-05'),
        workSummary: 'Entrega',
      },
      {
        id: 10,
        status: TransferStatus.REJECTED,
        fromUserId: 50,
        toUserId: 7,
        createdAt: d('2026-04-01'),
      },
    ]);

    const result = await service.getProfessionalHistory(4);

    expect(result.professionals).toHaveLength(2);
    const [first, second] = result.professionals;
    expect(first.professional?.id).toBe(7);
    expect(first.work.progressNotes.map((n) => n.id)).toEqual([1]);
    expect(first.work.interventionPlans.map((p) => p.id)).toEqual([5]);
    expect(first.handoverReport?.workSummary).toBe('Entrega');
    expect(second.professional?.id).toBe(50);
    expect(second.current).toBe(true);
    expect(second.work.progressNotes.map((n) => n.id)).toEqual([2]);
    // Las solicitudes rechazadas también quedan en el historial
    expect(result.transfers.map((t) => t.status)).toEqual([
      TransferStatus.APPROVED,
      TransferStatus.REJECTED,
    ]);
  });

  it('returns a single period when the case was never transferred', async () => {
    const result = await build([]).getProfessionalHistory(4);
    expect(result.professionals).toHaveLength(1);
    expect(result.professionals[0].work.progressNotes).toHaveLength(2);
  });
});
