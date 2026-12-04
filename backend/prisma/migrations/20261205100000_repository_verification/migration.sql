-- CreateEnum
CREATE TYPE "RepositoryCheckStatus" AS ENUM ('NOT_CHECKED', 'FOUND', 'NOT_FOUND', 'UNAVAILABLE');

-- CreateEnum
CREATE TYPE "OwnershipStatus" AS ENUM ('UNVERIFIED', 'VERIFIED');

-- CreateEnum
CREATE TYPE "OwnershipMethod" AS ENUM ('SIGNED_WEBHOOK', 'REPOSITORY_FILE');

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "defaultBranch" VARCHAR(255),
ADD COLUMN     "githubRepoId" BIGINT,
ADD COLUMN     "ownershipDetail" VARCHAR(500),
ADD COLUMN     "ownershipMethod" "OwnershipMethod",
ADD COLUMN     "ownershipStatus" "OwnershipStatus" NOT NULL DEFAULT 'UNVERIFIED',
ADD COLUMN     "ownershipVerifiedAt" TIMESTAMP(3),
ADD COLUMN     "repositoryArchived" BOOLEAN,
ADD COLUMN     "repositoryCheckedAt" TIMESTAMP(3),
ADD COLUMN     "repositoryDetail" VARCHAR(500),
ADD COLUMN     "repositoryPrivate" BOOLEAN,
ADD COLUMN     "repositoryStatus" "RepositoryCheckStatus" NOT NULL DEFAULT 'NOT_CHECKED';

-- CreateIndex
CREATE UNIQUE INDEX "Project_githubRepoId_key" ON "Project"("githubRepoId");

