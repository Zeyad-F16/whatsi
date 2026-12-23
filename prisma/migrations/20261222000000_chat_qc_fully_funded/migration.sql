-- Per-chat QC evaluation against the fully-funded scholarship sales playbook.
ALTER TABLE "customer_profiles"
  ADD COLUMN IF NOT EXISTS "account_id" TEXT,
  ADD COLUMN IF NOT EXISTS "qc_score" INTEGER,
  ADD COLUMN IF NOT EXISTS "qc_payload" JSONB,
  ADD COLUMN IF NOT EXISTS "qc_evaluated_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "qc_source_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "playbook_version" VARCHAR(40);

CREATE INDEX IF NOT EXISTS "idx_customer_profiles_qc" ON "customer_profiles" ("qc_evaluated_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_audio_timestamp" ON "audio_messages" ("timestamp");
