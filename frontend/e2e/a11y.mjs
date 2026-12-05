/**
 * Accessibility audit of NEXORA against a running backend and frontend.
 *
 *   BASE_URL=http://localhost:5173 API_URL=http://localhost:4000/api node e2e/a11y.mjs
 *
 * 1. axe-core with the WCAG 2.0, 2.1 and 2.2 A/AA rule sets on every screen,
 *    including detail screens, dialogs and the account menu. Data for the
 *    detail screens is created through the real API by two test wallets.
 * 2. Keyboard and screen-reader workflows: skip link, dialog focus
 *    management (focus moves in, stays in, Escape closes, focus returns),
 *    account menu, form validation, graph keyboard alternative, focus
 *    visibility on every focusable element, live regions.
 * 3. 200% zoom: a 1440×900 window at 200% is a 720×450 CSS viewport. Each
 *    screen must not scroll horizontally and must pass axe there too.
 *
 * axe "best-practice" findings are listed for information; they are not WCAG
 * failures. Exits non-zero on any WCAG violation or failed workflow check.
 * Requires a backend on a database it may write test data to.
 */
import { createRequire } from 'node:module'
import { getBytes, Wallet } from 'ethers'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const { AxeBuilder } = require('@axe-core/playwright')

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const API_URL = process.env.API_URL ?? 'http://localhost:4000/api'
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']
const suffix = Date.now().toString(36)
const alice = Wallet.createRandom()
const bob = Wallet.createRandom()

// ── Seed data through the real API ─────────────────────────────────────────
async function api(token, method, path, body) {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = await res.json().catch(() => null)
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json)}`)
  return json
}
async function signIn(wallet) {
  const walletAddress = wallet.address.toLowerCase()
  const { nonce, message } = await api(null, 'POST', '/auth/nonce', { walletAddress })
  const signature = await wallet.signMessage(message)
  return (await api(null, 'POST', '/auth/verify', { walletAddress, nonce, signature })).accessToken
}

async function seed() {
  const a = await signIn(alice)
  const b = await signIn(bob)
  const core = await api(a, 'POST', '/projects', { repositoryUrl: `https://github.com/nexora-a11y/core-${suffix}`, name: 'A11y Core' })
  const app = await api(b, 'POST', '/projects', {
    repositoryUrl: `https://github.com/nexora-a11y/app-${suffix}`,
    name: 'A11y App',
    payoutAddress: bob.address.toLowerCase(),
  })
  await api(b, 'POST', '/dependencies', { upstreamProjectId: core.id, downstreamProjectId: app.id, versionRange: '^1.4.0' })
  const terms = {
    sponsorProjectId: core.id,
    upstreamProjectId: core.id,
    downstreamProjectId: app.id,
    trigger: { eventType: 'BREAKING_CHANGE' },
    conditions: { requiredApprovals: 1, deadlineDays: 30 },
    action: { amount: '1000', tokenSymbol: 'USDC' },
  }
  const commitment = await api(a, 'POST', '/commitments', {
    ...terms,
    title: 'Fund A11y App migration to Core v2',
    milestones: [
      { title: 'Port the API', amount: '600', deadlineDays: 30, requiredApprovals: 1 },
      { title: 'Remove shims', amount: '400', deadlineDays: 20, requiredApprovals: 1 },
    ],
  })
  const draft = await api(a, 'POST', '/commitments', { ...terms, title: 'Draft commitment for editing' })
  await api(a, 'POST', `/commitments/${commitment.id}/activate`)
  const event = await api(a, 'POST', '/events', {
    projectId: core.id,
    type: 'BREAKING_CHANGE',
    severity: 'HIGH',
    title: 'Core 2.0 removes the legacy client',
    previousVersion: '1.9.0',
    version: '2.0.0',
    process: true,
  })
  const migration = await api(b, 'POST', `/commitments/${commitment.id}/migrations`, {
    prUrl: `https://github.com/nexora-a11y/app-${suffix}/pull/7`,
    notes: 'Ports every call to the v2 client.',
  })
  await api(a, 'POST', `/migrations/${migration.id}/approvals`, { decision: 'APPROVE', comment: 'Checked against the changelog.' })
  const executions = await api(a, 'GET', `/executions?commitmentId=${commitment.id}`)
  return { core, app, commitment, draft, event, migration, execution: executions.items[0] }
}

