import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  advisoryAffectedRange,
  classifyRelease,
  parseDelivery,
  previousStableVersion,
} from './github-webhook.mapper.js';
import {
  projectWebhookSecret,
  signWebhookBody,
  verifyWebhookSignature,
} from './webhook-signature.js';

const repository = { id: 42, full_name: 'acme/core' };
const release = (over: Record<string, unknown> = {}) => ({
  action: 'published',
  release: {
    id: 1,
    tag_name: 'v2.0.0',
    name: 'Core 2.0',
    body: 'Removes the legacy client.',
    html_url: 'https://github.com/acme/core/releases/tag/v2.0.0',
    draft: false,
    prerelease: false,
    published_at: '2026-12-01T10:00:00Z',
    ...over,
  },
  repository,
});

describe('webhook signatures', () => {
  const body = Buffer.from('{"zen":"Keep it logically awesome."}');
  it('accepts the exact signature GitHub computes and rejects anything else', () => {
    const secret = projectWebhookSecret('m'.repeat(32), 'project-a');
    expect(
      verifyWebhookSignature(secret, body, signWebhookBody(secret, body)),
    ).toBe(true);
    expect(
      verifyWebhookSignature(
        secret,
        Buffer.from(`${body.toString()} `),
        signWebhookBody(secret, body),
      ),
    ).toBe(false);
    expect(verifyWebhookSignature(secret, body, undefined)).toBe(false);
    expect(verifyWebhookSignature(secret, body, 'sha1=abc')).toBe(false);
    expect(
      verifyWebhookSignature(secret, body, signWebhookBody('other', body)),
    ).toBe(false);
  });
  it("derives a different secret per project, so one project cannot sign another's deliveries", () => {
    const a = projectWebhookSecret('m'.repeat(32), 'project-a');
    const b = projectWebhookSecret('m'.repeat(32), 'project-b');
    expect(a).not.toBe(b);
    expect(verifyWebhookSignature(a, body, signWebhookBody(b, body))).toBe(
      false,
    );
  });
  it('keeps the original secret for version 1 and issues a new one per rotation', () => {
    const master = 'm'.repeat(32);
    // Webhooks installed before rotation existed were configured with this value.
    const original = createHmac('sha256', master)
      .update('nexora-github-webhook:project-a')
      .digest('hex');
    expect(projectWebhookSecret(master, 'project-a')).toBe(original);
    expect(projectWebhookSecret(master, 'project-a', 1)).toBe(original);
    const v2 = projectWebhookSecret(master, 'project-a', 2);
    const v3 = projectWebhookSecret(master, 'project-a', 3);
    expect(new Set([original, v2, v3]).size).toBe(3);
    expect(
      verifyWebhookSignature(v2, body, signWebhookBody(original, body)),
    ).toBe(false);
    // Another project's rotated secret is unrelated too.
    expect(projectWebhookSecret(master, 'project-b', 2)).not.toBe(v2);
    expect(() => projectWebhookSecret(master, 'project-a', 0)).toThrow(RangeError);
    expect(() => projectWebhookSecret(master, 'project-a', 1.5)).toThrow(RangeError);
  });
});

describe('parseDelivery', () => {
  it('acts on published releases only', () => {
    expect(parseDelivery('release', release()).kind).toBe('release');
    expect(
      parseDelivery('release', { ...release(), action: 'created' }),
    ).toMatchObject({ kind: 'ignore' });
    expect(parseDelivery('release', release({ draft: true }))).toMatchObject({
      kind: 'ignore',
      reason: 'Draft releases are not events',
    });
  });
  it('rejects malformed payloads with the reason', () => {
    const r = parseDelivery('release', {
      action: 'published',
      repository,
      release: { tag_name: 'v1' },
    });
    expect(r.kind).toBe('invalid');
    expect(
      parseDelivery('release', release({ html_url: 'javascript:alert(1)' }))
        .kind,
    ).toBe('invalid');
    expect(
      parseDelivery('repository_advisory', {
        action: 'published',
        repository,
        repository_advisory: { ghsa_id: 'nope' },
      }).kind,
    ).toBe('invalid');
  });
  it('ignores events NEXORA does not act on, and answers pings', () => {
    expect(parseDelivery('push', { repository })).toMatchObject({
      kind: 'ignore',
    });
    expect(parseDelivery('ping', { repository })).toEqual({ kind: 'ping' });
  });
});

