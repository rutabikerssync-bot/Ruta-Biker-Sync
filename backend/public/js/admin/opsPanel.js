/**
 * Backoffice Operations & Live Monitoring Tab (#tab-ops)
 * - Single consolidated GET /v1/ops/snapshot with ETag / If-None-Match (304 Not Modified)
 * - GET /v1/ops/errors/recent (in-memory 4xx / 5xx events, filterable by category)
 * - Keyed DOM patching (zero innerHTML, preserves scroll/focus)
 * - Visible Pause/Resume toggle + 30s countdown
 * - Auto-pauses when tab is inactive OR document.hidden === true
 */

import { adminApi } from '../api.js';
import { clearEl, el, formatDateTime, patchKeyedRows } from '../lib/dom.js';
import { isAbortError } from '../lib/http.js';
import { confirmModal, showToast } from '../lib/modal.js';
import { describeRecentError, normalizeErrorCategory, recentErrorKeys, recentErrorsQuery } from './opsErrors.js';

const POLL_INTERVAL_SEC = 30;

let isActiveTab = false;
let isPausedByUser = false;
let countdownSec = POLL_INTERVAL_SEC;
let tickInterval = null;
let lastEtag = '';
let inFlightAbort = null;
let errorsAbort = null;
let errorCategory = '';
let controlsBound = false;

function fmtMs(value) {
  return value == null ? 'sin muestras' : `${Math.round(Number(value))} ms`;
}

function buildKpiCard({ label, value, sub, tone = 'cyan', icon = '📈' }) {
  return el('div', { className: `kpi-card ${tone}` }, [
    el('div', { className: 'kpi-top' }, [
      el('span', { className: 'kpi-label' }, [label]),
      el('div', { className: 'kpi-icon', 'aria-hidden': 'true' }, [icon])
    ]),
    el('div', { className: 'kpi-value kpi-value-compact tabular-nums' }, [String(value)]),
    el('div', { className: 'kpi-sub' }, [String(sub)])
  ]);
}

function renderHealth(health) {
  const container = document.getElementById('ops-health-kpis');
  if (!container) return;
  const checks = health?.checks || {};
  const pool = checks.pool || {};
  const redis = checks.redis || {};
  const ok = health?.status === 'ok';

  clearEl(container);
  container.append(
    buildKpiCard({
      label: 'Estado general',
      value: ok ? 'OPERATIVO' : 'DEGRADADO',
      sub: `v${health?.version ?? '—'} · uptime ${health?.uptimeSeconds ?? 0} s`,
      tone: ok ? 'emerald' : 'crimson',
      icon: '🛰️'
    }),
    buildKpiCard({
      label: 'Base de datos',
      value: checks.db === 'ok' ? 'OK' : 'ERROR',
      sub: 'SELECT 1 observado',
      tone: checks.db === 'ok' ? 'emerald' : 'crimson',
      icon: '🗄️'
    }),
    buildKpiCard({
      label: 'Pool PostgreSQL',
      value: pool.status === 'ok' ? `${pool.total}/${pool.configuredMax}` : 'DESCONOCIDO',
      sub: pool.status === 'ok'
        ? `activas ${pool.active} · límite ${pool.configuredMax}`
        : 'pg_stat_activity no disponible',
      tone: pool.withinLimit === false ? 'crimson' : 'cyan',
      icon: '🔌'
    }),
    buildKpiCard({
      label: 'Redis',
      value: redis.status === 'not_applicable' ? 'NO APLICA' : String(redis.status || 'UNKNOWN').toUpperCase(),
      sub: redis.note || 'Stack PostgreSQL directo',
      tone: 'gold',
      icon: '🧩'
    })
  );

  const navBadge = document.getElementById('badge-ops-status');
  if (navBadge) {
    navBadge.textContent = ok ? 'LIVE' : 'DOWN';
    navBadge.classList.toggle('is-ok', ok);
    navBadge.classList.toggle('is-down', !ok);
  }
}

