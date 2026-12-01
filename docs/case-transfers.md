# Transferencia de casos

Flujo en 4 pasos sobre `case_transfers` (ver `CaseTransfer`):

1. **Solicitud** (`PATCH /cases/:id/transfer`): SUPERVISOR, COORDINADOR, ADMIN o ADMIN_COUNTRY. Estado `AWAITING_REPORT`.
   El destino debe tener un rol de `CASE_ASSIGNABLE_ROLES` y estado `ACTIVE`; su país no limita la selección.
2. **Informe** (`PATCH /cases/:id/transfers/:transferId/report`): lo elabora el responsable actual (`assignedToId ?? createdById`) o ADMIN. Estado `PENDING`.
3. **Aprobación** (`PATCH /cases/:id/transfers/:transferId/approve`): SUPERVISOR, ADMIN o ADMIN_COUNTRY (de su país).
4. **Reasignación**: solo al aprobar, en una transacción. El caso no cambia de profesional antes. Al aprobar se revalida que el destino siga `ACTIVE` y con rol asignable; si no, 409 y hay que solicitar de nuevo.

## Regla de aprobación

Quien elaboró el informe no puede aprobarlo, con estas excepciones:

- **ADMIN**: siempre.
- **ADMIN_COUNTRY que es el responsable actual del caso** (`fromUserId`): puede aprobar su propia solicitud sin segundo aprobador.
  No aplica a `TRABAJO_SOCIAL` ni a un ADMIN_COUNTRY que no tenga el caso.

Cuando quien aprueba es quien elaboró el informe (o quien solicitó, si no hay informe), `self_approved = 1`. Un supervisor que solicita pero no elabora el informe no queda marcado.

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

## Alcance tras una transferencia entre países

Los roles de país (ADMIN_COUNTRY, SUPERVISOR, COORDINADOR) ven un caso solo si el participante y el responsable son de su país. Para que una transferencia entre países no deje el caso sin supervisión, un caso con una transferencia `APPROVED` sigue visible para los roles de país del **país de origen** y del **país de destino** (`caseTransferredThroughCountry` en `responsible-scope.ts`). Esto aplica al caso y a lo que cuelga de él, no al registro del participante.

## Qué conserva la aprobación

Solo actualiza `cases.assigned_to_id` y, si era su único caso abierto, `participants.assigned_to_id`.
No modifica `participants.registered_by_id`, las notas de progreso, los documentos ni el historial del caso.

## Esquema

`migrate.ts` agrega las columnas al arrancar. Scripts manuales: `migrations/add-case-transfer-self-approved.sql` (`self_approved`) y `migrations/add-case-transfer-traceability.sql` (rol del solicitante y países).
