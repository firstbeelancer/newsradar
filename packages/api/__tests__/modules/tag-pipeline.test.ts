import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { listArticles, listArticleSelectionIds, searchArticles } from "../../src/modules/articles/service.js";
import { processFetchSource } from "../../../worker/src/workers/fetch-source.worker.js";
import { processRawDedup } from "../../../worker/src/workers/raw-dedup.worker.js";
import { processTranslate } from "../../../worker/src/workers/translate.worker.js";
import { processSemanticDedup } from "../../../worker/src/workers/semantic-dedup.worker.js";
import { processScoreArticle } from "../../../worker/src/workers/score-article.worker.js";

// Real PostgreSQL in memory, including Drizzle joins, JSONB and Russian full-text search.
// No external database, AI, HTTP or Redis. A shared RSS feed must not mix agent verdicts.
const pg = new PGlite({ extensions: { pg_trgm } });
const db = drizzle(pg);
vi.mock("../../src/db/index.js", () => ({ get db() { return db; } }));
vi.mock("../../../worker/src/db/index.js", () => ({ get db() { return db; } }));
const { http, ai, raw } = vi.hoisted(() => ({ http: vi.fn(), ai: vi.fn(), raw: vi.fn() }));
vi.mock("../../../worker/src/lib/safe-fetch.js", () => ({ safeFetchText: http }));
vi.mock("../../../worker/src/lib/ai-client.js", () => ({ complete: ai, setAiTelemetryError: vi.fn() }));
vi.mock("../../../worker/src/lib/translator.js", () => ({
  detectLanguage: () => "en",
  translateArticle: async (title: string) => ({
    title: title === "New platform" ? "Новости виртуализации" : "Обновление",
    description: "Краткое описание", content: "Подробности", degraded: false,
  }),
}));
vi.mock("../../../worker/src/connection/redis.js", () => ({
  rawDedupQueue: { add: raw }, translateQueue: { add: vi.fn() },
  ingestAnalysisQueue: { add: vi.fn() }, scoreArticleQueue: { add: vi.fn() },
}));

const workspaceId = crypto.randomUUID();
const sourceId = crypto.randomUUID();
const strict = crypto.randomUUID();
const score = crypto.randomUUID();
const tags = ["Proxmox", "виртуализация", "BSD-виртуализация", "PAM"];
const logger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } as any;
const filters = { workspaceId, agentId: strict, limit: 30 };

beforeAll(async () => {
  const migration = (name: string) =>
    readFileSync(new URL(`../../src/db/migrations/${name}.sql`, import.meta.url), "utf8");
  const tables = migration("0000_flashy_epoch").split("--> statement-breakpoint")
    .filter(s => /CREATE TABLE "(agent_sources|agents|articles|sources|article_scores|chip_filters)"/.test(s));
  await pg.exec("CREATE EXTENSION pg_trgm; " + tables.join("\n"));
  for (const name of ["0005_fix_article_scores_decimal_precision", "0007_fix_articles_score_decimal_precision",
    "0016_translation_failure_tracking", "0017_source_quarantine"]) await pg.exec(migration(name));
  await pg.query("INSERT INTO sources(id, workspace_id, name, type, url) VALUES ($1,$2,'IT','rss','https://example.org/rss')", [sourceId, workspaceId]);
  for (const [id, mode] of [[strict, "strict"], [score, "score"]]) {
    await pg.query("INSERT INTO agents(id,workspace_id,name,config) VALUES ($1,$2,$3,$4)",
      [id, workspaceId, mode, JSON.stringify({ tagFilterMode: mode, tags: id === strict ? tags : ["kubernetes"] })]);
    await pg.query("INSERT INTO agent_sources(source_id,agent_id) VALUES ($1,$2)", [sourceId, id]);
  }
  await pg.query("INSERT INTO chip_filters(agent_id,key,label,pattern,score_modifier) VALUES ($1,'launch','Release','Proxmox',4)", [strict]);
}, 30_000);
afterAll(async () => { await pg.close(); });

