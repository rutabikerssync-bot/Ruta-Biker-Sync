/**
 * Backoffice Main Bootstrap Controller (/soportAdminrbs)
 * - Single delegated tab navigation (role="tab", ?tab= URL sync)
 * - Off-canvas responsive mobile drawer (< 960px)
 * - HttpOnly Cookie Session Auth bootstrap + Logout
 * - Honest live connection status indicator
 */

import { adminApi } from '../api.js';
import { formatDateTime } from '../lib/dom.js';
import { openAdminLoginModal, showToast } from '../lib/modal.js';
import { initPilotDevicesControls, loadPilotDevices } from './devices.js';
import { initOpsControls, setOpsTabActive } from './opsPanel.js';
import { applyOverviewData, initOverviewControls, loadOverviewAnalytics, showOverviewSkeleton } from './overview.js';
import { initSupportControls, loadSupportSection } from './support.js';
import { initTableFilters, loadGroupsTable, loadSosAuditTable, loadUsersTable } from './tables.js';

const VALID_TABS = new Set(['overview', 'groups', 'users', 'support', 'ops', 'devices', 'sos', 'settings']);
const LEGACY_TAB_MAP = { analytics: 'overview', audit: 'sos' };

let currentTab = 'overview';
let loginOpen = false;

function normalizeTab(rawTab) {
  if (!rawTab) return 'overview';
  const mapped = LEGACY_TAB_MAP[rawTab] || rawTab;
  return VALID_TABS.has(mapped) ? mapped : 'overview';
}

function updateConnectionUi({ state, message, expiresAt }) {
  const indicator = document.getElementById('live-indicator');
  const labelEl = document.getElementById('live-indicator-text');
  const settingsStatus = document.getElementById('connection-status-text');
  const expiryEl = document.getElementById('session-expiry-text');
  const logoutHeaderBtn = document.getElementById('btn-logout-session');

  if (indicator) {
    indicator.classList.remove('is-ok', 'is-warn', 'is-error');
    if (state === 'connected') indicator.classList.add('is-ok');
    else if (state === 'unauthorized') indicator.classList.add('is-warn');
    else indicator.classList.add('is-error');
  }

  if (labelEl) {
    if (state === 'connected') labelEl.textContent = 'SESIÓN SEGURA ACTIVA';
    else if (state === 'checking') labelEl.textContent = 'VERIFICANDO SESIÓN…';
    else if (state === 'unauthorized') labelEl.textContent = 'AUTENTICACIÓN REQUERIDA';
    else labelEl.textContent = 'ERROR DE CONEXIÓN';
  }

  if (settingsStatus) {
    if (state === 'connected') {
      settingsStatus.textContent = 'Conectado con cookie HttpOnly (SameSite=Strict) y protección CSRF activa.';
      settingsStatus.className = 'status-note tone-ok';
    } else if (state === 'unauthorized') {
      settingsStatus.textContent = 'No hay una sesión administrativa activa. Inicia sesión para acceder a los datos.';
      settingsStatus.className = 'status-note tone-warn';
    } else if (state === 'error') {
      settingsStatus.textContent = `Sin conexión con el servidor: ${message || 'Error de red'}`;
      settingsStatus.className = 'status-note tone-error';
    }
  }

  if (expiryEl) {
    expiryEl.textContent = expiresAt
      ? `Expira: ${formatDateTime(expiresAt)}`
      : 'Cookie HttpOnly administrada por el servidor (8 h de vigencia).';
  }

  if (logoutHeaderBtn) {
    logoutHeaderBtn.hidden = state !== 'connected';
  }
}

