# Registro de Deuda de Seguridad — Ruta Biker Sync

**Última actualización:** 2026-12-06 · **Base auditada:** `main` tras PR #13 (`89793dc`), PR #16 (`d0779a9`), PR #22 (`f71e932`), PR #23 (`326260a`), PR #24 (`cfaf902`), PR #25 (`b12ec38`), PR #26 (`902e882`), PR #27 (`a2b10e9`), PR #29 (`bde6103`) y PR #30 (`7fae00f`).

| # | Deuda | Estado | Esfuerzo | Bloqueante release | Decisión | Referencia / Issue |
|---|---|---|---|---|---|---|
| **1** | `4b`: rate limit global + HTTPS 307 (`TRUST_PROXY` hops reales en Render; `TRUST_PROXY=true` permite spoofing de `X-Forwarded-For`) | **Resuelta** | S | **Sí** | Cerrada (`TRUST_PROXY=3` medido y verificado en Render + rate limit global `3000/min` + redirect `307` + 13 tests) | [PR #29](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/pull/29) (`bde6103`), [Issue #14](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/issues/14) |
| **2** | `ADMIN_API_KEY` sin validación de entropía ni rechazo de placeholders en producción | **Resuelta** | S | Sí | Cerrada (clave rotada en Render + guard en arranque) | [PR #23](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/pull/23) (`326260a`) |
| **3** | `revokedSessionJtis` y `AdminAuthLockoutTracker` en memoria de proceso | **Aceptada con doc** | M | No (1 réplica) / Sí (>1 réplica) | Aceptada en single-instance (TTL 30 min) con ADR explícito | [ADR](./docs/architecture/admin-session-single-instance.md) |
| **4** | SSL explícito en `pool.ts` (`pg` no lee `sslmode` de la URL por defecto en todos los modos) | **Resuelta** | S | Sí (si External DB) | Cerrada (`rejectUnauthorized: true` explícito en producción + `DB_SSL_CA_CERT` opcional + 7 tests, verificado contra Neon en Render) | [PR #27](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/pull/27) (`a2b10e9`) |
| **5** | `4b` — sub-ítem: hops reales de Render | **Duplicada de #1** | — | — | Consolidada en Deuda #1 | [Issue #14](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/issues/14) |
| **6** | GitHub Actions deprecadas (Node.js 20 / `setup-java@v4`) | **Resuelta** | S | No | Cerrada (`checkout@v7`, `setup-node@v7`, `setup-java@v6`, `setup-gradle@v6`, 0 warnings) | [PR #16](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/pull/16) (`d0779a9`) |
| **7** | Test de `DELETE /v1/admin/session` con `Content-Type: application/json` y body vacío | **Resuelta** | S | No | Cerrada (`400 FST_ERR_CTP_EMPTY_JSON_BODY` + verificación estática de `api.js`/`http.js`) | [PR #22](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/pull/22) (`f71e932`) |
| **8** | `ops_dashboard.test.ts` débil (`toContain` estáticos) y ausencia de smoke E2E en CI | **Resuelta** | S–M | No | Cerrada: suite Playwright E2E (20/20 en `backend/e2e/web.e2e.mjs`) integrada en CI mediante job `e2e` dedicado con PostgreSQL 16 | `backend/e2e/web.e2e.mjs` + `.github/workflows/ci.yml` |
| **9** | Acoplamiento de `admin_session_hardening.test.ts` a `api.js` | **Ya resuelta** | — | No | Cerrada (desacoplada desde PR #13) | [PR #13](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/pull/13) (`89793dc`) |
| **10** | `x-admin-key` legacy sigue aceptándose (`adminAuth.ts` + `ops.ts` + monitor externo + scripts CLI) | Pendiente | M–L | No | Plan de migración operativa a token solo-lectura antes de retirar cabecera | [Issue #15](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/issues/15) |
| **11** | Procedimiento de rotación de `ADMIN_API_KEY` + `docs/ops/README.md` obsoleto (`localStorage`) | **Resuelta** | S | No | Runbook creado y `docs/ops/README.md` corregido | [admin-key-rotation.md](./docs/ops/admin-key-rotation.md) |
| **12** | E2E Playwright de web/backend no commiteados al repo ni integrados en CI | **Resuelta** | S–M | No | Cerrada junto con #8 (`backend/e2e/web.e2e.mjs` integrado con `playwright` en `devDependencies`, `npm run test:e2e` y job `e2e` en CI) | Consolidada con #8 |
| **13** | Documentación de `maplibre-gl` en `devDependencies` y requisito de build en Render | **Resuelta** | S | No | Documentado en `docs/play_store/render_deploy.md` | [render_deploy.md](./docs/play_store/render_deploy.md) |
| **14** | `worker-src` de MapLibre y automatización de updates | **Resuelta** | S | No | Runtime resuelto en PR #13 (self-hosted `'self'`) + Dependabot añadido en PR #16 | [PR #13](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/pull/13), [PR #16](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/pull/16) |

## Resumen operativo

- **Cerradas en esta fase (no requieren acción):** `#1` (`bde6103`), `#2` (`326260a`), `#4` (`a2b10e9`), `#6` (`d0779a9`), `#7` (`f71e932`), `#8` + `#12` (suite Playwright E2E en CI), `#9` (`89793dc`), `#11`, `#13`, `#14` (`89793dc` + `d0779a9`). (`#5` duplicada de `#1`).
- **Aceptadas con documentación (no se arreglan ahora):** `#3` ([ADR single-instance](./docs/architecture/admin-session-single-instance.md)).
- **Pendientes:** `#10` (retirada de `x-admin-key` legacy, no bloqueante, [Issue #15](https://github.com/rutabikerssync-bot/Ruta-Biker-Sync/issues/15)).
