import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../common/enums/role.enum';
import { RolesGuard } from '../common/guards/roles.guard';
import { SKIP_ROLE_COUNTRY_GUARD } from '../common/guards/role-country.guard';
import { User } from '../users/entities/user.entity';
import { ListTransfersDto, TransferSummaryDto } from './dto/list-transfers.dto';
import { TransferEntityType, TransfersService } from './transfers.service';

/**
 * Historial de transferencias (solo lectura). El alcance de cada usuario
 * (todo, su país o sus asignaciones) lo resuelve el servicio con el usuario
 * del JWT; los parámetros de la petición solo pueden restringir más.
 */
@ApiTags('Transferencias')
@ApiBearerAuth('access-token')
@Controller('transfers')
@SetMetadata(SKIP_ROLE_COUNTRY_GUARD, true)
@UseGuards(RolesGuard)
@Roles(
  Role.ADMIN,
  Role.ADMIN_COUNTRY,
  Role.SUPERVISOR,
  Role.COORDINADOR,
  Role.PSICOLOGO,
  Role.ORIENTADOR,
  Role.TRABAJO_SOCIAL,
  Role.USER,
)
export class TransfersController {
  constructor(private readonly service: TransfersService) {}

  @Get()
  @ApiOperation({ summary: 'Transferencias autorizadas (paginadas y filtrables)' })
  list(@CurrentUser() user: User, @Query() query: ListTransfersDto) {
    return this.service.list(user, query);
  }

  // Rutas fijas antes que ':id'
  @Get('summary')
  @ApiOperation({ summary: 'Indicadores de las transferencias autorizadas' })
  summary(@CurrentUser() user: User, @Query() query: TransferSummaryDto) {
    return this.service.summary(user, query);
  }

  @Get('people')
  @ApiOperation({
    summary: 'Personas que aparecen en las transferencias autorizadas (filtros)',
  })
  people(@CurrentUser() user: User) {
    return this.service.people(user);
  }

  @Get('entity/:entityType/:entityId')
  @ApiOperation({
    summary: 'Trazabilidad cronológica de un caso o de un participante',
  })
  timeline(
    @CurrentUser() user: User,
    @Param('entityType') entityType: string,
    @Param('entityId', ParseIntPipe) entityId: number,
  ) {
    const type = entityType.toUpperCase();
    if (type !== 'CASE' && type !== 'PARTICIPANT') {
      throw new BadRequestException('entityType debe ser CASE o PARTICIPANT');
    }
    return this.service.timeline(type as TransferEntityType, entityId, user);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detalle de una transferencia' })
  findOne(@CurrentUser() user: User, @Param('id', ParseIntPipe) id: number) {
    return this.service.findOne(id, user);
  }
}
