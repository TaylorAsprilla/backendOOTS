import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import {
  CaseTransfer,
  TransferStatus,
} from '../cases/entities/case-transfer.entity';
import { Case } from '../participants/entities/case.entity';
import { Role } from '../common/enums/role.enum';
import { getScopedCountryId } from '../common/utils/country-access';
import { applyCaseCountryScope } from '../common/utils/responsible-scope';
import { Country } from '../catalogs/entities/country.entity';
import { User } from '../users/entities/user.entity';
import { ListTransfersDto, TransferSummaryDto } from './dto/list-transfers.dto';

export type TransferEntityType = 'CASE' | 'PARTICIPANT';

/** Instante real del movimiento: la aprobación; en registros antiguos, su fecha. */
const EFFECTIVE_AT =
  "CASE WHEN t.status = 'APPROVED' THEN COALESCE(t.reviewed_at, t.created_at) ELSE t.created_at END";

type Raw = Record<string, unknown>;

/**
 * Consulta de solo lectura del historial de transferencias.
 *
 * Reutiliza `case_transfers` (el registro de auditoría del flujo existente):
 * no escribe ni modifica nada. El alcance de cada usuario se resuelve en
 * `applyScope`, único punto de autorización de todas las consultas.
 */
@Injectable()
export class TransfersService {
  constructor(private readonly dataSource: DataSource) {}

  // ───────────────────────────── Autorización ─────────────────────────────

  /**
   * Limita la consulta a lo que `user` puede ver. Espera los alias `c` (caso)
   * y `p` (participante).
   * - ADMIN: sin límite.
   * - ADMIN_COUNTRY, SUPERVISOR, COORDINADOR: solo su país (participante de su
   *   país y profesional a cargo del caso de su país; ver responsible-scope.ts).
   * - Resto (PSICOLOGO, ORIENTADOR, TRABAJO_SOCIAL, USER): solo los casos que
   *   tienen asignados hoy (responsable actual = assignedToId, o quien lo creó
   *   si nunca se asignó).
   */
  private applyScope<T extends object>(
    qb: SelectQueryBuilder<T>,
    user: User,
  ): SelectQueryBuilder<T> {
    if (user.role?.name === Role.ADMIN) return qb;

    if (getScopedCountryId(user) !== undefined) {
      // Participante de su país y profesional a cargo del caso de su país
      return applyCaseCountryScope(qb, user, 'c', 'p');
    }

    return qb.andWhere(
      '(c.assignedToId = :scopeUserId OR (c.assignedToId IS NULL AND c.createdById = :scopeUserId))',
      { scopeUserId: Number(user.id) },
    );
  }

  // ─────────────────────────────── Consultas ──────────────────────────────

  private baseQuery(user: User): SelectQueryBuilder<CaseTransfer> {
    const qb = this.dataSource
      .getRepository(CaseTransfer)
      .createQueryBuilder('t')
      // La trazabilidad no debe desaparecer si luego se elimina el participante
      .withDeleted()
      .innerJoin('t.case', 'c')
      .innerJoin('c.participant', 'p')
      .leftJoin('p.country', 'co')
      .leftJoin('t.fromUser', 'fu')
      .leftJoin('t.toUser', 'tu')
      .leftJoin('t.transferredBy', 'rb')
      .leftJoin('t.reviewedBy', 'vb');
    return this.applyScope(qb, user);
  }

