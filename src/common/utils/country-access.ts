import { ForbiddenException } from '@nestjs/common';
import { Role } from '../enums/role.enum';
import type { User } from '../../users/entities/user.entity';

export function getAdminCountryId(user?: User): number | undefined {
  if (user?.role?.name !== Role.ADMIN_COUNTRY) return undefined;
  const countryId = Number(user.countryId);
  if (!Number.isInteger(countryId) || countryId <= 0) {
    throw new ForbiddenException('El administrador no tiene un país asignado');
  }
  return countryId;
}

/** Roles de consulta cuyos datos se limitan al país asignado (además de ADMIN_COUNTRY). */
const COUNTRY_SCOPED_ROLES: Role[] = [
  Role.ADMIN_COUNTRY,
  Role.SUPERVISOR,
  Role.COORDINADOR,
];

/**
 * País al que se limitan los DATOS que ve el usuario: ADMIN_COUNTRY,
 * SUPERVISOR y COORDINADOR solo ven su país. ADMIN y el resto: undefined
 * (sin límite territorial; los demás roles se limitan por asignación).
 * Sale siempre del usuario autenticado, nunca de la petición.
 *
 * Es distinto de `getAdminCountryId`, que identifica privilegios de
 * administrador de país (editar casos ajenos, gestionar usuarios).
 */
export function getScopedCountryId(user?: User): number | undefined {
  if (!COUNTRY_SCOPED_ROLES.includes(user?.role?.name as Role)) {
    return undefined;
  }
  const countryId = Number(user?.countryId);
  if (!Number.isInteger(countryId) || countryId <= 0) {
    throw new ForbiddenException(
      user?.role?.name === Role.ADMIN_COUNTRY
        ? 'El administrador no tiene un país asignado'
        : 'El usuario no tiene un país asignado',
    );
  }
  return countryId;
}

export function countryScope(user?: User): { countryId?: number } {
  const countryId = getScopedCountryId(user);
  return countryId === undefined ? {} : { countryId };
}

export function assertCountryAccess(
  user: User | undefined,
  countryId: number | null | undefined,
): void {
  const assignedCountryId = getScopedCountryId(user);
  if (
    assignedCountryId !== undefined &&
    Number(countryId) !== assignedCountryId
  ) {
    throw new ForbiddenException('Solo puede acceder a datos de su país');
  }
}
