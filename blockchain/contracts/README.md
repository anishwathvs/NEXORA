# Contracts

| Contract | Purpose |
| --- | --- |
| `CommitmentRegistry.sol` | Commitments: owner (sponsor wallet), linked project ids and off-chain record id, token, recipient, amount, approver set and quorum, settlement window, and lifecycle (Registered → Active → Triggered → Executed / Cancelled / Expired). Optional parent commitment for on-chain chain reactions. |
| `EscrowManager.sol` | ERC-20 escrow per commitment. Owner deposits; release of the full amount to the registered recipient with an EIP-712 approver quorum; refunds after cancellation or expiry. Tracks deposited / released / refunded. |
| `MockERC20.sol` | Test-only ERC-20 with configurable decimals and initial supply; owner-only bounded minting. Refuses to deploy outside chains 31337, 1337 and 80002. |
| `interfaces/ICommitmentRegistry.sol` | Registry interface and shared `Commitment` struct / `Status` enum. |

Security measures:
- OpenZeppelin `AccessControl` (admin, pauser, trigger roles); `Pausable` on
  both contracts, where only the admin can unpause.
- `ReentrancyGuard` on every escrow entry point; `SafeERC20` transfers.
- Checks-effects-interactions; balance-delta checks on deposits.
- `SignatureChecker` (ECDSA with malleability checks, ERC-1271) for approvals.
- Strictly ascending signers, so no approver is counted twice.
- Custom errors and full input validation.
- The registry accepts execution only from the EscrowManager, which is bound
  exactly once.

`contracts/test/` holds Solidity tests (`*.t.sol`) and test-only helpers
(`helpers/`): a reentrant token, a fee-on-transfer token and an ERC-1271
wallet. None of them is deployed by the Ignition modules.