  private applyFilters(
    qb: SelectQueryBuilder<CaseTransfer>,
    q: Partial<ListTransfersDto>,
  ): SelectQueryBuilder<CaseTransfer> {
    if (q.status && q.status !== 'ALL') {
      qb.andWhere('t.status = :status', { status: q.status });
    }
    if (q.from) {
      qb.andWhere(`${EFFECTIVE_AT} >= :from`, { from: this.dayStart(q.from) });
    }
    if (q.to) {
      qb.andWhere(`${EFFECTIVE_AT} < :to`, { to: this.dayEndExclusive(q.to) });
    }
    if (q.transferredById) {
      qb.andWhere('t.transferredById = :transferredById', {
        transferredById: q.transferredById,
      });
    }
    if (q.fromUserId) {
      qb.andWhere('t.fromUserId = :fromUserId', { fromUserId: q.fromUserId });
    }
    if (q.toUserId) {
      qb.andWhere('t.toUserId = :toUserId', { toUserId: q.toUserId });
    }
    if (q.participantId) {
      qb.andWhere('p.id = :participantId', { participantId: q.participantId });
    }
    if (q.caseId) {
      qb.andWhere('c.id = :caseId', { caseId: q.caseId });
    }
    // Se combina (AND) con el alcance: nunca lo amplía
    if (q.countryId) {
      qb.andWhere('p.countryId = :filterCountryId', {
        filterCountryId: q.countryId,
      });
    }
    const term = q.search?.trim();
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
      qb.andWhere(
        `(p.firstName LIKE :like OR p.firstLastName LIKE :like
          OR CONCAT_WS(' ', p.firstName, p.firstLastName) LIKE :like
          OR p.documentNumber LIKE :like OR c.caseNumber LIKE :like
          OR CAST(c.id AS CHAR) = :exact)`,
        { like, exact: term },
      );
    }
    return qb;
  }

  private listColumns(qb: SelectQueryBuilder<CaseTransfer>) {
    return qb
      .select('t.id', 'id')
      .addSelect('t.status', 'status')
      .addSelect('t.caseId', 'caseId')
      .addSelect('t.reason', 'reason')
      .addSelect('t.createdAt', 'requestedAt')
      .addSelect('t.reviewedAt', 'reviewedAt')
      .addSelect(EFFECTIVE_AT, 'effectiveAt')
      .addSelect('c.caseNumber', 'caseNumber')
      .addSelect('p.id', 'participantId')
      .addSelect('p.firstName', 'pFirstName')
      .addSelect('p.firstLastName', 'pFirstLastName')
      .addSelect('p.countryId', 'countryId')
      .addSelect('co.name', 'countryName')
      .addSelect('fu.id', 'fromId')
      .addSelect('fu.firstName', 'fromFirstName')
      .addSelect('fu.firstLastName', 'fromFirstLastName')
      .addSelect('tu.id', 'toId')
      .addSelect('tu.firstName', 'toFirstName')
      .addSelect('tu.firstLastName', 'toFirstLastName')
      .addSelect('rb.id', 'byId')
      .addSelect('rb.firstName', 'byFirstName')
      .addSelect('rb.firstLastName', 'byFirstLastName')
      .addSelect('vb.id', 'approvedById')
      .addSelect('vb.firstName', 'approvedByFirstName')
      .addSelect('vb.firstLastName', 'approvedByFirstLastName');
  }

  /** Lista paginada (la paginación y el orden se resuelven en SQL). */
  async list(user: User, q: ListTransfersDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const dir = q.order === 'ASC' ? 'ASC' : 'DESC';

    const filtered = () => this.applyFilters(this.baseQuery(user), q);

    const [rows, countRow] = await Promise.all([
      this.listColumns(filtered())
        .orderBy('effectiveAt', dir)
        .addOrderBy('t.id', dir)
        .offset((page - 1) * limit)
        .limit(limit)
        .getRawMany<Raw>(),
      filtered()
        .select('COUNT(t.id)', 'n')
        .getRawOne<{ n: string }>(),
    ]);

    const total = Number(countRow?.n ?? 0);
    return {
      items: rows.map((r) => this.toListItem(r)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
      updatedAt: new Date(),
    };
  }

  /** Indicadores del alcance del usuario (los movimientos son los aprobados). */
  async summary(user: User, q: TransferSummaryDto) {
    const scoped = () =>
      this.applyFilters(this.baseQuery(user), {
        countryId: q.countryId,
      });
    const approved = () =>
      scoped().andWhere('t.status = :approvedStatus', {
        approvedStatus: TransferStatus.APPROVED,
      });

    // Período: el elegido o, si no hay, los últimos 30 días
    const to = q.to ?? new Date().toISOString().slice(0, 10);
    const from =
      q.from ??
      new Date(new Date(`${to}T00:00:00Z`).getTime() - 29 * 86_400_000)
        .toISOString()
        .slice(0, 10);

    const [totals, period, byStatus] = await Promise.all([
      approved()
        .select('COUNT(t.id)', 'transfers')
        .addSelect('COUNT(DISTINCT p.id)', 'participants')
        .addSelect('COUNT(DISTINCT c.id)', 'cases')
        .getRawOne<Record<string, string>>(),
      approved()
        .andWhere(`${EFFECTIVE_AT} >= :pFrom`, {
          pFrom: this.dayStart(from),
        })
        .andWhere(`${EFFECTIVE_AT} < :pTo`, { pTo: this.dayEndExclusive(to) })
        .select('COUNT(t.id)', 'n')
        .getRawOne<{ n: string }>(),
      scoped()
        .select('t.status', 'status')
        .addSelect('COUNT(t.id)', 'n')
        .groupBy('t.status')
        .getRawMany<{ status: TransferStatus; n: string }>(),
    ]);

    return {
      total: Number(totals?.transfers ?? 0),
      // Las transferencias son de casos; el participante se mueve con su caso
      participantsAffected: Number(totals?.participants ?? 0),
      casesTransferred: Number(totals?.cases ?? 0),
      period: { from, to, count: Number(period?.n ?? 0) },
      byStatus: Object.fromEntries(
        byStatus.map((r) => [r.status, Number(r.n)]),
      ),
      updatedAt: new Date(),
    };
  }

  /**
   * Personas que aparecen en transferencias del alcance del usuario, para
   * llenar los filtros sin exigir permiso de listar usuarios. Solo id y nombre.
   */
  async people(user: User) {
    const run = async (alias: 'fu' | 'tu' | 'rb') => {
      const rows = await this.baseQuery(user)
        .select(`${alias}.id`, 'id')
        .addSelect(`${alias}.firstName`, 'firstName')
        .addSelect(`${alias}.firstLastName`, 'firstLastName')
        .andWhere(`${alias}.id IS NOT NULL`)
        .distinct(true)
        .getRawMany<Raw>();
      return rows
        .map((r) => this.user(r, ''))
        .filter((p): p is { id: number; name: string } => p !== null)
        .sort((a, b) => a.name.localeCompare(b.name));
    };
    const [previousResponsible, newResponsible, requestedBy] =
      await Promise.all([run('fu'), run('tu'), run('rb')]);
    return { previousResponsible, newResponsible, requestedBy };
  }

  /** Resuelve nombres de país; devuelve una función id → nombre (o null). */
  private async countryNames(
    ids: unknown[],
  ): Promise<(id: unknown) => string | null> {
    const unique = [
      ...new Set(ids.filter((v) => v != null).map((v) => Number(v))),
    ];
    const rows = unique.length
      ? await this.dataSource
          .getRepository(Country)
          .createQueryBuilder('co')
          .where('co.id IN (:...ids)', { ids: unique })
          .getMany()
      : [];
    const byId = new Map(rows.map((c) => [c.id, c.name]));
    return (id) => (id == null ? null : (byId.get(Number(id)) ?? null));
  }

  /** Detalle de una transferencia dentro del alcance; fuera de él es 404. */
  async findOne(id: number, user: User) {
    const row = await this.listColumns(this.baseQuery(user))
      .addSelect('t.workSummary', 'workSummary')
      .addSelect('t.assessment', 'assessment')
      .addSelect('t.achievements', 'achievements')
      .addSelect('t.recommendations', 'recommendations')
      .addSelect('t.reportedAt', 'reportedAt')
      .addSelect('t.reviewNote', 'reviewNote')
      .addSelect('t.selfApproved', 'selfApproved')
      .addSelect('t.requestedByRole', 'requestedByRole')
      .addSelect('t.fromCountryId', 'fromCountryId')
      .addSelect('t.toCountryId', 'toCountryId')
      .andWhere('t.id = :id', { id })
      .getRawOne<Raw>();
    if (!row) throw new NotFoundException(`Transferencia ${id} no encontrada`);

    const timeline = await this.timeline('CASE', Number(row.caseId), user);
    const countryName = await this.countryNames([
      row.fromCountryId,
      row.toCountryId,
    ]);
    return {
      ...this.toListItem(row),
      report: {
        workSummary: row.workSummary ?? null,
        assessment: row.assessment ?? null,
        achievements: row.achievements ?? null,
        recommendations: row.recommendations ?? null,
        reportedAt: row.reportedAt ?? null,
        reviewNote: row.reviewNote ?? null,
        selfApproved: !!Number(row.selfApproved),
        requestedByRole: row.requestedByRole ?? null,
        fromCountryId: row.fromCountryId ?? null,
        toCountryId: row.toCountryId ?? null,
        fromCountryName: countryName(row.fromCountryId),
        toCountryName: countryName(row.toCountryId),
      },
      timeline,
    };
  }

  /**
   * Línea de tiempo cronológica de un caso o de todos los casos de un
   * participante. Solo muestra registros reales: `case_transfers` y el alta
   * del caso. Si falta un dato (registros antiguos) se devuelve null.
   */
  async timeline(
    entityType: TransferEntityType,
    entityId: number,
    user: User,
  ) {
    const cases = await this.visibleCases(entityType, entityId, user);
    if (cases.length === 0) {
      throw new NotFoundException('Registro no encontrado');
    }

    const caseIds = cases.map((c) => Number(c.id));
    const transfers = await this.listColumns(this.baseQuery(user))
      .andWhere('c.id IN (:...caseIds)', { caseIds })
      .orderBy('effectiveAt', 'ASC')
      .addOrderBy('t.id', 'ASC')
      .getRawMany<Raw>();

    const initial = cases.map((c) => ({
      kind: 'INITIAL' as const,
      at: c.createdAt as Date,
      caseId: Number(c.id),
      caseNumber: (c.caseNumber as string) ?? null,
      responsible: this.user(c, 'creator'),
    }));
    const moves = transfers.map((r) => ({
      kind: 'TRANSFER' as const,
      ...this.toListItem(r),
    }));

    const events = [...initial, ...moves].sort(
      (a, b) => new Date(a.at).getTime() - new Date(b.at).getTime(),
    );
    return {
      entityType,
      entityId,
      events,
    };
  }

  /** Casos del registro que el usuario puede ver (vacío = sin acceso o inexistente). */
  private async visibleCases(
    entityType: TransferEntityType,
    entityId: number,
    user: User,
  ): Promise<Raw[]> {
    const qb = this.dataSource
      .getRepository(Case)
      .createQueryBuilder('c')
      .withDeleted()
      .innerJoin('c.participant', 'p')
      .leftJoin('c.createdBy', 'cr')
      .select('c.id', 'id')
      .addSelect('c.caseNumber', 'caseNumber')
      .addSelect('c.createdAt', 'createdAt')
      .addSelect('cr.id', 'creatorId')
      .addSelect('cr.firstName', 'creatorFirstName')
      .addSelect('cr.firstLastName', 'creatorFirstLastName')
      .orderBy('c.id', 'ASC');
    if (entityType === 'CASE') {
      qb.where('c.id = :entityId', { entityId });
    } else {
      qb.where('p.id = :entityId', { entityId });
    }
    return this.applyScope(qb, user).getRawMany<Raw>();
  }

  // ───────────────────────────── Presentación ─────────────────────────────

  /** Solo id y nombre: no se expone más información personal de la necesaria. */
  private user(r: Raw, prefix: string) {
    const id = r[`${prefix}Id`];
    if (id == null) return null;
    const first = r[`${prefix}FirstName`] as string | undefined;
    const last = r[`${prefix}FirstLastName`] as string | undefined;
    return {
      id: Number(id),
      name: [first, last].filter(Boolean).join(' '),
    };
  }

  private toListItem(r: Raw) {
    return {
      id: Number(r.id),
      // Hoy solo se transfieren casos; el participante se mueve con su caso
      type: 'CASE' as const,
      status: r.status as TransferStatus,
      at: r.effectiveAt as Date,
      requestedAt: r.requestedAt as Date,
      reviewedAt: (r.reviewedAt as Date | null) ?? null,
      caseId: Number(r.caseId),
      caseNumber: (r.caseNumber as string | null) ?? null,
      participant: {
        id: Number(r.participantId),
        name: [r.pFirstName, r.pFirstLastName].filter(Boolean).join(' '),
      },
      country: r.countryId
        ? { id: Number(r.countryId), name: (r.countryName as string) ?? null }
        : null,
      // null = dato no registrado (transferencias anteriores al registro completo)
      previousResponsible: this.user(r, 'from'),
      newResponsible: this.user(r, 'to'),
      requestedBy: this.user(r, 'by'),
      approvedBy: this.user(r, 'approvedBy'),
      reason: (r.reason as string | null) ?? null,
    };
  }

  private dayStart(day: string): Date {
    return new Date(`${day.slice(0, 10)}T00:00:00.000Z`);
  }

  private dayEndExclusive(day: string): Date {
    const d = this.dayStart(day);
    d.setUTCDate(d.getUTCDate() + 1);
    return d;
  }
}
