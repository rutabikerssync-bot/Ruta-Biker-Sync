/**
 * Backoffice Overview Tab — Real KPIs and Canvas Charts (Zero Fake Data).
 */

import { adminApi } from '../api.js';
import {
  renderPlatformBreakdownChart,
  renderRanksDonutChart,
  renderSosMetricsChart
} from '../charts.js';
import { clearEl, el, formatNumber } from '../lib/dom.js';
import { isAbortError } from '../lib/http.js';

let cachedOverview = null;
let currentAbort = null;

function setKpi(id, valueText, subText) {
  const valEl = document.getElementById(id);
  if (valEl) {
    valEl.classList.remove('is-skeleton');
    valEl.textContent = valueText;
  }
  const subEl = document.getElementById(`${id}-sub`);
  if (subEl && subText !== undefined) {
    subEl.textContent = subText;
  }
}

export function showOverviewSkeleton() {
  const ids = [
    'kpi-total-users',
    'kpi-total-groups',
    'kpi-total-km',
    'kpi-monthly-revenue',
    'kpi-sos-accuracy',
    'kpi-mesh-ratio'
  ];
  for (const id of ids) {
    const valEl = document.getElementById(id);
    if (valEl) {
      clearEl(valEl);
      valEl.appendChild(el('span', { className: 'skeleton-block', 'aria-hidden': 'true' }));
    }
    const subEl = document.getElementById(`${id}-sub`);
    if (subEl) subEl.textContent = 'Sincronizando telemetría real…';
  }
}

export function renderOverviewCharts() {
  if (!cachedOverview) return;
  renderPlatformBreakdownChart('chart-rides-activity', {
    byTier: cachedOverview.groups?.byTier,
    rides: cachedOverview.rides
  });
  renderRanksDonutChart('chart-ranks-donut', 'chart-ranks-legend', cachedOverview.users?.ranks);
  renderSosMetricsChart('chart-sos-metrics', {
    confirmed: cachedOverview.safetySos?.confirmedEmergencies ?? 0,
    cancelled: cachedOverview.safetySos?.cancelledIn20s ?? 0
  });
}

export function applyOverviewData(data) {
  cachedOverview = data;

  const users = data?.users || {};
  const totalUsers = Number(users.total ?? 0);
  const activeUsers = Number(users.active ?? 0);
  const suspendedUsers = Number(users.suspended ?? 0);
  const activePct = totalUsers > 0 ? Math.round((activeUsers / totalUsers) * 100) : 0;
  setKpi(
    'kpi-total-users',
    formatNumber(totalUsers),
    `${formatNumber(activeUsers)} activos (${activePct}%) · ${formatNumber(suspendedUsers)} suspendidos`
  );

  const groups = data?.groups || {};
  const tiers = groups.byTier || {};
  setKpi(
    'kpi-total-groups',
    formatNumber(groups.total ?? 0),
    `${formatNumber(tiers.mc ?? 0)} MC · ${formatNumber(tiers.gang ?? 0)} Gang · ${formatNumber(tiers.mg ?? 0)} MG · ${formatNumber(tiers.rc ?? 0)} RC`
  );

  const rides = data?.rides || {};
  setKpi(
    'kpi-total-km',
    `${formatNumber(Math.round(Number(rides.totalKm ?? 0)))} km`,
    `${formatNumber(rides.total ?? 0)} rodadas · ${Number(rides.completionRatePct ?? 0)}% completadas`
  );

  const subs = data?.subscriptions || {};
  setKpi(
    'kpi-monthly-revenue',
    `$${formatNumber(Math.round(Number(subs.monthlyEstimatedRevenueUsd ?? 0)))} USD`,
    `${formatNumber(subs.activeLeaders ?? 0)} líderes · ${formatNumber(subs.activeMemberSlots ?? 0)} cupos · ${formatNumber(subs.inGracePeriod ?? 0)} en gracia`
  );

  const sos = data?.safetySos || {};
  const totalAlerts = Number(sos.totalAlerts ?? 0);
  setKpi(
    'kpi-sos-accuracy',
    totalAlerts > 0 ? `${Number(sos.falseAlarmRatePct ?? 0)}%` : '0%',
    totalAlerts > 0
      ? `${formatNumber(sos.confirmedEmergencies ?? 0)} confirmadas · ${formatNumber(sos.cancelledIn20s ?? 0)} canceladas`
      : 'Sin alertas SOS registradas'
  );

  const mesh = data?.meshOffline || {};
  setKpi(
    'kpi-mesh-ratio',
    `${Number(mesh.offlineRatioPct ?? 0)}%`,
    `${formatNumber(mesh.ridesOfflineCount ?? 0)} métricas mesh registradas`
  );

  const updatedEl = document.getElementById('overview-last-updated');
  if (updatedEl) {
    updatedEl.textContent = `Actualizado: ${new Date().toLocaleTimeString('es-MX')}`;
  }

  renderOverviewCharts();
}

export async function loadOverviewAnalytics({ silent = false } = {}) {
  if (currentAbort) currentAbort.abort();
  currentAbort = new AbortController();

  if (!cachedOverview && !silent) {
    showOverviewSkeleton();
  }

  try {
    const data = await adminApi.getAnalyticsOverview({ signal: currentAbort.signal });
    if (data) applyOverviewData(data);
    return data;
  } catch (err) {
    if (isAbortError(err)) return null;
    if (!cachedOverview) {
      setKpi('kpi-total-users', '—', 'Sin datos disponibles');
      setKpi('kpi-total-groups', '—', 'Sin datos disponibles');
      setKpi('kpi-total-km', '—', 'Sin datos disponibles');
      setKpi('kpi-monthly-revenue', '—', 'Sin datos disponibles');
      setKpi('kpi-sos-accuracy', '—', 'Sin datos disponibles');
      setKpi('kpi-mesh-ratio', '—', 'Sin datos disponibles');
    }
    return null;
  }
}

export function initOverviewControls() {
  const refreshBtn = document.getElementById('btn-overview-refresh');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      try {
        await loadOverviewAnalytics({ silent: true });
      } finally {
        refreshBtn.disabled = false;
      }
    });
  }

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const pane = document.getElementById('tab-overview');
      if (pane && pane.classList.contains('active')) {
        renderOverviewCharts();
      }
    }, 180);
  });
}