describe('classifyRelease', () => {
  it('a major bump is a HIGH breaking change', () => {
    expect(
      classifyRelease({
        tag: 'v2.0.0',
        previousVersion: '1.9.0',
        prerelease: false,
      }),
    ).toMatchObject({ type: 'BREAKING_CHANGE', severity: 'HIGH' });
  });
  it('"critical" in the notes makes it CRITICAL', () => {
    const c = classifyRelease({
      tag: 'v2.0.0',
      previousVersion: '1.9.0',
      prerelease: false,
      body: 'Critical: removes the legacy client',
    });
    expect(c).toMatchObject({ type: 'BREAKING_CHANGE', severity: 'CRITICAL' });
    expect(c.reasons).toContain('the release name or notes call it critical');
  });
  it('a minor release is a MEDIUM release; announced BREAKING CHANGEs are breaking', () => {
    expect(
      classifyRelease({
        tag: '1.5.0',
        previousVersion: '1.4.2',
        prerelease: false,
      }),
    ).toMatchObject({ type: 'RELEASE', severity: 'MEDIUM' });
    expect(
      classifyRelease({
        tag: '1.5.0',
        previousVersion: '1.4.2',
        prerelease: false,
        body: 'BREAKING CHANGE: drops Node 18',
      }).type,
    ).toBe('BREAKING_CHANGE');
  });
  it('a prerelease is LOW, even when it says critical', () => {
    expect(
      classifyRelease({
        tag: '2.0.0-rc.1',
        previousVersion: '1.9.0',
        prerelease: true,
        body: 'critical',
      }),
    ).toMatchObject({ type: 'BREAKING_CHANGE', severity: 'LOW' });
  });
  it('without an earlier release it cannot call it a major bump', () => {
    const c = classifyRelease({
      tag: 'v2.0.0',
      previousVersion: null,
      prerelease: false,
    });
    expect(c.type).toBe('RELEASE');
    expect(c.reasons).toContain('no earlier release to compare with');
  });
});

describe('previousStableVersion', () => {
  it('is the highest stable version below the new tag', () => {
    expect(
      previousStableVersion('v2.0.0', [
        'v1.9.0',
        '1.10.1',
        '2.0.0-rc.1',
        'v2.1.0',
        'nightly',
      ]),
    ).toBe('1.10.1');
    expect(previousStableVersion('v1.0.0', ['v1.0.0', 'v2.0.0'])).toBeNull();
  });
});

describe('advisoryAffectedRange', () => {
  const advisory = (vulns: { name: string; range: string }[]) => ({
    ghsa_id: 'GHSA-xxxx-xxxx-xxxx',
    summary: 's',
    html_url:
      'https://github.com/acme/core/security/advisories/GHSA-xxxx-xxxx-xxxx',
    vulnerabilities: vulns.map((v) => ({
      package: { ecosystem: 'npm', name: v.name },
      vulnerable_version_range: v.range,
    })),
  });
  it("picks the project's package and converts GitHub's comma syntax", () => {
    expect(
      advisoryAffectedRange(
        advisory([
          { name: 'other', range: '< 9' },
          { name: '@acme/core', range: '>= 1.0.0, < 1.9.1' },
        ]),
        '@acme/core',
      ),
    ).toBe('>= 1.0.0 < 1.9.1');
  });
  it('uses the only listed package, and gives up when several match nothing', () => {
    expect(
      advisoryAffectedRange(advisory([{ name: 'x', range: '< 2' }]), null),
    ).toBe('< 2');
    expect(
      advisoryAffectedRange(
        advisory([
          { name: 'x', range: '< 2' },
          { name: 'y', range: '< 3' },
        ]),
        null,
      ),
    ).toBeNull();
  });
});
