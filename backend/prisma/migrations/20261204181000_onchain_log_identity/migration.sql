-- One transaction can emit several Deposited / FundsReleased logs (e.g. a
-- contract wallet batching calls), so chain-confirmed records are identified
-- by (txHash, logIndex). Additive and safe for existing rows: every existing
-- record has a NULL logIndex and an already-unique txHash.

ALTER TABLE "EscrowRecord" ADD COLUMN "logIndex" INTEGER;
ALTER TABLE "EscrowRecord" ADD CONSTRAINT "EscrowRecord_log_index_non_negative"
  CHECK ("logIndex" IS NULL OR "logIndex" >= 0);

-- API-recorded deposits (no log index yet) stay unique per transaction hash.
-- Created before the old index is dropped so uniqueness is never lost.
CREATE UNIQUE INDEX "EscrowRecord_txHash_unconfirmed_key"
  ON "EscrowRecord" ("txHash") WHERE "logIndex" IS NULL;
CREATE UNIQUE INDEX "EscrowRecord_txHash_logIndex_key" ON "EscrowRecord"("txHash", "logIndex");
DROP INDEX "EscrowRecord_txHash_key";

-- A single release transaction may settle several commitments.
CREATE INDEX "Execution_txHash_idx" ON "Execution"("txHash");
DROP INDEX "Execution_txHash_key";
