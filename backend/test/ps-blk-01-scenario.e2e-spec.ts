import type { INestApplication } from '@nestjs/common';
import { MaxUint256, type Contract, type HDNodeWallet } from 'ethers';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { ChainListenerService as Listener } from '../src/modules/blockchain/chain-listener.service.js';
import type { ChainRelayerService as Relayer } from '../src/modules/blockchain/chain-relayer.service.js';
import type { ChainReactionService } from '../src/modules/chain-reaction/chain-reaction.service.js';
import {
  projectWebhookSecret,
  signWebhookBody,
} from '../src/modules/event-adapter/webhook-signature.js';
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
 * PS-BLK-01 "Chain of Consequences" acceptance scenario, end to end against
 * a real Hardhat node running the real v2 contracts. Every payment and state
 * change asserted below comes from a transaction mined on that node and read
 * back from its final logs; nothing on the chain side is mocked.
 *
 *   Library A ← Project B ← Project C          (D: on A 2.x, unaffected)
 *
 *   1. A publishes a critical v2.0.0 release; GitHub delivers a signed webhook.
 *   2. The event adapter verifies it and finds B affected (C transitively).
 *   3. B's self-funded WHEN/IF/THEN commitment triggers on-chain.
 *   4. A contributor (B maintainer) submits the migration PR.
 *   5. A Library A maintainer approves it with an EIP-712 signature.
 *   6. EscrowManager releases B's milestone 1 to B's payout address.
 *   7. C's commitment, an on-chain child of B's milestone 1, reacts.
 *
 * Negative paths on the way: invalid webhook signatures, duplicate
 * deliveries, unauthorised approvals and self-approval, insufficient
 * escrow, a release transaction that reverts on-chain (failed parent
 * execution), premature child triggering, duplicate payment of the same PR.
 *
 * GitHub's REST API is the test double from helpers.ts (no network in tests):
 * release and pull-request metadata below are recorded fixtures, so this
 * suite proves NEXORA's handling of GitHub's answers, not GitHub itself.
 */
const hasTestDatabase = Boolean(process.env.TEST_DATABASE_URL);
const PORT = 8549;
const MASTER = 'e2e-webhook-master-0123456789abcdef0123456789';
const USD = (n: number) => BigInt(n) * 10n ** 6n;
const REPO_A = 'ps-blk-01/library-a';
const REPO_A_ID = 7001;

