import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import {
  applyHttpSecurity,
  CONTENT_SECURITY_POLICY,
  STRICT_TRANSPORT_SECURITY,
} from './security.js';

@Controller('ping')
class PingController {
  @Get()
  ping() {
    return { status: 'ok' };
  }
}

@Module({ controllers: [PingController] })
class PingModule {}

async function createApp(trustProxy: boolean) {
  const app = await NestFactory.create<NestExpressApplication>(PingModule, { logger: false });
  applyHttpSecurity(app, { CORS_ORIGINS: ['https://app.example'], TRUST_PROXY: trustProxy });
  await app.init();
  return app;
}

describe('applyHttpSecurity', () => {
  let trusted: NestExpressApplication;
  let untrusted: NestExpressApplication;

  beforeAll(async () => {
    trusted = await createApp(true);
    untrusted = await createApp(false);
  });
  afterAll(async () => {
    await trusted.close();
    await untrusted.close();
  });

  it('sends the security headers on every response', async () => {
    const res = await request(trusted.getHttpServer()).get('/ping').expect(200);
    expect(res.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['permissions-policy']).toContain('camera=()');
    expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(res.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
    // Error responses carry them too.
    const missing = await request(trusted.getHttpServer()).get('/nope').expect(404);
    expect(missing.headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
  });

  it('allows no script, style or connection outside its own origin, and no framing', () => {
    const directives = new Map(
      CONTENT_SECURITY_POLICY.split('; ').map((d) => {
        const [name, ...values] = d.split(' ');
        return [name, values.join(' ')] as const;
      }),
    );
    expect(directives.get('default-src')).toBe("'self'");
    expect(directives.get('script-src')).toBe("'self'");
    expect(directives.get('style-src')).toBe("'self'");
    expect(directives.get('connect-src')).toBe("'self'");
    expect(directives.get('object-src')).toBe("'none'");
    expect(directives.get('frame-ancestors')).toBe("'none'");
    expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe-');
  });

  it('sends HSTS only when the trusted proxy reports HTTPS', async () => {
    const https = await request(trusted.getHttpServer()).get('/ping').set('X-Forwarded-Proto', 'https');
    expect(https.headers['strict-transport-security']).toBe(STRICT_TRANSPORT_SECURITY);

    const http = await request(trusted.getHttpServer()).get('/ping').set('X-Forwarded-Proto', 'http');
    expect(http.headers['strict-transport-security']).toBeUndefined();

    // Without TRUST_PROXY a client cannot claim HTTPS through the header.
    const spoofed = await request(untrusted.getHttpServer()).get('/ping').set('X-Forwarded-Proto', 'https');
    expect(spoofed.headers['strict-transport-security']).toBeUndefined();
  });

  it('answers CORS preflights only for configured origins', async () => {
    const good = await request(trusted.getHttpServer())
      .options('/ping')
      .set('Origin', 'https://app.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(good.headers['access-control-allow-origin']).toBe('https://app.example');
    expect(good.headers['access-control-allow-credentials']).toBeUndefined();
    const bad = await request(trusted.getHttpServer())
      .options('/ping')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});
