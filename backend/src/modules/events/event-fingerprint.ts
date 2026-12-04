import { createHash } from 'node:crypto';
import type { EventType } from '../../generated/prisma/client.js';

/**
 * Identity of an upstream event, used to reject duplicates. Precedence:
 * externalId (e.g. GitHub release/advisory id) → version → normalised title.
 */
export function eventFingerprint(e: {
  projectId: string;
  type: EventType;
  externalId?: string | null;
  version?: string | null;
  title: string;
}): string {
  const normalise = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
  const identity = e.externalId
    ? ['external', normalise(e.externalId)]
    : e.version
      ? ['version', normalise(e.version).replace(/^v/, '')]
      : ['title', normalise(e.title)];
  return createHash('sha256')
    .update(JSON.stringify([e.projectId, e.type, ...identity]))
    .digest('hex');
}
