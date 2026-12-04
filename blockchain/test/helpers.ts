import type { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/types';
import type { BaseContract, BigNumberish, Signer } from 'ethers';

/**
 * Off-chain UUID → bytes32, the encoding NEXORA uses for every off-chain
 * reference on-chain: the 16 UUID bytes, left-aligned, zero-padded.
 */
export function uuidToBytes32(uuid: string): string {
  const hex = uuid.replace(/-/g, '').toLowerCase();
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error(`not a UUID: ${uuid}`);
  return `0x${hex}${'0'.repeat(32)}`;
}

export const ids = {
  commitment: uuidToBytes32('5b1d6f0e-3c43-4f7a-9a52-0c2d8f3e1a01'),
  commitment2: uuidToBytes32('5b1d6f0e-3c43-4f7a-9a52-0c2d8f3e1a02'),
  child: uuidToBytes32('5b1d6f0e-3c43-4f7a-9a52-0c2d8f3e1a03'),
  sponsorProject: uuidToBytes32('0a6b2c1d-1111-4e2f-8a3b-000000000001'),
  upstreamProject: uuidToBytes32('0a6b2c1d-1111-4e2f-8a3b-000000000001'),
  downstreamProject: uuidToBytes32('0a6b2c1d-1111-4e2f-8a3b-000000000002'),
  thirdProject: uuidToBytes32('0a6b2c1d-1111-4e2f-8a3b-000000000003'),
  event: uuidToBytes32('9e0f7c2a-2222-4d3e-9b4c-000000000001'),
  migration: uuidToBytes32('7c3e9a1b-3333-4c5d-8e6f-000000000001'),
  otherMigration: uuidToBytes32('7c3e9a1b-3333-4c5d-8e6f-000000000002'),
};

export interface ReleaseApproval {
  commitmentId: BigNumberish;
  milestoneIndex: BigNumberish;
  migrationRef: string;
  recipient: string;
  token: string;
  amount: BigNumberish;
  deadline: BigNumberish;
}

export const RELEASE_APPROVAL_TYPES = {
  ReleaseApproval: [
    { name: 'commitmentId', type: 'uint256' },
    { name: 'milestoneIndex', type: 'uint256' },
    { name: 'migrationRef', type: 'bytes32' },
    { name: 'recipient', type: 'address' },
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};

/** An approver signs a release approval for a given escrow contract. */
export async function signRelease(
  signer: Signer,
  escrow: BaseContract,
  chainId: bigint,
  approval: ReleaseApproval,
): Promise<string> {
  const domain = {
    name: 'NEXORA Escrow',
    version: '2',
    chainId,
    verifyingContract: await escrow.getAddress(),
  };
  return signer.signTypedData(domain, RELEASE_APPROVAL_TYPES, approval);
}

/** Orders signers and their signatures by ascending address, as release() requires. */
export function sortBySigner(entries: { signer: string; signature: string }[]) {
  const sorted = [...entries].sort((a, b) => (BigInt(a.signer) < BigInt(b.signer) ? -1 : 1));
  return { signers: sorted.map((e) => e.signer), signatures: sorted.map((e) => e.signature) };
}

export function sortedSigners(signers: HardhatEthersSigner[]) {
  return [...signers].sort((a, b) => (BigInt(a.address) < BigInt(b.address) ? -1 : 1));
}
