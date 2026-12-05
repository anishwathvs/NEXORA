/**
 * Browser verification of the NEXORA workflows 1–11 against a running
 * backend and frontend. A test EIP-1193 wallet is injected into the page; it
 * signs with real secp256k1 keys (ethers), so the backend verifies genuine
 * signatures exactly as it would from MetaMask.
 *
 *   BASE_URL=http://localhost:5173 node e2e/workflows.mjs
 *
 * Requires the backend on an empty database (projects are registered with
 * fixed repository names) and Playwright with a Chromium build.
 */
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { getBytes, Wallet } from 'ethers'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const SHOTS = process.env.SCREENSHOT_DIR ?? 'e2e/screenshots'
const suffix = Date.now().toString(36)
mkdirSync(SHOTS, { recursive: true })

const wallets = { alice: Wallet.createRandom(), bob: Wallet.createRandom() }
let current = wallets.alice
const results = []

function step(name, fn) {
  return async (page) => {
    const started = Date.now()
    try {
      await fn(page)
      results.push({ name, ok: true, ms: Date.now() - started })
      console.log(`✔ ${name}`)
    } catch (error) {
      results.push({ name, ok: false, error: String(error?.message ?? error).split('\n')[0] })
      console.log(`✘ ${name}\n  ${error?.message ?? error}`)
      await page.screenshot({ path: `${SHOTS}/FAILED-${name.replace(/\W+/g, '-')}.png`, fullPage: true })
      throw error
    }
  }
}

async function shot(page, name) {
  await page.waitForLoadState('networkidle')
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true })
}

async function switchAccount(page, who) {
  current = wallets[who]
  await page.evaluate((addr) => window.ethereum.__emit('accountsChanged', [addr]), current.address)
}

async function signIn(page) {
  await page.getByRole('button', { name: /connect wallet/i }).click()
  await page.getByRole('button', { name: /account menu/i }).waitFor()
}

async function expectText(page, text) {
  await page.getByText(text).first().waitFor({ timeout: 10_000 })
}

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
await context.exposeFunction('__walletAddress', () => current.address.toLowerCase())
await context.exposeFunction('__walletSign', (hex) => current.signMessage(getBytes(hex)))
await context.addInitScript(() => {
  const listeners = {}
  window.ethereum = {
    isMetaMask: true,
    async request({ method, params }) {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [await window.__walletAddress()]
      if (method === 'personal_sign') return window.__walletSign(params[0])
      if (method === 'eth_chainId') return '0x13882'
      throw Object.assign(new Error(`Unsupported method ${method}`), { code: 4200 })
    },
    on(event, fn) {
      ;(listeners[event] ??= []).push(fn)
    },
    removeListener(event, fn) {
      listeners[event] = (listeners[event] ?? []).filter((f) => f !== fn)
    },
    __emit(event, ...args) {
      for (const fn of listeners[event] ?? []) fn(...args)
    },
  }
})
const page = await context.newPage()
const consoleErrors = []
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()))

const core = `core-${suffix}`
const app = `app-${suffix}`
let commitmentUrl = ''

