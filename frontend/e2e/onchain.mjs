/**
 * Browser verification of the on-chain workflow against a REAL local chain:
 * a Hardhat node with the NEXORA contracts deployed from the build artifacts,
 * the NestJS backend with its listener and oracle enabled, and the Vite app.
 *
 * The injected EIP-1193 wallet holds Hardhat development keys and signs real
 * transactions and EIP-712 typed data with ethers; every other RPC call is
 * forwarded to the Hardhat node, like MetaMask forwards to its RPC.
 *
 *   E2E_DATABASE_URL=postgresql://user@host:port/postgres node e2e/onchain.mjs
 *
 * The URL names a PostgreSQL server and a database to connect to; the run
 * creates its own empty database (nexora_e2e_<id>) there, applies the
 * migrations, and drops that database at the end. A database is tied to one
 * chain, and every run starts a fresh chain.
 *
 * Prerequisites: `npm run build` in backend/, `npx hardhat compile` in
 * blockchain/, a role allowed to CREATE DATABASE,
 * and Playwright with Chromium. Nothing here talks to Polygon Amoy or GitHub:
 * GitHub is replaced by a local stand-in that knows one repository's releases
 * and one pull request, so event verification runs its real code path.
 */
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import {
  Contract,
  ContractFactory,
  getBytes,
  HDNodeWallet,
  JsonRpcProvider,
  Mnemonic,
  NonceManager,
  randomBytes,
  hexlify,
} from 'ethers'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SERVER_URL = process.env.E2E_DATABASE_URL
if (!SERVER_URL) {
  console.error('Set E2E_DATABASE_URL to a PostgreSQL server the run may create a database on.')
  process.exit(2)
}
const pg = createRequire(path.join(ROOT, 'backend', 'package.json'))('pg')
const DB_NAME = `nexora_e2e_${Date.now().toString(36)}`
const DATABASE_URL = (() => {
  const u = new URL(SERVER_URL)
  u.pathname = `/${DB_NAME}`
  return u.toString()
})()
async function admin_sql(sql) {
  const client = new pg.Client({ connectionString: SERVER_URL })
  await client.connect()
  try {
    await client.query(sql)
  } finally {
    await client.end()
  }
}
let createdDb = false
const CHAIN_PORT = Number(process.env.E2E_CHAIN_PORT ?? 8549)
const API_PORT = Number(process.env.E2E_API_PORT ?? 4100)
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5174)
const GITHUB_PORT = Number(process.env.E2E_GITHUB_PORT ?? 4195)
const BASE_URL = `http://localhost:${WEB_PORT}`
const SHOTS = process.env.SCREENSHOT_DIR ?? 'e2e/screenshots/onchain'
mkdirSync(SHOTS, { recursive: true })

const suffix = Date.now().toString(36)
const core = `core-${suffix}`
const app = `app-${suffix}`
const children = []
const results = []
const log = (...a) => console.log(...a)

// ─── Local chain ────────────────────────────────────────────────────────────
// Hardhat's public development mnemonic: these keys hold only local test ETH.
const MNEMONIC = Mnemonic.fromPhrase('test test test test test test test test test test test junk')
const chainUrl = `http://127.0.0.1:${CHAIN_PORT}`
const provider = new JsonRpcProvider(chainUrl, 31337, { staticNetwork: true, pollingInterval: 200, cacheTimeout: -1 })
const key = (i) => HDNodeWallet.fromMnemonic(MNEMONIC, `m/44'/60'/0'/0/${i}`).connect(provider)
const admin = key(0)
const oracle = key(1)
const wallets = { alice: key(3), bob: key(4) }
const payout = key(5).address.toLowerCase()
let current = wallets.alice

function start(name, cmd, args, opts) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, ...opts })
  let output = ''
  child.stdout.on('data', (d) => (output += d))
  child.stderr.on('data', (d) => (output += d))
  children.push({ name, child, output: () => output })
  return { child, output: () => output }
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

function artifact(name) {
  return JSON.parse(readFileSync(path.join(ROOT, 'blockchain', 'artifacts', 'contracts', `${name}.sol`, `${name}.json`), 'utf8'))
}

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

