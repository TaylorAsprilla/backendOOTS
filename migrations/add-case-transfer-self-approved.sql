-- Migration: Marca de autoaprobación en transferencias
-- Description: Excepción: un ADMIN_COUNTRY que es el responsable actual del caso
--              puede aprobar su propia solicitud de transferencia. self_approved
--              deja constancia de que la misma persona solicitó/elaboró y aprobó.
--              Idempotente; también se aplica automáticamente en src/migrate.ts.

SET @has_col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'case_transfers'
    AND COLUMN_NAME = 'self_approved'
);

SET @sql = IF(
  @has_col = 0,
  'ALTER TABLE case_transfers ADD COLUMN self_approved TINYINT(1) NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

DESCRIBE case_transfers;

-- Trazabilidad: rol del solicitante y países de origen/destino
SET @has_role_col = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'case_transfers'
    AND COLUMN_NAME = 'requested_by_role'
);

SET @sql = IF(
  @has_role_col = 0,
  'ALTER TABLE case_transfers
     ADD COLUMN requested_by_role VARCHAR(40) NULL,
     ADD COLUMN from_country_id INT UNSIGNED NULL,
     ADD COLUMN to_country_id INT UNSIGNED NULL',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
