import { randomBytes } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { verifyMessage } from 'ethers';
import type { JwtPayload } from '../../common/auth/auth-user.js';
import { AuditService } from '../../common/audit/audit.service.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export function buildSignInMessage(params: {
  address: string;
  nonce: string;
  chainId: number;
  issuedAt: Date;
  expiresAt: Date;
}): string {
  return [
    'NEXORA wants you to sign in with your Ethereum account:',
    params.address,
    '',
    'Sign in to NEXORA. This request does not trigger a blockchain transaction or cost any fees.',
    '',
    `Chain ID: ${params.chainId}`,
    `Nonce: ${params.nonce}`,
    `Issued At: ${params.issuedAt.toISOString()}`,
    `Expiration Time: ${params.expiresAt.toISOString()}`,
  ].join('\n');
}

/**
 * Wallet sign-in: the client requests a one-time nonce, signs the returned
 * message with its wallet (EIP-191 personal_sign) and exchanges the signature
 * for a JWT. Nonces are single-use and expire.
 */
@Injectable()
export class AuthService {
  private readonly nonceTtlMs: number;
  private readonly chainId: number;
  private readonly adminWallets: Set<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.nonceTtlMs =
      config.get('AUTH_NONCE_TTL_SECONDS', { infer: true }) * 1000;
    this.chainId = config.get('CHAIN_ID', { infer: true });
    this.adminWallets = new Set(
      config.get('ADMIN_WALLET_ADDRESSES', { infer: true }),
    );
  }

  async createNonce(walletAddress: string) {
    const nonce = randomBytes(16).toString('hex');
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + this.nonceTtlMs);
    const message = buildSignInMessage({
      address: walletAddress,
      nonce,
      chainId: this.chainId,
      issuedAt,
      expiresAt,
    });
    await this.prisma.client.authNonce.create({
      data: { walletAddress, nonce, message, expiresAt },
    });
    return { nonce, message, expiresAt };
  }

  async verify(walletAddress: string, nonce: string, signature: string) {
    const db = this.prisma.client;
    const record = await db.authNonce.findUnique({ where: { nonce } });
    if (!record || record.walletAddress !== walletAddress)
      throw new UnauthorizedException('Unknown nonce');
    if (record.usedAt) throw new UnauthorizedException('Nonce already used');
    if (record.expiresAt.getTime() < Date.now())
      throw new UnauthorizedException('Nonce expired');

    let recovered: string;
    try {
      recovered = verifyMessage(record.message, signature).toLowerCase();
    } catch {
      throw new UnauthorizedException('Malformed signature');
    }
    if (recovered !== walletAddress)
      throw new UnauthorizedException(
        'Signature does not match the wallet address',
      );

    const isAdmin = this.adminWallets.has(walletAddress);
    const user = await db.$transaction(async (tx) => {
      // Consume the nonce atomically so a signature cannot be replayed.
      const consumed = await tx.authNonce.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date() },
      });
      if (consumed.count !== 1)
        throw new UnauthorizedException('Nonce already used');

      const existing = await tx.user.findUnique({ where: { walletAddress } });
      const saved = existing
        ? await tx.user.update({
            where: { id: existing.id },
            data: {
              lastLoginAt: new Date(),
              ...(isAdmin ? { role: 'ADMIN' as const } : {}),
            },
          })
        : await tx.user.create({
            data: {
              walletAddress,
              lastLoginAt: new Date(),
              role: isAdmin ? 'ADMIN' : 'USER',
            },
          });
      if (!existing) {
        await this.audit.record(tx, {
          actorId: saved.id,
          action: 'user.registered',
          entityType: 'User',
          entityId: saved.id,
        });
      }
      return saved;
    });

    const payload: JwtPayload = { sub: user.id, wallet: user.walletAddress };
    return {
      accessToken: await this.jwt.signAsync(payload),
      tokenType: 'Bearer',
      user,
    };
  }
}
