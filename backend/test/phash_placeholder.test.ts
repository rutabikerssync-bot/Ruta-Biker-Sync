import { describe, expect, it } from 'vitest';
import {
  LEGACY_PLACEHOLDER_PHASH_HEX,
  evaluateLogoUniqueness,
  isLegacyPlaceholderPhash
} from '../src/lib/phash.js';

/**
 * El placeholder histórico de la app no representa ningún logo. Si participara
 * en R5.2, el segundo club de un país chocaría siempre con el primero
 * (distancia Hamming 0) y la creación se revertiría con 409.
 */
describe('pHash: placeholder histórico vs huellas reales', () => {
  const placeholder = Buffer.from(LEGACY_PLACEHOLDER_PHASH_HEX, 'hex');

  it('reconoce el placeholder de 8 bytes', () => {
    expect(isLegacyPlaceholderPhash(placeholder)).toBe(true);
  });

  it('no confunde huellas reales ni buffers de otro tamaño', () => {
    expect(isLegacyPlaceholderPhash(Buffer.from('123456789abcdef1', 'hex'))).toBe(false);
    expect(isLegacyPlaceholderPhash(Buffer.from('123456789abcde', 'hex'))).toBe(false);
  });

  it('R5.2 sigue rechazando un logo real idéntico', () => {
    const real = Buffer.from('a1b2c3d4e5f60718', 'hex');
    const result = evaluateLogoUniqueness(real, [{ id: 'grp-1', logoPhash: real }]);
    expect(result.rejected).toBe(true);
    expect(result.minHammingDistance).toBe(0);
  });
});
