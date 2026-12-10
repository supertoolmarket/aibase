import { describe, it, expect, vi } from 'vitest';
import { generateUuidV4 } from '../../src/utils/uuid';

describe('generateUuidV4', () => {
  const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  it('should generate valid RFC 4122 UUID v4 with default crypto', () => {
    const uuid = generateUuidV4();
    expect(uuid).toMatch(UUID_V4_REGEX);
  });

  it('should fallback to Math.random if crypto.randomUUID is not a function', () => {
    const originalCrypto = globalThis.crypto;
    try {
      // @ts-ignore
      delete globalThis.crypto;
      const uuid = generateUuidV4();
      expect(uuid).toMatch(UUID_V4_REGEX);
    } finally {
      // @ts-ignore
      globalThis.crypto = originalCrypto;
    }
  });

  it('should generate unique UUIDs across multiple calls', () => {
    const set = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const id = generateUuidV4();
      expect(set.has(id)).toBe(false);
      set.add(id);
    }
  });
});
