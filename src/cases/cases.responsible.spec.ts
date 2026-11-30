import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { CaseStatus } from '../common/enums';
import { Role } from '../common/enums/role.enum';
import { Case } from '../participants/entities/case.entity';
import { Participant } from '../participants/entities/participant.entity';
import { ProgressNote } from '../participants/entities/progress-note.entity';
import { FollowUpPlan } from '../participants/entities/follow-up-plan.entity';
import { CaseType } from '../common/enums';
import { User } from '../users/entities/user.entity';
import { CaseDocumentHistoryService } from './case-document-history.service';
import { CasesService, RESPONSIBLE_IS_USER } from './cases.service';
import {
  fakeResponsibleScope,
  ScopeFacts,
} from '../common/utils/responsible-scope-fake-spec';

const user = (id: number, role: Role, countryId?: number) =>
  Object.assign(new User(), { id, countryId, role: { name: role } });

describe('CasesService - responsable actual del caso', () => {
  // Alcance por país: el caso es del país 3 y su responsable (50) también
  let scopeFacts: ScopeFacts | undefined;

  beforeEach(() => {
    scopeFacts = { countryId: 3, responsibleId: 50, responsibleCountryId: 3 };
    fakeResponsibleScope({ case: () => scopeFacts, participant: () => scopeFacts });
  });

  afterEach(() => jest.restoreAllMocks());

  const build = (
    entity: Partial<Case>,
    existingNotes: { id: number }[] = [],
    caseRepository: Partial<Repository<Case>> = {},
  ) => {
    const noteRepo = {
      find: jest.fn().mockResolvedValue(existingNotes),
      count: jest.fn().mockResolvedValue(existingNotes.length),
      delete: jest.fn().mockResolvedValue({}),
      create: jest.fn((values: unknown) => values),
      save: jest.fn((values: unknown) => Promise.resolve(values)),
    };
    const manager = {
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      findOne: jest.fn().mockResolvedValue(entity),
      findOneBy: jest.fn().mockResolvedValue({ id: 7 }),
      create: jest.fn((_target: unknown, values: unknown) => values),
      save: jest.fn((value: Record<string, unknown>) =>
        Promise.resolve({ id: 900, ...value }),
      ),
      getRepository: jest.fn((target: unknown) =>
        target === ProgressNote ? noteRepo : { delete: jest.fn(), save: jest.fn() },
      ),
    } as unknown as EntityManager;
    const dataSource = {
      transaction: jest.fn((cb: (m: EntityManager) => Promise<unknown>) =>
        cb(manager),
      ),
    } as unknown as DataSource;
    const history = new CaseDocumentHistoryService(dataSource);
    jest.spyOn(history, 'lockCase').mockResolvedValue(entity as Case);
    jest.spyOn(history, 'loadCase').mockResolvedValue(entity as Case);
    const service = new CasesService(
      caseRepository as Repository<Case>,
      {} as Repository<Participant>,
      dataSource,
      history,
    );
    return { service, manager, noteRepo };
  };

  const transferred = (): Partial<Case> => ({
    id: 4,
    createdById: 7,
    assignedToId: 50,
    status: CaseStatus.OPEN,
  });

  it('tras la transferencia edita el nuevo responsable y no quien lo creó', async () => {
    const { service } = build(transferred());
    await expect(service.updateCase(4, {}, 50)).resolves.toBeDefined();
    await expect(service.updateCase(4, {}, 7)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('sin transferencia el responsable sigue siendo quien creó el caso', async () => {
    const { service } = build({ id: 4, createdById: 7, status: CaseStatus.OPEN });
    await expect(service.updateCase(4, {}, 7)).resolves.toBeDefined();
    await expect(service.updateCase(4, {}, 50)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  describe('nota de progreso rápida', () => {
    const dto = { startDate: '2026-03-01', summary: 'Sesión' };

    it('la agrega el responsable, con su autoría y sin tocar las demás', async () => {
      const { service, manager, noteRepo } = build(transferred(), [{ id: 1 }]);
      const note = await service.addProgressNote(4, dto, user(50, Role.PSICOLOGO));
      expect(note).toMatchObject({ caseId: 4, createdById: 50, summary: 'Sesión' });
      expect(manager.save).toHaveBeenCalledTimes(1);
      expect(noteRepo.delete).not.toHaveBeenCalled();
    });

    it('la rechaza a quien ya no es responsable', async () => {
      const { service, manager } = build(transferred());
      await expect(
        service.addProgressNote(4, dto, user(7, Role.TRABAJO_SOCIAL)),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('la rechaza en un caso cerrado', async () => {
      const { service, manager } = build({
        ...transferred(),
        status: CaseStatus.CLOSED,
      });
      await expect(
        service.addProgressNote(4, dto, user(50, Role.PSICOLOGO)),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(manager.save).not.toHaveBeenCalled();
    });

    it('ignora un id enviado por el cliente', async () => {
      const { service } = build(transferred());
      const note = await service.addProgressNote(
        4,
        { ...dto, id: 1 },
        user(50, Role.PSICOLOGO),
      );
      expect(note.id).toBe(900);
    });
  });

  describe('guardado de notas desde el formulario del caso', () => {
    const note = (id?: number) => ({ id, startDate: '2026-03-01', summary: 'x' });

    it('conserva las notas guardadas e inserta solo las nuevas con su autor', async () => {
      const { service, noteRepo } = build(transferred(), [{ id: 1 }, { id: 2 }]);
      await service.updateCase(4, { progressNotes: [note(1), note(2), note()] }, 50);
      expect(noteRepo.delete).not.toHaveBeenCalled();
      expect(noteRepo.save).toHaveBeenCalledTimes(1);
      expect(noteRepo.save).toHaveBeenCalledWith([
        expect.objectContaining({ caseId: 4, createdById: 50 }),
      ]);
      expect(
        (noteRepo.save.mock.calls[0][0] as { id?: number }[])[0].id,
      ).toBeUndefined();
    });

    it('elimina solo la nota que el usuario quitó', async () => {
      const { service, noteRepo } = build(transferred(), [{ id: 1 }, { id: 2 }]);
      await service.updateCase(4, { progressNotes: [note(1)] }, 50);
      expect(noteRepo.delete).toHaveBeenCalledWith([2]);
      expect(noteRepo.save).not.toHaveBeenCalled();
    });

    it('sin ids mantiene el reemplazo completo (clientes anteriores)', async () => {
      const { service, noteRepo } = build(transferred(), [{ id: 1 }]);
      await service.updateCase(4, { progressNotes: [note(), note()] }, 50);
      expect(noteRepo.delete).toHaveBeenCalledWith({ caseId: 4 });
      // No se atribuye autor al reescribir notas que ya existían
      expect(noteRepo.save).toHaveBeenCalledWith([
        expect.objectContaining({ createdById: null }),
        expect.objectContaining({ createdById: null }),
      ]);
    });
  });

  describe('lectura y listados', () => {
    const stored = { ...transferred(), participant: { countryId: 3 } } as Case;
    const repo = () => ({ findOne: jest.fn().mockResolvedValue(stored) });

    it.each([
      [50, 'responsable'],
      [7, 'creador'],
    ])('PSICOLOGO %s (%s) puede abrir el caso', async (id) => {
      const { service } = build(transferred(), [], repo());
      await expect(
        service.findOne(4, user(id, Role.PSICOLOGO)),
      ).resolves.toBe(stored);
    });

    it.each([Role.PSICOLOGO, Role.ORIENTADOR])(
      '%s no abre un caso que no es suyo',
      async (role) => {
        const { service } = build(transferred(), [], repo());
        await expect(service.findOne(4, user(99, role))).rejects.toBeInstanceOf(
          ForbiddenException,
        );
      },
    );

    it.each([Role.ADMIN_COUNTRY, Role.SUPERVISOR, Role.COORDINADOR])(
      '%s no abre un caso de su país cuyo profesional a cargo es de otro país',
      async (role) => {
        const { service } = build(transferred(), [], repo());
        scopeFacts = { countryId: 3, responsibleId: 50, responsibleCountryId: 1 };
        await expect(service.findOne(4, user(20, role, 3))).rejects.toBeInstanceOf(
          ForbiddenException,
        );
        // ADMIN sí
        await expect(service.findOne(4, user(1, Role.ADMIN))).resolves.toBe(stored);
      },
    );

    it('un rol de país sí abre el caso que él mismo tiene a cargo, aunque el participante sea de otro país', async () => {
      const { service } = build(transferred(), [], repo());
      scopeFacts = { countryId: 1, responsibleId: 20, responsibleCountryId: 3 };
      await expect(
        service.findOne(4, user(20, Role.SUPERVISOR, 3)),
      ).resolves.toBe(stored);
    });

    it('SUPERVISOR abre casos de su país y no de otro', async () => {
      const { service } = build(transferred(), [], repo());
      await expect(
        service.findOne(4, user(20, Role.SUPERVISOR, 3)),
      ).resolves.toBe(stored);
      await expect(
        service.findOne(4, user(20, Role.SUPERVISOR, 1)),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('un profesional no consulta los casos de otro usuario', async () => {
      const { service } = build(transferred());
      await expect(
        service.findCasesByUser(7, user(50, Role.PSICOLOGO)),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    const pageQuery = () => {
      const query: Record<string, jest.Mock> = {};
      for (const method of [
        'innerJoinAndSelect',
        'leftJoinAndSelect',
        'loadRelationCountAndMap',
        'where',
        'andWhere',
        'orderBy',
        'addOrderBy',
        'skip',
        'take',
      ]) {
        query[method] = jest.fn().mockReturnValue(query);
      }
      query.getManyAndCount = jest.fn().mockResolvedValue([[], 45]);
      return query;
    };

    it('"Mis casos" lista los casos de los que el usuario es responsable, paginados', async () => {
      const query = pageQuery();
      const { service } = build(transferred(), [], {
        createQueryBuilder: jest.fn().mockReturnValue(query),
      } as unknown as Repository<Case>);
      const result = await service.findMyCasesPage(user(50, Role.PSICOLOGO), {
        page: 3,
        limit: 10,
        status: CaseStatus.OPEN,
      });
      expect(query.where).toHaveBeenCalledWith(RESPONSIBLE_IS_USER, { userId: 50 });
      expect(query.andWhere).toHaveBeenCalledWith('case.status = :status', {
        status: CaseStatus.OPEN,
      });
      expect(query.skip).toHaveBeenCalledWith(20);
      expect(query.take).toHaveBeenCalledWith(10);
      expect(result).toMatchObject({ total: 45, page: 3, totalPages: 5 });
    });

    it('"Mis casos" de ADMIN_COUNTRY se limita a su país y acota el tamaño de página', async () => {
      const query = pageQuery();
      const { service } = build(transferred(), [], {
        createQueryBuilder: jest.fn().mockReturnValue(query),
      } as unknown as Repository<Case>);
      await service.findMyCasesPage(user(99, Role.ADMIN_COUNTRY, 3), {
        limit: 5000,
      });
      // Participante de su país y profesional a cargo de su país
      expect(query.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('scope_cu'),
        { scopeCountryId: 3, scopeUserId: 99 },
      );
      expect(query.where).not.toHaveBeenCalled();
      expect(query.take).toHaveBeenCalledWith(100);
    });
  });

  describe('agendar la próxima cita', () => {
    const buildPlans = (entity: Partial<Case>, existing?: { id: number }) => {
      const plans = {
        findOne: jest.fn().mockResolvedValue(existing ?? null),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
        create: jest.fn((values: unknown) => values),
        save: jest.fn((values: unknown) => Promise.resolve(values)),
      };
      const manager = {
        getRepository: jest.fn((target: unknown) =>
          target === FollowUpPlan ? plans : {},
        ),
      } as unknown as EntityManager;
      const dataSource = {
        transaction: jest.fn((cb: (m: EntityManager) => Promise<unknown>) =>
          cb(manager),
        ),
      } as unknown as DataSource;
      const history = new CaseDocumentHistoryService(dataSource);
      jest.spyOn(history, 'lockCase').mockResolvedValue(entity as Case);
      const service = new CasesService(
        {} as Repository<Case>,
        {} as Repository<Participant>,
        dataSource,
        history,
      );
      return { service, plans };
    };
    const responsible = user(50, Role.PSICOLOGO);

    it('crea el plan de seguimiento con la cita si el caso no tenía', async () => {
      const { service, plans } = buildPlans(transferred());
      await expect(
        service.setNextAppointment(
          4,
          { appointmentDate: '2026-12-15', appointmentTime: '09:30' },
          responsible,
        ),
      ).resolves.toEqual({
        caseId: 4,
        appointmentDate: '2026-12-15',
        appointmentTime: '09:30',
      });
      expect(plans.save).toHaveBeenCalledWith(
        expect.objectContaining({
          caseId: 4,
          orientationAppointment: true,
          appointmentDate: '2026-12-15',
          appointmentTime: '09:30',
        }),
      );
      expect(plans.update).not.toHaveBeenCalled();
    });

    it('cambia la cita en el plan existente, sin crear otro', async () => {
      const { service, plans } = buildPlans(transferred(), { id: 9 });
      await service.setNextAppointment(4, { appointmentDate: '2026-12-20' }, responsible);
      expect(plans.update).toHaveBeenCalledWith(9, {
        orientationAppointment: true,
        appointmentDate: '2026-12-20',
        appointmentTime: null,
      });
      expect(plans.save).not.toHaveBeenCalled();
    });

    it('quita la cita con fecha null y no crea un plan vacío', async () => {
      const withPlan = buildPlans(transferred(), { id: 9 });
      await withPlan.service.setNextAppointment(
        4,
        { appointmentDate: null, appointmentTime: '09:30' },
        responsible,
      );
      expect(withPlan.plans.update).toHaveBeenCalledWith(9, {
        orientationAppointment: false,
        appointmentDate: null,
        appointmentTime: null,
      });
      const withoutPlan = buildPlans(transferred());
      await withoutPlan.service.setNextAppointment(4, { appointmentDate: null }, responsible);
      expect(withoutPlan.plans.save).not.toHaveBeenCalled();
      expect(withoutPlan.plans.update).not.toHaveBeenCalled();
    });

    it('solo la agenda el responsable del caso', async () => {
      const { service, plans } = buildPlans(transferred());
      await expect(
        service.setNextAppointment(
          4,
          { appointmentDate: '2026-12-15' },
          user(7, Role.TRABAJO_SOCIAL),
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(plans.save).not.toHaveBeenCalled();
    });

    it('no se agenda en un caso cerrado ni en una consulta breve', async () => {
      const closed = buildPlans({ ...transferred(), status: CaseStatus.CLOSED });
      await expect(
        closed.service.setNextAppointment(4, { appointmentDate: '2026-12-15' }, responsible),
      ).rejects.toBeInstanceOf(ConflictException);
      const brief = buildPlans({
        ...transferred(),
        caseType: CaseType.BRIEF_CONSULTATION,
      });
      await expect(
        brief.service.setNextAppointment(4, { appointmentDate: '2026-12-15' }, responsible),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(closed.plans.save).not.toHaveBeenCalled();
      expect(brief.plans.save).not.toHaveBeenCalled();
    });
  });
});
