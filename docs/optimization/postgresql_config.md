# Configuración PostgreSQL

Fecha: 2026-11-29. Aplicado al clúster `16/main` de PostgreSQL 16.15 en WSL Ubuntu (puerto 5433). **No se tocó PostgreSQL 17 de Windows** (`C:\Program Files\PostgreSQL\17`).

## 1. Antes / después

Valores efectivos leídos con `SHOW` antes y después del reinicio.

| Parámetro | Antes | Después | Justificación con evidencia |
|---|---|---|---|
| `shared_preload_libraries` | *(vacío)* | `pg_stat_statements` | Necesario para medir `total_exec_time`; requiere reinicio |
| `shared_buffers` | 128 MB | 2 GB | 7,8 GiB RAM → ~25 %. Eliminó `shared read=393` en Q03/Q04 |
| `effective_cache_size` | 4 GB | 5 GB | ~64 % de RAM; planeador SSD |
| `work_mem` | 4 MB | 16 MB | Sorts/HashAggregate de hasta 20.000 filas en Q01/Q02 |
| `maintenance_work_mem` | 64 MB | 512 MB | Creación de índices GIN y `VACUUM` del dataset |
| `random_page_cost` | 4 | 1,1 | WSL sobre SSD; habilita índices en Q04/Q07/Q10 |
| `effective_io_concurrency` | 1 | 200 | SSD; complementa `random_page_cost` |
| `log_min_duration_statement` | −1 (desactivado) | 1 s | Registra solo consultas lentas sin inundar el log |
| `pg_stat_statements.max` | n/a | 10000 | 12 consultas medidas + margen |
| `pg_stat_statements.track` | n/a | `all` | Incluye sentencias anidadas (RLS) |
| `max_connections` | 100 | 100 | **Sin cambio**; ver `fastify.md` para el pool |

## 2. Cómo se aplicó

1. Backup de los archivos originales:
   - `C:\Users\ozmar\AppData\Local\Temp\opencode\pg_backup\postgresql.conf.bak`
   - `C:\Users\ozmar\AppData\Local\Temp\opencode\pg_backup\pg_hba.conf.bak`
2. `ALTER SYSTEM SET …` (10 sentencias, autocommit; `ALTER SYSTEM` no permite bloqueo de transacción).
3. Los parámetros de `pg_stat_statements` se aplicaron **después** del primer reinicio (antes no existen como GUC).
4. `pg_ctlcluster 16 main restart` y verificación con `SHOW`.
5. `CREATE EXTENSION IF NOT EXISTS pg_stat_statements;` en `rbs_test` y `rbs_bench`.
6. `SELECT pg_stat_statements_reset();` antes de cada fase de medición.

Archivo generado por `ALTER SYSTEM`: `/var/lib/postgresql/16/main/postgresql.auto.conf`. La opción `wsl -d Ubuntu -u root` permitió elevación sin contraseña (no se usó `sudo`).

## 3. `pg_hba.conf` — hallazgo (sin cambio)

Reglas activas encontradas:

```
local   all   postgres   peer
local   all   all        peer
host    all   all        127.0.0.1/32   scram-sha-256
host    all   all        ::1/128        scram-sha-256
host    all   all        0.0.0.0/0      scram-sha-256
host    replication all  127.0.0.1/32   scram-sha-256
host    replication all  ::1/128        scram-sha-256
```

- **Positivo:** no hay `md5`, `trust` ni `password` en texto claro. `password_encryption` sigue siendo SCRAM para los roles existentes.
- **Riesgo:** la regla `host all all 0.0.0.0/0 scram-sha-256` expone el puerto 5433 a cualquier interfaz del host de Windows. No se modificó porque es probablemente el mecanismo por el que el host alcanza WSL; reducirla requiere conocer la IP origen exacta. Propuesta: sustituir por `127.0.0.1/32` (si todo el tráfico es local) o por la subnet específica, y mantener `::1/128`.
- `postgresql.conf` y `pg_hba.conf` son propiedad de `postgres` (644 / 640).

## 4. Verificación posterior

```
shared_preload_libraries | pg_stat_statements
shared_buffers           | 2GB
effective_cache_size     | 5GB
work_mem                 | 16MB
maintenance_work_mem     | 512MB
random_page_cost         | 1.1
effective_io_concurrency | 200
log_min_duration_statement | 1s
pg_stat_statements.max   | 10000
pg_stat_statements.track | all
extname=pg_stat_statements, extversion=1.10
```

`pg_lsclusters`: `16 main 5433 online postgres /var/lib/postgresql/16/main`.

## 5. Rollback

```bash
# Desde WSL como root
runuser -u postgres -- psql -p 5433 -d postgres -X \
  -c "ALTER SYSTEM RESET shared_preload_libraries; \
      ALTER SYSTEM RESET shared_buffers; ... "   # una sentencia por línea
pg_ctlcluster 16 main restart
```

O restaurar los `.bak` listados arriba y reiniciar. `postgresql.auto.conf` se regenera solo con `ALTER SYSTEM RESET ALL`.

## 6. Impacto medido

Los efectos directos de la configuración (independientes de los índices) se observaron al eliminar lecturas físicas: Q03 pasó de `shared read=393, dirtied=393` a `shared hit=393` tras poblar `shared_buffers`, y Q04 de 5,14 ms a 0,15 ms una vez el plan pudo usar el índice con `random_page_cost=1.1`. La tabla comparativa final, con caché controlada en ambas fases, está en [`README.md`](README.md).