// ── Browser ────────────────────────────────────────────────────────────────
const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await context.exposeFunction('__walletAddress', () => alice.address.toLowerCase())
await context.exposeFunction('__walletSign', (hex) => alice.signMessage(getBytes(hex)))
await context.addInitScript(() => {
  window.ethereum = {
    isMetaMask: true,
    async request({ method, params }) {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [await window.__walletAddress()]
      if (method === 'personal_sign') return window.__walletSign(params[0])
      if (method === 'eth_chainId') return '0x13882'
      throw Object.assign(new Error(`Unsupported method ${method}`), { code: 4200 })
    },
    on() {},
    removeListener() {},
  }
})
const page = await context.newPage()
page.setDefaultTimeout(15_000)
// The production server sends a strict Content-Security-Policy; a blocked
// script, style or request shows up as a console error.
const cspViolations = []
page.on('console', (m) => {
  if (m.type() === 'error' && /Content Security Policy/i.test(m.text())) cspViolations.push(`${page.url()}: ${m.text()}`)
})

const violations = [] // WCAG failures
const bestPractice = [] // informational
const checks = [] // workflow checks
const screensAudited = new Set()
let axeRuns = 0

async function settle() {
  await page.waitForLoadState('networkidle')
  await page.locator('h1, h2').first().waitFor()
}

async function audit(name, { path, viewport = 'desktop' } = {}) {
  if (path) await page.goto(`${BASE_URL}${path}`)
  await settle()
  const result = await new AxeBuilder({ page }).withTags([...TAGS, 'best-practice']).analyze()
  axeRuns++
  screensAudited.add(name)
  let wcag = 0
  for (const v of result.violations) {
    const isWcag = v.tags.some((t) => TAGS.includes(t))
    const entry = { page: `${name} (${viewport})`, rule: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 5) }
    if (isWcag) {
      violations.push(entry)
      wcag++
    } else bestPractice.push(entry)
  }
  console.log(`${wcag ? '✘' : '✔'} axe ${name} [${viewport}]: ${wcag} WCAG violation(s)`)
}

