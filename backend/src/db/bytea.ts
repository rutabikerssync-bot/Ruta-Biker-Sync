/**
 * Normaliza valores BYTEA devueltos por PostgreSQL (`pg`), mocks o cadenas hex/base64.
 */
export function parseBytea(raw: unknown): Buffer | null {
  if (!raw) return null;
  if (Buffer.isBuffer(raw)) {
    const asUtf8 = raw.toString('utf8');
    if (asUtf8.startsWith('\\x') && asUtf8.length > 2 && asUtf8.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(asUtf8.slice(2))) {
      return Buffer.from(asUtf8.slice(2), 'hex');
    }
    return raw;
  }
  if (raw instanceof Uint8Array) {
    return Buffer.from(raw);
  }
  if (typeof raw === 'string') {
    if (raw.startsWith('\\x')) {
      const hex = raw.slice(2);
      if (hex.length > 0 && hex.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(hex)) {
        return Buffer.from(hex, 'hex');
      }
    }
    if (raw.length > 0 && raw.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    return Buffer.from(raw, 'binary');
  }
  return null;
}
