-- AlterEnum
ALTER TYPE "EventType" ADD VALUE 'MAINTAINER_ABANDONMENT';

-- AlterTable
ALTER TABLE "Commitment" ADD COLUMN     "requireFullFunding" BOOLEAN NOT NULL DEFAULT false;