function renderMetrics(metrics) {
  const container = document.getElementById('ops-metrics-kpis');
  if (!container) return;
  const latency = metrics?.latencyMs || {};
  const requests = metrics?.requests || {};
  const connections = metrics?.connections || {};

  const expectedRate = requests.expectedErrorRatePctLastMinute ?? 0;
  const unexpectedRate = requests.unexpectedErrorRatePctLastMinute ?? 0;
  const expectedCount = requests.expectedErrorsLastMinute ?? 0;
  const unexpectedCount = requests.unexpectedErrorsLastMinute ?? 0;

  clearEl(container);
  container.append(
    buildKpiCard({
      label: 'Latencia p95',
      value: fmtMs(latency.p95),
      sub: `${latency.samples ?? 0} muestras`,
      tone: 'cyan',
      icon: '⏱️'
    }),
    buildKpiCard({
      label: 'Latencia p99',
      value: fmtMs(latency.p99),
      sub: `ventana ${metrics?.sampleWindowSeconds ?? 300} s`,
      tone: 'cyan',
      icon: '⏱️'
    }),
    buildKpiCard({
      label: 'Peticiones/min',
      value: requests.lastMinute == null ? '—' : requests.lastMinute,
      sub: `total observado ${requests.total ?? 0}`,
      tone: 'emerald',
      icon: '📡'
    }),
    buildKpiCard({
      label: 'Errores esperados',
      value: `${expectedRate} %`,
      sub: `${expectedCount} respuestas 401/403/404 por min`,
      tone: expectedCount > 0 ? 'gold' : 'emerald',
      icon: '🟡'
    }),
    buildKpiCard({
      label: 'Errores inesperados',
      value: `${unexpectedRate} %`,
      sub: `${unexpectedCount} respuestas 5xx por min`,
      tone: unexpectedCount > 0 ? 'crimson' : 'emerald',
      icon: '⚠️'
    }),
    buildKpiCard({
      label: 'Conexiones PG',
      value: connections.active == null ? '—' : connections.active,
      sub: `totales ${connections.total == null ? '—' : connections.total}`,
      tone: 'gold',
      icon: '🔌'
    })
  );
}