const FOCUSABLE_SELECTOR = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function closeMobileSidebar({ restoreFocus = false } = {}) {
  const sidebar = document.getElementById('admin-sidebar');
  const toggleBtn = document.getElementById('btn-mobile-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const wasOpen = Boolean(sidebar?.classList.contains('is-open'));
  if (sidebar) sidebar.classList.remove('is-open');
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
  if (backdrop) backdrop.hidden = true;
  document.body.style.overflow = '';
  if (restoreFocus && wasOpen) {
    toggleBtn?.focus();
  }
}

function toggleMobileSidebar() {
  const sidebar = document.getElementById('admin-sidebar');
  const toggleBtn = document.getElementById('btn-mobile-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  if (!sidebar) return;
  const open = !sidebar.classList.contains('is-open');
  sidebar.classList.toggle('is-open', open);
  if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(open));
  if (backdrop) backdrop.hidden = !open;
  document.body.style.overflow = open ? 'hidden' : '';
  if (open) {
    const activeTab = sidebar.querySelector('button[role="tab"].active') || sidebar.querySelector(FOCUSABLE_SELECTOR);
    activeTab?.focus();
  } else {
    toggleBtn?.focus();
  }
}

function loadTabData(tab) {
  if (!adminApi.authenticated) return;
  if (tab === 'overview') loadOverviewAnalytics();
  else if (tab === 'groups') loadGroupsTable();
  else if (tab === 'users') loadUsersTable();
  else if (tab === 'support') loadSupportSection();
  else if (tab === 'devices') loadPilotDevices();
  else if (tab === 'sos') loadSosAuditTable();
}

function switchTab(rawTab, { updateUrl = true, forceLoad = false } = {}) {
  const nextTab = normalizeTab(rawTab);
  const changed = nextTab !== currentTab;
  currentTab = nextTab;

  document.querySelectorAll('.admin-sidebar [role="tab"]').forEach((btn) => {
    const isTarget = btn.dataset.tab === nextTab;
    btn.classList.toggle('active', isTarget);
    btn.setAttribute('aria-selected', String(isTarget));
  });

  document.querySelectorAll('.tab-pane').forEach((pane) => {
    const isTarget = pane.id === `tab-${nextTab}`;
    pane.classList.toggle('active', isTarget);
    pane.hidden = !isTarget;
  });

  if (updateUrl) {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', nextTab);
    window.history.replaceState({}, '', url.toString());
  }

  closeMobileSidebar();

  if (nextTab === 'ops') {
    if (adminApi.authenticated) setOpsTabActive(true);
  } else {
    setOpsTabActive(false);
    if (changed || forceLoad) {
      loadTabData(nextTab);
    }
  }
}

async function promptForLogin({ dismissible = false, initialError = '' } = {}) {
  if (loginOpen) return false;
  loginOpen = true;
  setOpsTabActive(false);
  try {
    const ok = await openAdminLoginModal({
      dismissible,
      initialError,
      onSubmit: async (apiKey) => {
        await adminApi.createSession(apiKey);
      }
    });
    if (ok) {
      showToast('Sesión administrativa iniciada de forma segura.', 'success');
      if (currentTab === 'ops') setOpsTabActive(true);
      else loadTabData(currentTab);
    }
    return ok;
  } finally {
    loginOpen = false;
  }
}

async function handleLogout() {
  setOpsTabActive(false);
  await adminApi.destroySession();
  showOverviewSkeleton();
  showToast('Sesión cerrada. Cookie administrativa revocada.', 'info');
  await promptForLogin({ dismissible: false });
}

function initSidebarAndHeader() {
  const sidebar = document.getElementById('admin-sidebar');
  if (sidebar) {
    sidebar.addEventListener('click', (event) => {
      const tabBtn = event.target.closest('button[role="tab"][data-tab]');
      if (!tabBtn) return;
      switchTab(tabBtn.dataset.tab, { updateUrl: true, forceLoad: tabBtn.dataset.tab === currentTab });
    });

    // WAI-ARIA vertical tablist keyboard navigation (ArrowUp/Down/Home/End)
    // plus focus trap when the off-canvas mobile drawer is open.
    sidebar.addEventListener('keydown', (event) => {
      if (event.key === 'Tab' && sidebar.classList.contains('is-open')) {
        const focusables = Array.from(sidebar.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => !el.hidden);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }
        return;
      }

      const currentBtn = event.target.closest('button[role="tab"][data-tab]');
      if (!currentBtn) return;
      const tabs = Array.from(sidebar.querySelectorAll('button[role="tab"][data-tab]'));
      const index = tabs.indexOf(currentBtn);
      if (index === -1) return;

      let nextIndex = -1;
      if (event.key === 'ArrowDown') nextIndex = (index + 1) % tabs.length;
      else if (event.key === 'ArrowUp') nextIndex = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = tabs.length - 1;

      if (nextIndex !== -1) {
        event.preventDefault();
        const nextBtn = tabs[nextIndex];
        nextBtn.focus();
        switchTab(nextBtn.dataset.tab, { updateUrl: true, forceLoad: false });
      }
    });
  }

  const mobileToggle = document.getElementById('btn-mobile-sidebar');
  if (mobileToggle) {
    mobileToggle.addEventListener('click', toggleMobileSidebar);
  }

  const backdrop = document.getElementById('sidebar-backdrop');
  if (backdrop) {
    backdrop.addEventListener('click', () => closeMobileSidebar({ restoreFocus: true }));
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeMobileSidebar({ restoreFocus: true });
  });

  const logoutHeaderBtn = document.getElementById('btn-logout-session');
  if (logoutHeaderBtn) {
    logoutHeaderBtn.addEventListener('click', handleLogout);
  }

  const settingsBtn = document.getElementById('btn-open-settings');
  if (settingsBtn) {
    settingsBtn.addEventListener('click', () => switchTab('settings'));
  }
}

