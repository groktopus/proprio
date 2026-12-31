-- Run as the provisioning role in the dedicated Proprio database.
-- Create proprio_migrate and proprio_runtime as separate LOGIN roles first.
-- Verify that public is trusted, including ownership and existing objects.
DO $$
BEGIN
  IF current_database() <> 'proprio' THEN
    RAISE EXCEPTION 'Connect to the dedicated proprio database before applying these grants';
  END IF;
END;
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;

DO $$
DECLARE
  unexpected_creator text;
BEGIN
  SELECT CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(acl.grantee)::text END
  INTO unexpected_creator
  FROM pg_namespace ns
  CROSS JOIN LATERAL aclexplode(coalesce(ns.nspacl, acldefault('n', ns.nspowner))) acl
  WHERE ns.nspname = 'public'
    AND acl.privilege_type = 'CREATE'
    AND acl.grantee <> ns.nspowner
    AND (acl.grantee = 0 OR pg_get_userbyid(acl.grantee) NOT IN (current_user, 'proprio_migrate'))
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Unexpected CREATE grant on public to %', unexpected_creator
      USING HINT = 'Review schema ownership, role memberships, and existing objects before revoking untrusted CREATE grants.';
  END IF;
END;
$$;

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS fuzzystrmatch WITH SCHEMA public;

DO $$
DECLARE
  misplaced record;
BEGIN
  FOR misplaced IN
    SELECT ext.extname, ns.nspname
    FROM pg_extension ext
    JOIN pg_namespace ns ON ns.oid = ext.extnamespace
    WHERE ext.extname IN ('pg_trgm', 'fuzzystrmatch') AND ns.nspname <> 'public'
  LOOP
    RAISE EXCEPTION '% is installed in % but this Proprio profile requires public',
      misplaced.extname, misplaced.nspname
      USING HINT = 'Ask the database administrator to review extension dependencies and provision the extension in public.';
  END LOOP;
END;
$$;

REVOKE ALL ON DATABASE proprio FROM PUBLIC;
GRANT CONNECT, CREATE, TEMPORARY ON DATABASE proprio TO proprio_migrate;
GRANT CONNECT ON DATABASE proprio TO proprio_runtime;
GRANT USAGE, CREATE ON SCHEMA public TO proprio_migrate;
GRANT USAGE ON SCHEMA public TO proprio_runtime;
