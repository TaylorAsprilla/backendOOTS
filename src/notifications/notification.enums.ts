/** Categoría de la notificación (sirve también como filtro en el historial). */
export enum NotificationType {
  CASE = 'CASE',
  TRANSFER = 'TRANSFER',
  DOCUMENT = 'DOCUMENT',
  DISCUSSION = 'DISCUSSION',
  SUPERVISION = 'SUPERVISION',
}

/** Registro al que apunta la notificación. */
export enum NotificationEntityType {
  CASE = 'CASE',
  TRANSFER = 'TRANSFER',
  DOCUMENT = 'DOCUMENT',
  CASE_DISCUSSION = 'CASE_DISCUSSION',
  SUPERVISION_REVIEW = 'SUPERVISION_REVIEW',
}

export enum NotificationReadFilter {
  ALL = 'all',
  UNREAD = 'unread',
  READ = 'read',
}
