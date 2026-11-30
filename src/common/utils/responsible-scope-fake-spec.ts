import { ForbiddenException } from '@nestjs/common';
import type { User } from '../../users/entities/user.entity';
import { getScopedCountryId } from './country-access';
import * as scope from './responsible-scope';

/**
 * Solo para pruebas unitarias: reemplaza las comprobaciones de alcance que
 * consultan la base de datos por una evaluación en memoria de la MISMA regla
 * (participante del país del usuario y profesional a cargo del mismo país, o
 * bien a cargo del propio usuario).
 */
export interface ScopeFacts {
  /** País del participante. */
  countryId?: number | null;
  /** Profesional a cargo y su país. */
  responsibleId?: number | null;
  responsibleCountryId?: number | null;
}

export interface FakeScopeData {
  participant?: (id: number) => ScopeFacts | undefined;
  case?: (id: number) => ScopeFacts | undefined;
  /** Ids de los casos de un participante (para filtrar los visibles). */
  caseIdsOfParticipant?: (participantId: number) => number[];
}

/** La regla de alcance, evaluada sobre datos en memoria. */
export function inScope(user: User | undefined, facts?: ScopeFacts): boolean {
  const countryId = getScopedCountryId(user);
  if (countryId === undefined) return true;
  if (!facts) return false;
  if (
    facts.responsibleId != null &&
    Number(facts.responsibleId) === Number(user?.id)
  ) {
    return true;
  }
  return (
    Number(facts.countryId) === countryId &&
    Number(facts.responsibleCountryId) === countryId
  );
}

const DENIED = 'Solo puede acceder a datos de su país';

export function fakeResponsibleScope(data: FakeScopeData) {
  const participantVisible = (user: User | undefined, id?: number | null) =>
    getScopedCountryId(user) === undefined ||
    (!!id && inScope(user, data.participant?.(Number(id))));
  const caseVisible = (user: User | undefined, id?: number | null) =>
    getScopedCountryId(user) === undefined ||
    (!!id && inScope(user, data.case?.(Number(id))));

  return {
    isParticipantInScope: jest
      .spyOn(scope, 'isParticipantInScope')
      .mockImplementation((_manager, user, id) =>
        Promise.resolve(participantVisible(user, id)),
      ),
    assertParticipantInScope: jest
      .spyOn(scope, 'assertParticipantInScope')
      .mockImplementation((_manager, user, id) =>
        participantVisible(user, id)
          ? Promise.resolve()
          : Promise.reject(new ForbiddenException(DENIED)),
      ),
    assertCaseInScope: jest
      .spyOn(scope, 'assertCaseInScope')
      .mockImplementation((_manager, user, id) =>
        caseVisible(user, id)
          ? Promise.resolve()
          : Promise.reject(new ForbiddenException(DENIED)),
      ),
    visibleCaseIdsOfParticipant: jest
      .spyOn(scope, 'visibleCaseIdsOfParticipant')
      .mockImplementation((_manager, user, participantId) => {
        if (getScopedCountryId(user) === undefined) return Promise.resolve(null);
        const ids = data.caseIdsOfParticipant?.(Number(participantId)) ?? [];
        return Promise.resolve(
          new Set(ids.filter((id) => caseVisible(user, id))),
        );
      }),
  };
}

/** Parámetros con los que la regla llega a `andWhere` en un QueryBuilder. */
export interface ScopeSqlParams {
  scopeCountryId?: number;
  scopeUserId?: number;
}

/** true si `sql` es la condición de alcance de participantes. */
export const isParticipantScopeSql = (sql: string) => sql.includes('scope_pu');
/** true si `sql` es la condición de alcance de casos. */
export const isCaseScopeSql = (sql: string) => sql.includes('scope_cu');

/** Evalúa la condición de alcance de un QueryBuilder sobre una fila en memoria. */
export function matchesScopeSql(
  params: ScopeSqlParams,
  facts: ScopeFacts,
): boolean {
  if (
    facts.responsibleId != null &&
    Number(facts.responsibleId) === Number(params.scopeUserId)
  ) {
    return true;
  }
  return (
    Number(facts.countryId) === Number(params.scopeCountryId) &&
    Number(facts.responsibleCountryId) === Number(params.scopeCountryId)
  );
}
