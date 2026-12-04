#!/usr/bin/env node
/**
 * Duplicate-prevention check against a live chain: rewinds the blockchain
 * listener's cursor so the RUNNING backend re-reads logs it already handled,
 * waits for it to catch up, and compares chain-derived row counts before and
 * after. Any increase means a log was applied twice. Sends no transaction.
 *
 *   npm --prefix backend run chain:rescan -- --from <block>
 *
 * Options:
 *   --from <block>     first block to re-read (default: CHAIN_START_BLOCK)
 *   --timeout <sec>    how long to wait for the listener (default 900)
 *
 * Reads DATABASE_URL and CHAIN_ID from backend/.env (or the environment).
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';

const envFile = path.resolve(import.meta.dirname, '..', '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const chainId = Number(process.env.CHAIN_ID ?? 80002);
const from = Number(arg('from') ?? process.env.CHAIN_START_BLOCK ?? NaN);
const timeoutSec = Number(arg('timeout') ?? 900);
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
if (!Number.isInteger(from) || from < 0) throw new Error('Pass --from <block> (or set CHAIN_START_BLOCK)');

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const key = `logs:${chainId}`;

// Rows the listener creates from logs. Each must be unchanged by a rescan.
const COUNTS = {
  'processed logs': ['SELECT count(*) FROM "ProcessedLog" WHERE "chainId" = $1', [chainId]],
  'escrow records': ['SELECT count(*) FROM "EscrowRecord"', []],
  executions: ['SELECT count(*) FROM "Execution"', []],
  'chain transactions': ['SELECT count(*) FROM "ChainTransaction"', []],
  'audit entries': ['SELECT count(*) FROM "AuditLog"', []],
  events: ['SELECT count(*) FROM "Event"', []],
};
const snapshot = async () => {
  const out = {};
  for (const [label, [sql, params]] of Object.entries(COUNTS)) {
    out[label] = Number((await client.query(sql, params)).rows[0].count);
  }
  return out;
};

try {
  const state = await client.query('SELECT "lastProcessedBlock" FROM "ChainSyncState" WHERE key = $1', [key]);
  if (state.rowCount === 0) throw new Error(`No listener cursor "${key}" yet: start the backend with BLOCKCHAIN_ENABLED=true first.`);
  const target = Number(state.rows[0].lastProcessedBlock);
  if (from > target) throw new Error(`--from ${from} is after the cursor (${target}); nothing to re-read.`);

  const before = await snapshot();
  console.log(`Cursor ${key} at block ${target}. Rewinding to ${from - 1}; the backend will re-read ${target - from + 1} block(s).`);
  console.log('Before:', before);
  if (from === 0) {
    // The cursor cannot be negative; without a row the listener restarts
    // from CHAIN_START_BLOCK.
    await client.query('DELETE FROM "ChainSyncState" WHERE key = $1', [key]);
  } else {
    await client.query('UPDATE "ChainSyncState" SET "lastProcessedBlock" = $2 WHERE key = $1', [key, from - 1]);
  }

  const deadline = Date.now() + timeoutSec * 1000;
  for (;;) {
    const row = (await client.query('SELECT "lastProcessedBlock" FROM "ChainSyncState" WHERE key = $1', [key])).rows[0];
    const now = row ? Number(row.lastProcessedBlock) : -1;
    if (now >= target) break;
    if (Date.now() > deadline) throw new Error(`The listener did not reach block ${target} within ${timeoutSec}s (at ${now}). Is the backend running?`);
    process.stdout.write(`\r  listener at block ${now} / ${target}   `);
    await new Promise((r) => setTimeout(r, 3000));
  }
  // The audit log can grow legitimately (logins etc.), so it is reported, not judged.
  const after = await snapshot();
  console.log('\nAfter: ', after);
  const grew = Object.keys(before).filter((k) => k !== 'audit entries' && after[k] > before[k]);
  if (grew.length) {
    console.error(`FAIL: ${grew.join(', ')} increased after the rescan.`);
    process.exitCode = 1;
  } else {
    console.log('OK: the rescan created no duplicate records.');
  }
} finally {
  await client.end();
}
