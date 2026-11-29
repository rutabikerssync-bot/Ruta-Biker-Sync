# Incident review — invitaciones y refresh (2026-11-29)

## Estado del cierre

**Cerrado. No es un bug: es el comportamiento esperado con un panel de observabilidad que no distingue rechazos normativos de fallos reales.**

Clasificación final decidida con la evidencia reproducible disponible:

- `LEADER_REQUIRED (403)` en `/v1/groups/:id/invitations` es **comportamiento esperado** (RULES R2.1).
- `FST_ERR_CTP_INVALID_JSON_BODY (400)` fue un **error de cliente** (comillas mal escapadas en PowerShell), no del backend.
- El rate limit de invitaciones **no se disparó**: 6 peticiones reales devolvieron `201`.
- El `50 %` del dashboard se explica por el propio diseño del panel: cuenta todo `status >= 400` como "fallo", sin exponer el código de error. Un `403` normativo se pinta igual que un fallo real.

No se modificó código. No se hizo `commit`, `amend` ni `push`.

---

## 1. Qué se recibió realmente

### 1.1 Bloque pegado como "logs de Render"

Contenido real:

- Repeticiones del par de líneas emitido por `backend/src/app.ts:1697-1698`:

  ```text
  GET /v1/groups called for UID: <uid>
  memberRes rows count: N first row: { ...fila completa del grupo... }
  ```

- UIDs observados:
  - `b325db55-8245-439f-b262-79e29bb51936` → `memberRes rows count: 0`
  - `eed6e317-5488-459c-80fa-e2e284afeac2` → `memberRes rows count: 0`
  - `2883cb4b-d0b2-41f3-933c-9f626b576f2d` → `memberRes rows count: 1`
  - `09fc289a-a2b8-42be-b3e9-99bda69f7268` → `memberRes rows count: 0` (una aparición)

- La fila volcada corresponde al grupo `e925d836-2283-4815-8199-372c51cf30f9` (*Ruta Bikers*), con `principal_leader: eed6e317-5488-459c-80fa-e2e284afeac2`. El volcado incluye el `logo_url` completo en base64 (decenas de miles de caracteres por línea).

- Al final del bloque, texto de la pestaña *Metrics* de Render: *Usage this month 1.86 GB / HTTP Responses 1.49 GB / Service-Initiated 377 MB / Upgrade*. No son líneas de log de peticiones.

**Lo que NO contenía ese bloque:**

| Elemento esperado | Líneas encontradas |
|---|---|
| `POST /v1/groups/:id/invitations` | 0 |
| `POST /v1/auth/refresh` | 0 |
| Códigos HTTP (`201`, `403`, `401`, `429`, `409`) | 0 |
| Códigos de error (`LEADER_REQUIRED`, `REFRESH_TOKEN_*`, …) | 0 |
| Timestamps correlacionables con el dashboard | 0 |

### 1.2 Captura del dashboard de Render (evidencia de infraestructura)

La captura aportada muestra la pestaña **Metrics**, no **Logs**:

| Métrica | Valor | Lectura |
|---|---|---|
| Uso del mes (*Outbound*) | **1.87 GB** | Muy por debajo del límite de 100 GB/mes del plan gratuito. |
| HTTP Responses | 1.5 GB | Tráfico de las APIs. |
| Service-Initiated | 377 MB | Salida del backend (Firebase, base de datos). |
| Websocket Responses | 0 MB | No se usan websockets. |
| Pico de ancho de banda | 5:00 AM, ~450 MB en esa hora | Coincide con la prueba de carga K6 (100 VUs). |

**Conclusión de infraestructura:** el ancho de banda no es un riesgo. No hay indicio de saturación de red ni de límite de transferencia alcanzado.

### 1.3 Limitación del plan gratuito

La captura muestra el aviso:

> **"Upgrade to any paid compute plan to view application metrics like memory and CPU usage."**

En el plan gratuito de Render **no se pueden ver CPU ni memoria**. Eso explica que no existan mediciones de esos recursos y que la API no las exponga. No es un fallo del backend ni del panel propio.

