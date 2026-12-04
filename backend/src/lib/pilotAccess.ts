import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';

/**
 * Gate de acceso para el piloto remoto con túnel HTTPS.
 *
 * Si `RBS_PILOT_ALLOWED_KEYS` está configurada, toda petición `/v1/*` no exenta
 * debe presentar una cabecera `x-rbs-pilot-key` vigente (comparada en tiempo
 * constante sobre digests SHA-256).
 *
 * Endurecimientos de seguridad:
 * - NO permite orígenes comodín `*.trycloudflare.com` con `credentials: true`.
 *   Solo se aceptan orígenes explícitos en `RBS_PILOT_PUBLIC_ORIGINS` (más
 *   localhost en entornos no productivos).
 * - `pilotRateLimitKey` solo agrupa por huella de clave cuando la clave es
 *   válida; peticiones sin clave o inválidas caen al `fallback(req)` por IP
 *   para evitar DoS compartido en un único bucket `pilot:none`.
 */

export interface PilotConfig {
  enabled: boolean;
  allowedDigests: Buffer[];
  revokedDigests: Buffer[];
  publicOrigins: Set<string>;
}

const MIN_KEY_LENGTH = 16;
const MAX_KEY_LENGTH = 256;

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function parseKeyList(raw: string | undefined, label: string): string[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry, index) => {
      if (entry.length < MIN_KEY_LENGTH || entry.length > MAX_KEY_LENGTH) {
        throw new Error(
          `${label}[${index}] debe tener entre ${MIN_KEY_LENGTH} y ${MAX_KEY_LENGTH} caracteres`
        );
      }
      if (/\s/.test(entry)) {
        throw new Error(`${label}[${index}] no puede contener espacios`);
      }
      return entry;
    });
}

export function parsePilotConfig(env: NodeJS.ProcessEnv): PilotConfig {
  const allowed = parseKeyList(env.RBS_PILOT_ALLOWED_KEYS, 'RBS_PILOT_ALLOWED_KEYS');
  const revoked = parseKeyList(env.RBS_PILOT_REVOKED_KEYS, 'RBS_PILOT_REVOKED_KEYS');
  const forced = env.RBS_PILOT_MODE === 'true';

  if (forced && allowed.length === 0) {
    throw new Error('RBS_PILOT_MODE=true requiere RBS_PILOT_ALLOWED_KEYS no vacío (fail-closed)');
  }

  const origins = (env.RBS_PILOT_PUBLIC_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim().replace(/\/$/, ''))
    .filter(Boolean);
  if (env.NODE_ENV !== 'production') {
    origins.push('http://127.0.0.1:3000', 'http://localhost:3000');
  }

  return {
    enabled: allowed.length > 0,
    allowedDigests: allowed.map(digest),
    revokedDigests: revoked.map(digest),
    publicOrigins: new Set(origins)
  };
}

function matchesAny(candidate: Buffer, list: Buffer[]): boolean {
  let matched = false;
  for (const expected of list) {
    const equal = candidate.length === expected.length && timingSafeEqual(candidate, expected);
    matched = matched || equal;
  }
  return matched;
}

export function isPilotKeyAllowed(config: PilotConfig, key: string | undefined | null): boolean {
  if (!config.enabled || !key) return false;
  const candidate = digest(key.trim());
  return matchesAny(candidate, config.allowedDigests) && !matchesAny(candidate, config.revokedDigests);
}

export function isPilotKeyRevoked(config: PilotConfig, key: string | undefined | null): boolean {
  if (!key) return false;
  return matchesAny(digest(key.trim()), config.revokedDigests);
}

/** Huella corta y no reversible (12 hex chars) para correlacionar logs sin exponer la clave. */
export function pilotKeyFingerprint(key: string | undefined | null): string {
  if (!key) return 'none';
  return digest(key.trim()).subarray(0, 6).toString('hex');
}

/** Solo se eximen preflight CORS, sondas de salud, estáticos y el reporte público de soporte. */
export function isPilotGateExempt(req: FastifyRequest): boolean {
  if (req.method === 'OPTIONS') return true;
  const path = (req.raw.url ?? '').split('?')[0];
  if (path === '/health' || path === '/readyz') return true;
  if (path === '/v1/public/support/report') return true;
  return !path.startsWith('/v1/');
}

/** Lista blanca estricta: sin comodines `*.trycloudflare.com`. */
export function isPilotOriginAllowed(config: PilotConfig, origin: string | undefined): boolean {
  if (!origin) return true; // clientes nativos no envían Origin
  const normalized = origin.trim().replace(/\/$/, '');
  return config.publicOrigins.has(normalized);
}

/**
 * Clave de rate-limit por dispositivo piloto solo cuando la clave es válida.
 * Si falta o es inválida, delega en `fallback(req)` (IP verificada) para evitar
 * compartir un único bucket `pilot:none`.
 */
export function pilotRateLimitKey(
  config: PilotConfig,
  req: FastifyRequest,
  fallback: (req: FastifyRequest) => string
): string {
  if (!config.enabled) return fallback(req);
  const key = req.headers['x-rbs-pilot-key'];
  const value = typeof key === 'string' ? key.trim() : '';
  if (!value || !isPilotKeyAllowed(config, value)) {
    return fallback(req);
  }
  return `pilot:${pilotKeyFingerprint(value)}`;
}
