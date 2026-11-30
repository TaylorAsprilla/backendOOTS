import { IsNull } from 'typeorm';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { EntityManager, Repository } from 'typeorm';
import { Role } from '../common/enums/role.enum';
import { User } from '../users/entities/user.entity';
import { Participant } from './entities/participant.entity';
import { UpdateParticipantDto } from './dto/update-participant.dto';
import { CreateParticipantDto } from './dto/create-participant.dto';
import { ParticipantsService } from './participants.service';
import {
  fakeResponsibleScope,
  ScopeFacts,
} from '../common/utils/responsible-scope-fake-spec';
import {
  ParticipantAuditAction,
  ParticipantAuditLog,
} from '../audit/entities/participant-audit-log.entity';

describe('ParticipantsService access control and auditing', () => {
  // Datos con los que se evalúa el alcance por país de cada participante:
  // por defecto, del país 3 y a cargo de un profesional del país 3.
  let scopeFacts: ScopeFacts | undefined;
  const SCOPE_SQL = expect.stringContaining('scope_pu');
  const SCOPE_PARAMS = { scopeCountryId: 3, scopeUserId: 99 };

  beforeEach(() => {
    scopeFacts = { countryId: 3, responsibleId: 7, responsibleCountryId: 3 };
    fakeResponsibleScope({ participant: () => scopeFacts });
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['user', [{ assignedToId: 7 }, { assignedToId: IsNull(), registeredById: 7 }]],
    ['country', { countryId: 7 }],
  ])('keeps the %s scope while returning table counts and safe relation summaries', async (scope, where) => {
    const rows = [{
      id: 12, firstName: 'Ana', firstLastName: 'Perez', casesCount: 2,
      country: { iso: 'CO', internal: 'not returned' },
      registeredBy: { id: 7, firstName: 'Sara', firstLastName: 'Diaz', email: 'sara@example.test', password: 'not returned' },
    }, { id: 13, casesCount: 0, country: null, registeredBy: null }];
    const query = {
      setFindOptions: jest.fn().mockReturnThis(),
      loadRelationCountAndMap: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(rows),
    };
    const repository = { createQueryBuilder: jest.fn().mockReturnValue(query) } as unknown as Repository<Participant>;
    const service = new ParticipantsService(repository);
    const result = scope === 'user' ? await service.findByUser(7) : await service.findByCountry(7);
    expect(query.setFindOptions).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(query.loadRelationCountAndMap).toHaveBeenCalledWith('participant.casesCount', 'participant.cases');
    expect(result.participants[0]).toMatchObject({
      casesCount: 2, fullName: 'Ana Perez', country: { iso: 'CO' },
      registeredBy: { id: 7, email: 'sara@example.test' },
    });
    expect(result.participants[0].registeredBy).not.toHaveProperty('password');
    expect(result.participants[1]).toMatchObject({ casesCount: 0, registeredBy: null, country: null });
  });

  it('includes case counts in the global list without loading clinical case data', async () => {
    const participants = [{ id: 12, casesCount: 3 }];
    const query = {
      setFindOptions: jest.fn().mockReturnThis(),
      loadRelationCountAndMap: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(participants),
    };
    const repository = {
      createQueryBuilder: jest.fn().mockReturnValue(query),
    } as unknown as Repository<Participant>;
    const result = await new ParticipantsService(repository).findAllNoPagination();
    expect(query.setFindOptions).toHaveBeenCalledWith({ order: { createdAt: 'DESC' } });
    expect(query.loadRelationCountAndMap).toHaveBeenCalledWith('participant.casesCount', 'participant.cases');
    expect(result).toEqual({ data: participants, total: 1 });
  });

  const participant = {
    id: 12,
    registeredById: 7,
    countryId: 3,
  } as Participant;

  const makeUser = (id: number, role: Role, countryId?: number): User =>
    ({
      id,
      role: { name: role },
      countryId,
      email: 'actor@example.test',
      firstName: 'Nombre',
      firstLastName: 'Apellido',
    }) as User;

  const makeService = () => {
    const save = jest.fn((entity: object) => Promise.resolve(entity));
    const create = jest.fn((entity: unknown, data: object) =>
      entity === Participant ? { id: 12, ...data } : data,
    );
    const softDelete = jest.fn(() => Promise.resolve({ affected: 1 }));
    const findOne = jest.fn(() =>
      Promise.resolve<Participant | null>(participant),
    );
    const entityManager = {
      save,
      create,
      softDelete,
      findOne,
    } as unknown as EntityManager;
    const repository = {
      manager: {
        transaction: jest.fn(
          (callback: (manager: EntityManager) => Promise<unknown>) =>
            callback(entityManager),
        ),
      },
    } as unknown as Repository<Participant>;
    const service = new ParticipantsService(repository);
    jest.spyOn(service, 'findOne').mockResolvedValue(participant);

    return { service, save, create, softDelete, findOne };
  };

  it('attributes creation and its audit to the authenticated user, not the body', async () => {
    const { service, create } = makeService();

    await service.create(
      {
        firstName: 'Ana',
        firstLastName: 'Perez',
        registeredById: 99,
      } as CreateParticipantDto,
      makeUser(7, Role.TRABAJO_SOCIAL),
    );

    expect(create).toHaveBeenCalledWith(
      Participant,
      expect.objectContaining({ registeredById: 7 }),
    );
    expect(create).toHaveBeenCalledWith(
      ParticipantAuditLog,
      expect.objectContaining({
        participantId: 12,
        userId: 7,
        userEmail: 'actor@example.test',
        userName: 'Nombre Apellido',
        action: ParticipantAuditAction.CREATE,
      }),
    );
  });

  it('allows ADMIN to edit any participant', async () => {
    const { service, save } = makeService();

    await expect(
      service.update(
        12,
        { firstName: 'Ana' } as UpdateParticipantDto,
        makeUser(99, Role.ADMIN),
      ),
    ).resolves.toBe(participant);

    expect(save.mock.calls[0]).toEqual([participant]);
    expect(save.mock.calls[1]).toEqual([
      expect.objectContaining({
        participantId: 12,
        userId: 99,
        userEmail: 'actor@example.test',
        userName: 'Nombre Apellido',
        action: ParticipantAuditAction.UPDATE,
      }),
    ]);
  });

  it('clears optional names when the update explicitly sends null', async () => {
    const { service, save } = makeService();

    await service.update(
      12,
      { secondName: null, secondLastName: null },
      makeUser(99, Role.ADMIN),
    );

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        secondName: null,
        secondLastName: null,
      }),
    );
  });

  it('rejects moving a participant to another country', async () => {
    const { service, save } = makeService();
    await expect(service.update(
      12, { countryId: 1 }, makeUser(99, Role.ADMIN_COUNTRY, 3),
    )).rejects.toBeInstanceOf(ForbiddenException);
    expect(save).not.toHaveBeenCalled();
  });

  it('scopes every participant listing and lookup to the authenticated country', async () => {
    const query = {
      andWhere: jest.fn().mockReturnThis(),
      setFindOptions: jest.fn().mockReturnThis(),
      loadRelationCountAndMap: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([]),
      getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
    };
    const findOne = jest.fn().mockResolvedValue(null);
    const repository = {
      createQueryBuilder: jest.fn().mockReturnValue(query), findOne,
    } as unknown as Repository<Participant>;
    const service = new ParticipantsService(repository);
    const actor = makeUser(99, Role.ADMIN_COUNTRY, 3);

    // Cada listado aplica la regla completa: participante del país del usuario
    // y profesional a cargo del mismo país.
    await service.findAll({}, actor);
    expect(query.andWhere).toHaveBeenCalledTimes(1);
    expect(query.andWhere).toHaveBeenLastCalledWith(SCOPE_SQL, SCOPE_PARAMS);
    await service.findAllNoPagination(actor);
    expect(query.andWhere).toHaveBeenCalledTimes(2);
    await service.findByUser(7, actor);
    expect(query.setFindOptions).toHaveBeenCalledWith(expect.objectContaining({
      where: [
        { assignedToId: 7 },
        { assignedToId: IsNull(), registeredById: 7 },
      ],
    }));
    expect(query.andWhere).toHaveBeenCalledTimes(3);
    await service.findByCountry(3, actor);
    expect(query.andWhere).toHaveBeenCalledTimes(4);
    expect(query.andWhere).toHaveBeenLastCalledWith(SCOPE_SQL, SCOPE_PARAMS);
    const scopeSql = query.andWhere.mock.calls[0][0] as string;
    expect(scopeSql).toContain('participant.countryId = :scopeCountryId');
    expect(scopeSql).toContain('COALESCE(participant.assignedToId, participant.registeredById)');
    expect(scopeSql).toContain('scope_pu.country_id = :scopeCountryId');
    await expect(service.findByCountry(1, actor)).rejects.toBeInstanceOf(ForbiddenException);
    await service.checkDocumentExists('12345', actor);
    expect(findOne).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { documentNumber: '12345', countryId: 3 },
    }));
    await service.checkEmailExists('ana@example.test', actor);
    expect(findOne).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { email: 'ana@example.test', countryId: 3 },
    }));
  });

  it('denies foreign participant details and deletion, including records without a country', async () => {
    for (const countryId of [1, undefined]) {
      const { service, findOne, softDelete } = makeService();
      const foreign = Object.assign(new Participant(), { id: 12, countryId });
      scopeFacts = { countryId, responsibleId: 7, responsibleCountryId: 3 };
      findOne.mockResolvedValue(foreign);
      const actor = makeUser(99, Role.ADMIN_COUNTRY, 3);
      await expect(service.remove(12, actor)).rejects.toBeInstanceOf(ForbiddenException);
      expect(softDelete).not.toHaveBeenCalled();
      const repository = { findOne: jest.fn().mockResolvedValue(foreign) } as unknown as Repository<Participant>;
      await expect(new ParticipantsService(repository).findOne(12, actor))
        .rejects.toBeInstanceOf(ForbiddenException);
      await expect(new ParticipantsService(repository).findOne(12, makeUser(99, Role.ADMIN)))
        .resolves.toBe(foreign);
    }
  });

  it.each([
    ['de otro país', 1],
    ['sin país asignado', undefined],
  ])(
    'oculta un participante de su país cuyo profesional a cargo es %s',
    async (_label, responsibleCountryId) => {
      const { service, findOne, softDelete } = makeService();
      const local = Object.assign(new Participant(), { id: 12, countryId: 3 });
      scopeFacts = { countryId: 3, responsibleId: 7, responsibleCountryId };
      findOne.mockResolvedValue(local);
      const repository = { findOne: jest.fn().mockResolvedValue(local) } as unknown as Repository<Participant>;
      for (const role of [Role.ADMIN_COUNTRY, Role.SUPERVISOR, Role.COORDINADOR]) {
        const actor = makeUser(99, role, 3);
        await expect(new ParticipantsService(repository).findOne(12, actor))
          .rejects.toBeInstanceOf(ForbiddenException);
        await expect(service.remove(12, actor)).rejects.toBeInstanceOf(ForbiddenException);
      }
      expect(softDelete).not.toHaveBeenCalled();
      // ADMIN lo sigue viendo
      await expect(new ParticipantsService(repository).findOne(12, makeUser(99, Role.ADMIN)))
        .resolves.toBe(local);
    },
  );

  it('muestra lo que el propio usuario tiene a cargo aunque el participante sea de otro país', async () => {
    const abroad = Object.assign(new Participant(), { id: 12, countryId: 1 });
    scopeFacts = { countryId: 1, responsibleId: 99, responsibleCountryId: 3 };
    const repository = { findOne: jest.fn().mockResolvedValue(abroad) } as unknown as Repository<Participant>;
    await expect(new ParticipantsService(repository).findOne(12, makeUser(99, Role.SUPERVISOR, 3)))
      .resolves.toBe(abroad);
  });

  it('avisa de un duplicado sin identificar a un participante fuera del alcance', async () => {
    const actor = makeUser(99, Role.ADMIN_COUNTRY, 3);
    const found = { id: 12, firstName: 'Ana', firstLastName: 'Perez', email: 'ana@example.test' };
    const repository = { findOne: jest.fn().mockResolvedValue(found) } as unknown as Repository<Participant>;
    const service = new ParticipantsService(repository);
    scopeFacts = { countryId: 3, responsibleId: 7, responsibleCountryId: 1 };
    await expect(service.checkDocumentExists('12345', actor)).resolves.toEqual({ exists: true });
    await expect(service.checkEmailExists('ana@example.test', actor)).resolves.toEqual({ exists: true });
    scopeFacts = { countryId: 3, responsibleId: 7, responsibleCountryId: 3 };
    await expect(service.checkDocumentExists('12345', actor)).resolves.toMatchObject({
      exists: true, participant: { id: 12 },
    });
    await expect(service.checkEmailExists('ana@example.test', actor)).resolves.toEqual({
      exists: true, participantId: 12,
    });
  });

  it('scopes the demographic total and all breakdowns to the same country', async () => {
    const query = {
      where: jest.fn().mockReturnThis(), andWhere: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(), select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(), groupBy: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue([]),
      getCount: jest.fn().mockResolvedValue(0),
    };
    const service = new ParticipantsService({
      createQueryBuilder: jest.fn().mockReturnValue(query),
    } as unknown as Repository<Participant>);
    const result = await service.getDemographicStats(makeUser(99, Role.ADMIN_COUNTRY, 3));
    // El total y los cuatro desgloses usan la misma regla de alcance
    expect(query.getCount).toHaveBeenCalledTimes(1);
    expect(query.andWhere).toHaveBeenCalledTimes(5);
    expect(query.andWhere).toHaveBeenCalledWith(SCOPE_SQL, SCOPE_PARAMS);
    expect(result.totalParticipants).toBe(0);
  });

  it('allows ADMIN_COUNTRY to edit participants in their assigned country', async () => {
    const { service } = makeService();

    await expect(
      service.update(
        12,
        { firstName: 'Ana' } as UpdateParticipantDto,
        makeUser(99, Role.ADMIN_COUNTRY, 3),
      ),
    ).resolves.toBe(participant);
  });

  it('denies ADMIN_COUNTRY access to participants from another country', async () => {
    const { service } = makeService();

    await expect(
      service.update(
        12,
        { firstName: 'Ana' } as UpdateParticipantDto,
        makeUser(99, Role.ADMIN_COUNTRY, 4),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows TRABAJO_SOCIAL to edit participants they registered', async () => {
    const { service } = makeService();

    await expect(
      service.update(
        12,
        { firstName: 'Ana' } as UpdateParticipantDto,
        makeUser(7, Role.TRABAJO_SOCIAL),
      ),
    ).resolves.toBe(participant);
  });

  it('denies TRABAJO_SOCIAL access to participants registered by another user', async () => {
    const { service, save } = makeService();

    await expect(
      service.update(
        12,
        { firstName: 'Ana' } as UpdateParticipantDto,
        makeUser(8, Role.TRABAJO_SOCIAL),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(save).not.toHaveBeenCalled();
  });

  it('records the authenticated actor when deleting a participant', async () => {
    const { service, save, create, softDelete } = makeService();

    await service.remove(12, makeUser(7, Role.TRABAJO_SOCIAL));

    expect(softDelete).toHaveBeenCalledWith(Participant, 12);
    expect(create).toHaveBeenCalledWith(ParticipantAuditLog, {
      participantId: 12,
      userId: 7,
      userEmail: 'actor@example.test',
      userName: 'Nombre Apellido',
      action: ParticipantAuditAction.DELETE,
      createdAt: expect.any(Date),
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('propagates audit failures so the transaction cannot commit', async () => {
    const { service, save } = makeService();
    save.mockResolvedValueOnce(participant);
    save.mockRejectedValueOnce(new Error('Audit unavailable'));

    await expect(
      service.update(
        12,
        { firstName: 'Ana' },
        makeUser(7, Role.TRABAJO_SOCIAL),
      ),
    ).rejects.toThrow('Audit unavailable');
  });

  it('does not delete or audit a nonexistent participant', async () => {
    const { service, findOne, save, softDelete } = makeService();
    findOne.mockResolvedValueOnce(null);

    await expect(
      service.remove(12, makeUser(7, Role.TRABAJO_SOCIAL)),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(save).not.toHaveBeenCalled();
    expect(softDelete).not.toHaveBeenCalled();
  });

  it('does not audit a failed deletion', async () => {
    const { service, save, softDelete } = makeService();
    softDelete.mockRejectedValueOnce(new Error('Delete unavailable'));

    await expect(
      service.remove(12, makeUser(7, Role.TRABAJO_SOCIAL)),
    ).rejects.toThrow('Delete unavailable');

    expect(save).not.toHaveBeenCalled();
  });
});
