-- proprio:migration-compat online_compatible: Replaces the existing managed audit transition receipt INSERT policy with the same declarative policy; the replacement is transactional and preserves the server-only write contract.
DROP POLICY IF EXISTS "managed_audit_transition_receipts_insert_only" ON "managed_audit_transition_receipts";--> statement-breakpoint
CREATE POLICY "managed_audit_transition_receipts_insert_only" ON "managed_audit_transition_receipts" AS PERMISSIVE FOR INSERT TO public WITH CHECK (true);
