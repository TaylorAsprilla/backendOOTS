import { ForbiddenException } from '@nestjs/common';
import { DataSource, SelectQueryBuilder, getMetadataArgsStorage } from 'typeorm';
import { CaseTransfer } from '../../cases/entities/case-transfer.entity';
import { Case } from '../../participants/entities/case.entity';
import { Participant } from '../../participants/entities/participant.entity';
import { User } from '../../users/entities/user.entity';
import { Role } from '../enums/role.enum';
import {
  applyCaseCountryScope,
  applyParticipantCountryScope,
  assertCaseInScope,
  assertParticipantInScope,
  isParticipantInScope,
  visibleCaseIdsOfParticipant,
} from './responsible-scope';

describe('Alcance por país: participante y profesional a cargo', () => {
  let dataSource: DataSource;
  let count = 0;
  let captured: { sql: string; params: unknown[] }[];

  beforeAll(async () => {
    void [CaseTransfer, Case, Participant, User];
    dataSource = new DataSource({
      type: 'mysql',
      database: 'unused', // nunca se conecta
      entities: getMetadataArgsStorage().tables.map(
        (t) => t.target as () => unknown,
      ),
    });
    await (
      dataSource as unknown as { buildMetadatas: () => Promise<void> }
    ).buildMetadatas();
  });

  beforeEach(() => {
    count = 0;
    captured = [];
    const capture = (qb: SelectQueryBuilder<object>) => {
      const [sql, params] = qb.getQueryAndParameters();
      captured.push({ sql, params });
    };
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getCount')
      .mockImplementation(function (this: SelectQueryBuilder<object>) {
        capture(this);
        return Promise.resolve(count);
      } as never);
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawMany')
      .mockImplementation(function (this: SelectQueryBuilder<object>) {
        capture(this);
        return Promise.resolve([{ id: 41 }, { id: '42' }]);
      } as never);
  });

  afterEach(() => jest.restoreAllMocks());

  const user = (role: Role, id = 99, countryId?: number) =>
    Object.assign(new User(), { id, countryId, role: { name: role } });
  const participants = () =>
    dataSource.getRepository(Participant).createQueryBuilder('participant');
  const cases = () =>
    dataSource
      .getRepository(Case)
      .createQueryBuilder('case')
      .innerJoin('case.participant', 'participant');

  describe.each([Role.ADMIN_COUNTRY, Role.SUPERVISOR, Role.COORDINADOR])(
    '%s',
    (role) => {
      it('exige que el participante y su profesional a cargo sean del país del usuario', () => {
        const [sql, params] = applyParticipantCountryScope(
          participants(),
          user(role, 99, 3),
          'participant',
        ).getQueryAndParameters();
        // Participante del país del usuario...
        expect(sql).toContain('`participant`.`country_id` = ?');
        // ...Y responsable (asignado o, si no hay, quien lo registró) del mismo país
        expect(sql).toContain(
          'EXISTS (SELECT 1 FROM users scope_pu WHERE scope_pu.id = COALESCE(`participant`.`assigned_to_id`, `participant`.`registered_by_id`) AND scope_pu.country_id = ?)',
        );
        expect(sql).toMatch(/country_id` = \? AND EXISTS/);
        // Excepción: lo que el propio usuario tiene a cargo
        expect(sql).toContain(
          'OR COALESCE(`participant`.`assigned_to_id`, `participant`.`registered_by_id`) = ?',
        );
        expect(params).toEqual([3, 3, 99]);
      });

      it('en los casos usa al profesional a cargo del caso', () => {
        const [sql, params] = applyCaseCountryScope(
          cases(),
          user(role, 99, 3),
          'case',
          'participant',
        ).getQueryAndParameters();
        expect(sql).toContain('`participant`.`country_id` = ?');
        expect(sql).toContain(
          'EXISTS (SELECT 1 FROM users scope_cu WHERE scope_cu.id = COALESCE(`case`.`assigned_to_id`, `case`.`created_by_id`) AND scope_cu.country_id = ?)',
        );
        expect(sql).toContain(
          'OR COALESCE(`case`.`assigned_to_id`, `case`.`created_by_id`) = ?',
        );
        // Un caso transferido entre países sigue visible para origen y destino
        expect(sql).toContain(
          "scope_t.status = 'APPROVED' AND (scope_t.from_country_id = ? OR scope_t.to_country_id = ?)",
        );
        expect(params).toEqual([3, 3, 99, 3, 3]);
      });

      it('sin país asignado se deniega', () => {
        expect(() =>
          applyParticipantCountryScope(participants(), user(role), 'participant'),
        ).toThrow(ForbiddenException);
        expect(() =>
          applyCaseCountryScope(cases(), user(role), 'case', 'participant'),
        ).toThrow(ForbiddenException);
      });

      it('por registro: 403 si no está en el alcance, y pasa si lo está', async () => {
        const actor = user(role, 99, 3);
        count = 0;
        await expect(
          assertParticipantInScope(dataSource.manager, actor, 12),
        ).rejects.toBeInstanceOf(ForbiddenException);
        await expect(
          assertCaseInScope(dataSource.manager, actor, 41),
        ).rejects.toBeInstanceOf(ForbiddenException);
        await expect(isParticipantInScope(dataSource.manager, actor, 12)).resolves.toBe(false);
        count = 1;
        await expect(
          assertParticipantInScope(dataSource.manager, actor, 12),
        ).resolves.toBeUndefined();
        await expect(
          assertCaseInScope(dataSource.manager, actor, 41),
        ).resolves.toBeUndefined();
        // Cada comprobación filtra por el registro pedido y por la regla completa
        for (const { sql, params } of captured) {
          expect(sql).toMatch(/scope_(pu|cu)\.country_id = \?/);
          expect(params).toEqual(expect.arrayContaining([3, 99]));
        }
        expect(captured[0].sql).toContain('`scope_p`.`id` = ?');
        expect(captured[1].sql).toContain('`scope_c`.`id` = ?');
      });

      it('sin id de registro se deniega sin consultar', async () => {
        const actor = user(role, 99, 3);
        await expect(
          assertCaseInScope(dataSource.manager, actor, undefined),
        ).rejects.toBeInstanceOf(ForbiddenException);
        await expect(
          assertParticipantInScope(dataSource.manager, actor, null),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(captured).toHaveLength(0);
      });

      it('de un participante solo devuelve los casos visibles', async () => {
        const ids = await visibleCaseIdsOfParticipant(
          dataSource.manager,
          user(role, 99, 3),
          12,
        );
        expect([...(ids ?? [])]).toEqual([41, 42]);
        expect(captured[0].sql).toContain('`scope_c`.`participant_id` = ?');
        expect(captured[0].sql).toContain('scope_cu.country_id = ?');
      });
    },
  );

  it.each([
    Role.ADMIN,
    Role.PSICOLOGO,
    Role.ORIENTADOR,
    Role.TRABAJO_SOCIAL,
    Role.USER,
  ])('%s no se ve afectado por esta regla', async (role) => {
    const actor = user(role, 99, 3);
    const before = participants().getQuery();
    expect(
      applyParticipantCountryScope(participants(), actor, 'participant').getQuery(),
    ).toBe(before);
    const casesBefore = cases().getQuery();
    expect(
      applyCaseCountryScope(cases(), actor, 'case', 'participant').getQuery(),
    ).toBe(casesBefore);
    await expect(
      assertCaseInScope(dataSource.manager, actor, 41),
    ).resolves.toBeUndefined();
    await expect(
      assertParticipantInScope(dataSource.manager, actor, 12),
    ).resolves.toBeUndefined();
    await expect(
      visibleCaseIdsOfParticipant(dataSource.manager, actor, 12),
    ).resolves.toBeNull();
    expect(captured).toHaveLength(0);
  });
});
