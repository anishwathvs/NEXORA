-- Phase 7: milestone escrow v2. Additive only: a new table and enum, new
-- nullable or defaulted columns, and a backfill that gives every existing
-- commitment exactly one milestone holding its whole amount, deadline and
-- approval threshold (the v1 behaviour). No existing column changes.

-- CreateEnum
CREATE TYPE "MilestoneStatus" AS ENUM ('PENDING', 'OPEN', 'RELEASED', 'EXPIRED');

-- AlterEnum
ALTER TYPE "ChainTransactionKind" ADD VALUE IF NOT EXISTS 'EXPIRE_MILESTONE';

-- AlterTable
ALTER TABLE "Commitment" ADD COLUMN     "onchainParentMilestone" INTEGER;

-- AlterTable
ALTER TABLE "ChainTransaction" ADD COLUMN     "milestoneIndex" INTEGER;

-- AlterTable
ALTER TABLE "EscrowRecord" ADD COLUMN     "milestoneIndex" INTEGER;

-- AlterTable
ALTER TABLE "Execution" ADD COLUMN     "milestoneIndex" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "MigrationPR" ADD COLUMN     "milestoneIndex" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ReleaseSignature" ADD COLUMN     "milestoneIndex" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Milestone" (
    "id" UUID NOT NULL,
    "commitmentId" UUID NOT NULL,
    "index" INTEGER NOT NULL,
    "title" VARCHAR(140) NOT NULL,
    "amount" DECIMAL(38,18) NOT NULL,
    "deadlineDays" INTEGER NOT NULL,
    "requiredApprovals" INTEGER NOT NULL,
    "status" "MilestoneStatus" NOT NULL DEFAULT 'PENDING',
    "deadlineAt" TIMESTAMP(3),
    "executionRef" VARCHAR(66),
    "releasedAt" TIMESTAMP(3),
    "expiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Milestone_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Milestone_status_deadlineAt_idx" ON "Milestone"("status", "deadlineAt");

-- CreateIndex
CREATE UNIQUE INDEX "Milestone_commitmentId_index_key" ON "Milestone"("commitmentId", "index");

-- AddForeignKey
ALTER TABLE "Milestone" ADD CONSTRAINT "Milestone_commitmentId_fkey" FOREIGN KEY ("commitmentId") REFERENCES "Commitment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Milestone" ADD CONSTRAINT "Milestone_index_range" CHECK ("index" >= 0 AND "index" < 10);
ALTER TABLE "Milestone" ADD CONSTRAINT "Milestone_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "Milestone" ADD CONSTRAINT "Milestone_deadline_days_range" CHECK ("deadlineDays" BETWEEN 1 AND 365);
ALTER TABLE "Milestone" ADD CONSTRAINT "Milestone_required_approvals_range" CHECK ("requiredApprovals" BETWEEN 1 AND 10);
ALTER TABLE "MigrationPR" ADD CONSTRAINT "MigrationPR_milestone_index_range" CHECK ("milestoneIndex" >= 0 AND "milestoneIndex" < 10);
ALTER TABLE "Execution" ADD CONSTRAINT "Execution_milestone_index_range" CHECK ("milestoneIndex" >= 0 AND "milestoneIndex" < 10);
ALTER TABLE "ReleaseSignature" ADD CONSTRAINT "ReleaseSignature_milestone_index_range" CHECK ("milestoneIndex" >= 0 AND "milestoneIndex" < 10);
ALTER TABLE "ChainTransaction" ADD CONSTRAINT "ChainTransaction_milestone_index_range" CHECK ("milestoneIndex" IS NULL OR ("milestoneIndex" >= 0 AND "milestoneIndex" < 10));
ALTER TABLE "EscrowRecord" ADD CONSTRAINT "EscrowRecord_milestone_index_range" CHECK ("milestoneIndex" IS NULL OR ("milestoneIndex" >= 0 AND "milestoneIndex" < 10));
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_onchain_parent_milestone_range" CHECK ("onchainParentMilestone" IS NULL OR ("onchainParentMilestone" >= 0 AND "onchainParentMilestone" <= 10));

-- Backfill: one milestone per existing commitment, in the state its
-- commitment is in. EXECUTED commitments were settled by a release the
-- listener confirmed on-chain, so their milestone is RELEASED.
INSERT INTO "Milestone" ("id", "commitmentId", "index", "title", "amount", "deadlineDays", "requiredApprovals", "status", "deadlineAt", "releasedAt", "expiredAt", "updatedAt")
SELECT gen_random_uuid(), c."id", 0, 'Full migration', c."amount", c."deadlineDays", c."requiredApprovals",
  (CASE
    WHEN c."status" IN ('TRIGGERED', 'MIGRATION_SUBMITTED', 'APPROVED', 'EXECUTING') THEN 'OPEN'
    WHEN c."status" = 'EXECUTED' THEN 'RELEASED'
    WHEN c."status" = 'EXPIRED' THEN 'EXPIRED'
    ELSE 'PENDING'
  END)::"MilestoneStatus",
  CASE WHEN c."status" NOT IN ('DRAFT', 'ACTIVE', 'CANCELLED') THEN c."deadlineAt" END,
  CASE WHEN c."status" = 'EXECUTED' THEN c."executedAt" END,
  CASE WHEN c."status" = 'EXPIRED' THEN c."expiredAt" END,
  CURRENT_TIMESTAMP
FROM "Commitment" c
WHERE c."amount" > 0
ON CONFLICT ("commitmentId", "index") DO NOTHING;

-- Existing releases paid the single milestone; refunds of expired commitments
-- returned its allocation. Cancellation refunds stay unattributed (NULL).
UPDATE "EscrowRecord" r SET "milestoneIndex" = 0
FROM "Commitment" c
WHERE r."commitmentId" = c."id" AND (r."type" = 'RELEASE' OR (r."type" = 'REFUND' AND c."status" = 'EXPIRED'));

-- One live backend transaction per commitment, kind and milestone: each
-- milestone is released (or expired) once, so a confirmed release of milestone
-- 1 must not block the release of milestone 2. Existing rows have a NULL
-- milestoneIndex, so they keep exactly the v1 uniqueness. The new index is
-- created before the old one is dropped, so uniqueness is never lost.
UPDATE "ChainTransaction" SET "milestoneIndex" = 0 WHERE "kind" = 'RELEASE';
CREATE UNIQUE INDEX "ChainTransaction_one_live_per_commitment_kind_milestone"
  ON "ChainTransaction" ("commitmentId", "kind", COALESCE("milestoneIndex", -1))
  WHERE "status" <> 'FAILED' AND "kind" <> 'FAUCET';
DROP INDEX "ChainTransaction_one_live_per_commitment_kind";

-- Existing on-chain children were registered with v1 semantics: trigger when
-- the parent is executed (fully released).
UPDATE "Commitment" SET "onchainParentMilestone" = 0 WHERE "onchainParentId" IS NOT NULL;