it("preserves original evidence, checks translated text and applies strict to feed, selection and search", async () => {
  const items = [
    ["proxmox", "Proxmox Virtual Environment 9.3"],
    ["freebsd", "FreeBSD status report", "<content:encoded>bhyve and bhyvemgr</content:encoded>"],
    ["pam", "Security update", "<category>News</category><category><![CDATA[PAM]]></category>"],
    ["translated", "New platform"],
    ["other", "Spam and Pampers"],
    ["old", "Proxmox from last month"],
  ];
  const xml = items.map(([slug, title, body]) => `<item><title>${title}</title><link>https://example.org/${slug}</link>
    <pubDate>${new Date(Date.now() - (slug === "old" ? 96 : 1) * 3_600_000).toUTCString()}</pubDate>
    <description>Brief</description>${body ?? ""}</item>`).join("");
  http.mockResolvedValue({ response: { ok: true }, text: `<rss><channel>${xml}</channel></rss>` });
  ai.mockResolvedValue(JSON.stringify({ relevance: 95, novelty: 90, hype: 50, practical: 80, local: 60 }));
  const fetched = await processFetchSource({ data: { sourceId }, opts: {} } as any, logger);
  expect(fetched).toMatchObject({ newArticles: 10, skippedStale: 1 });
  expect((await listArticles(filters)).data).toHaveLength(0); // no undecided rows
  expect((await listArticles({ ...filters, agentId: score })).data).toHaveLength(5);

  for (const [, data] of raw.mock.calls) {
    const job = { id: data.articleId, data } as any;
    await processRawDedup(job, logger);
    await processTranslate(job, logger);
    await processSemanticDedup(job, logger);
    await processScoreArticle(job, logger);
  }
  const visible = (await listArticles(filters)).data;
  expect(visible).toHaveLength(4);
  expect((await listArticles({ ...filters, chip: "launch" })).data.map(r => r.link))
    .toEqual(["https://example.org/proxmox"]);
  expect((await listArticles({ ...filters, onlyMatchedTags: true })).data).toHaveLength(4);
  expect((await listArticleSelectionIds({ ...filters, maxIds: 10 })).selectedCount).toBe(4);
  expect(ai).toHaveBeenCalledTimes(9); // no AI scoring on the strict miss
  for (const [query, slug] of [["Proxmox","proxmox"],["BSD-виртуализация","freebsd"],["PAM","pam"]]) {
    const found = await searchArticles(workspaceId, query, filters);
    expect(found.data.map(r => r.link)).toEqual([`https://example.org/${slug}`]);
  }
  expect((await listArticles({ ...filters, search: "виртуализация" })).data.some(r => r.link.endsWith("/translated"))).toBe(true);
  expect((await searchArticles(workspaceId, "Spam", filters)).data).toHaveLength(0);
  expect((await searchArticles(workspaceId, "Spam", { ...filters, includeFiltered: true })).data).toHaveLength(1);
  expect((await searchArticles(workspaceId, "PAM:* | !", { ...filters, includeFiltered: true })).data).toHaveLength(1);
  expect((await searchArticles(workspaceId, "!!", filters)).data).toHaveLength(0);
  expect((await listArticles({ ...filters, includeFiltered: true })).data).toHaveLength(5);
  expect((await listArticles({ ...filters, agentId: score, onlyMatchedTags: true })).data).toHaveLength(0);
  expect((await listArticles({ ...filters, agentId: score })).data).toHaveLength(5);
  await pg.query("UPDATE articles SET is_favorite = true WHERE link LIKE '%/other'");
  expect((await searchArticles(workspaceId, "Spam", { ...filters, isFavorite: true })).data).toHaveLength(1);
  const pam = visible.find(r => r.link.endsWith("/pam"))!;
  expect((await processScoreArticle({ data: { articleId: pam.id } } as any, logger)).matchedKeywords).toEqual(["pam"]);
  await pg.query("UPDATE agents SET config = $1 WHERE id=$2", [JSON.stringify({ tagFilterMode: "strict", tags: ["linux"] }), strict]);
  expect((await processScoreArticle({ data: { articleId: pam.id } } as any, logger)).matchedKeywords).toEqual([]);
  for (const empty of [[], null, undefined, "", "   "]) {
    await pg.query("UPDATE agents SET config = $1 WHERE id=$2", [JSON.stringify({ tagFilterMode: "strict", tags: empty }), strict]);
    expect((await listArticles(filters)).data).toHaveLength(5);
  }
  await pg.query("UPDATE agents SET config = $1 WHERE id=$2", [JSON.stringify({ tagFilterMode: "strict", tags: "linux" }), strict]);
  await pg.query("UPDATE articles SET score_detail = $1, is_relevant = true", [JSON.stringify({ keywordMatches: "??" })]);
  expect((await listArticles(filters)).data).toHaveLength(0);
}, 30_000);
