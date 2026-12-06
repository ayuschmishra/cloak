import { describe, expect, it } from 'vitest';
import { decodeKeyEnvelope, encodeKeyEnvelope } from './envelope.js';

describe('encodeKeyEnvelope / decodeKeyEnvelope', () => {
  it('round-trips a plain envelope', () => {
    const encoded = encodeKeyEnvelope({ encoding: 'plain', payload: 'ab'.repeat(32) });
    expect(decodeKeyEnvelope(encoded)).toEqual({
      encoding: 'plain',
      payload: 'ab'.repeat(32),
    });
  });

  it('round-trips a dpapi envelope', () => {
    const encoded = encodeKeyEnvelope({ encoding: 'dpapi', payload: 'QUJD==' });
    expect(decodeKeyEnvelope(encoded)).toEqual({ encoding: 'dpapi', payload: 'QUJD==' });
  });

  it('reads untagged input — the pre-phase-14 shape — as legacy plain', () => {
    const hex = 'ab'.repeat(32);
    expect(decodeKeyEnvelope(hex)).toEqual({ encoding: 'plain', payload: hex });
  });

  it('trims surrounding whitespace before deciding the shape', () => {
    expect(decodeKeyEnvelope(`  ${'ab'.repeat(32)}\n`)).toEqual({
      encoding: 'plain',
      payload: 'ab'.repeat(32),
    });
  });

  it('rejects a tag with no encoding/payload separator', () => {
    expect(decodeKeyEnvelope('CLOAKKEY1:onlyonepart')).toBeNull();
  });

  it('rejects an unknown encoding', () => {
    expect(decodeKeyEnvelope('CLOAKKEY1:rot13:abc')).toBeNull();
  });

  it('rejects an empty payload', () => {
    expect(decodeKeyEnvelope('CLOAKKEY1:plain:')).toBeNull();
    expect(decodeKeyEnvelope('CLOAKKEY1:dpapi:')).toBeNull();
  });
});
