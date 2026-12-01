-- Migration: Trazabilidad de transferencias (rol del solicitante y países)
-- Description: Agrega requested_by_role, from_country_id y to_country_id a
--              case_transfers. Idempotente; también se aplica automáticamente
--              en src/migrate.ts.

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

DESCRIBE case_transfers;
