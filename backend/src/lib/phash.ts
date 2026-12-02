/**
 * Comparación de huellas perceptuales (pHash/dHash de 64 bits = 8 bytes) de logos de grupo por país
 * (RULES.md R5.2 y BACKEND_LICENSING.md §11).
 */

export const LOGO_PHASH_REJECT_DISTANCE = 7;       // < 8 bits (0..7) de diferencia de 64: rechazo directo
export const LOGO_PHASH_REVIEW_DISTANCE = 12;      // 8..12 bits de diferencia: pasa con marca de revisión manual

/**
 * Huella placeholder que enviaba la app cuando la creación de club todavía no
 * permitía elegir logo. No representa ninguna imagen, así que no debe
 * participar en la unicidad R5.2: si participara, el segundo club del mismo
 * país chocaría siempre con el primero (distancia Hamming 0) y la creación se
 * revertía con 409.
 */
export const LEGACY_PLACEHOLDER_PHASH_HEX = '123456789abcdef0';

export function isLegacyPlaceholderPhash(phash: Buffer): boolean {
  if (phash.length !== 8) return false;
  return phash.equals(Buffer.from(LEGACY_PLACEHOLDER_PHASH_HEX, 'hex'));
}

const POPCOUNT_BYTE = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let v = i;
  let c = 0;
  while (v > 0) {
    v &= v - 1;
    c++;
  }
  POPCOUNT_BYTE[i] = c;
}

export function hammingDistance(a: Buffer, b: Buffer): number {
  if (a.length !== b.length || a.length === 0) {
    throw new Error(`Invalid pHash length: expected equal non-zero lengths, got ${a.length} and ${b.length}`);
  }
  let distance = 0;
  for (let i = 0; i < a.length; i++) {
    distance += POPCOUNT_BYTE[a[i] ^ b[i]];
  }
  return distance;
}

export const computePhashHammingDistance = hammingDistance;

export interface LogoSimilarityCheck {
  rejected: boolean;
  needsManualReview: boolean;
  closestGroupId?: string;
  minHammingDistance: number;
}

export function evaluateLogoUniqueness(
  candidatePhash: Buffer,
  sameCountryGroups: Array<{ id: string; logoPhash: Buffer }>
): LogoSimilarityCheck {
  let minDistance = Number.POSITIVE_INFINITY;
  let closestGroupId: string | undefined;

  for (const existing of sameCountryGroups) {
    if (existing.logoPhash.length !== candidatePhash.length) continue;
    const dist = hammingDistance(candidatePhash, existing.logoPhash);
    if (dist < minDistance) {
      minDistance = dist;
      closestGroupId = existing.id;
    }
  }

  if (minDistance <= LOGO_PHASH_REJECT_DISTANCE) {
    return {
      rejected: true,
      needsManualReview: false,
      closestGroupId,
      minHammingDistance: minDistance
    };
  }

  if (minDistance <= LOGO_PHASH_REVIEW_DISTANCE) {
    return {
      rejected: false,
      needsManualReview: true,
      closestGroupId,
      minHammingDistance: minDistance
    };
  }

  return {
    rejected: false,
    needsManualReview: false,
    closestGroupId,
    minHammingDistance: minDistance
  };
}
