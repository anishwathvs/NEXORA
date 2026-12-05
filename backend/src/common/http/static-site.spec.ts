import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { applyHttpSecurity } from './security.js';
import { serveStaticSite } from './static-site.js';

@Controller('health')
class PingController {
  @Get()
  ping() {
    return { status: 'ok' };
  }
}

@Module({ controllers: [PingController] })
class PingModule {}

describe('serveStaticSite', () => {
  let dir: string;
  let app: NestExpressApplication;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'nexora-static-'));
    mkdirSync(path.join(dir, 'assets'));
    writeFileSync(
      path.join(dir, 'index.html'),
      '<!doctype html><title>NEXORA</title>',
    );
    writeFileSync(
      path.join(dir, 'assets', 'index-abc123.js'),
      'console.log(1)',
    );
    writeFileSync(path.join(dir, 'favicon.svg'), '<svg/>');
    app = await NestFactory.create<NestExpressApplication>(PingModule, {
      logger: false,
    });
    app.setGlobalPrefix('api');
    applyHttpSecurity(app, {
      CORS_ORIGINS: ['http://localhost:8080'],
      TRUST_PROXY: true,
    });
    expect(serveStaticSite(app, dir, 'api')).toBe(true);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves index.html for client-side routes, always revalidated', async () => {
    for (const route of ['/', '/demo', '/commitments/123/journey']) {
      const res = await request(app.getHttpServer()).get(route).expect(200);
      expect(res.text).toContain('<title>NEXORA</title>');
      expect(res.headers['cache-control']).toBe('no-cache');
    }
  });

  it('caches fingerprinted assets for a year and revalidates other files', async () => {
    const asset = await request(app.getHttpServer())
      .get('/assets/index-abc123.js')
      .expect(200);
    expect(asset.headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );
    const icon = await request(app.getHttpServer())
      .get('/favicon.svg')
      .expect(200);
    expect(icon.headers['cache-control']).toBe('no-cache');
  });

  it('never answers API paths or missing files with the app', async () => {
    const api = await request(app.getHttpServer())
      .get('/api/health')
      .expect(200);
    expect(api.body).toEqual({ status: 'ok' });
    expect(api.headers['cache-control']).toBe('no-store');
    const missingApi = await request(app.getHttpServer())
      .get('/api/nope')
      .expect(404);
    expect(missingApi.text).not.toContain('<title>NEXORA</title>');
    await request(app.getHttpServer())
      .get('/assets/missing-000.js')
      .expect(404);
    await request(app.getHttpServer()).post('/demo').expect(404);
  });

  it('refuses a directory without a build', () => {
    expect(() => serveStaticSite(app, tmpdir(), 'api')).toThrow(/index.html/);
  });
});
