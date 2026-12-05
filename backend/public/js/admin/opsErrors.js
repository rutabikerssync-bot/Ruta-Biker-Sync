/**
 * Pure view-model helpers for the "recent 4xx / 5xx error events" panel
 * (GET /v1/ops/errors/recent). No DOM and no network access, so the same code
 * runs in the browser and in unit tests.
 */

import { formatDateTime } from '../lib/dom.js';

export const RECENT_ERRORS_LIMIT = 50;

/** Categories accepted by the server filter. '' means "all categories". */
export const RECENT_ERROR_CATEGORIES = Object.freeze(['', 'expected', 'unexpected', 'client']);

const CATEGORY_TONES = Object.freeze({
  unexpected: 'pill-suspended',
  expected: 'pill-grace',
  client: 'pill-rc'
});

const USER_SOURCE_BADGES = Object.freeze({
  expired_token: Object.freeze({ label: 'token caducado', tone: 'pill-grace' }),
  hint: Object.freeze({ label: 'pista no verificada', tone: 'pill-rc' })
});

/** Returns a known category or '' (all) for any other input. */
export function normalizeErrorCategory(value) {
  return RECENT_ERROR_CATEGORIES.includes(value) ? value : '';
}

/** Builds the query parameters for GET /v1/ops/errors/recent. */
export function recentErrorsQuery(category) {
  const normalized = normalizeErrorCategory(category);
  return normalized
    ? { category: normalized, limit: RECENT_ERRORS_LIMIT }
    : { limit: RECENT_ERRORS_LIMIT };
}

function formatLatency(value) {
  const ms = Number(value);
  return value == null || !Number.isFinite(ms) ? 'sin muestras' : `${Math.round(ms)} ms`;
}

/**
 * Maps one server error event to display strings. All values are plain text;
 * the caller must insert them with textContent only.
 */
export function describeRecentError(event) {
  const ev = event && typeof event === 'object' ? event : {};
  const pilotSubParts = [];
  if (ev.userDisplayName && ev.userEmail) pilotSubParts.push(String(ev.userEmail));
  if (ev.clientIp) pilotSubParts.push(String(ev.clientIp));

  return {
    time: formatDateTime(ev.at),
    pilot: String(ev.userDisplayName || ev.userEmail || ev.userId || 'Anónimo'),
    pilotDetail: pilotSubParts.join(' · '),
    sourceBadge: USER_SOURCE_BADGES[ev.userSource] || null,
    method: String(ev.method || '—'),
    route: String(ev.route || '—'),
    status: ev.statusCode == null ? '—' : String(ev.statusCode),
    statusTone: CATEGORY_TONES[ev.category] || 'pill-rc',
    reason: String(ev.errorCode || '—'),
    latency: formatLatency(ev.durationMs)
  };
}

/**
 * Stable row keys for keyed DOM patching. Events have no server id, so equal
 * (timestamp, method, route, status) tuples get an occurrence suffix to stay unique.
 */
export function recentErrorKeys(errors) {
  const seen = new Map();
  return (Array.isArray(errors) ? errors : []).map((ev) => {
    const base = `${ev?.at}|${ev?.method}|${ev?.route}|${ev?.statusCode}`;
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}#${count}`;
  });
}
