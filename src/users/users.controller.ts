import {
  Controller,
  Get,
  Body,
  Patch,
  Param,
  Delete,
  UseGuards,
  Query,
  Post,
  SetMetadata,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
} from '@nestjs/swagger';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { AdminResetPasswordDto } from './dto/admin-reset-password.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  RoleCountryGuard,
  SKIP_ROLE_COUNTRY_GUARD,
} from '../common/guards/role-country.guard';
import { RolesGuard } from '../common/guards/roles.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../common/enums/role.enum';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from './entities/user.entity';

@ApiTags('Usuarios')
@Controller('users')
@UseGuards(JwtAuthGuard, RoleCountryGuard)
@ApiBearerAuth()
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.ADMIN_COUNTRY)
  @ApiOperation({
    summary: 'Crear usuario',
    description:
      'ADMIN crea en cualquier país. ADMIN_COUNTRY solo en su país y sin asignar roles de administrador.',
  })
  @ApiResponse({ status: 201, description: 'Usuario creado exitosamente' })
  @ApiResponse({ status: 403, description: 'Fuera del país asignado' })
  create(@Body() createUserDto: CreateUserDto, @CurrentUser() user: User) {
    return this.usersService.create(createUserDto, user);
  }

  @Get()
  @ApiOperation({ summary: 'Obtener todos los usuarios activos' })
  @ApiResponse({
    status: 200,
    description: 'Lista de usuarios activos',
  })
  findAll(@CurrentUser() user: User) {
    return this.usersService.findAll(user);
  }

  @Get('check-document')
  @ApiOperation({ summary: 'Verificar si existe un número de documento' })
  @ApiQuery({
    name: 'documentNumber',
    required: true,
    description: 'Número de documento a verificar',
  })
  @ApiResponse({
    status: 200,
    description: 'Resultado de la verificación',
    schema: {
      example: { exists: true, message: 'Document number already exists' },
    },
  })
  async checkDocument(
    @Query('documentNumber') documentNumber: string,
    @CurrentUser() user: User,
  ) {
    return await this.usersService.checkDocumentNumber(documentNumber, user);
  }

  @Get('check-mita')
  @ApiOperation({ summary: 'Verificar si existe un número MITA' })
  @ApiQuery({
    name: 'mitaNumber',
    required: true,
    description: 'Número MITA a verificar',
  })
  @ApiResponse({
    status: 200,
    description: 'Resultado de la verificación',
    schema: {
      example: { exists: true, message: 'Mita number already exists' },
    },
  })
  async checkMita(
    @Query('mitaNumber') mitaNumber: string,
    @CurrentUser() user: User,
  ) {
    return await this.usersService.checkMitaNumber(Number(mitaNumber), user);
  }

  @Get('transfer-candidates')
  @SetMetadata(SKIP_ROLE_COUNTRY_GUARD, true)
  @UseGuards(RolesGuard)
  @Roles(Role.ADMIN, Role.ADMIN_COUNTRY, Role.COORDINADOR, Role.SUPERVISOR)
  @ApiOperation({
    summary: 'Profesionales que pueden recibir un caso transferido',
    description:
      'Lista activa, de todos los países y con datos mínimos (sin documento ni contacto), ' +
      'para elegir el destino de una transferencia de caso.',
  })
  @ApiResponse({ status: 200, description: 'Lista de profesionales destino' })
  findTransferCandidates() {
    return this.usersService.findTransferCandidates();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Obtener usuario por ID' })
  @ApiResponse({
    status: 200,
    description: 'Usuario encontrado',
  })
  @ApiResponse({
    status: 404,
    description: 'Usuario no encontrado',
  })
  findOne(@Param('id') id: string, @CurrentUser() user: User) {
    return this.usersService.findOne(+id, user);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Actualizar usuario' })
  @ApiResponse({
    status: 200,
    description: 'Usuario actualizado exitosamente',
  })
  @ApiResponse({
    status: 404,
    description: 'Usuario no encontrado',
  })
  update(
    @Param('id') id: string,
    @Body() updateUserDto: UpdateUserDto,
    @CurrentUser() user: User,
  ) {
    return this.usersService.update(+id, updateUserDto, user);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Eliminar usuario (soft delete)' })
  @ApiResponse({
    status: 200,
    description: 'Usuario eliminado exitosamente',
  })
  @ApiResponse({
    status: 404,
    description: 'Usuario no encontrado',
  })
  remove(@Param('id') id: string, @CurrentUser() user: User) {
    return this.usersService.remove(+id, user);
  }

  @Get('all/with-deleted')
  @ApiOperation({ summary: 'Obtener todos los usuarios incluyendo eliminados' })
  @ApiResponse({
    status: 200,
    description: 'Lista completa de usuarios',
  })
  findAllWithDeleted(@CurrentUser() user: User) {
    return this.usersService.findAllWithDeleted(user);
  }

  @Patch(':id/restore')
  @ApiOperation({ summary: 'Restaurar usuario eliminado' })
  @ApiResponse({
    status: 200,
    description: 'Usuario restaurado exitosamente',
  })
  @ApiResponse({
    status: 404,
    description: 'Usuario eliminado no encontrado',
  })
  restore(@Param('id') id: string, @CurrentUser() user: User) {
    return this.usersService.restore(+id, user);
  }

  @Post(':id/reset-password')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(Role.ADMIN, Role.ADMIN_COUNTRY)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Restablecer contraseña de usuario (ADMIN; ADMIN_COUNTRY solo usuarios de su país y no administradores)',
  })
  @ApiResponse({
    status: 201,
    description: 'Contraseña restablecida y enviada al correo del usuario',
    schema: { example: { message: 'Contraseña restablecida exitosamente' } },
  })
  @ApiResponse({ status: 404, description: 'Usuario no encontrado' })
  resetPassword(
    @Param('id') id: string,
    @Body() dto: AdminResetPasswordDto,
    @CurrentUser() user: User,
  ) {
    return this.usersService.adminResetPassword(+id, dto.newPassword, user);
  }
}
