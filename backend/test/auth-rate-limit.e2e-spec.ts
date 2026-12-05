import type { INestApplication } from '@nestjs/common';
import { Wallet } from 'ethers';
import request from 'supertest';
import type { App } from 'supertest/types.js';

// Configuration is read when AppModule is first imported; this file runs in
// its own module graph, so the low limits set here apply only to this suite.
process.env.AUTH_RATE_LIMIT_PER_MINUTE = '3';
process.env.API_RATE_LIMIT_PER_MINUTE = '10';
const { createTestApp } = await import('./helpers.js');

describe('Rate limiting', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });
  afterAll(async () => {
    await app.close();
  });

  it('limits sign-in strictly, the rest of the API per client, and never health checks', async () => {
    const http = () => request(app.getHttpServer());
    const walletAddress = Wallet.createRandom().address.toLowerCase();

    // Sign-in: 3 per minute.
    const nonce: number[] = [];
    for (let i = 0; i < 5; i++) {
      nonce.push((await http().post('/api/auth/nonce').send({ walletAddress })).status);
    }
    expect(nonce).toEqual([200, 200, 200, 429, 429]);

    // Health checks are exempt, so Cloud Run's probes are never refused.
    for (let i = 0; i < 15; i++) await http().get('/api/health/live').expect(200);

    // Everything else shares the API-wide limit of 10: 5 used by sign-in above.
    const other: number[] = [];
    for (let i = 0; i < 7; i++) other.push((await http().get('/api/projects')).status);
    expect(other).toEqual([401, 401, 401, 401, 401, 429, 429]);

    const limited = await http().get('/api/projects').expect(429);
    expect(Number(limited.headers['retry-after-api'] ?? limited.headers['retry-after'])).toBeGreaterThan(0);
  });
});
