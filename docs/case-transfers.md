# Transferencia de casos

Flujo en 4 pasos sobre `case_transfers` (ver `CaseTransfer`):

1. **Solicitud** (`PATCH /cases/:id/transfer`): SUPERVISOR, COORDINADOR, ADMIN o ADMIN_COUNTRY. Estado `AWAITING_REPORT`.
   El destino debe tener un rol de `CASE_ASSIGNABLE_ROLES` y estado `ACTIVE`; su país no limita la selección.
2. **Informe** (`PATCH /cases/:id/transfers/:transferId/report`): lo elabora el responsable actual (`assignedToId ?? createdById`) o ADMIN. Estado `PENDING`.
3. **Aprobación** (`PATCH /cases/:id/transfers/:transferId/approve`): SUPERVISOR, ADMIN o ADMIN_COUNTRY (de su país).
4. **Reasignación**: solo al aprobar, en una transacción. El caso no cambia de profesional antes.

## Regla de aprobación

Quien elaboró el informe no puede aprobarlo, con estas excepciones:

- **ADMIN**: siempre.
- **ADMIN_COUNTRY que es el responsable actual del caso** (`fromUserId`): puede aprobar su propia solicitud sin segundo aprobador.
  No aplica a `TRABAJO_SOCIAL` ni a un ADMIN_COUNTRY que no tenga el caso.

Cuando quien aprueba es también quien solicitó o elaboró el informe, `self_approved = 1`.

## Trazabilidad

| Dato | Columna |
| --- | --- |
| Solicitante y fecha de solicitud | `transferred_by_id`, `created_at` |
| Rol del solicitante al solicitar | `requested_by_role` |
| Responsable original / nuevo | `from_user_id` / `to_user_id` |
| País de origen (del participante) / destino | `from_country_id` / `to_country_id` |
| Informe y fecha | `work_summary`, `assessment`, `achievements`, `recommendations`, `reported_by_id`, `reported_at` |
| Motivo | `reason` |
| Aprobador, fecha y observación | `reviewed_by_id`, `reviewed_at`, `review_note` |
| Resultado | `status` (`APPROVED` / `REJECTED`) |
| Misma persona solicitó/aprobó | `self_approved` |

Los registros anteriores a `requested_by_role`, `from_country_id` y `to_country_id` los tienen vacíos.

## Qué conserva la aprobación

Solo actualiza `cases.assigned_to_id` y, si era su único caso abierto, `participants.assigned_to_id`.
No modifica `participants.registered_by_id`, las notas de progreso, los documentos ni el historial del caso.

## Esquema

`migrate.ts` agrega las columnas al arrancar; el script manual es `migrations/add-case-transfer-self-approved.sql`.
