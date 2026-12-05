/**
 * Backoffice Data Tables: Groups, Users, and SOS Forensic Audit.
 * 100% DOM-node rendering (zero innerHTML XSS sinks), debounced search + AbortController,
 * and accessible <dialog> modals + non-blocking toasts.
 */

import { adminApi } from '../api.js';
import { debounce, el, formatDateTime, formatNumber, patchKeyedRows } from '../lib/dom.js';
import { isAbortError } from '../lib/http.js';
import { confirmModal, promptModal, showToast } from '../lib/modal.js';

let groupsAbort = null;
let usersAbort = null;
let sosAbort = null;
let controlsBound = false;

function tierPillClass(tier) {
  switch (String(tier || '').toUpperCase()) {
    case 'MG': return 'pill pill-mg';
    case 'GANG': return 'pill pill-gang';
    case 'MC': return 'pill pill-mc';
    default: return 'pill pill-rc';
  }
}

function groupStatusInfo(group) {
  if (group.status === 'suspended') return { cls: 'pill pill-suspended', label: 'SUSPENDIDO' };
  if (group.subscriptionState === 'grace') return { cls: 'pill pill-grace', label: 'EN GRACIA' };
  return { cls: 'pill pill-active', label: 'AL DÍA' };
}

function setLoadingIndicator(id, busy) {
  const indicator = document.getElementById(id);
  if (indicator) indicator.hidden = !busy;
}

export async function loadGroupsTable() {
  const tableBody = document.getElementById('groups-table-body');
  if (!tableBody) return;

  if (groupsAbort) groupsAbort.abort();
  groupsAbort = new AbortController();

  const searchVal = document.getElementById('search-groups')?.value.trim() || '';
  const tierVal = document.getElementById('filter-group-tier')?.value || '';

  setLoadingIndicator('groups-loading', true);
  try {
    const data = await adminApi.getGroups(
      { search: searchVal, tier: tierVal },
      { signal: groupsAbort.signal }
    );
    const groups = Array.isArray(data?.groups) ? data.groups : [];
    const countEl = document.getElementById('groups-total-count');
    if (countEl) countEl.textContent = `${formatNumber(data?.total ?? groups.length)} clubes`;

    patchKeyedRows(
      tableBody,
      groups,
      (g) => g.id,
      (g) => {
        const statusInfo = groupStatusInfo(g);
        const isActive = g.status === 'active';
        return el('tr', {}, [
          el('td', {}, [
            el('div', { className: 'cell-entity' }, [
              el('span', { className: 'entity-avatar', 'aria-hidden': 'true' }, ['🛡️']),
              el('div', {}, [
                el('div', { className: 'cell-primary' }, [g.name || 'Club sin nombre']),
                el('div', { className: 'cell-secondary tabular-nums' }, [
                  `${g.countryCode || '—'} · ${String(g.id || '').slice(0, 8)}`
                ])
              ])
            ])
          ]),
          el('td', {}, [el('span', { className: tierPillClass(g.tier) }, [g.tier || 'RC'])]),
          el('td', {}, [
            el('div', { className: 'cell-primary' }, [g.principalLeaderName || 'Sin asignar']),
            el('div', { className: 'cell-secondary' }, [g.principalLeaderEmail || '—'])
          ]),
          el('td', { className: 'tabular-nums' }, [
            el('strong', {}, [formatNumber(g.memberCount ?? 0)]),
            ' pilotos'
          ]),
          el('td', {}, [el('span', { className: statusInfo.cls }, [statusInfo.label])]),
          el('td', {}, [
            el('div', { className: 'action-row' }, [
              el('button', {
                type: 'button',
                className: 'btn-secondary btn-sm',
                onClick: () => handleExtendGrace(g)
              }, ['+Gracia']),
              el('button', {
                type: 'button',
                className: `btn-secondary btn-sm${isActive ? ' is-danger-outline' : ''}`,
                onClick: () => handleToggleGroup(g)
              }, [isActive ? 'Suspender' : 'Reactivar'])
            ])
          ])
        ]);
      },
      'No se encontraron clubes con los criterios actuales.',
      6
    );
  } catch (err) {
    if (isAbortError(err)) return;
    patchKeyedRows(tableBody, [], () => '', () => el('tr'), 'No se pudo cargar el directorio de clubes.', 6);
  } finally {
    setLoadingIndicator('groups-loading', false);
  }
}

async function handleExtendGrace(group) {
  const daysRaw = await promptModal({
    title: `Otorgar prórroga — ${group.name}`,
    message: 'Define cuántos días adicionales de período de gracia deseas conceder al líder de este club.',
    label: 'Días de prórroga (1 a 90)',
    defaultValue: '7',
    inputType: 'number',
    min: 1,
    max: 90,
    confirmLabel: 'Conceder prórroga'
  });
  if (daysRaw === null) return;
  const days = Math.max(1, Math.min(90, parseInt(daysRaw, 10) || 7));
  try {
    await adminApi.extendGroupGrace(group.id, days, 'Prórroga administrativa');
    showToast(`Prórroga de ${days} días otorgada a ${group.name}.`, 'success');
    await loadGroupsTable();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'No se pudo otorgar la prórroga.', 'error');
  }
}

async function handleToggleGroup(group) {
  const next = group.status === 'active' ? 'suspended' : 'active';
  const confirmed = await confirmModal({
    title: next === 'suspended' ? 'Suspender club' : 'Reactivar club',
    message: `¿Confirmas cambiar el estado de "${group.name}" a ${next.toUpperCase()}?`,
    confirmLabel: next === 'suspended' ? 'Suspender club' : 'Reactivar club',
    danger: next === 'suspended'
  });
  if (!confirmed) return;
  try {
    await adminApi.updateGroupStatus(group.id, next, 'Acción administrativa');
    showToast(`Club "${group.name}" actualizado a ${next.toUpperCase()}.`, 'success');
    await loadGroupsTable();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'No se pudo actualizar el club.', 'error');
  }
}

