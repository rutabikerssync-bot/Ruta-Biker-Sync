/**
 * Panel /ops — consume exclusivamente /v1/ops/* con ADMIN_API_KEY.
 * Nunca genera datos demo: si la API no responde, la UI lo dice explícitamente.
 */

(function () {
  'use strict';

  var REFRESH_MS = 30000;
  var STORAGE_KEY = 'rbs_ops_key';

  var keyInput = document.getElementById('ops-key');
  var errorBox = document.getElementById('ops-error');
  var sections = {
    health: document.getElementById('health-body'),
    metrics: document.getElementById('metrics-body'),
    reports: document.getElementById('reports-body'),
    blocked: document.getElementById('blocked-body'),
    rides: document.getElementById('rides-body')
  };
  var counts = {
    reports: document.getElementById('reports-count'),
    blocked: document.getElementById('blocked-count'),
    rides: document.getElementById('rides-count')
  };

  keyInput.value = localStorage.getItem(STORAGE_KEY) || '';

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = !message;
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function api(path, options) {
    var key = keyInput.value.trim();
    if (!key) {
      throw new Error('Falta ADMIN_API_KEY. Guarda la clave para consultar el panel.');
    }
    return fetch(path, Object.assign({}, options, {
      headers: {
        'Content-Type': 'application/json',
        'x-admin-key': key
      }
    })).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status + ' en ' + path);
      return res.json();
    });
  }

  function fmtMs(value) {
    return value == null ? 'sin muestras' : Math.round(value) + ' ms';
  }

  function renderHealth(data) {
    var checks = data.checks || {};
    var pool = checks.pool || {};
    var ok = data.status === 'ok';
    sections.health.innerHTML =
      '<p><span class="status ' + (ok ? 'ok' : 'bad') + '">' + (ok ? 'OPERATIVO' : 'DEGRADADO') + '</span>' +
      ' v' + esc(data.version) + ' · uptime ' + esc(data.uptimeSeconds) + ' s</p>' +
      '<ul>' +
      '<li>DB: <strong class="' + (checks.db === 'ok' ? 'good' : 'bad') + '">' + esc(checks.db) + '</strong></li>' +
      '<li>Pool: <strong>' + esc(pool.total != null ? pool.total + '/' + pool.configuredMax + ' conexiones' : (pool.status || 'desconocido')) + '</strong></li>' +
      '<li>Redis: <strong>' + esc(checks.redis && checks.redis.status) + '</strong></li>' +
      '</ul>';
  }

  function renderMetrics(data) {
    var latency = data.latencyMs || {};
    var requests = data.requests || {};
    var connections = data.connections || {};
    sections.metrics.innerHTML =
      '<div class="kpis">' +
      '<div><span>p95</span><strong>' + fmtMs(latency.p95) + '</strong></div>' +
      '<div><span>p99</span><strong>' + fmtMs(latency.p99) + '</strong></div>' +
      '<div><span>req/min</span><strong>' + esc(requests.lastMinute) + '</strong></div>' +
      '<div><span>error rate</span><strong>' + (requests.errorRatePctLastMinute == null ? 'sin muestras' : esc(requests.errorRatePctLastMinute) + ' %') + '</strong></div>' +
      '<div><span>PG activas</span><strong>' + esc(connections.active != null ? connections.active : '—') + '</strong></div>' +
      '</div>' +
      '<p class="muted">Ventana de ' + esc(data.sampleWindowSeconds) + ' s · ' + esc(latency.samples) + ' muestras · total ' + esc(requests.total) + ' peticiones</p>';
  }

  function reportRow(report) {
    return '<li class="item">' +
      '<div><strong>' + esc(report.reportedName || report.reported) + '</strong> · ' + esc(report.reason) +
      (report.overdue ? ' <span class="status bad">FUERA DE SLA</span>' : '') + '</div>' +
      '<div class="muted">' + esc(report.groupName) + ' · ' + esc(report.ageHours) + ' h · ' + esc(report.state) + '</div>' +
      '<div class="actions">' +
      '<button type="button" data-action="approve" data-id="' + esc(report.id) + '">Aprobar</button>' +
      '<button type="button" data-action="reject" data-id="' + esc(report.id) + '">Rechazar</button>' +
      '<button type="button" class="danger" data-action="block_user" data-id="' + esc(report.id) + '">Bloquear usuario</button>' +
      '</div></li>';
  }

  function renderReports(data) {
    var reports = data.reports || [];
    counts.reports.textContent = String(reports.length);
    sections.reports.innerHTML = reports.length
      ? '<ul class="list">' + reports.map(reportRow).join('') + '</ul>'
      : '<p class="muted">No hay reportes pendientes.</p>';
  }

  function renderBlocked(data) {
    var blocked = data.blocked || [];
    counts.blocked.textContent = String(blocked.length);
    sections.blocked.innerHTML = blocked.length
      ? '<ul class="list">' + blocked.map(function (user) {
          return '<li class="item">' +
            '<div><strong>' + esc(user.display_name || user.id) + '</strong> · ' + esc(user.status) + '</div>' +
            '<div class="muted">' + esc(user.reason || 'Bloqueo sin razón registrada') + '</div>' +
            '<div class="actions"><button type="button" data-action="unblock" data-id="' + esc(user.id) + '">Desbloquear</button></div>' +
            '</li>';
        }).join('') + '</ul>'
      : '<p class="muted">No hay usuarios bloqueados.</p>';
  }

  function renderRides(data) {
    var rides = data.rides || [];
    counts.rides.textContent = String(rides.length);
    sections.rides.innerHTML = rides.length
      ? '<ul class="list">' + rides.map(function (ride) {
          return '<li class="item">' +
            '<div><strong>' + esc(ride.title) + '</strong> · ' + esc(ride.clubName) +
            (ride.requiresReview ? ' <span class="status bad">REVISAR: ' + esc(ride.matchedFields.join(', ')) + '</span>' : '') + '</div>' +
            '<div class="muted">' + esc(ride.description || 'Sin descripción') + '</div>' +
            '</li>';
        }).join('') + '</ul>'
      : '<p class="muted">No hay rodadas públicas.</p>';
  }

  function refreshAll() {
    showError('');
    return Promise.all([
      api('/v1/ops/health').then(renderHealth),
      api('/v1/ops/metrics').then(renderMetrics),
      api('/v1/ops/ugc/reports?limit=50').then(renderReports),
      api('/v1/ops/ugc/blocked?limit=50').then(renderBlocked),
      api('/v1/ops/rides/public?limit=50').then(renderRides)
    ]).then(function () {
      document.getElementById('ops-updated').textContent =
        'Última actualización: ' + new Date().toLocaleTimeString('es-MX') + ' · cada 30 s';
    }).catch(function (err) {
      showError('SIN CONEXIÓN CON EL BACKEND / DATOS NO DISPONIBLES — ' + (err && err.message ? err.message : String(err)));
    });
  }

  document.getElementById('ops-save-key').addEventListener('click', function () {
    localStorage.setItem(STORAGE_KEY, keyInput.value.trim());
    refreshAll();
  });

  document.getElementById('ops-refresh').addEventListener('click', refreshAll);

  document.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-action]');
    if (!button) return;
    var action = button.getAttribute('data-action');
    var id = button.getAttribute('data-id');
    var body;
    if (action === 'unblock') {
      body = { userId: id, notes: 'Desbloqueo desde /ops' };
    } else {
      body = { action: action, notes: 'Resuelto desde /ops' };
    }
    var path = action === 'unblock'
      ? '/v1/ops/ugc/unblock'
      : '/v1/ops/ugc/reports/' + encodeURIComponent(id) + '/resolve';
    button.disabled = true;
    api(path, { method: 'POST', body: JSON.stringify(body) })
      .then(refreshAll)
      .catch(function (err) {
        showError('No se pudo aplicar la acción: ' + (err && err.message ? err.message : String(err)));
      })
      .finally(function () { button.disabled = false; });
  });

  if (keyInput.value) refreshAll();
  setInterval(refreshAll, REFRESH_MS);
})();
