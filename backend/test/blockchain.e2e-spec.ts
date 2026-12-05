import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MaxUint256,
  TypedDataEncoder,
  type Contract,
  type HDNodeWallet,
  type Log,
} from 'ethers';
import type { App } from 'supertest/types.js';
import type { ChainClientService as ChainClient } from '../src/modules/blockchain/chain-client.service.js';
import type { ChainListenerService as Listener } from '../src/modules/blockchain/chain-listener.service.js';
import type { ChainRelayerService as Relayer } from '../src/modules/blockchain/chain-relayer.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { FakeGithubService, TestUser } from './helpers.js';
import {
  account,
  as,
  deployNexora,
  startHardhatNode,
  type Deployment,
  type LocalChain,
} from './chain-helpers.js';

/**
 * Phase 5 acceptance tests: the backend against a real Hardhat node running
 * the real contracts (deployed from blockchain/artifacts). Every database
 * change below comes from a contract log read by the listener, or from a
 * transaction the relayer actually sent; nothing is mocked on the chain side.
 *
 *   core ← app ← leaf          C1: core sponsors app's migration (oracle trigger)
 *                              C2: app sponsors leaf's migration, on-chain child
 *                                  of C1 (chain reaction via triggerByParent)
 *                              C3: cancelled and refunded
 *
 * Finality is 2 confirmations: a log in the latest block is not yet final.
 */
const hasTestDatabase = Boolean(process.env.TEST_DATABASE_URL);
const PORT = 8547;
const USDC = (n: number) => BigInt(n) * 10n ** 6n;

