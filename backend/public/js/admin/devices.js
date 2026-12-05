/**
 * Backoffice Pilot Devices Tab (#tab-devices)
 * Consumes GET /v1/support/devices and GET /v1/support/devices/:fp/events.
 */

import { adminApi } from '../api.js';
import { debounce, el, formatDateTime, formatNumber, patchKeyedRows } from '../lib/dom.js';
import { isAbortError } from '../lib/http.js';
import { contentModal, showToast } from '../lib/modal.js';

let devicesAbort = null;
let allDevices = [];
let controlsBound = false;

function batteryPill(pct, charging) {
  if (pct == null) return el('span', { className: 'pill pill-rc' }, ['—']);
  const num = Number(pct);
  const cls = num <= 15 ? 'pill-suspended' : num <= 35 ? 'pill-grace' : 'pill-active';
  const suffix = charging ? ' ⚡' : '';
  return el('span', { className: `pill ${cls} tabular-nums` }, [`${num}%${suffix}`]);
}

function meshPill(state, peerCount) {
  const label = state ? String(state).toUpperCase() : 'INACTIVO';
  const peers = peerCount == null ? '' : ` · ${peerCount} peers`;
  const cls = state && state !== 'idle' && state !== 'off' ? 'pill-mg' : 'pill-rc';
  return el('span', { className: `pill ${cls} tabular-nums` }, [`${label}${peers}`]);
}

function renderFilteredDevices() {
  const tableBody = document.getElementById('devices-table-body');
  if (!tableBody) return;

  const query = (document.getElementById('search-devices')?.value || '').trim().toLowerCase();
  const filtered = query
    ? allDevices.filter((d) => {
        const haystack = [
          d.pilot_key_fp,
          d.pilot_build,
          d.device_brand,
          d.device_model,
          d.app_version,
          d.mesh_state,
          d.last_error
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return haystack.includes(query);
      })
    : allDevices;

  const countEl = document.getElementById('devices-total-count');
  if (countEl) countEl.textContent = `${formatNumber(filtered.length)} dispositivos`;

  patchKeyedRows(
    tableBody,
    filtered,
    (d) => d.pilot_key_fp,
    (d) => {
      const hasError = Boolean(d.last_error);
      const modelLabel = [d.device_brand, d.device_model].filter(Boolean).join(' ') || 'Dispositivo Android';
      return el('tr', {}, [
        el('td', {}, [
          el('div', { className: 'cell-primary' }, [modelLabel]),
          el('div', { className: 'cell-secondary mono-gold tabular-nums' }, [
            `FP: ${d.pilot_key_fp || '—'} · Android ${d.android_version || '—'}`
          ])
        ]),
        el('td', {}, [
          el('div', { className: 'cell-primary tabular-nums' }, [`v${d.app_version || '—'}`]),
          el('div', { className: 'cell-secondary' }, [
            `${d.pilot_build || 'pilot'}${d.git_commit ? ` · ${String(d.git_commit).slice(0, 7)}` : ''}`
          ])
        ]),
        el('td', {}, [batteryPill(d.battery_pct, d.is_charging)]),
        el('td', {}, [meshPill(d.mesh_state, d.peer_count)]),
        el('td', {}, [
          el('span', { className: `pill ${hasError ? 'pill-suspended' : 'pill-active'}` }, [
            hasError ? 'CON ERROR' : 'SALUDABLE'
          ]),
          hasError
            ? el('div', { className: 'cell-secondary device-error-preview' }, [String(d.last_error).slice(0, 90)])
            : null
        ]),
        el('td', { className: 'tabular-nums' }, [formatDateTime(d.last_seen_at)]),
        el('td', {}, [
          el('button', {
            type: 'button',
            className: 'btn-secondary btn-sm',
            onClick: () => openDeviceEventsModal(d)
          }, ['Ver eventos'])
        ])
      ]);
    },
    'No hay dispositivos piloto reportando telemetría.',
    7
  );
}

async function openDeviceEventsModal(device) {
  try {
    const data = await adminApi.getPilotDeviceEvents(device.pilot_key_fp, { limit: 50 });
    const events = Array.isArray(data?.events) ? data.events : [];
    const bodyNodes = events.length === 0
      ? [el('p', { className: 'rbs-dialog-message' }, ['Este dispositivo no tiene eventos recientes registrados.'])]
      : events.map((ev) =>
          el('div', { className: 'device-event-card' }, [
            el('div', { className: 'device-event-head' }, [
              el('span', { className: `pill ${ev.severity === 'error' || ev.severity === 'fatal' ? 'pill-suspended' : 'pill-mg'}` }, [
                `${ev.kind} · ${ev.severity}`
              ]),
              el('span', { className: 'cell-secondary tabular-nums' }, [formatDateTime(ev.created_at)])
            ]),
            ev.message ? el('p', { className: 'device-event-msg' }, [ev.message]) : null,
            ev.stack ? el('pre', { className: 'device-event-pre' }, [ev.stack]) : null
          ])
        );

    await contentModal({
      title: `Eventos — ${device.device_model || device.pilot_key_fp}`,
      bodyNodes
    });
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'No se pudieron cargar los eventos del dispositivo.', 'error');
  }
}

export async function loadPilotDevices() {
  const tableBody = document.getElementById('devices-table-body');
  if (!tableBody) return;

  if (devicesAbort) devicesAbort.abort();
  devicesAbort = new AbortController();

  try {
    const data = await adminApi.getPilotDevices({ limit: 100, signal: devicesAbort.signal });
    allDevices = Array.isArray(data?.devices) ? data.devices : [];
    renderFilteredDevices();
  } catch (err) {
    if (isAbortError(err)) return;
    allDevices = [];
    patchKeyedRows(tableBody, [], () => '', () => el('tr'), 'No se pudieron consultar los dispositivos piloto.', 7);
  }
}

export function initPilotDevicesControls() {
  if (controlsBound) return;
  controlsBound = true;

  const searchInput = document.getElementById('search-devices');
  if (searchInput) {
    searchInput.addEventListener('input', debounce(() => renderFilteredDevices(), 200));
  }

  const refreshBtn = document.getElementById('btn-devices-refresh');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => loadPilotDevices());
  }
}
