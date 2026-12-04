#!/usr/bin/env node
// Creates each package's local env file from its .env.example template.
// Existing files are never overwritten.
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const targets = [
  ['frontend/.env.example', 'frontend/.env.local'],
  ['backend/.env.example', 'backend/.env'],
  ['blockchain/.env.example', 'blockchain/.env'],
];

for (const [template, target] of targets) {
  const from = join(root, template);
  const to = join(root, target);
  if (existsSync(to)) {
    console.log(`skip    ${target} (already exists)`);
  } else {
    copyFileSync(from, to);
    console.log(`created ${target} from ${template}`);
  }
}
console.log('\nFill in the empty values (DATABASE_URL, RPC URLs) before using features that need them.');
