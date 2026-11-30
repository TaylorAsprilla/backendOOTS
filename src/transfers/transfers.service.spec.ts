import { NotFoundException } from '@nestjs/common';
import { DataSource, SelectQueryBuilder, getMetadataArgsStorage } from 'typeorm';
import { Role } from '../common/enums/role.enum';
import { CaseTransfer } from '../cases/entities/case-transfer.entity';
import { Case } from '../participants/entities/case.entity';
import { Participant } from '../participants/entities/participant.entity';
import { User } from '../users/entities/user.entity';
import { TransfersService } from './transfers.service';

type Captured = { sql: string; params: Record<string, unknown> };

describe('TransfersService (alcance por rol)', () => {
  let dataSource: DataSource;
  let captured: Captured[];
  let rawRows: Record<string, unknown>[];

  beforeAll(async () => {
    // Referencias para que las entidades queden registradas
    void [CaseTransfer, Case, Participant, User];
    dataSource = new DataSource({
      type: 'mysql',
      database: 'unused', // nunca se conecta
      entities: getMetadataArgsStorage().tables.map(
        (t) => t.target as () => unknown,
      ),
    });
    // Solo construye metadatos: no abre ninguna conexión a base de datos
    await (
      dataSource as unknown as { buildMetadatas: () => Promise<void> }
    ).buildMetadatas();
  });

  beforeEach(() => {
    captured = [];
    rawRows = [];
    const record = function (this: SelectQueryBuilder<object>) {
      const [sql, params] = this.getQueryAndParameters();
      captured.push({ sql, params: params as unknown as Record<string, unknown> });
      return Promise.resolve(rawRows);
    };
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawMany')
      .mockImplementation(record as never);
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawOne')
      .mockImplementation(function (this: SelectQueryBuilder<object>) {
        const [sql, params] = this.getQueryAndParameters();
        captured.push({
          sql,
          params: params as unknown as Record<string, unknown>,
        });
        return Promise.resolve(rawRows[0]);
      } as never);
  });

  afterEach(() => jest.restoreAllMocks());

  const user = (role: Role, id = 10, countryId?: number) =>
    Object.assign(new User(), { id, countryId, role: { name: role } });
  const service = () => new TransfersService(dataSource);
  const allSql = () => captured.map((c) => c.sql).join('\n');
  const allParams = () => JSON.stringify(captured.map((c) => c.params));

  it('ADMIN no tiene restricción territorial ni de asignación', async () => {
    await service().list(user(Role.ADMIN), {});
    expect(allSql()).not.toMatch(/country_id`\s*=\s*\?/);
    expect(allSql()).not.toMatch(/assigned_to_id/);
  });

  it.each([Role.ADMIN_COUNTRY, Role.SUPERVISOR, Role.COORDINADOR])(
    '%s se limita al país del usuario autenticado',
    async (role) => {
      await service().list(user(role, 10, 3), {});
      expect(allSql()).toMatch(/country_id/);
      expect(allParams()).toContain('3');
    },
  );

  it('el filtro countryId no amplía el alcance de un rol con país', async () => {
    await service().list(user(Role.SUPERVISOR, 10, 3), { countryId: 99 });
    // Ambas condiciones (AND): su país y el filtro pedido
    expect(allParams()).toContain('3');
    expect(allParams()).toContain('99');
    expect(allSql()).toMatch(/country_id`\s*=\s*\?\s+AND[\s\S]*country_id`\s*=\s*\?/);
  });

  it.each([Role.SUPERVISOR, Role.COORDINADOR, Role.ADMIN_COUNTRY])(
    '%s sin país asignado es denegado',
    async (role) => {
      await expect(service().list(user(role), {})).rejects.toThrow(
        /país asignado/,
      );
    },
  );

  it.each([
    Role.PSICOLOGO,
    Role.ORIENTADOR,
    Role.TRABAJO_SOCIAL,
    Role.USER,
  ])('%s solo ve casos que tiene asignados hoy', async (role) => {
    await service().list(user(role, 42), {});
    expect(allSql()).toMatch(/assigned_to_id`\s*=\s*\?/);
    expect(allSql()).toMatch(/assigned_to_id`\s+IS NULL/);
    expect(allParams()).toContain('42');
    expect(allSql()).not.toMatch(/`p`\.`country_id`\s*=\s*\?/);
  });

  it('no permite elegir otro usuario como alcance desde los filtros', async () => {
    await service().list(user(Role.PSICOLOGO, 42), { toUserId: 7 });
    // El alcance sigue siendo el del usuario autenticado
    expect(allParams()).toContain('42');
  });

  it('pagina y ordena en SQL, sin traer todo el historial', async () => {
    await service().list(user(Role.ADMIN), { page: 3, limit: 25, order: 'DESC' });
    const select = captured[0].sql;
    expect(select).toMatch(/ORDER BY effectiveAt DESC/);
    expect(select).toMatch(/LIMIT 25 OFFSET 50/);
  });

  it('el detalle fuera del alcance responde 404', async () => {
    rawRows = [];
    await expect(
      service().findOne(5, user(Role.PSICOLOGO, 42)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('la trazabilidad de un caso inaccesible responde 404', async () => {
    rawRows = [];
    await expect(
      service().timeline('CASE', 9, user(Role.PSICOLOGO, 42)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('no expone datos personales innecesarios (solo id y nombre)', async () => {
    await service().list(user(Role.ADMIN), {});
    const sql = captured[0].sql;
    expect(sql).not.toMatch(/email|document_number|password|phone/i);
  });

  it('las personas de los filtros respetan el alcance del usuario', async () => {
    await service().people(user(Role.PSICOLOGO, 42));
    expect(captured).toHaveLength(3);
    for (const c of captured) {
      expect(c.sql).toMatch(/assigned_to_id`\s*=\s*\?/);
      expect(c.sql).not.toMatch(/email|password/i);
    }
  });

  it('es de solo lectura: ninguna consulta modifica datos', async () => {
    await service().list(user(Role.ADMIN), {});
    await service().summary(user(Role.ADMIN), {});
    expect(allSql()).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
  });
});
