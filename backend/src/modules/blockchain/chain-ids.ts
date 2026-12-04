import { formatUnits, parseUnits } from 'ethers';

/**
 * Identifier and amount encoding shared with the contracts
 * (docs/blockchain-integration.md, "Identifier encoding").
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_BYTES32 = /^0x([0-9a-f]{32})0{32}$/i;

/** UUID → bytes32: the 16 UUID bytes, left-aligned, zero-padded. */
export function uuidToBytes32(uuid: string): string {
  if (!UUID.test(uuid)) throw new Error(`Not a UUID: ${uuid}`);
  return `0x${uuid.replace(/-/g, '').toLowerCase()}${'0'.repeat(32)}`;
}

/** bytes32 → UUID, or null when the value is not a UUID encoding. */
export function bytes32ToUuid(value: string): string | null {
  const match = UUID_BYTES32.exec(value);
  if (!match || /^0+$/.test(match[1])) return null;
  return match[1]
    .toLowerCase()
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/**
 * Human amount (DB Decimal(38,18) as string) → token base units. Throws when
 * the amount has more fractional digits than the token supports.
 */
export function toBaseUnits(amount: string, decimals: number): bigint {
  const [whole, fraction = ''] = amount.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  if (trimmed.length > decimals) {
    throw new Error(
      `${amount} has more than ${decimals} fractional digits for this token`,
    );
  }
  return parseUnits(trimmed ? `${whole}.${trimmed}` : whole, decimals);
}

/** Token base units → human amount string without trailing zeros. */
export function fromBaseUnits(amount: bigint, decimals: number): string {
  const formatted = formatUnits(amount, decimals);
  return formatted.includes('.') ? formatted.replace(/\.?0+$/, '') : formatted;
}

export const lower = (value: string) => value.toLowerCase();
