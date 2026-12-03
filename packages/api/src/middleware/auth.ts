import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { mcpTokens, users, workspaces } from "../db/schema.js";
import { verifyAccessToken, type TokenPayload } from "../lib/jwt.js";
import { hashToken } from "../lib/encryption.js";
import { AppError } from "./error-handler.js";

/** Prefix of every MCP access token (see modules/mcp-tokens/service.ts). */
export const MCP_TOKEN_PREFIX = "nr_mcp_";

/** Default scopes granted to a newly generated MCP token. */
export const MCP_DEFAULT_SCOPES = ["news:read"] as const;
type McpScope = "news:read" | "news:favorite" | "news:collect";

export interface McpTokenContext {
  id: string;
  workspaceId: string;
  scopes: string[];
}

declare global {
  namespace Express {
    interface Request {
      user?: TokenPayload;
      /** Set when the request was authenticated with an MCP access token. */
      mcpToken?: McpTokenContext;
    }
  }
}

function unauthorized(next: NextFunction): void {
  next(new AppError(401, "Invalid or expired token", "UNAUTHORIZED"));
}

export async function authMiddleware(req: Request, _res: Response, next: NextFunction): Promise<void> {
  await authenticate(req, next);
}

/** Opt a NewsRadar tool's API route in to MCP access with the specified scope. */
export function authWithMcpScope(scope: McpScope, { requireWorkspaceQuery = true } = {}) {
  return (req: Request, _res: Response, next: NextFunction) =>
    authenticate(req, next, { scope, requireWorkspaceQuery });
}

async function authenticate(
  req: Request,
  next: NextFunction,
  access?: { scope: McpScope; requireWorkspaceQuery: boolean },
): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return next(new AppError(401, "Missing or invalid Authorization header", "UNAUTHORIZED"));
  }

  const token = header.slice(7);

  // ─── MCP access token ───
  if (token.startsWith(MCP_TOKEN_PREFIX)) {
    if (!access) return unauthorized(next);
    try {
      const row = await db.query.mcpTokens.findFirst({
        where: eq(mcpTokens.tokenHash, hashToken(token)),
      });
      if (!row || row.revokedAt || (row.expiresAt && row.expiresAt.getTime() <= Date.now())) {
        return unauthorized(next);
      }
      const scopes = Array.isArray(row.scopes) ? (row.scopes as string[]) : [];
      if (!scopes.includes(access.scope)) {
        return next(new AppError(403, `MCP token lacks required scope: ${access.scope}`, "FORBIDDEN"));
      }
      if (access.requireWorkspaceQuery && req.query.workspaceId !== row.workspaceId) {
        return next(new AppError(403, "MCP token belongs to a different workspace", "FORBIDDEN"));
      }
      const workspace = await db.query.workspaces.findFirst({
        where: eq(workspaces.id, row.workspaceId),
      });
      if (workspace?.userId !== row.userId) return unauthorized(next);
      const owner = await db.query.users.findFirst({
        where: eq(users.id, row.userId),
      });
      if (!owner) {
        return unauthorized(next);
      }
      req.user = { sub: row.userId, email: owner.email };
      req.mcpToken = {
        id: row.id,
        workspaceId: row.workspaceId,
        scopes,
      };
      // Best-effort: a failed last_used_at update must not break the request.
      try {
        await db
          .update(mcpTokens)
          .set({ lastUsedAt: new Date(), updatedAt: new Date() })
          .where(eq(mcpTokens.id, row.id));
      } catch {
        // ignore — auth already succeeded
      }
      return next();
    } catch {
      return unauthorized(next);
    }
  }

  // ─── JWT access token (unchanged behaviour) ───
  try {
    const payload = verifyAccessToken(token);
    req.user = payload;
    next();
  } catch {
    unauthorized(next);
  }
}
