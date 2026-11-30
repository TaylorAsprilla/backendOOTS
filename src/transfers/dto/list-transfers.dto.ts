import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { TransferStatus } from '../../cases/entities/case-transfer.entity';

/** Estado que se consulta: un estado concreto o todos. */
export type TransferStatusFilter = TransferStatus | 'ALL';

/**
 * Filtros de consulta. El alcance (país o asignación) NO viene de aquí: se
 * resuelve en el servidor con el usuario autenticado y estos filtros solo
 * pueden restringir más, nunca ampliar.
 */
export class ListTransfersDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  /** Por defecto solo los movimientos que cambiaron al responsable. */
  @IsOptional()
  @IsIn([...Object.values(TransferStatus), 'ALL'])
  status?: TransferStatusFilter = TransferStatus.APPROVED;

  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  transferredById?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  fromUserId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  toUserId?: number;

  /** Solo tiene efecto para ADMIN; para el resto se combina con su país (AND). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  countryId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  participantId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  caseId?: number;

  /** Nombre o documento del participante, o número/ID del caso. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsEnum({ ASC: 'ASC', DESC: 'DESC' })
  order?: 'ASC' | 'DESC' = 'DESC';
}

export class TransferSummaryDto {
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  countryId?: number;
}
