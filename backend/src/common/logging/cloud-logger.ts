import { ConsoleLogger, type LogLevel } from '@nestjs/common';

/** Cloud Logging severities for Nest's log levels. */
const SEVERITY: Record<LogLevel, string> = {
  fatal: 'CRITICAL',
  error: 'ERROR',
  warn: 'WARNING',
  log: 'INFO',
  debug: 'DEBUG',
  verbose: 'DEBUG',
};

/**
 * One JSON object per line, without colour codes, with the `severity` field
 * Cloud Logging reads (Nest's own JSON output only has `level`). Used when
 * LOG_FORMAT=json, which the container image sets.
 */
export class CloudLogger extends ConsoleLogger {
  constructor() {
    super({ json: true, colors: false });
  }

  protected override getJsonLogObject(
    message: unknown,
    options: Parameters<ConsoleLogger['getJsonLogObject']>[1],
  ): ReturnType<ConsoleLogger['getJsonLogObject']> {
    return {
      severity: SEVERITY[options.logLevel] ?? 'DEFAULT',
      ...super.getJsonLogObject(message, options),
    };
  }
}

export function createLogger(format: string | undefined): CloudLogger | undefined {
  return format?.trim().toLowerCase() === 'json' ? new CloudLogger() : undefined;
}
