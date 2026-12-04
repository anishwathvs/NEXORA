import type { INestApplication } from '@nestjs/common';
import { Wallet } from 'ethers';
import request from 'supertest';
import type { App } from 'supertest/types.js';

// Configuration is read when AppModule is first imported; this file runs in
// its own module graph, so a low limit set here applies only to this suite.
process.env.AUTH_RATE_LIMIT_PER_MINUTE = '3';
const { createTestApp } = await import('./helpers.js');

describe('Authentication rate limiting', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });
  afterAll(async () => {
    await app.close();
  });

  it('answers 429 once a client exceeds the per-minute limit', async () => {
    const walletAddress = Wallet.createRandom().address.toLowerCase();
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await request(app.getHttpServer()).post('/api/auth/nonce').send({ walletAddress });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 3)).toEqual([200, 200, 200]);
    expect(statuses.slice(3)).toEqual([429, 429]);
    // Other endpoints are not throttled by the auth limit.
    await request(app.getHttpServer()).get('/api/health').expect(200);
  });
});
