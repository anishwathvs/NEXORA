-- Milestone escrow v2: a commitment has one live (non-failed) execution per
-- milestone instead of one in total, so each milestone can be settled on its
-- own. Create the narrower index first, then drop the commitment-wide one.
CREATE UNIQUE INDEX "Execution_one_active_per_commitment_milestone"
  ON "Execution" ("commitmentId", "milestoneIndex") WHERE "status" <> 'FAILED';

DROP INDEX "Execution_one_active_per_commitment";
