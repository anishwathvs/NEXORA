import 'dotenv/config';
import hardhatToolboxMochaEthersPlugin from '@nomicfoundation/hardhat-toolbox-mocha-ethers';
import { configVariable, defineConfig } from 'hardhat/config';

/**
 * Hardhat 3 configuration for NEXORA.
 *
 * - `hardhatMainnet` / `hardhatOp`: in-process simulated networks used by tests.
 * - `amoy`: Polygon Amoy testnet (chain id 80002). Its RPC URL and deployer key
 *   are configuration variables, resolved lazily (only when the network is
 *   actually used), from the Hardhat keystore or the environment.
 *   Nothing is deployed in this phase.
 */
export default defineConfig({
  plugins: [hardhatToolboxMochaEthersPlugin],
  solidity: {
    profiles: {
      default: {
        version: '0.8.28',
      },
      production: {
        version: '0.8.28',
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
        },
      },
    },
  },
  networks: {
    hardhatMainnet: {
      type: 'edr-simulated',
      chainType: 'l1',
    },
    hardhatOp: {
      type: 'edr-simulated',
      chainType: 'op',
    },
    amoy: {
      type: 'http',
      chainType: 'l1',
      chainId: 80002,
      url: configVariable('POLYGON_AMOY_RPC_URL'),
      accounts: [configVariable('AMOY_DEPLOYER_PRIVATE_KEY')],
    },
  },
});