function renderAlertsAndRoutes(alerts) {
  const container = document.getElementById('ops-alerts-kpis');
  if (container) {
    const sos = alerts?.sos || {};
    const rateLimit = alerts?.rateLimit || {};
    const ugcSla = alerts?.ugcSla || {};
    const support = alerts?.support || {};
    const scopeSummary = (rateLimit.byScope || []).map((s) => `${s.scope}: ${s.events}`).join(' · ') || 'sin eventos';

    clearEl(container);
    container.append(
      buildKpiCard({
        label: 'SOS activos',
        value: sos.active == null ? '—' : sos.active,
        sub: `resueltos 24 h: ${sos.resolvedLast24h ?? 0} · cancelados: ${sos.cancelledLast24h ?? 0}`,
        tone: sos.active > 0 ? 'crimson' : 'emerald',
        icon: '🆘'
      }),
      buildKpiCard({
        label: 'Tiempo resolución SOS',
        value: sos.avgResolutionMinutesLast24h == null ? 'sin muestras' : `${sos.avgResolutionMinutesLast24h} min`,
        sub: 'eventos cerrados en 24 h',
        tone: 'cyan',
        icon: '⏱️'
      }),
      buildKpiCard({
        label: 'Rate-limit 1 h',
        value: rateLimit.eventsLastHour ?? 0,
        sub: scopeSummary,
        tone: rateLimit.eventsLastHour > 0 ? 'crimson' : 'emerald',
        icon: '🛡️'
      }),
      buildKpiCard({
        label: 'SLA UGC ≤24 h',
        value: ugcSla.compliancePct == null ? 'sin resueltos' : `${ugcSla.compliancePct} %`,
        sub: `${ugcSla.withinSla ?? 0}/${ugcSla.resolvedLast30d ?? 0} en 30 d · ${ugcSla.pendingCount ?? 0} pendientes`,
        tone: ugcSla.compliancePct != null && ugcSla.compliancePct < 100 ? 'crimson' : 'emerald',
        icon: '⚖️'
      }),
      buildKpiCard({
        label: 'Reporte UGC más antiguo',
        value: ugcSla.oldestPendingHours == null ? 'sin pendientes' : `${ugcSla.oldestPendingHours} h`,
        sub: 'fuera de SLA si supera 24 h',
        tone: ugcSla.oldestPendingHours > 24 ? 'crimson' : 'gold',
        icon: '⏳'
      }),
      buildKpiCard({
        label: 'Soporte crítico',
        value: support.criticalOpen ?? 0,
        sub: `sin respuesta admin >24 h: ${support.unansweredOver24h ?? 0}`,
        tone: support.criticalOpen > 0 || support.unansweredOver24h > 0 ? 'crimson' : 'emerald',
        icon: '🎧'
      })
    );
  }

  const alertsUpdated = document.getElementById('ops-alerts-updated');
  if (alertsUpdated && alerts?.generatedAt) {
    alertsUpdated.textContent = new Date(alerts.generatedAt).toLocaleTimeString('es-MX');
  }

  const routesBody = document.getElementById('ops-routes-body');
  const routes = Array.isArray(alerts?.routes) ? alerts.routes : [];
  patchKeyedRows(
    routesBody,
    routes,
    (r) => r.route,
    (r) => {
      const tone = r.unexpectedErrors > 0 ? 'pill-suspended' : r.expectedErrors > 0 ? 'pill-grace' : 'pill-active';
      return el('tr', {}, [
        el('td', {}, [el('strong', {}, [r.route || '—'])]),
        el('td', { className: 'tabular-nums' }, [String(r.requests ?? 0)]),
        el('td', { className: 'tabular-nums' }, [String(r.expectedErrors ?? 0)]),
        el('td', {}, [el('span', { className: `pill ${tone} tabular-nums` }, [String(r.unexpectedErrors ?? 0)])]),
        el('td', { className: 'tabular-nums' }, [`${r.errorRatePct ?? 0} %`]),
        el('td', { className: 'tabular-nums' }, [fmtMs(r.p95)])
      ]);
    },
    'Sin peticiones observadas en esta ventana.',
    6
  );
}

function renderReports(ugcReports) {
  const reports = Array.isArray(ugcReports?.reports) ? ugcReports.reports : [];
  const countEl = document.getElementById('ops-reports-count');
  if (countEl) countEl.textContent = String(reports.length);

  const tbody = document.getElementById('ops-reports-body');
  patchKeyedRows(
    tbody,
    reports,
    (r) => `${r.id}:${r.state}`,
    (r) => el('tr', {}, [
      el('td', {}, [
        el('div', { className: 'cell-primary' }, [r.reportedName || r.reported || '—']),
        el('div', { className: 'cell-secondary' }, [`por ${r.reporterName || r.reporter || '—'}`])
      ]),
      el('td', {}, [r.reason || '—']),
      el('td', {}, [r.groupName || r.groupId || '—']),
      el('td', { className: 'tabular-nums' }, [
        `${r.ageHours ?? 0} h `,
        el('span', { className: `pill ${r.overdue ? 'pill-suspended' : 'pill-active'}` }, [
          r.overdue ? 'FUERA DE SLA' : 'EN SLA'
        ])
      ]),
      el('td', {}, [el('span', { className: 'pill pill-grace' }, [r.state || 'open'])]),
      el('td', {}, [
        el('div', { className: 'action-row' }, [
          el('button', {
            type: 'button',
            className: 'btn-secondary btn-sm',
            dataset: { opsAction: 'approve', id: r.id }
          }, ['Aprobar']),
          el('button', {
            type: 'button',
            className: 'btn-secondary btn-sm',
            dataset: { opsAction: 'reject', id: r.id }
          }, ['Rechazar']),
          el('button', {
            type: 'button',
            className: 'btn-secondary btn-sm is-danger-outline',
            dataset: { opsAction: 'block_user', id: r.id }
          }, ['Bloquear'])
        ])
      ])
    ]),
    'No hay reportes UGC pendientes.',
    6
  );
}

