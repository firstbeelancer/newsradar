import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { NewsRadarClient } from "./client.js";

function ok(data: unknown): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(message: string): { content: Array<{ type: "text"; text: string }>; isError: true } {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** Register all NewsRadar tools on the given MCP server. */
export function registerTools(server: McpServer, client: NewsRadarClient, scopes?: string[]): void {
  server.tool(
    "list_agents",
    "List NewsRadar agents. One agent = one topic (subject area: cybersec, ai, marketing, medical, design). Returns id, name, description, subjectArea, articleCount, sourceCount. Use the id for the other tools, or the name/subjectArea with get_top_news.",
    {},
    async () => {
      try {
        const agents = await client.listAgents();
        return ok({ agents });
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "get_top_news",
    "Top news by score across one or more agents/topics — the morning use case ('top 5 about marketing and AI'). Resolves agent names case-insensitively, Russian aliases included ('маркетинг' -> marketing, 'ИИ' -> ai). Tries the last `hours` hours first; if fewer than `limit` articles are found, retries with a 72h window; if even that is empty (collection hasn't run lately), returns the latest scored articles flagged stale: true. Returns per article: id, title, score, publishedAt, agentName, sourceName, url, description.",
    {
      agents: z.array(z.string()).min(1).describe("Agent names or subject areas, e.g. [\"маркетинг\", \"ИИ\"] or [\"marketing\", \"ai\"]"),
      limit: z.number().int().min(1).max(20).default(5).describe("How many top articles to return (default 5, max 20)"),
      hours: z.number().int().min(1).max(168).default(24).describe("Look-back window in hours for the first attempt (default 24)"),
    },
    async ({ agents, limit, hours }) => {
      try {
        const result = await client.getTopNews({ agents, limit, hours });
        return ok(result);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "list_articles",
    "List articles (the feed) with filters: by agent, by date range, favorites only, free-text search. Sorted by date or by score, newest/highest first. Returns articles with id, title, score, publishedAt, agentName, sourceName, url, description, plus nextCursor/hasMore for paging.",
    {
      agentId: z.string().optional().describe("Agent UUID (see list_agents)"),
      sortBy: z.enum(["date", "score"]).default("date").describe("Sort field"),
      sortOrder: z.enum(["asc", "desc"]).default("desc").describe("Sort direction"),
      limit: z.number().int().min(1).max(100).default(20).describe("Page size (default 20, max 100)"),
      dateFrom: z.string().optional().describe("ISO date, e.g. 2026-12-01T00:00:00.000Z"),
      dateTo: z.string().optional().describe("ISO date"),
      isFavorite: z.boolean().optional().describe("Only favorites when true"),
      search: z.string().optional().describe("Free-text filter (Russian full-text search)"),
      cursor: z.string().optional().describe("nextCursor from a previous page"),
    },
    async (args) => {
      try {
        const result = await client.listArticles(args);
        return ok(result);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "search_news",
    "Full-text search across articles (Russian morphology). Query must be at least 2 characters. Optionally restrict to one agent. Results are sorted by score.",
    {
      q: z.string().min(2).describe("Search query, at least 2 characters"),
      agentId: z.string().optional().describe("Agent UUID to restrict the search to"),
      limit: z.number().int().min(1).max(100).default(20).describe("Max results (default 20)"),
    },
    async ({ q, agentId, limit }) => {
      try {
        const articles = await client.searchNews(q, agentId, limit);
        return ok({ articles });
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "get_article",
    "Full details for one article: title, original (source-language) title, description, score and score breakdown, source, agent, publication date, URL, language.",
    {
      articleId: z.string().describe("Article UUID"),
    },
    async ({ articleId }) => {
      try {
        const result = await client.getArticle(articleId);
        return ok(result);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  if (!scopes || scopes.includes("news:favorite")) server.tool(
    "favorite_article",
    "Mark an article as a favorite (a keeper for publishing). Favorites are limited by plan (100 on free, 1000 on pro) and are never deleted by the 3-day article cleanup.",
    {
      articleId: z.string().describe("Article UUID"),
      ttlMode: z.enum(["30d", "forever"]).default("30d").describe("Keep for 30 days (default) or forever"),
    },
    async ({ articleId, ttlMode }) => {
      try {
        const article = await client.favoriteArticle(articleId, ttlMode);
        return ok({ article });
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  if (!scopes || scopes.includes("news:collect")) server.tool(
    "collect_agent",
    "Trigger a fresh news collection for one agent (queues fetch jobs for all its active sources). NOTE: this spends a collection run against the workspace usage limit — use it only when the user explicitly asks for a fresh collection.",
    {
      agentId: z.string().describe("Agent UUID (see list_agents)"),
    },
    async ({ agentId }) => {
      try {
        const result = await client.collectAgent(agentId);
        return ok(result);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );

  server.tool(
    "get_dashboard",
    "Workspace dashboard: plan, per-agent article counts, total articles, source count, favorite count and limit, and the last operations (collections, generations).",
    {},
    async () => {
      try {
        const dashboard = await client.getDashboard();
        return ok(dashboard);
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  );
}