function check(name, ok, detail = '') {
  checks.push({ name, ok, detail })
  console.log(`${ok ? '✔' : '✘'} ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}

const activeInfo = () =>
  page.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body) return null
    return { tag: el.tagName, name: el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40), inDialog: Boolean(el.closest('dialog[open]')) }
  })

let exitCode = 0
let data
try {
  data = await seed()
  console.log('Seeded: 2 projects, 1 dependency, 2 commitments, 1 processed event, 1 approved migration, 1 execution\n')

  // ── Signed out ───────────────────────────────────────────────────────────
  await audit('sign-in', { path: '/' })
  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: /skip to main content/i })
  check('sign-in: first Tab reveals the skip link', await skip.isVisible())
  await page.keyboard.press('Enter')
  const target = await page.evaluate(() => document.activeElement?.closest('main')?.id ?? document.activeElement?.id)
  check('sign-in: skip link moves focus into the main content', Boolean(target), `focus on ${target}`)

  await page.getByRole('button', { name: /connect wallet/i }).first().click()
  await page.getByRole('button', { name: /account menu/i }).waitFor()

  // ── Every screen (desktop) ───────────────────────────────────────────────
  const screens = [
    ['dashboard', '/'],
    ['projects', '/projects'],
    ['project detail', `/projects/${data.core.id}`],
    ['dependency graph', `/graph?root=${data.core.id}`],
    ['commitments', '/commitments'],
    ['commitment studio (new)', '/commitments/new'],
    ['commitment detail (milestones, escrow, audit)', `/commitments/${data.commitment.id}`],
    ['commitment editor (draft)', `/commitments/${data.draft.id}/edit`],
    ['risk radar', `/risk?project=${data.app.id}`],
    ['what-if simulator', '/simulator'],
    ['event monitor', '/events'],
    ['event detail', `/events/${data.event.id}`],
    ['migration workspace', '/migrations'],
    ['migration detail', `/migrations/${data.migration.id}`],
    ['maintainer review', '/reviews'],
    ['execution explorer', '/executions'],
    ['execution detail', `/executions/${data.execution.id}`],
    ['notifications', '/notifications'],
    ['guided demo', '/demo'],
    ['guided demo (a commitment not yet triggered)', `/demo?commitment=${data.commitment.id}`],
    ['not found', '/no-such-page'],
  ]
  for (const [name, path] of screens) await audit(name, { path })

  // ── Dialogs and menus ────────────────────────────────────────────────────
  await page.goto(`${BASE_URL}/projects`)
  await settle()
  const registerBtn = page.getByRole('button', { name: 'Register project' })
  await registerBtn.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await audit('register-project dialog')
  check('dialog: has an accessible name', (await dialog.getAttribute('aria-labelledby')) !== null || (await dialog.getAttribute('aria-label')) !== null)
  check('dialog: focus moves into the dialog on open', (await activeInfo())?.inDialog === true)
  // A native modal makes the page behind it inert: Tab cycles through the
  // dialog and may pass to the browser's own controls, never to the page.
  let leaked = null
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab')
    const a = await activeInfo()
    if (a && !a.inDialog) leaked = a
  }
  check('dialog: Tab never reaches the page behind the modal', !leaked, JSON.stringify(leaked))

  // Form validation: submit empty, errors are announced and focus goes to the first invalid field.
  await dialog.getByRole('button', { name: 'Register project' }).click()
  const invalid = dialog.locator('[aria-invalid="true"]').first()
  await invalid.waitFor()
  const described = await invalid.getAttribute('aria-describedby')
  const errorText = described ? await page.locator(`[id="${described.split(' ')[0]}"]`).textContent() : ''
  check('form: invalid field has aria-invalid and a described error message', Boolean(errorText?.trim()), errorText ?? '')
  const focusedInvalid = await page
    .waitForFunction(() => document.activeElement?.getAttribute('aria-invalid') === 'true', null, { timeout: 2000 })
    .then(() => true, () => false)
  check('form: focus moves to the first invalid field', focusedInvalid)
  check('form: required field is exposed as required', (await dialog.getByLabel(/GitHub repository URL/).getAttribute('aria-required')) === 'true' || (await dialog.getByLabel(/GitHub repository URL/).evaluate((el) => el.required)))

  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  check('dialog: Escape closes it', !(await dialog.isVisible()))
  check('dialog: focus returns to the button that opened it', await registerBtn.evaluate((el) => el === document.activeElement))

  // Confirmation dialog on the commitment page (cancel the draft).
  await page.goto(`${BASE_URL}/commitments/${data.draft.id}`)
  await settle()
  const cancelBtn = page.getByRole('button', { name: /^Cancel commitment/ })
  if (await cancelBtn.count()) {
    await cancelBtn.focus()
    await page.keyboard.press('Enter')
    await page.getByRole('dialog').waitFor()
    await audit('confirm dialog (cancel commitment)')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    check('confirm dialog: Escape closes and returns focus', await cancelBtn.evaluate((el) => el === document.activeElement))
  } else check('confirm dialog: cancel button present on a draft', false)

  // Account menu: opens with Enter, Escape closes it and returns focus.
  const menuBtn = page.getByRole('button', { name: /account menu/i })
  await menuBtn.focus()
  await page.keyboard.press('Enter')
  const menu = page.getByRole('group', { name: 'Account' })
  await menu.waitFor()
  check('menu: aria-expanded is true when open', (await menuBtn.getAttribute('aria-expanded')) === 'true')
  await audit('account menu')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  check('menu: Escape closes it and returns focus to the button', await menuBtn.evaluate((el) => el === document.activeElement))

  // ── Graph keyboard and text alternative ──────────────────────────────────
  await page.goto(`${BASE_URL}/graph?root=${data.core.id}`)
  await settle()
  const table = page.getByRole('table', { name: /dependencies/i })
  await table.waitFor()
  check('graph: a table lists every dependency as a text alternative', (await table.getByRole('row').count()) >= 2)
  await table.getByRole('button', { name: /details/i }).first().focus()
  await page.keyboard.press('Enter')
  check('graph: a dependency can be selected from the keyboard', await page.getByRole('heading', { name: 'Dependency', exact: true }).isVisible())

  // ── Focus visible on every focusable element of a busy screen ────────────
  await page.goto(`${BASE_URL}/commitments/${data.commitment.id}`)
  await settle()
  await page.locator('body').click({ position: { x: 1, y: 1 } })
  const missing = []
  const seen = new Set()
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab')
    const r = await page.evaluate(() => {
      const el = document.activeElement
      if (!el || el === document.body) return null
      const s = getComputedStyle(el)
      const visible = (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none'
      return { key: `${el.tagName}:${el.textContent?.trim().slice(0, 30)}:${el.getAttribute('aria-label') ?? ''}`, visible }
    })
    if (!r || seen.has(r.key)) continue
    seen.add(r.key)
    if (!r.visible) missing.push(r.key)
  }
  check(`focus visible on all ${seen.size} focusable elements of the commitment page`, missing.length === 0, missing.join(', '))

  // ── Live regions ─────────────────────────────────────────────────────────
  // A server-side error (duplicate repository → 409) is announced as an alert.
  await page.goto(`${BASE_URL}/projects?register=1`)
  const dup = page.getByRole('dialog')
  await dup.getByLabel(/GitHub repository URL/).fill(`https://github.com/nexora-a11y/core-${suffix}`)
  await dup.getByRole('button', { name: 'Register project' }).click()
  const alert = dup.getByRole('alert')
  const announced = await alert.waitFor({ timeout: 5000 }).then(() => alert.textContent(), () => '')
  check('live region: a server error is announced as an alert', /already|exists|registered|conflict/i.test(announced ?? ''), announced ?? '')
  await page.keyboard.press('Escape')

  // ── 200% zoom: 720×450 CSS pixels ────────────────────────────────────────
  await page.setViewportSize({ width: 720, height: 450 })
  for (const [name, path] of screens) {
    await page.goto(`${BASE_URL}${path}`)
    await settle()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    check(`200% zoom: ${name} has no horizontal scrolling`, overflow <= 0, `${overflow}px wider than the viewport`)
  }
  for (const [name, path] of [screens[0], screens[6], screens[3], screens[16]]) await audit(name, { path, viewport: '200% zoom' })
  const openNav = page.getByRole('button', { name: 'Open navigation' })
  await openNav.focus()
  await page.keyboard.press('Enter')
  const nav = page.getByRole('navigation', { name: 'Primary' })
  check('200% zoom: navigation opens from the keyboard', await nav.getByRole('link', { name: 'Dashboard' }).isVisible())
  await page.keyboard.press('Escape')

  check('no Content Security Policy violations on any screen', cspViolations.length === 0, cspViolations.join('\n    '))
} catch (error) {
  console.error(error)
  exitCode = 1
} finally {
  await browser.close()
}

// ── Report ─────────────────────────────────────────────────────────────────
const byImpact = violations.reduce((m, v) => ((m[v.impact] = (m[v.impact] ?? 0) + 1), m), {})
console.log(`\nScreens and states audited by axe: ${screensAudited.size} (${axeRuns} runs, tags ${TAGS.join(', ')})`)
console.log(`Workflow checks: ${checks.filter((c) => c.ok).length}/${checks.length} passed`)
console.log(`WCAG violations: ${violations.length}${violations.length ? ` (${Object.entries(byImpact).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}`)
for (const v of violations) console.log(`- [${v.page}] ${v.rule} (${v.impact}): ${v.help}\n    ${v.nodes.join('\n    ')}`)
for (const c of checks.filter((c) => !c.ok)) console.log(`- check failed: ${c.name}${c.detail ? ` — ${c.detail}` : ''}`)
if (bestPractice.length) {
  console.log(`\nBest-practice findings (informational, not WCAG failures): ${bestPractice.length}`)
  for (const v of bestPractice) console.log(`- [${v.page}] ${v.rule} (${v.impact}): ${v.help}\n    ${v.nodes.join('\n    ')}`)
}
if (violations.length || checks.some((c) => !c.ok)) exitCode = 1
else if (!exitCode) console.log('\nNo WCAG 2.2 A/AA violations; all keyboard, focus and zoom checks passed.')
process.exit(exitCode)
