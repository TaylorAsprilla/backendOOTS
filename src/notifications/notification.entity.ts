import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../users/entities/user.entity';

/**
 * Notificación individual: cada destinatario tiene su propia fila y su propio
 * estado de lectura. `eventKey` identifica el evento que la originó; junto con
 * el destinatario es único, así un mismo evento nunca se notifica dos veces.
 */
@Entity('notifications')
@Index('UQ_notifications_user_event', ['userId', 'eventKey'], { unique: true })
@Index('IDX_notifications_user_read_created', ['userId', 'isRead', 'createdAt'])
@Index('IDX_notifications_user_created', ['userId', 'createdAt'])
export class Notification {
  @PrimaryGeneratedColumn({ type: 'int', unsigned: true })
  id!: number;

  @Column({ name: 'user_id', type: 'int', unsigned: true })
  userId!: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user?: User;

  @Column({ type: 'varchar', length: 30 })
  type!: string;

  @Column({ type: 'varchar', length: 150 })
  title!: string;

  @Column({ type: 'varchar', length: 500 })
  message!: string;

  @Column({ name: 'entity_type', type: 'varchar', length: 30, nullable: true })
  entityType?: string | null;

  @Column({ name: 'entity_id', type: 'int', unsigned: true, nullable: true })
  entityId?: number | null;

  /** Ruta interna de Angular. Abrirla no da acceso: el destino valida permisos. */
  @Column({ name: 'action_url', type: 'varchar', length: 255, nullable: true })
  actionUrl?: string | null;

  @Column({ name: 'event_key', type: 'varchar', length: 120 })
  eventKey!: string;

  @Column({ name: 'is_read', type: 'boolean', default: false })
  isRead!: boolean;

  @Column({ name: 'read_at', type: 'datetime', nullable: true })
  readAt?: Date | null;

  /** Ocultada por el usuario (se conserva el registro; no se borra físicamente). */
  @Column({ name: 'dismissed_at', type: 'datetime', nullable: true })
  dismissedAt?: Date | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
