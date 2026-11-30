import { BadRequestException } from '@nestjs/common';
import { DataSource, SelectQueryBuilder, getMetadataArgsStorage } from 'typeorm';
import { CaseTransfer } from '../cases/entities/case-transfer.entity';
import { Role } from '../common/enums/role.enum';
import { NotificationsService } from '../notifications/notifications.service';
import { Case } from '../participants/entities/case.entity';
import { Participant } from '../participants/entities/participant.entity';
import { User } from '../users/entities/user.entity';
import { MyWorkService, addDays } from './my-work.service';
import { RemindersService } from './reminders.service';

describe('Mi trabajo', () => {
  let dataSource: DataSource;
  let sql: string[];
  let params: unknown[][];
  let rawMany: Record<string, unknown>[][];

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
    sql = [];
    params = [];
    rawMany = [];
    const capture = (qb: SelectQueryBuilder<object>) => {
      const [text, values] = qb.getQueryAndParameters();
      sql.push(text);
      params.push(values);
    };
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawMany')
      .mockImplementation(function (this: SelectQueryBuilder<object>) {
        capture(this);
        return Promise.resolve(rawMany.shift() ?? []);
      } as never);
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getRawOne')
      .mockImplementation(function (this: SelectQueryBuilder<object>) {
        capture(this);
        return Promise.resolve({ n: '0' });
      } as never);
    jest
      .spyOn(SelectQueryBuilder.prototype, 'getCount')
      .mockImplementation(function (this: SelectQueryBuilder<object>) {
        capture(this);
        return Promise.resolve(0);
      } as never);
    jest
      .spyOn(dataSource.getRepository(CaseTransfer), 'count')
      .mockResolvedValue(2);
  });

  afterEach(() => jest.restoreAllMocks());

  const user = (role: Role, id = 42, countryId?: number) =>
    Object.assign(new User(), { id, countryId, role: { name: role } });
  const allSql = () => sql.join('\n');
  const allParams = () => JSON.stringify(params);

  describe('MyWorkService', () => {
    const service = () => new MyWorkService(dataSource);

    it.each([Role.PSICOLOGO, Role.TRABAJO_SOCIAL, Role.SUPERVISOR, Role.ADMIN])(
      '%s ve solo los casos de los que es responsable',
      async (role) => {
        await service().stats(user(role, 42, 3), {});
        for (const text of sql.filter((s) => s.includes('`cases`'))) {
          expect(text).toMatch(/assigned_to_id` = \?/);
          expect(text).toMatch(/assigned_to_id` IS NULL AND `c`.`created_by_id` = \?/);
        }
        expect(allParams()).toContain('42');
      },
    );

    it('ADMIN_COUNTRY ve su país', async () => {
      await service().stats(user(Role.ADMIN_COUNTRY, 99, 3), {});
      for (const text of sql) expect(text).toMatch(/`p`.`country_id` = \?/);
      expect(allSql()).not.toMatch(/assigned_to_id` = \?/);
    });

    it('cuenta los participantes por responsable actual, no solo por quien los registró', async () => {
      await service().stats(user(Role.TRABAJO_SOCIAL), {});
      const participants = sql.find((s) => s.includes('FROM `participants`'));
      expect(participants).toMatch(/assigned_to_id` = \?/);
      expect(participants).toMatch(/registered_by_id` = \?/);
    });

    it('calcula las cifras con agregados, sin traer el listado de casos', async () => {
      const result = await service().stats(user(Role.PSICOLOGO), {
        year: 2026,
        month: 3,
      });
      expect(allSql()).toMatch(/COUNT\(/);
      expect(allSql()).toMatch(/GROUP BY/);
      expect(allSql()).toMatch(/LIMIT 5/);
      expect(result).toMatchObject({ totalCases: 0, openCases: 0, year: 2026 });
    });

    it('"Mi día" marca las citas vencidas y limita las listas', async () => {
      rawMany = [
        [
          { id: 1, date: '2026-03-01', time: '09:30:00', caseId: 7, participantId: 3, firstName: 'Ana', firstLastName: 'Pérez' },
          { id: 2, date: '2026-03-05', time: null, caseId: 8, participantId: 4, firstName: 'Luis', firstLastName: 'Gómez' },
        ],
        [],
      ];
      const day = await service().day(user(Role.PSICOLOGO), '2026-03-03');
      expect(day.appointments).toEqual([
        expect.objectContaining({ id: 1, overdue: true, time: '09:30', participant: { id: 3, name: 'Ana Pérez' } }),
        expect.objectContaining({ id: 2, overdue: false, time: null }),
      ]);
      expect(day.pendingTransferReports).toBe(2);
      expect(allSql()).toMatch(/LIMIT 50/);
      expect(allSql()).toMatch(/HAVING/);
      // Solo casos abiertos; hoy y los seis días siguientes (7 cuadros del calendario)
      expect(allParams()).toContain('closed');
      expect(allParams()).toContain(addDays('2026-03-03', 6));
      expect(allParams()).not.toContain(addDays('2026-03-03', 7));
    });

    it('la agenda valida el rango de fechas', async () => {
      await expect(
        service().appointments(user(Role.PSICOLOGO), '2026-03-10', '2026-03-01'),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service().appointments(user(Role.PSICOLOGO), '2026-01-01', '2026-12-31'),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service().appointments(user(Role.PSICOLOGO), '2026-03-01', '2026-03-31'),
      ).resolves.toMatchObject({ from: '2026-03-01', to: '2026-03-31' });
    });

    it('es de solo lectura', async () => {
      await service().stats(user(Role.PSICOLOGO), {});
      await service().day(user(Role.PSICOLOGO));
      expect(allSql()).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
    });
  });

  describe('RemindersService', () => {
    const notify = jest.fn().mockResolvedValue(undefined);
    const service = () =>
      new RemindersService(dataSource, {
        notify,
      } as unknown as NotificationsService);

    beforeEach(() => notify.mockClear());

    it('usa la fecha local configurada y el lunes como clave semanal', () => {
      // 03:00 UTC del día 4 aún es día 3 en UTC-5
      expect(service().today(new Date('2026-03-04T03:00:00Z'))).toBe('2026-03-03');
      expect(service().weekKey('2026-03-05')).toBe('2026-03-02');
      expect(service().weekKey('2026-03-02')).toBe('2026-03-02');
      expect(service().weekKey('2026-03-08')).toBe('2026-03-02');
    });

    it('avisa al responsable de las citas de hoy y de mañana, una vez por cita y día', async () => {
      rawMany = [
        [
          { planId: 1, date: '2026-03-03', time: '09:30:00', caseId: 7, userId: 50, firstName: 'Ana', firstLastName: 'Pérez' },
          { planId: 2, date: '2026-03-04', time: null, caseId: 8, userId: 51, firstName: 'Luis', firstLastName: 'Gómez' },
        ],
        [],
      ];
      await service().run(new Date('2026-03-03T15:00:00Z'));
      expect(notify).toHaveBeenCalledTimes(2);
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientIds: [50],
          title: 'Cita de seguimiento hoy',
          message: 'Tienes una cita con Ana Pérez hoy a las 09:30.',
          actionUrl: '/cases/detail/7',
          eventKey: 'appointment:1:2026-03-03:hoy',
        }),
      );
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientIds: [51],
          eventKey: 'appointment:2:2026-03-04:mañana',
        }),
      );
      expect(params[0]).toEqual(expect.arrayContaining(['2026-03-03', '2026-03-04']));
    });

    it('agrupa los casos inactivos en un aviso semanal por profesional', async () => {
      rawMany = [
        [],
        [
          { caseId: 1, userId: 50 },
          { caseId: 2, userId: 50 },
          { caseId: 3, userId: 51 },
          { caseId: 4, userId: null },
        ],
      ];
      await service().run(new Date('2026-03-05T15:00:00Z'));
      expect(notify).toHaveBeenCalledTimes(2);
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientIds: [50],
          message: 'Tienes 2 casos abiertos sin nota en los últimos 30 días.',
          eventKey: 'inactive:2026-03-02',
        }),
      );
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientIds: [51],
          message: 'Tienes 1 caso abierto sin nota en los últimos 30 días.',
        }),
      );
    });

    it('un fallo no se propaga', async () => {
      jest
        .spyOn(SelectQueryBuilder.prototype, 'getRawMany')
        .mockRejectedValue(new Error('sin base de datos'));
      await expect(service().run()).resolves.toBeUndefined();
      expect(notify).not.toHaveBeenCalled();
    });
  });
});
