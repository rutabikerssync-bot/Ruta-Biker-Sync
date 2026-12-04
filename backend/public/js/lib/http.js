/**
 * Shared HTTP client primitive with same-origin credentials, CSRF support,
 * AbortController integration, and ETag / 304 Not Modified handling.
 */

export class HttpError extends Error {
  constructor(message, { status = 0, code = 'NETWORK_ERROR', details = null } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isAbortError(err) {
  return Boolean(err && typeof err === 'object' && err.name === 'AbortError');
}

export function isMutatingMethod(method) {
  const upper = String(method || 'GET').toUpperCase();
  return upper !== 'GET' && upper !== 'HEAD' && upper !== 'OPTIONS';
}

export async function requestJson(url, {
  method = 'GET',
  headers = {},
  body = undefined,
  signal = undefined,
  credentials = 'same-origin',
  csrfToken = '',
  ifNoneMatch = ''
} = {}) {
  const finalHeaders = {
    Accept: 'application/json',
    ...headers
  };

  let serializedBody = body;
  if (body !== undefined && body !== null && typeof body !== 'string' && !(body instanceof FormData)) {
    finalHeaders['Content-Type'] = 'application/json';
    serializedBody = JSON.stringify(body);
  }

  if (isMutatingMethod(method) && csrfToken) {
    finalHeaders['x-csrf-token'] = csrfToken;
  }

  if (ifNoneMatch) {
    finalHeaders['If-None-Match'] = ifNoneMatch;
  }

  const res = await fetch(url, {
    method,
    headers: finalHeaders,
    body: serializedBody,
    signal,
    credentials
  });

  const etag = res.headers.get('etag') || '';

  if (res.status === 304) {
    return { status: 304, notModified: true, etag, data: null };
  }

  let data = null;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const code = data?.error || `HTTP_${res.status}`;
    const message = data?.message || `Error HTTP ${res.status}`;
    throw new HttpError(message, { status: res.status, code, details: data?.details ?? null });
  }

  return { status: res.status, notModified: false, etag, data };
}
