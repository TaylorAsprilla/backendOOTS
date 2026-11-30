import { Controller, Get, Query, SetMetadata } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { CasesService } from '../cases/cases.service';
import { SKIP_ROLE_COUNTRY_GUARD } from '../common/guards/role-country.guard';
import { User } from '../users/entities/user.entity';
import {
  MyAppointmentsQueryDto,
  MyCasesQueryDto,
  MyDayQueryDto,
  MyStatsQueryDto,
} from './dto/my-work.dto';
import { MyWorkService } from './my-work.service';

/**
 * Trabajo del usuario autenticado. Ningún endpoint recibe un identificador de
 * usuario ni de país: el alcance sale siempre del JWT.
 */
@ApiTags('Mi trabajo')
@ApiBearerAuth('access-token')
@Controller('my-work')
@SetMetadata(SKIP_ROLE_COUNTRY_GUARD, true)
export class MyWorkController {
  constructor(
    private readonly service: MyWorkService,
    private readonly cases: CasesService,
  ) {}

  @Get('cases')
  @ApiOperation({ summary: 'Mis casos (paginados, con búsqueda, estado y orden)' })
  myCases(@CurrentUser() user: User, @Query() query: MyCasesQueryDto) {
    return this.cases.findMyCasesPage(user, query);
  }

  @Get('stats')
  @ApiOperation({ summary: 'Cifras del panel inicial' })
  stats(@CurrentUser() user: User, @Query() query: MyStatsQueryDto) {
    return this.service.stats(user, query);
  }

  @Get('day')
  @ApiOperation({
    summary: 'Mi día: citas, casos inactivos e informes de transferencia por elaborar',
  })
  day(@CurrentUser() user: User, @Query() query: MyDayQueryDto) {
    return this.service.day(user, query.today);
  }

  @Get('appointments')
  @ApiOperation({ summary: 'Citas de seguimiento en un rango (agenda)' })
  appointments(
    @CurrentUser() user: User,
    @Query() query: MyAppointmentsQueryDto,
  ) {
    return this.service.appointments(user, query.from, query.to);
  }
}
