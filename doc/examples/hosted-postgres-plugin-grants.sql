-- Connect as proprio_migrate. Replace <plugin_schema> with the exact
-- namespace of the plugin before installing a database-backed plugin.
CREATE SCHEMA IF NOT EXISTS "<plugin_schema>";
GRANT USAGE ON SCHEMA "<plugin_schema>" TO proprio_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "<plugin_schema>" TO proprio_runtime;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA "<plugin_schema>" TO proprio_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA "<plugin_schema>"
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO proprio_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA "<plugin_schema>"
  GRANT USAGE ON SEQUENCES TO proprio_runtime;
