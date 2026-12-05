/**
 * PS-BLK-01 acceptance scenario, Library A → Project B → Project C, run
 * against a REAL local chain and checked in the browser.
 *
 *   E2E_DATABASE_URL=postgresql://user@host:port/postgres node e2e/scenario.mjs
 *
 * Starts a Hardhat node with the NEXORA contracts deployed from the build
 * artifacts, the NestJS backend (listener, oracle and relayer on a schedule,
 * GitHub webhooks enabled), a local GitHub stand-in and the Vite app. Then:
 *
 *  1. Library A, Project B (on A ^1.4), Project C (on B) and Project D (on
 *     A ^2, unaffected) are registered; their maintainers sign in with
 *     Hardhat development keys.
 *  2. B's two-milestone commitment and C's child commitment (linked on-chain
 *     to B's milestone 1) are registered, activated and funded with
 *     transactions sent from the maintainers' wallets.
 *  3. A signed GitHub `release` webhook for v2.0.0 arrives (after an unsigned
 *     one is refused); the backend verifies it, B's commitment triggers, the
 *     oracle triggers it on-chain.
 *  4. The contributor submits the PR, a Library A maintainer approves with an
 *     EIP-712 signature, the relayer releases milestone 1, and C reacts.
 *  5. The browser opens C's chain of consequences and checks what it shows,
 *     and axe checks it against WCAG 2.2 A/AA.
 *  6. The browser opens the guided demo (/demo) and checks that each of its
 *     six steps shows this run's recorded values (transaction hashes read
 *     back from the chain, the escrow address, the PR, the approver), works
 *     from the keyboard, fits a phone screen and passes axe.
 *
 * KEEP_RUNNING=1 leaves the chain, API, GitHub stand-in and web app running
 * after the checks (Ctrl+C stops them and drops the scratch database), so the
 * recorded run can be browsed at /demo.
 *
 * GitHub is a local stand-in serving one repository's releases and one pull
 * request: event verification and PR metadata run their real code paths
 * against recorded answers, and the page labels them as GitHub-verified
 * because that is what the backend recorded. Nothing here talks to Polygon
 * Amoy or github.com.
 */
import { spawn, execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { Contract, ContractFactory, getBytes, HDNodeWallet, hexlify, JsonRpcProvider, Mnemonic, NonceManager, randomBytes } from 'ethers'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const { AxeBuilder } = require('@axe-core/playwright')

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER_URL = process.env.E2E_DATABASE_URL
if (!SERVER_URL) {
  console.error('Set E2E_DATABASE_URL to a PostgreSQL server the run may create a database on.')
  process.exit(2)
}
const pg = createRequire(path.join(ROOT, 'backend', 'package.json'))('pg')
const DB_NAME = `nexora_scenario_${Date.now().toString(36)}`
const DATABASE_URL = (() => {
  const u = new URL(SERVER_URL)
  u.pathname = `/${DB_NAME}`
  return u.toString()
})()
const CHAIN_PORT = Number(process.env.E2E_CHAIN_PORT ?? 8550)
const API_PORT = Number(process.env.E2E_API_PORT ?? 4110)
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5175)
const GITHUB_PORT = Number(process.env.E2E_GITHUB_PORT ?? 4196)
const BASE_URL = `http://localhost:${WEB_PORT}`
const API = `http://127.0.0.1:${API_PORT}/api`
const SHOTS = process.env.SCREENSHOT_DIR ?? 'e2e/screenshots/scenario'
mkdirSync(SHOTS, { recursive: true })
// A fresh random secret per run; never printed.
const WEBHOOK_MASTER = hexlify(randomBytes(32))

const OWNER = 'ps-demo'
const REPO_A_ID = 7001
const results = []
const children = []
const log = (...a) => console.log(...a)