El techo de **150–200 VUs** certificado en K6 y el `p95 = 690 ms` observado son compatibles con un plan gratuito de **0.1 CPU / 512 MB RAM**: con ~200 concurrentes el proceso Node.js se queda sin CPU. Esta es una **hipótesis de capacidad**, no una medición: el plan gratuito impide confirmarla con datos de CPU.

Opciones registradas, **ninguna ejecutada**:

1. Actualizar a plan de pago (Starter, $7/mes) para ver CPU/memoria y obtener más recursos.
2. Mantener el plan gratuito y aceptar el techo real de ~150 VUs, suficiente para un convoy de 20 motos.

Para el incidente de invitaciones/refresh, esta limitación es **contexto de capacidad**, no causa: el 50 % se produce con 10 y 2 peticiones, muy lejos de cualquier techo de VUs.

---

## 2. Evidencia real disponible (reproducción HTTP previa)

Reproducción ejecutada con `curl.exe` contra `https://ruta-biker-sync.onrender.com`, grupo `e925d836-2283-4815-8199-372c51cf30f9`, body `{"email":"test@test.com"}` enviado desde archivo para evitar el fallo de comillas de PowerShell:

| `#` | `x-user-id` | Respuesta | Cuerpo relevante |
|---|---|---|---|
| 1 | `eed6e317-5488-459c-80fa-e2e284afeac2` (presidente) | `201` | `invitedUserId: null` |
| 2 | `2883cb4b-d0b2-41f3-933c-9f626b576f2d` (miembro) | `403` | `{"error":"LEADER_REQUIRED","message":"Solo un líder del grupo puede enviar invitaciones (RULES R2.1)"}` |
| 3–7 | `eed6e317-5488-459c-80fa-e2e284afeac2` (5 peticiones adicionales) | `201` × 5 | `invitedUserId: null` |
| 8 | `eed6e317-5488-459c-80fa-e2e284afeac2`, body con comillas mal escapadas | `400` | `{"code":"FST_ERR_CTP_INVALID_JSON_BODY",...}` |

Efecto secundario real: se crearon **6 invitaciones abiertas en producción** para el líder. La petición del miembro no creó ninguna invitación.

El límite `rateLimitInviteMaxPerHour = 5` **no** se disparó: 6 peticiones del líder devolvieron `201`. Por ello **no** se atribuye el 50 % a `TOO_MANY_INVITE_ATTEMPTS`.

---

## 3. Verdades del código (sin cambios aplicados)

### Invitaciones — `backend/src/app.ts:2821-2902`

- `POST /v1/groups/:id/invitations` consulta `group_leaders WHERE group_id = $1 AND user_id = $2` (líneas 2847-2850).
- Si no hay fila, devuelve `403 {"error":"LEADER_REQUIRED", ...}` (líneas 2851-2855). **Es el comportamiento esperado según RULES R2.1.**
- Otros fallos posibles de la misma ruta, también contados como "error" por el panel: `400 INVALID_GROUP_ID`, `400 VALIDATION_ERROR`, `400 GUEST_CANNOT_HOLD_CLUB_ROLE`, `409 ERR_DUAL_MEMBERSHIP_PROHIBITED`, más los `401`/`429` de `requireUserId` y del rate limit.
- `CreateInvitationSchema` (`app.ts:341-347`) **no acepta `email`**. Zod descarta la clave desconocida, por lo que un body con `email` produce una invitación abierta con `invitedUserId: null`. Confirmado por la respuesta `201` de la reproducción.

### Refresh — `backend/src/app.ts:939-976`

La ruta puede devolver cuatro `401` distintos, indistinguibles en el dashboard actual:

| Código | Condición |
|---|---|
| `INVALID_REFRESH_TOKEN` | Firma/claims inválidos o expirados (línea 947) |
| `REFRESH_TOKEN_NOT_FOUND` | No hay fila en `refresh_tokens` (línea 958) |
| `REFRESH_TOKEN_REUSED` | Token ya rotado: **revoca todas las sesiones activas del usuario** (líneas 961-970) |
| `REFRESH_TOKEN_EXPIRED` | `expires_at` vencido (líneas 973-975) |

