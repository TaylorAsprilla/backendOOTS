-- Autor de cada nota de progreso (equivale al paso 6d de src/migrate.ts, que se
-- aplica solo al arrancar la app). No modifica datos: las notas anteriores
-- quedan con created_by_id NULL porque su autor no quedó registrado.

ALTER TABLE progress_notes
  ADD COLUMN created_by_id INT UNSIGNED NULL,
  ADD CONSTRAINT fk_progress_notes_created_by_id
    FOREIGN KEY (created_by_id) REFERENCES users (id);
