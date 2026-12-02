import { randomBytes } from "crypto";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { mcpTokens } from "../../db/schema.js";
import { decrypt, encrypt, hashToken } from "../../lib/encryption.js";
import { MCP_DEFAULT_SCOPES, MCP_TOKEN_PREFIX } from "../../middleware/auth.js";
import { AppError } from "../../middleware/error-handler.js";

export const MCP_TOKEN_SCOPES = [...MCP_DEFAULT_SCOPES];

export interface McpTokenPublic {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface CreatedMcpToken extends McpTokenPublic {
  /** Plain token — returned ONLY in the create response. Never logged. */
  token: string;
}

function toPublic(row: typeof mcpTokens.$inferSelect): McpTokenPublic {
  return {
    id: row.id,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    scopes: Array.isArray(row.scopes) ? (row.scopes as string[]) : [],
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

/** Generate a new token, store only its hash + encrypted copy, return the plain value once. */
export async function createMcpToken(
  userId: string,
  workspaceId: string,
  name: string,
  expiresInDays?: number | null,
): Promise<CreatedMcpToken> {
  const token = MCP_TOKEN_PREFIX + randomBytes(20).toString("hex");
  const expiresAt =
    expiresInDays && expiresInDays > 0
      ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000)
      : null;

  const [row] = await db
    .insert(mcpTokens)
    .values({
      workspaceId,
      userId,
      name,
      tokenHash: hashToken(token),
      tokenEncrypted: encrypt(token),
      tokenPrefix: `${token.slice(0, 12)}…`,
      scopes: MCP_TOKEN_SCOPES,
      expiresAt,
    })
    .returning();
  if (!row) {
    throw new AppError(500, "Failed to create MCP token", "INTERNAL_ERROR");
  }
  return { ...toPublic(row), token };
}

export async function listMcpTokens(workspaceId: string): Promise<McpTokenPublic[]> {
  const rows = await db.query.mcpTokens.findMany({
    where: eq(mcpTokens.workspaceId, workspaceId),
    orderBy: [desc(mcpTokens.createdAt)],
  });
  return rows.map(toPublic);
}

/** Decrypt the stored copy so the owner can copy the token again anytime. */
export async function revealMcpToken(workspaceId: string, id: string): Promise<{ token: string }> {
  const row = await db.query.mcpTokens.findFirst({
    where: and(eq(mcpTokens.id, id), eq(mcpTokens.workspaceId, workspaceId)),
  });
  if (!row) {
    throw new AppError(404, "MCP token not found", "NOT_FOUND");
  }
  if (row.revokedAt || (row.expiresAt && row.expiresAt.getTime() <= Date.now())) {
    throw new AppError(410, "MCP token is expired or revoked", "TOKEN_EXPIRED");
  }
  return { token: decrypt(row.tokenEncrypted) };
}

/** Hard delete — the token stops working immediately. */
export async function deleteMcpToken(workspaceId: string, id: string): Promise<{ deleted: true }> {
  const [row] = await db
    .delete(mcpTokens)
    .where(and(eq(mcpTokens.id, id), eq(mcpTokens.workspaceId, workspaceId)))
    .returning({ id: mcpTokens.id });
  if (!row) {
    throw new AppError(404, "MCP token not found", "NOT_FOUND");
  }
  return { deleted: true };
}
