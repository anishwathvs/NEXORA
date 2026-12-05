import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import semver from 'semver';

/**
 * ethers 6.17.0 pins ws 8.21.0 (GHSA-37g9-w4hg-h9qr) and Prisma 7.10.1 pins
 * effect 3.20.0 (GHSA-7589-6fvf-x4pw). package.json "overrides" lift both to
 * the patched release of the same major version. This fails if a lockfile
 * change or a dependency bump brings a vulnerable copy back.
 */
const require = createRequire(import.meta.url);

function installedVersion(pkg: string, from?: string): string {
  const entry = require.resolve(pkg, from ? { paths: [from] } : undefined);
  let dir = dirname(entry);
  while (!dir.endsWith(join('node_modules', pkg))) dir = dirname(dir);
  return (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version: string }).version;
}

describe('patched transitive dependencies', () => {
  it('ws used by ethers is at least 8.23.0', () => {
    const ethersDir = dirname(require.resolve('ethers'));
    expect(semver.gte(installedVersion('ws', ethersDir), '8.23.0')).toBe(true);
  });

  it('effect used by the Prisma config loader is at least 3.22.1', () => {
    const configDir = dirname(require.resolve('@prisma/config'));
    expect(semver.gte(installedVersion('effect', configDir), '3.22.1')).toBe(true);
  });
});
