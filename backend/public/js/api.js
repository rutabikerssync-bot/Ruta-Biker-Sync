/**
 * Ruta Biker Sync — Backoffice API Client (HttpOnly Cookie Session + CSRF)
 * Never stores secrets in localStorage or sessionStorage.
 */

import { HttpError, isAbortError, requestJson } from './lib/http.js';

const CSRF_STORAGE_KEY = 'rbs_admin_csrf';
const EXPIRY_STORAGE_KEY = 'rbs_admin_session_exp';

function purgeLegacyKeyStorage() {
  try {
    window.localStorage?.removeItem('rbs_admin_key');
    window.sessionStorage?.removeItem('rbs_admin_key');
  } catch {
    // Storage access may be restricted in private browsing contexts.
  }
}

function readSessionValue(key) {
  try {
    return window.sessionStorage?.getItem(key) || '';
  } catch {
    return '';
  }
}

function writeSessionValue(key, value) {
  try {
    if (value) window.sessionStorage?.setItem(key, String(value));
    else window.sessionStorage?.removeItem(key);
  } catch {
    // Storage access may be restricted in private browsing contexts.
  }
}

purgeLegacyKeyStorage();

function buildQuery(params = {}) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      qs.set(key, String(value).trim());
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export class AdminApiClient {
  constructor() {
    this.baseUrl = window.location.protocol === 'file:' ? 'http://localhost:3000' : window.location.origin;
    // Restore session-scoped CSRF token across same-tab reloads (never stores ADMIN_API_KEY).
    this.csrfToken = readSessionValue(CSRF_STORAGE_KEY);
    this.sessionExpiresAt = readSessionValue(EXPIRY_STORAGE_KEY) || null;
    this.authenticated = false;
    this.connectionState = 'checking'; // 'checking' | 'connected' | 'unauthorized' | 'error'
    this.lastError = '';
    this._statusListeners = new Set();
    this._unauthorizedListeners = new Set();
  }

  onStatusChange(listener) {
    this._statusListeners.add(listener);
    return () => this._statusListeners.delete(listener);
  }

  onUnauthorized(listener) {
    this._unauthorizedListeners.add(listener);
    return () => this._unauthorizedListeners.delete(listener);
  }

  _setConnection(state, message = '') {
    this.connectionState = state;
    this.lastError = message;
    for (const fn of this._statusListeners) {
      try {
        fn({ state, message, authenticated: this.authenticated, expiresAt: this.sessionExpiresAt });
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  _clearSessionMeta() {
    this.csrfToken = '';
    this.sessionExpiresAt = null;
    writeSessionValue(CSRF_STORAGE_KEY, '');
    writeSessionValue(EXPIRY_STORAGE_KEY, '');
  }

  _notifyUnauthorized(err) {
    this.authenticated = false;
    this._clearSessionMeta();
    this._setConnection('unauthorized', err?.message || 'Sesión administrativa requerida');
    for (const fn of this._unauthorizedListeners) {
      try {
        fn(err);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  async createSession(apiKey) {
    purgeLegacyKeyStorage();
    const res = await requestJson(`${this.baseUrl}/v1/admin/session`, {
      method: 'POST',
      body: { apiKey },
      credentials: 'same-origin'
    });
    this.csrfToken = res.data?.csrfToken || '';
    this.sessionExpiresAt = res.data?.expiresAt || null;
    writeSessionValue(CSRF_STORAGE_KEY, this.csrfToken);
    writeSessionValue(EXPIRY_STORAGE_KEY, this.sessionExpiresAt || '');
    this.authenticated = Boolean(res.data?.authenticated);
    this._setConnection('connected', '');
    return res.data;
  }

  async destroySession() {
    purgeLegacyKeyStorage();
    try {
      await requestJson(`${this.baseUrl}/v1/admin/session`, {
        method: 'DELETE',
        credentials: 'same-origin',
        csrfToken: this.csrfToken
      });
    } finally {
      this._clearSessionMeta();
      this.authenticated = false;
      this._setConnection('unauthorized', 'Sesión cerrada');
    }
  }

  async _request(path, options = {}) {
    try {
      const res = await requestJson(`${this.baseUrl}${path}`, {
        ...options,
        credentials: 'same-origin',
        csrfToken: this.csrfToken
      });
      this.authenticated = true;
      this._setConnection('connected', '');
      return res;
    } catch (err) {
      if (isAbortError(err)) throw err;
      if (err instanceof HttpError && (err.status === 401 || err.code === 'INVALID_CSRF_TOKEN')) {
        this._notifyUnauthorized(err);
      } else {
        this._setConnection('error', err instanceof Error ? err.message : String(err));
      }
      throw err;
    }
  }

  async getAnalyticsOverview({ signal } = {}) {
    const res = await this._request('/v1/admin/analytics/overview', { method: 'GET', signal });
    return res.data;
  }

  async getGroups(query = {}, { signal } = {}) {
    const res = await this._request(`/v1/admin/groups${buildQuery(query)}`, { method: 'GET', signal });
    return res.data;
  }

  async updateGroupStatus(groupId, status, reason = '') {
    const res = await this._request(`/v1/admin/groups/${encodeURIComponent(groupId)}/status`, {
      method: 'PATCH',
      body: { status, reason }
    });
    return res.data;
  }

  async extendGroupGrace(groupId, extraDays = 7, reason = '') {
    const res = await this._request(`/v1/admin/groups/${encodeURIComponent(groupId)}/extend-grace`, {
      method: 'POST',
      body: { extraDays, reason }
    });
    return res.data;
  }

  async getUsers(query = {}, { signal } = {}) {
    const res = await this._request(`/v1/admin/users${buildQuery(query)}`, { method: 'GET', signal });
    return res.data;
  }

  async updateUserStatus(userId, status, reason = '') {
    const res = await this._request(`/v1/admin/users/${encodeURIComponent(userId)}/status`, {
      method: 'PATCH',
      body: { status, reason }
    });
    return res.data;
  }

  async getEscalatedReports({ signal } = {}) {
    const res = await this._request('/v1/admin/support/reports', { method: 'GET', signal });
    return res.data;
  }

  async resolveReport(reportId, resolution, notes = '') {
    const res = await this._request(`/v1/admin/support/reports/${encodeURIComponent(reportId)}`, {
      method: 'PATCH',
      body: { resolution, notes }
    });
    return res.data;
  }

  async getAppSupportReports(query = {}, { signal } = {}) {
    const res = await this._request(`/v1/admin/support/reports/app${buildQuery(query)}`, { method: 'GET', signal });
    return res.data;
  }

  async updateAppSupportReportStatus(reportId, status) {
    const res = await this._request(`/v1/admin/support/reports/app/${encodeURIComponent(reportId)}/status`, {
      method: 'PATCH',
      body: { status }
    });
    return res.data;
  }

  /**
   * Sends the official reply that the pilot sees in the app Support screen.
   * `status` is optional; when omitted the server moves `open` reports to
   * `in_progress` and keeps any other status.
   */
  async replyToAppSupportReport(reportId, reply, status = '') {
    const body = status ? { reply, status } : { reply };
    const res = await this._request(`/v1/admin/support/reports/app/${encodeURIComponent(reportId)}/reply`, {
      method: 'POST',
      body
    });
    return res.data;
  }

  async downloadAppSupportReportScreenshot(reportId) {
    const res = await fetch(`${this.baseUrl}/v1/admin/support/reports/app/${encodeURIComponent(reportId)}/screenshot`, {
      method: 'GET',
      credentials: 'same-origin'
    });
    if (!res.ok) {
      const err = new HttpError(`HTTP ${res.status}`, { status: res.status });
      if (res.status === 401) {
        this._notifyUnauthorized(err);
      }
      throw err;
    }
    const blob = await res.blob();
    const ext = blob.type === 'image/jpeg' ? 'jpg' : blob.type === 'image/png' ? 'png' : 'webp';
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `reporte-app-${encodeURIComponent(reportId)}.${ext}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async getSupportTickets(query = {}, { signal } = {}) {
    const res = await this._request(`/v1/admin/support/tickets${buildQuery(query)}`, { method: 'GET', signal });
    return res.data;
  }

  async getTicketDetails(ticketId, { signal } = {}) {
    const res = await this._request(`/v1/admin/support/tickets/${encodeURIComponent(ticketId)}`, { method: 'GET', signal });
    return res.data;
  }

  async sendTicketMessage(ticketId, message, nextStatus = 'waiting_user') {
    const res = await this._request(`/v1/admin/support/tickets/${encodeURIComponent(ticketId)}/messages`, {
      method: 'POST',
      body: {
        senderId: 'admin-console',
        isAdmin: true,
        message,
        nextStatus
      }
    });
    return res.data;
  }

  async getSosAuditLogs({ signal } = {}) {
    const res = await this._request('/v1/admin/audit/sos', { method: 'GET', signal });
    return res.data;
  }

  async getPromoBanners({ signal } = {}) {
    const res = await this._request('/v1/admin/promo-banners', { method: 'GET', signal });
    return res.data;
  }

  async createPromoBanner(payload) {
    const res = await this._request('/v1/admin/promo-banners', {
      method: 'POST',
      body: payload
    });
    return res.data;
  }

  async updatePromoBanner(id, payload) {
    const res = await this._request(`/v1/admin/promo-banners/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: payload
    });
    return res.data;
  }

  async deletePromoBanner(id) {
    const res = await this._request(`/v1/admin/promo-banners/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    });
    return res.data;
  }

  async getOpsSnapshot({ etag = '', limit = 50, signal } = {}) {
    return this._request(`/v1/ops/snapshot${buildQuery({ limit })}`, {
      method: 'GET',
      ifNoneMatch: etag,
      signal
    });
  }

  /** Recent 4xx / 5xx events kept in the server process memory (max 50). */
  async getRecentOpsErrors({ category = '', limit = 50, signal } = {}) {
    const res = await this._request(`/v1/ops/errors/recent${buildQuery({ category, limit })}`, {
      method: 'GET',
      signal
    });
    return res.data;
  }

  async resolveOpsReport(reportId, action, notes = 'Resuelto desde /soportAdminrbs') {
    const res = await this._request(`/v1/ops/ugc/reports/${encodeURIComponent(reportId)}/resolve`, {
      method: 'POST',
      body: { action, notes }
    });
    return res.data;
  }

  async unblockOpsUser(userId, notes = 'Desbloqueo desde /soportAdminrbs') {
    const res = await this._request('/v1/ops/ugc/unblock', {
      method: 'POST',
      body: { userId, notes }
    });
    return res.data;
  }

  async getPilotDevices({ build = '', limit = 50, signal } = {}) {
    const res = await this._request(`/v1/support/devices${buildQuery({ build, limit })}`, {
      method: 'GET',
      signal
    });
    return res.data;
  }

  async getPilotDeviceEvents(fp, { limit = 100, signal } = {}) {
    const res = await this._request(`/v1/support/devices/${encodeURIComponent(fp)}/events${buildQuery({ limit })}`, {
      method: 'GET',
      signal
    });
    return res.data;
  }
}

export const adminApi = new AdminApiClient();
