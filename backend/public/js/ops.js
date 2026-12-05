/**
 * Pestaña Operaciones del backoffice unificado (/soportAdminrbs).
 * Consume solo /v1/ops/* con la misma ADMIN_API_KEY del panel admin.
 * No genera datos demo: si falla la API, lo dice explícitamente.
 */
(() => {
  'use strict';

  const REFRESH_MS = 30000;
  const api = new (window.AdminApi || class {})();

  let refs = null;
  let timer = null;
  let actionsBound = false;
  let errorFilterCategory = '';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function syncKey() {
    api.adminKey = localStorage.getItem('rbs_admin_key') || '';
    return api.adminKey;
  }

  async function requestJson(path, options = {}) {
    if (!syncKey()) {
      throw new Error('Falta ADMIN_API_KEY. Guárdala en "Ajustes & Conexión API".');
    }
    const res = await fetch(`${api.baseUrl}${path}`, {
      ...options,
      headers: { ...api.getHeaders(), ...(options.headers || {}) }
    });
    let data = null;
    try { data = await res.json(); } catch { /* respuesta sin cuerpo JSON */ }
    if (!res.ok) throw new Error(`HTTP ${res.status} en ${path}`);
    if (api.setApiStatus) api.setApiStatus(true);
    return data;
  }

  function fail(path, err, renderFallback) {
    const message = err && err.message ? err.message : String(err);
    if (api.setApiStatus) api.setApiStatus(false, message);
    renderFallback(`SIN CONEXIÓN CON EL BACKEND / DATOS NO DISPONIBLES — ${message}`);
  }

  function fmtMs(value) {
    return value == null ? 'sin muestras' : `${Math.round(value)} ms`;
  }

  function fmtDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('es-MX');
  }

  function kpiCard(label, value, sub, tone = 'cyan', icon = '📈') {
    return `<div class="kpi-card ${tone}">
      <div class="kpi-top"><span class="kpi-label">${esc(label)}</span><div class="kpi-icon">${icon}</div></div>
      <div class="kpi-value" style="font-size: 1.6rem;">${esc(value)}</div>
      <div class="kpi-sub">${esc(sub)}</div>
    </div>`;
  }

  function renderHealth(data) {
    const checks = data.checks || {};
    const pool = checks.pool || {};
    const redis = checks.redis || {};
    const ok = data.status === 'ok';
    refs.health.innerHTML = [
      kpiCard('Estado general', ok ? 'OPERATIVO' : 'DEGRADADO', `v${data.version} · uptime ${data.uptimeSeconds} s`, ok ? 'emerald' : 'crimson', '🛰️'),
      kpiCard('Base de datos', checks.db === 'ok' ? 'OK' : 'ERROR', 'SELECT 1 observado', checks.db === 'ok' ? 'emerald' : 'crimson', '🗄️'),
      kpiCard('Pool PostgreSQL', pool.status === 'ok' ? `${pool.total}/${pool.configuredMax}` : 'DESCONOCIDO', pool.status === 'ok' ? `activas ${pool.active} · límite ${pool.configuredMax}` : 'pg_stat_activity no disponible', pool.withinLimit === false ? 'crimson' : 'cyan', '🔌'),
      kpiCard('Redis', redis.status === 'not_applicable' ? 'NO APLICA' : String(redis.status).toUpperCase(), 'El stack no usa Redis', 'gold', '🧩')
    ].join('');
    const badge = document.getElementById('badge-ops-status');
    if (badge) {
      badge.textContent = ok ? 'LIVE' : 'DOWN';
      badge.style.background = ok ? 'var(--emerald-success)' : 'var(--crimson-danger)';
    }
  }

  function renderMetricsHtml(data) {
    const latency = data.latencyMs || {};
    const requests = data.requests || {};
    const connections = data.connections || {};
    // Sin muestras se muestra 0 %: no hay respuestas inesperadas observadas.
    const expectedRate = requests.expectedErrorRatePctLastMinute ?? 0;
    const unexpectedRate = requests.unexpectedErrorRatePctLastMinute ?? 0;
    const expectedCount = requests.expectedErrorsLastMinute ?? 0;
    const unexpectedCount = requests.unexpectedErrorsLastMinute ?? 0;
    return [
      kpiCard('Latencia p95', fmtMs(latency.p95), `${latency.samples} muestras`, 'cyan', '⏱️'),
      kpiCard('Latencia p99', fmtMs(latency.p99), `ventana ${data.sampleWindowSeconds} s`, 'cyan', '⏱️'),
      kpiCard('Peticiones/min', requests.lastMinute == null ? '—' : requests.lastMinute, `total observado ${requests.total}`, 'emerald', '📡'),
      kpiCard('Errores esperados', `${expectedRate} %`, `${expectedCount} respuestas 401/403/404 por min`, expectedCount > 0 ? 'gold' : 'emerald', '🟡'),
      kpiCard('Errores inesperados', `${unexpectedRate} %`, `${unexpectedCount} respuestas 5xx por min`, unexpectedCount > 0 ? 'crimson' : 'emerald', '⚠️'),
      kpiCard('Conexiones PG', connections.active == null ? '—' : connections.active, `totales ${connections.total == null ? '—' : connections.total}`, 'gold', '🔌')
    ].join('');
  }

  function renderMetrics(data) {
    refs.metrics.innerHTML = renderMetricsHtml(data);
  }

  function renderAlerts(data) {
    const sos = data.sos || {};
    const rateLimit = data.rateLimit || {};
    const ugcSla = data.ugcSla || {};
    const support = data.support || {};
    const routes = data.routes || [];

    refs.alerts.innerHTML = [
      kpiCard('SOS activos', sos.active == null ? '—' : sos.active,
        `resueltos 24 h: ${sos.resolvedLast24h ?? '—'} · cancelados: ${sos.cancelledLast24h ?? '—'}`,
        sos.active > 0 ? 'crimson' : 'emerald', '🆘'),
      kpiCard('Tiempo resolución SOS', sos.avgResolutionMinutesLast24h == null ? 'sin muestras' : `${sos.avgResolutionMinutesLast24h} min`,
        'solo eventos cerrados en 24 h', 'cyan', '⏱️'),
      kpiCard('Rate-limit 1 h', rateLimit.eventsLastHour == null ? '—' : rateLimit.eventsLastHour,
        `${(rateLimit.byScope || []).map((s) => `${s.scope}: ${s.events}`).join(' · ') || 'sin eventos'}`,
        rateLimit.eventsLastHour > 0 ? 'crimson' : 'emerald', '🛡️'),
      kpiCard('SLA UGC ≤24 h', ugcSla.compliancePct == null ? 'sin resueltos' : `${ugcSla.compliancePct} %`,
        `${ugcSla.withinSla ?? 0}/${ugcSla.resolvedLast30d ?? 0} en 30 d · ${ugcSla.pendingCount ?? 0} pendientes`,
        ugcSla.compliancePct != null && ugcSla.compliancePct < 100 ? 'crimson' : 'emerald', '⚖️'),
      kpiCard('Reporte UGC más antiguo', ugcSla.oldestPendingHours == null ? 'sin pendientes' : `${ugcSla.oldestPendingHours} h`,
        'fuera de SLA si supera 24 h', ugcSla.oldestPendingHours > 24 ? 'crimson' : 'gold', '⏳'),
      kpiCard('Soporte crítico', support.criticalOpen == null ? '—' : support.criticalOpen,
        `sin respuesta admin >24 h: ${support.unansweredOver24h ?? '—'}`,
        support.criticalOpen > 0 || support.unansweredOver24h > 0 ? 'crimson' : 'emerald', '🎧')
    ].join('');

    if (refs.alertsUpdated) {
      refs.alertsUpdated.textContent = new Date(data.generatedAt).toLocaleTimeString('es-MX');
    }

    if (!routes.length) {
      refs.routes.innerHTML = '<tr><td colspan="6">Sin peticiones observadas en esta ventana.</td></tr>';
      return;
    }
    refs.routes.innerHTML = routes.map((route) => {
      const tone = route.unexpectedErrors > 0 ? 'pill-suspended' : route.expectedErrors > 0 ? 'pill-grace' : 'pill-active';
      return `<tr>
        <td><strong>${esc(route.route)}</strong></td>
        <td>${esc(route.requests)}</td>
        <td>${esc(route.expectedErrors)}</td>
        <td><span class="pill ${tone}">${esc(route.unexpectedErrors)}</span></td>
        <td>${esc(route.errorRatePct)} %</td>
        <td>${esc(fmtMs(route.p95))}</td>
      </tr>`;
    }).join('');
  }

  function renderReports(data) {
    const reports = data.reports || [];
    refs.reportsCount.textContent = String(reports.length);
    if (!reports.length) {
      refs.reports.innerHTML = '<tr><td colspan="6">No hay reportes pendientes.</td></tr>';
      return;
    }
    refs.reports.innerHTML = reports.map((report) => {
      const overdue = report.overdue
        ? '<span class="pill pill-suspended">FUERA DE SLA</span>'
        : '<span class="pill pill-active">EN SLA</span>';
      return `<tr>
        <td><strong>${esc(report.reportedName || report.reported)}</strong><div class="kpi-sub">por ${esc(report.reporterName || report.reporter)}</div></td>
        <td>${esc(report.reason)}</td>
        <td>${esc(report.groupName || report.groupId)}</td>
        <td>${esc(report.ageHours)} h ${overdue}</td>
        <td><span class="pill pill-grace">${esc(report.state)}</span></td>
        <td>
          <button class="btn-secondary" data-ops-action="approve" data-id="${esc(report.id)}">Aprobar</button>
          <button class="btn-secondary" data-ops-action="reject" data-id="${esc(report.id)}">Rechazar</button>
          <button class="btn-secondary" data-ops-action="block_user" data-id="${esc(report.id)}" style="background: var(--crimson-bg); color: var(--crimson-danger); border-color: var(--crimson-border);">Bloquear</button>
        </td>
      </tr>`;
    }).join('');
  }

  function renderBlocked(data) {
    const blocked = data.blocked || [];
    refs.blockedCount.textContent = String(blocked.length);
    if (!blocked.length) {
      refs.blocked.innerHTML = '<tr><td colspan="6">No hay usuarios bloqueados.</td></tr>';
      return;
    }
    refs.blocked.innerHTML = blocked.map((user) => `<tr>
      <td><strong>${esc(user.display_name || user.id)}</strong></td>
      <td><span class="pill pill-suspended">${esc(user.status)}</span></td>
      <td>${esc(user.reason || 'Sin razón registrada')}</td>
      <td>${esc(user.blocked_by || '—')}</td>
      <td>${esc(fmtDate(user.blocked_at))}</td>
      <td><button class="btn-secondary" data-ops-action="unblock" data-id="${esc(user.id)}">Desbloquear</button></td>
    </tr>`).join('');
  }

  function renderRides(data) {
    const rides = data.rides || [];
    refs.ridesCount.textContent = String(rides.length);
    if (!rides.length) {
      refs.rides.innerHTML = '<tr><td colspan="5">No hay rodadas públicas.</td></tr>';
      return;
    }
    refs.rides.innerHTML = rides.map((ride) => {
      const review = ride.requiresReview
        ? `<span class="pill pill-grace">REVISAR: ${esc((ride.matchedFields || []).join(', '))}</span>`
        : '<span class="pill pill-active">OK</span>';
      return `<tr>
        <td><strong>${esc(ride.title)}</strong><div class="kpi-sub">${esc(ride.description || 'Sin descripción')}</div></td>
        <td>${esc(ride.clubName || ride.clubId)}</td>
        <td>${esc(fmtDate(ride.startsAt))}</td>
        <td><span class="pill pill-rc">${esc(ride.status)}</span></td>
        <td>${review}</td>
      </tr>`;
    }).join('');
  }

  function renderRecentErrorsHtml(data) {
    const errors = (data && data.errors) || [];
    if (!errors.length) {
      return '<tr><td colspan="6">Sin eventos de error recientes en este proceso.</td></tr>';
    }
    return errors.map((ev) => {
      const tone = ev.category === 'unexpected'
        ? 'pill-suspended'
        : ev.category === 'expected'
          ? 'pill-grace'
          : 'pill-rc';
      const sourceBadge = ev.userSource === 'expired_token'
        ? ' <span class="pill pill-grace">token caducado</span>'
        : ev.userSource === 'hint'
          ? ' <span class="pill pill-rc">pista no verificada</span>'
          : '';
      const pilotMain = ev.userDisplayName || ev.userEmail || ev.userId || 'Anónimo';
      const pilotSubParts = [];
      if (ev.userDisplayName && ev.userEmail) pilotSubParts.push(ev.userEmail);
      if (ev.clientIp) pilotSubParts.push(ev.clientIp);
      const pilotSub = pilotSubParts.length
        ? `<div class="kpi-sub">${esc(pilotSubParts.join(' · '))}</div>`
        : '';
      return `<tr>
        <td>${esc(fmtDate(ev.at))}</td>
        <td><strong>${esc(pilotMain)}</strong>${sourceBadge}${pilotSub}</td>
        <td><strong>${esc(ev.method)}</strong> ${esc(ev.route)}</td>
        <td><span class="pill ${tone}">${esc(ev.statusCode)}</span></td>
        <td>${esc(ev.errorCode || '—')}</td>
        <td>${esc(fmtMs(ev.durationMs))}</td>
      </tr>`;
    }).join('');
  }

  function renderRecentErrors(data) {
    const errors = (data && data.errors) || [];
    if (refs.errorsCount) refs.errorsCount.textContent = String(errors.length);
    if (refs.errors) refs.errors.innerHTML = renderRecentErrorsHtml(data);
  }

  function loadRecentErrors() {
    const qs = errorFilterCategory ? `?category=${encodeURIComponent(errorFilterCategory)}&limit=50` : '?limit=50';
    return load(`/v1/ops/errors/recent${qs}`, renderRecentErrors, (msg) => {
      if (refs.errors) refs.errors.innerHTML = `<tr><td colspan="6">${esc(msg)}</td></tr>`;
    });
  }

  function load(path, render, fallback) {
    return requestJson(path).then(render).catch((err) => fail(path, err, fallback));
  }

  function refreshAll() {
    load('/v1/ops/health', renderHealth, (msg) => {
      refs.health.innerHTML = kpiCard('Sin datos', '—', msg, 'crimson', '⚠️');
    });
    load('/v1/ops/metrics', renderMetrics, (msg) => {
      refs.metrics.innerHTML = kpiCard('Sin datos', '—', msg, 'crimson', '⚠️');
    });
    load('/v1/ops/alerts', renderAlerts, (msg) => {
      refs.alerts.innerHTML = kpiCard('Sin datos', '—', msg, 'crimson', '⚠️');
      refs.routes.innerHTML = `<tr><td colspan="6">${esc(msg)}</td></tr>`;
    });
    loadRecentErrors();
    load('/v1/ops/ugc/reports?limit=50', renderReports, (msg) => {
      refs.reports.innerHTML = `<tr><td colspan="6">${esc(msg)}</td></tr>`;
    });
    load('/v1/ops/ugc/blocked?limit=50', renderBlocked, (msg) => {
      refs.blocked.innerHTML = `<tr><td colspan="6">${esc(msg)}</td></tr>`;
    });
    load('/v1/ops/rides/public?limit=50', renderRides, (msg) => {
      refs.rides.innerHTML = `<tr><td colspan="5">${esc(msg)}</td></tr>`;
    }).then(() => {
      refs.updated.textContent = `Última actualización: ${new Date().toLocaleTimeString('es-MX')} · cada 30 s`;
    });
  }

  function bindActions() {
    if (actionsBound) return;
    actionsBound = true;
    document.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-ops-action]');
      if (!button) return;
      const action = button.dataset.opsAction;
      const id = button.dataset.id;
      const isUnblock = action === 'unblock';
      const path = isUnblock
        ? '/v1/ops/ugc/unblock'
        : `/v1/ops/ugc/reports/${encodeURIComponent(id)}/resolve`;
      const body = isUnblock
        ? { userId: id, notes: 'Desbloqueo desde /soportAdminrbs' }
        : { action, notes: 'Resuelto desde /soportAdminrbs' };

      button.disabled = true;
      requestJson(path, { method: 'POST', body: JSON.stringify(body) })
        .then(refreshAll)
        .catch((err) => {
          const message = err && err.message ? err.message : String(err);
          if (api.setApiStatus) api.setApiStatus(false, message);
          window.alert(`No se pudo aplicar la acción: ${message}`);
        })
        .finally(() => { button.disabled = false; });
    });
    const refresh = document.getElementById('btn-ops-refresh');
    if (refresh) refresh.addEventListener('click', refreshAll);
    const filter = document.getElementById('ops-errors-filter');
    if (filter) {
      filter.addEventListener('change', (event) => {
        errorFilterCategory = event.target.value || '';
        loadRecentErrors();
      });
    }
  }

  window.OpsPanel = {
    renderMetricsHtml,
    renderRecentErrorsHtml,
    mount() {
      if (!refs) {
        refs = {
          health: document.getElementById('ops-health-kpis'),
          metrics: document.getElementById('ops-metrics-kpis'),
          alerts: document.getElementById('ops-alerts-kpis'),
          alertsUpdated: document.getElementById('ops-alerts-updated'),
          routes: document.getElementById('ops-routes-body'),
          errors: document.getElementById('ops-errors-body'),
          errorsCount: document.getElementById('ops-errors-count'),
          reports: document.getElementById('ops-reports-body'),
          reportsCount: document.getElementById('ops-reports-count'),
          blocked: document.getElementById('ops-blocked-body'),
          blockedCount: document.getElementById('ops-blocked-count'),
          rides: document.getElementById('ops-rides-body'),
          ridesCount: document.getElementById('ops-rides-count'),
          updated: document.getElementById('ops-updated')
        };
      }
      if (!refs.health || !refs.metrics) return;
      bindActions();
      refreshAll();
      if (!timer) timer = setInterval(refreshAll, REFRESH_MS);
    }
  };
})();
