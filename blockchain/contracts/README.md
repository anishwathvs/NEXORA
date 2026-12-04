# Contracts

Planned contracts (implemented in a later phase):

| Contract | Purpose |
| --- | --- |
| `CommitmentRegistry.sol` | Records commitments between downstream and upstream projects and the dependency event that activates each one. |
| `EscrowManager.sol` | Holds ERC-20 funds against commitments; releases or refunds them once an execution is approved. |
| `MockERC20.sol` | Test-only ERC-20 token for local and Amoy testing. Never used with real value. |

Solidity tests (`*.t.sol`) live next to the contracts under `contracts/test/`;
TypeScript integration tests live in `../test/`.
