#!/usr/bin/env node
/**
 * Read-only check that every API call the frontend makes has a backend route.
 *
 *   npm --prefix backend run build && node scripts/api-contract-check.mjs
 *   FRONTEND_SRC=/path/to/other/src node scripts/api-contract-check.mjs
 *
 * Backend routes come from the server itself: it starts backend/dist/main.js
 * without a database (random port, throw-away JWT secret, logs as JSON) and
 * reads the routes Nest reports as mapped. Frontend calls are found by
 * scanning frontend/src (tests excluded) for http.get/post/patch/put/delete
 * and request('METHOD', …) with a literal or template path, and for any
 * direct fetch() outside the API client, which must be checked by hand.
 *
 * Exit code 1 if a frontend call has no matching route. Changes nothing.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = new URL('..', import.meta.url).pathname
const backendMain = join(root, 'backend/dist/main.js')
const frontendSrc = process.env.FRONTEND_SRC ?? join(root, 'frontend/src')
const PREFIX = '/api'

if (!existsSync(backendMain)) {
  console.error('backend/dist/main.js is missing: run `npm --prefix backend run build` first.')
  process.exit(2)
}

// ── Backend routes, as the server maps them ─────────────────────────────────
async function backendRoutes() {
  const port = 20000 + Math.floor(Math.random() * 20000)
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: 'development',
    PORT: String(port),
    JWT_SECRET: randomBytes(32).toString('hex'),
    DATABASE_URL: '',
    LOG_FORMAT: 'json',
    BLOCKCHAIN_ENABLED: 'false',
  }
  const child = spawn(process.execPath, [backendMain], { cwd: join(root, 'backend'), env, stdio: ['ignore', 'pipe', 'pipe'] })
  const routes = []
  let buffer = ''
  let stderr = ''
  child.stderr.on('data', (d) => (stderr += d))
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`backend did not start within 30 s\n${stderr}`)), 30_000)
    child.stdout.on('data', (chunk) => {
      buffer += chunk
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        let entry
        try {
          entry = JSON.parse(line)
        } catch {
          continue
        }
        const m = /^Mapped \{(\S+), (\w+)\} route/.exec(String(entry.message ?? ''))
        if (m) routes.push({ method: m[2], path: m[1] })
        if (/listening on/i.test(String(entry.message ?? ''))) {
          clearTimeout(timer)
          resolve()
        }
      }
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`backend exited with code ${code} before listening\n${stderr}`))
    })
  }).finally(() => child.kill('SIGTERM'))
  return routes
}

// ── Frontend calls ──────────────────────────────────────────────────────────
function sourceFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return sourceFiles(p)
    return /\.(ts|tsx|js|jsx|mjs)$/.test(name) && !/\.(test|spec)\.|\/test\//.test(p) ? [p] : []
  })
}

const CALL = /\b(?:http\.(get|post|patch|put|delete)\s*(?:<[^()]*?>)?\s*\(|request\s*(?:<[^()]*?>)?\s*\(\s*['"`](GET|POST|PATCH|PUT|DELETE)['"`]\s*,)\s*(['"`])((?:\\.|(?!\3)[^\\])*)\3/g

function frontendCalls() {
  const calls = []
  const dynamic = []
  const directFetch = []
  for (const file of sourceFiles(frontendSrc)) {
    const text = readFileSync(file, 'utf8')
    const rel = relative(root, file)
    for (const m of text.matchAll(CALL)) {
      const method = (m[1] ?? m[2]).toUpperCase()
      const raw = m[4]
      const line = text.slice(0, m.index).split('\n').length
      if (!raw.startsWith('/')) {
        dynamic.push({ method, raw, where: `${rel}:${line}` })
        continue
      }
      // ${…} → a path parameter; drop any query string.
      const path = raw.split('?')[0].replace(/\$\{[^}]*\}/g, ':param').replace(/\/+$/, '') || '/'
      calls.push({ method, path, raw, where: `${rel}:${line}` })
    }
    // Calls the client wrapper did not make (the wrapper itself is lib/api/client.ts).
    if (!rel.endsWith('lib/api/client.ts')) {
      for (const m of text.matchAll(/\bfetch\s*\(/g)) {
        const line = text.slice(0, m.index).split('\n').length
        directFetch.push(`${rel}:${line}`)
      }
      for (const m of text.matchAll(/http\.(get|post|patch|put|delete)\s*(?:<[^()]*?>)?\s*\(\s*(?!['"`])([A-Za-z_$][\w$.]*)/g)) {
        const line = text.slice(0, m.index).split('\n').length
        dynamic.push({ method: m[1].toUpperCase(), raw: m[2], where: `${rel}:${line}` })
      }
    }
  }
  return { calls, dynamic, directFetch }
}

// ── Matching ────────────────────────────────────────────────────────────────
function matches(call, route) {
  if (call.method !== route.method) return false
  const a = `${PREFIX}${call.path}`.split('/')
  const b = route.path.split('/')
  if (a.length !== b.length) return false
  // A frontend parameter matches only a backend parameter; literals match exactly.
  return a.every((seg, i) => (seg === ':param' ? b[i].startsWith(':') : seg === b[i]))
}

const routes = await backendRoutes()
const { calls, dynamic, directFetch } = frontendCalls()

const unmatched = calls.filter((c) => !routes.some((r) => matches(c, r)))
const used = new Set(routes.filter((r) => calls.some((c) => matches(c, r))).map((r) => `${r.method} ${r.path}`))
const unused = routes.filter((r) => !used.has(`${r.method} ${r.path}`))

console.log(`Backend routes mapped: ${routes.length}`)
console.log(`Frontend API calls found: ${calls.length} (${new Set(calls.map((c) => `${c.method} ${c.path}`)).size} distinct)`)
console.log(`Matched: ${calls.length - unmatched.length}/${calls.length}`)
if (unmatched.length) {
  console.log('\nFrontend calls with NO backend route:')
  for (const c of unmatched) console.log(`  ✘ ${c.method} ${PREFIX}${c.raw}   (${c.where})`)
}
if (dynamic.length) {
  console.log('\nCalls with a computed path (check by hand):')
  for (const d of dynamic) console.log(`  ? ${d.method} ${d.raw}   (${d.where})`)
}
if (directFetch.length) {
  console.log('\nDirect fetch() outside the API client (check by hand):')
  for (const w of directFetch) console.log(`  ? ${w}`)
}
console.log('\nBackend routes the frontend does not call (informational):')
for (const r of unused) console.log(`  · ${r.method} ${r.path}`)

process.exit(unmatched.length ? 1 : 0)
