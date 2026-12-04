import type { INestApplication } from '@nestjs/common';
import { MaxUint256, type Contract, type HDNodeWallet } from 'ethers';
import type { App } from 'supertest/types.js';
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
 * Phase 7 acceptance test: a two-milestone commitment settled end to end
 * against a real Hardhat node running the real v2 contracts. Every payment
 * record below is written by the listener from a final contract log.
 *
 *   core ← app ← leaf
 *   C1: core sponsors app, 1000 tUSD in two milestones:
 *       M1 "Port the API"  600, 30 days, 1 approval
 *       M2 "Remove shims"  400, 10 days, 2 approvals
 *   C2: app sponsors leaf, on-chain child of C1 triggered by C1's milestone 1.
 *
 * Scenario: fund in two deposits, release M1 (partial payment), let M2
 * expire, refund its allocation, check the accounting and every record,
 * then re-scan the chain and check that nothing is recorded twice.
 */
const hasTestDatabase = Boolean(process.env.TEST_DATABASE_URL);
const PORT = 8548;
const USDC = (n: number) => BigInt(n) * 10n ** 6n;
const DAY = 86_400;

describe.skipIf(!hasTestDatabase)(
  'Milestone escrow v2 against a local Hardhat node (e2e)',
  () => {
    let chain: LocalChain;
    let d: Deployment;
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let github: FakeGithubService;
    let listener: Listener;
    let relayer: Relayer;
    let h: typeof import('./helpers.js');
    let wallets: Record<
      'admin' | 'oracle' | 'relayer' | 'alice' | 'erin' | 'bob' | 'carol',
      HDNodeWallet
    >;
    let alice: TestUser, erin: TestUser, bob: TestUser, carol: TestUser;
    const ids: Record<string, string> = {};
    const onchain: Record<string, bigint> = {};
    const txs: Record<string, string> = {};

    const settle = async (blocks = 1) => {
      await chain.mine(blocks);
      return listener.poll();
    };
    const commitment = (id: string) =>
      prisma.client.commitment.findUniqueOrThrow({ where: { id } });
    const milestones = (commitmentId: string) =>
      prisma.client.milestone.findMany({
        where: { commitmentId },
        orderBy: { index: 'asc' },
      });
    const send = async (contract: Contract, fn: string, ...args: unknown[]) => {
      const tx = await contract.getFunction(fn)(...args);
      return (await tx.wait())!;
    };
    const registration = async (
      user: TestUser,
      commitmentId: string,
      query = '',
    ) => {
      const res = await h
        .api(app, user)
        .get(`/chain/commitments/${commitmentId}/registration${query}`)
        .expect(200);
      expect(res.body.blockers).toEqual([]);
      return res.body as {
        function: 'register' | 'registerWithMilestones';
        params: Record<string, unknown>;
        milestones: {
          amount: string;
          settlementWindow: string;
          requiredApprovals: number;
        }[];
        parentMilestone: number;
      };
    };
    const registerOnChain = (
      wallet: HDNodeWallet,
      reg: Awaited<ReturnType<typeof registration>>,
      milestonePlan = reg.milestones,
    ) =>
      send(
        as(d.registry, wallet),
        'registerWithMilestones',
        { ...reg.params, settlementWindow: 0, requiredApprovals: 0 },
        milestonePlan.map((m) => ({
          amount: m.amount,
          settlementWindow: m.settlementWindow,
          requiredApprovals: m.requiredApprovals,
        })),
        reg.parentMilestone,
      );
    const signApproval = async (
      user: TestUser,
      wallet: HDNodeWallet,
      migrationId: string,
    ) => {
      const typed = (
        await h
          .api(app, user)
          .get(`/chain/migrations/${migrationId}/release-approval`)
          .expect(200)
      ).body.typedData;
      return {
        typed,
        signature: await wallet.signTypedData(
          typed.domain,
          typed.types,
          typed.message,
        ),
      };
    };
    const pull = (repo: string, n: number) =>
      github.pulls.set(`nexora-test/${repo}#${n}`, {
        title: `PR ${n}`,
        state: 'closed',
        merged: true,
        mergedAt: null,
        headSha: `sha${n}`,
        author: 'bob',
        htmlUrl: `https://github.com/nexora-test/${repo}/pull/${n}`,
        baseRef: 'main',
        additions: 1,
        deletions: 1,
        changedFiles: 1,
        reviews: null,
      });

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
      h = await import('./helpers.js');
      ({ app, prisma, github } = await h.createTestApp());
      await h.resetDatabase(prisma);
      const { ChainListenerService } =
        await import('../src/modules/blockchain/chain-listener.service.js');
      const { ChainRelayerService } =
        await import('../src/modules/blockchain/chain-relayer.service.js');
      listener = app.get(ChainListenerService);
      relayer = app.get(ChainRelayerService);
      [alice, erin, bob, carol] = await Promise.all(
        (['alice', 'erin', 'bob', 'carol'] as const).map((n) =>
          h.signIn(app, wallets[n] as never),
        ),
      );
      // Test tokens for the two sponsors, from the token owner.
      for (const w of [wallets.alice, wallets.bob])
        await send(d.token, 'mint', w.address, USDC(5000));
    }, 120_000);

    afterAll(async () => {
      await app?.close();
      await chain?.stop();
    });

    it('creates a commitment with a validated two-milestone plan', async () => {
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
      for (const [up, down, user] of [
        [ids.core, ids.app, bob],
        [ids.app, ids.leaf, carol],
      ] as const)
        await h
          .api(app, user)
          .post('/dependencies', {
            upstreamProjectId: up,
            downstreamProjectId: down,
          })
          .expect(201);

      const token = (await d.token.getAddress()).toLowerCase();
      const body = {
        title: 'Fund app migration to core v2, in two milestones',
        sponsorProjectId: ids.core,
        upstreamProjectId: ids.core,
        downstreamProjectId: ids.app,
        trigger: { eventType: 'BREAKING_CHANGE' },
        conditions: { requiredApprovals: 2, deadlineDays: 30 },
        action: { amount: '1000', tokenSymbol: 'tUSD', tokenAddress: token },
        milestones: [
          {
            title: 'Port the API',
            amount: '600',
            deadlineDays: 30,
            requiredApprovals: 1,
          },
          {
            title: 'Remove shims',
            amount: '400',
            deadlineDays: 10,
            requiredApprovals: 2,
          },
        ],
      };
      // Incorrect allocation, and commitment terms that disagree with the plan.
      const bad = await h
        .api(app, alice)
        .post('/commitments', {
          ...body,
          milestones: [
            body.milestones[0],
            { ...body.milestones[1], amount: '399' },
          ],
        })
        .expect(400);
      expect(bad.body.errors).toContain(
        'milestone allocations add up to 999, not the commitment amount 1000',
      );
      const inconsistent = await h
        .api(app, alice)
        .post('/commitments', {
          ...body,
          conditions: { requiredApprovals: 1, deadlineDays: 30 },
        })
        .expect(400);
      expect(inconsistent.body.errors).toContain(
        'requiredApprovals must equal the highest milestone threshold (2)',
      );

      ids.c1 = (
        await h.api(app, alice).post('/commitments', body).expect(201)
      ).body.id;
      const detail = (
        await h.api(app, alice).get(`/commitments/${ids.c1}`).expect(200)
      ).body;
      expect(
        detail.milestones.map((m: Record<string, unknown>) => [
          m.index,
          m.title,
          m.amount,
          m.status,
        ]),
      ).toEqual([
        [0, 'Port the API', '600', 'PENDING'],
        [1, 'Remove shims', '400', 'PENDING'],
      ]);

      ids.c2 = (
        await h
          .api(app, bob)
          .post('/commitments', {
            title: 'Fund leaf once app ships milestone 1',
            sponsorProjectId: ids.app,
            upstreamProjectId: ids.app,
            downstreamProjectId: ids.leaf,
            trigger: { eventType: 'MIGRATION_COMPLETED' },
            conditions: { requiredApprovals: 1, deadlineDays: 14 },
            action: { amount: '100', tokenSymbol: 'tUSD', tokenAddress: token },
          })
          .expect(201)
      ).body.id;
      expect(await milestones(ids.c2)).toHaveLength(1);
    });

    it('links only a registration whose milestone plan matches', async () => {
      const reg = await registration(alice, ids.c1);
      expect(reg.function).toBe('registerWithMilestones');
      expect(reg.milestones).toEqual([
        {
          title: 'Port the API',
          amount: USDC(600).toString(),
          settlementWindow: String(30 * DAY),
          requiredApprovals: 1,
        },
        {
          title: 'Remove shims',
          amount: USDC(400).toString(),
          settlementWindow: String(10 * DAY),
          requiredApprovals: 2,
        },
      ]);
      // A sponsor maintainer registers the same total with swapped allocations.
      await registerOnChain(wallets.erin, reg, [
        { ...reg.milestones[0], amount: reg.milestones[1].amount },
        { ...reg.milestones[1], amount: reg.milestones[0].amount },
      ]);
      const real = await registerOnChain(wallets.alice, reg);
      await settle();
      const rejected = await prisma.client.processedLog.findFirstOrThrow({
        where: { eventName: 'CommitmentRegistered', outcome: 'REJECTED' },
      });
      expect(rejected.detail).toMatch(
        /milestone 1 amount 400000000 does not match 600000000 base units; milestone 2 amount 600000000 does not match 400000000/,
      );
      const c1 = await commitment(ids.c1);
      expect(c1.onchainRegisteredTxHash).toBe(real.hash.toLowerCase());
      onchain.c1 = c1.onchainId!;
      await send(as(d.registry, wallets.alice), 'activate', onchain.c1);
      await settle();
      expect((await commitment(ids.c1)).status).toBe('ACTIVE');
    });

    it('confirms partial funding from the chain only', async () => {
      await send(
        as(d.token, wallets.alice),
        'approve',
        await d.escrow.getAddress(),
        MaxUint256,
      );
      const first = await send(
        as(d.escrow, wallets.alice),
        'deposit',
        onchain.c1,
        USDC(700),
      );
      txs.deposit1 = first.hash.toLowerCase();
      await listener.poll(); // not final yet
      expect((await commitment(ids.c1)).fundingStatus).toBe('UNFUNDED');
      await settle();
      expect(await commitment(ids.c1)).toMatchObject({
        fundingStatus: 'PARTIALLY_FUNDED',
      });
      const second = await send(
        as(d.escrow, wallets.alice),
        'deposit',
        onchain.c1,
        USDC(300),
      );
      txs.deposit2 = second.hash.toLowerCase();
      await settle();
      const funding = (
        await h
          .api(app, alice)
          .get(`/commitments/${ids.c1}/funding`)
          .expect(200)
      ).body;
      expect(funding.fundingStatus).toBe('FUNDED');
      expect(funding.balances).toMatchObject({
        deposited: '1000',
        released: '0',
        refunded: '0',
        held: '1000',
        locked: '1000',
        pending: '0',
        invariantHolds: true,
      });
    });

    it('opens each milestone with its own on-chain deadline when triggered', async () => {
      github.releases.set('nexora-test/core@v2.0.0', {
        tagName: 'v2.0.0',
        draft: false,
        prerelease: false,
        publishedAt: null,
        htmlUrl: 'h',
      });
      github.releases.set('nexora-test/core@v1.0.0', {
        tagName: 'v1.0.0',
        draft: false,
        prerelease: false,
        publishedAt: null,
        htmlUrl: 'h',
      });
      const event = await h
        .api(app, alice)
        .post('/events', {
          projectId: ids.core,
          type: 'BREAKING_CHANGE',
          severity: 'HIGH',
          title: 'core v2',
          version: '2.0.0',
          previousVersion: '1.0.0',
          source: 'GITHUB',
          sourceUrl: 'https://github.com/nexora-test/core/releases/tag/v2.0.0',
          process: true,
        })
        .expect(201);
      expect(event.body.impactSummary.triggeredCommitmentIds).toEqual([ids.c1]);
      const tick = await relayer.tick();
      expect(
        tick!.actions.find((a) => a.commitmentId === ids.c1),
      ).toMatchObject({ action: 'trigger' });
      await settle();
      const chainMilestones = await d.registry.getFunction('milestonesOf')(
        onchain.c1,
      );
      const rows = await milestones(ids.c1);
      expect(rows.map((m) => m.status)).toEqual(['OPEN', 'OPEN']);
      rows.forEach((m, i) =>
        expect(BigInt(m.deadlineAt!.getTime())).toBe(
          BigInt(chainMilestones[i].expiresAt) * 1000n,
        ),
      );
      expect(
        Number(chainMilestones[0].expiresAt - chainMilestones[1].expiresAt),
      ).toBe(20 * DAY);
    });

    it('registers C2 as a child of C1 milestone 1', async () => {
      await h.api(app, bob).post(`/commitments/${ids.c2}/activate`).expect(200);
      const reg = await registration(
        bob,
        ids.c2,
        `?parentCommitmentId=${ids.c1}&parentMilestone=1`,
      );
      expect(reg).toMatchObject({
        function: 'registerWithMilestones',
        parentMilestone: 1,
      });
      expect(reg.params.parentId).toBe(onchain.c1.toString());
      await registerOnChain(wallets.bob, reg);
      await settle();
      const c2 = await commitment(ids.c2);
      expect(c2).toMatchObject({
        onchainParentId: onchain.c1,
        onchainParentMilestone: 1,
      });
      onchain.c2 = c2.onchainId!;
      await send(as(d.registry, wallets.bob), 'activate', onchain.c2);
      await send(
        as(d.token, wallets.bob),
        'approve',
        await d.escrow.getAddress(),
        MaxUint256,
      );
      await send(as(d.escrow, wallets.bob), 'deposit', onchain.c2, USDC(100));
      await settle();
      expect(await commitment(ids.c2)).toMatchObject({
        status: 'ACTIVE',
        fundingStatus: 'FUNDED',
      });
    });

    it('approves and releases milestone 1 as a partial payment', async () => {
      pull('app', 1);
      await h
        .api(app, bob)
        .post(`/commitments/${ids.c1}/migrations`, {
          prUrl: 'https://github.com/nexora-test/app/pull/1',
          milestoneIndex: 7,
        })
        .expect(400);
      ids.pr1 = (
        await h
          .api(app, bob)
          .post(`/commitments/${ids.c1}/migrations`, {
            prUrl: 'https://github.com/nexora-test/app/pull/1',
            milestoneIndex: 0,
          })
          .expect(201)
      ).body.id;
      const { typed, signature } = await signApproval(
        alice,
        wallets.alice,
        ids.pr1,
      );
      const [m0] = await d.registry.getFunction('milestonesOf')(onchain.c1);
      expect(typed.domain.version).toBe('2');
      expect(typed.message).toMatchObject({
        milestoneIndex: '0',
        amount: USDC(600).toString(),
        deadline: BigInt(m0.expiresAt).toString(),
      });
      // Milestone 1 needs one approval: this one completes the quorum.
      const approved = await h
        .api(app, alice)
        .post(`/migrations/${ids.pr1}/approvals`, {
          decision: 'APPROVE',
          releaseSignature: signature,
        })
        .expect(201);
      expect(approved.body.execution).toMatchObject({
        status: 'PENDING',
        milestoneIndex: 0,
        amount: '600',
      });
      ids.exec1 = approved.body.execution.id;

      const bobBefore = (await d.token.getFunction('balanceOf')(
        wallets.bob.address,
      )) as bigint;
      const tick = await relayer.tick();
      const release = tick!.actions.find((a) => a.action === 'release')!;
      expect(release.txHash).toMatch(/^0x/);
      txs.release1 = release.txHash!;
      // Submitted is not confirmed: no release record until the log is final.
      expect(
        await prisma.client.execution.findUniqueOrThrow({
          where: { id: ids.exec1 },
        }),
      ).toMatchObject({ status: 'SUBMITTED' });
      expect(
        await prisma.client.escrowRecord.count({
          where: { commitmentId: ids.c1, type: 'RELEASE' },
        }),
      ).toBe(0);

      await settle();
      expect(
        await prisma.client.execution.findUniqueOrThrow({
          where: { id: ids.exec1 },
        }),
      ).toMatchObject({
        status: 'CONFIRMED',
        txHash: txs.release1,
      });
      // The partial payment: milestone 1's 600, not the commitment's 1000.
      expect(
        ((await d.token.getFunction('balanceOf')(
          wallets.bob.address,
        )) as bigint) - bobBefore,
      ).toBe(USDC(600));
      expect(
        await prisma.client.escrowRecord.findFirstOrThrow({
          where: { commitmentId: ids.c1, type: 'RELEASE' },
        }),
      ).toMatchObject({
        status: 'CONFIRMED',
        milestoneIndex: 0,
        txHash: txs.release1,
        toAddress: bob.address,
      });
      expect((await milestones(ids.c1)).map((m) => m.status)).toEqual([
        'RELEASED',
        'OPEN',
      ]);
      // One milestone left: the commitment is open again, still TRIGGERED on-chain.
      expect(await commitment(ids.c1)).toMatchObject({
        status: 'TRIGGERED',
        onchainStatus: 'TRIGGERED',
        fundingStatus: 'FUNDED',
      });
      const balances = (
        await h
          .api(app, alice)
          .get(`/commitments/${ids.c1}/funding`)
          .expect(200)
      ).body.balances;
      expect(balances).toMatchObject({
        released: '600',
        held: '400',
        locked: '400',
        invariantHolds: true,
      });
    });

    it('activates the child after the required parent milestone', async () => {
      // The chain reaction triggered C2 off-chain; the relayer triggers it on-chain.
      expect((await commitment(ids.c2)).status).toBe('TRIGGERED');
      const tick = await relayer.tick();
      expect(
        tick!.actions.find((a) => a.commitmentId === ids.c2),
      ).toMatchObject({
        action: 'triggerByParent',
        txHash: expect.stringMatching(/^0x/),
      });
      await settle();
      expect(await commitment(ids.c2)).toMatchObject({
        onchainStatus: 'TRIGGERED',
      });
      const chainC2 = await d.registry.getFunction('getCommitment')(onchain.c2);
      expect(chainC2.triggerRef).toBe(
        `0x${ids.pr1.replace(/-/g, '')}${'0'.repeat(32)}`,
      );
    });

    it('expires milestone 2 on-chain and settles the commitment as executed', async () => {
      pull('app', 2);
      ids.pr2 = (
        await h
          .api(app, bob)
          .post(`/commitments/${ids.c1}/migrations`, {
            prUrl: 'https://github.com/nexora-test/app/pull/2',
            milestoneIndex: 1,
          })
          .expect(201)
      ).body.id;
      // No one approves it in time.
      await chain.increaseTime(11 * DAY);
      const tick = await relayer.tick();
      const expiry = tick!.actions.find((a) => a.action === 'expireMilestone')!;
      expect(expiry).toMatchObject({
        commitmentId: ids.c1,
        txHash: expect.stringMatching(/^0x/),
      });
      txs.expire = expiry.txHash!;
      await settle();
      expect((await milestones(ids.c1)).map((m) => m.status)).toEqual([
        'RELEASED',
        'EXPIRED',
      ]);
      expect(
        await prisma.client.migrationPR.findUniqueOrThrow({
          where: { id: ids.pr2 },
        }),
      ).toMatchObject({
        reviewStatus: 'REJECTED',
      });
      expect(await commitment(ids.c1)).toMatchObject({
        status: 'EXECUTED',
        onchainStatus: 'EXECUTED',
      });
      const chainC1 = await d.registry.getFunction('getCommitment')(onchain.c1);
      expect([chainC1.releasedMilestones, chainC1.settledMilestones]).toEqual([
        1n,
        2n,
      ]);
      const balances = (
        await h
          .api(app, alice)
          .get(`/commitments/${ids.c1}/funding`)
          .expect(200)
      ).body.balances;
      expect(balances).toMatchObject({
        held: '400',
        locked: '0',
        unlocked: '400',
      });
    });

    it('refunds the expired milestone once', async () => {
      const aliceBefore = (await d.token.getFunction('balanceOf')(
        wallets.alice.address,
      )) as bigint;
      const refund = await send(
        as(d.escrow, wallets.alice),
        'refund',
        onchain.c1,
      );
      txs.refund = refund.hash.toLowerCase();
      await settle();
      expect(
        ((await d.token.getFunction('balanceOf')(
          wallets.alice.address,
        )) as bigint) - aliceBefore,
      ).toBe(USDC(400));
      // Double refund: the contract refuses it.
      await expect(
        as(d.escrow, wallets.alice)
          .getFunction('refund')
          .staticCall(onchain.c1),
      ).rejects.toThrow(/NothingToRefund/);
      const refunds = await prisma.client.escrowRecord.findMany({
        where: { commitmentId: ids.c1, type: 'REFUND' },
      });
      expect(
        refunds.map((r) => [
          r.status,
          r.amount.toString(),
          r.milestoneIndex,
          r.txHash,
          r.toAddress,
        ]),
      ).toEqual([['CONFIRMED', '400', 1, txs.refund, alice.address]]);
      const total = await prisma.client.processedLog.findFirstOrThrow({
        where: { eventName: 'FundsRefunded', txHash: txs.refund },
      });
      expect(total).toMatchObject({
        outcome: 'IGNORED',
        detail: expect.stringMatching(/recorded per milestone/),
      });
    });

    it('accounts for every unit: deposited = released + refunded + held, on-chain and off-chain', async () => {
      const funding = (
        await h
          .api(app, alice)
          .get(`/commitments/${ids.c1}/funding`)
          .expect(200)
      ).body;
      expect(funding.fundingStatus).toBe('RELEASED');
      // Every milestone is settled: nothing more is needed in escrow.
      expect(funding.fundingGap).toBe('0');
      expect(funding.balances).toMatchObject({
        deposited: '1000',
        released: '600',
        refunded: '400',
        held: '0',
        locked: '0',
        pending: '0',
        invariantHolds: true,
      });
      expect(
        funding.balances.milestones.map((m: Record<string, unknown>) => [
          m.status,
          m.releasedAmount,
          m.refundedAmount,
          m.remainingAmount,
        ]),
      ).toEqual([
        ['RELEASED', '600', '0', '0'],
        ['EXPIRED', '0', '400', '0'],
      ]);
      const account = await d.escrow.getFunction('accountOf')(onchain.c1);
      expect([account.deposited, account.released, account.refunded]).toEqual([
        USDC(1000),
        USDC(600),
        USDC(400),
      ]);
      expect(await d.escrow.getFunction('heldBalance')(onchain.c1)).toBe(0n);
      expect(
        await d.escrow.getFunction('milestoneAccountOf')(onchain.c1, 0n),
      ).toEqual([USDC(600), 0n, 0n]);
      expect(
        await d.escrow.getFunction('milestoneAccountOf')(onchain.c1, 1n),
      ).toEqual([0n, USDC(400), 0n]);

      // Dashboard totals come from the same confirmed records.
      const overview = (await h.api(app, alice).get('/overview').expect(200))
        .body;
      expect(
        overview.escrow.find(
          (e: { tokenSymbol: string }) => e.tokenSymbol === 'TUSD',
        ),
      ).toMatchObject({
        released: '600',
        refunded: '400',
        // C2 holds its 100 for its open milestone.
        locked: '100',
        pending: '0',
      });

      // Lists carry the milestone plan for the UI.
      const list = (
        await h.api(app, alice).get('/commitments?take=50').expect(200)
      ).body.items.find((c: { id: string }) => c.id === ids.c1);
      expect(
        list.milestones.map((m: { index: number; status: string }) => [
          m.index,
          m.status,
        ]),
      ).toEqual([
        [0, 'RELEASED'],
        [1, 'EXPIRED'],
      ]);
      const executions = (
        await h.api(app, alice).get(`/executions?take=50`).expect(200)
      ).body.items.filter(
        (x: { commitmentId: string }) => x.commitmentId === ids.c1,
      );
      expect(
        executions.map(
          (x: {
            milestoneIndex: number;
            status: string;
            txHash: string | null;
            commitment: { milestones: unknown[] };
          }) => [
            x.milestoneIndex,
            x.status,
            Boolean(x.txHash),
            x.commitment.milestones.length,
          ],
        ),
      ).toEqual([[0, 'CONFIRMED', true, 2]]);
    });

    it('backs every transaction record with a final receipt', async () => {
      const records = await prisma.client.escrowRecord.findMany({
        where: { commitmentId: ids.c1 },
        orderBy: [{ blockNumber: 'asc' }, { logIndex: 'asc' }],
      });
      expect(
        records.map((r) => [
          r.type,
          r.amount.toString(),
          r.milestoneIndex,
          r.txHash,
        ]),
      ).toEqual([
        ['DEPOSIT', '700', null, txs.deposit1],
        ['DEPOSIT', '300', null, txs.deposit2],
        ['RELEASE', '600', 0, txs.release1],
        ['REFUND', '400', 1, txs.refund],
      ]);
      for (const r of records) {
        expect(r.status).toBe('CONFIRMED');
        const receipt = await chain.provider.getTransactionReceipt(r.txHash!);
        expect(receipt).toMatchObject({
          status: 1,
          blockNumber: Number(r.blockNumber),
        });
      }
      await relayer.reconcile();
      await chain.mine(2);
      await relayer.reconcile();
      const sent = await prisma.client.chainTransaction.findMany({
        where: { commitmentId: { in: [ids.c1, ids.c2] } },
        orderBy: { createdAt: 'asc' },
      });
      expect(sent.map((t) => [t.kind, t.status, t.milestoneIndex])).toEqual([
        ['TRIGGER', 'CONFIRMED', null],
        ['RELEASE', 'CONFIRMED', 0],
        ['TRIGGER_BY_PARENT', 'CONFIRMED', null],
        ['EXPIRE_MILESTONE', 'CONFIRMED', 1],
      ]);
      expect(sent.map((t) => t.txHash)).toContain(txs.expire);
      const executions = await prisma.client.execution.findMany({
        where: { commitmentId: ids.c1 },
      });
      expect(
        executions.map((e) => [e.status, e.milestoneIndex, e.txHash]),
      ).toEqual([['CONFIRMED', 0, txs.release1]]);
    });

    it('releases every milestone of a commitment, one execution per milestone', async () => {
      const token = (await d.token.getAddress()).toLowerCase();
      ids.c3 = (
        await h
          .api(app, alice)
          .post('/commitments', {
            title: 'Fund app migration to core v3, both milestones paid',
            sponsorProjectId: ids.core,
            upstreamProjectId: ids.core,
            downstreamProjectId: ids.app,
            trigger: { eventType: 'BREAKING_CHANGE' },
            conditions: { requiredApprovals: 1, deadlineDays: 20 },
            action: {
              amount: '500',
              tokenSymbol: 'tUSD',
              tokenAddress: token,
            },
            milestones: [
              {
                title: 'Port',
                amount: '300',
                deadlineDays: 20,
                requiredApprovals: 1,
              },
              {
                title: 'Clean up',
                amount: '200',
                deadlineDays: 20,
                requiredApprovals: 1,
              },
            ],
          })
          .expect(201)
      ).body.id;
      await registerOnChain(wallets.alice, await registration(alice, ids.c3));
      await settle();
      onchain.c3 = (await commitment(ids.c3)).onchainId!;
      await send(as(d.registry, wallets.alice), 'activate', onchain.c3);
      await send(as(d.escrow, wallets.alice), 'deposit', onchain.c3, USDC(500));
      await settle();
      expect(await commitment(ids.c3)).toMatchObject({
        status: 'ACTIVE',
        fundingStatus: 'FUNDED',
      });
      github.releases.set('nexora-test/core@v3.0.0', {
        tagName: 'v3.0.0',
        draft: false,
        prerelease: false,
        publishedAt: null,
        htmlUrl: 'h',
      });
      const event = await h
        .api(app, alice)
        .post('/events', {
          projectId: ids.core,
          type: 'BREAKING_CHANGE',
          severity: 'HIGH',
          title: 'core v3',
          version: '3.0.0',
          previousVersion: '2.0.0',
          source: 'GITHUB',
          sourceUrl: 'https://github.com/nexora-test/core/releases/tag/v3.0.0',
          process: true,
        })
        .expect(201);
      expect(event.body.impactSummary.triggeredCommitmentIds).toEqual([ids.c3]);
      await relayer.tick();
      await settle();

      const bobBefore = (await d.token.getFunction('balanceOf')(
        wallets.bob.address,
      )) as bigint;
      const releases: string[] = [];
      for (const [index, pr] of [
        [0, 3],
        [1, 4],
      ] as const) {
        pull('app', pr);
        const migration = (
          await h
            .api(app, bob)
            .post(`/commitments/${ids.c3}/migrations`, {
              prUrl: `https://github.com/nexora-test/app/pull/${pr}`,
              milestoneIndex: index,
            })
            .expect(201)
        ).body.id as string;
        const { signature } = await signApproval(
          alice,
          wallets.alice,
          migration,
        );
        const approved = await h
          .api(app, alice)
          .post(`/migrations/${migration}/approvals`, {
            decision: 'APPROVE',
            releaseSignature: signature,
          })
          .expect(201);
        // A second milestone gets its own execution (one live per milestone).
        expect(approved.body.execution).toMatchObject({
          status: 'PENDING',
          milestoneIndex: index,
        });
        const tick = await relayer.tick();
        const release = tick!.actions.find(
          (a) => a.action === 'release' && a.commitmentId === ids.c3,
        )!;
        expect(release.txHash).toMatch(/^0x/);
        releases.push(release.txHash!);
        await settle();
      }

      expect(
        ((await d.token.getFunction('balanceOf')(
          wallets.bob.address,
        )) as bigint) - bobBefore,
      ).toBe(USDC(500));
      expect((await milestones(ids.c3)).map((m) => m.status)).toEqual([
        'RELEASED',
        'RELEASED',
      ]);
      expect(await commitment(ids.c3)).toMatchObject({
        status: 'EXECUTED',
        onchainStatus: 'EXECUTED',
        fundingStatus: 'RELEASED',
      });
      const executions = await prisma.client.execution.findMany({
        where: { commitmentId: ids.c3 },
        orderBy: { milestoneIndex: 'asc' },
      });
      expect(
        executions.map((e) => [e.milestoneIndex, e.status, e.txHash]),
      ).toEqual([
        [0, 'CONFIRMED', releases[0]],
        [1, 'CONFIRMED', releases[1]],
      ]);
      const records = await prisma.client.escrowRecord.findMany({
        where: { commitmentId: ids.c3, type: 'RELEASE' },
        orderBy: { milestoneIndex: 'asc' },
      });
      expect(
        records.map((r) => [r.milestoneIndex, r.status, r.amount.toFixed()]),
      ).toEqual([
        [0, 'CONFIRMED', '300'],
        [1, 'CONFIRMED', '200'],
      ]);
      // The same reference cannot be paid twice, on any milestone.
      const reused = await d.registry.getFunction('executionRefUsed')(
        `0x${executions[0].migrationPrId!.replace(/-/g, '')}${'0'.repeat(32)}`,
      );
      expect(reused).toBe(true);
      const funding = (
        await h
          .api(app, alice)
          .get(`/commitments/${ids.c3}/funding`)
          .expect(200)
      ).body;
      expect(funding.fundingGap).toBe('0');
      expect(funding.balances).toMatchObject({
        deposited: '500',
        released: '500',
        held: '0',
        invariantHolds: true,
      });
    });

    it('records a sponsor refund that expires an overdue milestone in the same transaction', async () => {
      const token = (await d.token.getAddress()).toLowerCase();
      ids.c4 = (
        await h
          .api(app, alice)
          .post('/commitments', {
            title: 'Fund app migration to core v4, refund path',
            sponsorProjectId: ids.core,
            upstreamProjectId: ids.core,
            downstreamProjectId: ids.app,
            trigger: { eventType: 'BREAKING_CHANGE' },
            conditions: { requiredApprovals: 1, deadlineDays: 30 },
            action: { amount: '200', tokenSymbol: 'tUSD', tokenAddress: token },
            milestones: [
              {
                title: 'Port',
                amount: '120',
                deadlineDays: 30,
                requiredApprovals: 1,
              },
              {
                title: 'Docs',
                amount: '80',
                deadlineDays: 5,
                requiredApprovals: 1,
              },
            ],
          })
          .expect(201)
      ).body.id;
      await registerOnChain(wallets.alice, await registration(alice, ids.c4));
      await settle();
      onchain.c4 = (await commitment(ids.c4)).onchainId!;
      await send(as(d.registry, wallets.alice), 'activate', onchain.c4);
      await send(as(d.escrow, wallets.alice), 'deposit', onchain.c4, USDC(200));
      await settle();
      github.releases.set('nexora-test/core@v4.0.0', {
        tagName: 'v4.0.0',
        draft: false,
        prerelease: false,
        publishedAt: null,
        htmlUrl: 'h',
      });
      await h
        .api(app, alice)
        .post('/events', {
          projectId: ids.core,
          type: 'BREAKING_CHANGE',
          severity: 'HIGH',
          title: 'core v4',
          version: '4.0.0',
          previousVersion: '3.0.0',
          source: 'GITHUB',
          sourceUrl: 'https://github.com/nexora-test/core/releases/tag/v4.0.0',
          process: true,
        })
        .expect(201);
      await relayer.tick();
      await settle();
      expect((await milestones(ids.c4)).map((m) => m.status)).toEqual([
        'OPEN',
        'OPEN',
      ]);

      // Milestone 2 lapses; no one has expired it. The sponsor refunds directly:
      // the escrow expires it and refunds only its 80 in one transaction.
      await chain.increaseTime(6 * DAY);
      const refund = await send(
        as(d.escrow, wallets.alice),
        'refund',
        onchain.c4,
      );
      await settle();
      const rows = await milestones(ids.c4);
      expect(rows.map((m) => m.status)).toEqual(['OPEN', 'EXPIRED']);
      expect(
        (
          await prisma.client.escrowRecord.findMany({
            where: { commitmentId: ids.c4, type: 'REFUND' },
            select: {
              status: true,
              milestoneIndex: true,
              amount: true,
              txHash: true,
            },
          })
        ).map((r) => ({ ...r, amount: r.amount.toFixed() })),
      ).toEqual([
        {
          status: 'CONFIRMED',
          milestoneIndex: 1,
          amount: '80',
          txHash: refund.hash.toLowerCase(),
        },
      ]);
      const funding = (
        await h
          .api(app, alice)
          .get(`/commitments/${ids.c4}/funding`)
          .expect(200)
      ).body;
      expect(funding.balances).toMatchObject({
        deposited: '200',
        released: '0',
        refunded: '80',
        held: '120',
        locked: '120',
        unlocked: '0',
        invariantHolds: true,
      });
      // Milestone 1 is still open and fully covered: nothing more to fund.
      expect(funding.fundingGap).toBe('0');
      expect(await commitment(ids.c4)).toMatchObject({
        status: 'TRIGGERED',
        onchainStatus: 'TRIGGERED',
      });
      expect(await d.escrow.getFunction('heldBalance')(onchain.c4)).toBe(
        USDC(120),
      );
      const rejected = await prisma.client.processedLog.count({
        where: { txHash: refund.hash.toLowerCase(), outcome: 'REJECTED' },
      });
      expect(rejected).toBe(0);
    });

    it('creates no duplicate record when the listener re-scans the chain', async () => {
      const count = async () => ({
        logs: await prisma.client.processedLog.count(),
        escrow: await prisma.client.escrowRecord.count(),
        executions: await prisma.client.execution.count(),
        milestones: await prisma.client.milestone.count(),
        audit: await prisma.client.auditLog.count(),
        events: await prisma.client.event.count(),
      });
      const before = await count();
      await prisma.client.chainSyncState.delete({
        where: { key: listener.cursorKey },
      });
      const rescan = await listener.poll();
      expect(rescan).toMatchObject({ applied: 0, rejected: 0, ignored: 0 });
      expect(rescan!.duplicates).toBe(before.logs);
      expect(await count()).toEqual(before);
      expect((await milestones(ids.c1)).map((m) => m.status)).toEqual([
        'RELEASED',
        'EXPIRED',
      ]);
    });

    it('restarts the listener from its cursor without reprocessing', async () => {
      await app.close();
      ({ app, prisma, github } = await h.createTestApp());
      const { ChainListenerService } =
        await import('../src/modules/blockchain/chain-listener.service.js');
      listener = app.get(ChainListenerService);
      const logs = await prisma.client.processedLog.count();
      const pass = await settle();
      expect(pass).toMatchObject({ applied: 0, duplicates: 0, rejected: 0 });
      expect(await prisma.client.processedLog.count()).toBe(logs);
    });
  },
);
