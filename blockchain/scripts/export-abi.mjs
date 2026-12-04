/**
 * Writes the ABIs the backend needs to blockchain/abi/ from the Hardhat build
 * artifacts, plus events.json: every event's name, topic hash and parameters.
 *
 *   npm run abi          # build first, then export
 *   npm run abi:check    # fail if abi/ is out of date with the contracts
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { keccak256, toUtf8Bytes } from 'ethers';

const root = path.resolve(import.meta.dirname, '..');
const CONTRACTS = ['CommitmentRegistry', 'EscrowManager', 'MockERC20'];
const check = process.argv.includes('--check');

const signature = (e) => `${e.name}(${e.inputs.map(type).join(',')})`;
function type(input) {
  if (!input.type.startsWith('tuple')) return input.type;
  return `(${input.components.map(type).join(',')})${input.type.slice('tuple'.length)}`;
}

const outputs = new Map();
const events = {};
for (const name of CONTRACTS) {
  const artifactPath = path.join(root, 'artifacts', 'contracts', `${name}.sol`, `${name}.json`);
  let artifact;
  try {
    artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
  } catch {
    console.error(`Missing artifact ${path.relative(root, artifactPath)}. Run "npm run build" first.`);
    process.exit(1);
  }
  if (!Array.isArray(artifact.abi) || artifact.abi.length === 0) {
    console.error(`${name}: artifact has no ABI.`);
    process.exit(1);
  }
  outputs.set(`${name}.json`, `${JSON.stringify(artifact.abi, null, 2)}\n`);
  events[name] = artifact.abi
    .filter((item) => item.type === 'event')
    .map((e) => ({
      name: e.name,
      signature: signature(e),
      topic0: keccak256(toUtf8Bytes(signature(e))),
      inputs: e.inputs.map((i) => ({ name: i.name, type: type(i), indexed: i.indexed })),
    }));
}
outputs.set('events.json', `${JSON.stringify(events, null, 2)}\n`);

const dir = path.join(root, 'abi');
let stale = [];
if (check) {
  for (const [file, content] of outputs) {
    const current = await readFile(path.join(dir, file), 'utf8').catch(() => null);
    if (current !== content) stale.push(file);
  }
  if (stale.length) {
    console.error(`abi/ is out of date: ${stale.join(', ')}. Run "npm run abi".`);
    process.exit(1);
  }
  console.log(`abi/ is up to date (${outputs.size} files).`);
} else {
  await mkdir(dir, { recursive: true });
  for (const [file, content] of outputs) await writeFile(path.join(dir, file), content);
  console.log(`Wrote ${outputs.size} files to abi/: ${[...outputs.keys()].join(', ')}`);
}
