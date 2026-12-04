import { Injectable, NotFoundException } from '@nestjs/common';
import type { UserRole } from '../../generated/prisma/client.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export const publicUserSelect = {
  id: true,
  walletAddress: true,
  displayName: true,
  githubUsername: true,
  role: true,
  createdAt: true,
} as const;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async getProfile(userId: string) {
    const user = await this.prisma.client.user.findUnique({
      where: { id: userId },
      include: {
        maintainerships: {
          select: {
            role: true,
            project: { select: { id: true, name: true, githubFullName: true } },
          },
        },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async getPublic(userId: string) {
    const user = await this.prisma.client.user.findUnique({
      where: { id: userId },
      select: publicUserSelect,
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async findByWallet(walletAddress: string) {
    const user = await this.prisma.client.user.findUnique({
      where: { walletAddress },
      select: publicUserSelect,
    });
    if (!user)
      throw new NotFoundException(
        'No user has signed in with this wallet address',
      );
    return user;
  }

  async updateProfile(
    userId: string,
    data: {
      displayName?: string | null;
      githubUsername?: string | null;
      email?: string | null;
    },
  ) {
    return this.prisma.client.$transaction(async (tx) => {
      const user = await tx.user.update({ where: { id: userId }, data });
      await this.audit.record(tx, {
        actorId: userId,
        action: 'user.profile_updated',
        entityType: 'User',
        entityId: userId,
        metadata: { fields: Object.keys(data) },
      });
      return user;
    });
  }

  async setRole(actorId: string, userId: string, role: UserRole) {
    return this.prisma.client.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { id: userId } });
      if (!existing) throw new NotFoundException('User not found');
      const user = await tx.user.update({
        where: { id: userId },
        data: { role },
        select: publicUserSelect,
      });
      await this.audit.record(tx, {
        actorId,
        action: 'user.role_changed',
        entityType: 'User',
        entityId: userId,
        metadata: { from: existing.role, to: role },
      });
      return user;
    });
  }
}
