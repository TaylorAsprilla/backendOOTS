-- Responsable actual del participante (se conserva registered_by_id como historial).
-- Equivale al paso 6b de src/migrate.ts (se aplica solo al arrancar la app).
-- Ejecutar a mano en producción si se prefiere no esperar al arranque.

ALTER TABLE participants
  ADD COLUMN assigned_to_id INT UNSIGNED NULL,
  ADD CONSTRAINT fk_participants_assigned_to_id
    FOREIGN KEY (assigned_to_id) REFERENCES users (id);

-- OPCIONAL: reparar participantes cuyo caso ya fue transferido (APROBADA) antes
-- de existir esta columna. Toma el responsable actual del caso transferido.
-- Revisar el SELECT antes de ejecutar el UPDATE: si un participante tiene
-- varios casos transferidos a distintos profesionales, define a mano quién queda.
--
-- SELECT p.id, p.registered_by_id, c.id AS case_id, c.assigned_to_id
--   FROM participants p
--   JOIN cases c ON c.participant_id = p.id
--  WHERE c.assigned_to_id IS NOT NULL
--    AND c.assigned_to_id <> p.registered_by_id
--    AND EXISTS (SELECT 1 FROM case_transfers t
--                 WHERE t.case_id = c.id AND t.status = 'APPROVED');
--
-- UPDATE participants p
--   JOIN cases c ON c.participant_id = p.id
--    SET p.assigned_to_id = c.assigned_to_id
--  WHERE p.assigned_to_id IS NULL
--    AND c.assigned_to_id IS NOT NULL
--    AND c.assigned_to_id <> p.registered_by_id
--    AND EXISTS (SELECT 1 FROM case_transfers t
--                 WHERE t.case_id = c.id AND t.status = 'APPROVED');
