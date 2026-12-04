import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

/**
 * NEXORA protocol: CommitmentRegistry + EscrowManager.
 *
 * Parameters (both required, no defaults, so nothing deploys with a guessed
 * admin):
 *  - admin:       DEFAULT_ADMIN_ROLE + PAUSER_ROLE on both contracts
 *                 (use a multisig on public networks).
 *  - eventOracle: TRIGGER_ROLE on the registry (the NEXORA backend key that
 *                 reports upstream events). It cannot move funds.
 *
 * The deployer binds the EscrowManager to the registry (one-time) and grants
 * the oracle role, so the deployer must equal `admin` for those two calls.
 * scripts/deploy.ts checks this before deploying.
 */
export default buildModule('Nexora', (m) => {
  const admin = m.getParameter<string>('admin');
  const eventOracle = m.getParameter<string>('eventOracle');

  const registry = m.contract('CommitmentRegistry', [admin]);
  const escrow = m.contract('EscrowManager', [admin, registry]);

  m.call(registry, 'bindEscrowManager', [escrow]);
  const triggerRole = m.staticCall(registry, 'TRIGGER_ROLE', []);
  m.call(registry, 'grantRole', [triggerRole, eventOracle]);

  return { registry, escrow };
});