// ─── GitHub stand-in ────────────────────────────────────────────────────────
function startGithub() {
  const releases = new Set(['v1.9.3', 'v2.0.0', 'v3.0.0'])
  const server = http.createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    const url = new URL(req.url, 'http://x')
    const m = /^\/repos\/nexora-demo\/([^/]+)(\/.*)?$/.exec(url.pathname)
    if (!m) return send(404, { message: 'Not Found' })
    const [, repo, rest = ''] = m
    const html = `https://github.com/nexora-demo/${repo}`
    if (rest === '') return send(200, { full_name: `nexora-demo/${repo}`, archived: false, html_url: html })
    const tag = /^\/releases\/tags\/(.+)$/.exec(rest)?.[1]
    if (tag && repo === core && releases.has(decodeURIComponent(tag)))
      return send(200, { tag_name: decodeURIComponent(tag), draft: false, prerelease: false, published_at: '2026-12-01T00:00:00Z', html_url: `${html}/releases/tag/${tag}` })
    const pr = /^\/pulls\/(42|43)$/.exec(rest)?.[1]
    if (pr && repo === app)
      return send(200, {
        title: pr === '42' ? 'Migrate to Core 2.0' : 'Port the API to Core 3.0',
        state: 'open',
        merged: false,
        merged_at: null,
        html_url: `${html}/pull/${pr}`,
        head: { sha: 'abc123' },
        base: { ref: 'main' },
        user: { login: 'bob' },
        additions: 120,
        deletions: 80,
        changed_files: 9,
      })
    if (/^\/pulls\/(42|43)\/reviews/.test(rest)) return send(200, [])
    return send(404, { message: 'Not Found' })
  })
  return new Promise((resolve) => server.listen(GITHUB_PORT, '127.0.0.1', () => resolve(server)))
}

// ─── Browser helpers ────────────────────────────────────────────────────────
function step(name, fn) {
  return async (page) => {
    const started = Date.now()
    try {
      await fn(page)
      results.push({ name, ok: true, ms: Date.now() - started })
      log(`✔ ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`)
    } catch (error) {
      results.push({ name, ok: false, error: String(error?.message ?? error).split('\n')[0] })
      log(`✘ ${name}\n  ${error?.message ?? error}`)
      await page.screenshot({ path: `${SHOTS}/FAILED-${name.replace(/\W+/g, '-')}.png`, fullPage: true })
      throw error
    }
  }
}
const shot = async (page, name) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true })
const expectText = (page, text, timeout = 15_000) => page.getByText(text).first().waitFor({ timeout })
const chainCard = (page) => page.getByTestId('onchain-escrow')

