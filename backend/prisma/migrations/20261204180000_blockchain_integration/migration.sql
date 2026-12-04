-- Phase 5: blockchain integration. Additive only: new nullable columns,
-- columns with defaults and new tables, so existing rows stay valid.

-- CreateEnum
CREATE TYPE "EventVerificationStatus" AS ENUM ('UNVERIFIED', 'VERIFIED', 'FAILED');

-- CreateEnum
CREATE TYPE "OnchainCommitmentStatus" AS ENUM ('REGISTERED', 'ACTIVE', 'TRIGGERED', 'EXECUTED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ProcessedLogOutcome" AS ENUM ('APPLIED', 'IGNORED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ChainTransactionKind" AS ENUM ('TRIGGER', 'TRIGGER_BY_PARENT', 'RELEASE', 'FAUCET');

-- CreateEnum
CREATE TYPE "ChainTransactionStatus" AS ENUM ('PENDING', 'SUBMITTED', 'CONFIRMED', 'FAILED');

-- AlterTable
ALTER TABLE "Commitment" ADD COLUMN     "onchainAmount" VARCHAR(78),
ADD COLUMN     "onchainApprovers" VARCHAR(42)[] DEFAULT ARRAY[]::VARCHAR(42)[],
ADD COLUMN     "onchainChainId" INTEGER,
ADD COLUMN     "onchainId" BIGINT,
ADD COLUMN     "onchainLinkedAt" TIMESTAMP(3),
ADD COLUMN     "onchainOwner" VARCHAR(42),
ADD COLUMN     "onchainParentId" BIGINT,
ADD COLUMN     "onchainRegisteredTxHash" VARCHAR(66),
ADD COLUMN     "onchainStatus" "OnchainCommitmentStatus",
ADD COLUMN     "settlementExpiresAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "verificationDetail" VARCHAR(500),
ADD COLUMN     "verificationStatus" "EventVerificationStatus" NOT NULL DEFAULT 'UNVERIFIED',
ADD COLUMN     "verifiedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ContractDeployment" (
    "id" UUID NOT NULL,
    "chainId" INTEGER NOT NULL,
    "name" VARCHAR(40) NOT NULL,
    "address" VARCHAR(42) NOT NULL,
    "startBlock" BIGINT NOT NULL,
    "codeHash" VARCHAR(66) NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContractDeployment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessedLog" (
    "id" UUID NOT NULL,
    "chainId" INTEGER NOT NULL,
    "txHash" VARCHAR(66) NOT NULL,
    "logIndex" INTEGER NOT NULL,
    "blockNumber" BIGINT NOT NULL,
    "blockHash" VARCHAR(66) NOT NULL,
    "address" VARCHAR(42) NOT NULL,
    "eventName" VARCHAR(60) NOT NULL,
    "outcome" "ProcessedLogOutcome" NOT NULL,
    "detail" VARCHAR(1000),
    "commitmentId" UUID,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChainSyncState" (
    "key" VARCHAR(60) NOT NULL,
    "chainId" INTEGER NOT NULL,
    "lastProcessedBlock" BIGINT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChainSyncState_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "ChainTransaction" (
    "id" UUID NOT NULL,
    "chainId" INTEGER NOT NULL,
    "kind" "ChainTransactionKind" NOT NULL,
    "status" "ChainTransactionStatus" NOT NULL DEFAULT 'PENDING',
    "fromAddress" VARCHAR(42) NOT NULL,
    "toAddress" VARCHAR(42) NOT NULL,
    "txHash" VARCHAR(66),
    "blockNumber" BIGINT,
    "commitmentId" UUID,
    "executionId" UUID,
    "eventId" UUID,
    "requestedById" UUID,
    "error" VARCHAR(1000),
    "submittedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChainTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReleaseSignature" (
    "id" UUID NOT NULL,
    "migrationPrId" UUID NOT NULL,
    "commitmentId" UUID NOT NULL,
    "approverId" UUID NOT NULL,
    "signer" VARCHAR(42) NOT NULL,
    "signature" VARCHAR(2000) NOT NULL,
    "deadline" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReleaseSignature_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ContractDeployment_chainId_name_key" ON "ContractDeployment"("chainId", "name");

-- CreateIndex
CREATE INDEX "ProcessedLog_commitmentId_idx" ON "ProcessedLog"("commitmentId");

-- CreateIndex
CREATE INDEX "ProcessedLog_outcome_processedAt_idx" ON "ProcessedLog"("outcome", "processedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProcessedLog_chainId_txHash_logIndex_key" ON "ProcessedLog"("chainId", "txHash", "logIndex");

-- CreateIndex
CREATE UNIQUE INDEX "ChainTransaction_txHash_key" ON "ChainTransaction"("txHash");

-- CreateIndex
CREATE INDEX "ChainTransaction_status_idx" ON "ChainTransaction"("status");

-- CreateIndex
CREATE INDEX "ChainTransaction_commitmentId_kind_idx" ON "ChainTransaction"("commitmentId", "kind");

-- CreateIndex
CREATE INDEX "ChainTransaction_requestedById_kind_createdAt_idx" ON "ChainTransaction"("requestedById", "kind", "createdAt");

-- CreateIndex
CREATE INDEX "ReleaseSignature_commitmentId_idx" ON "ReleaseSignature"("commitmentId");

-- CreateIndex
CREATE UNIQUE INDEX "ReleaseSignature_migrationPrId_signer_key" ON "ReleaseSignature"("migrationPrId", "signer");

-- CreateIndex
CREATE UNIQUE INDEX "Commitment_onchainChainId_onchainId_key" ON "Commitment"("onchainChainId", "onchainId");

-- AddForeignKey
ALTER TABLE "ChainTransaction" ADD CONSTRAINT "ChainTransaction_commitmentId_fkey" FOREIGN KEY ("commitmentId") REFERENCES "Commitment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChainTransaction" ADD CONSTRAINT "ChainTransaction_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "Execution"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChainTransaction" ADD CONSTRAINT "ChainTransaction_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseSignature" ADD CONSTRAINT "ReleaseSignature_migrationPrId_fkey" FOREIGN KEY ("migrationPrId") REFERENCES "MigrationPR"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseSignature" ADD CONSTRAINT "ReleaseSignature_commitmentId_fkey" FOREIGN KEY ("commitmentId") REFERENCES "Commitment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReleaseSignature" ADD CONSTRAINT "ReleaseSignature_approverId_fkey" FOREIGN KEY ("approverId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Integrity constraints not expressible in the Prisma schema ────────────

-- An on-chain link is all-or-nothing.
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_onchain_link_complete"
  CHECK (("onchainId" IS NULL) = ("onchainChainId" IS NULL)
     AND ("onchainId" IS NULL) = ("onchainOwner" IS NULL)
     AND ("onchainId" IS NULL OR "onchainId" > 0));
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_onchain_owner_format"
  CHECK ("onchainOwner" IS NULL OR "onchainOwner" ~ '^0x[0-9a-f]{40}$');
ALTER TABLE "Commitment" ADD CONSTRAINT "Commitment_onchain_amount_format"
  CHECK ("onchainAmount" IS NULL OR "onchainAmount" ~ '^[1-9][0-9]*$');

ALTER TABLE "ProcessedLog" ADD CONSTRAINT "ProcessedLog_log_index_non_negative" CHECK ("logIndex" >= 0);
ALTER TABLE "ProcessedLog" ADD CONSTRAINT "ProcessedLog_tx_hash_format" CHECK ("txHash" ~ '^0x[0-9a-f]{64}$');
ALTER TABLE "ChainTransaction" ADD CONSTRAINT "ChainTransaction_tx_hash_format"
  CHECK ("txHash" IS NULL OR "txHash" ~ '^0x[0-9a-f]{64}$');
ALTER TABLE "ReleaseSignature" ADD CONSTRAINT "ReleaseSignature_signer_format" CHECK ("signer" ~ '^0x[0-9a-f]{40}$');
ALTER TABLE "ChainSyncState" ADD CONSTRAINT "ChainSyncState_block_non_negative" CHECK ("lastProcessedBlock" >= 0);

-- The backend never has two live trigger / release transactions for the same
-- commitment (prevents duplicate and re-entrant chain-reaction execution).
CREATE UNIQUE INDEX "ChainTransaction_one_live_per_commitment_kind"
  ON "ChainTransaction" ("commitmentId", "kind")
  WHERE "status" <> 'FAILED' AND "kind" <> 'FAUCET';