describe.skipIf(!hasTestDatabase)(
  'PS-BLK-01: Library A → Project B → Project C on a local Hardhat node (e2e)',
  () => {
    let chain: LocalChain;
    let d: Deployment;
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let github: FakeGithubService;
    let listener: Listener;
    let relayer: Relayer;
    let reaction: ChainReactionService;
    let h: typeof import('./helpers.js');
    let w: Record<
      | 'admin'
      | 'oracle'
      | 'relayer'
      | 'alice'
      | 'erin'
      | 'bob'
      | 'dave'
      | 'carol',
      HDNodeWallet
    >;
    // alice: Library A owner; erin: Library A maintainer (the reviewer)
    // bob: Project B owner; dave: contributor, B maintainer, B's payout address
    // carol: Project C owner; mallory: unrelated user
    let alice: TestUser,
      erin: TestUser,
      bob: TestUser,
      dave: TestUser,
      carol: TestUser,
      mallory: TestUser;
    const ids: Record<string, string> = {};
    const onchain: Record<string, bigint> = {};
    const txs: Record<string, string> = {};
    let deliveries = 0;

    const settle = async (blocks = 2) => {
      await chain.mine(blocks);
      return listener.poll();
    };
    const commitment = (id: string) =>
      prisma.client.commitment.findUniqueOrThrow({ where: { id } });
    const milestoneStatuses = async (commitmentId: string) =>
      (
        await prisma.client.milestone.findMany({
          where: { commitmentId },
          orderBy: { index: 'asc' },
        })
      ).map((m) => m.status);
    const send = async (contract: Contract, fn: string, ...args: unknown[]) =>
      (await (await contract.getFunction(fn)(...args)).wait())!;
    const balanceOf = async (address: string) =>
      (await d.token.getFunction('balanceOf')(address)) as bigint;
    const registration = async (user: TestUser, id: string, query = '') => {
      const res = await h
        .api(app, user)
        .get(`/chain/commitments/${id}/registration${query}`)
        .expect(200);
      expect(res.body.blockers).toEqual([]);
      return res.body;
    };
    const registerOnChain = (
      wallet: HDNodeWallet,
      reg: {
        params: Record<string, unknown>;
        milestones: {
          amount: string;
          settlementWindow: string;
          requiredApprovals: number;
        }[];
        parentMilestone: number;
      },
    ) =>
      send(
        as(d.registry, wallet),
        'registerWithMilestones',
        { ...reg.params, settlementWindow: 0, requiredApprovals: 0 },
        reg.milestones.map((m) => ({
          amount: m.amount,
          settlementWindow: m.settlementWindow,
          requiredApprovals: m.requiredApprovals,
        })),
        reg.parentMilestone,
      );
    const webhook = (
      event: string,
      body: unknown,
      opts: { delivery?: string; signature?: string | null } = {},
    ) => {
      const raw = JSON.stringify(body);
      let r = request(app.getHttpServer())
        .post('/api/webhooks/github')
        .set('Content-Type', 'application/json')
        .set('X-GitHub-Event', event)
        .set('X-GitHub-Delivery', opts.delivery ?? `ps-${++deliveries}`);
      const sig =
        opts.signature === undefined
          ? signWebhookBody(projectWebhookSecret(MASTER, ids.a!), raw)
          : opts.signature;
      if (sig !== null) r = r.set('X-Hub-Signature-256', sig);
      return r.send(raw);
    };
    const releasePayload = {
      action: 'published',
      release: {
        id: 99001,
        tag_name: 'v2.0.0',
        name: 'Library A 2.0.0',
        body: 'Critical security release. BREAKING CHANGE: the legacy client API is removed.',
        html_url: `https://github.com/${REPO_A}/releases/tag/v2.0.0`,
        draft: false,
        prerelease: false,
        published_at: '2026-12-05T09:00:00Z',
      },
      repository: { id: REPO_A_ID, full_name: REPO_A },
    };
    const reactionEvents = () =>
      prisma.client.event.findMany({
        where: { projectId: ids.b, type: 'MIGRATION_COMPLETED' },
      });

    beforeAll(async () => {
      chain = await startHardhatNode(PORT);
      const p = chain.provider;
      w = {
        admin: account(0, p),
        oracle: account(1, p),
        relayer: account(2, p),
        alice: account(3, p),
        erin: account(4, p),
        bob: account(5, p),
        dave: account(6, p),
        carol: account(7, p),
      };
      d = await deployNexora(chain, w.admin, w.oracle.address);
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
        ORACLE_PRIVATE_KEY: w.oracle.privateKey,
        RELAYER_PRIVATE_KEY: w.relayer.privateKey,
        FAUCET_PRIVATE_KEY: w.admin.privateKey,
        FAUCET_AMOUNT: '5000',
      });
      h = await import('./helpers.js');
      ({ app, prisma, github } = await h.createTestApp());
      await h.resetDatabase(prisma);
      listener = app.get(
        (await import('../src/modules/blockchain/chain-listener.service.js'))
          .ChainListenerService,
      );
      relayer = app.get(
        (await import('../src/modules/blockchain/chain-relayer.service.js'))
          .ChainRelayerService,
      );
      reaction = app.get(
        (
          await import('../src/modules/chain-reaction/chain-reaction.service.js')
        ).ChainReactionService,
      );
      [alice, erin, bob, dave, carol] = await Promise.all(
        (['alice', 'erin', 'bob', 'dave', 'carol'] as const).map((n) =>
          h.signIn(app, w[n] as never),
        ),
      );
      mallory = await h.signIn(app);
      // Testnet tokens for the two sponsors (B and C), from the token owner.
      for (const sponsor of [w.bob, w.carol])
        await send(d.token, 'mint', sponsor.address, USD(5000));

      // Recorded GitHub answers (test double, see the header).
      github.repositories.set(REPO_A, {
        id: REPO_A_ID,
        fullName: REPO_A,
        archived: false,
        private: false,
        htmlUrl: `https://github.com/${REPO_A}`,
        defaultBranch: 'main',
      });
      for (const tag of ['v1.9.0', 'v2.0.0'])
        github.releases.set(`${REPO_A}@${tag}`, {
          tagName: tag,
          draft: false,
          prerelease: false,
          publishedAt: '2026-12-05T09:00:00Z',
          htmlUrl: `https://github.com/${REPO_A}/releases/tag/${tag}`,
        });
      github.pulls.set('ps-blk-01/project-b#42', {
        title: 'Migrate to Library A 2.0',
        state: 'closed',
        merged: true,
        mergedAt: '2026-12-05T12:00:00Z',
        headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
        author: 'dave-dev',
        htmlUrl: 'https://github.com/ps-blk-01/project-b/pull/42',
        baseRef: 'main',
        additions: 120,
        deletions: 80,
        changedFiles: 9,
        reviews: { approved: 1, changesRequested: 0, commented: 0 },
      });
    }, 120_000);

    afterAll(async () => {
      await app?.close();
      await chain?.stop();
    });

    describe('Library A', () => {
      it('1. registers the upstream library and proves control with a signed webhook', async () => {
        const a = await h
          .api(app, alice)
          .post('/projects', {
            repositoryUrl: `https://github.com/${REPO_A}`,
            name: 'Library A',
            ecosystem: 'NPM',
            packageName: '@ps-blk-01/library-a',
            payoutAddress: alice.address,
          })
          .expect(201);
        ids.a = a.body.id;
        expect(a.body).toMatchObject({
          repositoryStatus: 'FOUND',
          githubRepoId: String(REPO_A_ID),
          ownershipStatus: 'UNVERIFIED',
        });
        await h
          .api(app, alice)
          .post(`/projects/${ids.a}/maintainers`, {
            walletAddress: erin.address,
          })
          .expect(201);
        await webhook('ping', {
          zen: 'Design for failure.',
          repository: releasePayload.repository,
        }).expect(202);
        expect(
          await prisma.client.project.findUniqueOrThrow({
            where: { id: ids.a },
          }),
        ).toMatchObject({
          ownershipStatus: 'VERIFIED',
          ownershipMethod: 'SIGNED_WEBHOOK',
        });
      });

      it('registers B, C and D with their declared version ranges', async () => {
        const project = async (user: TestUser, repo: string, payout: string) =>
          (
            await h
              .api(app, user)
              .post('/projects', {
                repositoryUrl: `https://github.com/ps-blk-01/${repo}`,
                name: repo,
                payoutAddress: payout,
              })
              .expect(201)
          ).body.id as string;
        // B pays its contributor: B's payout address is dave's wallet.
        ids.b = await project(bob, 'project-b', dave.address);
        ids.c = await project(carol, 'project-c', carol.address);
        ids.d = await project(mallory, 'project-d', mallory.address);
        await h
          .api(app, bob)
          .post(`/projects/${ids.b}/maintainers`, {
            walletAddress: dave.address,
          })
          .expect(201);
        // 5. Project B depends on Library A 1.x.
        for (const [user, up, down, versionRange] of [
          [bob, ids.a, ids.b, '^1.4.0'],
          [carol, ids.b, ids.c, '^1.0.0'],
          [mallory, ids.a, ids.d, '^2.0.0'],
        ] as const)
          await h
            .api(app, user)
            .post('/dependencies', {
              upstreamProjectId: up,
              downstreamProjectId: down,
              versionRange,
            })
            .expect(201);
      });
    });

    describe('Project B and Project C commitments', () => {
      it('6. B creates a WHEN/IF/THEN commitment with two milestones and registers it on-chain', async () => {
        const token = (await d.token.getAddress()).toLowerCase();
        ids.cb = (
          await h
            .api(app, bob)
            .post('/commitments', {
              title: 'Migrate Project B to Library A 2.0',
              sponsorProjectId: ids.b,
              upstreamProjectId: ids.a,
              downstreamProjectId: ids.b,
              trigger: { eventType: 'BREAKING_CHANGE' },
              conditions: {
                minSeverity: 'HIGH',
                requiredApprovals: 1,
                deadlineDays: 30,
              },
              action: {
                amount: '1000',
                tokenSymbol: 'tUSD',
                tokenAddress: token,
              },
              milestones: [
                {
                  title: 'Port to the 2.0 client API',
                  amount: '600',
                  deadlineDays: 30,
                  requiredApprovals: 1,
                },
                {
                  title: 'Remove the 1.x compatibility shims',
                  amount: '400',
                  deadlineDays: 30,
                  requiredApprovals: 1,
                },
              ],
            })
            .expect(201)
        ).body.id;
        const reg = await registration(bob, ids.cb);
        const tx = await registerOnChain(w.bob, reg);
        txs.registerB = tx.hash.toLowerCase();
        await settle();
        const cb = await commitment(ids.cb);
        expect(cb.onchainRegisteredTxHash).toBe(txs.registerB);
        onchain.cb = cb.onchainId!;
        await send(as(d.registry, w.bob), 'activate', onchain.cb);
        await settle();
        expect(await commitment(ids.cb)).toMatchObject({
          status: 'ACTIVE',
          onchainStatus: 'ACTIVE',
        });
      });

      it('11. only Library A maintainers are registered as approvers on-chain', async () => {
        const approvers = (
          (await d.registry.getFunction('approversOf')(onchain.cb)) as string[]
        ).map((a) => a.toLowerCase());
        expect([...approvers].sort()).toEqual(
          [alice.address, erin.address].map((a) => a.toLowerCase()).sort(),
        );
        for (const outsider of [w.bob, w.dave, w.carol])
          expect(
            await d.registry.getFunction('isApprover')(
              onchain.cb,
              outsider.address,
            ),
          ).toBe(false);
      });

      it('7. B funds the escrow, partially at first (500 of 1000 tUSD)', async () => {
        await send(
          as(d.token, w.bob),
          'approve',
          await d.escrow.getAddress(),
          MaxUint256,
        );
        const deposit = await send(
          as(d.escrow, w.bob),
          'deposit',
          onchain.cb,
          USD(500),
        );
        txs.depositB1 = deposit.hash.toLowerCase();
        await settle();
        expect(await commitment(ids.cb)).toMatchObject({
          fundingStatus: 'PARTIALLY_FUNDED',
        });
      });

      it('17. C creates a child commitment linked to B’s milestone 1, funded and active', async () => {
        const token = (await d.token.getAddress()).toLowerCase();
        ids.cc = (
          await h
            .api(app, carol)
            .post('/commitments', {
              title: 'Migrate Project C once Project B ships Library A 2.0',
              sponsorProjectId: ids.c,
              upstreamProjectId: ids.b,
              downstreamProjectId: ids.c,
              trigger: { eventType: 'MIGRATION_COMPLETED' },
              conditions: { requiredApprovals: 1, deadlineDays: 14 },
              action: {
                amount: '300',
                tokenSymbol: 'tUSD',
                tokenAddress: token,
              },
            })
            .expect(201)
        ).body.id;
        await h
          .api(app, carol)
          .post(`/commitments/${ids.cc}/activate`)
          .expect(200);
        const reg = await registration(
          carol,
          ids.cc,
          `?parentCommitmentId=${ids.cb}&parentMilestone=1`,
        );
        expect(reg.params.parentId).toBe(onchain.cb.toString());
        await registerOnChain(w.carol, reg);
        await settle();
        const cc = await commitment(ids.cc);
        expect(cc).toMatchObject({
          onchainParentId: onchain.cb,
          onchainParentMilestone: 1,
        });
        onchain.cc = cc.onchainId!;
        await send(as(d.registry, w.carol), 'activate', onchain.cc);
        await send(
          as(d.token, w.carol),
          'approve',
          await d.escrow.getAddress(),
          MaxUint256,
        );
        await send(as(d.escrow, w.carol), 'deposit', onchain.cc, USD(300));
        await settle();
        expect(await commitment(ids.cc)).toMatchObject({
          status: 'ACTIVE',
          onchainStatus: 'ACTIVE',
          fundingStatus: 'FUNDED',
        });
        // The parent has released nothing: the contract refuses an early reaction.
        await expect(
          as(d.registry, w.relayer)
            .getFunction('triggerByParent')
            .staticCall(onchain.cc),
        ).rejects.toThrow(/ParentMilestoneNotReleased/);
      });
    });

    describe('Library A release → event adapter', () => {
      it('rejects unsigned and mis-signed deliveries without storing anything', async () => {
        await webhook('release', releasePayload, { signature: null }).expect(
          401,
        );
        await webhook('release', releasePayload, {
          signature: signWebhookBody(
            projectWebhookSecret(MASTER, ids.b!),
            JSON.stringify(releasePayload),
          ),
        }).expect(401);
        await webhook('release', releasePayload, {
          signature: `sha256=${'0'.repeat(64)}`,
        }).expect(401);
        expect(
          await prisma.client.event.count({ where: { projectId: ids.a } }),
        ).toBe(0);
        expect(
          await prisma.client.webhookDelivery.count({
            where: { eventName: 'release' },
          }),
        ).toBe(0);
      });

      it('2–4. processes the signed critical release, verifies it on GitHub and finds the affected projects', async () => {
        const res = await webhook('release', releasePayload, {
          delivery: 'gh-release-v2',
        }).expect(202);
        expect(res.body.status).toBe('processed');
        ids.eventA = res.body.eventId;
        const event = await prisma.client.event.findUniqueOrThrow({
          where: { id: ids.eventA },
        });
        expect(event).toMatchObject({
          projectId: ids.a,
          type: 'BREAKING_CHANGE',
          severity: 'CRITICAL',
          version: 'v2.0.0',
          previousVersion: '1.9.0',
          source: 'GITHUB',
          registeredById: null,
          verificationStatus: 'VERIFIED',
        });
        const impact = event.impactSummary as {
          affectedProjects: {
            projectId: string;
            depth: number;
            verdict: string;
            viaProjectId?: string;
          }[];
          unaffectedProjects: { projectId: string; reason: string }[];
          triggeredCommitmentIds: string[];
        };
        expect(impact.affectedProjects).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              projectId: ids.b,
              depth: 1,
              verdict: 'AFFECTED',
            }),
            expect.objectContaining({
              projectId: ids.c,
              depth: 2,
              viaProjectId: ids.b,
            }),
          ]),
        );
        expect(impact.unaffectedProjects.map((p) => p.projectId)).toEqual([
          ids.d,
        ]);
        // 8. Only B's commitment triggers; C waits for B's migration.
        expect(impact.triggeredCommitmentIds).toEqual([ids.cb]);
        expect((await commitment(ids.cb)).status).toBe('TRIGGERED');
        expect((await commitment(ids.cc)).status).toBe('ACTIVE');
        expect(
          await prisma.client.notification.count({
            where: { userId: bob.id, entityId: ids.cb },
          }),
        ).toBeGreaterThan(0);
      });

      it('treats duplicate and re-sent deliveries of the same release as one event', async () => {
        const again = await webhook('release', releasePayload, {
          delivery: 'gh-release-v2',
        }).expect(202);
        expect(again.body).toMatchObject({
          status: 'duplicate',
          eventId: ids.eventA,
        });
        const resent = await webhook('release', releasePayload, {
          delivery: 'gh-release-v2-redelivered',
        }).expect(202);
        expect(resent.body).toMatchObject({
          status: 'processed',
          eventId: ids.eventA,
        });
        expect(
          await prisma.client.event.count({ where: { projectId: ids.a } }),
        ).toBe(1);
        expect((await commitment(ids.cb)).triggeredByEventId).toBe(ids.eventA);
      });

      it('8. the oracle triggers B on-chain only for the verified event', async () => {
        const tick = await relayer.tick();
        const trigger = tick!.actions.find((a) => a.commitmentId === ids.cb)!;
        expect(trigger).toMatchObject({
          action: 'trigger',
          txHash: expect.stringMatching(/^0x/),
        });
        txs.triggerB = trigger.txHash!;
        // C is not eligible: its parent has not paid anything.
        expect(tick!.actions.some((a) => a.commitmentId === ids.cc)).toBe(
          false,
        );
        await settle();
        expect(await commitment(ids.cb)).toMatchObject({
          onchainStatus: 'TRIGGERED',
        });
        expect(await milestoneStatuses(ids.cb)).toEqual(['OPEN', 'OPEN']);
        const chainB = await d.registry.getFunction('getCommitment')(
          onchain.cb,
        );
        expect(chainB.triggerRef).toBe(
          `0x${ids.eventA.replace(/-/g, '')}${'0'.repeat(32)}`,
        );
      });
    });

    describe('Contributor and maintainer', () => {
      it('9–10. the contributor submits the PR; its GitHub metadata is stored as evidence', async () => {
        // Only B's maintainers may submit B's migration.
        await h
          .api(app, mallory)
          .post(`/commitments/${ids.cb}/migrations`, {
            prUrl: 'https://github.com/ps-blk-01/project-b/pull/42',
          })
          .expect(403);
        const pr = await h
          .api(app, dave)
          .post(`/commitments/${ids.cb}/migrations`, {
            prUrl: 'https://github.com/ps-blk-01/project-b/pull/42',
            milestoneIndex: 0,
          })
          .expect(201);
        ids.pr = pr.body.id;
        expect(pr.body).toMatchObject({
          metadataStatus: 'FETCHED',
          merged: true,
          prState: 'closed',
          githubAuthor: 'dave-dev',
          headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
        });
      });

      it('13. refuses self-approval, downstream approval and outsiders', async () => {
        const approve = (user: TestUser) =>
          h
            .api(app, user)
            .post(`/migrations/${ids.pr}/approvals`, { decision: 'APPROVE' });
        expect((await approve(dave).expect(403)).body.message).toMatch(
          /your own submission/,
        );
        expect((await approve(bob).expect(403)).body.message).toMatch(
          /downstream project cannot review/,
        );
        expect((await approve(mallory).expect(403)).body.message).toMatch(
          /upstream or sponsor/,
        );
        expect((await approve(carol).expect(403)).body.message).toMatch(
          /upstream or sponsor/,
        );
        expect(
          await prisma.client.approval.count({
            where: { migrationPrId: ids.pr },
          }),
        ).toBe(0);
        // A signature from a non-approver wallet is refused too.
        const typed = (
          await h
            .api(app, erin)
            .get(`/chain/migrations/${ids.pr}/release-approval`)
            .expect(200)
        ).body.typedData;
        const forged = await w.bob.signTypedData(
          typed.domain,
          typed.types,
          typed.message,
        );
        await h
          .api(app, erin)
          .post(`/migrations/${ids.pr}/approvals`, {
            decision: 'APPROVE',
            releaseSignature: forged,
          })
          .expect(400);
      });

      it('12. the Library A maintainer approves with an EIP-712 release signature', async () => {
        const typed = (
          await h
            .api(app, erin)
            .get(`/chain/migrations/${ids.pr}/release-approval`)
            .expect(200)
        ).body.typedData;
        expect(typed.domain).toMatchObject({
          name: 'NEXORA Escrow',
          version: '2',
          chainId: 31337,
          verifyingContract: (await d.escrow.getAddress()).toLowerCase(),
        });
        expect(typed.message).toMatchObject({
          milestoneIndex: '0',
          amount: USD(600).toString(),
        });
        const signature = await w.erin.signTypedData(
          typed.domain,
          typed.types,
          typed.message,
        );
        const approved = await h
          .api(app, erin)
          .post(`/migrations/${ids.pr}/approvals`, {
            decision: 'APPROVE',
            releaseSignature: signature,
          })
          .expect(201);
        expect(approved.body.execution).toMatchObject({
          status: 'PENDING',
          milestoneIndex: 0,
          amount: '600',
          recipientAddress: dave.address,
        });
        ids.exec1 = approved.body.execution.id;
        expect((await commitment(ids.cb)).status).toBe('APPROVED');
      });
    });

    describe('Smart contract settlement', () => {
      it('refuses to release a milestone the escrow cannot cover (500 held, 600 needed)', async () => {
        const tick = await relayer.tick();
        const release = tick!.actions.find((a) => a.action === 'release')!;
        expect(release.skipped).toMatch(
          /escrow holds 500 tUSD; milestone 1 needs 600/i,
        );
        const pkg = (
          await h
            .api(app, erin)
            .get(`/chain/executions/${ids.exec1}/release-package`)
            .expect(200)
        ).body;
        expect(pkg.ready).toBe(false);
        // The contract itself refuses it, whatever the server thinks.
        const [m0] = await d.registry.getFunction('milestonesOf')(onchain.cb);
        const sig = await prisma.client.releaseSignature.findFirstOrThrow({
          where: { migrationPrId: ids.pr },
        });
        await expect(
          as(d.escrow, w.relayer)
            .getFunction('release')
            .staticCall(
              onchain.cb,
              0n,
              `0x${ids.pr.replace(/-/g, '')}${'0'.repeat(32)}`,
              m0.expiresAt,
              [w.erin.address],
              [sig.signature],
            ),
        ).rejects.toThrow(/InsufficientEscrow/);
        expect(
          await prisma.client.execution.findUniqueOrThrow({
            where: { id: ids.exec1 },
          }),
        ).toMatchObject({
          status: 'PENDING',
        });
        expect((await commitment(ids.cc)).status).toBe('ACTIVE');
      });

      it('7. B tops the escrow up to the full 1000 tUSD', async () => {
        const deposit = await send(
          as(d.escrow, w.bob),
          'deposit',
          onchain.cb,
          USD(500),
        );
        txs.depositB2 = deposit.hash.toLowerCase();
        await settle();
        expect(await commitment(ids.cb)).toMatchObject({
          fundingStatus: 'FUNDED',
        });
      });

      it('a release that reverts on-chain fails the execution and does not move the child', async () => {
        // Hold the release in the mempool, then let an admin pause land first.
        await chain.provider.send('evm_setAutomine', [false]);
        try {
          const tick = await relayer.tick();
          const release = tick!.actions.find((a) => a.action === 'release')!;
          expect(release.txHash).toMatch(/^0x/);
          txs.failedRelease = release.txHash!;
          const pause = await d.escrow.getFunction('pause')({
            maxPriorityFeePerGas: 50n * 10n ** 9n,
            maxFeePerGas: 500n * 10n ** 9n,
          });
          await chain.provider.send('evm_mine', []);
          const [pauseReceipt, releaseReceipt] = await Promise.all([
            chain.provider.getTransactionReceipt(pause.hash),
            chain.provider.getTransactionReceipt(txs.failedRelease),
          ]);
          expect(pauseReceipt!.status).toBe(1);
          expect(releaseReceipt!.status).toBe(0);
        } finally {
          await chain.provider.send('evm_setAutomine', [true]);
        }
        expect(
          await prisma.client.execution.findUniqueOrThrow({
            where: { id: ids.exec1 },
          }),
        ).toMatchObject({
          status: 'SUBMITTED',
        });
        await settle();
        await relayer.reconcile();
        expect(
          await prisma.client.execution.findUniqueOrThrow({
            where: { id: ids.exec1 },
          }),
        ).toMatchObject({
          status: 'FAILED',
          failureReason: expect.stringMatching(/reverted/),
        });
        expect((await commitment(ids.cb)).status).toBe('APPROVED');
        expect(await milestoneStatuses(ids.cb)).toEqual(['OPEN', 'OPEN']);
        expect(await balanceOf(w.dave.address)).toBe(0n);
        // No payment, so no chain reaction.
        expect(await reactionEvents()).toHaveLength(0);
        expect(await commitment(ids.cc)).toMatchObject({
          status: 'ACTIVE',
          onchainStatus: 'ACTIVE',
        });
        await send(d.escrow, 'unpause');
      });

      it('retries the failed release once, for upstream or sponsor maintainers only', async () => {
        await h
          .api(app, dave)
          .post(`/executions/${ids.exec1}/retry`)
          .expect(403);
        await h
          .api(app, mallory)
          .post(`/executions/${ids.exec1}/retry`)
          .expect(403);
        const retry = await h
          .api(app, erin)
          .post(`/executions/${ids.exec1}/retry`)
          .expect(201);
        expect(retry.body).toMatchObject({
          status: 'PENDING',
          milestoneIndex: 0,
          amount: '600',
        });
        ids.exec2 = retry.body.id;
        // A second retry would pay the milestone twice.
        expect(
          (
            await h
              .api(app, erin)
              .post(`/executions/${ids.exec1}/retry`)
              .expect(409)
          ).body.message,
        ).toMatch(/already has a release/);
      });

      it('14–15. releases milestone 1 on-chain; the child waits for finality', async () => {
        const tick = await relayer.tick();
        const release = tick!.actions.find((a) => a.action === 'release')!;
        expect(release.txHash).toMatch(/^0x/);
        txs.release = release.txHash!;
        // Mined but not final: nothing is recorded as paid, the child stays put.
        await listener.poll();
        expect(
          await prisma.client.execution.findUniqueOrThrow({
            where: { id: ids.exec2 },
          }),
        ).toMatchObject({
          status: 'SUBMITTED',
        });
        expect(await reactionEvents()).toHaveLength(0);
        expect((await commitment(ids.cc)).status).toBe('ACTIVE');
        const early = await relayer.tick();
        expect(early!.actions.some((a) => a.commitmentId === ids.cc)).toBe(
          false,
        );

        await settle();
        const receipt = await chain.provider.getTransactionReceipt(txs.release);
        expect(receipt!.status).toBe(1);
        const logNames = await prisma.client.processedLog.findMany({
          where: { txHash: txs.release },
          select: { eventName: true, outcome: true },
        });
        expect(logNames.map((l) => l.eventName)).toEqual(
          expect.arrayContaining(['FundsReleased', 'MilestoneReleased']),
        );
        expect(logNames.every((l) => l.outcome !== 'REJECTED')).toBe(true);
        expect(
          await prisma.client.execution.findUniqueOrThrow({
            where: { id: ids.exec2 },
          }),
        ).toMatchObject({
          status: 'CONFIRMED',
          txHash: txs.release,
        });
        expect(await balanceOf(w.dave.address)).toBe(USD(600));
        expect(await milestoneStatuses(ids.cb)).toEqual(['RELEASED', 'OPEN']);
        expect(
          await prisma.client.escrowRecord.findFirstOrThrow({
            where: { commitmentId: ids.cb, type: 'RELEASE' },
          }),
        ).toMatchObject({
          status: 'CONFIRMED',
          milestoneIndex: 0,
          txHash: txs.release,
          toAddress: dave.address,
        });
      });

      it('16. deposited = released + refunded + held, off-chain and on-chain', async () => {
        const funding = (
          await h
            .api(app, bob)
            .get(`/commitments/${ids.cb}/funding`)
            .expect(200)
        ).body;
        expect(funding.balances).toMatchObject({
          deposited: '1000',
          released: '600',
          refunded: '0',
          held: '400',
          invariantHolds: true,
        });
        const acct = await d.escrow.getFunction('accountOf')(onchain.cb);
        const held = (await d.escrow.getFunction('heldBalance')(
          onchain.cb,
        )) as bigint;
        expect([acct.deposited, acct.released, acct.refunded, held]).toEqual([
          USD(1000),
          USD(600),
          0n,
          USD(400),
        ]);
        expect(acct.deposited).toBe(acct.released + acct.refunded + held);
        // Across both commitments, the escrow contract holds exactly what is unpaid.
        expect(await balanceOf(await d.escrow.getAddress())).toBe(
          USD(400) + USD(300),
        );
      });

      it('refuses to pay the same pull request twice', async () => {
        // Resubmitting the paid PR for milestone 2 is refused off-chain …
        const again = await h
          .api(app, dave)
          .post(`/commitments/${ids.cb}/migrations`, {
            prUrl: 'https://github.com/ps-blk-01/project-b/pull/42',
            milestoneIndex: 1,
          })
          .expect(409);
        expect(again.body.message).toMatch(/already submitted/);
        // … and replaying the mined release transaction is refused on-chain.
        const mined = await chain.provider.getTransaction(txs.release);
        await expect(
          chain.provider.call({
            to: mined!.to!,
            data: mined!.data,
            from: w.relayer.address,
          }),
        ).rejects.toThrow();
        expect(await balanceOf(w.dave.address)).toBe(USD(600));
      });
    });

    describe('Project C chain reaction', () => {
      it('18. C reacts automatically after the finalized parent release', async () => {
        const events = await reactionEvents();
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          source: 'CHAIN_REACTION',
          sourceExecutionId: ids.exec2,
        });
        const cc = await commitment(ids.cc);
        expect(cc).toMatchObject({
          status: 'TRIGGERED',
          triggeredByEventId: events[0]!.id,
        });
        const tick = await relayer.tick();
        const child = tick!.actions.find((a) => a.commitmentId === ids.cc)!;
        expect(child).toMatchObject({
          action: 'triggerByParent',
          txHash: expect.stringMatching(/^0x/),
        });
        txs.triggerC = child.txHash!;
        await settle();
        expect(await commitment(ids.cc)).toMatchObject({
          onchainStatus: 'TRIGGERED',
        });
        const chainC = await d.registry.getFunction('getCommitment')(
          onchain.cc,
        );
        // The child's trigger reference is the parent's execution reference: the PR.
        expect(chainC.triggerRef).toBe(
          `0x${ids.pr.replace(/-/g, '')}${'0'.repeat(32)}`,
        );
      });

      it('triggers the child exactly once', async () => {
        const again = await reaction.handleConfirmedExecution(ids.exec2);
        expect(again).toMatchObject({
          eventCreated: false,
          eventId: (await reactionEvents())[0]!.id,
        });
        const tick = await relayer.tick();
        expect(
          tick!.actions.some((a) => a.commitmentId === ids.cc && a.txHash),
        ).toBe(false);
        await expect(
          as(d.registry, w.relayer)
            .getFunction('triggerByParent')
            .staticCall(onchain.cc),
        ).rejects.toThrow(/InvalidStatus/);
        expect(await reactionEvents()).toHaveLength(1);
        expect(
          await prisma.client.chainTransaction.count({
            where: { commitmentId: ids.cc, kind: 'TRIGGER_BY_PARENT' },
          }),
        ).toBe(1);
        // Re-reading the whole chain records nothing twice.
        const before = await prisma.client.processedLog.count();
        await prisma.client.chainSyncState.delete({
          where: { key: listener.cursorKey },
        });
        const rescan = await listener.poll();
        expect(rescan).toMatchObject({ applied: 0, rejected: 0 });
        expect(await prisma.client.processedLog.count()).toBe(before);
        expect(await reactionEvents()).toHaveLength(1);
      });

      it('19. records the full transaction history and audit trail', async () => {
        const activityB = (
          await h
            .api(app, bob)
            .get(`/chain/commitments/${ids.cb}/activity`)
            .expect(200)
        ).body;
        const kinds = activityB.transactions.map(
          (t: { kind: string; status: string; txHash: string }) => [
            t.kind,
            t.status,
            t.txHash,
          ],
        );
        expect(kinds).toEqual([
          ['TRIGGER', 'CONFIRMED', txs.triggerB],
          ['RELEASE', 'FAILED', txs.failedRelease],
          ['RELEASE', 'CONFIRMED', txs.release],
        ]);
        const activityC = (
          await h
            .api(app, carol)
            .get(`/chain/commitments/${ids.cc}/activity`)
            .expect(200)
        ).body;
        expect(activityC.onchain).toMatchObject({
          parentId: onchain.cb.toString(),
          parentMilestone: 1,
          status: 'TRIGGERED',
        });
        expect(
          activityC.transactions.map(
            (t: { kind: string; status: string; txHash: string }) => [
              t.kind,
              t.status,
              t.txHash,
            ],
          ),
        ).toEqual([['TRIGGER_BY_PARENT', 'CONFIRMED', txs.triggerC]]);
        const audit = await prisma.client.auditLog.findMany({
          where: {
            action: {
              in: [
                'execution.failed',
                'execution.retried',
                'execution.confirmed',
              ],
            },
          },
          select: { action: true },
        });
        expect(audit.map((a) => a.action).sort()).toEqual([
          'execution.confirmed',
          'execution.failed',
          'execution.retried',
        ]);
      });
    });

    describe('Journey view (20–22)', () => {
      it('assembles A → B → C from persisted records, with honest provenance labels', async () => {
        // The same journey, whichever commitment it is opened from.
        const fromC = (
          await h
            .api(app, mallory)
            .get(`/commitments/${ids.cc}/journey`)
            .expect(200)
        ).body;
        const fromB = (
          await h
            .api(app, mallory)
            .get(`/commitments/${ids.cb}/journey`)
            .expect(200)
        ).body;
        expect(fromB.root.id).toBe(fromC.root.id);
        const root = fromC.root;
        expect(root).toMatchObject({
          kind: 'event',
          id: ids.eventA,
          project: { id: ids.a, name: 'Library A' },
          provenance: 'GITHUB_VERIFIED',
          // Verified by the test's GitHub stand-in, and labelled so: never "GitHub".
          verificationAuthority: 'LOCAL_GITHUB_STANDIN',
          verifiedVia: 'github-standin.test',
          provenanceLabel: expect.stringContaining('local GitHub stand-in'),
          automated: true,
          severity: 'CRITICAL',
        });
        // Project B's maintainers were notified, by event and by commitment.
        const notified = root.notifications as {
          type: string;
          entityId: string;
          recipients: number;
        }[];
        expect(
          notified.find((n) => n.type === 'EVENT_AFFECTS_PROJECT')?.recipients,
        ).toBeGreaterThan(0);
        expect(
          notified.find(
            (n) => n.type === 'COMMITMENT_TRIGGERED' && n.entityId === ids.cb,
          )?.recipients,
        ).toBeGreaterThan(0);
        // B's WHEN/IF results against Library A's release, condition by condition.
        const cond = root.commitments[0].conditionResults;
        expect(cond.eligible).toBe(true);
        expect(
          cond.when.map((c: { condition: string }) => c.condition),
        ).toEqual(['upstream', 'eventType']);
        expect(cond.if.every((c: { passed: boolean }) => c.passed)).toBe(true);
        expect(cond.severity).toMatchObject({ passed: true });
        expect(cond.versionCompatibility).toMatchObject({ passed: true });
        expect(
          root.impact.unaffectedProjects.map(
            (p: { projectId: string }) => p.projectId,
          ),
        ).toEqual([ids.d]);
        const [b] = root.commitments;
        expect(b).toMatchObject({
          id: ids.cb,
          network: { chainId: 31337, name: 'Local Hardhat' },
          funding: {
            balances: {
              deposited: '1000',
              released: '600',
              held: '400',
              invariantHolds: true,
            },
          },
        });
        expect(b.milestones.map((m: { status: string }) => m.status)).toEqual([
          'RELEASED',
          'OPEN',
        ]);
        expect(b.migrations[0]).toMatchObject({
          merged: true,
          metadataStatus: 'FETCHED',
        });
        expect(b.migrations[0].approvals).toEqual([
          expect.objectContaining({
            decision: 'APPROVE',
            signed: true,
            approverProject: expect.objectContaining({ id: ids.a }),
          }),
        ]);
        expect(
          b.executions.map((x: { status: string; txHash: string }) => [
            x.status,
            x.txHash,
          ]),
        ).toEqual([
          ['FAILED', txs.failedRelease],
          ['CONFIRMED', txs.release],
        ]);
        expect(b.executions[0].reactions).toEqual([]);
        const [reactionEvent] = b.executions[1].reactions;
        expect(reactionEvent).toMatchObject({
          provenance: 'CHAIN_REACTION',
          automated: true,
          project: { id: ids.b },
          sourceExecution: { id: ids.exec2, txHash: txs.release },
        });
        expect(reactionEvent.commitments).toEqual([
          expect.objectContaining({
            id: ids.cc,
            status: 'TRIGGERED',
            onchain: expect.objectContaining({
              status: 'TRIGGERED',
              parentMilestone: 1,
              parentCommitment: {
                id: ids.cb,
                title: 'Migrate Project B to Library A 2.0',
              },
            }),
            transactions: [
              expect.objectContaining({
                kind: 'TRIGGER_BY_PARENT',
                status: 'CONFIRMED',
                txHash: txs.triggerC,
              }),
            ],
          }),
        ]);
      });
    });
  },
);
