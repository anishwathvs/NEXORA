import { CloudLogger, createLogger } from './cloud-logger.js';

describe('CloudLogger', () => {
  it('is used only when LOG_FORMAT=json', () => {
    expect(createLogger('json')).toBeInstanceOf(CloudLogger);
    expect(createLogger(' JSON ')).toBeInstanceOf(CloudLogger);
    expect(createLogger(undefined)).toBeUndefined();
    expect(createLogger('text')).toBeUndefined();
  });

  it('writes one JSON line per entry with a Cloud Logging severity and no colour codes', () => {
    const out: string[] = [];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => (out.push(String(chunk)), true));
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => (out.push(String(chunk)), true));
    try {
      const logger = new CloudLogger();
      logger.log('listening', 'Bootstrap');
      logger.warn('slow', 'Chain');
      logger.error('failed', 'Webhook');
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
    const entries = out.join('').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(entries.map((e) => [e.severity, e.level, e.message, e.context])).toEqual([
      ['INFO', 'log', 'listening', 'Bootstrap'],
      ['WARNING', 'warn', 'slow', 'Chain'],
      ['ERROR', 'error', 'failed', 'Webhook'],
    ]);
    expect(out.join('')).not.toContain('\u001b[');
  });
});
