import { eventFingerprint } from './event-fingerprint.js';

const base = {
  projectId: 'p1',
  type: 'BREAKING_CHANGE' as const,
  title: 'Release 2.0',
};

describe('eventFingerprint', () => {
  it('identifies by externalId first, case- and space-insensitively', () => {
    expect(eventFingerprint({ ...base, externalId: 'GHSA-1234 ' })).toBe(
      eventFingerprint({
        ...base,
        title: 'different',
        externalId: 'ghsa-1234',
      }),
    );
  });

  it('falls back to version, then title', () => {
    expect(eventFingerprint({ ...base, version: 'v2.0.0' })).toBe(
      eventFingerprint({ ...base, title: 'x', version: '2.0.0' }),
    );
    expect(eventFingerprint({ ...base, title: '  Release   2.0 ' })).toBe(
      eventFingerprint(base),
    );
  });

  it('distinguishes projects and event types', () => {
    expect(eventFingerprint(base)).not.toBe(
      eventFingerprint({ ...base, projectId: 'p2' }),
    );
    expect(eventFingerprint(base)).not.toBe(
      eventFingerprint({ ...base, type: 'DEPRECATION' }),
    );
  });
});
