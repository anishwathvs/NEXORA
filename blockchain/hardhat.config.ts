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
 * - `localhost`: a local `hardhat node` (chain id 31337).
 *
 * Deploy with `scripts/deploy.ts`, which checks the network and configuration
 * before anything is sent. `npm run explorer-verify:amoy` then publishes the
 * deployed contracts' source on PolygonScan.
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
  // Source-code verification on PolygonScan (Etherscan API v2: one key for
  // every Etherscan-family explorer, Amoy included). The key is a
  // configuration variable like the deployer key: read from the Hardhat
  // keystore or the environment, only when `verify` actually runs.
  verify: {
    etherscan: {
      apiKey: configVariable('ETHERSCAN_API_KEY'),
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
    // `npm run node` (hardhat node) on this machine.
    localhost: {
      type: 'http',
      chainType: 'l1',
      chainId: 31337,
      url: 'http://127.0.0.1:8545',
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
