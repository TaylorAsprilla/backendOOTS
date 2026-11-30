import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import { ListNotificationsDto } from './dto/list-notifications.dto';
import { NotificationsService } from './notifications.service';

/**
 * Notificaciones del usuario autenticado. El destinatario sale siempre del JWT:
 * ningún endpoint recibe un identificador de usuario.
 */
@ApiTags('Notificaciones')
@ApiBearerAuth('access-token')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly service: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'Mis notificaciones (paginadas y filtrables)' })
  list(@CurrentUser() user: User, @Query() query: ListNotificationsDto) {
    return this.service.list(user.id, query);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Cantidad de notificaciones sin leer' })
  unreadCount(@CurrentUser() user: User) {
    return this.service.unreadCount(user.id);
  }

  // Rutas fijas antes que las de :id
  @Patch('read-all')
  @ApiOperation({ summary: 'Marcar todas mis notificaciones como leídas' })
  markAllAsRead(@CurrentUser() user: User) {
    return this.service.markAllAsRead(user.id);
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Marcar una notificación como leída' })
  markAsRead(@CurrentUser() user: User, @Param('id', ParseIntPipe) id: number) {
    return this.service.markAsRead(user.id, id);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Ocultar una notificación (se conserva el registro)',
  })
  async dismiss(
    @CurrentUser() user: User,
    @Param('id', ParseIntPipe) id: number,
  ) {
    await this.service.dismiss(user.id, id);
  }
}
