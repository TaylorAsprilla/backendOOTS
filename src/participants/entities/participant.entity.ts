import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  ManyToOne,
  OneToMany,
  JoinColumn,
  Index,
} from 'typeorm';
import { Gender } from '../../genders/entities';
import { MaritalStatus } from '../../marital-status/entities';
import { HealthInsurance } from '../../health-insurance/entities';
import { DocumentType } from '../../document-types/entities';
import { Case } from './case.entity';
import { User } from '../../users/entities/user.entity';
import { Country } from '../../catalogs/entities/country.entity';
import { ParticipantEmergencyContact } from './participant-emergency-contact.entity';

@Entity('participants')
@Index('IDX_participants_deleted_at', ['deletedAt'])
@Index('IDX_participants_city', ['city'])
@Index('IDX_participants_deleted_city', ['deletedAt', 'city'])
export class Participant {
  @PrimaryGeneratedColumn({ type: 'int', unsigned: true })
  id!: number;

  @Column({ name: 'first_name', type: 'varchar', length: 50 })
  firstName!: string;

  @Column({
    name: 'second_name',
    type: 'varchar',
    length: 50,
    nullable: true,
  })
  secondName?: string | null;

  @Column({ name: 'first_last_name', type: 'varchar', length: 50 })
  firstLastName!: string;

  @Column({
    name: 'second_last_name',
    type: 'varchar',
    length: 50,
    nullable: true,
  })
  secondLastName?: string | null;

  @Column({ name: 'phone_number', type: 'varchar', length: 20 })
  phoneNumber!: string;

  @Column({
    name: 'email',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  email?: string;

  @Column({
    name: 'document_type_id',
    type: 'int',
    unsigned: true,
    nullable: true,
  })
  documentTypeId?: number;

  @ManyToOne(() => DocumentType, { eager: true, nullable: true })
  @JoinColumn({ name: 'document_type_id' })
  documentType?: DocumentType;

  @Column({
    name: 'document_number',
    type: 'varchar',
    length: 50,
    unique: true,
    nullable: true,
  })
  documentNumber?: string;

  @Column({ name: 'address', type: 'varchar', length: 200 })
  address!: string;

  @Column({ name: 'city', type: 'varchar', length: 50 })
  city!: string;

  @Column({ name: 'country_id', type: 'int', unsigned: true, nullable: true })
  countryId?: number;

  @ManyToOne(() => Country, { eager: true, nullable: true })
  @JoinColumn({ name: 'country_id' })
  country?: Country;

  @Column({ name: 'state', type: 'varchar', length: 50, nullable: true })
  state?: string;

  @Column({ name: 'zip_code', type: 'varchar', length: 20, nullable: true })
  zipCode?: string;

  @Column({ name: 'birth_date', type: 'date' })
  birthDate!: Date;

  @Column({ name: 'religious_affiliation', type: 'varchar', length: 100 })
  religiousAffiliation!: string;

  @Column({ name: 'gender_id', type: 'int', unsigned: true })
  genderId!: number;

  @ManyToOne(() => Gender, { eager: true })
  @JoinColumn({ name: 'gender_id' })
  gender!: Gender;

  @Column({ name: 'marital_status_id', type: 'int', unsigned: true })
  maritalStatusId!: number;

  @ManyToOne(() => MaritalStatus, { eager: true })
  @JoinColumn({ name: 'marital_status_id' })
  maritalStatus!: MaritalStatus;

  @Column({ name: 'health_insurance_id', type: 'int', unsigned: true })
  healthInsuranceId!: number;

  @ManyToOne(() => HealthInsurance, { eager: true })
  @JoinColumn({ name: 'health_insurance_id' })
  healthInsurance!: HealthInsurance;

  @Column({
    name: 'custom_health_insurance',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  customHealthInsurance?: string;

  @Column({
    name: 'referral_source',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  referralSource?: string;

  @Column({
    name: 'mita_number',
    type: 'int',
    unsigned: true,
    nullable: true,
  })
  mitaNumber?: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;

  @DeleteDateColumn({ name: 'deleted_at', nullable: true })
  deletedAt?: Date;

  @Column({ name: 'registered_by_id', type: 'int', unsigned: true })
  registeredById!: number;

  // RELACIONES
  /** Profesional que registró al participante. Nunca se modifica (historial). */
  @ManyToOne(() => User, { eager: true })
  @JoinColumn({ name: 'registered_by_id' })
  registeredBy!: User;

  /**
   * Profesional responsable actual. NULL = sigue con quien lo registró.
   * Se actualiza al aprobar una transferencia; el recorrido completo queda en
   * `case_transfers`.
   */
  @Column({
    name: 'assigned_to_id',
    type: 'int',
    unsigned: true,
    nullable: true,
  })
  assignedToId?: number | null;

  @ManyToOne(() => User, { nullable: true, eager: false })
  @JoinColumn({ name: 'assigned_to_id' })
  assignedTo?: User | null;

  // CONTACTOS DE EMERGENCIA (M:N - un contacto puede ser para varios participantes)
  @OneToMany(() => ParticipantEmergencyContact, (pivot) => pivot.participant, {
    cascade: true,
  })
  emergencyContacts!: ParticipantEmergencyContact[];

  @OneToMany(() => Case, (caseEntity) => caseEntity.participant, {
    cascade: true,
  })
  cases!: Case[];

  casesCount?: number;
}
