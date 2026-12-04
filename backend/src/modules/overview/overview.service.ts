import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { PrismaService } from '../../prisma/prisma.service.js';

type Counts<K extends string> = Partial<Record<K, number>>;

function tally<K extends string>(rows: { key: K; count: number }[]): Counts<K> {
  const out: Counts<K> = {};
  for (const r of rows) out[r.key] = r.count;
  return out;
}

/**
 * Dashboard figures, every one a count or sum of stored records. Escrow
 * totals use fundedAmount, which only on-chain confirmed deposits change.
 */
@Injectable()
export class OverviewService {
  constructor(private readonly prisma: PrismaService) {}

  async get(user: AuthUser) {
    const db = this.prisma.client;
    const [
      projects,
      archivedProjects,
      myProjects,
      dependencies,
      commitmentsByStatus,
      commitmentsByFunding,
      eventsByStatus,
      executionsByStatus,
      migrationsByReview,
      escrowByToken,
      unreadNotifications,
    ] = await Promise.all([
      db.project.count({ where: { status: 'ACTIVE' } }),
      db.project.count({ where: { status: 'ARCHIVED' } }),
      db.maintainer.count({ where: { userId: user.id, project: { status: 'ACTIVE' } } }),
      db.dependency.count(),
      db.commitment.groupBy({ by: ['status'], _count: { _all: true } }),
      db.commitment.groupBy({ by: ['fundingStatus'], _count: { _all: true } }),
      db.event.groupBy({ by: ['status'], _count: { _all: true } }),
      db.execution.groupBy({ by: ['status'], _count: { _all: true } }),
      db.migrationPR.groupBy({ by: ['reviewStatus'], _count: { _all: true } }),
      db.commitment.groupBy({
        by: ['tokenSymbol'],
        where: { status: { notIn: ['CANCELLED', 'EXPIRED'] } },
        _sum: { amount: true, fundedAmount: true },
        _count: { _all: true },
      }),
      db.notification.count({ where: { userId: user.id, readAt: null } }),
    ]);

    return {
      generatedAt: new Date(),
      projects: { active: projects, archived: archivedProjects, maintainedByMe: myProjects },
      dependencies: { total: dependencies },
      commitments: {
        byStatus: tally(commitmentsByStatus.map((r) => ({ key: r.status, count: r._count._all }))),
        byFundingStatus: tally(commitmentsByFunding.map((r) => ({ key: r.fundingStatus, count: r._count._all }))),
      },
      events: { byStatus: tally(eventsByStatus.map((r) => ({ key: r.status, count: r._count._all }))) },
      executions: { byStatus: tally(executionsByStatus.map((r) => ({ key: r.status, count: r._count._all }))) },
      migrations: { byReviewStatus: tally(migrationsByReview.map((r) => ({ key: r.reviewStatus, count: r._count._all }))) },
      escrow: escrowByToken.map((r) => ({
        tokenSymbol: r.tokenSymbol,
        commitments: r._count._all,
        committed: (r._sum.amount ?? 0).toString(),
        confirmedFunded: (r._sum.fundedAmount ?? 0).toString(),
      })),
      notifications: { unread: unreadNotifications },
    };
  }
}
