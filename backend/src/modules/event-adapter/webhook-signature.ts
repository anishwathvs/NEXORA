import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Per-project webhook secret, derived from the master secret. Each project's
 * maintainers configure their own secret on their repository, so knowing it
 * lets them sign deliveries for that repository only. Rotating the project's
 * secret (a new version) invalidates the previous one without touching any
 * other project. Version 1 keeps the original derivation, so webhooks
 * installed before rotation existed keep working.
 */
export function projectWebhookSecret(
  master: string,
  projectId: string,
  version = 1,
): string {
  if (!Number.isInteger(version) || version < 1)
    throw new RangeError('Webhook secret version must be a positive integer');
  const label =
    version === 1
      ? `nexora-github-webhook:${projectId}`
      : `nexora-github-webhook:${projectId}:v${version}`;
  return createHmac('sha256', master).update(label).digest('hex');
}

/** The X-Hub-Signature-256 value GitHub sends for `body`. */
export function signWebhookBody(secret: string, body: Buffer | string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

/** Constant-time check of an X-Hub-Signature-256 header against the raw body. */
export function verifyWebhookSignature(
  secret: string,
  body: Buffer,
  header: string | undefined,
): boolean {
  if (!header || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
  const expected = Buffer.from(signWebhookBody(secret, body));
  const received = Buffer.from(header);
  return (
    expected.length === received.length && timingSafeEqual(expected, received)
  );
}
