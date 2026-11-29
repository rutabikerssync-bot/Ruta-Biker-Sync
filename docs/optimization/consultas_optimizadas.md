# Consultas optimizadas

Fecha: 2026-11-29. Las reescrituras de las secciones 1 y 2 están **aplicadas** en `backend/src/lib/admin.ts`. El resto son recomendaciones: `backend/src/app.ts` se dejó intacto porque concentraba cambios del usuario. Todo se probó primero contra `rbs_bench` con `EXPLAIN (ANALYZE, BUFFERS)`.

## 1. Q01 — Búsqueda de usuarios en administración

**Ubicación:** `backend/src/lib/admin.ts:540-544` (`listAdminUsers`).

### Antes

```ts
conditions.push(`(u.email ILIKE $${paramIndex} OR u.display_name ILIKE $${paramIndex})`);
```

`email` es `CITEXT`. `ILIKE` sobre CITEXT no resuelve al opclass `gin_trgm_ops`, así que aunque exista un índice trgm sobre `email`, el plan es `Seq Scan`.

**EXPLAIN antes:** `Seq Scan on users` (20.000 filas), `Rows Removed by Filter: 19889`, 344 buffers, **13,30 ms** (media pgss: **14,60 ms**).

### Después (aplicado)

```ts
conditions.push(
  `(u.email::text ILIKE $${paramIndex} OR u.display_name ILIKE $${paramIndex})`
);
```

`::text` preserva la semántica (ambas comparaciones siguen siendo case-insensitive) y habilita el índice.

**EXPLAIN después:** `BitmapOr` de `idx_users_email_text_trgm` + `idx_users_display_name_trgm`, 54 buffers, **0,57 ms** (media pgss: **0,45 ms**, −96,9 %).

Requiere la migración `0032` de [`indices.md`](indices.md). Ambos se entregan juntos.

## 2. Q02 — Búsqueda de clubes en administración

**Ubicación:** `backend/src/lib/admin.ts:337-341` (`listAdminGroups`).

### Antes

```sql
SELECT g.id, g.name, g.country_code
FROM groups g JOIN users u ON g.principal_leader = u.id
WHERE (g.name ILIKE $1 OR u.email ILIKE $1)
ORDER BY g.created_at DESC LIMIT 50;
```

El `OR` entre dos tablas queda como `Join Filter` y bloquea el pushdown: `Seq Scan` en `users` (20.000) y en `groups` (2.000). Media pgss **3,87 ms**; solo con índices **3,96 ms** (sin mejora).

### Después (reescritura aplicada)

```sql
SELECT g.id, g.name, g.country_code
FROM groups g
WHERE (
  g.name ILIKE $1
  OR EXISTS (
    SELECT 1 FROM users u
    WHERE u.id = g.principal_leader AND u.email::text ILIKE $1
  )
)
ORDER BY g.created_at DESC LIMIT 50;
```

La condición pasa a la tabla `g`; la subconsulta `EXISTS` se resuelve una vez (`hashed SubPlan`) y usa `idx_users_email_text_trgm`.

| Métrica | Antes | Después | Mejora |
|---|---:|---:|---:|
| `mean_exec_time` (12 pasadas, caché caliente) | 3,73 ms | 1,28 ms | **65,7 %** |
| EXPLAIN suelto | 10,96 ms | 1,32 ms | 88,0 % |
| Buffers | 418 | 118 | −71,8 % |

`idx_groups_name_trgm` se creó en el experimento pero el optimizador prefirió `Seq Scan` en `groups` (solo 2.000 filas), por lo que **no se incluyó** en la migración.

### Código TS sugerido

```ts
if (options.search) {
  conditions.push(
    `(g.name ILIKE $${paramIndex} OR EXISTS (
       SELECT 1 FROM users u
       WHERE u.id = g.principal_leader AND u.email::text ILIKE $${paramIndex}
     ))`
  );
  params.push(`%${options.search}%`);
  paramIndex++;
}
```

El `JOIN users` de `listAdminGroups` sigue siendo necesario para el `COUNT(*)` y las columnas del listado; la reescritura se aplica solo al predicado. La suite completa de backend pasó con el cambio.

## 3. Q04 — Filtro por país en `/rodadas`

**Ubicación:** `backend/src/app.ts:6840`.

```sql
AND upper(trim(country_code)) = $1
```

La función sobre la columna inutiliza `idx_public_ride_listings_country`. Dos opciones:

- **Opción A (sin tocar `app.ts`):** índice de expresión `idx_prl_country_board_expr` (ya propuesto en `0032`). Medido: **5,14 → 0,15 ms** (−97,1 %).
- **Opción B (reescritura):** `AND country_code = $1` aprovecha el índice existente, pero `app.ts` está modificado por el usuario y no se tocó.

Se eligió la Opción A para no interferir con el trabajo pendiente.

## 4. Otras reescrituras recomendadas (no aplicadas)

| Prioridad | Ubicación | Cambio | Beneficio esperado |
|---|---|---|---|
| Alta | `app.ts:5744-5827` (cierre de rodada) | Reemplazar el bucle por `INSERT … SELECT` desde `unnest($1::uuid[])` y agregar un único `awardMileageAndExperienceBadges` por lote | Elimina 3–4 round-trips por participante |
| Alta | `lib/clubDecisions.ts:307-320` | `LEFT JOIN LATERAL` para tallies/receipts + `countEligibleVoters` en CTE único | Elimina 3 queries por decisión |
| Alta | `app.ts:3936-3961`, `lib/fcm.ts:104,116` | Una sola consulta con `ANY($1::uuid[])` para membresías, tokens y consentimientos | De 2N a 3 consultas |
| Media | `app.ts:4204-4209` | `JOIN` contra `fcm_tokens` con `ANY` en lugar de 1 query por rescatista | De N a 1 consulta |
| Media | Endpoints sin `LIMIT` (ver `diagnostico_consultas.md §4`) | `LIMIT` por defecto + cursor (`keyset`) | Acota memoria y transferencia |
| Media | `admin.ts:388,574,752,916` | Sustituir `OFFSET` por paginación por clave (`WHERE id < $cursor ORDER BY id DESC`) | Evita escanear las filas omitidas |
| Media | `app.ts:787` | `WHERE email = $1` (CITEXT ya es case-insensitive) | Quita `LOWER()` sobre la columna |
| Baja | `app.ts:5032,5049` | Dos ramas SQL según `groupId` esté presente, en vez de `OR $1 IS NULL` | Hace sargable el filtro |
| Baja | `app.ts:6822,6840` | Normalizar `country_code` al insertar y consultar con `=` | Permite quitar índices de expresión |

## 5. Verificación

Todas las consultas de las secciones 1–3 se ejecutaron con `EXPLAIN (ANALYZE, BUFFERS)` en `rbs_bench`, con `app.user_id` fijado para ejercitar RLS. Los planes completos se guardaron en `explain_final_before.txt` / `explain_final_after.txt` (temporales, fuera del repositorio). La tabla consolidada está en [`README.md`](README.md).
