-- Índices del módulo Historial de Transferencias (equivale al paso 6c de src/migrate.ts).
-- No modifica datos. Si ya existen, MySQL devuelve "Duplicate key name": se puede ignorar.
--
-- case_transfers(status, reviewed_at): el listado filtra por estado (por defecto
--   APPROVED) y por rango de fecha de aprobación.
-- cases(assigned_to_id): el alcance de PSICOLOGO/ORIENTADOR/TRABAJO_SOCIAL/USER
--   filtra por responsable actual; esa columna no tenía índice.
-- No se agregan índices para from_user_id, to_user_id ni transferred_by_id:
--   sus claves foráneas ya los crean. El filtro de fecha usa COALESCE(reviewed_at,
--   created_at) y no se puede indexar; el volumen de transferencias es bajo.

CREATE INDEX IDX_case_transfers_status_reviewed ON case_transfers (status, reviewed_at);
CREATE INDEX IDX_cases_assigned_to ON cases (assigned_to_id);
