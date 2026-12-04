import { describe, expect, it } from 'vitest';
import { assessVersionImpact, isMajorRelease } from './version-impact.js';

const release = (previousVersion: string | null, version: string) =>
  ({ type: 'RELEASE', previousVersion, version }) as const;
const breaking = (previousVersion: string | null, version: string) =>
  ({ type: 'BREAKING_CHANGE', previousVersion, version }) as const;

describe('assessVersionImpact', () => {
  describe('patch and minor releases', () => {
    it('a patch inside the range is picked up', () => {
      const r = assessVersionImpact('^1.4.0', release('1.4.2', '1.4.3'));
      expect(r).toMatchObject({ verdict: 'AFFECTED', affected: true });
      expect(r.reason).toContain('admits 1.4.3');
    });
    it('a minor release inside a caret range is picked up', () => {
      expect(
        assessVersionImpact('^1.4.0', release('1.4.3', '1.5.0')).verdict,
      ).toBe('AFFECTED');
    });
    it('a minor release outside a tilde range leaves the project pinned', () => {
      const r = assessVersionImpact('~1.4.0', release('1.4.3', '1.5.0'));
      expect(r).toMatchObject({ verdict: 'UNAFFECTED', affected: false });
      expect(r.reason).toContain('does not admit 1.5.0');
    });
    it('an exact pin is unaffected by a newer patch', () => {
      expect(
        assessVersionImpact('1.4.2', release('1.4.2', '1.4.3')).verdict,
      ).toBe('UNAFFECTED');
    });
  });

  describe('major (breaking) releases', () => {
    it('a project on the old major line needs a migration', () => {
      const r = assessVersionImpact('^1.4.0', breaking('1.9.0', '2.0.0'));
      expect(r.verdict).toBe('AFFECTED');
      expect(r.reason).toContain('a migration is needed');
    });
    it('a RELEASE that raises the major version is treated as breaking', () => {
      expect(isMajorRelease(release('1.9.0', 'v2.0.0'))).toBe(true);
      expect(
        assessVersionImpact('^1.4.0', release('1.9.0', 'v2.0.0')).reason,
      ).toContain('a migration is needed');
    });
    it('a project already on the new major is unaffected', () => {
      const r = assessVersionImpact('^2.0.0', breaking('1.9.0', '2.0.0'));
      expect(r.verdict).toBe('UNAFFECTED');
      expect(r.reason).toContain('already targets 2.x');
    });
    it('an open-ended range installs the breaking version automatically', () => {
      const r = assessVersionImpact('>=1.0.0', breaking('1.9.0', '2.0.0'));
      expect(r.verdict).toBe('AFFECTED');
      expect(r.reason).toContain('next install picks up the breaking release');
    });
    it('a new major beyond the range is breaking even without a previous version', () => {
      const r = assessVersionImpact('^1.4.0', release(null, 'v2.0.0'));
      expect(r.verdict).toBe('AFFECTED');
      expect(r.reason).toContain('starts major line 2');
      // ...but a minor beyond a tilde range is only a pin.
      expect(
        assessVersionImpact('~1.4.0', release(null, '1.5.0')).verdict,
      ).toBe('UNAFFECTED');
    });
    it('a range spanning both majors is affected', () => {
      expect(
        assessVersionImpact('^1.0.0 || ^2.0.0', breaking('1.9.0', '2.0.0'))
          .verdict,
      ).toBe('AFFECTED');
    });
  });

  describe('prereleases', () => {
    it('a caret range never selects a prerelease of the next major', () => {
      const r = assessVersionImpact(
        '^1.4.0',
        release('1.9.0', '1.10.0-beta.1'),
      );
      expect(r.verdict).toBe('UNAFFECTED');
      expect(r.reason).toContain('(a prerelease)');
    });
    it('a range that names the same prerelease tuple selects it', () => {
      expect(
        assessVersionImpact(
          '>=1.10.0-beta.0',
          release('1.9.0', '1.10.0-beta.1'),
        ).verdict,
      ).toBe('AFFECTED');
    });
    it('a breaking prerelease still flags projects on the old line', () => {
      expect(
        assessVersionImpact('^1.4.0', breaking('1.9.0', '2.0.0-rc.1')).verdict,
      ).toBe('AFFECTED');
    });
  });

  describe('security advisories', () => {
    const advisory = (affectedRange: string | null) =>
      ({ type: 'SECURITY_ADVISORY', affectedRange }) as const;
    it('an overlapping range is affected', () => {
      const r = assessVersionImpact('^1.4.0', advisory('<1.9.1'));
      expect(r.verdict).toBe('AFFECTED');
      expect(r.reason).toContain('overlaps the vulnerable versions <1.9.1');
    });
    it('a range outside the vulnerable versions is unaffected', () => {
      expect(assessVersionImpact('^2.0.0', advisory('<1.9.1')).verdict).toBe(
        'UNAFFECTED',
      );
    });
    it('an advisory without a vulnerable range is assumed to affect everyone', () => {
      expect(assessVersionImpact('^2.0.0', advisory(null))).toMatchObject({
        verdict: 'UNKNOWN',
        affected: true,
      });
    });
  });

  describe('incompatible or missing data never hides impact', () => {
    it('no declared range', () => {
      expect(
        assessVersionImpact(null, breaking('1.0.0', '2.0.0')),
      ).toMatchObject({ verdict: 'UNKNOWN', affected: true });
    });
    it('a non-semver range such as a git URL', () => {
      const r = assessVersionImpact(
        'github:acme/core#main',
        breaking('1.0.0', '2.0.0'),
      );
      expect(r).toMatchObject({ verdict: 'UNKNOWN', affected: true });
      expect(r.reason).toContain('not a semantic version range');
    });
    it('a non-semver event version', () => {
      expect(
        assessVersionImpact('^1.0.0', release(null, 'nightly')),
      ).toMatchObject({ verdict: 'UNKNOWN', affected: true });
    });
    it('an event with no version', () => {
      expect(assessVersionImpact('^1.0.0', { type: 'RELEASE' }).verdict).toBe(
        'UNKNOWN',
      );
    });
    it('version-independent events affect every dependent', () => {
      expect(
        assessVersionImpact('^9.0.0', { type: 'MAINTAINER_ABANDONMENT' })
          .verdict,
      ).toBe('AFFECTED');
      expect(
        assessVersionImpact('^9.0.0', { type: 'DEPRECATION' }).verdict,
      ).toBe('AFFECTED');
    });
  });
});