function initSettingsControls() {
  const testBtn = document.getElementById('btn-test-connection');
  if (testBtn) {
    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      try {
        await adminApi.getAnalyticsOverview();
        showToast('Enlace con el backend y sesión administrativa verificados.', 'success');
      } catch {
        showToast('No hay sesión activa o el servidor no responde.', 'error');
      } finally {
        testBtn.disabled = false;
      }
    });
  }

  const loginBtn = document.getElementById('btn-open-login');
  if (loginBtn) {
    loginBtn.addEventListener('click', () => promptForLogin({ dismissible: true }));
  }

  const logoutBtn = document.getElementById('btn-settings-logout');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', handleLogout);
  }
}

async function bootstrap() {
  adminApi.onStatusChange(updateConnectionUi);
  adminApi.onUnauthorized(() => {
    promptForLogin({ dismissible: false });
  });

  initSidebarAndHeader();
  initOverviewControls();
  initTableFilters();
  initSupportControls();
  initOpsControls();
  initPilotDevicesControls();
  initSettingsControls();

  const initialTab = normalizeTab(new URLSearchParams(window.location.search).get('tab'));
  currentTab = initialTab;
  showOverviewSkeleton();

  // Reflect active tab immediately in UI before auth check finishes
  document.querySelectorAll('.admin-sidebar [role="tab"]').forEach((btn) => {
    const isTarget = btn.dataset.tab === initialTab;
    btn.classList.toggle('active', isTarget);
    btn.setAttribute('aria-selected', String(isTarget));
  });
  document.querySelectorAll('.tab-pane').forEach((pane) => {
    const isTarget = pane.id === `tab-${initialTab}`;
    pane.classList.toggle('active', isTarget);
    pane.hidden = !isTarget;
  });

  // Probe whether a valid HttpOnly session cookie already exists (single request)
  try {
    const overview = await adminApi.getAnalyticsOverview();
    if (overview) {
      applyOverviewData(overview);
      if (initialTab === 'ops') setOpsTabActive(true);
      else if (initialTab !== 'overview') loadTabData(initialTab);
    }
  } catch {
    // 401 listener already triggered login modal cleanly
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
