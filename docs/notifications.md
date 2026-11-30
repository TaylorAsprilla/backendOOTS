# Centro de notificaciones

Avisos por usuario dentro de OOTS (campana del encabezado y pantalla `/notifications`).
No hay correo, SMS ni WhatsApp en esta etapa.

## Modelo

Tabla `notifications` (migración `src/migrate.ts` paso 11, script manual `migrations/add-notifications.sql`).
Cada destinatario tiene su propia fila y su propio estado de lectura.

- `UNIQUE (user_id, event_key)`: un mismo evento no se notifica dos veces al mismo usuario (`INSERT IGNORE`).
- Índices: `(user_id, is_read, created_at)` y `(user_id, created_at)`.
- `dismissed_at`: ocultar no borra el registro. No hay purga automática; si se define una política de conservación (p. ej. 12 meses) se hace con una tarea programada.
- Los textos solo llevan el número del caso: nunca nombres, documentos ni nombres de archivo.

## Endpoints (`/api/v1/notifications`, siempre del usuario del JWT)

| Método | Ruta | Uso |
|---|---|---|
| GET | `/notifications?page&limit&status=all\|unread\|read&type&from&to` | Historial paginado (máx. 50 por página) |
| GET | `/notifications/unread-count` | `{ count }` |
| PATCH | `/notifications/read-all` | Marca todas las propias |
| PATCH | `/notifications/:id/read` | Marca una propia (404 si es de otro usuario) |
| DELETE | `/notifications/:id` | Oculta una propia (204) |

Ningún endpoint recibe un identificador de usuario.

## Generación (`NotificationsService.notify`)

Se llama después de confirmar la operación principal y nunca lanza errores (se registran en el log).
El módulo es `@Global` y la dependencia es opcional en los servicios que la usan.
Nunca se notifica a quien ejecutó la acción.

| Evento | Destinatarios | Categoría |
|---|---|---|
| Se solicita una transferencia | Profesional que tiene el caso | TRANSFER |
| Se entrega el informe de transferencia | SUPERVISOR y ADMIN; ADMIN_COUNTRY del país del caso | TRANSFER |
| Se aprueba la transferencia | Nuevo responsable (CASE) y quienes solicitaron/elaboraron (TRANSFER) | CASE / TRANSFER |
| Se rechaza la transferencia | Quien solicitó y quien elaboró el informe | TRANSFER |
| Otra persona (admin de país) agrega notas de progreso | Responsable y creador del caso | CASE |
| Otra persona cambia el estado o cierra el caso | Responsable y creador del caso | CASE |
| Otra persona adjunta un documento / consentimiento | Responsable y creador del caso | DOCUMENT |
| Se registra una discusión de caso | Supervisor y trabajador social | DISCUSSION |
| Se firma una revisión de supervisión | Persona supervisada o responsable del expediente | SUPERVISION |

Las ediciones que no cambian algo relevante (por ejemplo guardar un caso sin notas nuevas) no generan avisos.

## Actualización automática

Consulta periódica (polling) de `unread-count` cada 60 s, solo con la pestaña visible; al volver a la pestaña
se consulta de inmediato. Se eligió por simplicidad y costo: pocos usuarios concurrentes y sin infraestructura
adicional (SSE o WebSockets exigirían conexiones persistentes y coordinación entre instancias de Elastic Beanstalk).
El límite global (100 solicitudes/minuto por cliente) deja margen de sobra.
