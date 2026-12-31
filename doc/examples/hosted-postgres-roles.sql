-- Run as the provisioning role in the dedicated Proprio database.
-- Create proprio_migrate and proprio_runtime as separate LOGIN roles first.
REVOKE ALL ON DATABASE proprio FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS fuzzystrmatch WITH SCHEMA public;
GRANT CONNECT, CREATE, TEMPORARY ON DATABASE proprio TO proprio_migrate;
GRANT CONNECT ON DATABASE proprio TO proprio_runtime;
GRANT USAGE, CREATE ON SCHEMA public TO proprio_migrate;
GRANT USAGE ON SCHEMA public TO proprio_runtime;

ALTER DEFAULT PRIVILEGES FOR ROLE proprio_migrate IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO proprio_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE proprio_migrate IN SCHEMA public
  GRANT USAGE ON SEQUENCES TO proprio_runtime;
