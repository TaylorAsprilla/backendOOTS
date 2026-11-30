import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CaseStatus } from '../../common/enums';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Filtros de "Mis casos". El alcance sale del usuario autenticado, no de aquí. */
export class MyCasesQueryDto {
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
  limit?: number = 10;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsEnum(CaseStatus)
  status?: CaseStatus;

  @IsOptional()
  @IsIn(['id', 'participantName', 'status', 'createdAt'])
  sort?: 'id' | 'participantName' | 'status' | 'createdAt';

  @IsOptional()
  @IsIn(['ASC', 'DESC'])
  order?: 'ASC' | 'DESC';
}

export class MyStatsQueryDto {
  /** Con `month`, limita las cifras a los registros creados ese mes. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2000)
  @Max(2100)
  year?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(12)
  month?: number;

  /** Fecha local del usuario (YYYY-MM-DD) para saber qué citas están vencidas. */
  @IsOptional()
  @Matches(DAY)
  today?: string;
}

export class MyDayQueryDto {
  /** Fecha local del usuario (YYYY-MM-DD); por defecto, la del servidor. */
  @IsOptional()
  @Matches(DAY)
  today?: string;
}

export class MyAppointmentsQueryDto {
  @Matches(DAY)
  from!: string;

  @Matches(DAY)
  to!: string;
}