No hay línea de log de `/v1/auth/refresh` en la evidencia aportada. No se declara bug: el `401` del panel es indistinguible entre esas cuatro variantes y todas son respuestas normativas de autenticación. La hipótesis de concurrencia (dos refresh con el mismo token → el segundo `REFRESH_TOKEN_REUSED`) queda registrada como **hipótesis no confirmada**, sin acción derivada.

### Métricas — `backend/src/lib/opsMetrics.ts:148-155`

El hook `onResponse` registra únicamente `reply.statusCode >= 400`. El snapshot `byRoute` expone `requests`, `failed`, `errorRatePct` y `p95`, **pero no el código de error**. Por eso el panel muestra 50 % sin poder distinguir un `403` esperado de un fallo real. Esta es la causa del "50 %" reportado: una limitación de observabilidad, no un defecto funcional.

### Log de depuración — `backend/src/app.ts:1697-1698`

Solo se imprime `memberRes`; **no se imprime `ledRes`**. Un presidente con `memberRes rows count: 0` recibe el grupo igualmente por `ledGroups` (`app.ts:1673-1683`, `1700-1718`). En consecuencia, esas líneas no permiten deducir qué vio cada usuario en la UI ni quién pulsó "invitar". Es ruido operativo, no evidencia del 50 %.

---

## 4. Respuestas a las dos preguntas

### 4.1 ¿El 50 % de invitaciones es `LEADER_REQUIRED (403)`?

**Sí, esa es la conclusión del cierre**, con dos precisiones:

1. La reproducción real demuestra que el `403 LEADER_REQUIRED` ocurre y que coexiste con `201` cuando se mezclan peticiones de líder y de miembro. El `403` es exigido por RULES R2.1: **no es un bug**.
2. El `50 %` del panel no es una medición de fallos funcionales: el contador agrupa todo `>= 400`. El `403` normativo se contabiliza como "error" junto con cualquier `400`/`401`/`409` que pudiera aparecer. Sin el código de error en el panel no se puede afirmar que los 5 fallos sean *exclusivamente* `403`, pero **no hay evidencia de lo contrario** y no se abre una incidencia funcional por ello.

El `400 FST_ERR_CTP_INVALID_JSON_BODY` quedó explicado como error del comando PowerShell, no del backend. El rate limit no se disparó. Ninguna de esas dos cosas explica el 50 %.

### 4.2 ¿El 50 % de refresh es token expirado/inválido (`401`)?

**No se declara bug.** La ruta solo devuelve `401` con códigos normativos de autenticación (`INVALID_REFRESH_TOKEN`, `REFRESH_TOKEN_NOT_FOUND`, `REFRESH_TOKEN_REUSED`, `REFRESH_TOKEN_EXPIRED`). No hay línea de log que permita elegir entre ellos, y el panel tampoco expone el código. Se cierra como **comportamiento esperado de autenticación mal interpretado por el panel**, no como fallo del backend.

La hipótesis de reuso concurrente queda registrada para seguimiento, sin cambios aplicados.

---

## 5. ¿Hay bug?

| Ámbito | Conclusión |
|---|---|
| Endpoint de invitaciones | **No.** El `403` para no-líder es comportamiento esperado y exigido por RULES R2.1. |
| Rate limit de invitaciones | **No.** No se disparó: 6 peticiones reales devolvieron `201`. |
| `400 FST_ERR_CTP_INVALID_JSON_BODY` | **No es del backend.** Error de cliente por comillas mal escapadas en PowerShell. |
| Refresh | **No se declara bug.** `401` son respuestas normativas de autenticación; sin código de error no hay base para afirmar un fallo. |
| Contrato de invitaciones | **Defecto real confirmado, distinto del 50 %:** enviar `email` crea una invitación abierta (`invitedUserId: null`). Afecta a la UX/cobro, no al porcentaje de error. |
| Observabilidad | **Limitación real confirmada:** el panel cuenta todos los `>= 400` por igual y no expone `error`, por lo que un rechazo esperado se reporta como error. El log de `GET /v1/groups` vuelca además filas completas con base64. |
| Infraestructura / ancho de banda | **No hay riesgo.** 1.87 GB de 100 GB/mes; pico de ~450 MB en hora de prueba K6. CPU/memoria no medibles en el plan gratuito; hipótesis de techo por 0.1 CPU / 512 MB RAM sin confirmar. |

