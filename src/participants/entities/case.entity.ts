import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  OneToOne,
  OneToMany,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';
import { CaseStatus, CaseType } from '../../common/enums';
import { Participant } from './participant.entity';
import { User } from '../../users/entities/user.entity';
import { FamilyMember } from './family-member.entity';
import { BioPsychosocialHistory } from './bio-psychosocial-history.entity';
import { PhysicalHealthHistory } from './physical-health-history.entity';
import { MentalHealthHistory } from './mental-health-history.entity';
import { InterventionPlan } from './intervention-plan.entity';
import { ProgressNote } from './progress-note.entity';
import { ClosingNote } from './closing-note.entity';
import { ParticipantIdentifiedSituation } from './participant-identified-situation.entity';
import { FollowUpPlan } from './follow-up-plan.entity';
import { Weighing } from './weighing.entity';
import { FamilyHealthHistory } from './family-health-history.entity';
import { CaseTransfer } from '../../cases/entities/case-transfer.entity';

@Entity('cases')
@Index('IDX_cases_status', ['status'])
// Alcance por asignación (profesionales) en consultas de transferencias
@Index('IDX_cases_assigned_to', ['assignedToId'])
@Index('IDX_cases_participant_status', ['participantId', 'status'])
export class Case {
  @PrimaryGeneratedColumn({ type: 'int', unsigned: true })
  id!: number;

  @Column({
    name: 'case_number',
    type: 'varchar',
    length: 20,
    unique: true,
    nullable: true,
  })
  caseNumber?: string;

  @Column({
    name: 'status',
    type: 'enum',
    enum: CaseStatus,
    default: CaseStatus.OPEN,
  })
  status!: CaseStatus;

  @Column({
    name: 'case_type',
    type: 'enum',
    enum: CaseType,
    default: CaseType.ACTIVE_CASE,
  })
  caseType!: CaseType;

  @Column({ name: 'participant_id', type: 'int', unsigned: true })
  participantId!: number;

  @ManyToOne(() => Participant, (participant) => participant.cases)
  @JoinColumn({ name: 'participant_id' })
  participant!: Participant;

  @Column({
    name: 'created_by_id',
    type: 'int',
    unsigned: true,
    nullable: true,
  })
  createdById?: number;

  @ManyToOne(() => User, { nullable: true, eager: false })
  @JoinColumn({ name: 'created_by_id' })
  createdBy?: User;

  // Profesional actualmente responsable del caso (se actualiza al transferir)
  @Column({
    name: 'assigned_to_id',
    type: 'int',
    unsigned: true,
    nullable: true,
  })
  assignedToId?: number;

  @ManyToOne(() => User, { nullable: true, eager: false })
  @JoinColumn({ name: 'assigned_to_id' })
  assignedTo?: User;

  @OneToMany(() => CaseTransfer, (transfer) => transfer.case)
  transfers!: CaseTransfer[];

  // INFORMACIÓN FAMILIAR (ahora pertenece al caso)
  @OneToMany(() => FamilyMember, (familyMember) => familyMember.case, {
    cascade: true,
  })
  familyMembers!: FamilyMember[];

  // HISTORIAL BIOPSICOSOCIAL (ahora pertenece al caso)
  @OneToOne(() => BioPsychosocialHistory, (history) => history.case, {
    cascade: true,
  })
  bioPsychosocialHistory!: BioPsychosocialHistory;

  // 2. MOTIVO DE LA CONSULTA - ahora es string simple
  @Column({ name: 'consultation_reason', type: 'text', nullable: true })
  consultationReason?: string;

  // 4. INTERVENCIÓN INICIAL - ahora es string simple
  @Column({ name: 'intervention', type: 'text', nullable: true })
  intervention?: string;

  // 5. PLAN DE SEGUIMIENTO - relación directa OneToMany
  @OneToMany(() => FollowUpPlan, (followUpPlan) => followUpPlan.case, {
    cascade: true,
  })
  followUpPlans!: FollowUpPlan[];

  // 6. HISTORIA DE SALUD FÍSICA - ahora es OneToMany
  @OneToMany(() => PhysicalHealthHistory, (history) => history.case, {
    cascade: true,
  })
  physicalHealthHistories!: PhysicalHealthHistory[];

  // ANTECEDENTES FAMILIARES (física y mental unificados)
  @OneToMany(() => FamilyHealthHistory, (fhh) => fhh.case, {
    cascade: true,
  })
  familyHealthHistories!: FamilyHealthHistory[];

  // 7. HISTORIA DE SALUD MENTAL - ahora es OneToMany
  @OneToMany(() => MentalHealthHistory, (history) => history.case, {
    cascade: true,
  })
  mentalHealthHistories!: MentalHealthHistory[];

  // 8. WEIGHING (Tabla de ponderación)
  @OneToOne(() => Weighing, (weighing) => weighing.case, {
    cascade: true,
  })
  weighing!: Weighing;

  // 9. PLANES DE INTERVENCIÓN DETALLADOS
  @OneToMany(() => InterventionPlan, (plan) => plan.case, {
    cascade: true,
  })
  interventionPlans!: InterventionPlan[];

  // 10. NOTAS DE PROGRESO
  @OneToMany(() => ProgressNote, (note) => note.case, {
    cascade: true,
  })
  progressNotes!: ProgressNote[];

  progressNotesCount?: number;

  // Historical rendering context; these values are not live entity relations.
  participantAge?: number;
  documentDate?: Date;
  documentClosedBy?: User;

  // 11. REFERIDOS - ahora es string simple
  @Column({ name: 'referrals', type: 'text', nullable: true })
  referrals?: string;

  // 12. NOTA DE CIERRE
  @OneToOne(() => ClosingNote, (closingNote) => closingNote.case, {
    cascade: true,
  })
  closingNote?: ClosingNote;

  // 3. SITUACIONES IDENTIFICADAS
  @OneToMany(() => ParticipantIdentifiedSituation, (pis) => pis.case, {
    cascade: true,
  })
  participantIdentifiedSituations!: ParticipantIdentifiedSituation[];

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