export async function loadUsersTable() {
  const tableBody = document.getElementById('users-table-body');
  if (!tableBody) return;

  if (usersAbort) usersAbort.abort();
  usersAbort = new AbortController();

  const searchVal = document.getElementById('search-users')?.value.trim() || '';
  setLoadingIndicator('users-loading', true);

  try {
    const data = await adminApi.getUsers({ search: searchVal }, { signal: usersAbort.signal });
    const users = Array.isArray(data?.users) ? data.users : [];
    const countEl = document.getElementById('users-total-count');
    if (countEl) countEl.textContent = `${formatNumber(data?.total ?? users.length)} pilotos`;

    patchKeyedRows(
      tableBody,
      users,
      (u) => u.id,
      (u) => {
        const isActive = u.status === 'active';
        return el('tr', {}, [
          el('td', {}, [
            el('div', { className: 'cell-primary' }, [u.displayName || 'Piloto Anónimo']),
            el('div', { className: 'cell-secondary' }, [u.email || '—'])
          ]),
          el('td', { className: 'tabular-nums' }, [u.countryCode || '—']),
          el('td', {}, [
            el('span', { className: 'rank-badge tabular-nums' }, [
              `${String(u.rankCode || 'novato').toUpperCase()} · ${formatNumber(u.totalXp ?? 0)} XP`
            ])
          ]),
          el('td', {}, [
            el('div', { className: 'cell-primary' }, [u.currentClubName || 'Sin Club']),
            el('div', { className: 'cell-secondary' }, [u.currentClubRole || 'Miembro'])
          ]),
          el('td', { className: 'tabular-nums' }, [`${formatNumber(Math.round(Number(u.totalKm ?? 0)))} km`]),
          el('td', {}, [
            el('button', {
              type: 'button',
              className: `btn-secondary btn-sm${isActive ? ' is-danger-outline' : ''}`,
              onClick: () => handleToggleUser(u)
            }, [isActive ? 'Suspender' : 'Activar'])
          ])
        ]);
      },
      'No se encontraron pilotos con el filtro aplicado.',
      6
    );
  } catch (err) {
    if (isAbortError(err)) return;
    patchKeyedRows(tableBody, [], () => '', () => el('tr'), 'No se pudo cargar el directorio de pilotos.', 6);
  } finally {
    setLoadingIndicator('users-loading', false);
  }
}

async function handleToggleUser(user) {
  const next = user.status === 'active' ? 'suspended' : 'active';
  const confirmed = await confirmModal({
    title: next === 'suspended' ? 'Suspender piloto' : 'Activar piloto',
    message: `¿Confirmas cambiar el estado de ${user.displayName || user.email} a ${next.toUpperCase()}?`,
    confirmLabel: next === 'suspended' ? 'Suspender cuenta' : 'Activar cuenta',
    danger: next === 'suspended'
  });
  if (!confirmed) return;
  try {
    await adminApi.updateUserStatus(user.id, next, 'Acción administrativa');
    showToast(`Estado del piloto actualizado a ${next.toUpperCase()}.`, 'success');
    await loadUsersTable();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'No se pudo actualizar el usuario.', 'error');
  }
}

export async function loadSosAuditTable() {
  const tableBody = document.getElementById('sos-audit-table-body');
  if (!tableBody) return;

  if (sosAbort) sosAbort.abort();
  sosAbort = new AbortController();

  try {
    const data = await adminApi.getSosAuditLogs({ signal: sosAbort.signal });
    const logs = Array.isArray(data?.logs) ? data.logs : [];

    patchKeyedRows(
      tableBody,
      logs,
      (l, idx) => l.id || `${l.created_at}-${idx}`,
      (l) => {
        const isSos = l.reason === 'sos';
        return el('tr', {}, [
          el('td', {}, [el('span', { className: 'mono-gold tabular-nums' }, [formatDateTime(l.created_at)])]),
          el('td', {}, [el('strong', {}, [l.ride_title || 'Rodada en vivo'])]),
          el('td', {}, [l.subject_name || l.subject_email || '—']),
          el('td', {}, [l.accessor_name || l.accessor_email || '—']),
          el('td', {}, [
            el('span', { className: `pill ${isSos ? 'pill-suspended' : 'pill-gang'}` }, [
              String(l.reason || 'N/A').toUpperCase()
            ])
          ])
        ]);
      },
      'No hay aperturas de ficha médica de emergencia registradas.',
      5
    );
  } catch (err) {
    if (isAbortError(err)) return;
    patchKeyedRows(tableBody, [], () => '', () => el('tr'), 'No se pudo cargar la bitácora forense SOS.', 5);
  }
}

export function initTableFilters() {
  if (controlsBound) return;
  controlsBound = true;

  const searchGroups = document.getElementById('search-groups');
  const tierFilter = document.getElementById('filter-group-tier');
  const searchUsers = document.getElementById('search-users');

  if (searchGroups) {
    searchGroups.addEventListener('input', debounce(() => loadGroupsTable(), 250));
  }
  if (tierFilter) {
    tierFilter.addEventListener('change', () => loadGroupsTable());
  }
  if (searchUsers) {
    searchUsers.addEventListener('input', debounce(() => loadUsersTable(), 250));
  }
}
