import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, SelectQueryBuilder } from 'typeorm';
import {
  CaseTransfer,
  TransferStatus,
} from '../cases/entities/case-transfer.entity';
import { CaseStatus } from '../common/enums';
import { getAdminCountryId } from '../common/utils/country-access';
import {
  applyCaseCountryScope,
  applyParticipantCountryScope,
} from '../common/utils/responsible-scope';
import { Case } from '../participants/entities/case.entity';
import { Participant } from '../participants/entities/participant.entity';
import { User } from '../users/entities/user.entity';
import { MyStatsQueryDto } from './dto/my-work.dto';

type Raw = Record<string, unknown>;

/** Días sin nota de progreso para considerar inactivo un caso abierto. */
export const INACTIVE_DAYS = 30;
/** Días que muestra el calendario de "Mi día", contando hoy. */
export const UPCOMING_DAYS = 7;

const DAY_MS = 86_400_000;

export const addDays = (day: string, days: number): string =>
  new Date(new Date(`${day}T00:00:00Z`).getTime() + days * DAY_MS)
    .toISOString()
    .slice(0, 10);

export const serverToday = (): string => new Date().toISOString().slice(0, 10);

/**
 * Trabajo del usuario autenticado (solo lectura): cifras del panel, "Mi día"
 * y citas para la agenda. Todo se calcula en SQL, sin traer listados completos.
 *
 * Alcance (el mismo de "Mis casos"): ADMIN_COUNTRY ve su país; el resto, los
 * casos de los que es responsable hoy. Sale del usuario autenticado.
 */
@Injectable()
export class MyWorkService {
  constructor(private readonly dataSource: DataSource) {}

  /** Casos del alcance del usuario. Alias: `c` (caso) y `p` (participante). */
  private cases(user: User): SelectQueryBuilder<Case> {
    const qb = this.dataSource
      .getRepository(Case)
      .createQueryBuilder('c')
      .innerJoin('c.participant', 'p');
    if (getAdminCountryId(user) !== undefined) {
      // Su país: participante de su país y profesional a cargo de su país
      return applyCaseCountryScope(qb, user, 'c', 'p');
    }
    return qb.where(
      '(c.assignedToId = :scopeUserId OR (c.assignedToId IS NULL AND c.createdById = :scopeUserId))',
      { scopeUserId: Number(user.id) },
    );
  }

  /** Cifras del panel; con año y mes, solo lo creado en ese mes. */
  async stats(user: User, q: MyStatsQueryDto) {
    const today = q.today ?? serverToday();
    const year = q.year ?? Number(today.slice(0, 4));
    const range =
      q.year && q.month
        ? {
            from: new Date(Date.UTC(q.year, q.month - 1, 1)),
            to: new Date(Date.UTC(q.year, q.month, 1)),
          }
        : null;

    const scoped = () => {
      const qb = this.cases(user);
      if (range) {
        qb.andWhere('c.createdAt >= :rangeFrom AND c.createdAt < :rangeTo', {
          rangeFrom: range.from,
          rangeTo: range.to,
        });
      }
      return qb;
    };

    const participants = this.dataSource
      .getRepository(Participant)
      .createQueryBuilder('p');
    if (getAdminCountryId(user) !== undefined) {
      applyParticipantCountryScope(participants, user, 'p');
    } else {
      participants.where(
        '(p.assignedToId = :scopeUserId OR (p.assignedToId IS NULL AND p.registeredById = :scopeUserId))',
        { scopeUserId: Number(user.id) },
      );
    }
    if (range) {
      participants.andWhere(
        'p.createdAt >= :rangeFrom AND p.createdAt < :rangeTo',
        { rangeFrom: range.from, rangeTo: range.to },
      );
    }

    const [byStatus, followUps, byMonth, recent, totalParticipants] =
      await Promise.all([
        scoped()
          .select('c.status', 'status')
          .addSelect('COUNT(c.id)', 'n')
          .groupBy('c.status')
          .getRawMany<{ status: CaseStatus; n: string }>(),
        scoped()
          .innerJoin('c.followUpPlans', 'fp')
          .andWhere('c.status <> :closed', { closed: CaseStatus.CLOSED })
          .andWhere('fp.appointmentDate IS NOT NULL')
          .andWhere('fp.appointmentDate <= :today', { today })
          .select('COUNT(DISTINCT c.id)', 'n')
          .getRawOne<{ n: string }>(),
        scoped()
          .andWhere('c.createdAt >= :yearFrom AND c.createdAt < :yearTo', {
            yearFrom: new Date(Date.UTC(year, 0, 1)),
            yearTo: new Date(Date.UTC(year + 1, 0, 1)),
          })
          .select("DATE_FORMAT(c.createdAt, '%Y-%m')", 'ym')
          .addSelect('COUNT(c.id)', 'created')
          .addSelect(
            `SUM(CASE WHEN c.status = '${CaseStatus.CLOSED}' THEN 1 ELSE 0 END)`,
            'closed',
          )
          .groupBy('ym')
          .getRawMany<{ ym: string; created: string; closed: string }>(),
        scoped()
          .select('c.id', 'id')
          .addSelect('c.caseNumber', 'caseNumber')
          .addSelect('c.status', 'status')
          .addSelect('c.createdAt', 'createdAt')
          .addSelect('p.firstName', 'firstName')
          .addSelect('p.firstLastName', 'firstLastName')
          .orderBy('c.createdAt', 'DESC')
          .limit(5)
          .getRawMany<Raw>(),
        participants.getCount(),
      ]);

    const statusCount = Object.fromEntries(
      byStatus.map((row) => [row.status, Number(row.n)]),
    ) as Partial<Record<CaseStatus, number>>;
    const totalCases = Object.values(statusCount).reduce((a, b) => a + b, 0);

    return {
      totalParticipants,
      totalCases,
      byStatus: statusCount,
      closedCases: statusCount[CaseStatus.CLOSED] ?? 0,
      openCases: totalCases - (statusCount[CaseStatus.CLOSED] ?? 0),
      pendingFollowUps: Number(followUps?.n ?? 0),
      year,
      byMonth: byMonth.map((row) => ({
        month: row.ym,
        created: Number(row.created),
        closed: Number(row.closed),
      })),
      recentCases: recent.map((row) => ({
        id: Number(row.id),
        caseNumber: (row.caseNumber as string | null) ?? null,
        status: row.status as CaseStatus,
        createdAt: row.createdAt as Date,
        participant: { fullName: this.name(row) },
      })),
    };
  }

