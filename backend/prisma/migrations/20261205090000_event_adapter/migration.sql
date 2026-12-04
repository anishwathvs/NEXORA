-- CreateEnum
CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('PROCESSED', 'IGNORED', 'FAILED');

-- AlterEnum
ALTER TYPE "EventSource" ADD VALUE 'SIMULATED';

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "affectedRange" VARCHAR(200);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" UUID NOT NULL,
    "deliveryId" VARCHAR(100) NOT NULL,
    "eventName" VARCHAR(50) NOT NULL,
    "action" VARCHAR(50),
    "projectId" UUID NOT NULL,
    "repositoryFullName" VARCHAR(200) NOT NULL,
    "repositoryId" BIGINT,
    "status" "WebhookDeliveryStatus" NOT NULL,
    "detail" VARCHAR(500),
    "payloadSha256" VARCHAR(64) NOT NULL,
    "eventId" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WebhookDelivery_deliveryId_key" ON "WebhookDelivery"("deliveryId");

-- CreateIndex
CREATE INDEX "WebhookDelivery_projectId_receivedAt_idx" ON "WebhookDelivery"("projectId", "receivedAt");

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE SET NULL ON UPDATE CASCADE;

