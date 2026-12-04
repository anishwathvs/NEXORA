import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

/**
 * TEST-ONLY ERC-20 for local networks and Polygon Amoy. The contract itself
 * refuses to deploy on any other chain.
 */
export default buildModule('NexoraMockToken', (m) => {
  const owner = m.getParameter<string>('owner');
  const name = m.getParameter<string>('name', 'NEXORA Test USD');
  const symbol = m.getParameter<string>('symbol', 'tUSD');
  const decimals = m.getParameter<number>('decimals', 6);
  const initialSupply = m.getParameter<bigint>('initialSupply', 1_000_000n * 10n ** 6n);

  const token = m.contract('MockERC20', [name, symbol, decimals, initialSupply, owner]);
  return { token };
});