  private appointmentsQuery(user: User): SelectQueryBuilder<Case> {
    return this.cases(user)
      .innerJoin('c.followUpPlans', 'fp')
      .andWhere('c.status <> :closed', { closed: CaseStatus.CLOSED })
      .andWhere('fp.appointmentDate IS NOT NULL')
      .select('fp.id', 'id')
      .addSelect("DATE_FORMAT(fp.appointmentDate, '%Y-%m-%d')", 'date')
      .addSelect('fp.appointmentTime', 'time')
      .addSelect('c.id', 'caseId')
      .addSelect('c.caseNumber', 'caseNumber')
      .addSelect('p.id', 'participantId')
      .addSelect('p.firstName', 'firstName')
      .addSelect('p.firstLastName', 'firstLastName')
      .orderBy('fp.appointmentDate', 'ASC')
      .addOrderBy('fp.appointmentTime', 'ASC');
  }

  private toAppointment(row: Raw, today: string) {
    const date = row.date as string;
    return {
      id: Number(row.id),
      date,
      time: row.time ? String(row.time).slice(0, 5) : null,
      overdue: date < today,
      caseId: Number(row.caseId),
      caseNumber: (row.caseNumber as string | null) ?? null,
      participant: { id: Number(row.participantId), name: this.name(row) },
    };
  }

  /** Qué atender hoy: citas vencidas y próximas, casos inactivos e informes por elaborar. */
  async day(user: User, todayParam?: string) {
    const today = todayParam ?? serverToday();
    // Hoy y los seis días siguientes: un cuadro por día en el calendario
    const until = addDays(today, UPCOMING_DAYS - 1);
    const cutoff = new Date(
      new Date(`${today}T00:00:00Z`).getTime() - INACTIVE_DAYS * DAY_MS,
    );
    const LIST_LIMIT = 20;

    const [appointments, inactive, pendingTransferReports] = await Promise.all([
      this.appointmentsQuery(user)
        .andWhere('fp.appointmentDate <= :until', { until })
        .limit(50)
        .getRawMany<Raw>(),
      this.cases(user)
        .leftJoin('c.progressNotes', 'pn')
        .andWhere('c.status <> :closed', { closed: CaseStatus.CLOSED })
        .select('c.id', 'caseId')
        .addSelect('c.caseNumber', 'caseNumber')
        .addSelect('p.id', 'participantId')
        .addSelect('p.firstName', 'firstName')
        .addSelect('p.firstLastName', 'firstLastName')
        .addSelect('COALESCE(MAX(pn.createdAt), c.createdAt)', 'lastActivity')
        .groupBy('c.id')
        .addGroupBy('p.id')
        .having('lastActivity < :cutoff', { cutoff })
        .orderBy('lastActivity', 'ASC')
        .limit(LIST_LIMIT + 1)
        .getRawMany<Raw>(),
      this.dataSource.getRepository(CaseTransfer).count({
        where: {
          status: TransferStatus.AWAITING_REPORT,
          fromUserId: Number(user.id),
        },
      }),
    ]);

    return {
      today,
      upcomingDays: UPCOMING_DAYS,
      inactiveDays: INACTIVE_DAYS,
      appointments: appointments.map((row) => this.toAppointment(row, today)),
      inactiveCases: inactive.slice(0, LIST_LIMIT).map((row) => ({
        caseId: Number(row.caseId),
        caseNumber: (row.caseNumber as string | null) ?? null,
        participant: { id: Number(row.participantId), name: this.name(row) },
        lastActivity: row.lastActivity as Date,
      })),
      moreInactiveCases: inactive.length > LIST_LIMIT,
      pendingTransferReports,
    };
  }

  /** Citas de seguimiento de casos abiertos en un rango (agenda). */
  async appointments(user: User, from: string, to: string) {
    const days =
      (new Date(`${to}T00:00:00Z`).getTime() -
        new Date(`${from}T00:00:00Z`).getTime()) /
      DAY_MS;
    if (!Number.isFinite(days) || days < 0 || days > 100) {
      throw new BadRequestException(
        'El rango de fechas debe ser válido y de máximo 100 días',
      );
    }
    const rows = await this.appointmentsQuery(user)
      .andWhere('fp.appointmentDate >= :from AND fp.appointmentDate <= :to', {
        from,
        to,
      })
      .limit(500)
      .getRawMany<Raw>();
    const today = serverToday();
    return { from, to, appointments: rows.map((r) => this.toAppointment(r, today)) };
  }

  private name(row: Raw): string {
    return [row.firstName, row.firstLastName].filter(Boolean).join(' ');
  }
}