async function switchAccount(page, who) {
  current = wallets[who]
  await page.evaluate((addr) => window.ethereum.__emit('accountsChanged', [addr]), current.address.toLowerCase())
}
async function signIn(page) {
  await page.getByRole('button', { name: /connect wallet/i }).click()
  await page.getByRole('button', { name: /account menu/i }).waitFor()
}
async function api(page, method, url, body) {
  return page.evaluate(
    async ({ method, url, body }) => {
      const { token } = JSON.parse(sessionStorage.getItem('nexora.session'))
      const res = await fetch(`/api${url}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      })
      return { status: res.status, body: await res.json().catch(() => null) }
    },
    { method, url, body },
  )
}

// ─── Run ────────────────────────────────────────────────────────────────────
let browser
let closeContext = async () => {}
let miner
let github
try {
  log('Starting Hardhat node…')
  start('hardhat', 'npx', ['hardhat', 'node', '--port', String(CHAIN_PORT)], { cwd: path.join(ROOT, 'blockchain') })
  await waitFor(chainUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' }, 'Hardhat node')
  const d = await deploy()
  const addresses = {
    registry: (await d.registry.getAddress()).toLowerCase(),
    escrow: (await d.escrow.getAddress()).toLowerCase(),
    token: (await d.token.getAddress()).toLowerCase(),
  }
  log('Deployed', addresses)
  // A chain that keeps producing blocks, so blocks become final.
  miner = setInterval(() => void provider.send('evm_mine', []).catch(() => {}), 700)

  github = await startGithub()

  log(`Creating database ${DB_NAME}…`)
  await admin_sql(`CREATE DATABASE "${DB_NAME}"`)
  createdDb = true
  log('Migrating database…')
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: path.join(ROOT, 'backend'), env: { ...process.env, DATABASE_URL }, stdio: 'ignore' })

  log('Starting backend…')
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
      AUTH_RATE_LIMIT_PER_MINUTE: '200',
      GITHUB_API_URL: `http://127.0.0.1:${GITHUB_PORT}`,
      GITHUB_TOKEN: '',
      BLOCKCHAIN_ENABLED: 'true',
      CHAIN_ID: '31337',
      CHAIN_RPC_URL: chainUrl,
      CHAIN_PUBLIC_RPC_URL: chainUrl,
      CHAIN_EXPLORER_URL: '',
      COMMITMENT_REGISTRY_ADDRESS: addresses.registry,
      ESCROW_MANAGER_ADDRESS: addresses.escrow,
      TEST_TOKEN_ADDRESS: addresses.token,
      CHAIN_START_BLOCK: String(d.startBlock),
      CHAIN_FINALITY: '2',
      CHAIN_POLL_INTERVAL_MS: '1000',
      // Local Hardhat development keys: oracle (TRIGGER_ROLE) and faucet
      // (token owner). No relayer key: the release is submitted from the UI.
      ORACLE_PRIVATE_KEY: oracle.privateKey,
      RELAYER_PRIVATE_KEY: '',
      FAUCET_PRIVATE_KEY: admin.privateKey,
      FAUCET_AMOUNT: '2000',
    },
  })
  await waitFor(`http://127.0.0.1:${API_PORT}/api/health`, undefined, 'Backend')

  log('Starting Vite…')
  start('vite', 'npx', ['vite', '--port', String(WEB_PORT), '--strictPort'], {
    cwd: path.join(ROOT, 'frontend'),
    env: { ...process.env, VITE_DEV_API_PROXY_TARGET: `http://127.0.0.1:${API_PORT}` },
  })
  await waitFor(BASE_URL, undefined, 'Vite')

  // ── Injected wallet ──
  // Optional: E2E_VIDEO_DIR records a video; E2E_SLOWMO (ms) slows actions down to watch.
  browser = await chromium.launch({ slowMo: Number(process.env.E2E_SLOWMO ?? 0) })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    ...(process.env.E2E_VIDEO_DIR ? { recordVideo: { dir: process.env.E2E_VIDEO_DIR, size: { width: 1440, height: 900 } } } : {}),
  })
  closeContext = () => context.close()
  const walletState = { chainId: 1 } // starts on the wrong network
  const sent = []
  await context.exposeFunction('__wallet', async (method, params) => {
    try {
      const me = current
      switch (method) {
        case 'eth_requestAccounts':
        case 'eth_accounts':
          return { result: [me.address.toLowerCase()] }
        case 'eth_chainId':
          return { result: `0x${walletState.chainId.toString(16)}` }
        case 'wallet_switchEthereumChain': {
          const id = Number(BigInt(params[0].chainId))
          if (id !== 31337) return { error: { code: 4902, message: `Unrecognized chain ${id}` } }
          walletState.chainId = id
          return { result: null, emit: ['chainChanged', params[0].chainId] }
        }
        case 'wallet_revokePermissions':
          return { result: null }
        case 'personal_sign':
          return { result: await me.signMessage(getBytes(params[0])) }
        case 'eth_signTypedData_v4': {
          const payload = JSON.parse(params[1])
          if (params[0].toLowerCase() !== me.address.toLowerCase()) return { error: { code: 4100, message: 'Unknown account' } }
          const types = { ...payload.types }
          delete types.EIP712Domain
          return { result: await me.signTypedData(payload.domain, types, payload.message) }
        }
        case 'eth_sendTransaction': {
          if (walletState.chainId !== 31337) return { error: { code: 4100, message: 'Wallet is on another network' } }
          const tx = params[0]
          if (tx.from && tx.from.toLowerCase() !== me.address.toLowerCase()) return { error: { code: 4100, message: 'Unknown account' } }
          const response = await me.sendTransaction({ to: tx.to, data: tx.data, value: tx.value ?? 0n, gasLimit: tx.gas ?? undefined })
          sent.push(response.hash)
          return { result: response.hash }
        }
        default:
          return { result: await provider.send(method, params ?? []) }
      }
    } catch (error) {
      return { error: { code: error?.error?.code ?? error?.code ?? -32603, message: error?.shortMessage ?? error?.message ?? String(error), data: error?.data ?? error?.error?.data } }
    }
  })
  await context.addInitScript(() => {
    const listeners = {}
    const emit = (event, ...args) => (listeners[event] ?? []).forEach((fn) => fn(...args))
    window.ethereum = {
      isMetaMask: true,
      async request({ method, params }) {
        const r = await window.__wallet(method, params ?? [])
        if (r.error) throw Object.assign(new Error(r.error.message), r.error)
        if (r.emit) setTimeout(() => emit(...r.emit), 0)
        return r.result
      },
      on(event, fn) {
        ;(listeners[event] ??= []).push(fn)
      },
      removeListener(event, fn) {
        listeners[event] = (listeners[event] ?? []).filter((f) => f !== fn)
      },
      __emit: emit,
    }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const consoleErrors = []
  page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()))

  let coreId = ''
  let commitmentUrl = ''
  let migrationUrl = ''

  await step('1. connect wallet, detect the wrong network and switch', async (p) => {
    await p.goto(BASE_URL)
    await signIn(p)
    await expectText(p, 'Wrong network · 1')
    await shot(p, '01-wrong-network')
    await p.getByRole('button', { name: 'Switch to Hardhat (local)' }).first().click()
    await expectText(p, 'Hardhat (local) · 31337')
  })(page)

  await step('2. request test tokens and see the balance', async (p) => {
    await p.getByRole('button', { name: /account menu/i }).click()
    await p.getByRole('button', { name: 'Request 2000 test tokens' }).click()
    await expectText(p, 'Mint sent:')
    await p.getByTestId('token-balance').filter({ hasText: '2000' }).waitFor({ timeout: 30_000 })
    await shot(p, '02-faucet-balance')
    await p.keyboard.press('Escape')
    const onchain = await d.token.getFunction('balanceOf')(wallets.alice.address)
    if (onchain !== 2000n * 10n ** 6n) throw new Error(`on-chain balance ${onchain}`)
  })(page)

  await step('3. projects and dependency', async (p) => {
    await p.goto(`${BASE_URL}/projects?register=1`)
    let form = p.getByRole('dialog')
    await form.getByLabel(/GitHub repository URL/).fill(`https://github.com/nexora-demo/${core}`)
    await form.getByLabel(/^Name/).fill('Core Library')
    await form.getByRole('button', { name: 'Register project' }).click()
    await p.getByRole('heading', { name: 'Core Library' }).waitFor()
    coreId = p.url().split('/').pop()

    await switchAccount(p, 'bob')
    await signIn(p)
    await p.goto(`${BASE_URL}/projects?register=1`)
    form = p.getByRole('dialog')
    await form.getByLabel(/GitHub repository URL/).fill(`https://github.com/nexora-demo/${app}`)
    await form.getByLabel(/^Name/).fill('Payments App')
    await form.getByLabel(/Payout address/).fill(payout)
    await form.getByRole('button', { name: 'Register project' }).click()
    await p.getByRole('heading', { name: 'Payments App' }).waitFor()
    await p.getByRole('button', { name: 'Add dependency' }).click()
    const dialog = p.getByRole('dialog')
    await dialog.getByLabel(/Depends on/).selectOption({ label: `Core Library (nexora-demo/${core})` })
    await dialog.getByLabel(/Version range/).fill('^1.4.0')
    await dialog.getByRole('button', { name: 'Add dependency' }).click()
    await dialog.waitFor({ state: 'hidden' })
  })(page)

  await step('4. create a commitment on the test token', async (p) => {
    await switchAccount(p, 'alice')
    await signIn(p)
    await p.goto(`${BASE_URL}/commitments/new`)
    await p.getByLabel(/^Name/).fill('Fund Payments App migration to Core v2')
    await p.getByLabel(/^Sponsor project/).selectOption({ label: 'Core Library' })
    await p.getByLabel(/^Upstream project/).selectOption({ label: 'Core Library' })
    await p.getByLabel(/^Downstream project/).selectOption({ label: 'Payments App' })
    await p.getByRole('radio', { name: /Breaking change/ }).click()
    await p.getByLabel(/^Minimum severity/).selectOption('HIGH')
    await p.getByLabel(/^Required approvals/).fill('1')
    await p.getByLabel(/^Deadline/).fill('30')
    await p.getByLabel(/^Reward amount/).fill('1500')
    await p.getByRole('textbox', { name: 'Token', exact: true }).fill('TUSD')
    await p.getByRole('button', { name: 'Use the Hardhat (local) test token' }).click()
    await expectText(p, 'The server accepts these terms.')
    await p.getByRole('button', { name: 'Create draft' }).click()
    await p.getByRole('heading', { name: 'Fund Payments App migration to Core v2' }).waitFor()
    commitmentUrl = p.url()
  })(page)

  await step('5. register the commitment on-chain from the wallet', async (p) => {
    const card = chainCard(p)
    await card.getByRole('button', { name: 'Register on-chain' }).click()
    await card.getByText('1 of 1:').waitFor()
    await card.getByRole('button', { name: 'Sign registration' }).click()
    await card.getByText(/Registration: included in block \d+/).waitFor({ timeout: 30_000 })
    await card.getByText('Pending confirmation — NEXORA records it once the block is final.').waitFor()
    await shot(p, '05a-registration-pending')
    // The listener links it only after the block is final.
    await card.getByText(/On-chain #\d+/).waitFor({ timeout: 60_000 })
    await card.getByText('Registered', { exact: true }).first().waitFor()
    await shot(p, '05b-registered')
  })(page)

  await step('6. activate on-chain', async (p) => {
    const card = chainCard(p)
    await card.getByRole('button', { name: 'Activate on-chain' }).click()
    await card.getByText(/Commitment update: included in block/).waitFor({ timeout: 30_000 })
    await card.getByText('Active', { exact: true }).first().waitFor({ timeout: 60_000 })
    // The off-chain commitment follows the on-chain activation.
    await p.reload()
    await p.getByText('Active', { exact: true }).first().waitFor()
  })(page)

  await step('7. approve the token and deposit into escrow', async (p) => {
    const card = chainCard(p)
    await card.getByLabel(/Deposit amount/).waitFor()
    if ((await card.getByLabel(/Deposit amount/).inputValue()) !== '1500') throw new Error('deposit amount not prefilled')
    await card.getByRole('button', { name: '1. Approve TUSD' }).click()
    await card.getByText(/Token approval: included in block/).waitFor({ timeout: 30_000 })
    await card.getByRole('button', { name: '2. Deposit' }).click({ timeout: 30_000 })
    await card.getByText(/Deposit: included in block/).waitFor({ timeout: 30_000 })
    await shot(p, '07a-deposit-pending')
    // Funded only after the listener confirms the Deposited event.
    await p.getByText('Funded · confirmed').first().waitFor({ timeout: 60_000 })
    await card.getByText('1500 / 1500 TUSD').waitFor({ timeout: 30_000 })
    await shot(p, '07b-funded')
  })(page)

  await step('8. GitHub event: verified against the source, then triggered on-chain by the oracle', async (p) => {
    const res = await api(p, 'POST', '/events', {
      projectId: coreId,
      type: 'BREAKING_CHANGE',
      severity: 'CRITICAL',
      title: 'Core 2.0 removes the legacy client API',
      version: '2.0.0',
      previousVersion: '1.9.3',
      source: 'GITHUB',
      sourceUrl: `https://github.com/nexora-demo/${core}/releases/tag/v2.0.0`,
      process: true,
    })
    if (res.status !== 201) throw new Error(`event registration ${res.status} ${JSON.stringify(res.body)}`)
    await p.goto(`${BASE_URL}/events/${res.body.id}`)
    await expectText(p, 'Processed')
    // The oracle verifies before triggering; the page may still show the pre-verification state.
    const verify = p.getByRole('button', { name: 'Verify now' })
    if (await verify.isVisible().catch(() => false)) await verify.click()
    await expectText(p, 'Source verified', 30_000)
    await shot(p, '08a-event-verified')
    await p.goto(commitmentUrl)
    await chainCard(p).getByText('Triggered', { exact: true }).first().waitFor({ timeout: 60_000 })
    await expectText(p, 'NEXORA trigger transaction')
    await shot(p, '08b-triggered-onchain')
  })(page)

  await step('9. downstream submits the migration PR', async (p) => {
    await switchAccount(p, 'bob')
    await signIn(p)
    await p.goto(commitmentUrl)
    await p.getByRole('button', { name: 'Submit migration PR' }).click()
    const dialog = p.getByRole('dialog')
    await dialog.getByLabel(/Pull request URL/).fill(`https://github.com/nexora-demo/${app}/pull/42`)
    await dialog.getByRole('button', { name: 'Submit for review' }).click()
    await expectText(p, 'Pull request evidence')
    migrationUrl = p.url()
  })(page)

  await step('10. maintainer approves with an EIP-712 release signature', async (p) => {
    await switchAccount(p, 'alice')
    await signIn(p)
    await p.goto(migrationUrl)
    await expectText(p, 'Approval is signed on-chain')
    await p.getByLabel(/^Comment/).fill('Verified against the 2.0 changelog.')
    await shot(p, '10a-sign-and-approve')
    await p.getByRole('button', { name: 'Sign and approve' }).click()
    await p.getByText('Approved', { exact: true }).first().waitFor()
    await expectText(p, /Signed /)
    await shot(p, '10b-approved-signed')
  })(page)

  await step('11. submit the release on-chain and see it confirmed', async (p) => {
    await p.goto(commitmentUrl)
    await p.getByRole('link', { name: /1,500/ }).first().click()
    await p.getByRole('button', { name: 'Submit release transaction' }).click()
    await p.getByText(/Release: included in block/).waitFor({ timeout: 30_000 })
    await shot(p, '11a-release-pending')
    // Confirmed only when the listener has seen FundsReleased in a final block.
    const executionId = p.url().split('/').pop()
    const deadline = Date.now() + 90_000
    for (;;) {
      const x = await api(p, 'GET', `/executions/${executionId}`)
      if (x.body?.status === 'CONFIRMED') break
      if (x.body?.status === 'FAILED') throw new Error(`execution failed: ${x.body.failureReason}`)
      if (Date.now() > deadline) throw new Error(`execution still ${x.body?.status}`)
      await new Promise((r) => setTimeout(r, 1000))
    }
    await p.reload()
    await p.getByText('Downstream activations').waitFor()
    await shot(p, '11b-release-confirmed')
    const paid = await d.token.getFunction('balanceOf')(payout)
    if (paid !== 1500n * 10n ** 6n) throw new Error(`recipient holds ${paid}, expected 1500 TUSD`)
  })(page)

  await step('12. no duplicate or rejected records', async (p) => {
    const status = await api(p, 'GET', '/chain/status')
    if (status.status !== 200) throw new Error(`status ${status.status}`)
    if ((status.body.processedLogs.REJECTED ?? 0) !== 0) throw new Error(`rejected logs: ${JSON.stringify(status.body.recentRejections)}`)
    const id = commitmentUrl.split('/').pop()
    const records = await api(p, 'GET', `/escrow?commitmentId=${id}&take=50`)
    const items = records.body.items ?? records.body
    const by = (t) => items.filter((r) => r.type === t)
    if (by('DEPOSIT').length !== 1 || by('DEPOSIT')[0].status !== 'CONFIRMED') throw new Error(`deposits ${JSON.stringify(by('DEPOSIT'))}`)
    if (by('RELEASE').length !== 1 || by('RELEASE')[0].status !== 'CONFIRMED') throw new Error(`releases ${JSON.stringify(by('RELEASE'))}`)
    await p.goto(commitmentUrl)
    await chainCard(p).getByText('Executed', { exact: true }).first().waitFor({ timeout: 30_000 })
    await shot(p, '12-executed')
    log(`  wallet transactions: ${sent.length}`)
  })(page)

  // ── Two-milestone escrow (v2) ──
  let msUrl = ''
  let msId = ''
  const TUSD = (n) => BigInt(n) * 10n ** 6n

  await step('13. create a two-milestone commitment in Commitment Studio', async (p) => {
    // More test tokens for the second escrow (the faucet wallet owns the token).
    await (await d.token.connect(admin).getFunction('mint')(wallets.alice.address, TUSD(1000))).wait()
    await p.goto(`${BASE_URL}/commitments/new`)
    await p.getByLabel(/^Name/).fill('Fund the Core 3.0 migration in milestones')
    await p.getByLabel(/^Sponsor project/).selectOption({ label: 'Core Library' })
    await p.getByLabel(/^Upstream project/).selectOption({ label: 'Core Library' })
    await p.getByLabel(/^Downstream project/).selectOption({ label: 'Payments App' })
    await p.getByRole('radio', { name: /Breaking change/ }).click()
    await p.getByLabel(/^Minimum severity/).selectOption('HIGH')
    await p.getByRole('textbox', { name: 'Token', exact: true }).fill('TUSD')
    await p.getByRole('button', { name: 'Use the Hardhat (local) test token' }).click()
    await p.getByLabel('Pay in milestones').check()
    const plan = p.getByTestId('milestone-plan')
    const row = (i) => plan.locator('ol > li').nth(i)
    const fill = async (i, title, amount, days, approvals) => {
      await row(i).getByRole('textbox', { name: `Milestone ${i + 1}`, exact: true }).fill(title)
      await row(i).getByLabel('Allocation').fill(amount)
      await row(i).getByLabel('Days').fill(days)
      await row(i).getByLabel('Approvals').fill(approvals)
    }
    await fill(0, 'Port the API', '600', '30', '1')
    await fill(1, 'Update the docs', '400', '10', '1')
    // The commitment terms are derived from the plan.
    if ((await p.getByLabel(/^Reward amount/).inputValue()) !== '1000') throw new Error('total not derived')
    if ((await p.getByLabel(/^Deadline/).inputValue()) !== '30') throw new Error('deadline not derived')
    await expectText(p, 'The server accepts these terms.')
    await shot(p, '13-milestone-plan')
    await p.getByRole('button', { name: 'Create draft' }).click()
    await p.getByRole('heading', { name: 'Fund the Core 3.0 migration in milestones' }).waitFor()
    msUrl = p.url()
    msId = msUrl.split('/').pop()
    await p.getByTestId('milestones').getByText('Milestones (2)').waitFor()
  })(page)

  await step('14. register with milestones, activate and fund in two partial deposits', async (p) => {
    const card = chainCard(p)
    await card.getByRole('button', { name: 'Register on-chain' }).click()
    await card.getByTestId('registration-milestones').getByText('Port the API').waitFor()
    await card.getByRole('button', { name: 'Sign registration' }).click()
    await card.getByText(/On-chain #\d+/).waitFor({ timeout: 60_000 })
    const onchainId = BigInt((await card.getByText(/On-chain #\d+/).textContent()).match(/\d+/)[0])
    const ms = await d.registry.getFunction('milestonesOf')(onchainId)
    if (ms.length !== 2 || ms[0].amount !== TUSD(600) || ms[1].amount !== TUSD(400)) throw new Error('milestones not registered as planned')
    await card.getByRole('button', { name: 'Activate on-chain' }).click()
    await card.getByText('Active', { exact: true }).first().waitFor({ timeout: 60_000 })
    // Partial deposit: 700 of 1000.
    await card.getByLabel(/Deposit amount/).fill('700')
    await card.getByRole('button', { name: '1. Approve TUSD' }).click()
    await card.getByText(/Token approval: included in block/).waitFor({ timeout: 30_000 })
    await card.getByRole('button', { name: '2. Deposit' }).click({ timeout: 30_000 })
    await card.getByText(/Deposit: included in block/).waitFor({ timeout: 30_000 })
    await card.getByText('Submitted', { exact: true }).first().waitFor()
    await p.getByText('Partially funded').first().waitFor({ timeout: 60_000 })
    await card.getByText('700 / 1000 TUSD').waitFor({ timeout: 30_000 })
    // The remainder is prefilled once the first deposit is held.
    await p.reload()
    await chainCard(p).getByLabel(/Deposit amount/).waitFor()
    if ((await chainCard(p).getByLabel(/Deposit amount/).inputValue()) !== '300') throw new Error('remaining 300 not prefilled')
    await chainCard(p).getByRole('button', { name: '1. Approve TUSD' }).click()
    await chainCard(p).getByText(/Token approval: included in block/).waitFor({ timeout: 30_000 })
    await chainCard(p).getByRole('button', { name: '2. Deposit' }).click({ timeout: 30_000 })
    await p.getByText('Funded · confirmed').first().waitFor({ timeout: 60_000 })
    await shot(p, '14-funded-in-two-deposits')
  })(page)

  await step('15. trigger opens both milestones with their own deadlines', async (p) => {
    const res = await api(p, 'POST', '/events', {
      projectId: coreId,
      type: 'BREAKING_CHANGE',
      severity: 'CRITICAL',
      title: 'Core 3.0 replaces the transport layer',
      version: '3.0.0',
      previousVersion: '2.0.0',
      source: 'GITHUB',
      sourceUrl: `https://github.com/nexora-demo/${core}/releases/tag/v3.0.0`,
      process: true,
    })
    if (res.status !== 201) throw new Error(`event registration ${res.status} ${JSON.stringify(res.body)}`)
    await p.goto(`${BASE_URL}/events/${res.body.id}`)
    const verify = p.getByRole('button', { name: 'Verify now' })
    await expectText(p, 'Processed')
    if (await verify.isVisible().catch(() => false)) await verify.click()
    await p.goto(msUrl)
    await chainCard(p).getByText('Triggered', { exact: true }).first().waitFor({ timeout: 60_000 })
    const detail = await api(p, 'GET', `/commitments/${msId}`)
    const [m0, m1] = detail.body.milestones
    if (m0.status !== 'OPEN' || m1.status !== 'OPEN' || !m0.deadlineAt || !m1.deadlineAt || !(new Date(m1.deadlineAt) < new Date(m0.deadlineAt)))
      throw new Error(`milestones after trigger ${JSON.stringify(detail.body.milestones)}`)
    await p.reload()
    await p.getByTestId('milestone-1').getByText('Open', { exact: true }).waitFor()
  })(page)

  await step('16. submit and approve milestone 1, release it on-chain as a partial payment', async (p) => {
    await switchAccount(p, 'bob')
    await signIn(p)
    await p.goto(msUrl)
    await p.getByRole('button', { name: 'Submit migration PR' }).click()
    const dialog = p.getByRole('dialog')
    await dialog.getByLabel(/^Milestone/).selectOption('0')
    await dialog.getByLabel(/Pull request URL/).fill(`https://github.com/nexora-demo/${app}/pull/43`)
    await dialog.getByRole('button', { name: 'Submit for review' }).click()
    await expectText(p, 'Pull request evidence')
    await p.getByText('Milestone 1: Port the API', { exact: true }).first().waitFor()
    const prUrl = p.url()

    await switchAccount(p, 'alice')
    await signIn(p)
    await p.goto(prUrl)
    await expectText(p, '0 / 1 approvals')
    await p.getByRole('button', { name: 'Sign and approve' }).click()
    await p.getByText('Approved', { exact: true }).first().waitFor()

    await p.goto(`${BASE_URL}/executions`)
    await p.getByText('Milestone 1: Port the API').first().click()
    await expectText(p, '1 of 2: Port the API')
    const before = await d.token.getFunction('balanceOf')(payout)
    await p.getByRole('button', { name: 'Submit release transaction' }).click()
    await p.getByText(/Release: included in block/).waitFor({ timeout: 30_000 })
    const executionId = p.url().split('/').pop()
    const deadline = Date.now() + 90_000
    for (;;) {
      const x = await api(p, 'GET', `/executions/${executionId}`)
      if (x.body?.status === 'CONFIRMED') break
      if (x.body?.status === 'FAILED') throw new Error(`execution failed: ${x.body.failureReason}`)
      if (Date.now() > deadline) throw new Error(`execution still ${x.body?.status}`)
      await new Promise((r) => setTimeout(r, 1000))
    }
    const paid = (await d.token.getFunction('balanceOf')(payout)) - before
    if (paid !== TUSD(600)) throw new Error(`recipient received ${paid}, expected 600 TUSD`)
    await p.goto(msUrl)
    await p.getByTestId('milestone-0').getByText('Released', { exact: true }).waitFor({ timeout: 30_000 })
    await p.getByTestId('milestone-1').getByText('Open', { exact: true }).waitFor()
    // The commitment returns to Triggered while milestone 2 is open.
    await chainCard(p).getByText('Triggered', { exact: true }).first().waitFor()
    await shot(p, '16-milestone-1-released')
  })(page)

  await step('17. milestone 2 expires on-chain and its allocation is refunded once', async (p) => {
    const onchainId = BigInt((await chainCard(p).getByText(/On-chain #\d+/).textContent()).match(/\d+/)[0])
    // Move chain time past milestone 2's 10-day window; anyone may expire it.
    await provider.send('evm_increaseTime', [11 * 86_400])
    await provider.send('evm_mine', [])
    await (await d.registry.connect(key(6)).getFunction('expireMilestone')(onchainId, 1n)).wait()
    await p.reload()
    await p.getByTestId('milestone-1').getByText('Expired', { exact: true }).waitFor({ timeout: 60_000 })
    // Executed: every milestone is settled (one released, one expired).
    await chainCard(p).getByText('Executed', { exact: true }).first().waitFor({ timeout: 60_000 })
    const before = await d.token.getFunction('balanceOf')(wallets.alice.address)
    await chainCard(p).getByRole('button', { name: 'Refund 400 TUSD' }).click()
    await chainCard(p).getByText(/Refund: included in block/).waitFor({ timeout: 30_000 })
    const back = (await d.token.getFunction('balanceOf')(wallets.alice.address)) - before
    if (back !== TUSD(400)) throw new Error(`sponsor got back ${back}, expected 400 TUSD`)
    await p.getByTestId('escrow-balances').getByText('400').first().waitFor({ timeout: 60_000 })
    for (;;) {
      const f = await api(p, 'GET', `/commitments/${msId}/funding`)
      if (f.body.balances.refunded === '400') break
      await new Promise((r) => setTimeout(r, 1000))
    }
    await p.reload()
    await p.getByTestId('milestones').waitFor()
    if (await chainCard(p).getByRole('button', { name: /^Refund/ }).isVisible().catch(() => false)) throw new Error('refund still offered after refunding')
    // A second refund reverts on-chain.
    const again = await d.escrow
      .connect(wallets.alice)
      .getFunction('refund')
      .staticCall(onchainId)
      .then(
        () => 'ok',
        (e) => {
          const data = e.data ?? e.info?.error?.data
          const parsed = data && (d.escrow.interface.parseError(data) ?? d.registry.interface.parseError(data))
          return parsed?.name ?? `${e.shortMessage ?? e.message} ${data ?? ''}`
        },
      )
    if (!/NothingToRefund/.test(again)) throw new Error(`second refund: ${again}`)
    await shot(p, '17-expired-and-refunded')
  })(page)

  await step('18. accounting matches the contract and the dashboard; no duplicates', async (p) => {
    const f = (await api(p, 'GET', `/commitments/${msId}/funding`)).body.balances
    const want = { deposited: '1000', released: '600', refunded: '400', held: '0', locked: '0', pending: '0', invariantHolds: true }
    for (const [k, v] of Object.entries(want)) if (f[k] !== v) throw new Error(`balances.${k} = ${f[k]}, expected ${v}`)
    const onchainId = BigInt((await chainCard(p).getByText(/On-chain #\d+/).textContent()).match(/\d+/)[0])
    const a = await d.escrow.getFunction('accountOf')(onchainId)
    if (a.deposited !== TUSD(1000) || a.released !== TUSD(600) || a.refunded !== TUSD(400)) throw new Error('contract account differs')
    const records = (await api(p, 'GET', `/escrow?commitmentId=${msId}&take=50`)).body
    const items = records.items ?? records
    const kinds = items.map((r) => `${r.type}:${r.status}:${r.milestoneIndex ?? '-'}:${r.amount}`).sort()
    const expected = ['DEPOSIT:CONFIRMED:-:300', 'DEPOSIT:CONFIRMED:-:700', 'REFUND:CONFIRMED:1:400', 'RELEASE:CONFIRMED:0:600']
    if (JSON.stringify(kinds) !== JSON.stringify(expected)) throw new Error(`records ${JSON.stringify(kinds)}`)
    if (items.some((r) => !r.txHash)) throw new Error('a record has no transaction hash')
    const status = await api(p, 'GET', '/chain/status')
    if ((status.body.processedLogs.REJECTED ?? 0) !== 0) throw new Error(`rejected logs: ${JSON.stringify(status.body.recentRejections)}`)
    await p.goto(`${BASE_URL}/`)
    const tile = p.getByTestId('escrow-balances-TUSD')
    await tile.waitFor()
    await shot(p, '18-dashboard-balances')
    await p.goto(`${BASE_URL}/executions`)
    await p.getByText('Milestone 1: Port the API').first().waitFor()
    await shot(p, '18-execution-explorer')
  })(page)

  if (consoleErrors.length) log(`Browser console errors:\n  ${consoleErrors.join('\n  ')}`)
} catch (error) {
  process.exitCode = 1
  if (!results.some((r) => !r.ok)) console.error(error)
  for (const c of children) if (c.name === 'backend') log(`--- backend output (tail) ---\n${c.output().slice(-4000)}`)
} finally {
  clearInterval(miner)
  await closeContext().catch(() => {})
  await browser?.close()
  github?.close()
  provider.destroy()
  for (const { child } of children) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      // already gone
    }
  }
  // Drop only the database this run created.
  if (createdDb) {
    await new Promise((r) => setTimeout(r, 500))
    await admin_sql(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`).catch((e) => log(`Could not drop ${DB_NAME}: ${e.message}`))
  }
  log(`\n${results.filter((r) => r.ok).length}/${results.length} steps passed`)
}
