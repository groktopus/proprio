-- Run as the provisioning role in the dedicated Proprio database.
-- Create proprio_migrate and proprio_runtime as separate LOGIN roles first.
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
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT, CREATE, TEMPORARY ON DATABASE proprio TO proprio_migrate;
GRANT CONNECT ON DATABASE proprio TO proprio_runtime;
GRANT USAGE, CREATE ON SCHEMA public TO proprio_migrate;
GRANT USAGE ON SCHEMA public TO proprio_runtime;