function renderBlocked(ugcBlocked) {
  const blocked = Array.isArray(ugcBlocked?.blocked) ? ugcBlocked.blocked : [];
  const countEl = document.getElementById('ops-blocked-count');
  if (countEl) countEl.textContent = String(blocked.length);

  const tbody = document.getElementById('ops-blocked-body');
  patchKeyedRows(
    tbody,
    blocked,
    (u) => u.id,
    (u) => el('tr', {}, [
      el('td', {}, [el('strong', {}, [u.display_name || u.id || '—'])]),
      el('td', {}, [el('span', { className: 'pill pill-suspended' }, [u.status || 'suspended'])]),
      el('td', {}, [u.reason || 'Sin razón registrada']),
      el('td', {}, [u.blocked_by || '—']),
      el('td', { className: 'tabular-nums' }, [formatDateTime(u.blocked_at)]),
      el('td', {}, [
        el('button', {
          type: 'button',
          className: 'btn-secondary btn-sm',
          dataset: { opsAction: 'unblock', id: u.id }
        }, ['Desbloquear'])
      ])
    ]),
    'No hay usuarios bloqueados.',
    6
  );
}

function renderPublicRides(publicRides) {
  const rides = Array.isArray(publicRides?.rides) ? publicRides.rides : [];
  const countEl = document.getElementById('ops-rides-count');
  if (countEl) countEl.textContent = String(rides.length);

  const tbody = document.getElementById('ops-rides-body');
  patchKeyedRows(
    tbody,
    rides,
    (r) => `${r.id}:${r.status}:${r.requiresReview}`,
    (r) => el('tr', {}, [
      el('td', {}, [
        el('div', { className: 'cell-primary' }, [r.title || 'Sin título']),
        el('div', { className: 'cell-secondary' }, [r.description || 'Sin descripción'])
      ]),
      el('td', {}, [r.clubName || r.clubId || '—']),
      el('td', { className: 'tabular-nums' }, [formatDateTime(r.startsAt)]),
      el('td', {}, [el('span', { className: 'pill pill-rc' }, [r.status || 'published'])]),
      el('td', {}, [
        r.requiresReview
          ? el('span', { className: 'pill pill-grace' }, [
              `REVISAR: ${(r.matchedFields || []).join(', ')}`
            ])
          : el('span', { className: 'pill pill-active' }, ['OK'])
      ])
    ]),
    'No hay rodadas públicas activas.',
    5
  );
}

function renderRecentErrors(data) {
  const errors = Array.isArray(data?.errors) ? data.errors : [];
  const countEl = document.getElementById('ops-errors-count');
  if (countEl) countEl.textContent = String(errors.length);

  const keys = recentErrorKeys(errors);
  patchKeyedRows(
    document.getElementById('ops-errors-body'),
    errors.map((ev, i) => ({ ev, key: keys[i] })),
    (item) => item.key,
    ({ ev }) => {
      const view = describeRecentError(ev);
      return el('tr', {}, [
        el('td', { className: 'tabular-nums' }, [view.time]),
        el('td', {}, [
          el('strong', {}, [view.pilot]),
          view.sourceBadge
            ? el('span', { className: `pill ${view.sourceBadge.tone} pill-inline` }, [view.sourceBadge.label])
            : null,
          view.pilotDetail ? el('div', { className: 'cell-secondary' }, [view.pilotDetail]) : null
        ]),
        el('td', {}, [el('strong', {}, [view.method]), ' ', el('code', {}, [view.route])]),
        el('td', {}, [el('span', { className: `pill ${view.statusTone} tabular-nums` }, [view.status])]),
        el('td', {}, [view.reason]),
        el('td', { className: 'tabular-nums' }, [view.latency])
      ]);
    },
    'Sin eventos de error recientes en este proceso.',
    6
  );
}

