/**
 * Accessibility audit of every screen with axe-core (WCAG 2.0/2.1 A and AA
 * rules) against a running backend and frontend, signed in with a test
 * wallet. Also checks keyboard access: the skip link and a visible focus
 * indicator. Exits non-zero on any violation.
 *
 *   BASE_URL=http://localhost:5173 node e2e/a11y.mjs
 *
 * Requires a backend on a database it may write test projects to.
 */
import { createRequire } from 'node:module'
import { getBytes, Wallet } from 'ethers'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const { AxeBuilder } = require('@axe-core/playwright')

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
const wallet = Wallet.createRandom()
const suffix = Date.now().toString(36)

const browser = await chromium.launch()
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
await context.exposeFunction('__walletAddress', () => wallet.address.toLowerCase())
await context.exposeFunction('__walletSign', (hex) => wallet.signMessage(getBytes(hex)))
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

const findings = []
async function audit(name, path) {
  if (path) await page.goto(`${BASE_URL}${path}`)
  await page.waitForLoadState('networkidle')
  await page.locator('h1, h2').first().waitFor()
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze()
  for (const v of violations)
    findings.push({ page: name, rule: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 5) })
  console.log(`${violations.length ? '✘' : '✔'} ${name}: ${violations.length} violation(s)`)
}

let exitCode = 0
try {
  // Signed out.
  await audit('sign-in', '/')

  // Keyboard: the first Tab reaches the skip link, which is visible on focus.
  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: /skip to main content/i })
  if (!(await skip.isVisible())) findings.push({ page: 'keyboard', rule: 'skip-link', help: 'First Tab must reveal a "Skip to main content" link' })

  await page.getByRole('button', { name: /connect wallet/i }).first().click()
  await page.getByRole('button', { name: /account menu/i }).waitFor()

  // Some data so detail screens render.
  await page.goto(`${BASE_URL}/projects?register=1`)
  const form = page.getByRole('dialog')
  await audit('register-project dialog')
  await form.getByLabel(/GitHub repository URL/).fill(`https://github.com/nexora-a11y/lib-${suffix}`)
  await form.getByLabel(/^Name/).fill('A11y Library')
  await form.getByRole('button', { name: 'Register project' }).click()
  await page.getByRole('heading', { name: 'A11y Library' }).waitFor()
  await audit('project detail')

  for (const [name, path] of [
    ['dashboard', '/'],
    ['projects', '/projects'],
    ['dependency graph', '/graph'],
    ['commitments', '/commitments'],
    ['commitment studio', '/commitments/new'],
    ['risk radar', '/risk'],
    ['what-if simulator', '/simulator'],
    ['event monitor', '/events'],
    ['migration workspace', '/migrations'],
    ['maintainer review', '/reviews'],
    ['execution explorer', '/executions'],
    ['notifications', '/notifications'],
    ['not found', '/no-such-page'],
  ])
    await audit(name, path)

  // Keyboard focus is visible on an interactive element.
  await page.goto(`${BASE_URL}/projects`)
  await page.locator('main').first().waitFor()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  const outline = await page.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body) return null
    const s = getComputedStyle(el)
    return s.outlineStyle !== 'none' || s.boxShadow !== 'none'
  })
  if (!outline) findings.push({ page: 'keyboard', rule: 'focus-visible', help: 'Focused elements must show a focus indicator' })
} catch (error) {
  console.error(error)
  exitCode = 1
} finally {
  await browser.close()
}

if (findings.length) {
  console.log(`\n${findings.length} accessibility finding(s):`)
  for (const f of findings) console.log(`- [${f.page}] ${f.rule}${f.impact ? ` (${f.impact})` : ''}: ${f.help}${f.nodes ? `\n    ${f.nodes.join('\n    ')}` : ''}`)
  exitCode = 1
} else if (!exitCode) console.log('\nNo WCAG 2.1 A/AA violations found.')
process.exit(exitCode)
