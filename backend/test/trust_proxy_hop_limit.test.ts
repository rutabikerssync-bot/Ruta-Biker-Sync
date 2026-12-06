import { describe, expect, it } from 'vitest';
import { createHopLimitTrustProxy, parseTrustProxyConfig } from '../src/lib/auth.js';

describe('createHopLimitTrustProxy — 0-indexed proxy-addr hop contract (4a)', () => {
  it('maxHops=0 no confía en ningún proxy (hop 0 -> false, se detiene en socket.remoteAddress)', () => {
    const fn = createHopLimitTrustProxy(0);
    expect(fn('127.0.0.1', 0)).toBe(false);
    expect(fn('203.0.113.10', 1)).toBe(false);
  });

  it('maxHops=1 confía exactamente en 1 proxy (hop 0 -> true, hop 1 -> false, hop 2 -> false)', () => {
    const fn = createHopLimitTrustProxy(1);
    expect(fn('127.0.0.1', 0)).toBe(true);
    expect(fn('203.0.113.10', 1)).toBe(false);
    expect(fn('198.51.100.1', 2)).toBe(false);
  });

  it('maxHops=2 confía exactamente en 2 proxies (hops 0 y 1 -> true, hop 2 -> false, hop 3 -> false)', () => {
    const fn = createHopLimitTrustProxy(2);
    expect(fn('127.0.0.1', 0)).toBe(true);
    expect(fn('10.0.0.1', 1)).toBe(true);
    expect(fn('203.0.113.10', 2)).toBe(false);
    expect(fn('198.51.100.1', 3)).toBe(false);
  });

  it('valores negativos se acotan a 0 hops de confianza', () => {
    const fn = createHopLimitTrustProxy(-3);
    expect(fn('127.0.0.1', 0)).toBe(false);
  });

  it('parseTrustProxyConfig devuelve función de límite de saltos para enteros positivos', () => {
    const parsed = parseTrustProxyConfig({ TRUST_PROXY: '1' });
    expect(typeof parsed).toBe('function');
    if (typeof parsed === 'function') {
      expect(parsed('127.0.0.1', 0)).toBe(true);
      expect(parsed('203.0.113.10', 1)).toBe(false);
    }
  });
});
