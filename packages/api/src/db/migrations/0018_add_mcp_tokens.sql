-- MCP access tokens (Settings → MCP-доступ).
--
-- A token is shown to its owner once at creation and can be revealed again
-- from the token_encrypted column; only the sha256 hash is used for lookup,
-- so the plain token never appears in logs or list responses.
-- Tokens are bound to one workspace; deleting the row revokes access
-- immediately. Expired / revoked tokens are rejected by authMiddleware.

CREATE TABLE IF NOT EXISTS "mcp_tokens" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "workspace_id" uuid NOT NULL REFERENCES "workspaces" ("id") ON DELETE CASCADE,
  "user_id" uuid NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE,
  "name" varchar(100) NOT NULL,
  "token_hash" varchar(64) NOT NULL UNIQUE,
  "token_encrypted" text NOT NULL,
  "token_prefix" varchar(20) NOT NULL,
  "scopes" jsonb DEFAULT '["news:read","news:favorite","news:collect"]' NOT NULL,
  "last_used_at" timestamp with time zone,
  "expires_at" timestamp with time zone,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT NOW() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT NOW() NOT NULL
);

CREATE INDEX IF NOT EXISTS "mcp_tokens_workspace_id_idx"
  ON "mcp_tokens" ("workspace_id");

CREATE INDEX IF NOT EXISTS "mcp_tokens_token_hash_idx"
  ON "mcp_tokens" ("token_hash");
