import { Router } from "express";
import { and, desc, eq, sql } from "drizzle-orm";
import { authMiddleware, authWithMcpScope } from "../../middleware/auth.js";
import { AppError } from "../../middleware/error-handler.js";
import { paginationQuerySchema, encodeCursor, decodeCursor, type Cursor } from "../../lib/pagination.js";
import { db } from "../../db/index.js";
import { generatedPosts } from "../../db/schema.js";
import { searchArticles } from "../articles/service.js";

const router = Router();

function requireSearchParams(query: Record<string, unknown>) {
  const workspaceId = query.workspaceId as string | undefined;
  const q = query.q as string | undefined;

  if (!workspaceId) throw new AppError(400, "workspaceId required", "VALIDATION_ERROR");
  if (!q || q.trim().length < 2) {
    throw new AppError(400, "q must be at least 2 characters", "VALIDATION_ERROR");
  }

  return { workspaceId, q: q.trim() };
}

router.get("/articles", authWithMcpScope("news:read"), async (req, res, next) => {
  try {
    const { cursor, limit } = paginationQuerySchema.parse(req.query);
    const { workspaceId, q } = requireSearchParams(req.query as Record<string, unknown>);
    const agentId = req.query.agentId as string | undefined;
    const sourceId = req.query.sourceId as string | undefined;
    const isFavorite = req.query.isFavorite === "true" ? true : req.query.isFavorite === "false" ? false : undefined;
    const result = await searchArticles(workspaceId, q, {
      onlyMatchedTags: req.query.onlyMatchedTags === "true",
      includeFiltered: req.query.includeFiltered === "true",
      limit,
      cursor: cursor ?? null,
      agentId,
      sourceId,
      isFavorite,
    });
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

router.get("/generated", authMiddleware, async (req, res, next) => {
  try {
    const { cursor, limit } = paginationQuerySchema.parse(req.query);
    const { workspaceId, q } = requireSearchParams(req.query as Record<string, unknown>);

    const tsQuery = q
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => `${word}:*`)
      .join(" & ");

    const conditions = [
      eq(generatedPosts.workspaceId, workspaceId),
      sql`to_tsvector('russian', COALESCE(${generatedPosts.title}, '') || ' ' || COALESCE(${generatedPosts.editedText}, ${generatedPosts.generatedText}, ${generatedPosts.content}, '')) @@ to_tsquery('russian', ${tsQuery})`,
    ];

    if (cursor) {
      const decoded = decodeCursor(cursor);
      if (decoded?.sortValue) {
        conditions.push(sql`${generatedPosts.createdAt} < ${new Date(decoded.sortValue)}`);
      }
    }

    const rows = await db
      .select()
      .from(generatedPosts)
      .where(and(...conditions))
      .orderBy(desc(generatedPosts.createdAt))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const data = hasMore ? rows.slice(0, -1) : rows;
    const lastItem = data[data.length - 1];
    const nextCursor = hasMore && lastItem
      ? encodeCursor({ id: lastItem.id, sortValue: lastItem.createdAt.toISOString() } as Cursor)
      : null;

    res.json({ success: true, data: { data, nextCursor, hasMore } });
  } catch (err) {
    next(err);
  }
});

export default router;