function renderRecentErrorsFailure(message) {
  const countEl = document.getElementById('ops-errors-count');
  if (countEl) countEl.textContent = '—';
  const tbody = document.getElementById('ops-errors-body');
  if (!tbody) return;
  tbody.replaceChildren(
    el('tr', { className: 'table-empty-row' }, [
      el('td', { colSpan: 6, className: 'table-empty-cell' }, [`No se pudieron cargar los eventos de error: ${message}`])
    ])
  );
}

export async function refreshRecentErrors() {
  if (errorsAbort) errorsAbort.abort();
  errorsAbort = new AbortController();
  try {
    const data = await adminApi.getRecentOpsErrors({
      ...recentErrorsQuery(errorCategory),
      signal: errorsAbort.signal
    });
    renderRecentErrors(data);
  } catch (err) {
    if (isAbortError(err)) return;
    renderRecentErrorsFailure(err instanceof Error ? err.message : String(err));
  }
}

function updatePollUi() {
  const toggleBtn = document.getElementById('btn-ops-toggle-poll');
  const countdownEl = document.getElementById('ops-poll-countdown');
  const effectivelyPaused = isPausedByUser || !isActiveTab || document.hidden;

  if (toggleBtn) {
    toggleBtn.textContent = isPausedByUser ? '▶ Reanudar' : '⏸ Pausar';
    toggleBtn.setAttribute('aria-pressed', String(isPausedByUser));
  }
  if (countdownEl) {
    if (isPausedByUser) {
      countdownEl.textContent = 'Auto-refresh pausado';
    } else if (effectivelyPaused) {
      countdownEl.textContent = 'En pausa (pestaña inactiva)';
    } else {
      countdownEl.textContent = `Siguiente sondeo en ${countdownSec} s`;
    }
  }
}

export async function refreshOpsSnapshot({ force = false } = {}) {
  if (inFlightAbort) inFlightAbort.abort();
  inFlightAbort = new AbortController();

  const updatedEl = document.getElementById('ops-updated');
  // Recent errors have no ETag on the server, so they refresh in parallel on every cycle.
  const errorsDone = refreshRecentErrors();

  try {
    const res = await adminApi.getOpsSnapshot({
      etag: force ? '' : lastEtag,
      limit: 50,
      signal: inFlightAbort.signal
    });

    if (res.etag) lastEtag = res.etag;
    countdownSec = POLL_INTERVAL_SEC;

    if (res.notModified) {
      if (updatedEl) {
        updatedEl.textContent = `Sin cambios (HTTP 304 · 0 B) · verificado ${new Date().toLocaleTimeString('es-MX')}`;
      }
      updatePollUi();
      return;
    }

    const snap = res.data || {};
    renderHealth(snap.health);
    renderMetrics(snap.metrics);
    renderAlertsAndRoutes(snap.alerts);
    renderReports(snap.ugcReports);
    renderBlocked(snap.ugcBlocked);
    renderPublicRides(snap.publicRides);

    if (updatedEl) {
      updatedEl.textContent = `Snapshot sincronizado (${new Date().toLocaleTimeString('es-MX')})`;
    }
    updatePollUi();
  } catch (err) {
    if (isAbortError(err)) return;
    const msg = err instanceof Error ? err.message : String(err);
    const healthEl = document.getElementById('ops-health-kpis');
    if (healthEl) {
      clearEl(healthEl);
      healthEl.appendChild(
        buildKpiCard({
          label: 'Sin conexión con Ops',
          value: '—',
          sub: msg,
          tone: 'crimson',
          icon: '⚠️'
        })
      );
    }
    const navBadge = document.getElementById('badge-ops-status');
    if (navBadge) {
      navBadge.textContent = 'DOWN';
      navBadge.classList.remove('is-ok');
      navBadge.classList.add('is-down');
    }
    if (updatedEl) updatedEl.textContent = `Error de sincronización: ${msg}`;
  } finally {
    await errorsDone;
  }
}