describe.skipIf(!hasTestDatabase)(
  'Blockchain integration against a local Hardhat node (e2e)',
  () => {
    let chain: LocalChain;
    let d: Deployment;
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let github: FakeGithubService;
    let client: ChainClient;
    let listener: Listener;
    let relayer: Relayer;
    let h: typeof import('./helpers.js');
    let wallets: Record<
      | 'admin'
      | 'oracle'
      | 'relayer'
      | 'alice'
      | 'erin'
      | 'bob'
      | 'carol'
      | 'dave',
      HDNodeWallet
    >;
    let alice: TestUser,
      erin: TestUser,
      bob: TestUser,
      carol: TestUser,
      dave: TestUser;
    const ids: Record<string, string> = {};
    const onchain: Record<string, bigint> = {};

    /** Mines `blocks` so earlier transactions become final, then runs the listener. */
    const settle = async (blocks = 1) => {
      await chain.mine(blocks);
      return listener.poll();
    };
    const commitment = (id: string) =>
      prisma.client.commitment.findUniqueOrThrow({ where: { id } });
    const send = async (contract: Contract, fn: string, ...args: unknown[]) => {
      const tx = await contract.getFunction(fn)(...args);
      return (await tx.wait())!;
    };
    const registerParams = async (user: TestUser, commitmentId: string) => {
      const res = await h
        .api(app, user)
        .get(`/chain/commitments/${commitmentId}/registration`)
        .expect(200);
      expect(res.body.blockers).toEqual([]);
      return res.body.params as Record<string, unknown>;
    };

    beforeAll(async () => {
      chain = await startHardhatNode(PORT);
      const p = chain.provider;
      wallets = {
        admin: account(0, p),
        oracle: account(1, p),
        relayer: account(2, p),
        alice: account(3, p),
        erin: account(4, p),
        bob: account(5, p),
        carol: account(6, p),
        dave: account(7, p),
      };
      d = await deployNexora(chain, wallets.admin, wallets.oracle.address);
      Object.assign(process.env, {
        BLOCKCHAIN_ENABLED: 'true',
        CHAIN_ID: '31337',
        CHAIN_RPC_URL: chain.url,
        COMMITMENT_REGISTRY_ADDRESS: await d.registry.getAddress(),
        ESCROW_MANAGER_ADDRESS: await d.escrow.getAddress(),
        TEST_TOKEN_ADDRESS: await d.token.getAddress(),
        CHAIN_START_BLOCK: String(d.deploymentBlock),
        CHAIN_FINALITY: '2',
        CHAIN_POLL_INTERVAL_MS: '0',
        ORACLE_PRIVATE_KEY: wallets.oracle.privateKey,
        RELAYER_PRIVATE_KEY: wallets.relayer.privateKey,
        FAUCET_PRIVATE_KEY: wallets.admin.privateKey,
        FAUCET_AMOUNT: '5000',
      });
      // Configuration is validated when AppModule is imported: import it now.
      h = await import('./helpers.js');
      ({ app, prisma, github } = await h.createTestApp());
      await h.resetDatabase(prisma);
      const { ChainClientService } =
        await import('../src/modules/blockchain/chain-client.service.js');
      const { ChainListenerService } =
        await import('../src/modules/blockchain/chain-listener.service.js');
      const { ChainRelayerService } =
        await import('../src/modules/blockchain/chain-relayer.service.js');
      client = app.get(ChainClientService);
      listener = app.get(ChainListenerService);
      relayer = app.get(ChainRelayerService);
      [alice, erin, bob, carol, dave] = await Promise.all(
        (['alice', 'erin', 'bob', 'carol', 'dave'] as const).map((n) =>
          h.signIn(app, wallets[n] as never),
        ),
      );
    }, 120_000);

    afterAll(async () => {
      await app?.close();
      await chain?.stop();
    });

    describe('network identity and contract checks', () => {
      const variant = (overrides: Record<string, unknown>) => {
        const settings = { ...client.settings, ...overrides };
        const config = { get: () => settings } as unknown as ConfigService<
          never,
          true
        >;
        return new (
          client.constructor as new (c: unknown, p: unknown) => ChainClient
        )(config, prisma);
      };

      it('verifies chain id, bytecode and bindings, and records the deployment', async () => {
        const health = await client.verify();
        expect(health).toMatchObject({
          healthy: true,
          rpcChainId: 31337,
          problems: [],
        });
        expect(health.signers.oracle).toBe(
          wallets.oracle.address.toLowerCase(),
        );
        const recorded = await prisma.client.contractDeployment.findMany({
          orderBy: { name: 'asc' },
        });
        expect(recorded.map((r) => [r.name, r.address])).toEqual([
          ['CommitmentRegistry', (await d.registry.getAddress()).toLowerCase()],
          ['EscrowManager', (await d.escrow.getAddress()).toLowerCase()],
          ['MockERC20', (await d.token.getAddress()).toLowerCase()],
        ]);
        const config = await h.api(app).get('/chain/config').expect(200);
        expect(config.body).toMatchObject({
          enabled: true,
          chainId: 31337,
          faucet: { available: true },
        });
        // The advertised signing domain is the contract's own (v2).
        const domain = await d.escrow.getFunction('eip712Domain')();
        expect(config.body.eip712).toEqual({
          name: domain.name,
          version: domain.version,
          chainId: Number(domain.chainId),
          verifyingContract: domain.verifyingContract.toLowerCase(),
        });
        expect(config.body.eip712.version).toBe('2');
        expect(JSON.stringify(config.body)).not.toContain(
          wallets.relayer.privateKey.slice(2),
        );
      });

      it('refuses a wrong chain id', async () => {
        const health = await variant({ chainId: 80002 }).verify();
        expect(health.healthy).toBe(false);
        expect(health.problems[0]).toMatch(
          /serves chain id 31337, expected CHAIN_ID 80002/,
        );
      });

      it('refuses addresses without code, swapped contracts and keys with excess rights', async () => {
        const eoa = await variant({
          registryAddress: wallets.dave.address.toLowerCase(),
        }).verify();
        expect(eoa.problems).toEqual([
          expect.stringMatching(/No contract code for CommitmentRegistry/),
        ]);
        const swapped = await variant({
          registryAddress: client.escrowAddress,
          escrowAddress: client.registryAddress,
        }).verify();
        expect(swapped.healthy).toBe(false);
        const adminAsOracle = await variant({
          oraclePrivateKey: wallets.admin.privateKey,
        }).verify();
        expect(adminAsOracle.problems.join()).toMatch(
          /does not hold TRIGGER_ROLE|admin role/,
        );
        const adminAsRelayer = await variant({
          relayerPrivateKey: wallets.admin.privateKey,
        }).verify();
        expect(adminAsRelayer.problems.join()).toMatch(/must hold no roles/);
      });
    });

    describe('test-token faucet', () => {
      it('mints to the caller once per cooldown and tracks the transaction to finality', async () => {
        for (const user of [alice, bob]) {
          const res = await h.api(app, user).post('/chain/faucet').expect(202);
          expect(res.body).toMatchObject({
            status: 'SUBMITTED',
            to: user.address,
            amount: '5000',
          });
        }
        await h.api(app, alice).post('/chain/faucet').expect(429);
        expect(
          await d.token.getFunction('balanceOf')(wallets.alice.address),
        ).toBe(USDC(5000));
        // Not final yet (latest block), then final after one more block.
        await relayer.reconcile();
        expect(
          await prisma.client.chainTransaction.count({
            where: { kind: 'FAUCET', status: 'CONFIRMED' },
          }),
        ).toBe(1);
        await chain.mine(1);
        await relayer.reconcile();
        expect(
          await prisma.client.chainTransaction.count({
            where: { kind: 'FAUCET', status: 'CONFIRMED' },
          }),
        ).toBe(2);
      });
    });

    describe('projects and commitments', () => {
      it('sets up core ← app ← leaf with three commitments', async () => {
        const project = async (user: TestUser, repo: string, payout: string) =>
          (
            await h
              .api(app, user)
              .post('/projects', {
                repositoryUrl: `https://github.com/nexora-test/${repo}`,
                name: repo,
                payoutAddress: payout,
              })
              .expect(201)
          ).body.id as string;
        ids.core = await project(alice, 'core', alice.address);
        ids.app = await project(bob, 'app', bob.address);
        ids.leaf = await project(carol, 'leaf', carol.address);
        await h
          .api(app, alice)
          .post(`/projects/${ids.core}/maintainers`, {
            walletAddress: erin.address,
          })
          .expect(201);
        await h
          .api(app, bob)
          .post('/dependencies', {
            upstreamProjectId: ids.core,
            downstreamProjectId: ids.app,
          })
          .expect(201);
        await h
          .api(app, carol)
          .post('/dependencies', {
            upstreamProjectId: ids.app,
            downstreamProjectId: ids.leaf,
          })
          .expect(201);

        const token = (await d.token.getAddress()).toLowerCase();
        const create = async (user: TestUser, body: Record<string, unknown>) =>
          (await h.api(app, user).post('/commitments', body).expect(201)).body
            .id as string;
        ids.c1 = await create(alice, {
          title: 'Fund app migration to core v2',
          sponsorProjectId: ids.core,
          upstreamProjectId: ids.core,
          downstreamProjectId: ids.app,
          trigger: { eventType: 'BREAKING_CHANGE' },
          conditions: {
            minSeverity: 'HIGH',
            requireMajorVersionBump: true,
            requiredApprovals: 2,
            deadlineDays: 30,
          },
          action: { amount: '1500', tokenSymbol: 'tUSD', tokenAddress: token },
        });
        ids.c2 = await create(bob, {
          title: 'Fund leaf after app migrates',
          sponsorProjectId: ids.app,
          upstreamProjectId: ids.app,
          downstreamProjectId: ids.leaf,
          trigger: { eventType: 'MIGRATION_COMPLETED' },
          conditions: { requiredApprovals: 1, deadlineDays: 14 },
          action: { amount: '100.5', tokenSymbol: 'tUSD', tokenAddress: token },
        });
        ids.c3 = await create(alice, {
          title: 'Commitment that will be cancelled',
          sponsorProjectId: ids.core,
          upstreamProjectId: ids.core,
          downstreamProjectId: ids.app,
          trigger: { eventType: 'DEPRECATION' },
          conditions: { requiredApprovals: 1, deadlineDays: 7 },
          action: { amount: '10', tokenSymbol: 'tUSD', tokenAddress: token },
        });
      });
    });

    describe('registration verification', () => {
      it('links only a registration whose terms and owner match, once final', async () => {
        const params = await registerParams(alice, ids.c1);
        expect(params).toMatchObject({
          amount: USDC(1500).toString(),
          recipient: bob.address,
          requiredApprovals: 2,
          settlementWindow: String(30 * 86400),
          approvers: [alice.address, erin.address].sort(),
          parentId: '0',
        });
        // Squatter: same terms, but dave does not maintain the sponsor project.
        await send(as(d.registry, wallets.dave), 'register', params);
        // The real one.
        const receipt = await send(
          as(d.registry, wallets.alice),
          'register',
          params,
        );

        // The latest block is not final: nothing may be linked yet.
        await listener.poll();
        expect((await commitment(ids.c1)).onchainId).toBeNull();
        const pending = await prisma.client.processedLog.count({
          where: { txHash: receipt.hash.toLowerCase() },
        });
        expect(pending).toBe(0);

        await settle();
        const c1 = await commitment(ids.c1);
        expect(c1).toMatchObject({
          onchainChainId: 31337,
          onchainId: 2n,
          onchainOwner: alice.address,
          onchainStatus: 'REGISTERED',
          onchainAmount: USDC(1500).toString(),
          onchainApprovers: [alice.address, erin.address].sort(),
          onchainRegisteredTxHash: receipt.hash.toLowerCase(),
        });
        onchain.c1 = c1.onchainId!;

        // Another sponsor maintainer registers different terms afterwards:
        // a mismatch, and the link cannot be taken over anyway.
        await send(as(d.registry, wallets.erin), 'register', {
          ...params,
          amount: USDC(1),
        });
        await settle();
        expect((await commitment(ids.c1)).onchainId).toBe(onchain.c1);
        const rejected = await prisma.client.processedLog.findMany({
          where: { eventName: 'CommitmentRegistered', outcome: 'REJECTED' },
          orderBy: { blockNumber: 'asc' },
        });
        expect(rejected.map((r) => r.detail)).toEqual([
          expect.stringMatching(
            /Owner 0x[0-9a-f]{40} is not a maintainer of the sponsor project/,
          ),
          expect.stringMatching(
            /already linked to on-chain id 2.*amount 1000000 does not match 1500000000 base units/,
          ),
        ]);
        const audit = await prisma.client.auditLog.findMany({
          where: {
            entityId: ids.c1,
            action: { startsWith: 'commitment.onchain' },
          },
          orderBy: { createdAt: 'asc' },
        });
        expect(audit.map((a) => a.action)).toEqual([
          'commitment.onchain_registration_rejected',
          'commitment.onchain_linked',
          'commitment.onchain_registration_rejected',
        ]);

        // Linked terms are frozen off-chain.
        await h
          .api(app, alice)
          .patch(`/commitments/${ids.c1}`, { title: 'Changed' })
          .expect(409);
      });

      it('reconciles on-chain activation into the off-chain lifecycle', async () => {
        expect((await commitment(ids.c1)).status).toBe('DRAFT');
        await send(as(d.registry, wallets.alice), 'activate', onchain.c1);
        await settle();
        expect(await commitment(ids.c1)).toMatchObject({
          status: 'ACTIVE',
          onchainStatus: 'ACTIVE',
        });
      });
    });

    describe('escrow deposits', () => {
      it('confirms API-recorded deposits, records unrecorded ones and fails bogus records', async () => {
        const escrowAddress = await d.escrow.getAddress();
        const approve = await send(
          as(d.token, wallets.alice),
          'approve',
          escrowAddress,
          MaxUint256,
        );
        const first = await send(
          as(d.escrow, wallets.alice),
          'deposit',
          onchain.c1,
          USDC(1000),
        );
        // The sponsor reports the first deposit and a bogus one (the approve tx).
        const recorded = await h
          .api(app, alice)
          .post('/escrow/deposits', {
            commitmentId: ids.c1,
            amount: '1000',
            txHash: first.hash,
            fromAddress: alice.address,
          })
          .expect(201);
        await h
          .api(app, alice)
          .post('/escrow/deposits', {
            commitmentId: ids.c1,
            amount: '500',
            txHash: approve.hash,
            fromAddress: alice.address,
          })
          .expect(201);
        expect(recorded.body.status).toBe('PENDING_CONFIRMATION');
        // Not final: funding unchanged.
        await listener.poll();
        expect((await commitment(ids.c1)).fundingStatus).toBe('UNFUNDED');

        const second = await send(
          as(d.escrow, wallets.alice),
          'deposit',
          onchain.c1,
          USDC(500),
        );
        await settle();
        const records = await prisma.client.escrowRecord.findMany({
          where: { commitmentId: ids.c1 },
          orderBy: { createdAt: 'asc' },
        });
        expect(
          records.map((r) => [
            r.id === recorded.body.id,
            r.status,
            r.amount.toString(),
            r.txHash,
          ]),
        ).toEqual([
          [true, 'CONFIRMED', '1000', first.hash.toLowerCase()],
          [false, 'FAILED', '500', approve.hash.toLowerCase()],
          [false, 'CONFIRMED', '500', second.hash.toLowerCase()],
        ]);
        expect(await commitment(ids.c1)).toMatchObject({
          fundingStatus: 'FUNDED',
        });
        expect((await commitment(ids.c1)).fundedAmount.toString()).toBe('1500');
        const funded = await prisma.client.processedLog.findFirst({
          where: { eventName: 'EscrowFunded' },
        });
        expect(funded?.detail).toMatch(/^Consistent/);
      });
    });

    describe('log verification and duplicates', () => {
      it('never applies a log twice, even after a full re-scan', async () => {
        const before = {
          logs: await prisma.client.processedLog.count(),
          escrow: await prisma.client.escrowRecord.count(),
          audit: await prisma.client.auditLog.count(),
        };
        // Forget the cursor: the next pass re-reads every log from CHAIN_START_BLOCK.
        await prisma.client.chainSyncState.delete({
          where: { key: listener.cursorKey },
        });
        const rescan = await listener.poll();
        expect(rescan).toMatchObject({ applied: 0, rejected: 0, ignored: 0 });
        expect(rescan!.duplicates).toBe(before.logs);
        expect(await prisma.client.processedLog.count()).toBe(before.logs);
        expect(await prisma.client.escrowRecord.count()).toBe(before.escrow);
        expect(await prisma.client.auditLog.count()).toBe(before.audit);
      });

      it('rejects logs from other contracts, ignores unfinal ones and replays as duplicates', async () => {
        const transfer = await send(
          as(d.token, wallets.alice),
          'transfer',
          wallets.bob.address,
          1n,
        );
        const tokenLog = transfer.logs[0] as Log;
        const safe = await client.safeBlockNumber();
        expect(await listener.processLog(tokenLog, safe)).toBe('NOT_FINAL');
        await chain.mine(1);
        expect(
          await listener.processLog(tokenLog, await client.safeBlockNumber()),
        ).toBe('REJECTED');
        expect(
          await prisma.client.processedLog.findFirst({
            where: { txHash: transfer.hash.toLowerCase() },
          }),
        ).toMatchObject({
          outcome: 'REJECTED',
          detail: expect.stringMatching(/unexpected contract/),
        });
        expect(
          await listener.processLog(tokenLog, await client.safeBlockNumber()),
        ).toBe('DUPLICATE');
      });
    });

    describe('child commitment registered against the parent', () => {
      it('links C2 with C1 as its on-chain parent and funds it', async () => {
        await h
          .api(app, bob)
          .post(`/commitments/${ids.c2}/activate`)
          .expect(200);
        const params = await registerParams(bob, ids.c2);
        expect(params).toMatchObject({
          parentId: onchain.c1.toString(),
          amount: '100500000',
          approvers: [bob.address],
        });
        await send(as(d.registry, wallets.bob), 'register', params);
        await settle();
        onchain.c2 = (await commitment(ids.c2)).onchainId!;
        expect(onchain.c2).toBeGreaterThan(onchain.c1);
        expect((await commitment(ids.c2)).onchainParentId).toBe(onchain.c1);
        await send(as(d.registry, wallets.bob), 'activate', onchain.c2);
        await send(
          as(d.token, wallets.bob),
          'approve',
          await d.escrow.getAddress(),
          MaxUint256,
        );
        await send(
          as(d.escrow, wallets.bob),
          'deposit',
          onchain.c2,
          100_500_000n,
        );
        await settle();
        expect(await commitment(ids.c2)).toMatchObject({
          onchainStatus: 'ACTIVE',
          status: 'ACTIVE',
          fundingStatus: 'FUNDED',
        });
      });
    });

    describe('event oracle', () => {
      it('verifies event facts against GitHub before anything moves on-chain', async () => {
        const { EventVerificationService } =
          await import('../src/modules/blockchain/event-verification.service.js');
        const verifier = app.get(EventVerificationService);
        github.releases.set('nexora-test/core@v2.0.0', {
          tagName: 'v2.0.0',
          draft: false,
          prerelease: false,
          publishedAt: null,
          htmlUrl: 'h',
        });
        github.releases.set('nexora-test/core@v1.4.2', {
          tagName: 'v1.4.2',
          draft: false,
          prerelease: false,
          publishedAt: null,
          htmlUrl: 'h',
        });
        github.advisories.set('nexora-test/core#ghsa-2xr9-cxqx-mmw6', {
          ghsaId: 'GHSA-2xr9-cxqx-mmw6',
          state: 'published',
          severity: 'medium',
          publishedAt: null,
          htmlUrl: 'h',
        });
        const register = async (body: Record<string, unknown>) =>
          (
            await h
              .api(app, alice)
              .post('/events', { projectId: ids.core, ...body })
              .expect(201)
          ).body.id as string;
        const manual = await register({
          type: 'RELEASE',
          severity: 'LOW',
          title: 'manual note',
          source: 'MANUAL',
        });
        const wrongRepo = await register({
          type: 'RELEASE',
          severity: 'LOW',
          title: 'claims a release elsewhere',
          source: 'GITHUB',
          sourceUrl: 'https://github.com/someone/else/releases/tag/v2.0.0',
        });
        const overstated = await register({
          type: 'SECURITY_ADVISORY',
          severity: 'CRITICAL',
          title: 'overstated advisory',
          source: 'GITHUB',
          sourceUrl:
            'https://github.com/nexora-test/core/security/advisories/GHSA-2xr9-cxqx-mmw6',
        });
        const missingTag = await register({
          type: 'RELEASE',
          severity: 'LOW',
          title: 'unknown tag',
          source: 'GITHUB',
          version: '9.9.9',
          sourceUrl: 'https://github.com/nexora-test/core/releases/tag/v9.9.9',
        });
        expect(await verifier.ensureVerified(manual)).toMatchObject({
          status: 'UNVERIFIED',
        });
        expect(await verifier.ensureVerified(wrongRepo)).toMatchObject({
          status: 'FAILED',
          detail: expect.stringMatching(/not the project repository/),
        });
        expect(await verifier.ensureVerified(overstated)).toMatchObject({
          status: 'FAILED',
          detail: expect.stringMatching(/overstates/),
        });
        expect(await verifier.ensureVerified(missingTag)).toMatchObject({
          status: 'FAILED',
          detail: expect.stringMatching(/no release v9.9.9/),
        });
      });

      it('triggers C1 on-chain only after its GitHub event is verified', async () => {
        const event = await h
          .api(app, alice)
          .post('/events', {
            projectId: ids.core,
            type: 'BREAKING_CHANGE',
            severity: 'HIGH',
            title: 'core v2.0.0 removes the legacy API',
            version: '2.0.0',
            previousVersion: '1.4.2',
            source: 'GITHUB',
            sourceUrl:
              'https://github.com/nexora-test/core/releases/tag/v2.0.0',
            process: true,
          })
          .expect(201);
        ids.event = event.body.id;
        expect(event.body.impactSummary.triggeredCommitmentIds).toEqual([
          ids.c1,
        ]);

        const tick = await relayer.tick();
        const action = tick!.actions.find((a) => a.commitmentId === ids.c1)!;
        expect(action).toMatchObject({
          action: 'trigger',
          txHash: expect.stringMatching(/^0x/),
        });
        expect(
          await prisma.client.event.findUniqueOrThrow({
            where: { id: ids.event },
          }),
        ).toMatchObject({
          verificationStatus: 'VERIFIED',
        });
        // A second pass does not send another trigger while the first is in flight.
        const again = await relayer.tick();
        expect(again!.actions.filter((a) => a.txHash)).toEqual([]);

        await settle();
        const c1 = await commitment(ids.c1);
        expect(c1.onchainStatus).toBe('TRIGGERED');
        expect(c1.settlementExpiresAt).not.toBeNull();
        expect(c1.deadlineAt?.getTime()).toBe(
          c1.settlementExpiresAt?.getTime(),
        );
        const chainC1 = await d.registry.getFunction('getCommitment')(
          onchain.c1,
        );
        expect(BigInt(chainC1.expiresAt) * 1000n).toBe(
          BigInt(c1.settlementExpiresAt!.getTime()),
        );
        expect(chainC1.triggerRef).toBe(
          `0x${ids.event.replace(/-/g, '')}${'0'.repeat(32)}`,
        );
        const triggered = await prisma.client.processedLog.findFirst({
          where: { eventName: 'CommitmentTriggered' },
        });
        expect(triggered?.detail).toMatch(/by Oracle/);
        await relayer.tick();
        expect(
          await prisma.client.chainTransaction.findFirst({
            where: { kind: 'TRIGGER' },
          }),
        ).toMatchObject({
          status: 'CONFIRMED',
          commitmentId: ids.c1,
          eventId: ids.event,
        });
      });
    });

    describe('signed approvals and release', () => {
      it('requires an EIP-712 signature from a registered approver wallet', async () => {
        github.pulls.set('nexora-test/app#42', {
          title: 'Migrate to core v2',
          state: 'closed',
          merged: true,
          mergedAt: null,
          headSha: 'abc',
          author: 'bob',
          htmlUrl: 'https://github.com/nexora-test/app/pull/42',
          baseRef: 'main',
          additions: 1,
          deletions: 1,
          changedFiles: 1,
          reviews: null,
        });
        ids.pr = (
          await h
            .api(app, bob)
            .post(`/commitments/${ids.c1}/migrations`, {
              prUrl: 'https://github.com/nexora-test/app/pull/42',
            })
            .expect(201)
        ).body.id;
        const eligibility = await h
          .api(app, alice)
          .get(`/migrations/${ids.pr}/approvals/eligibility`)
          .expect(200);
        expect(eligibility.body).toMatchObject({
          canReview: true,
          requiresReleaseSignature: true,
        });

        await h
          .api(app, alice)
          .post(`/migrations/${ids.pr}/approvals`, { decision: 'APPROVE' })
          .expect(400);
        const typed = (
          await h
            .api(app, alice)
            .get(`/chain/migrations/${ids.pr}/release-approval`)
            .expect(200)
        ).body;
        expect(typed.isRegisteredApprover).toBe(true);
        expect(typed.typedData.domain.version).toBe('2');
        expect(typed.typedData.message).toMatchObject({
          commitmentId: onchain.c1.toString(),
          milestoneIndex: '0',
          recipient: bob.address,
          amount: USDC(1500).toString(),
        });
        // The digest the backend asks wallets to sign is the contract's own.
        const m = typed.typedData.message;
        expect(
          TypedDataEncoder.hash(
            typed.typedData.domain,
            typed.typedData.types,
            m,
          ),
        ).toBe(
          await d.escrow.getFunction('releaseApprovalDigest')(
            m.commitmentId,
            m.milestoneIndex,
            m.migrationRef,
            m.recipient,
            m.token,
            m.amount,
            m.deadline,
          ),
        );
        const sign = (w: HDNodeWallet) =>
          w.signTypedData(typed.typedData.domain, typed.typedData.types, m);

        // Someone else's signature, or a signature over other terms, is refused.
        await h
          .api(app, alice)
          .post(`/migrations/${ids.pr}/approvals`, {
            decision: 'APPROVE',
            releaseSignature: await sign(wallets.erin),
          })
          .expect(400);
        const tampered = await wallets.alice.signTypedData(
          typed.typedData.domain,
          typed.typedData.types,
          { ...m, amount: '1' },
        );
        await h
          .api(app, alice)
          .post(`/migrations/${ids.pr}/approvals`, {
            decision: 'APPROVE',
            releaseSignature: tampered,
          })
          .expect(400);
        expect(
          await prisma.client.approval.count({
            where: { migrationPrId: ids.pr },
          }),
        ).toBe(0);

        await h
          .api(app, alice)
          .post(`/migrations/${ids.pr}/approvals`, {
            decision: 'APPROVE',
            releaseSignature: await sign(wallets.alice),
          })
          .expect(201);
        expect((await commitment(ids.c1)).status).toBe('MIGRATION_SUBMITTED');
        const approved = await h
          .api(app, erin)
          .post(`/migrations/${ids.pr}/approvals`, {
            decision: 'APPROVE',
            releaseSignature: await sign(wallets.erin),
          })
          .expect(201);
        expect(approved.body.execution).toMatchObject({ status: 'PENDING' });
        ids.execution = approved.body.execution.id;
        expect((await commitment(ids.c1)).status).toBe('APPROVED');
      });

      it('relays the release, confirms the payment from the chain and starts the chain reaction', async () => {
        const pkg = (
          await h
            .api(app, carol)
            .get(`/chain/executions/${ids.execution}/release-package`)
            .expect(200)
        ).body;
        expect(pkg).toMatchObject({ ready: true, blockers: [] });
        const signers = pkg.call.args.signers as string[];
        expect(
          [...signers].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)),
        ).toEqual(signers);

        const bobBefore = (await d.token.getFunction('balanceOf')(
          wallets.bob.address,
        )) as bigint;
        const tick = await relayer.tick();
        const release = tick!.actions.find((a) => a.action === 'release')!;
        expect(release.txHash).toMatch(/^0x/);
        expect(
          await prisma.client.execution.findUniqueOrThrow({
            where: { id: ids.execution },
          }),
        ).toMatchObject({
          status: 'SUBMITTED',
          txHash: release.txHash,
        });
        expect((await commitment(ids.c1)).status).toBe('EXECUTING');

        await settle();
        const execution = await prisma.client.execution.findUniqueOrThrow({
          where: { id: ids.execution },
        });
        expect(execution).toMatchObject({
          status: 'CONFIRMED',
          txHash: release.txHash,
        });
        expect(await commitment(ids.c1)).toMatchObject({
          status: 'EXECUTED',
          onchainStatus: 'EXECUTED',
          fundingStatus: 'RELEASED',
        });
        expect(
          (await d.token.getFunction('balanceOf')(wallets.bob.address)) -
            bobBefore,
        ).toBe(USDC(1500));
        expect(
          await prisma.client.escrowRecord.findFirst({
            where: { commitmentId: ids.c1, type: 'RELEASE' },
          }),
        ).toMatchObject({
          status: 'CONFIRMED',
          toAddress: bob.address,
          txHash: release.txHash,
        });

        // Chain Reaction Engine: app's completed migration triggers C2 off-chain.
        const c2 = await commitment(ids.c2);
        expect(c2.status).toBe('TRIGGERED');
        expect(c2.onchainStatus).toBe('ACTIVE');
      });

      it('triggers the child on-chain through triggerByParent, once', async () => {
        const tick = await relayer.tick();
        const action = tick!.actions.find((a) => a.commitmentId === ids.c2)!;
        expect(action).toMatchObject({
          action: 'triggerByParent',
          txHash: expect.stringMatching(/^0x/),
        });
        const reactionEvent = await prisma.client.event.findFirstOrThrow({
          where: { source: 'CHAIN_REACTION' },
        });
        expect(reactionEvent).toMatchObject({
          projectId: ids.app,
          verificationStatus: 'VERIFIED',
        });

        await settle();
        const c2 = await commitment(ids.c2);
        expect(c2).toMatchObject({
          status: 'TRIGGERED',
          onchainStatus: 'TRIGGERED',
        });
        const chainC2 = await d.registry.getFunction('getCommitment')(
          onchain.c2,
        );
        expect(chainC2.triggerRef).toBe(
          `0x${ids.pr.replace(/-/g, '')}${'0'.repeat(32)}`,
        );
        const log = await prisma.client.processedLog.findFirst({
          where: { eventName: 'CommitmentTriggered', commitmentId: ids.c2 },
        });
        expect(log?.detail).toMatch(/by ParentExecuted/);
        // No duplicate execution: nothing left to send for C1 or C2.
        const again = await relayer.tick();
        expect(again!.actions.filter((a) => a.txHash)).toEqual([]);
        expect(
          await prisma.client.chainTransaction.count({
            where: { kind: 'TRIGGER_BY_PARENT' },
          }),
        ).toBe(1);
      });

      it('confirms a release submitted from any wallet with the release package', async () => {
        github.pulls.set('nexora-test/leaf#7', {
          title: 'Adopt app v2',
          state: 'closed',
          merged: true,
          mergedAt: null,
          headSha: 'def',
          author: 'carol',
          htmlUrl: 'https://github.com/nexora-test/leaf/pull/7',
          baseRef: 'main',
          additions: 1,
          deletions: 1,
          changedFiles: 1,
          reviews: null,
        });
        const pr = (
          await h
            .api(app, carol)
            .post(`/commitments/${ids.c2}/migrations`, {
              prUrl: 'https://github.com/nexora-test/leaf/pull/7',
            })
            .expect(201)
        ).body.id as string;
        const typed = (
          await h
            .api(app, bob)
            .get(`/chain/migrations/${pr}/release-approval`)
            .expect(200)
        ).body.typedData;
        const signature = await wallets.bob.signTypedData(
          typed.domain,
          typed.types,
          typed.message,
        );
        const approved = await h
          .api(app, bob)
          .post(`/migrations/${pr}/approvals`, {
            decision: 'APPROVE',
            releaseSignature: signature,
          })
          .expect(201);
        const executionId = approved.body.execution.id as string;
        const pkg = (
          await h
            .api(app, carol)
            .get(`/chain/executions/${executionId}/release-package`)
            .expect(200)
        ).body;
        const a = pkg.call.args;
        // carol submits from her own wallet; the backend learns it from the chain.
        const receipt = await send(
          as(d.escrow, wallets.carol),
          'release',
          a.commitmentId,
          a.milestoneIndex,
          a.migrationRef,
          a.deadline,
          a.signers,
          a.signatures,
        );
        await settle();
        expect(
          await prisma.client.execution.findUniqueOrThrow({
            where: { id: executionId },
          }),
        ).toMatchObject({
          status: 'CONFIRMED',
          txHash: receipt.hash.toLowerCase(),
        });
        expect(await commitment(ids.c2)).toMatchObject({
          status: 'EXECUTED',
          onchainStatus: 'EXECUTED',
          fundingStatus: 'RELEASED',
        });
        expect(
          await d.token.getFunction('balanceOf')(wallets.carol.address),
        ).toBe(100_500_000n);
      });
    });

    describe('simulated events and the on-chain trigger (ALLOW_SIMULATED_ONCHAIN_TRIGGER)', () => {
      it('sends `trigger` for a SIMULATED event only when enabled on a test chain, once, and leaves it UNVERIFIED', async () => {
        const token = (await d.token.getAddress()).toLowerCase();
        const sim = (
          await h
            .api(app, alice)
            .post('/commitments', {
              title: 'Simulated deprecation drill',
              sponsorProjectId: ids.core,
              upstreamProjectId: ids.core,
              downstreamProjectId: ids.app,
              trigger: { eventType: 'DEPRECATION' },
              conditions: { requiredApprovals: 1, deadlineDays: 7 },
              action: { amount: '5', tokenSymbol: 'tUSD', tokenAddress: token },
            })
            .expect(201)
        ).body.id as string;
        await send(
          as(d.registry, wallets.alice),
          'register',
          await registerParams(alice, sim),
        );
        await settle();
        const onchainSim = (await commitment(sim)).onchainId!;
        await send(as(d.registry, wallets.alice), 'activate', onchainSim);
        await send(as(d.escrow, wallets.alice), 'deposit', onchainSim, USDC(5));
        await settle();
        expect(await commitment(sim)).toMatchObject({
          status: 'ACTIVE',
          onchainStatus: 'ACTIVE',
        });

        const event = (
          await h
            .api(app, alice)
            .post('/events', {
              projectId: ids.core,
              type: 'DEPRECATION',
              severity: 'LOW',
              title: 'Simulated: core is deprecated',
              source: 'SIMULATED',
              process: true,
            })
            .expect(201)
        ).body;
        expect(event.impactSummary.triggeredCommitmentIds).toContain(sim);
        const txCount = () =>
          prisma.client.chainTransaction.count({
            where: { kind: 'TRIGGER', commitmentId: sim },
          });

        // Off (the default): the oracle refuses the unverified event.
        expect(client.settings.allowSimulatedTrigger).toBe(false);
        const off = (await relayer.tick())!.actions.find(
          (a) => a.commitmentId === sim,
        )!;
        expect(off.skipped).toMatch(/UNVERIFIED/);
        expect(await txCount()).toBe(0);

        const settings = client.settings as { allowSimulatedTrigger: boolean };
        try {
          // On, but the process runs as production: still refused at run time.
          settings.allowSimulatedTrigger = true;
          const nodeEnv = process.env.NODE_ENV;
          process.env.NODE_ENV = 'production';
          try {
            const prod = (await relayer.tick())!.actions.find(
              (a) => a.commitmentId === sim,
            )!;
            expect(prod.skipped).toMatch(/UNVERIFIED/);
          } finally {
            process.env.NODE_ENV = nodeEnv;
          }
          expect(await txCount()).toBe(0);

          // On, on the local test chain: the oracle key sends `trigger`.
          const on = (await relayer.tick())!.actions.find(
            (a) => a.commitmentId === sim,
          )!;
          expect(on).toMatchObject({
            action: 'trigger',
            txHash: expect.stringMatching(/^0x/),
          });
          // No second trigger while the first is in flight or after it lands.
          expect(
            (await relayer.tick())!.actions.filter(
              (a) => a.commitmentId === sim && a.txHash,
            ),
          ).toEqual([]);
          await settle();
          await relayer.tick();
          expect(await txCount()).toBe(1);
          expect(await commitment(sim)).toMatchObject({
            onchainStatus: 'TRIGGERED',
          });
          const chainSim =
            await d.registry.getFunction('getCommitment')(onchainSim);
          expect(chainSim.triggerRef).toBe(
            `0x${String(event.id).replace(/-/g, '')}${'0'.repeat(32)}`,
          );
          const triggered = await prisma.client.processedLog.findFirst({
            where: {
              eventName: 'CommitmentTriggered',
              detail: { contains: 'by Oracle' },
            },
            orderBy: { blockNumber: 'desc' },
          });
          expect(triggered).not.toBeNull();

          // Never upgraded to verified, and the trigger is audited as simulated.
          expect(
            await prisma.client.event.findUniqueOrThrow({
              where: { id: event.id },
            }),
          ).toMatchObject({
            verificationStatus: 'UNVERIFIED',
            verifiedVia: null,
          });
          expect(
            await prisma.client.auditLog.count({
              where: {
                action: 'event.simulated_onchain_trigger',
                entityId: sim,
              },
            }),
          ).toBe(1);

          // Triggering moves no money: release still needs approver signatures.
          expect(
            await prisma.client.execution.count({
              where: { commitmentId: sim },
            }),
          ).toBe(0);
          const account = await d.escrow.getFunction('accountOf')(onchainSim);
          expect([account[0], account[1], account[2]]).toEqual([
            USDC(5),
            0n,
            0n,
          ]); // deposited, released, refunded

          // The journey labels it as simulated, not verified.
          const journey = (
            await h
              .api(app, alice)
              .get(`/commitments/${sim}/journey`)
              .expect(200)
          ).body;
          expect(journey.root).toMatchObject({
            provenance: 'SIMULATED',
            verificationAuthority: 'NONE',
            provenanceLabel: expect.stringMatching(/^Simulated/),
          });
          expect(journey.root.commitments[0].conditionResults).toMatchObject({
            eligible: true,
          });
        } finally {
          settings.allowSimulatedTrigger = false;
        }
      });
    });

    describe('cancellation and refund', () => {
      it('reconciles an on-chain cancel and records the refund', async () => {
        const params = await registerParams(alice, ids.c3);
        await send(as(d.registry, wallets.alice), 'register', params);
        await settle();
        onchain.c3 = (await commitment(ids.c3)).onchainId!;
        await send(
          as(d.escrow, wallets.alice),
          'deposit',
          onchain.c3,
          USDC(10),
        );
        await h
          .api(app, alice)
          .post(`/commitments/${ids.c3}/cancel`)
          .expect(409);
        await send(as(d.registry, wallets.alice), 'cancel', onchain.c3);
        const aliceBefore = (await d.token.getFunction('balanceOf')(
          wallets.alice.address,
        )) as bigint;
        await send(as(d.escrow, wallets.alice), 'refund', onchain.c3);
        await settle();
        expect(await commitment(ids.c3)).toMatchObject({
          status: 'CANCELLED',
          onchainStatus: 'CANCELLED',
          fundingStatus: 'REFUNDED',
        });
        expect(
          await prisma.client.escrowRecord.findFirst({
            where: { commitmentId: ids.c3, type: 'REFUND' },
          }),
        ).toMatchObject({ status: 'CONFIRMED', toAddress: alice.address });
        expect(
          (await d.token.getFunction('balanceOf')(wallets.alice.address)) -
            aliceBefore,
        ).toBe(USDC(10));
      });

      it('reports listener status without secrets', async () => {
        const status = (await h.api(app, dave).get('/chain/status').expect(200))
          .body;
        expect(status.health.healthy).toBe(true);
        expect(status.processedLogs.APPLIED).toBeGreaterThan(10);
        expect(status.openTransactions).toBe(0);
        const text = JSON.stringify(status);
        for (const w of [wallets.oracle, wallets.relayer, wallets.admin])
          expect(text).not.toContain(w.privateKey.slice(2));
      });
    });
  },
);
