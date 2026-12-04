import { Injectable, NotFoundException } from '@nestjs/common';
import type { NotificationType } from '../../generated/prisma/client.js';
import type { Db } from '../../common/audit/audit.service.js';
import type { Page } from '../../common/validation/schemas.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface NotificationInput {
  type: NotificationType;
  title: string;
  body: string;
  entityType?: string;
  entityId?: string;
}

@Injectable()
export class NotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Creates one notification per distinct user, skipping `excludeUserId`. */
  async notify(
    db: Db,
    userIds: Iterable<string>,
    input: NotificationInput,
    excludeUserId?: string | null,
  ): Promise<number> {
    const recipients = [...new Set(userIds)].filter(
      (id) => id !== excludeUserId,
    );
    if (recipients.length === 0) return 0;
    const result = await db.notification.createMany({
      data: recipients.map((userId) => ({ userId, ...input })),
    });
    return result.count;
  }

  async listForUser(
    userId: string,
    opts: { unreadOnly: boolean; skip: number; take: number },
  ) {
    const where = { userId, ...(opts.unreadOnly ? { readAt: null } : {}) };
    const [items, total] = await this.prisma.client.$transaction([
      this.prisma.client.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: opts.skip,
        take: opts.take,
      }),
      this.prisma.client.notification.count({ where }),
    ]);
    return { items, total, skip: opts.skip, take: opts.take } satisfies Page<
      (typeof items)[number]
    >;
  }

  async markRead(userId: string, id: string) {
    const result = await this.prisma.client.notification.updateMany({
      where: { id, userId },
      data: { readAt: new Date() },
    });
    if (result.count === 0)
      throw new NotFoundException('Notification not found');
    return this.prisma.client.notification.findUniqueOrThrow({ where: { id } });
  }

  async markAllRead(userId: string) {
    const result = await this.prisma.client.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }
}