// ─── Chain ──────────────────────────────────────────────────────────────────
// Hardhat's public development mnemonic: these keys hold only local test ETH.
const MNEMONIC = Mnemonic.fromPhrase('test test test test test test test test test test test junk')
const chainUrl = `http://127.0.0.1:${CHAIN_PORT}`
const provider = new JsonRpcProvider(chainUrl, 31337, { staticNetwork: true, pollingInterval: 200, cacheTimeout: -1 })
const key = (i) => HDNodeWallet.fromMnemonic(MNEMONIC, `m/44'/60'/0'/0/${i}`).connect(provider)
const admin = key(0)
const oracle = key(1)
const relayerKey = key(2)
const w = { alice: key(3), erin: key(4), bob: key(5), dave: key(6), carol: key(7), mallory: key(8) }

function start(name, cmd, args, opts) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, ...opts })
  let output = ''
  child.stdout.on('data', (d) => (output += d))
  child.stderr.on('data', (d) => (output += d))
  children.push({ name, child, output: () => output })
}
async function waitFor(url, init, what, ms = 90_000) {
  const deadline = Date.now() + ms
  for (;;) {
    try {
      const res = await fetch(url, init)
      if (res.status < 500) return
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error(`${what} did not start`)
    await new Promise((r) => setTimeout(r, 300))
  }
}
const artifact = (name) => JSON.parse(readFileSync(path.join(ROOT, 'blockchain', 'artifacts', 'contracts', `${name}.sol`, `${name}.json`), 'utf8'))
async function deploy() {
  const signer = new NonceManager(admin)
  const make = async (name, args) => {
    const { abi, bytecode } = artifact(name)
    const c = await new ContractFactory(abi, bytecode, signer).deploy(...args)
    await c.waitForDeployment()
    return new Contract(await c.getAddress(), abi, signer)
  }
  const startBlock = await provider.getBlockNumber()
  const registry = await make('CommitmentRegistry', [admin.address])
  const escrow = await make('EscrowManager', [admin.address, await registry.getAddress()])
  await (await registry.getFunction('bindEscrowManager')(await escrow.getAddress())).wait()
  await (await registry.getFunction('grantRole')(await registry.getFunction('TRIGGER_ROLE')(), oracle.address)).wait()
  const token = await make('MockERC20', ['NEXORA Test USD', 'TUSD', 6, 0n, admin.address])
  return { registry, escrow, token, startBlock }
}
const send = async (contract, wallet, fn, ...args) => (await (await contract.connect(wallet).getFunction(fn)(...args)).wait())

// ─── GitHub stand-in (recorded answers) ─────────────────────────────────────
function startGithub() {
  const releases = ['v1.9.0', 'v2.0.0']
  const server = http.createServer((req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const url = new URL(req.url, 'http://x')
    const m = new RegExp(`^/repos/${OWNER}/([^/]+)(/.*)?$`).exec(url.pathname)
    if (!m) return reply(404, { message: 'Not Found' })
    const [, repo, rest = ''] = m
    const html = `https://github.com/${OWNER}/${repo}`
    const ids = { 'library-a': REPO_A_ID, 'project-b': 7002, 'project-c': 7003, 'project-d': 7004 }
    if (rest === '' && ids[repo]) return reply(200, { id: ids[repo], full_name: `${OWNER}/${repo}`, archived: false, private: false, default_branch: 'main', html_url: html })
    const release = (tag) => ({ tag_name: tag, draft: false, prerelease: false, published_at: '2026-12-05T09:00:00Z', html_url: `${html}/releases/tag/${tag}` })
    if (repo === 'library-a' && rest === '/releases') return reply(200, releases.map(release))
    const tag = /^\/releases\/tags\/(.+)$/.exec(rest)?.[1]
    if (repo === 'library-a' && tag && releases.includes(decodeURIComponent(tag))) return reply(200, release(decodeURIComponent(tag)))
    if (repo === 'project-b' && rest === '/pulls/42')
      return reply(200, {
        title: 'Migrate to Library A 2.0',
        state: 'closed',
        merged: true,
        merged_at: '2026-12-05T12:00:00Z',
        html_url: `${html}/pull/42`,
        head: { sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' },
        base: { ref: 'main' },
        user: { login: 'dave-dev' },
        additions: 120,
        deletions: 80,
        changed_files: 9,
      })
    if (repo === 'project-b' && rest.startsWith('/pulls/42/reviews')) return reply(200, [{ state: 'APPROVED', user: { login: 'erin-dev' } }])
    return reply(404, { message: 'Not Found' })
  })
  return new Promise((resolve) => server.listen(GITHUB_PORT, '127.0.0.1', () => resolve(server)))
}

// ─── API client ─────────────────────────────────────────────────────────────
const tokens = {}
async function call(who, method, url, body, expected) {
  const res = await fetch(`${API}${url}`, {
    method,
    headers: { ...(tokens[who] ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await res.json().catch(() => null)
  if (expected !== undefined && res.status !== expected) throw new Error(`${method} ${url} → ${res.status} (expected ${expected}): ${JSON.stringify(json)}`)
  return { status: res.status, body: json }
}
async function signInApi(who) {
  const wallet = w[who]
  const walletAddress = wallet.address.toLowerCase()
  const nonce = (await call(who, 'POST', '/auth/nonce', { walletAddress }, 200)).body
  const verified = (await call(who, 'POST', '/auth/verify', { walletAddress, nonce: nonce.nonce, signature: await wallet.signMessage(nonce.message) }, 200)).body
  tokens[who] = verified.accessToken
}
async function until(what, fn, ms = 60_000) {
  const deadline = Date.now() + ms
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 500))
  }
}
const commitment = async (id) => (await call('alice', 'GET', `/commitments/${id}`, undefined, 200)).body
function webhook(event, body, { delivery, projectId, signature } = {}) {
  const raw = JSON.stringify(body)
  const secret = createHmac('sha256', WEBHOOK_MASTER).update(`nexora-github-webhook:${projectId}`).digest('hex')
  const sig = signature === undefined ? `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}` : signature
  return fetch(`${API}/webhooks/github`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-github-event': event, 'x-github-delivery': delivery, ...(sig ? { 'x-hub-signature-256': sig } : {}) },
    body: raw,
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }))
}
const assert = (cond, message) => {
  if (!cond) throw new Error(message)
}

async function step(name, fn) {
  const started = Date.now()
  try {
    await fn()
    results.push({ name, ok: true })
    log(`✔ ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`)
  } catch (error) {
    results.push({ name, ok: false })
    log(`✘ ${name}\n  ${error?.message ?? error}`)
    throw error
  }
}

// ─── Run ────────────────────────────────────────────────────────────────────
let browser
let miner
let github
let createdDb = false
const ids = {}
const txs = {}
try {
  log('Starting Hardhat node…')
  start('hardhat', 'npx', ['hardhat', 'node', '--port', String(CHAIN_PORT)], { cwd: path.join(ROOT, 'blockchain') })
  await waitFor(chainUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' }, 'Hardhat node')
  const d = await deploy()
  const escrowAddress = await d.escrow.getAddress()
  miner = setInterval(() => void provider.send('evm_mine', []).catch(() => {}), 700)
  github = await startGithub()

  const client = new pg.Client({ connectionString: SERVER_URL })
  await client.connect()
  await client.query(`CREATE DATABASE "${DB_NAME}"`)
  await client.end()
  createdDb = true
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: path.join(ROOT, 'backend'), env: { ...process.env, DATABASE_URL }, stdio: 'ignore' })

  log('Starting backend and Vite…')
  start('backend', 'node', ['dist/main.js'], {
    cwd: path.join(ROOT, 'backend'),
    env: {
      ...process.env,
      NODE_ENV: 'development',
      PORT: String(API_PORT),
      API_PREFIX: 'api',
      DATABASE_URL,
      CORS_ORIGINS: BASE_URL,
      JWT_SECRET: hexlify(randomBytes(32)),
      AUTH_RATE_LIMIT_PER_MINUTE: '500',
      GITHUB_API_URL: `http://127.0.0.1:${GITHUB_PORT}`,
      GITHUB_TOKEN: '',
      GITHUB_WEBHOOK_SECRET: WEBHOOK_MASTER,
      BLOCKCHAIN_ENABLED: 'true',
      CHAIN_ID: '31337',
      CHAIN_RPC_URL: chainUrl,
      CHAIN_PUBLIC_RPC_URL: chainUrl,
      CHAIN_EXPLORER_URL: '',
      COMMITMENT_REGISTRY_ADDRESS: (await d.registry.getAddress()).toLowerCase(),
      ESCROW_MANAGER_ADDRESS: escrowAddress.toLowerCase(),
      TEST_TOKEN_ADDRESS: (await d.token.getAddress()).toLowerCase(),
      CHAIN_START_BLOCK: String(d.startBlock),
      CHAIN_FINALITY: '2',
      CHAIN_POLL_INTERVAL_MS: '1000',
      // Local Hardhat development keys only.
      ORACLE_PRIVATE_KEY: oracle.privateKey,
      RELAYER_PRIVATE_KEY: relayerKey.privateKey,
      FAUCET_PRIVATE_KEY: admin.privateKey,
      FAUCET_AMOUNT: '2000',
    },
  })
  await waitFor(`${API}/health`, undefined, 'Backend')
  start('vite', 'npx', ['vite', '--port', String(WEB_PORT), '--strictPort'], {
    cwd: path.join(ROOT, 'frontend'),
    env: { ...process.env, VITE_DEV_API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}` },
  })
  await waitFor(BASE_URL, undefined, 'Vite')
  for (const who of Object.keys(w)) await signInApi(who)
  const token = (await d.token.getAddress()).toLowerCase()

  await step('Library A, Project B, C and D registered with their dependencies', async () => {
    const project = async (who, repo, extra = {}) =>
      (await call(who, 'POST', '/projects', { repositoryUrl: `https://github.com/${OWNER}/${repo}`, ...extra }, 201)).body
    const a = await project('alice', 'library-a', { name: 'Library A', ecosystem: 'NPM', packageName: '@ps-demo/library-a', payoutAddress: w.alice.address })
    assert(a.repositoryStatus === 'FOUND' && a.githubRepoId === String(REPO_A_ID), `Library A repository check: ${a.repositoryStatus}`)
    ids.a = a.id
    ids.b = (await project('bob', 'project-b', { name: 'Project B', payoutAddress: w.dave.address })).id
    ids.c = (await project('carol', 'project-c', { name: 'Project C', payoutAddress: w.carol.address })).id
    ids.d = (await project('mallory', 'project-d', { name: 'Project D', payoutAddress: w.mallory.address })).id
    await call('alice', 'POST', `/projects/${ids.a}/maintainers`, { walletAddress: w.erin.address }, 201)
    await call('bob', 'POST', `/projects/${ids.b}/maintainers`, { walletAddress: w.dave.address }, 201)
    for (const [who, up, down, versionRange] of [
      ['bob', ids.a, ids.b, '^1.4.0'],
      ['carol', ids.b, ids.c, '^1.0.0'],
      ['mallory', ids.a, ids.d, '^2.0.0'],
    ])
      await call(who, 'POST', '/dependencies', { upstreamProjectId: up, downstreamProjectId: down, versionRange }, 201)
  })

  const registerOnChain = async (who, id, query = '') => {
    const reg = (await call(who, 'GET', `/chain/commitments/${id}/registration${query}`, undefined, 200)).body
    assert(reg.blockers.length === 0, `registration blockers: ${reg.blockers.join('; ')}`)
    await send(d.registry, w[who], 'registerWithMilestones', { ...reg.params, settlementWindow: 0, requiredApprovals: 0 }, reg.milestones.map((m) => ({ amount: m.amount, settlementWindow: m.settlementWindow, requiredApprovals: m.requiredApprovals })), reg.parentMilestone)
    const linked = await until(`${id} linked on-chain`, async () => ((await commitment(id)).onchainId ? await commitment(id) : null))
    return linked.onchainId
  }

  await step('B commits 1000 tUSD in two milestones and funds the escrow on-chain', async () => {
    ids.cb = (
      await call('bob', 'POST', '/commitments', {
        title: 'Migrate Project B to Library A 2.0',
        sponsorProjectId: ids.b,
        upstreamProjectId: ids.a,
        downstreamProjectId: ids.b,
        trigger: { eventType: 'BREAKING_CHANGE' },
        conditions: { minSeverity: 'HIGH', requiredApprovals: 1, deadlineDays: 30 },
        action: { amount: '1000', tokenSymbol: 'tUSD', tokenAddress: token },
        milestones: [
          { title: 'Port to the 2.0 client API', amount: '600', deadlineDays: 30, requiredApprovals: 1 },
          { title: 'Remove the 1.x compatibility shims', amount: '400', deadlineDays: 30, requiredApprovals: 1 },
        ],
      }, 201)
    ).body.id
    const onchainId = await registerOnChain('bob', ids.cb)
    await send(d.registry, w.bob, 'activate', onchainId)
    await send(d.token, admin, 'mint', w.bob.address, 1000n * 10n ** 6n)
    await send(d.token, w.bob, 'approve', escrowAddress, 1000n * 10n ** 6n)
    txs.depositB = (await send(d.escrow, w.bob, 'deposit', onchainId, 1000n * 10n ** 6n)).hash
    await until('B funded', async () => {
      const c = await commitment(ids.cb)
      return c.status === 'ACTIVE' && c.fundingStatus === 'FUNDED'
    })
  })

  await step('C commits 300 tUSD as an on-chain child of B’s milestone 1', async () => {
    ids.cc = (
      await call('carol', 'POST', '/commitments', {
        title: 'Migrate Project C once Project B ships Library A 2.0',
        sponsorProjectId: ids.c,
        upstreamProjectId: ids.b,
        downstreamProjectId: ids.c,
        trigger: { eventType: 'MIGRATION_COMPLETED' },
        conditions: { requiredApprovals: 1, deadlineDays: 14 },
        action: { amount: '300', tokenSymbol: 'tUSD', tokenAddress: token },
      }, 201)
    ).body.id
    await call('carol', 'POST', `/commitments/${ids.cc}/activate`, undefined, 200)
    const onchainId = await registerOnChain('carol', ids.cc, `?parentCommitmentId=${ids.cb}&parentMilestone=1`)
    await send(d.registry, w.carol, 'activate', onchainId)
    await send(d.token, admin, 'mint', w.carol.address, 300n * 10n ** 6n)
    await send(d.token, w.carol, 'approve', escrowAddress, 300n * 10n ** 6n)
    await send(d.escrow, w.carol, 'deposit', onchainId, 300n * 10n ** 6n)
    await until('C funded', async () => {
      const c = await commitment(ids.cc)
      return c.onchainStatus === 'ACTIVE' && c.fundingStatus === 'FUNDED'
    })
  })

  const release = {
    action: 'published',
    release: {
      id: 99001,
      tag_name: 'v2.0.0',
      name: 'Library A 2.0.0',
      body: 'Critical security release. BREAKING CHANGE: the legacy client API is removed.',
      html_url: `https://github.com/${OWNER}/library-a/releases/tag/v2.0.0`,
      draft: false,
      prerelease: false,
      published_at: '2026-12-05T09:00:00Z',
    },
    repository: { id: REPO_A_ID, full_name: `${OWNER}/library-a` },
  }

  await step('Library A’s v2.0.0 webhook: unsigned refused, signed processed, duplicate ignored', async () => {
    const unsigned = await webhook('release', release, { delivery: 'scenario-unsigned', projectId: ids.a, signature: null })
    assert(unsigned.status === 401, `unsigned delivery → ${unsigned.status}`)
    const processed = await webhook('release', release, { delivery: 'scenario-release', projectId: ids.a })
    assert(processed.status === 202 && processed.body.status === 'processed', `signed delivery → ${JSON.stringify(processed.body)}`)
    ids.event = processed.body.eventId
    const dup = await webhook('release', release, { delivery: 'scenario-release', projectId: ids.a })
    assert(dup.body.status === 'duplicate', `duplicate delivery → ${dup.body.status}`)
    const event = (await call('alice', 'GET', `/events/${ids.event}`, undefined, 200)).body
    assert(event.verificationStatus === 'VERIFIED' && event.severity === 'CRITICAL', `event ${event.verificationStatus} ${event.severity}`)
    assert((await commitment(ids.cc)).status === 'ACTIVE', 'C must not react to Library A directly')
    await until('B triggered on-chain by the oracle', async () => (await commitment(ids.cb)).onchainStatus === 'TRIGGERED')
  })

  await step('contributor submits the PR; self-approval refused; Library A maintainer signs the release', async () => {
    ids.pr = (await call('dave', 'POST', `/commitments/${ids.cb}/migrations`, { prUrl: `https://github.com/${OWNER}/project-b/pull/42`, milestoneIndex: 0 }, 201)).body.id
    await call('dave', 'POST', `/migrations/${ids.pr}/approvals`, { decision: 'APPROVE' }, 403)
    await call('bob', 'POST', `/migrations/${ids.pr}/approvals`, { decision: 'APPROVE' }, 403)
    const typed = (await call('erin', 'GET', `/chain/migrations/${ids.pr}/release-approval`, undefined, 200)).body.typedData
    const releaseSignature = await w.erin.signTypedData(typed.domain, typed.types, typed.message)
    await call('erin', 'POST', `/migrations/${ids.pr}/approvals`, { decision: 'APPROVE', releaseSignature }, 201)
  })

  await step('milestone 1 is paid on-chain and C reacts through triggerByParent', async () => {
    const before = await d.token.getFunction('balanceOf')(w.dave.address)
    const paid = await until('release confirmed', async () => {
      const list = (await call('alice', 'GET', `/executions?commitmentId=${ids.cb}`, undefined, 200)).body.items
      return list.find((x) => x.status === 'CONFIRMED')
    }, 90_000)
    txs.release = paid.txHash
    const receipt = await provider.getTransactionReceipt(paid.txHash)
    assert(receipt.status === 1, 'release receipt status')
    const after = await d.token.getFunction('balanceOf')(w.dave.address)
    assert(after - before === 600n * 10n ** 6n, `contributor received ${after - before}`)
    await until('C triggered on-chain', async () => {
      const c = await commitment(ids.cc)
      return c.status === 'TRIGGERED' && c.onchainStatus === 'TRIGGERED'
    }, 90_000)
    const funding = (await call('bob', 'GET', `/commitments/${ids.cb}/funding`, undefined, 200)).body.balances
    assert(funding.deposited === '1000' && funding.released === '600' && funding.held === '400' && funding.invariantHolds, `B balances ${JSON.stringify(funding)}`)
  })

  log('Opening the browser…')
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: Number(process.env.E2E_DSF ?? 1) })
  await context.exposeFunction('__sign', (hex) => w.mallory.signMessage(getBytes(hex)))
  await context.addInitScript((address) => {
    window.ethereum = {
      isMetaMask: true,
      async request({ method, params }) {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [address]
        if (method === 'eth_chainId') return '0x7a69'
        if (method === 'personal_sign') return window.__sign(params[0])
        throw Object.assign(new Error('Unsupported in this read-only check'), { code: 4200 })
      },
      on() {},
      removeListener() {},
    }
  }, w.mallory.address.toLowerCase())
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const consoleErrors = []
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()))

  await step('the chain of consequences shows A → B → C with honest labels (browser)', async () => {
    await page.goto(BASE_URL)
    await page.getByRole('button', { name: /connect wallet/i }).first().click()
    await page.getByRole('button', { name: /account menu/i }).waitFor()
    await page.goto(`${BASE_URL}/commitments/${ids.cc}`)
    await page.getByRole('link', { name: 'Chain of consequences' }).click()
    await page.getByRole('heading', { name: 'Chain of consequences', level: 1 }).waitFor()
    const list = page.getByRole('list', { name: 'Chain of consequences' })
    await list.waitFor()
    const steps = list.locator(':scope > li')
    assert((await steps.count()) === 4, `expected 4 steps, saw ${await steps.count()}`)
    await page.waitForLoadState('networkidle')
    await page.screenshot({ path: `${SHOTS}/journey.png`, fullPage: true })
    const text = await list.innerText()
    for (const expected of [
      'Step 1 · Event',
      'GitHub-verified',
      'Delivered automatically (signed GitHub webhook)',
      '1.9.0 → v2.0.0',
      'Project D',
      'Step 2 · Commitment',
      'Local Hardhat · chain 31337',
      'Deposited = released + refunded + held: holds',
      'EIP-712 release signature',
      'GitHub metadata: merged, author dave-dev',
      'Step 3 · Event',
      'Chain reaction',
      'Created automatically by the reaction engine',
      'Step 4 · Commitment',
      'Trigger by parent',
    ])
      assert(text.includes(expected), `journey page lacks "${expected}"`)
    assert(!/Polygon Amoy/.test(text), 'the journey must not mention Polygon Amoy')
    assert(text.includes(`${txs.release.slice(0, 10)}…${txs.release.slice(-8)}`), 'release transaction hash not shown')
  })

  await step('axe: no WCAG 2.2 A/AA violations on the journey page', async () => {
    const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']).analyze()
    assert(result.violations.length === 0, result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`).join('; '))
    assert(consoleErrors.length === 0, `console errors: ${consoleErrors.join(' | ')}`)
  })

  await step('guided demo: all six steps show this run’s recorded values (browser)', async () => {
    // Independent evidence, read from the chain rather than from the page's own API.
    const journeyC = (await call('alice', 'GET', `/commitments/${ids.cc}/journey`, undefined, 200)).body
    const childNode = journeyC.root.commitments[0].executions.find((x) => x.status === 'CONFIRMED').reactions[0].commitments[0]
    txs.childTrigger = childNode.transactions.find((t) => t.kind === 'TRIGGER_BY_PARENT' && t.status === 'CONFIRMED')?.txHash
    assert(txs.childTrigger, 'no confirmed triggerByParent transaction recorded for C')
    for (const [name, hash, to] of [
      ['deposit', txs.depositB, escrowAddress],
      ['release', txs.release, escrowAddress],
      ['triggerByParent', txs.childTrigger, await d.registry.getAddress()],
    ]) {
      const receipt = await provider.getTransactionReceipt(hash)
      assert(receipt?.status === 1 && receipt.to.toLowerCase() === to.toLowerCase(), `${name} ${hash} is not a successful transaction to ${to}`)
    }

    await page.goto(BASE_URL)
    await page.getByRole('navigation', { name: /main|primary|sidebar/i }).first().getByRole('link', { name: 'Guided demo' }).click()
    await page.getByRole('heading', { name: 'Guided demo: Chain of Consequences', level: 1 }).waitFor()
    await page.getByTestId('demo-step-settle').waitFor()
    await page.waitForLoadState('networkidle')
    assert(new URL(page.url()).pathname === '/demo', `demo URL ${page.url()}`)
    const expected = {
      register: ['Library A', 'Project B', 'Project C', 'github.com/ps-demo/library-a', 'Depends on Library A (^1.4.0)', 'Depends on Project B (^1.0.0)', 'Exists on GitHub'],
      commit: ['WHEN', 'IF', 'THEN', 'Breaking change in Library A', 'severity is High or higher', 'Project B pays 1,000 tUSD', '1 authorised maintainer approval', 'days after trigger', 'Port to the 2.0 client API — 600 tUSD', 'Remove the 1.x compatibility shims — 400 tUSD'],
      escrow: ['1,000 tUSD', 'Local Hardhat · chain 31337', 'On-chain', txs.depositB, escrowAddress.toLowerCase(), token, 'Deposited = released + refunded + held'],
      event: ['Library A 2.0.0', '1.9.0 → v2.0.0', 'GitHub-verified', 'Delivered automatically by a signed GitHub webhook', 'Verified', 'Affected downstream projects (2)', 'Project B direct, ^1.4.0', 'Project C transitive, depth 2', 'Not affected (1)', 'Project D'],
      migrate: [`https://github.com/${OWNER}/project-b/pull/42`, 'Yes (GitHub reports the PR as closed and merged)', '1 of 1 required', w.erin.address.toLowerCase(), 'EIP-712 release signature recorded', 'for Library A'],
      settle: ['600 tUSD for milestone 1', txs.release, 'Chain reaction', 'Migrate Project C once Project B ships Library A 2.0', 'Triggered', txs.childTrigger, '300 tUSD', w.dave.address.toLowerCase()],
    }
    for (const [key, values] of Object.entries(expected)) {
      const section = page.getByTestId(`demo-step-${key}`)
      assert((await section.getAttribute('data-state')) === 'recorded', `step ${key} is ${await section.getAttribute('data-state')}, not recorded`)
      const text = (await section.innerText()).toLowerCase()
      for (const v of values) assert(text.includes(v.toLowerCase()), `demo step ${key} lacks "${v}" in:\n${text}`)
      await section.screenshot({ path: `${SHOTS}/demo-step-${Object.keys(expected).indexOf(key) + 1}-${key}.png` })
    }
    const main = page.getByRole('main')
    const all = await main.innerText()
    assert(!/Polygon Amoy/.test(all), 'the demo must not mention Polygon Amoy for a local run')
    assert(all.includes('Read-only walkthrough'), 'read-only notice missing')
    const actions = await main.getByRole('button').allInnerTexts()
    assert(!actions.some((t) => /deposit|release|approve|sign|pay|fund|trigger/i.test(t)), `the demo offers actions: ${actions.join(', ')}`)
    // The stepper is sticky: capture the full page from the top.
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.screenshot({ path: `${SHOTS}/demo.png`, fullPage: true })
  })

  await step('guided demo: keyboard navigation, phone layout and axe', async () => {
    const stepLink = page.getByRole('navigation', { name: 'Demo steps' }).getByRole('link', { name: /Step 6: Money moves, chain reacts/ })
    await stepLink.focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.activeElement?.id === 'step-settle-title')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    assert(await page.evaluate(() => document.activeElement?.closest('[data-testid="demo-step-settle"]') !== null || document.activeElement?.id === 'step-settle-title'), 'focus left step 6 after Tab')
    const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
    let result = await new AxeBuilder({ page }).withTags(tags).analyze()
    assert(result.violations.length === 0, result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`).join('; '))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${BASE_URL}/demo?commitment=${ids.cc}`)
    await page.getByTestId('demo-step-settle').waitFor()
    await page.waitForLoadState('networkidle')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert(overflow <= 0, `the demo overflows a 390px screen by ${overflow}px`)
    await page.screenshot({ path: `${SHOTS}/demo-mobile.png`, fullPage: true })
    result = await new AxeBuilder({ page }).withTags(tags).analyze()
    assert(result.violations.length === 0, result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`).join('; '))
    await page.setViewportSize({ width: 1440, height: 1000 })
    assert(consoleErrors.length === 0, `console errors: ${consoleErrors.join(' | ')}`)
  })

  if (process.env.KEEP_RUNNING === '1') {
    // Playwright's own Ctrl+C handler would end the process before the cleanup below runs.
    await browser.close()
    browser = undefined
    log(`\nThe recorded run stays up. Open ${BASE_URL}/demo?commitment=${ids.cc}`)
    log(`Sign in with a browser wallet on chain 31337 (RPC ${chainUrl}) using a Hardhat development account. Ctrl+C stops everything.`)
    await new Promise((resolve) => process.once('SIGINT', resolve))
  }
} catch (error) {
  if (!results.some((r) => !r.ok)) log(`✘ setup failed: ${error?.message ?? error}`)
  for (const c of children) if (c.name === 'backend') log(c.output().slice(-3000))
  process.exitCode = 1
} finally {
  clearInterval(miner)
  await browser?.close()
  github?.close()
  for (const { child } of children) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      // already gone
    }
  }
  await new Promise((r) => setTimeout(r, 1000))
  if (createdDb) {
    const client = new pg.Client({ connectionString: SERVER_URL })
    await client.connect()
    await client.query(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`)
    await client.end()
  }
  const passed = results.filter((r) => r.ok).length
  log(`\n${passed}/${results.length} steps passed`)
}
