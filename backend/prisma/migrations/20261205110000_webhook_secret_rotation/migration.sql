-- Per-project webhook secret rotation. Additive: existing projects keep
-- version 1, whose derived secret is unchanged, so installed webhooks keep working.
ALTER TABLE "Project" ADD COLUMN "webhookSecretVersion" INTEGER NOT NULL DEFAULT 1;
