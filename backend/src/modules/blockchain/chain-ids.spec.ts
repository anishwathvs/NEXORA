import {
  bytes32ToUuid,
  fromBaseUnits,
  toBaseUnits,
  uuidToBytes32,
} from './chain-ids.js';

describe('chain identifier encoding', () => {
  const uuid = '3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b';

  it('round-trips UUIDs through bytes32 like the contracts expect', () => {
    const encoded = uuidToBytes32(uuid);
    expect(encoded).toBe(`0x3f2a1b4c5d6e4f708a9b0c1d2e3f4a5b${'0'.repeat(32)}`);
    expect(encoded).toHaveLength(66);
    expect(bytes32ToUuid(encoded)).toBe(uuid);
    expect(bytes32ToUuid(encoded.toUpperCase().replace('0X', '0x'))).toBe(uuid);
  });

  it('rejects values that are not UUID encodings', () => {
    expect(() => uuidToBytes32('not-a-uuid')).toThrow();
    expect(bytes32ToUuid(`0x${'0'.repeat(64)}`)).toBeNull();
    expect(bytes32ToUuid(`0x${'ab'.repeat(32)}`)).toBeNull(); // right half not zero
    expect(bytes32ToUuid('0x1234')).toBeNull();
  });

  it('converts amounts exactly and refuses lossy conversions', () => {
    expect(toBaseUnits('1500', 6)).toBe(1_500_000_000n);
    expect(toBaseUnits('1500.000000000000000000', 6)).toBe(1_500_000_000n);
    expect(toBaseUnits('0.000001', 6)).toBe(1n);
    expect(() => toBaseUnits('0.0000001', 6)).toThrow(/fractional digits/);
    expect(fromBaseUnits(1_500_000_000n, 6)).toBe('1500');
    expect(fromBaseUnits(1_500_250_000n, 6)).toBe('1500.25');
    expect(fromBaseUnits(1n, 18)).toBe('0.000000000000000001');
  });
});
