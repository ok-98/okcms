// The slice of Cloudflare D1 okcms uses (so the server package needs no Workers types).
export interface DBStatement {
  bind(...values: unknown[]): DBStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface DB {
  prepare(query: string): DBStatement;
  batch(statements: DBStatement[]): Promise<unknown[]>;
}

/** Tables, also in packages/worker/migrations/0001_init.sql (keep both in sync). */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS login_tokens (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, ip TEXT, sent_by TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER);
CREATE INDEX IF NOT EXISTS login_tokens_email ON login_tokens (email, created_at);
CREATE INDEX IF NOT EXISTS login_tokens_ip ON login_tokens (ip, created_at);
CREATE INDEX IF NOT EXISTS login_tokens_sent_by ON login_tokens (sent_by, created_at);
CREATE TABLE IF NOT EXISTS sessions (id_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sites (id TEXT PRIMARY KEY, name TEXT NOT NULL, repo_id INTEGER NOT NULL UNIQUE, owner TEXT NOT NULL, repo TEXT NOT NULL, branch TEXT NOT NULL, installation_id INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS memberships (site_id TEXT NOT NULL, user_id TEXT NOT NULL, role TEXT NOT NULL, PRIMARY KEY (site_id, user_id));
CREATE TABLE IF NOT EXISTS pending_setups (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, installation_id INTEGER NOT NULL, repos TEXT NOT NULL, expires_at INTEGER NOT NULL);
`;