try {
  await step('1. connect wallet and authenticate', async (p) => {
    await p.goto(BASE_URL)
    await expectText(p, 'Sign in to NEXORA')
    await shot(p, '01-sign-in')
    await signIn(p)
    await expectText(p, 'Live figures from the NEXORA registry')
    // The role comes from the server.
    await p.getByRole('button', { name: /account menu/i }).click()
    await expectText(p, 'User')
    await p.keyboard.press('Escape')
  })(page)

  await step('2. register a project', async (p) => {
    await p.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Projects' }).click()
    await p.getByRole('button', { name: 'Register project' }).first().click()
    const form = p.getByRole('dialog')
    await form.getByLabel(/GitHub repository URL/).fill(`https://github.com/nexora-demo/${core}`)
    await form.getByLabel(/^Name/).fill('Core Library')
    await form.getByLabel(/^Description/).fill('Shared runtime used by every NEXORA demo service.')
    await form.getByLabel(/^Ecosystem/).selectOption('NPM')
    await form.getByLabel(/^Package name/).fill(`@nexora-demo/${core}`)
    await shot(p, '02-register-project')
    await p.getByRole('dialog').getByRole('button', { name: 'Register project' }).click()
    await p.getByRole('heading', { name: 'Core Library' }).waitFor()
    await expectText(p, `nexora-demo/${core}`)
  })(page)

  await step('3. register another project (second maintainer)', async (p) => {
    await switchAccount(p, 'bob')
    await expectText(p, 'Your wallet account changed')
    await signIn(p)
    await p.goto(`${BASE_URL}/projects?register=1`)
    const form = p.getByRole('dialog')
    await form.getByLabel(/GitHub repository URL/).fill(`https://github.com/nexora-demo/${app}`)
    await form.getByLabel(/^Name/).fill('Payments App')
    await form.getByLabel(/Payout address/).fill('0x000000000000000000000000000000000000dEaD')
    await p.getByRole('dialog').getByRole('button', { name: 'Register project' }).click()
    await p.getByRole('heading', { name: 'Payments App' }).waitFor()
  })(page)

  await step('4. create a dependency', async (p) => {
    await p.getByRole('button', { name: 'Add dependency' }).click()
    const dialog = p.getByRole('dialog')
    await dialog.getByLabel(/Depends on/).selectOption({ label: `Core Library (nexora-demo/${core})` })
    await dialog.getByLabel(/Version range/).fill('^1.4.0')
    await dialog.getByRole('button', { name: 'Add dependency' }).click()
    await dialog.waitFor({ state: 'hidden' })
    await expectText(p, '^1.4.0')
    await shot(p, '04-project-with-dependency')
  })(page)

  await step('5. view the dependency graph', async (p) => {
    await p.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Dependency graph' }).click()
    await p.locator('.react-flow__node').filter({ hasText: `nexora-demo/${core}` }).waitFor()
    await p.locator('.react-flow__node').filter({ hasText: `nexora-demo/${app}` }).waitFor()
    // React Flow draws edges only after it has measured the nodes, a frame or
    // two after they appear: wait for one rather than counting at once.
    const edge = await p.locator('.react-flow__edge').first().waitFor({ timeout: 5000 }).then(() => true, () => false)
    if (!edge) throw new Error('no edge rendered')
    await p.locator('.react-flow__node').filter({ hasText: `nexora-demo/${app}` }).click()
    await expectText(p, 'Risk details')
    await shot(p, '05-graph')
  })(page)

  await step('6. create a WHEN/IF/THEN commitment', async (p) => {
    await switchAccount(p, 'alice')
    await signIn(p)
    await p.goto(`${BASE_URL}/commitments/new`)
    await p.getByLabel(/^Name/).fill('Fund Payments App migration to Core v2')
    await p.getByLabel(/^Sponsor project/).selectOption({ label: 'Core Library' })
    await p.getByLabel(/^Upstream project/).selectOption({ label: 'Core Library' })
    await p.getByLabel(/^Downstream project/).selectOption({ label: 'Payments App' })
    await p.getByRole('radio', { name: /Breaking change/ }).click()
    await p.getByLabel(/^Minimum severity/).selectOption('HIGH')
    await p.getByLabel(/Require a major version bump/).check()
    await p.getByLabel(/^Required approvals/).fill('1')
    await p.getByLabel(/^Deadline/).fill('30')
    await p.getByLabel(/^Reward amount/).fill('1500')
    await expectText(p, 'The server accepts these terms.')
    await expectText(p, 'Verified')
    await shot(p, '06-commitment-studio')
    await p.getByRole('button', { name: 'Create draft' }).click()
    await p.getByRole('heading', { name: 'Fund Payments App migration to Core v2' }).waitFor()
    await expectText(p, 'Not funded')
    commitmentUrl = p.url()
    await p.getByRole('button', { name: 'Activate' }).click()
    await p.getByRole('dialog').getByRole('button', { name: 'Activate' }).click()
    await p.getByRole('dialog').waitFor({ state: 'hidden' })
    await p.getByText('Active', { exact: true }).first().waitFor()
  })(page)

  await step('7. see the commitment on the dashboard', async (p) => {
    await p.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Dashboard' }).click()
    await expectText(p, 'Commitment pipeline')
    await expectText(p, 'Fund Payments App migration to Core v2')
    await expectText(p, '0 / 1,500')
    await shot(p, '07-dashboard')
  })(page)

  await step('8. view risk', async (p) => {
    await p.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Risk radar' }).click()
    await p.getByLabel('Project').selectOption({ label: 'Payments App' })
    await expectText(p, 'Score breakdown')
    await expectText(p, 'Dependencies without commitments')
    await expectText(p, 'Covered')
    await shot(p, '08-risk')
  })(page)

  await step('9. register and process a manually simulated event', async (p) => {
    await p.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Event monitor' }).click()
    await p.getByRole('button', { name: 'Register event' }).click()
    const dialog = p.getByRole('dialog')
    await dialog.getByText('Manually registered event').waitFor()
    await dialog.getByLabel(/^Project/).selectOption({ label: 'Core Library' })
    await dialog.getByLabel(/^Type/).selectOption('BREAKING_CHANGE')
    await dialog.getByLabel(/^Severity/).selectOption('CRITICAL')
    await dialog.getByLabel(/^Title/).fill('Core 2.0 removes the legacy client API')
    await dialog.getByLabel(/^Previous version/).fill('1.9.3')
    await dialog.getByLabel(/^New version/).fill('2.0.0')
    await dialog.getByRole('button', { name: 'Register & process' }).click()
    await p.getByRole('heading', { name: 'Core 2.0 removes the legacy client API' }).waitFor()
    await expectText(p, 'Manually registered')
    await expectText(p, 'Processed')
    await expectText(p, 'Triggered commitments')
    await shot(p, '09-event')
    await p.goto(commitmentUrl)
    await p.getByText('Triggered', { exact: true }).first().waitFor()
  })(page)

  await step('10. run a what-if simulation', async (p) => {
    await p.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'What-if simulator' }).click()
    await p.getByLabel(/^Upstream project/).selectOption({ label: 'Core Library' })
    await p.getByLabel(/^Incident/).selectOption('SECURITY_ADVISORY')
    await p.getByLabel(/^Severity/).selectOption('CRITICAL')
    await p.getByRole('button', { name: 'Run simulation' }).click()
    await expectText(p, 'Simulated result — nothing was saved')
    await p.getByRole('cell', { name: 'Payments App' }).waitFor()
    await shot(p, '10-simulator')
  })(page)

  await step('11. migration submission, review and execution records', async (p) => {
    // Bob (downstream maintainer) submits the migration PR.
    await switchAccount(p, 'bob')
    await signIn(p)
    await p.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Migration workspace' }).click()
    await expectText(p, 'Fund Payments App migration to Core v2')
    await p.getByRole('button', { name: 'Submit PR' }).click()
    const dialog = p.getByRole('dialog')
    await dialog.getByLabel(/Pull request URL/).fill(`https://github.com/nexora-demo/${app}/pull/42`)
    await dialog.getByLabel(/Notes for reviewers/).fill('Replaces every legacy client call.')
    await dialog.getByRole('button', { name: 'Submit for review' }).click()
    await expectText(p, 'Pull request evidence')
    await expectText(p, 'Pending review')
    // Bob maintains the downstream project, so the backend refuses him as reviewer.
    await expectText(p, 'You cannot review your own submission')
    const migrationUrl = p.url()

    // Alice (upstream & sponsor maintainer) approves.
    await switchAccount(p, 'alice')
    await signIn(p)
    await p.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Maintainer review' }).click()
    await p.getByRole('row').filter({ hasText: `nexora-demo/${app}#42` }).click()
    await p.getByLabel(/^Comment/).fill('Verified against the 2.0 changelog.')
    await shot(p, '11a-review')
    await p.getByRole('button', { name: 'Approve', exact: true }).click()
    await p.getByText('Approved', { exact: true }).first().waitFor()
    if (p.url() !== migrationUrl) throw new Error('unexpected navigation')
    await expectText(p, 'Verified against the 2.0 changelog.')

    await p.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Execution explorer' }).click()
    await p.getByRole('row').filter({ hasText: 'Fund Payments App migration to Core v2' }).click()
    await expectText(p, 'Approved off-chain, not settled')
    await expectText(p, 'Not submitted')
    await shot(p, '11b-execution')
  })(page)

  await step('session: sign out clears the session', async (p) => {
    await p.getByRole('button', { name: /account menu/i }).click()
    await p.getByRole('button', { name: 'Sign out' }).click()
    await expectText(p, 'Sign in to NEXORA')
    const stored = await p.evaluate(() => sessionStorage.getItem('nexora.session'))
    if (stored) throw new Error('session still stored after sign-out')
  })(page)
} catch {
  process.exitCode = 1
} finally {
  await browser.close()
  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} steps passed`)
  if (consoleErrors.length) console.log(`Browser console errors:\n  ${consoleErrors.join('\n  ')}`)
}
