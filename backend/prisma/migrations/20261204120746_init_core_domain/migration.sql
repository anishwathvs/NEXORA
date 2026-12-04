-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "ProjectStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "Ecosystem" AS ENUM ('NPM', 'PYPI', 'MAVEN', 'CARGO', 'GO', 'RUBYGEMS', 'NUGET', 'OTHER');

-- CreateEnum
CREATE TYPE "MaintainerRole" AS ENUM ('OWNER', 'MAINTAINER');

-- CreateEnum
CREATE TYPE "DependencyType" AS ENUM ('RUNTIME', 'DEVELOPMENT', 'PEER', 'BUILD');

-- CreateEnum
CREATE TYPE "EventType" AS ENUM ('RELEASE', 'BREAKING_CHANGE', 'SECURITY_ADVISORY', 'DEPRECATION', 'MIGRATION_COMPLETED');

-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "EventSource" AS ENUM ('MANUAL', 'GITHUB', 'CHAIN_REACTION');

-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('RECEIVED', 'PROCESSING', 'PROCESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "CommitmentStatus" AS ENUM ('DRAFT', 'ACTIVE', 'TRIGGERED', 'MIGRATION_SUBMITTED', 'APPROVED', 'EXECUTING', 'EXECUTED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CommitmentActionType" AS ENUM ('FUND_MIGRATION');

-- CreateEnum
CREATE TYPE "FundingStatus" AS ENUM ('UNFUNDED', 'PARTIALLY_FUNDED', 'FUNDED', 'RELEASED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "EscrowRecordType" AS ENUM ('DEPOSIT', 'RELEASE', 'REFUND');

-- CreateEnum
CREATE TYPE "EscrowRecordStatus" AS ENUM ('PENDING_CONFIRMATION', 'CONFIRMED', 'FAILED');

-- CreateEnum
CREATE TYPE "PrReviewStatus" AS ENUM ('PENDING_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PrMetadataStatus" AS ENUM ('NOT_FETCHED', 'FETCHED', 'UNAVAILABLE');

-- CreateEnum
CREATE TYPE "ApprovalDecision" AS ENUM ('APPROVE', 'REQUEST_CHANGES', 'REJECT');

-- CreateEnum
CREATE TYPE "ExecutionStatus" AS ENUM ('PENDING', 'SUBMITTED', 'CONFIRMED', 'FAILED');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('EVENT_AFFECTS_PROJECT', 'COMMITMENT_TRIGGERED', 'MIGRATION_SUBMITTED', 'MIGRATION_REVIEWED', 'COMMITMENT_APPROVED', 'EXECUTION_UPDATED', 'MAINTAINER_ADDED');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "walletAddress" VARCHAR(42) NOT NULL,
    "displayName" VARCHAR(80),
    "githubUsername" VARCHAR(39),
    "email" VARCHAR(254),
    "role" "UserRole" NOT NULL DEFAULT 'USER',
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthNonce" (
    "id" UUID NOT NULL,
    "walletAddress" VARCHAR(42) NOT NULL,
    "nonce" VARCHAR(64) NOT NULL,
    "message" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthNonce_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Project" (
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(1000),
    "githubFullName" VARCHAR(140) NOT NULL,
    "githubOwner" VARCHAR(39) NOT NULL,
    "githubRepo" VARCHAR(100) NOT NULL,
    "repositoryUrl" VARCHAR(300) NOT NULL,
    "ecosystem" "Ecosystem" NOT NULL DEFAULT 'OTHER',
    "packageName" VARCHAR(214),
    "homepageUrl" VARCHAR(300),
    "payoutAddress" VARCHAR(42),
    "status" "ProjectStatus" NOT NULL DEFAULT 'ACTIVE',
    "ownerId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Maintainer" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "MaintainerRole" NOT NULL DEFAULT 'MAINTAINER',
    "addedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Maintainer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Dependency" (
    "id" UUID NOT NULL,
    "upstreamProjectId" UUID NOT NULL,
    "downstreamProjectId" UUID NOT NULL,
    "versionRange" VARCHAR(100),
    "dependencyType" "DependencyType" NOT NULL DEFAULT 'RUNTIME',
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Dependency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Commitment" (
    "id" UUID NOT NULL,
    "title" VARCHAR(140) NOT NULL,
    "description" VARCHAR(2000),
    "sponsorProjectId" UUID NOT NULL,
    "upstreamProjectId" UUID NOT NULL,
    "downstreamProjectId" UUID NOT NULL,
    "dependencyId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "status" "CommitmentStatus" NOT NULL DEFAULT 'DRAFT',
    "triggerEventType" "EventType" NOT NULL,
    "minSeverity" "Severity",
    "requireMajorVersionBump" BOOLEAN NOT NULL DEFAULT false,
    "requiredApprovals" INTEGER NOT NULL DEFAULT 1,
    "deadlineDays" INTEGER NOT NULL,
    "actionType" "CommitmentActionType" NOT NULL DEFAULT 'FUND_MIGRATION',
    "amount" DECIMAL(38,18) NOT NULL,
    "tokenSymbol" VARCHAR(16) NOT NULL,
    "tokenAddress" VARCHAR(42),
    "recipientAddress" VARCHAR(42),
    "fundingStatus" "FundingStatus" NOT NULL DEFAULT 'UNFUNDED',
    "fundedAmount" DECIMAL(38,18) NOT NULL DEFAULT 0,
    "triggeredByEventId" UUID,
    "activatedAt" TIMESTAMP(3),
    "triggeredAt" TIMESTAMP(3),
    "deadlineAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "executedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "expiredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Commitment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EscrowRecord" (
    "id" UUID NOT NULL,
    "commitmentId" UUID NOT NULL,
    "type" "EscrowRecordType" NOT NULL,
    "status" "EscrowRecordStatus" NOT NULL DEFAULT 'PENDING_CONFIRMATION',
    "amount" DECIMAL(38,18) NOT NULL,
    "tokenSymbol" VARCHAR(16) NOT NULL,
    "tokenAddress" VARCHAR(42),
    "fromAddress" VARCHAR(42),
    "toAddress" VARCHAR(42),
    "chainId" INTEGER NOT NULL,
    "txHash" VARCHAR(66),
    "blockNumber" BIGINT,
    "recordedById" UUID,
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EscrowRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Event" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "type" "EventType" NOT NULL,
    "severity" "Severity" NOT NULL,
    "source" "EventSource" NOT NULL DEFAULT 'MANUAL',
    "status" "EventStatus" NOT NULL DEFAULT 'RECEIVED',
    "title" VARCHAR(200) NOT NULL,
    "description" VARCHAR(5000),
    "version" VARCHAR(64),
    "previousVersion" VARCHAR(64),
    "sourceUrl" VARCHAR(500),
    "externalId" VARCHAR(200),
    "fingerprint" VARCHAR(64) NOT NULL,
    "registeredById" UUID,
    "sourceExecutionId" UUID,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),
    "processingError" TEXT,
    "impactSummary" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MigrationPR" (
    "id" UUID NOT NULL,
    "commitmentId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "submittedById" UUID NOT NULL,
    "prUrl" VARCHAR(300) NOT NULL,
    "repositoryFullName" VARCHAR(140) NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "title" VARCHAR(300),
    "notes" VARCHAR(2000),
    "reviewStatus" "PrReviewStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "metadataStatus" "PrMetadataStatus" NOT NULL DEFAULT 'NOT_FETCHED',
    "prState" VARCHAR(20),
    "merged" BOOLEAN,
    "mergedAt" TIMESTAMP(3),
    "headSha" VARCHAR(64),
    "githubAuthor" VARCHAR(39),
    "metadata" JSONB,
    "metadataFetchedAt" TIMESTAMP(3),
    "metadataError" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MigrationPR_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Approval" (
    "id" UUID NOT NULL,
    "migrationPrId" UUID NOT NULL,
    "approverId" UUID NOT NULL,
    "approverProjectId" UUID NOT NULL,
    "decision" "ApprovalDecision" NOT NULL,
    "comment" VARCHAR(2000),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Approval_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Execution" (
    "id" UUID NOT NULL,
    "commitmentId" UUID NOT NULL,
    "migrationPrId" UUID,
    "status" "ExecutionStatus" NOT NULL DEFAULT 'PENDING',
    "amount" DECIMAL(38,18) NOT NULL,
    "tokenSymbol" VARCHAR(16) NOT NULL,
    "recipientAddress" VARCHAR(42),
    "chainId" INTEGER NOT NULL,
    "txHash" VARCHAR(66),
    "blockNumber" BIGINT,
    "failureReason" VARCHAR(500),
    "triggeredById" UUID,
    "submittedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Execution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "type" "NotificationType" NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "body" VARCHAR(1000) NOT NULL,
    "entityType" VARCHAR(40),
    "entityId" UUID,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "actorId" UUID,
    "action" VARCHAR(80) NOT NULL,
    "entityType" VARCHAR(40) NOT NULL,
    "entityId" UUID NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_walletAddress_key" ON "User"("walletAddress");

-- CreateIndex
CREATE UNIQUE INDEX "User_githubUsername_key" ON "User"("githubUsername");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "AuthNonce_nonce_key" ON "AuthNonce"("nonce");

-- CreateIndex
CREATE INDEX "AuthNonce_walletAddress_createdAt_idx" ON "AuthNonce"("walletAddress", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Project_githubFullName_key" ON "Project"("githubFullName");

-- CreateIndex
CREATE INDEX "Project_ownerId_idx" ON "Project"("ownerId");

-- CreateIndex
CREATE INDEX "Project_status_idx" ON "Project"("status");

-- CreateIndex
CREATE UNIQUE INDEX "Project_ecosystem_packageName_key" ON "Project"("ecosystem", "packageName");

-- CreateIndex
CREATE INDEX "Maintainer_userId_idx" ON "Maintainer"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Maintainer_projectId_userId_key" ON "Maintainer"("projectId", "userId");

-- CreateIndex
CREATE INDEX "Dependency_downstreamProjectId_idx" ON "Dependency"("downstreamProjectId");

-- CreateIndex
CREATE UNIQUE INDEX "Dependency_upstreamProjectId_downstreamProjectId_key" ON "Dependency"("upstreamProjectId", "downstreamProjectId");

-- CreateIndex
CREATE INDEX "Commitment_upstreamProjectId_status_triggerEventType_idx" ON "Commitment"("upstreamProjectId", "status", "triggerEventType");

-- CreateIndex
CREATE INDEX "Commitment_downstreamProjectId_status_idx" ON "Commitment"("downstreamProjectId", "status");

-- CreateIndex
CREATE INDEX "Commitment_sponsorProjectId_idx" ON "Commitment"("sponsorProjectId");

-- CreateIndex
CREATE INDEX "Commitment_status_deadlineAt_idx" ON "Commitment"("status", "deadlineAt");

-- CreateIndex
CREATE UNIQUE INDEX "EscrowRecord_txHash_key" ON "EscrowRecord"("txHash");

-- CreateIndex
CREATE INDEX "EscrowRecord_commitmentId_status_idx" ON "EscrowRecord"("commitmentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Event_fingerprint_key" ON "Event"("fingerprint");

-- CreateIndex
CREATE INDEX "Event_projectId_type_idx" ON "Event"("projectId", "type");

-- CreateIndex
CREATE INDEX "Event_status_idx" ON "Event"("status");

-- CreateIndex
CREATE INDEX "Event_occurredAt_idx" ON "Event"("occurredAt");

-- CreateIndex
CREATE INDEX "MigrationPR_projectId_idx" ON "MigrationPR"("projectId");

-- CreateIndex
CREATE INDEX "MigrationPR_reviewStatus_idx" ON "MigrationPR"("reviewStatus");

-- CreateIndex
CREATE UNIQUE INDEX "MigrationPR_commitmentId_prUrl_key" ON "MigrationPR"("commitmentId", "prUrl");

-- CreateIndex
CREATE INDEX "Approval_approverId_idx" ON "Approval"("approverId");

-- CreateIndex
CREATE UNIQUE INDEX "Approval_migrationPrId_approverId_key" ON "Approval"("migrationPrId", "approverId");

-- CreateIndex
CREATE UNIQUE INDEX "Execution_txHash_key" ON "Execution"("txHash");

-- CreateIndex
CREATE INDEX "Execution_commitmentId_idx" ON "Execution"("commitmentId");

-- CreateIndex
CREATE INDEX "Execution_status_idx" ON "Execution"("status");

-- CreateIndex
CREATE INDEX "Notification_userId_readAt_createdAt_idx" ON "Notification"("userId", "readAt", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_entityType_entityId_createdAt_idx" ON "AuditLog"("entityType", "entityId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_actorId_idx" ON "AuditLog"("actorId");

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Maintainer" ADD CONSTRAINT "Maintainer_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Maintainer" ADD CONSTRAINT "Maintainer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Maintainer" ADD CONSTRAINT "Maintainer_addedById_fkey" FOREIGN KEY ("addedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dependency" ADD CONSTRAINT "Dependency_upstreamProjectId_fkey" FOREIGN KEY ("upstreamProjectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dependency" ADD CONSTRAINT "Dependency_downstreamProjectId_fkey" FOREIGN KEY ("downstreamProjectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dependency" ADD CONSTRAINT "Dependency_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_sponsorProjectId_fkey" FOREIGN KEY ("sponsorProjectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_upstreamProjectId_fkey" FOREIGN KEY ("upstreamProjectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_downstreamProjectId_fkey" FOREIGN KEY ("downstreamProjectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_dependencyId_fkey" FOREIGN KEY ("dependencyId") REFERENCES "Dependency"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_triggeredByEventId_fkey" FOREIGN KEY ("triggeredByEventId") REFERENCES "Event"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowRecord" ADD CONSTRAINT "EscrowRecord_commitmentId_fkey" FOREIGN KEY ("commitmentId") REFERENCES "Commitment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EscrowRecord" ADD CONSTRAINT "EscrowRecord_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_registeredById_fkey" FOREIGN KEY ("registeredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_sourceExecutionId_fkey" FOREIGN KEY ("sourceExecutionId") REFERENCES "Execution"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MigrationPR" ADD CONSTRAINT "MigrationPR_commitmentId_fkey" FOREIGN KEY ("commitmentId") REFERENCES "Commitment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MigrationPR" ADD CONSTRAINT "MigrationPR_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MigrationPR" ADD CONSTRAINT "MigrationPR_submittedById_fkey" FOREIGN KEY ("submittedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_migrationPrId_fkey" FOREIGN KEY ("migrationPrId") REFERENCES "MigrationPR"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_approverId_fkey" FOREIGN KEY ("approverId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_approverProjectId_fkey" FOREIGN KEY ("approverProjectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Execution" ADD CONSTRAINT "Execution_commitmentId_fkey" FOREIGN KEY ("commitmentId") REFERENCES "Commitment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Execution" ADD CONSTRAINT "Execution_migrationPrId_fkey" FOREIGN KEY ("migrationPrId") REFERENCES "MigrationPR"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Execution" ADD CONSTRAINT "Execution_triggeredById_fkey" FOREIGN KEY ("triggeredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Integrity constraints not expressible in the Prisma schema ────────────
ALTER TABLE "Dependency" ADD CONSTRAINT "Dependency_no_self_dependency"
  CHECK ("upstreamProjectId" <> "downstreamProjectId");

ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_funded_non_negative" CHECK ("fundedAmount" >= 0);
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_required_approvals_range"
  CHECK ("requiredApprovals" BETWEEN 1 AND 10);
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_deadline_days_range"
  CHECK ("deadlineDays" BETWEEN 1 AND 365);
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_distinct_parties"
  CHECK ("upstreamProjectId" <> "downstreamProjectId");

ALTER TABLE "EscrowRecord" ADD CONSTRAINT "EscrowRecord_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "Execution" ADD CONSTRAINT "Execution_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "MigrationPR" ADD CONSTRAINT "MigrationPR_pr_number_positive" CHECK ("prNumber" > 0);

-- Wallet addresses are stored lower-cased.
ALTER TABLE "User" ADD CONSTRAINT "User_wallet_address_format"
  CHECK ("walletAddress" ~ '^0x[0-9a-f]{40}$');

-- A commitment can have at most one non-failed execution.
CREATE UNIQUE INDEX "Execution_one_active_per_commitment"
  ON "Execution" ("commitmentId") WHERE "status" <> 'FAILED';
