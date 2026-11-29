/** P4 — Límites acotados y cursor para listas paginadas. */

export const DEFAULT_LIST_LIMIT = 50;
export const MAX_LIST_LIMIT = 200;

/** `limit` de cliente: por defecto 50, siempre en [1, 200]. */
export function parseListLimit(raw: unknown): number {
  const value = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(value)) return DEFAULT_LIST_LIMIT;
  return Math.min(Math.max(Math.trunc(value), 1), MAX_LIST_LIMIT);
}

/** `offset` de cliente: nunca negativo. */
export function parseListOffset(raw: unknown): number {
  const value = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.trunc(value));
}

/** Cursor de keyset opaco: JSON codificado en base64url con la clave de ordenación. */
export type KeysetValue = string | number | boolean | null;

export function encodeKeysetCursor(key: KeysetValue[]): string {
  return Buffer.from(JSON.stringify({ k: key }), 'utf8').toString('base64url');
}

export function parseKeysetCursor(raw: unknown): KeysetValue[] | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try {
    const decoded = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { k?: unknown };
    if (!Array.isArray(decoded.k)) return null;
    if (!decoded.k.every((v) => v === null || ['string', 'number', 'boolean'].includes(typeof v))) {
      return null;
    }
    return decoded.k as KeysetValue[];
  } catch {
    return null;
  }
}

/** `limit` del request de Fastify, ya acotado a [1, 200]. */
export function listLimitOf(req: { query?: unknown }): number {
  const query = req.query as { limit?: unknown } | undefined;
  return parseListLimit(query?.limit);
}
