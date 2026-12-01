-- proprio:migration-compat online_compatible: Adds a defaulted membership marker and an idempotent partial lookup index for bounded cleanup; the migration is transactional.
ALTER TABLE "managed_audit_exports" ADD COLUMN IF NOT EXISTS "membership_cleared" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "managed_audit_exports_company_uncleared_expiry_idx" ON "managed_audit_exports" USING btree ("company_id","expires_at","id") WHERE not "managed_audit_exports"."membership_cleared";
