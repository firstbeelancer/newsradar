import type { Request, Response, NextFunction } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { mcpTokens, users } from "../db/schema.js";
import { verifyAccessToken, type TokenPayload } from "../lib/jwt.js";
import { hashToken } from "../lib/encryption.js";
import { AppError } from "./error-handler.js";

/** Prefix of every MCP access token (see modules/mcp-tokens/service.ts). */
export const MCP_TOKEN_PREFIX = "nr_mcp_";

/** Default scopes granted to a newly generated MCP token. */
export const MCP_DEFAULT_SCOPES = ["news:read", "news:favorite", "news:collect"] as const;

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

/**
 * Authenticates a request either with a JWT access token (browser / web UI)
 * or with an MCP access token (`nr_mcp_…`, Settings → MCP-доступ).
 *
 * MCP tokens are looked up by sha256 hash, must not be revoked or expired,
 * are bound to one workspace, and update last_used_at on every use.
 * The plain token value is never logged.
 */
export async function authMiddleware(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return next(new AppError(401, "Missing or invalid Authorization header", "UNAUTHORIZED"));
  }

  const token = header.slice(7);

  // ─── MCP access token ───
  if (token.startsWith(MCP_TOKEN_PREFIX)) {
    try {
      const row = await db.query.mcpTokens.findFirst({
        where: eq(mcpTokens.tokenHash, hashToken(token)),
      });
      if (!row || row.revokedAt || (row.expiresAt && row.expiresAt.getTime() <= Date.now())) {
        return unauthorized(next);
      }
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
        scopes: Array.isArray(row.scopes) ? (row.scopes as string[]) : [],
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

/**
 * Gate a write action behind an MCP scope. JWT-authenticated requests
 * (web UI) are unaffected — only MCP-token requests are scope-checked.
 */
export function requireMcpScope(scope: string) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (req.mcpToken && !req.mcpToken.scopes.includes(scope)) {
      return next(new AppError(403, `MCP token lacks required scope: ${scope}`, "FORBIDDEN"));
    }
    next();
  };
}