function ensurePollLoop() {
  if (tickInterval) return;
  tickInterval = setInterval(() => {
    if (!isActiveTab || isPausedByUser || document.hidden) {
      updatePollUi();
      return;
    }
    countdownSec -= 1;
    if (countdownSec <= 0) {
      countdownSec = POLL_INTERVAL_SEC;
      refreshOpsSnapshot({ force: false });
    }
    updatePollUi();
  }, 1000);
}

function stopPollLoop() {
  if (tickInterval) {
    clearInterval(tickInterval);
    tickInterval = null;
  }
}

async function handleOpsActionClick(button) {
  const action = button.dataset.opsAction;
  const id = button.dataset.id;
  if (!action || !id) return;

  if (action === 'block_user' || action === 'unblock') {
    const confirmed = await confirmModal({
      title: action === 'block_user' ? 'Bloquear usuario por reporte UGC' : 'Desbloquear usuario',
      message: action === 'block_user'
        ? 'Esta acción suspenderá la cuenta reportada y marcará el reporte como atendido.'
        : 'Esta acción reactivará la cuenta suspendida y quedará registrada en auditoría.',
      confirmLabel: action === 'block_user' ? 'Bloquear cuenta' : 'Desbloquear',
      danger: action === 'block_user'
    });
    if (!confirmed) return;
  }

  button.disabled = true;
  try {
    if (action === 'unblock') {
      await adminApi.unblockOpsUser(id);
      showToast('Usuario desbloqueado correctamente.', 'success');
    } else {
      await adminApi.resolveOpsReport(id, action);
      showToast(`Acción "${action}" aplicada al reporte UGC.`, 'success');
    }
    lastEtag = '';
    await refreshOpsSnapshot({ force: true });
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'No se pudo aplicar la acción.', 'error');
  } finally {
    button.disabled = false;
  }
}

export function initOpsControls() {
  if (controlsBound) return;
  controlsBound = true;

  const opsPane = document.getElementById('tab-ops');
  if (opsPane) {
    opsPane.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-ops-action]');
      if (btn) handleOpsActionClick(btn);
    });
  }

  const refreshBtn = document.getElementById('btn-ops-refresh');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => refreshOpsSnapshot({ force: true }));
  }

  const errorsFilter = document.getElementById('ops-errors-filter');
  if (errorsFilter) {
    errorsFilter.addEventListener('change', (event) => {
      errorCategory = normalizeErrorCategory(event.currentTarget.value);
      refreshRecentErrors();
    });
  }

  const toggleBtn = document.getElementById('btn-ops-toggle-poll');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      isPausedByUser = !isPausedByUser;
      if (!isPausedByUser && isActiveTab && !document.hidden) {
        countdownSec = POLL_INTERVAL_SEC;
        ensurePollLoop();
      }
      updatePollUi();
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      updatePollUi();
    } else if (isActiveTab && !isPausedByUser) {
      countdownSec = POLL_INTERVAL_SEC;
      refreshOpsSnapshot({ force: false });
    }
  });
}

export function setOpsTabActive(active) {
  isActiveTab = Boolean(active);
  if (isActiveTab) {
    countdownSec = POLL_INTERVAL_SEC;
    refreshOpsSnapshot({ force: false });
    if (!isPausedByUser) ensurePollLoop();
  } else {
    stopPollLoop();
    if (inFlightAbort) inFlightAbort.abort();
    if (errorsAbort) errorsAbort.abort();
  }
  updatePollUi();
}
