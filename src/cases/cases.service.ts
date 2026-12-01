import {
  Optional,
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { NotificationsService } from '../notifications/notifications.service';
import {
  NotificationEntityType,
  NotificationType,
} from '../notifications/notification.enums';
import { Repository, DataSource, EntityManager, In, Not } from 'typeorm';
import { Case } from '../participants/entities/case.entity';
import { Participant } from '../participants/entities/participant.entity';
import { PhysicalHealthHistory } from '../participants/entities/physical-health-history.entity';
import { MentalHealthHistory } from '../participants/entities/mental-health-history.entity';
import { FamilyHealthHistory } from '../participants/entities/family-health-history.entity';
import { InterventionPlan } from '../participants/entities/intervention-plan.entity';
import { ProgressNote } from '../participants/entities/progress-note.entity';
import { ClosingNote } from '../participants/entities/closing-note.entity';
import { ParticipantIdentifiedSituation } from '../participants/entities/participant-identified-situation.entity';
import { IdentifiedSituation } from '../identified-situations/entities/identified-situation.entity';
import { FollowUpPlan } from '../participants/entities/follow-up-plan.entity';
import { Weighing } from '../participants/entities/weighing.entity';
import { FamilyMember } from '../participants/entities/family-member.entity';
import { BioPsychosocialHistory } from '../participants/entities/bio-psychosocial-history.entity';
import {
  CaseTransfer,
  TransferStatus,
} from './entities/case-transfer.entity';
import { User } from '../users/entities/user.entity';
import {
  CreateCaseDto,
  UpdateCaseDto,
  UpdateCaseStatusDto,
  SubmitTransferReportDto,
  TransferCaseDto,
  CreateProgressNoteDto,
  SetAppointmentDto,
} from './dto/case.dto';
import {
  CASE_ASSIGNABLE_ROLES,
  CaseStatus,
  CaseType,
  Role,
  UserStatus,
} from '../common/enums';
import { CaseDocumentHistoryService } from './case-document-history.service';
import {
  assertCountryAccess,
  countryScope,
  getAdminCountryId,
  getScopedCountryId,
} from '../common/utils/country-access';
import {
  applyCaseCountryScope,
  assertCaseInScope,
  assertParticipantInScope,
  visibleCaseIdsOfParticipant,
} from '../common/utils/responsible-scope';

/** El usuario es el responsable actual del caso (alias `case`). */
export const RESPONSIBLE_IS_USER =
  '(case.assignedToId = :userId OR (case.assignedToId IS NULL AND case.createdById = :userId))';

@Injectable()
export class CasesService {
  private readonly logger = new Logger(CasesService.name);

  constructor(
    @InjectRepository(Case)
    private readonly caseRepository: Repository<Case>,
    @InjectRepository(Participant)
    private readonly participantRepository: Repository<Participant>,
    private readonly dataSource: DataSource,
    private readonly documentHistory: CaseDocumentHistoryService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  /**
   * Crea un nuevo caso con toda su información médica y familiar asociada
   * @param createCaseDto - DTO con los datos del caso a crear
   * @returns Promise<Case> - Caso creado con todas sus relaciones
   * @throws NotFoundException - Si el participante no existe
   * @throws BadRequestException - Si hay errores de validación
   */
  async createCase(
    createCaseDto: CreateCaseDto,
    createdById?: number,
    currentUser?: User,
  ): Promise<Case> {
    this.logger.log(
      `Iniciando creación de caso para participante ID: ${createCaseDto.participantId}`,
    );

    // Validar que el participante existe
    const participant = await this.participantRepository.findOne({
      where: { id: createCaseDto.participantId },
    });

    if (!participant) {
      this.logger.error(
        `Participante no encontrado: ${createCaseDto.participantId}`,
      );
      throw new NotFoundException(
        `Participante con ID ${createCaseDto.participantId} no encontrado`,
      );
    }
    await assertParticipantInScope(
      this.dataSource.manager,
      currentUser,
      participant.id,
    );

    // Usar transacción para garantizar atomicidad
    return await this.dataSource.transaction(async (manager) => {
      try {
        // 1. Crear el caso principal
        const newCase = manager.create(Case, {
          participantId: createCaseDto.participantId,
          status: CaseStatus.OPEN,
          caseType: createCaseDto.caseType,
          consultationReason: createCaseDto.consultationReason,
          intervention: createCaseDto.intervention,
          referrals: createCaseDto.referrals,
          createdById,
          assignedToId: createdById,
        });

        const savedCase = await manager.save(newCase);
        this.logger.debug(`Caso creado con ID: ${savedCase.id}`);

        // Las pestañas clínicas no aplican en consulta breve, aunque el front las envíe
        const isBriefConsultation =
          createCaseDto.caseType === CaseType.BRIEF_CONSULTATION;

        // ============================================================================
        // INFORMACIÓN FAMILIAR Y BIOPSICOSOCIAL (ahora del caso)
        // ============================================================================

        // 3. Crear miembros familiares si se proporcionan
        if (!isBriefConsultation && createCaseDto.familyMembers?.length) {
          this.logger.debug(
            `Creando ${createCaseDto.familyMembers.length} miembros familiares`,
          );

          const familyMemberEntities = createCaseDto.familyMembers.map(
            (memberData) =>
              manager.create(FamilyMember, {
                ...memberData,
                caseId: savedCase.id,
              }),
          );

          await manager.save(FamilyMember, familyMemberEntities);
          this.logger.debug('Miembros familiares creados exitosamente');
        }

        // 4. Crear historial biopsicosocial si se proporciona
        if (!isBriefConsultation && createCaseDto.bioPsychosocialHistory) {
          this.logger.debug('Creando historial biopsicosocial');

          // Verificar si ya existe un historial para este caso
          const existingHistory = await manager.findOne(
            BioPsychosocialHistory,
            {
              where: { caseId: savedCase.id },
            },
          );

          if (existingHistory) {
            this.logger.warn(
              `Ya existe historial biopsicosocial para caso ${savedCase.id}. Se actualizará.`,
            );

            // Actualizar el historial existente
            await manager.update(
              BioPsychosocialHistory,
              { caseId: savedCase.id },
              createCaseDto.bioPsychosocialHistory,
            );
          } else {
            // Crear nuevo historial
            const bioPsychosocialHistory = manager.create(
              BioPsychosocialHistory,
              {
                ...createCaseDto.bioPsychosocialHistory,
                caseId: savedCase.id,
              },
            );

            await manager.save(bioPsychosocialHistory);
            this.logger.debug('Historial biopsicosocial creado exitosamente');
          }
        }

        // ============================================================================
        // INFORMACIÓN MÉDICA DEL CASO
        // ============================================================================

        // 5. Crear planes de seguimiento
        if (!isBriefConsultation && createCaseDto.followUpPlan?.length) {
          this.logger.debug(
            `Creando ${createCaseDto.followUpPlan.length} planes de seguimiento`,
          );

          const followUpPlans = createCaseDto.followUpPlan.map(
            (followUpPlanData) =>
              manager.create(FollowUpPlan, {
                ...followUpPlanData,
                caseId: savedCase.id,
              }),
          );

          await manager.save(FollowUpPlan, followUpPlans);
        }

        // 6. Crear historiales de salud física
        if (
          !isBriefConsultation &&
          createCaseDto.physicalHealthHistory?.length
        ) {
          this.logger.debug(
            `Creando ${createCaseDto.physicalHealthHistory.length} historiales de salud física`,
          );

          const physicalHealthHistories =
            createCaseDto.physicalHealthHistory.map((historyData) =>
              manager.create(PhysicalHealthHistory, {
                ...historyData,
                caseId: savedCase.id,
              }),
            );

          await manager.save(PhysicalHealthHistory, physicalHealthHistories);
        }

        // 7. Crear historiales de salud mental
        if (!isBriefConsultation && createCaseDto.mentalHealthHistory?.length) {
          this.logger.debug(
            `Creando ${createCaseDto.mentalHealthHistory.length} historiales de salud mental`,
          );

          const mentalHealthHistories = createCaseDto.mentalHealthHistory.map(
            (historyData) =>
              manager.create(MentalHealthHistory, {
                ...historyData,
                caseId: savedCase.id,
              }),
          );

          await manager.save(MentalHealthHistory, mentalHealthHistories);
        }

        // 7b. Crear antecedentes familiares de salud
        if (
          !isBriefConsultation &&
          createCaseDto.family_health_history?.length
        ) {
          this.logger.debug(
            `Creando ${createCaseDto.family_health_history.length} antecedentes familiares de salud`,
          );

          const familyHealthHistories = createCaseDto.family_health_history.map(
            (item) =>
              manager.create(FamilyHealthHistory, {
                caseId: savedCase.id,
                historyType: item.history_type,
                familyHistoryFather: item.familyHistoryFather,
                familyHistoryMother: item.familyHistoryMother,
              }),
          );

          await manager.save(FamilyHealthHistory, familyHealthHistories);
          this.logger.debug('Antecedentes familiares de salud creados');
        }

        // 8. Crear ponderación (weighing)
        if (!isBriefConsultation && createCaseDto.weighing) {
          this.logger.debug('Creando ponderación del caso');

          const weighing = manager.create(Weighing, {
            ...createCaseDto.weighing,
            caseId: savedCase.id,
          });

          await manager.save(weighing);
        }

        // 9. Crear planes de intervención
        if (!isBriefConsultation && createCaseDto.interventionPlans?.length) {
          this.logger.debug(
            `Creando ${createCaseDto.interventionPlans.length} planes de intervención`,
          );

          const interventionPlans = createCaseDto.interventionPlans.map(
            (planData) =>
              manager.create(InterventionPlan, {
                ...planData,
                caseId: savedCase.id,
              }),
          );

          await manager.save(InterventionPlan, interventionPlans);
        }

        // 10. Crear notas de progreso
        if (createCaseDto.progressNotes?.length) {
          this.logger.debug(
            `Creando ${createCaseDto.progressNotes.length} notas de progreso`,
          );

          const progressNotes = createCaseDto.progressNotes.map((noteData) =>
            manager.create(ProgressNote, {
              startDate: new Date(noteData.startDate),
              endDate: noteData.endDate
                ? new Date(noteData.endDate)
                : undefined,
              startTime: noteData.startTime,
              endTime: noteData.endTime,
              attended: noteData.attended,
              absenceReason: noteData.absenceReason,
              approachTypeId: noteData.approachTypeId,
              processTypeId: noteData.processTypeId,
              summary: noteData.summary,
              observations: noteData.observations,
              agreements: noteData.agreements,
              caseId: savedCase.id,
              createdById: createdById ?? null,
            }),
          );

          await manager.save(ProgressNote, progressNotes);
        }

        // 11. Crear situaciones identificadas
        if (
          !isBriefConsultation &&
          createCaseDto.identifiedSituations?.length
        ) {
          this.logger.debug(
            `Procesando ${createCaseDto.identifiedSituations.length} situaciones identificadas`,
          );

          const validSituations = await this.createIdentifiedSituations(
            manager,
            savedCase.id,
            createCaseDto.identifiedSituations,
          );

          this.logger.debug(
            `${validSituations} situaciones identificadas creadas`,
          );
        }

        // 12. Crear nota de cierre
        if (createCaseDto.closingNote) {
          this.logger.debug('Creando nota de cierre del caso');

          const closingNote = manager.create(ClosingNote, {
            closingDate: createCaseDto.closingNote.closingDate
              ? new Date(createCaseDto.closingNote.closingDate)
              : undefined,
            reason: createCaseDto.closingNote.reason,
            achievements: createCaseDto.closingNote.achievements,
            recommendations: createCaseDto.closingNote.recommendations,
            observations: createCaseDto.closingNote.observations,
            caseId: savedCase.id,
          });

          await manager.save(closingNote);
        }

        // Retornar el caso completo con todas las relaciones
        const completeCase = await this.documentHistory.loadCase(
          manager,
          savedCase.id,
        );
        await this.documentHistory.captureOpening(manager, completeCase);

        this.logger.log(`Caso creado exitosamente con ID: ${savedCase.id}`);

        return completeCase;
      } catch (error) {
        this.logger.error(
          `Error al crear caso para participante ${createCaseDto.participantId}`,
          error,
        );
        throw error;
      }
    });
  }

  /**
   * Método auxiliar para crear situaciones identificadas
   */
  private async createIdentifiedSituations(
    manager: import('typeorm').EntityManager,
    caseId: number,
    situationIds: number[],
  ): Promise<number> {
    const situationPromises = situationIds.map(async (situationId) => {
      const identifiedSituation = await manager.findOne(IdentifiedSituation, {
        where: { id: situationId, isActive: true },
      });

      if (identifiedSituation) {
        return manager.create(ParticipantIdentifiedSituation, {
          caseId,
          identifiedSituationId: identifiedSituation.id,
        });
      }

      this.logger.warn(`Situación identificada ${situationId} no encontrada`);
      return null;
    });

    const resolvedSituations = await Promise.all(situationPromises);
    const validSituations = resolvedSituations.filter(
      (situation): situation is ParticipantIdentifiedSituation =>
        situation !== null,
    );

    if (validSituations.length > 0) {
      await manager.save(ParticipantIdentifiedSituation, validSituations);
    }

    return validSituations.length;
  }

  /**
   * Método auxiliar para obtener caso con todas sus relaciones
   */
  private async findCaseWithRelations(
    manager: import('typeorm').EntityManager,
    caseId: number,
  ): Promise<Case> {
    const completeCase = await manager.findOne(Case, {
      where: { id: caseId },
      relations: [
        'participant',
        'participant.documentType',
        'participant.gender',
        'participant.maritalStatus',
        'participant.healthInsurance',
        'participant.registeredBy',
        'familyMembers',
        'familyMembers.familyRelationship',
        'familyMembers.academicLevel',
        'bioPsychosocialHistory',
        'bioPsychosocialHistory.academicLevel',
        'bioPsychosocialHistory.incomeSource',
        'bioPsychosocialHistory.incomeLevel',
        'bioPsychosocialHistory.housingType',
        'followUpPlans',
        'physicalHealthHistories',
        'mentalHealthHistories',
        'familyHealthHistories',
        'weighing',
        'interventionPlans',
        'progressNotes',
        'progressNotes.approachType',
        'progressNotes.processType',
        'closingNote',
        'participantIdentifiedSituations',
        'participantIdentifiedSituations.identifiedSituation',
      ],
    });

    if (!completeCase) {
      throw new NotFoundException('Error al recuperar el caso creado');
    }

    return completeCase;
  }

  async findAllByParticipant(
    participantId: number,
    currentUser?: User,
  ): Promise<Case[]> {
    // Verificar que el participante existe (solo necesitamos confirmar existencia, no cargar la entidad completa)
    const exists = await this.participantRepository.count({
      where: { id: participantId, ...countryScope(currentUser) },
    });

    if (!exists) {
      throw new NotFoundException(
        `Participante con ID ${participantId} no encontrado`,
      );
    }
    await assertParticipantInScope(
      this.dataSource.manager,
      currentUser,
      participantId,
    );

    const cases = await this.caseRepository.find({
      where: { participantId },
      order: { createdAt: 'DESC' },
    });
    // Roles de país: solo los casos cuyo profesional a cargo es de su país
    const visible = await visibleCaseIdsOfParticipant(
      this.dataSource.manager,
      currentUser,
      participantId,
    );
    return visible ? cases.filter((c) => visible.has(c.id)) : cases;
  }

  async findOne(caseId: number, currentUser?: User): Promise<Case> {
    getScopedCountryId(currentUser);
    const caseEntity = await this.caseRepository.findOne({
      where: { id: caseId },
      relations: [
        'participant',
        'participant.documentType',
        'participant.gender',
        'participant.maritalStatus',
        'participant.healthInsurance',
        'participant.registeredBy',
        'familyMembers',
        'familyMembers.familyRelationship',
        'familyMembers.academicLevel',
        'bioPsychosocialHistory',
        'bioPsychosocialHistory.academicLevel',
        'bioPsychosocialHistory.incomeSource',
        'bioPsychosocialHistory.incomeLevel',
        'bioPsychosocialHistory.housingType',
        'followUpPlans',
        'physicalHealthHistories',
        'mentalHealthHistories',
        'familyHealthHistories',
        'weighing',
        'interventionPlans',
        'progressNotes',
        'progressNotes.approachType',
        'progressNotes.processType',
        'closingNote',
        'participantIdentifiedSituations',
        'participantIdentifiedSituations.identifiedSituation',
      ],
    });

    if (!caseEntity) {
      throw new NotFoundException(`Caso con ID ${caseId} no encontrado`);
    }

    await assertCaseInScope(this.dataSource.manager, currentUser, caseEntity.id);
    this.assertCanReadCase(caseEntity, currentUser);
    return caseEntity;
  }

  /**
   * PSICOLOGO y ORIENTADOR solo abren casos de los que son responsables o que
   * crearon. (TRABAJO_SOCIAL y USER conservan el acceso que ya tenían.)
   */
  private assertCanReadCase(caseEntity: Case, currentUser?: User): void {
    const role = currentUser?.role?.name as Role | undefined;
    if (role !== Role.PSICOLOGO && role !== Role.ORIENTADOR) return;
    const userId = Number(currentUser?.id);
    const responsibleId = caseEntity.assignedToId ?? caseEntity.createdById;
    if (
      Number(responsibleId) !== userId &&
      Number(caseEntity.createdById) !== userId
    ) {
      throw new ForbiddenException('No tiene acceso a este caso');
    }
  }

  /**
   * Fija, cambia o quita la próxima cita de seguimiento de un caso sin abrir
   * el formulario completo (es lo que alimenta la agenda y "Mi día"). Solo el
   * responsable del caso (o ADMIN_COUNTRY de su país), con el caso abierto.
   * Se guarda en el plan de seguimiento del caso; si no tiene, se crea uno.
   */
  async setNextAppointment(
    caseId: number,
    dto: SetAppointmentDto,
    currentUser: User,
  ): Promise<{
    caseId: number;
    appointmentDate: string | null;
    appointmentTime: string | null;
  }> {
    if (getScopedCountryId(currentUser) !== undefined) {
      await this.findOne(caseId, currentUser);
    }
    const date = dto.appointmentDate ?? null;
    const time = date ? (dto.appointmentTime ?? null) : null;

    const caseEntity = await this.dataSource.transaction(async (manager) => {
      const locked = await this.documentHistory.lockCase(manager, caseId);
      this.assertCaseCreator(locked, currentUser.id, currentUser);
      this.documentHistory.assertOpen(locked);
      if (locked.caseType === CaseType.BRIEF_CONSULTATION) {
        throw new BadRequestException(
          'Una consulta breve no tiene plan de seguimiento ni citas',
        );
      }

      const plans = manager.getRepository(FollowUpPlan);
      const plan = await plans.findOne({
        where: { caseId },
        order: { id: 'DESC' },
      });
      if (plan) {
        await plans.update(plan.id, {
          orientationAppointment: date !== null,
          // typeorm guarda la fecha tal cual (columna DATE)
          appointmentDate: (date ?? null) as unknown as Date,
          appointmentTime: (time ?? null) as unknown as string,
        });
      } else if (date !== null) {
        await plans.save(
          plans.create({
            caseId,
            orientationAppointment: true,
            appointmentDate: date as unknown as Date,
            appointmentTime: time ?? undefined,
          }),
        );
      }
      return locked;
    });

    if (this.notifications && date !== null) {
      // Si la agenda otra persona (ADMIN_COUNTRY), se avisa al responsable
      await this.notifications.notify({
        recipientIds: [caseEntity.assignedToId ?? caseEntity.createdById],
        actorId: currentUser.id,
        type: NotificationType.CASE,
        title: 'Cita de seguimiento agendada',
        message: `Se agendó una cita para ${this.caseLabel(caseEntity)} el ${date}${time ? ` a las ${time}` : ''}.`,
        entityType: NotificationEntityType.CASE,
        entityId: caseEntity.id,
        actionUrl: '/cases/agenda',
        eventKey: `case:${caseEntity.id}:appointment:${date}:${time ?? ''}`,
      });
    }
    return { caseId, appointmentDate: date, appointmentTime: time };
  }

  /**
   * Agrega UNA nota de progreso sin reenviar el caso completo (registro
   * rápido). Solo el responsable del caso (o ADMIN_COUNTRY de su país) y solo
   * con el caso abierto. Las notas anteriores no se tocan.
   */
  async addProgressNote(
    caseId: number,
    dto: CreateProgressNoteDto,
    currentUser: User,
  ): Promise<ProgressNote> {
    if (getScopedCountryId(currentUser) !== undefined) {
      await this.findOne(caseId, currentUser);
    }
    const { note, caseEntity } = await this.dataSource.transaction(
      async (manager) => {
        const locked = await this.documentHistory.lockCase(manager, caseId);
        this.assertCaseCreator(locked, currentUser.id, currentUser);
        this.documentHistory.assertOpen(locked);
        const saved = await manager.save(
          manager.create(ProgressNote, {
            startDate: new Date(dto.startDate),
            endDate: dto.endDate ? new Date(dto.endDate) : undefined,
            startTime: dto.startTime,
            endTime: dto.endTime,
            attended: dto.attended,
            absenceReason: dto.absenceReason,
            approachTypeId: dto.approachTypeId,
            processTypeId: dto.processTypeId,
            summary: dto.summary,
            observations: dto.observations,
            agreements: dto.agreements,
            caseId,
            createdById: currentUser.id,
          }),
        );
        return { note: saved, caseEntity: locked };
      },
    );
    if (this.notifications) {
      await this.notifications.notify({
        recipientIds: [caseEntity.assignedToId, caseEntity.createdById],
        actorId: currentUser.id,
        type: NotificationType.CASE,
        title: 'Nueva nota de progreso',
        message: `Se registró una nota de progreso en ${this.caseLabel(caseEntity)}.`,
        entityType: NotificationEntityType.CASE,
        entityId: caseEntity.id,
        actionUrl: this.caseUrl(caseEntity.id),
        eventKey: `case:${caseEntity.id}:note:${note.id}`,
      });
    }
    return note;
  }

  private async updateCaseInternal(
    caseId: number,
    updateCaseDto: UpdateCaseDto,
    currentUserId: number,
    currentUser?: User,
  ): Promise<Case> {
    if (getScopedCountryId(currentUser) !== undefined) {
      await this.findOne(caseId, currentUser);
    }
    return this.dataSource.transaction(async (manager) => {
      const existingCase = await this.documentHistory.lockCase(manager, caseId);
      this.assertCaseCreator(existingCase, currentUserId, currentUser);
      this.documentHistory.assertOpen(existingCase);

      // Las pestañas clínicas (familia, biopsicosocial, salud, etc.) no aplican
      // en consulta breve, aunque el front las envíe con datos incompletos
      const effectiveCaseType = updateCaseDto.caseType ?? existingCase.caseType;
      const isBriefConsultation =
        effectiveCaseType === CaseType.BRIEF_CONSULTATION;

      // Actualizar campos escalares directamente (evita cascade en relaciones cargadas)
      const scalarFields: Partial<Case> = {};
      if (updateCaseDto.caseType !== undefined) {
        scalarFields.caseType = updateCaseDto.caseType;
      }
      if (updateCaseDto.consultationReason !== undefined) {
        scalarFields.consultationReason = updateCaseDto.consultationReason;
      }
      if (updateCaseDto.intervention !== undefined) {
        scalarFields.intervention = updateCaseDto.intervention;
      }
      if (updateCaseDto.referrals !== undefined) {
        scalarFields.referrals = updateCaseDto.referrals;
      }

      if (Object.keys(scalarFields).length > 0) {
        await manager.update(Case, caseId, scalarFields);
      }

      if (!isBriefConsultation && updateCaseDto.followUpPlan?.length) {
        const followUpPlanRepo = manager.getRepository(FollowUpPlan);
        await followUpPlanRepo.delete({ caseId });
        const newPlans = updateCaseDto.followUpPlan.map((planData) =>
          followUpPlanRepo.create({ ...planData, caseId: caseId }),
        );
        await followUpPlanRepo.save(newPlans);
      }

      if (
        !isBriefConsultation &&
        updateCaseDto.physicalHealthHistory !== undefined
      ) {
        const physRepo = manager.getRepository(PhysicalHealthHistory);
        await physRepo.delete({ caseId });
        if (updateCaseDto.physicalHealthHistory.length) {
          const newRecords = updateCaseDto.physicalHealthHistory.map((item) =>
            physRepo.create({ ...item, caseId }),
          );
          await physRepo.save(newRecords);
        }
      }

      if (
        !isBriefConsultation &&
        updateCaseDto.mentalHealthHistory !== undefined
      ) {
        const mentalRepo = manager.getRepository(MentalHealthHistory);
        await mentalRepo.delete({ caseId });
        if (updateCaseDto.mentalHealthHistory.length) {
          const newRecords = updateCaseDto.mentalHealthHistory.map((item) =>
            mentalRepo.create({ ...item, caseId }),
          );
          await mentalRepo.save(newRecords);
        }
      }

      if (!isBriefConsultation && updateCaseDto.family_health_history?.length) {
        const familyRepo = manager.getRepository(FamilyHealthHistory);
        // Borrar solo los del mismo history_type que se está actualizando
        const historyTypes = [
          ...new Set(
            updateCaseDto.family_health_history.map((i) => i.history_type),
          ),
        ];
        for (const historyType of historyTypes) {
          await familyRepo.delete({ caseId, historyType });
        }
        const newRecords = updateCaseDto.family_health_history.map((item) =>
          familyRepo.create({
            caseId,
            historyType: item.history_type,
            familyHistoryFather: item.familyHistoryFather,
            familyHistoryMother: item.familyHistoryMother,
          }),
        );
        await familyRepo.save(newRecords);
      }

      if (!isBriefConsultation && updateCaseDto.weighing) {
        const weighingRepo = manager.getRepository(Weighing);
        const existing = await weighingRepo.findOne({ where: { caseId } });
        if (existing) {
          await weighingRepo.update(existing.id, updateCaseDto.weighing);
        } else {
          await weighingRepo.save(
            weighingRepo.create({ ...updateCaseDto.weighing, caseId }),
          );
        }
      }

      if (!isBriefConsultation && updateCaseDto.interventionPlans?.length) {
        const interventionRepo = manager.getRepository(InterventionPlan);
        await interventionRepo.delete({ caseId });
        const newPlans = updateCaseDto.interventionPlans.map((plan) =>
          interventionRepo.create({ ...plan, caseId }),
        );
        await interventionRepo.save(newPlans);
      }

      if (updateCaseDto.progressNotes?.length) {
        const progressRepo = manager.getRepository(ProgressNote);
        const incoming = updateCaseDto.progressNotes;
        if (incoming.some((note) => note.id != null)) {
          // Las notas ya guardadas se conservan tal cual (id, fecha de registro
          // y autor): son la base del seguimiento por profesional. Solo se
          // insertan las nuevas y se quitan las que el usuario eliminó.
          const existing = await progressRepo.find({
            where: { caseId },
            select: { id: true },
          });
          const kept = new Set(
            incoming.map((note) => Number(note.id)).filter((id) => id > 0),
          );
          const removed = existing
            .map((note) => note.id)
            .filter((id) => !kept.has(id));
          if (removed.length) await progressRepo.delete(removed);
          const existingIds = new Set(existing.map((note) => note.id));
          const fresh = incoming
            .filter((note) => !existingIds.has(Number(note.id)))
            .map(({ id: _ignored, ...note }) =>
              progressRepo.create({
                ...note,
                caseId,
                createdById: currentUserId,
              }),
            );
          if (fresh.length) await progressRepo.save(fresh);
        } else {
          // Sin ids (primer guardado o cliente anterior): se reemplaza la lista
          const hadNotes = await progressRepo.count({ where: { caseId } });
          await progressRepo.delete({ caseId });
          const newNotes = incoming.map(({ id: _ignored, ...note }) =>
            progressRepo.create({
              ...note,
              caseId,
              // Solo se atribuye autor si no se están reescribiendo notas previas
              createdById: hadNotes ? null : currentUserId,
            }),
          );
          await progressRepo.save(newNotes);
        }
      }

      if (updateCaseDto.closingNote) {
        const closingRepo = manager.getRepository(ClosingNote);
        const existing = await closingRepo.findOne({ where: { caseId } });
        if (existing) {
          await closingRepo.update(existing.id, updateCaseDto.closingNote);
        } else {
          await closingRepo.save(
            closingRepo.create({ ...updateCaseDto.closingNote, caseId }),
          );
        }
      }

      if (!isBriefConsultation && updateCaseDto.bioPsychosocialHistory) {
        const bioRepo = manager.getRepository(BioPsychosocialHistory);
        const existing = await bioRepo.findOne({ where: { caseId } });
        if (existing) {
          await bioRepo.update(
            existing.id,
            updateCaseDto.bioPsychosocialHistory,
          );
        } else {
          await bioRepo.save(
            bioRepo.create({ ...updateCaseDto.bioPsychosocialHistory, caseId }),
          );
        }
      }

      if (!isBriefConsultation && updateCaseDto.familyMembers !== undefined) {
        const familyMemberRepo = manager.getRepository(FamilyMember);
        await familyMemberRepo.delete({ caseId });
        if (updateCaseDto.familyMembers.length) {
          const newMembers = updateCaseDto.familyMembers.map((member) =>
            familyMemberRepo.create({ ...member, caseId }),
          );
          await familyMemberRepo.save(newMembers);
        }
      }

      const updated = await this.findCaseWithRelations(manager, caseId);
      if (!isBriefConsultation && updateCaseDto.familyMembers !== undefined) {
        await this.documentHistory.refreshFamily(manager, updated);
      }
      return updated;
    });
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Notificaciones: se generan después de confirmar la operación y nunca la
  // hacen fallar (NotificationsService no lanza errores). No incluyen datos
  // personales: solo el número del caso.
  // ───────────────────────────────────────────────────────────────────────────

  private caseLabel(c: Pick<Case, 'id' | 'caseNumber' | 'caseType'>): string {
    const number = c.caseNumber ?? `#${c.id}`;
    return c.caseType === CaseType.BRIEF_CONSULTATION
      ? `la consulta breve ${number}`
      : `el caso ${number}`;
  }

  private caseUrl(caseId: number): string {
    return `/cases/detail/${caseId}`;
  }

  private async loadForNotice(caseId: number): Promise<Case | null> {
    try {
      return await this.caseRepository.findOne({
        where: { id: caseId },
        relations: ['participant'],
      });
    } catch {
      return null;
    }
  }

  async transferCase(
    caseId: number,
    transferCaseDto: TransferCaseDto,
    transferredById: number,
    currentUser?: User,
  ): Promise<CaseTransfer> {
    const transfer = await this.transferCaseInternal(
      caseId,
      transferCaseDto,
      transferredById,
      currentUser,
    );
    const c = this.notifications ? await this.loadForNotice(caseId) : null;
    if (c && this.notifications) {
      // Quien tiene el caso debe elaborar el informe
      await this.notifications.notify({
        recipientIds: [transfer.fromUserId],
        actorId: transferredById,
        type: NotificationType.TRANSFER,
        title: 'Informe de transferencia pendiente',
        message: `Se solicitó transferir ${this.caseLabel(c)}. Elabora el informe de transferencia.`,
        entityType: NotificationEntityType.TRANSFER,
        entityId: transfer.id,
        actionUrl: '/cases/transfer-reports',
        eventKey: `transfer:${transfer.id}:requested`,
      });
    }
    return transfer;
  }

  async submitTransferReport(
    caseId: number,
    transferId: number,
    dto: SubmitTransferReportDto,
    author: User,
  ): Promise<CaseTransfer> {
    const transfer = await this.submitTransferReportInternal(
      caseId,
      transferId,
      dto,
      author,
    );
    const c = this.notifications ? await this.loadForNotice(caseId) : null;
    if (c && this.notifications) {
      const approvers = await this.notifications.findApproverIds(
        c.participant?.countryId,
      );
      await this.notifications.notify({
        recipientIds: approvers,
        actorId: author.id,
        type: NotificationType.TRANSFER,
        title: 'Transferencia pendiente de aprobación',
        message: `El informe de transferencia de ${this.caseLabel(c)} está listo para su revisión.`,
        entityType: NotificationEntityType.TRANSFER,
        entityId: transfer.id,
        actionUrl: '/cases/transfer-approvals',
        eventKey: `transfer:${transfer.id}:report`,
      });
    }
    return transfer;
  }

  async approveTransfer(
    caseId: number,
    transferId: number,
    reviewer: User,
    reviewNote?: string,
  ): Promise<CaseTransfer> {
    const transfer = await this.approveTransferInternal(
      caseId,
      transferId,
      reviewer,
      reviewNote,
    );
    const c = this.notifications ? await this.loadForNotice(caseId) : null;
    if (c && this.notifications) {
      await this.notifications.notify({
        recipientIds: [transfer.toUserId],
        actorId: reviewer.id,
        type: NotificationType.CASE,
        title: 'Se te asignó un caso',
        message: `Ahora eres responsable de ${this.caseLabel(c)} y de su participante.`,
        entityType: NotificationEntityType.CASE,
        entityId: c.id,
        actionUrl: this.caseUrl(c.id),
        eventKey: `transfer:${transfer.id}:assigned`,
      });
      await this.notifications.notify({
        recipientIds: [
          transfer.fromUserId,
          transfer.reportedById,
          transfer.transferredById,
        ],
        actorId: reviewer.id,
        type: NotificationType.TRANSFER,
        title: 'Transferencia aprobada',
        message: `Se aprobó la transferencia de ${this.caseLabel(c)}.`,
        entityType: NotificationEntityType.TRANSFER,
        entityId: transfer.id,
        actionUrl: '/cases/list',
        eventKey: `transfer:${transfer.id}:approved`,
      });
    }
    return transfer;
  }

  async rejectTransfer(
    caseId: number,
    transferId: number,
    reviewer: User,
    reviewNote: string,
  ): Promise<CaseTransfer> {
    const transfer = await this.rejectTransferInternal(
      caseId,
      transferId,
      reviewer,
      reviewNote,
    );
    const c = this.notifications ? await this.loadForNotice(caseId) : null;
    if (c && this.notifications) {
      await this.notifications.notify({
        recipientIds: [
          transfer.fromUserId,
          transfer.reportedById,
          transfer.transferredById,
        ],
        actorId: reviewer.id,
        type: NotificationType.TRANSFER,
        title: 'Transferencia no aprobada',
        message: `La transferencia de ${this.caseLabel(c)} no fue aprobada. El caso continúa con su responsable actual.`,
        entityType: NotificationEntityType.TRANSFER,
        entityId: transfer.id,
        actionUrl: this.caseUrl(c.id),
        eventKey: `transfer:${transfer.id}:rejected`,
      });
    }
    return transfer;
  }

  async updateCase(
    caseId: number,
    updateCaseDto: UpdateCaseDto,
    currentUserId: number,
    currentUser?: User,
  ): Promise<Case> {
    const watchNotes =
      !!this.notifications && !!updateCaseDto.progressNotes?.length;
    const notesBefore = watchNotes ? await this.countProgressNotes(caseId) : 0;
    const updated = await this.updateCaseInternal(
      caseId,
      updateCaseDto,
      currentUserId,
      currentUser,
    );
    if (watchNotes && this.notifications) {
      const notesAfter = await this.countProgressNotes(caseId);
      // Solo si realmente hay una nota nueva (no por cualquier edición del caso)
      if (notesAfter > notesBefore) {
        await this.notifications.notify({
          recipientIds: [updated.assignedToId, updated.createdById],
          actorId: currentUserId,
          type: NotificationType.CASE,
          title: 'Nueva nota de progreso',
          message: `Se registró una nota de progreso en ${this.caseLabel(updated)}.`,
          entityType: NotificationEntityType.CASE,
          entityId: updated.id,
          actionUrl: this.caseUrl(updated.id),
          eventKey: `case:${updated.id}:notes:${notesAfter}`,
        });
      }
    }
    return updated;
  }

  private async countProgressNotes(caseId: number): Promise<number> {
    try {
      return await this.dataSource
        .getRepository(ProgressNote)
        .count({ where: { caseId } });
    } catch {
      return 0;
    }
  }

  async updateStatus(
    caseId: number,
    updateCaseStatusDto: UpdateCaseStatusDto,
    currentUserId: number,
    currentUser?: User,
  ): Promise<Case> {
    const updated = await this.updateStatusInternal(
      caseId,
      updateCaseStatusDto,
      currentUserId,
      currentUser,
    );
    if (this.notifications) {
      const closed = updated.status === CaseStatus.CLOSED;
      await this.notifications.notify({
        recipientIds: [updated.assignedToId, updated.createdById],
        actorId: currentUserId,
        type: NotificationType.CASE,
        title: closed ? 'Caso cerrado' : 'Cambió el estado de un caso',
        message: closed
          ? `Se cerró ${this.caseLabel(updated)}.`
          : `${this.caseLabel(updated)} pasó a "${updated.status}".`,
        entityType: NotificationEntityType.CASE,
        entityId: updated.id,
        actionUrl: this.caseUrl(updated.id),
        eventKey: `case:${updated.id}:status:${updated.status}`,
      });
    }
    return updated;
  }

  private async transferCaseInternal(
    caseId: number,
    transferCaseDto: TransferCaseDto,
    transferredById: number,
    currentUser?: User,
  ): Promise<CaseTransfer> {
    // ADMIN_COUNTRY solo transfiere casos de su país; el destino puede ser de cualquier país
    const caseEntity = await this.findOne(caseId, currentUser);

    const toUser = await this.dataSource.getRepository(User).findOne({
      where: { id: transferCaseDto.toProfessionalId },
    });

    if (!toUser) {
      throw new NotFoundException(
        `Profesional con ID ${transferCaseDto.toProfessionalId} no encontrado`,
      );
    }

    if (
      !toUser.role?.name ||
      !CASE_ASSIGNABLE_ROLES.includes(toUser.role.name as Role)
    ) {
      throw new BadRequestException(
        'El profesional destino no tiene un rol válido para recibir casos',
      );
    }

    // El país del destino no limita la selección, pero debe estar activo
    if (toUser.status !== UserStatus.ACTIVE) {
      throw new BadRequestException(
        'El profesional destino no está activo y no puede recibir casos',
      );
    }

    const fromUserId = caseEntity.assignedToId ?? caseEntity.createdById;

    if (fromUserId === transferCaseDto.toProfessionalId) {
      throw new BadRequestException(
        'El caso ya está asignado a este profesional',
      );
    }

    // Paso 1: se solicita la transferencia. El informe lo elabora quien tiene
    // el caso (paso 2) y el caso NO cambia de profesional hasta que
    // supervisión lo apruebe (pasos 3 y 4).
    return await this.dataSource.transaction(async (manager) => {
      const lockedCase = await this.documentHistory.lockCase(manager, caseId);
      this.documentHistory.assertOpen(lockedCase);

      const open = await manager.count(CaseTransfer, {
        where: {
          caseId,
          status: In([TransferStatus.AWAITING_REPORT, TransferStatus.PENDING]),
        },
      });
      if (open > 0) {
        throw new ConflictException(
          'El caso ya tiene una transferencia en curso (informe por elaborar o pendiente de aprobación)',
        );
      }

      const transfer = manager.create(CaseTransfer, {
        caseId,
        fromUserId,
        toUserId: transferCaseDto.toProfessionalId,
        transferredById,
        requestedByRole: currentUser?.role?.name ?? null,
        fromCountryId: caseEntity.participant?.countryId ?? null,
        toCountryId: toUser.countryId ?? null,
        reason: transferCaseDto.reason.trim(),
        status: TransferStatus.AWAITING_REPORT,
      });
      return await manager.save(transfer);
    });
  }

  /**
   * Paso 2: el profesional que tiene el caso actualmente elabora el informe
   * (el ADMIN global puede hacerlo en su nombre). Queda pendiente de aprobación.
   */
  private async submitTransferReportInternal(
    caseId: number,
    transferId: number,
    dto: SubmitTransferReportDto,
    author: User,
  ): Promise<CaseTransfer> {
    await this.findOne(caseId, author);

    return await this.dataSource.transaction(async (manager) => {
      const lockedCase = await this.documentHistory.lockCase(manager, caseId);
      this.documentHistory.assertOpen(lockedCase);
      const transfer = await this.loadTransfer(manager, caseId, transferId, [
        TransferStatus.AWAITING_REPORT,
      ]);

      const currentAssignee = lockedCase.assignedToId ?? lockedCase.createdById;
      if (transfer.fromUserId && currentAssignee !== transfer.fromUserId) {
        throw new ConflictException(
          'El caso cambió de profesional después de solicitar la transferencia; solicite una nueva',
        );
      }
      if (
        author.role?.name !== Role.ADMIN &&
        author.id !== currentAssignee
      ) {
        throw new ForbiddenException(
          'El informe de transferencia lo debe elaborar el profesional que tiene el caso actualmente',
        );
      }

      transfer.workSummary = dto.workSummary.trim();
      transfer.assessment = dto.assessment.trim();
      transfer.achievements = dto.achievements.trim();
      transfer.recommendations = dto.recommendations.trim();
      transfer.reportedById = author.id;
      transfer.reportedAt = new Date();
      transfer.status = TransferStatus.PENDING;
      await manager.save(transfer);
      return await manager.findOneOrFail(CaseTransfer, {
        where: { id: transfer.id },
      });
    });
  }

  /** Aprueba el informe y recién entonces reasigna el caso. */
  private async approveTransferInternal(
    caseId: number,
    transferId: number,
    reviewer: User,
    reviewNote?: string,
  ): Promise<CaseTransfer> {
    await this.findOne(caseId, reviewer);

    return await this.dataSource.transaction(async (manager) => {
      const lockedCase = await this.documentHistory.lockCase(manager, caseId);
      this.documentHistory.assertOpen(lockedCase);
      const transfer = await this.loadPendingTransfer(
        manager,
        caseId,
        transferId,
        reviewer,
      );

      const currentAssignee = lockedCase.assignedToId ?? lockedCase.createdById;
      if (transfer.fromUserId && currentAssignee !== transfer.fromUserId) {
        throw new ConflictException(
          'El caso cambió de profesional después de crear este informe; cree uno nuevo',
        );
      }

      // El destino se revalida: pudo desactivarse o perder el rol desde la solicitud
      const toUser = await manager.findOne(User, {
        where: { id: transfer.toUserId },
      });
      if (
        !toUser ||
        toUser.status !== UserStatus.ACTIVE ||
        !toUser.role?.name ||
        !CASE_ASSIGNABLE_ROLES.includes(toUser.role.name as Role)
      ) {
        throw new ConflictException(
          'El profesional destino ya no está activo o no puede recibir casos; solicite una nueva transferencia',
        );
      }

      await manager.update(Case, caseId, { assignedToId: transfer.toUserId });
      // El participante pasa al nuevo profesional solo si este era su único
      // caso abierto; si tiene otros casos con otro profesional se queda donde
      // está (su recorrido sigue en cada caso). `registeredById` no se toca.
      if (lockedCase.participantId) {
        const otherOpenCases = await manager.count(Case, {
          where: {
            participantId: lockedCase.participantId,
            id: Not(caseId),
            status: Not(CaseStatus.CLOSED),
          },
        });
        if (otherOpenCases === 0) {
          await manager.update(Participant, lockedCase.participantId, {
            assignedToId: transfer.toUserId,
          });
        }
      }
      return await this.markReviewed(
        manager,
        transfer,
        TransferStatus.APPROVED,
        reviewer,
        reviewNote,
      );
    });
  }

  /** Rechaza el informe; el caso se queda con el profesional actual. */
  private async rejectTransferInternal(
    caseId: number,
    transferId: number,
    reviewer: User,
    reviewNote: string,
  ): Promise<CaseTransfer> {
    await this.findOne(caseId, reviewer);

    return await this.dataSource.transaction(async (manager) => {
      // También permite cancelar una transferencia cuyo informe aún no se elabora
      const existing = await this.loadTransfer(manager, caseId, transferId, [
        TransferStatus.AWAITING_REPORT,
        TransferStatus.PENDING,
      ]);
      const transfer =
        existing.status === TransferStatus.PENDING
          ? await this.loadPendingTransfer(manager, caseId, transferId, reviewer)
          : existing;
      return await this.markReviewed(
        manager,
        transfer,
        TransferStatus.REJECTED,
        reviewer,
        reviewNote,
      );
    });
  }

  private async loadTransfer(
    manager: EntityManager,
    caseId: number,
    transferId: number,
    allowed: TransferStatus[],
  ): Promise<CaseTransfer> {
    const transfer = await manager.findOne(CaseTransfer, {
      where: { id: transferId, caseId },
    });
    if (!transfer) {
      throw new NotFoundException(
        `Transferencia ${transferId} no encontrada en el caso ${caseId}`,
      );
    }
    if (!allowed.includes(transfer.status)) {
      throw new ConflictException(
        transfer.status === TransferStatus.AWAITING_REPORT
          ? 'El informe de transferencia aún no ha sido elaborado'
          : transfer.status === TransferStatus.PENDING
            ? 'El informe ya fue elaborado y está pendiente de aprobación'
            : 'La transferencia ya fue revisada',
      );
    }
    return transfer;
  }

  /** Informe pendiente de aprobación; quien lo elaboró no puede aprobarlo (salvo ADMIN). */
  private async loadPendingTransfer(
    manager: EntityManager,
    caseId: number,
    transferId: number,
    reviewer: User,
  ): Promise<CaseTransfer> {
    const transfer = await this.loadTransfer(manager, caseId, transferId, [
      TransferStatus.PENDING,
    ]);
    const authorId = transfer.reportedById ?? transfer.transferredById;
    // Excepción: un ADMIN_COUNTRY que es el responsable actual del caso
    // (from_user) actúa como autoridad del país y como responsable operativo,
    // así que puede aprobar su propia solicitud. No aplica a TRABAJO_SOCIAL
    // ni a otro ADMIN_COUNTRY que no sea el responsable.
    const isCountryAdminResponsible =
      reviewer.role?.name === Role.ADMIN_COUNTRY &&
      !!transfer.fromUserId &&
      transfer.fromUserId === reviewer.id;
    if (
      authorId === reviewer.id &&
      reviewer.role?.name !== Role.ADMIN &&
      !isCountryAdminResponsible
    ) {
      throw new ForbiddenException(
        'El informe debe ser aprobado por una persona distinta a quien lo elaboró',
      );
    }
    return transfer;
  }

  private async markReviewed(
    manager: EntityManager,
    transfer: CaseTransfer,
    status: TransferStatus,
    reviewer: User,
    reviewNote?: string,
  ): Promise<CaseTransfer> {
    transfer.status = status;
    transfer.reviewedById = reviewer.id;
    transfer.reviewedAt = new Date();
    transfer.reviewNote = reviewNote?.trim() || null;
    // Trazabilidad: queda explícito cuando quien aprueba es quien elaboró el
    // informe (o quien solicitó, si no hay informe), es decir, no hubo
    // segunda persona. Cubre la excepción de ADMIN_COUNTRY responsable.
    transfer.selfApproved =
      status === TransferStatus.APPROVED &&
      reviewer.id === (transfer.reportedById ?? transfer.transferredById);
    await manager.save(transfer);
    return await manager.findOneOrFail(CaseTransfer, {
      where: { id: transfer.id },
    });
  }

  async getTransferHistory(
    caseId: number,
    currentUser?: User,
  ): Promise<CaseTransfer[]> {
    await this.findOne(caseId, currentUser);

    return await this.dataSource.getRepository(CaseTransfer).find({
      where: { caseId },
      order: { createdAt: 'DESC' },
    });
  }

  /**
   * Seguimiento del caso por profesional: por quién ha pasado y qué trabajo
   * registró cada uno. Solo lee; se reconstruye con las transferencias
   * aprobadas y las fechas de creación del trabajo registrado, así que
   * también cubre transferencias anteriores a este endpoint.
   */
  async getProfessionalHistory(caseId: number, currentUser?: User) {
    const caseEntity = await this.findOne(caseId, currentUser);
    const manager = this.dataSource.manager;

    const transfers = await manager.find(CaseTransfer, {
      where: { caseId },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    const approved = transfers
      .filter((t) => t.status === TransferStatus.APPROVED)
      .sort(
        (a, b) =>
          (a.reviewedAt ?? a.createdAt).getTime() -
          (b.reviewedAt ?? b.createdAt).getTime(),
      );

    const [notes, interventionPlans, followUpPlans] = await Promise.all([
      manager.find(ProgressNote, {
        where: { caseId },
        order: { createdAt: 'ASC', id: 'ASC' },
      }),
      manager.find(InterventionPlan, {
        where: { caseId },
        order: { createdAt: 'ASC', id: 'ASC' },
      }),
      manager.find(FollowUpPlan, {
        where: { caseId },
        order: { createdAt: 'ASC', id: 'ASC' },
      }),
    ]);

    const userIds = new Set<number>();
    const add = (id?: number | null) => id && userIds.add(Number(id));
    add(caseEntity.createdById);
    add(caseEntity.assignedToId);
    for (const t of transfers) {
      add(t.fromUserId);
      add(t.toUserId);
      add(t.transferredById);
      add(t.reportedById);
      add(t.reviewedById);
    }
    const users = userIds.size
      ? await manager.find(User, { where: { id: In([...userIds]) } })
      : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    const brief = (id?: number | null) => {
      const u = id ? byId.get(Number(id)) : undefined;
      return u
        ? {
            id: u.id,
            firstName: u.firstName,
            firstLastName: u.firstLastName,
            email: u.email,
            role: u.role?.name ?? null,
          }
        : id
          ? { id: Number(id) }
          : null;
    };

    // Tramos: [inicio, fin) por profesional
    const first = approved[0];
    let professionalId =
      first?.fromUserId ?? caseEntity.assignedToId ?? caseEntity.createdById;
    let start = new Date(caseEntity.createdAt);
    const periods: {
      professionalId?: number | null;
      start: Date;
      end: Date | null;
      handover: CaseTransfer | null;
    }[] = [];
    for (const t of approved) {
      const end = t.reviewedAt ?? t.createdAt;
      periods.push({ professionalId, start, end, handover: t });
      professionalId = t.toUserId;
      start = end;
    }
    periods.push({ professionalId, start, end: null, handover: null });

    const within = (date: Date, p: { start: Date; end: Date | null }) =>
      date >= p.start && (p.end === null || date < p.end);

    return {
      caseId,
      participantId: caseEntity.participantId,
      createdBy: brief(caseEntity.createdById),
      currentProfessional: brief(
        caseEntity.assignedToId ?? caseEntity.createdById,
      ),
      professionals: periods.map((p, index) => ({
        order: index + 1,
        professional: brief(p.professionalId),
        from: p.start,
        to: p.end,
        current: p.end === null,
        work: {
          progressNotes: notes
            // Autor registrado si existe; en notas anteriores, por fecha
            .filter((n) =>
              n.createdById != null
                ? Number(n.createdById) === Number(p.professionalId) &&
                  (within(n.createdAt, p) ||
                    !periods.some(
                      (other) =>
                        Number(other.professionalId) ===
                          Number(n.createdById) && within(n.createdAt, other),
                    ))
                : within(n.createdAt, p),
            )
            .map((n) => ({
              id: n.id,
              createdAt: n.createdAt,
              startDate: n.startDate,
              attended: n.attended,
              process: n.process,
              summary: n.summary,
              observations: n.observations,
              agreements: n.agreements,
            })),
          interventionPlans: interventionPlans
            .filter((i) => within(i.createdAt, p))
            .map((i) => ({
              id: i.id,
              createdAt: i.createdAt,
              goal: i.goal,
              objectives: i.objectives,
              activities: i.activities,
            })),
          followUpPlans: followUpPlans
            .filter((f) => within(f.createdAt, p))
            .map((f) => ({
              id: f.id,
              createdAt: f.createdAt,
              processCompleted: f.processCompleted,
              referred: f.referred,
              referralDetails: f.referralDetails,
              otherDetails: f.otherDetails,
            })),
        },
        handoverReport: p.handover
          ? {
              transferId: p.handover.id,
              toProfessional: brief(p.handover.toUserId),
              reason: p.handover.reason,
              workSummary: p.handover.workSummary,
              assessment: p.handover.assessment,
              achievements: p.handover.achievements,
              recommendations: p.handover.recommendations,
              requestedBy: brief(p.handover.transferredById),
              reportedBy: brief(p.handover.reportedById),
              reportedAt: p.handover.reportedAt,
              approvedBy: brief(p.handover.reviewedById),
              approvedAt: p.handover.reviewedAt,
              reviewNote: p.handover.reviewNote,
            }
          : null,
      })),
      // Todas las solicitudes, incluidas las rechazadas o en curso
      transfers: transfers.map((t) => ({
        id: t.id,
        status: t.status,
        from: brief(t.fromUserId),
        to: brief(t.toUserId),
        reason: t.reason,
        createdAt: t.createdAt,
        reviewedAt: t.reviewedAt,
        reviewNote: t.reviewNote,
      })),
    };
  }

  /** Seguimiento por profesional de todos los casos de un participante. */
  async getParticipantProfessionalHistory(
    participantId: number,
    currentUser?: User,
  ) {
    const participant = await this.dataSource
      .getRepository(Participant)
      .findOne({ where: { id: participantId }, loadEagerRelations: false });
    if (!participant) {
      throw new NotFoundException(
        `Participante con ID ${participantId} no encontrado`,
      );
    }
    await assertParticipantInScope(
      this.dataSource.manager,
      currentUser,
      participantId,
    );
    const visible = await visibleCaseIdsOfParticipant(
      this.dataSource.manager,
      currentUser,
      participantId,
    );
    const cases = (
      await this.dataSource.getRepository(Case).find({
        where: { participantId },
        select: ['id'],
        order: { id: 'ASC' },
      })
    ).filter((c) => !visible || visible.has(c.id));
    const histories: Awaited<ReturnType<typeof this.getProfessionalHistory>>[] =
      [];
    for (const c of cases) {
      histories.push(await this.getProfessionalHistory(c.id, currentUser));
    }
    const ids = [participant.registeredById, participant.assignedToId].filter(
      (id): id is number => !!id,
    );
    const users = ids.length
      ? await this.dataSource.getRepository(User).find({ where: { id: In(ids) } })
      : [];
    const name = (id?: number | null) => {
      const u = users.find((x) => x.id === id);
      return u
        ? { id: u.id, firstName: u.firstName, firstLastName: u.firstLastName }
        : null;
    };
    return {
      participantId,
      registeredBy: name(participant.registeredById),
      currentProfessional: name(
        participant.assignedToId ?? participant.registeredById,
      ),
      cases: histories,
    };
  }

  /** Transferencias cuyo informe debe elaborar el usuario (ADMIN: todas). */
  async getAwaitingReportTransfers(currentUser: User): Promise<CaseTransfer[]> {
    const query = this.dataSource
      .getRepository(CaseTransfer)
      .createQueryBuilder('transfer')
      .innerJoinAndSelect('transfer.case', 'case')
      .innerJoinAndSelect('case.participant', 'participant')
      .where('transfer.status = :status', {
        status: TransferStatus.AWAITING_REPORT,
      })
      .orderBy('transfer.createdAt', 'ASC');
    if (currentUser.role?.name !== Role.ADMIN) {
      query.andWhere('transfer.fromUserId = :userId', {
        userId: currentUser.id,
      });
    }
    return await query.getMany();
  }

  /** Informes pendientes de aprobación (ADMIN_COUNTRY: solo casos de su país). */
  async getPendingTransfers(currentUser?: User): Promise<CaseTransfer[]> {
    const query = this.dataSource
      .getRepository(CaseTransfer)
      .createQueryBuilder('transfer')
      .innerJoinAndSelect('transfer.case', 'case')
      .innerJoinAndSelect('case.participant', 'participant')
      .where('transfer.status = :status', { status: TransferStatus.PENDING })
      .orderBy('transfer.createdAt', 'ASC');
    applyCaseCountryScope(query, currentUser, 'case', 'participant');
    return await query.getMany();
  }

  /** Datos para el PDF del informe (valida el acceso al caso). */
  async getTransferForReport(
    caseId: number,
    transferId: number,
    currentUser?: User,
  ): Promise<{ caseEntity: Case; transfer: CaseTransfer }> {
    const caseEntity = await this.findOne(caseId, currentUser);
    const transfer = await this.dataSource
      .getRepository(CaseTransfer)
      .findOne({ where: { id: transferId, caseId } });
    if (!transfer) {
      throw new NotFoundException(
        `Transferencia ${transferId} no encontrada en el caso ${caseId}`,
      );
    }
    return { caseEntity, transfer };
  }

  private async updateStatusInternal(
    caseId: number,
    updateCaseStatusDto: UpdateCaseStatusDto,
    currentUserId: number,
    currentUser?: User,
  ): Promise<Case> {
    if (getScopedCountryId(currentUser) !== undefined) {
      await this.findOne(caseId, currentUser);
    }
    return this.dataSource.transaction(async (manager) => {
      const caseEntity = await this.documentHistory.lockCase(manager, caseId);
      this.assertCaseCreator(caseEntity, currentUserId, currentUser);
      this.documentHistory.assertOpen(caseEntity);

      // Validar transiciones de estado válidas
      this.validateStatusTransition(
        caseEntity.status,
        updateCaseStatusDto.status,
      );

      await manager.update(Case, caseId, {
        status: updateCaseStatusDto.status,
      });
      const updated = await this.documentHistory.loadCase(manager, caseId);
      if (updated.status === CaseStatus.CLOSED) {
        const actor = await manager.findOneBy(User, { id: currentUserId });
        if (!actor)
          throw new NotFoundException('Usuario de cierre no encontrado');
        await this.documentHistory.freeze(manager, updated, actor);
      }
      return updated;
    });
  }

  private assertCaseCreator(
    caseEntity: Case,
    currentUserId: number,
    currentUser?: User,
  ): void {
    // ADMIN_COUNTRY puede editar cualquier caso de su país; la pertenencia al
    // país ya se verificó con findOne() antes de abrir la transacción.
    if (getAdminCountryId(currentUser) !== undefined) return;
    // Responsable actual: el asignado por transferencia o, si nunca se
    // transfirió, quien creó el caso.
    const responsibleId = caseEntity.assignedToId ?? caseEntity.createdById;
    if (Number(responsibleId) !== Number(currentUserId)) {
      throw new ForbiddenException(
        'Solo el profesional responsable del caso puede editarlo',
      );
    }
  }

  private async generateCaseNumber(): Promise<string> {
    // Obtener el conteo total de casos para generar el número secuencial
    const totalCases = await this.caseRepository.count();
    const nextNumber = totalCases + 1;

    // Formatear con ceros a la izquierda (ej: CASE-0001)
    const formattedNumber = nextNumber.toString().padStart(4, '0');
    const caseNumber = `CASE-${formattedNumber}`;

    // Verificar que el número no existe (por si acaso)
    const existingCase = await this.caseRepository.findOne({
      where: { caseNumber },
    });

    if (existingCase) {
      // Si existe, intentar con el siguiente número
      return this.generateCaseNumber();
    }

    return caseNumber;
  }

  private validateStatusTransition(
    currentStatus: CaseStatus,
    newStatus: CaseStatus,
  ): void {
    const validTransitions: Record<CaseStatus, CaseStatus[]> = {
      [CaseStatus.OPEN]: [CaseStatus.IN_PROGRESS, CaseStatus.CLOSED],
      [CaseStatus.IN_PROGRESS]: [CaseStatus.OPEN, CaseStatus.CLOSED],
      [CaseStatus.CLOSED]: [],
    };

    if (!validTransitions[currentStatus].includes(newStatus)) {
      throw new BadRequestException(
        `Transición de estado inválida: ${currentStatus} -> ${newStatus}`,
      );
    }
  }

  async findAll(
    page = 1,
    limit = 50,
    currentUser?: User,
  ): Promise<{
    data: Case[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const query = this.caseRepository
      .createQueryBuilder('case')
      .leftJoinAndSelect('case.participant', 'participant')
      .loadRelationCountAndMap('case.progressNotesCount', 'case.progressNotes')
      .orderBy('case.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);
    applyCaseCountryScope(query, currentUser, 'case', 'participant');
    const [data, total] = await query.getManyAndCount();

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  }

  async findAllNoPagination(currentUser?: User): Promise<{
    data: Case[];
    total: number;
  }> {
    const query = this.caseRepository
      .createQueryBuilder('case')
      .leftJoinAndSelect('case.participant', 'participant')
      .leftJoinAndSelect('case.createdBy', 'createdBy')
      .loadRelationCountAndMap('case.progressNotesCount', 'case.progressNotes')
      .orderBy('case.createdAt', 'DESC');
    applyCaseCountryScope(query, currentUser, 'case', 'participant');
    const data = await query.getMany();

    return { data, total: data.length };
  }

  /**
   * Listado de casos pensado para supervisión.
   * Retorna todos los casos del sistema con datos del participante y del
   * profesional responsable, soporta filtros y paginación.
   */
  async findAllForSupervision(
    params: {
    page?: number;
    limit?: number;
    status?: CaseStatus;
    professionalId?: number;
    participantId?: number;
    search?: string;
    },
    currentUser?: User,
  ): Promise<{
    data: Array<{
      id: number;
      status: CaseStatus;
      consultationReason?: string;
      progressNotesCount: number;
      createdAt: Date;
      updatedAt: Date;
      participant: {
        id: number;
        fullName: string;
        documentNumber?: string;
      };
      professional: {
        id?: number;
        fullName: string;
        email?: string;
      } | null;
    }>;
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const page = params.page && params.page > 0 ? params.page : 1;
    const limit =
      params.limit && params.limit > 0 ? Math.min(params.limit, 100) : 50;

    const qb = this.caseRepository
      .createQueryBuilder('case')
      .leftJoinAndSelect('case.participant', 'participant')
      .leftJoinAndSelect('case.createdBy', 'createdBy')
      .loadRelationCountAndMap('case.progressNotesCount', 'case.progressNotes')
      .orderBy('case.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);
    // Roles de país: participante de su país y profesional a cargo de su país
    applyCaseCountryScope(qb, currentUser, 'case', 'participant');

    if (params.status) {
      qb.andWhere('case.status = :status', { status: params.status });
    }
    if (params.professionalId) {
      qb.andWhere('case.createdById = :professionalId', {
        professionalId: params.professionalId,
      });
    }
    if (params.participantId) {
      qb.andWhere('case.participantId = :participantId', {
        participantId: params.participantId,
      });
    }
    if (params.search && params.search.trim().length > 0) {
      const term = `%${params.search.trim()}%`;
      qb.andWhere(
        `(participant.documentNumber LIKE :term
          OR participant.firstName LIKE :term
          OR participant.secondName LIKE :term
          OR participant.firstLastName LIKE :term
          OR participant.secondLastName LIKE :term)`,
        { term },
      );
    }

    const [cases, total] = await qb.getManyAndCount();

    const data = cases.map((c) => {
      const p = c.participant;
      const u = c.createdBy;
      return {
        id: c.id,
        status: c.status,
        consultationReason: c.consultationReason,
        progressNotesCount: c.progressNotesCount ?? 0,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        participant: {
          id: p?.id,
          fullName:
            [p?.firstName, p?.secondName, p?.firstLastName, p?.secondLastName]
              .filter(Boolean)
              .join(' ') || '—',
          documentNumber: p?.documentNumber,
        } as {
          id: number;
          fullName: string;
          documentNumber?: string;
        },
        professional: u
          ? {
              id: u.id,
              fullName:
                [u.firstName, u.secondName, u.firstLastName, u.secondLastName]
                  .filter(Boolean)
                  .join(' ') || '—',
              email: u.email,
            }
          : null,
      };
    });

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async findCasesByUser(userId: number, currentUser?: User) {
    const role = currentUser?.role?.name as Role | undefined;
    const seesOthers =
      !currentUser ||
      role === Role.ADMIN ||
      getScopedCountryId(currentUser) !== undefined;
    if (!seesOthers && Number(currentUser.id) !== Number(userId)) {
      throw new ForbiddenException('Solo puede consultar sus propios casos');
    }
    const result = await this.findCaseSummaries({ userId }, currentUser);
    return { userId, ...result };
  }

  async findCasesByCountry(countryId: number, currentUser: User) {
    assertCountryAccess(currentUser, countryId);
    const result = await this.findCaseSummaries({ countryId }, currentUser);
    return { countryId, ...result };
  }

  private async findCaseSummaries(
    scope: { userId?: number; countryId?: number },
    currentUser?: User,
  ) {
    const query = this.caseRepository
      .createQueryBuilder('case')
      .leftJoinAndSelect('case.participant', 'participant')
      .leftJoinAndSelect('participant.country', 'country')
      .leftJoinAndSelect('case.createdBy', 'createdBy')
      .leftJoinAndSelect('case.assignedTo', 'assignedTo')
      .leftJoinAndSelect('case.closingNote', 'closingNote')
      .leftJoinAndSelect('case.followUpPlans', 'followUpPlans')
      .loadRelationCountAndMap('case.progressNotesCount', 'case.progressNotes')
      .orderBy('case.createdAt', 'DESC');
    if (scope.userId !== undefined) {
      // Casos de los que es responsable hoy (incluye los recibidos por transferencia)
      query.where(RESPONSIBLE_IS_USER, { userId: scope.userId });
    }
    if (scope.countryId !== undefined) {
      query.andWhere('participant.countryId = :countryId', {
        countryId: scope.countryId,
      });
    }
    // Roles de país: además, el profesional a cargo debe ser de su país
    applyCaseCountryScope(query, currentUser, 'case', 'participant');
    const cases = await query.getMany();

    const mappedCases = cases
      .filter((caseEntity) => caseEntity.participant != null)
      .map((caseEntity) => this.mapCaseSummary(caseEntity));

    return {
      total: mappedCases.length,
      cases: mappedCases,
    };
  }

  /**
   * "Mis casos" paginado en el servidor. Alcance: ADMIN_COUNTRY ve los casos de
   * su país; el resto, los casos de los que es responsable hoy. La búsqueda,
   * el estado y el orden también se resuelven en SQL.
   */
  async findMyCasesPage(
    currentUser: User,
    opts: {
      page?: number;
      limit?: number;
      search?: string;
      status?: CaseStatus;
      sort?: 'id' | 'participantName' | 'status' | 'createdAt';
      order?: 'ASC' | 'DESC';
    },
  ) {
    const page = opts.page && opts.page > 0 ? opts.page : 1;
    const limit = Math.min(opts.limit && opts.limit > 0 ? opts.limit : 10, 100);
    const order = opts.order === 'ASC' ? 'ASC' : 'DESC';

    const query = this.caseRepository
      .createQueryBuilder('case')
      .innerJoinAndSelect('case.participant', 'participant')
      .leftJoinAndSelect('participant.country', 'country')
      .leftJoinAndSelect('case.createdBy', 'createdBy')
      .leftJoinAndSelect('case.assignedTo', 'assignedTo')
      .leftJoinAndSelect('case.closingNote', 'closingNote')
      .leftJoinAndSelect('case.followUpPlans', 'followUpPlans')
      .loadRelationCountAndMap('case.progressNotesCount', 'case.progressNotes');

    if (getAdminCountryId(currentUser) !== undefined) {
      // Su país: participante de su país y profesional a cargo de su país
      applyCaseCountryScope(query, currentUser, 'case', 'participant');
    } else {
      query.where(RESPONSIBLE_IS_USER, { userId: Number(currentUser.id) });
    }

    if (opts.status) {
      query.andWhere('case.status = :status', { status: opts.status });
    }
    const term = opts.search?.trim();
    if (term) {
      const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
      query.andWhere(
        `(participant.firstName LIKE :like OR participant.firstLastName LIKE :like
          OR CONCAT_WS(' ', participant.firstName, participant.secondName, participant.firstLastName, participant.secondLastName) LIKE :like
          OR CONCAT_WS(' ', participant.firstName, participant.firstLastName) LIKE :like
          OR participant.documentNumber LIKE :like
          OR case.caseNumber LIKE :like
          OR case.consultationReason LIKE :like
          OR CONCAT_WS(' ', createdBy.firstName, createdBy.firstLastName) LIKE :like
          OR CAST(case.id AS CHAR) = :exact)`,
        { like, exact: term.replace(/^#/, '') },
      );
    }

    switch (opts.sort) {
      case 'id':
        query.orderBy('case.id', order);
        break;
      case 'participantName':
        query
          .orderBy('participant.firstName', order)
          .addOrderBy('participant.firstLastName', order);
        break;
      case 'status':
        query.orderBy('case.status', order);
        break;
      default:
        query.orderBy('case.createdAt', order);
    }
    query.addOrderBy('case.id', 'DESC');

    const [cases, total] = await query
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      cases: cases.map((caseEntity) => this.mapCaseSummary(caseEntity)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  private mapCaseSummary(caseEntity: Case) {
    return {
      id: caseEntity.id,
      caseNumber: caseEntity.caseNumber,
      caseType: caseEntity.caseType,
      status: caseEntity.status,
      consultationReason: caseEntity.consultationReason,
      intervention: caseEntity.intervention,
      referrals: caseEntity.referrals,
      closingNote: caseEntity.closingNote?.observations,
      closedAt: caseEntity.closingNote?.closingDate,
      followUpPlans: caseEntity.followUpPlans?.map((plan) => ({
        orientationAppointment: plan.orientationAppointment,
        appointmentDate: plan.appointmentDate,
        appointmentTime: plan.appointmentTime ?? null,
      })),
      createdById: caseEntity.createdById,
      // Responsable actual (cambia al aprobar una transferencia)
      assignedToId: caseEntity.assignedToId ?? caseEntity.createdById,
      assignedTo: caseEntity.assignedTo
        ? {
            id: caseEntity.assignedTo.id,
            firstName: caseEntity.assignedTo.firstName,
            firstLastName: caseEntity.assignedTo.firstLastName,
          }
        : null,
      createdBy: caseEntity.createdBy ? {
        id: caseEntity.createdBy.id,
        firstName: caseEntity.createdBy.firstName,
        secondName: caseEntity.createdBy.secondName,
        firstLastName: caseEntity.createdBy.firstLastName,
        secondLastName: caseEntity.createdBy.secondLastName,
        email: caseEntity.createdBy.email,
        status: caseEntity.createdBy.status,
        roleId: caseEntity.createdBy.roleId,
      } : null,
      progressNotesCount: caseEntity.progressNotesCount ?? 0,
      createdAt: caseEntity.createdAt,
      updatedAt: caseEntity.updatedAt,
      participant: {
        id: caseEntity.participant.id,
        fullName:
          `${caseEntity.participant.firstName} ${caseEntity.participant.secondName || ''} ${caseEntity.participant.firstLastName} ${caseEntity.participant.secondLastName || ''}`.trim(),
        documentNumber: caseEntity.participant.documentNumber,
        email: caseEntity.participant.email,
        phoneNumber: caseEntity.participant.phoneNumber,
        city: caseEntity.participant.city,
        state: caseEntity.participant.state,
        countryId: caseEntity.participant.countryId,
        country: caseEntity.participant.country ? {
          id: caseEntity.participant.country.id,
          name: caseEntity.participant.country.name,
        } : null,
      },
    };
  }
}
