import { randomBytes } from 'node:crypto';
import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getAddress, verifyMessage } from 'ethers';
import type { JwtPayload } from '../../common/auth/auth-user.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaService } from '../../prisma/prisma.service.js';

/** Unused, unexpired challenges allowed per wallet; older ones are discarded. */
export const MAX_ACTIVE_NONCES_PER_WALLET = 5;

/**
 * Builds an EIP-4361 (Sign-In with Ethereum) style message. Binding the
 * domain and URI lets wallets warn users when a different site asks them to
 * sign it, so a phishing page cannot relay NEXORA challenges.
 */
export function buildSignInMessage(params: {
  domain: string;
  uri: string;
  address: string;
  nonce: string;
  chainId: number;
  issuedAt: Date;
  expiresAt: Date;
}): string {
  return [
    `${params.domain} wants you to sign in with your Ethereum account:`,
    getAddress(params.address),
    '',
    'Sign in to NEXORA. This request does not trigger a blockchain transaction or cost any fees.',
    '',
    `URI: ${params.uri}`,
    'Version: 1',
    `Chain ID: ${params.chainId}`,
    `Nonce: ${params.nonce}`,
    `Issued At: ${params.issuedAt.toISOString()}`,
    `Expiration Time: ${params.expiresAt.toISOString()}`,
  ].join('\n');
}

/**
 * Wallet sign-in: the client requests a one-time nonce, signs the returned
 * message with its wallet (EIP-191 personal_sign) and exchanges the signature
 * for a JWT. Nonces are single-use, expire, and are bound to one wallet.
 * The server only ever verifies the message it generated and stored itself.
 */
@Injectable()
export class AuthService {
  private readonly nonceTtlMs: number;
  private readonly chainId: number;
  private readonly adminWallets: Set<string>;
  private readonly domain: string;
  private readonly uri: string;
  private readonly allowedOrigins: Set<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.nonceTtlMs = config.get('AUTH_NONCE_TTL_SECONDS', { infer: true }) * 1000;
    this.chainId = config.get('CHAIN_ID', { infer: true });
    this.adminWallets = new Set(config.get('ADMIN_WALLET_ADDRESSES', { infer: true }));
    this.domain = config.get('AUTH_DOMAIN', { infer: true });
    this.uri = config.get('AUTH_URI', { infer: true });
    this.allowedOrigins = new Set(config.get('CORS_ORIGINS', { infer: true }));
  }

  /**
   * Browsers always send Origin on these POSTs. A request from a site that is
   * not an allowed origin is refused even if it bypassed CORS preflight.
   * Non-browser clients (no Origin header) are allowed.
   */
  assertAllowedOrigin(origin: string | undefined): void {
    if (origin !== undefined && !this.allowedOrigins.has(origin.replace(/\/+$/, ''))) {
      throw new ForbiddenException('Sign-in is not allowed from this origin');
    }
  }

  async createNonce(walletAddress: string) {
    const nonce = randomBytes(16).toString('hex');
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + this.nonceTtlMs);
    const message = buildSignInMessage({
      domain: this.domain,
      uri: this.uri,
      address: walletAddress,
      nonce,
      chainId: this.chainId,
      issuedAt,
      expiresAt,
    });

    await this.prisma.client.$transaction(async (tx) => {
      // Drop this wallet's spent or expired challenges, then cap the rest.
      await tx.authNonce.deleteMany({
        where: { walletAddress, OR: [{ usedAt: { not: null } }, { expiresAt: { lt: issuedAt } }] },
      });
      const active = await tx.authNonce.findMany({
        where: { walletAddress },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
        skip: MAX_ACTIVE_NONCES_PER_WALLET - 1,
      });
      if (active.length > 0) await tx.authNonce.deleteMany({ where: { id: { in: active.map((a) => a.id) } } });
      await tx.authNonce.create({ data: { walletAddress, nonce, message, expiresAt } });
    });
    return { nonce, message, expiresAt, domain: this.domain, chainId: this.chainId };
  }

  async verify(walletAddress: string, nonce: string, signature: string) {
    const db = this.prisma.client;
    const record = await db.authNonce.findUnique({ where: { nonce } });
    if (!record || record.walletAddress !== walletAddress) throw new UnauthorizedException('Unknown nonce');
    if (record.usedAt) throw new UnauthorizedException('Nonce already used');
    if (record.expiresAt.getTime() < Date.now()) throw new UnauthorizedException('Nonce expired');

    let recovered: string;
    try {
      recovered = verifyMessage(record.message, signature).toLowerCase();
    } catch {
      throw new UnauthorizedException('Malformed signature');
    }
    if (recovered !== walletAddress) throw new UnauthorizedException('Signature does not match the wallet address');

    // Roles come only from server configuration, never from the request.
    const isAdmin = this.adminWallets.has(walletAddress);
    const user = await db.$transaction(async (tx) => {
      // Consume the nonce atomically so a signature cannot be replayed.
      const consumed = await tx.authNonce.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: new Date() } });
      if (consumed.count !== 1) throw new UnauthorizedException('Nonce already used');

      const existing = await tx.user.findUnique({ where: { walletAddress } });
      const saved = existing
        ? await tx.user.update({
            where: { id: existing.id },
            data: { lastLoginAt: new Date(), ...(isAdmin ? { role: 'ADMIN' as const } : {}) },
          })
        : await tx.user.create({ data: { walletAddress, lastLoginAt: new Date(), role: isAdmin ? 'ADMIN' : 'USER' } });
      if (!existing) {
        await this.audit.record(tx, { actorId: saved.id, action: 'user.registered', entityType: 'User', entityId: saved.id });
      }
      return saved;
    });

    const payload: JwtPayload = { sub: user.id, wallet: user.walletAddress };
    const accessToken = await this.jwt.signAsync(payload);
    const { exp } = this.jwt.decode<{ exp: number }>(accessToken);
    return { accessToken, tokenType: 'Bearer', expiresAt: new Date(exp * 1000), user };
  }
}
