import type { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Wallet } from 'ethers';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import { MAX_ACTIVE_NONCES_PER_WALLET } from '../src/modules/authentication/auth.service.js';
import { api, createTestApp, resetDatabase, signIn } from './helpers.js';

describe('Authentication security', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  beforeAll(async () => {
    ({ app, prisma } = await createTestApp());
    await resetDatabase(prisma);
  });
  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  it('binds the sign-in message to the configured domain, URI and chain', async () => {
    const wallet = Wallet.createRandom();
    const res = await http().post('/api/auth/nonce').send({ walletAddress: wallet.address.toLowerCase() }).expect(200);
    const message: string = res.body.message;
    expect(message.split('\n')[0]).toBe('localhost:5173 wants you to sign in with your Ethereum account:');
    expect(message).toContain('URI: http://localhost:5173');
    expect(message).toContain('Chain ID: 80002');
    expect(message).toContain(`Nonce: ${res.body.nonce}`);
    expect(res.body.domain).toBe('localhost:5173');
  });

  it('rejects any attempt to send a role or other unknown fields', async () => {
    const wallet = Wallet.createRandom();
    const walletAddress = wallet.address.toLowerCase();
    await http().post('/api/auth/nonce').send({ walletAddress, role: 'ADMIN' }).expect(400);

    const n = await http().post('/api/auth/nonce').send({ walletAddress }).expect(200);
    const signature = await wallet.signMessage(n.body.message);
    await http().post('/api/auth/verify').send({ walletAddress, nonce: n.body.nonce, signature, role: 'ADMIN' }).expect(400);
    const ok = await http().post('/api/auth/verify').send({ walletAddress, nonce: n.body.nonce, signature }).expect(200);
    expect(ok.body.user.role).toBe('USER');
  });

  it('refuses a replayed signature', async () => {
    const wallet = Wallet.createRandom();
    const walletAddress = wallet.address.toLowerCase();
    const n = await http().post('/api/auth/nonce').send({ walletAddress }).expect(200);
    const signature = await wallet.signMessage(n.body.message);
    const body = { walletAddress, nonce: n.body.nonce, signature };
    await http().post('/api/auth/verify').send(body).expect(200);
    await http().post('/api/auth/verify').send(body).expect(401);
  });

  it('refuses a nonce issued to a different wallet', async () => {
    const a = Wallet.createRandom();
    const b = Wallet.createRandom();
    const n = await http().post('/api/auth/nonce').send({ walletAddress: a.address.toLowerCase() }).expect(200);
    const signature = await b.signMessage(n.body.message);
    await http()
      .post('/api/auth/verify')
      .send({ walletAddress: b.address.toLowerCase(), nonce: n.body.nonce, signature })
      .expect(401);
  });

  it('refuses an expired nonce', async () => {
    const wallet = Wallet.createRandom();
    const walletAddress = wallet.address.toLowerCase();
    const n = await http().post('/api/auth/nonce').send({ walletAddress }).expect(200);
    await prisma.client.authNonce.update({ where: { nonce: n.body.nonce }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const signature = await wallet.signMessage(n.body.message);
    const res = await http().post('/api/auth/verify').send({ walletAddress, nonce: n.body.nonce, signature }).expect(401);
    expect(res.body.message).toMatch(/expired/i);
  });

  it('keeps at most a few active challenges per wallet', async () => {
    const wallet = Wallet.createRandom();
    const walletAddress = wallet.address.toLowerCase();
    const first = await http().post('/api/auth/nonce').send({ walletAddress }).expect(200);
    for (let i = 0; i < MAX_ACTIVE_NONCES_PER_WALLET + 2; i++) {
      await http().post('/api/auth/nonce').send({ walletAddress }).expect(200);
    }
    expect(await prisma.client.authNonce.count({ where: { walletAddress } })).toBe(MAX_ACTIVE_NONCES_PER_WALLET);
    const signature = await wallet.signMessage(first.body.message);
    await http().post('/api/auth/verify').send({ walletAddress, nonce: first.body.nonce, signature }).expect(401);
  });

  it('refuses sign-in requests from origins that are not allowed', async () => {
    const walletAddress = Wallet.createRandom().address.toLowerCase();
    await http().post('/api/auth/nonce').set('Origin', 'https://evil.example').send({ walletAddress }).expect(403);
    await http().post('/api/auth/nonce').set('Origin', 'http://localhost:5173').send({ walletAddress }).expect(200);
  });

  it('only answers CORS preflights for configured origins', async () => {
    const good = await http()
      .options('/api/projects')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST');
    expect(good.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(good.headers['access-control-allow-headers']).toBe('Content-Type,Authorization');
    const bad = await http()
      .options('/api/projects')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('sends baseline security headers and hides the framework', async () => {
    const res = await http().get('/api/health').expect(200);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  it('rejects tokens with the wrong audience, algorithm or signature', async () => {
    const user = await signIn(app);
    await api(app, user).get('/auth/me').expect(200);

    const secret = 'e2e-test-secret-0123456789abcdef0123456789abcdef';
    const jwt = new JwtService();
    const wrongAudience = await jwt.signAsync({ sub: user.id, wallet: user.address }, { secret, issuer: 'nexora', audience: 'other' });
    const wrongAlg = await jwt.signAsync({ sub: user.id, wallet: user.address }, { secret, issuer: 'nexora', audience: 'nexora-api', algorithm: 'HS512' });
    const wrongSecret = await jwt.signAsync({ sub: user.id, wallet: user.address }, { secret: 'y'.repeat(48), issuer: 'nexora', audience: 'nexora-api' });
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: user.id, wallet: user.address, iss: 'nexora', aud: 'nexora-api' })).toString('base64url');
    const unsigned = `${header}.${payload}.`;

    for (const token of [wrongAudience, wrongAlg, wrongSecret, unsigned]) {
      await http().get('/api/auth/me').set('Authorization', `Bearer ${token}`).expect(401);
    }
  });

  it('does not let a user raise their own role', async () => {
    const user = await signIn(app);
    await api(app, user).patch(`/users/${user.id}/role`, { role: 'ADMIN' }).expect(403);
    const me = await api(app, user).get('/auth/me').expect(200);
    expect(me.body.role).toBe('USER');
  });
});
