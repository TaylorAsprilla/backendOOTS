import { ForbiddenException } from '@nestjs/common';
import { EntityManager, ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import { Case } from '../../participants/entities/case.entity';
import { Participant } from '../../participants/entities/participant.entity';
import type { User } from '../../users/entities/user.entity';
import { getScopedCountryId } from './country-access';

/**
 * Alcance por país de ADMIN_COUNTRY, SUPERVISOR y COORDINADOR.
 *
 * Un registro es visible solo si se cumplen LAS DOS condiciones:
 *   1. el participante es del país del usuario, y
 *   2. el profesional a cargo también es de ese país.
 *
 * "A cargo" es el responsable actual:
 *   - de un participante: `assignedToId` o, si no hay, quien lo registró;
 *   - de un caso (y de lo que cuelga de él: transferencias, adjuntos,
 *     discusiones, supervisión, documentos): `assignedToId` o, si no hay,
 *     quien lo creó.
 *
 * Un participante de Colombia a cargo de un profesional de otro país (o de un
 * usuario sin país) queda fuera del alcance de todos los roles de país: solo
 * lo ve ADMIN. ADMIN y los roles sin alcance por país no se ven afectados.
 *
 * Excepción 2: un caso con una transferencia aprobada entre países sigue
 * siendo visible para los roles de país del país de origen y del de destino.
 *
 * Excepción: lo que el propio usuario tiene a cargo siempre es visible para
 * él, aunque el participante sea de otro país (si no, un caso recibido por
 * transferencia desde otro país quedaría inaccesible para su responsable).
 */

const PARAM = 'scopeCountryId';
const USER_PARAM = 'scopeUserId';

/**
 * SQL: el caso `alias` tuvo una transferencia aprobada cuyo país de origen o
 * destino es `:scopeCountryId`. Así, tras una transferencia entre países, los
 * roles de país de ambos lados siguen viendo el caso (y su historial).
 */
export const caseTransferredThroughCountry = (alias: string): string =>
  `EXISTS (SELECT 1 FROM case_transfers scope_t WHERE scope_t.case_id = ${alias}.id AND scope_t.status = 'APPROVED' AND (scope_t.from_country_id = :${PARAM} OR scope_t.to_country_id = :${PARAM}))`;

/** SQL: el responsable del participante `alias` es del país `:scopeCountryId`. */
export const participantResponsibleInCountry = (alias: string): string =>
  `EXISTS (SELECT 1 FROM users scope_pu WHERE scope_pu.id = COALESCE(${alias}.assignedToId, ${alias}.registeredById) AND scope_pu.country_id = :${PARAM})`;

/** SQL: el responsable del caso `alias` es del país `:scopeCountryId`. */
export const caseResponsibleInCountry = (alias: string): string =>
  `EXISTS (SELECT 1 FROM users scope_cu WHERE scope_cu.id = COALESCE(${alias}.assignedToId, ${alias}.createdById) AND scope_cu.country_id = :${PARAM})`;

/**
 * Limita una consulta de participantes al alcance del usuario. `countryId`
 * permite fijar el país cuando ya se validó (p. ej. listados "por país").
 */
export function applyParticipantCountryScope<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  user: User | undefined,
  participantAlias: string,
): SelectQueryBuilder<T> {
  const countryId = getScopedCountryId(user);
  if (countryId === undefined) return qb;
  return qb.andWhere(
    `((${participantAlias}.countryId = :${PARAM} AND ${participantResponsibleInCountry(participantAlias)})
      OR COALESCE(${participantAlias}.assignedToId, ${participantAlias}.registeredById) = :${USER_PARAM})`,
    { [PARAM]: countryId, [USER_PARAM]: Number(user?.id) },
  );
}

/** Limita una consulta de casos (con su participante unido) al alcance del usuario. */
export function applyCaseCountryScope<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  user: User | undefined,
  caseAlias: string,
  participantAlias: string,
): SelectQueryBuilder<T> {
  const countryId = getScopedCountryId(user);
  if (countryId === undefined) return qb;
  return qb.andWhere(
    `((${participantAlias}.countryId = :${PARAM} AND ${caseResponsibleInCountry(caseAlias)})
      OR COALESCE(${caseAlias}.assignedToId, ${caseAlias}.createdById) = :${USER_PARAM}
      OR ${caseTransferredThroughCountry(caseAlias)})`,
    { [PARAM]: countryId, [USER_PARAM]: Number(user?.id) },
  );
}

/** Ids de los casos de un participante que el usuario puede ver (null = todos). */
export async function visibleCaseIdsOfParticipant(
  manager: EntityManager,
  user: User | undefined,
  participantId: number,
): Promise<Set<number> | null> {
  if (getScopedCountryId(user) === undefined) return null;
  const qb = manager
    .createQueryBuilder(Case, 'scope_c')
    .innerJoin('scope_c.participant', 'scope_cp')
    .where('scope_c.participantId = :scopeParticipantId', {
      scopeParticipantId: Number(participantId),
    })
    .select('scope_c.id', 'id');
  const rows = await applyCaseCountryScope(
    qb,
    user,
    'scope_c',
    'scope_cp',
  ).getRawMany<{ id: number }>();
  return new Set(rows.map((row) => Number(row.id)));
}

const DENIED = 'Solo puede acceder a datos de su país';

/** true si el participante está en el alcance por país del usuario. */
export async function isParticipantInScope(
  manager: EntityManager,
  user: User | undefined,
  participantId: number | null | undefined,
): Promise<boolean> {
  if (getScopedCountryId(user) === undefined) return true;
  if (!participantId) return false;
  const qb = manager
    .createQueryBuilder(Participant, 'scope_p')
    .withDeleted()
    .where('scope_p.id = :scopeParticipantId', {
      scopeParticipantId: Number(participantId),
    });
  const visible = await applyParticipantCountryScope(
    qb,
    user,
    'scope_p',
  ).getCount();
  return visible > 0;
}

/** Lanza 403 si el participante no está en el alcance por país del usuario. */
export async function assertParticipantInScope(
  manager: EntityManager,
  user: User | undefined,
  participantId: number | null | undefined,
): Promise<void> {
  if (!(await isParticipantInScope(manager, user, participantId))) {
    throw new ForbiddenException(DENIED);
  }
}

/** Lanza 403 si el caso no está en el alcance por país del usuario. */
export async function assertCaseInScope(
  manager: EntityManager,
  user: User | undefined,
  caseId: number | null | undefined,
): Promise<void> {
  if (getScopedCountryId(user) === undefined) return;
  if (!caseId) throw new ForbiddenException(DENIED);
  const qb = manager
    .createQueryBuilder(Case, 'scope_c')
    .withDeleted()
    .innerJoin('scope_c.participant', 'scope_cp')
    .where('scope_c.id = :scopeCaseId', { scopeCaseId: Number(caseId) });
  const visible = await applyCaseCountryScope(
    qb,
    user,
    'scope_c',
    'scope_cp',
  ).getCount();
  if (visible === 0) throw new ForbiddenException(DENIED);
}