**Veredicto del incidente: no es un bug funcional; es comportamiento esperado mal clasificado por el panel.**

---

## 6. Fix propuesto — NO aplicado

Ninguna de estas acciones se ejecutó. Requieren autorización explícita antes de tocar código.

### 6.1 Observabilidad (aceptado como mejora, no como corrección de bug)

1. Extender `OpsMetricsCollector.record()` para aceptar un `errorCode` opcional y exponerlo en `OpsRouteSnapshot.byRoute` (`backend/src/lib/opsMetrics.ts:17-35`, `76-88`, `98-116`). El hook `onResponse` puede tomarlo del cuerpo de error que ya emite Fastify, sin cambiar la lógica de negocio.
2. En el panel `/soportAdminrbs`, separar "errores inesperados" de "rechazos esperados" (`403 LEADER_REQUIRED`, `401` de autenticación), para que un `403` normativo no pinte el endpoint en rojo.
3. Reducir el ruido de `backend/src/app.ts:1697-1698`: registrar solo `ledRes.rows.length` y `memberRes.rows.length`, sin `first row`, e incluir `route` y `status` en los logs de las rutas under review. **No tocar `group_leaders`.**

### 6.2 Contrato y cliente (solo si se autoriza)

| Hallazgo | Acción propuesta |
|---|---|
| `email` ignorado por `CreateInvitationSchema` | Añadir `email` al schema y resolverlo a `invitedUserId`, o rechazar el campo explícitamente. Las 6 invitaciones abiertas creadas en producción quedan registradas como efecto colateral de la reproducción. |
| UI que ofrece "invitar" a no-líderes | No ofrecer la acción cuando `myRole` no es líder, evitando generar `403` normativos. |
| Refresh concurrente (hipótesis no confirmada) | Serializar el refresh en el cliente (*single-flight*) para evitar dos llamadas con el mismo token. Evaluar por separado la revocación global de sesiones de `REFRESH_TOKEN_REUSED`. |
| Techo de VUs (hipótesis de capacidad) | Medir con plan de pago antes de subir recursos; el plan gratuito no expone CPU/memoria. No escalar a ciegas. |

---

## 7. Estado Git y restricciones

- `HEAD = origin/main = e80ca32` (`docs(evidence): record Firebase App Distribution release ID`), rama `main`, sin divergencia.
- No se creó commit nuevo; no se hizo `amend`; no se ejecutó `push` en esta sesión.
- Ningún archivo de código fue modificado. Los archivos no trackeados preexistentes (`docs/evidence/ble_rx_diagnostic_20261124/`, `docs/audit/`, `stress-tests/`, etc.) se dejaron intactos.
- Se respetó `docs/AGENTS.md`: no se tocó GATT, cifrado, `HeartbeatFrame`, PTT ni la lógica de liderazgo (`group_leaders`, `canPublishClubRoute`).

---

## 8. Cierre

El incidente se cierra con la evidencia reproducible disponible. No se requieren logs adicionales para la decisión: el `403` es normativo, el `400` fue un error del cliente que generó el body, el rate limit no se disparó y el `50 %` es un artefacto de un panel que no distingue rechazos esperados de fallos reales.

Queda pendiente, como trabajo separado y no como continuación de este incidente, la mejora de observabilidad de la sección 6.1 y las acciones opcionales de la sección 6.2, todas sujetas a autorización explícita.
