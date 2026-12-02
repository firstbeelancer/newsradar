/**
 * NewsRadar API client — token-only auth.
 *
 * Talks to the NewsRadar HTTP API (see packages/api/src/index.ts for the
 * route table). The ONLY auth method is an MCP access token
 * (`nr_mcp_…`, generated in the web UI: Settings → MCP-доступ), passed as
 * `Authorization: Bearer <token>`. There is no email/password login, no
 * refresh flow, no re-login: if the token is missing or rejected, the
 * client fails with a clear error instead of guessing.
 *
 * The workspace id is discovered once via GET /api/v1/workspaces/me
 * (authenticated with the same token), so no workspace env var is needed.
 * Tokens are never logged.
 *
 * Credentials come only from the env var NEWSRADAR_MCP_TOKEN or an
 * explicit constructor option — never hardcoded.
 */

export interface NewsRadarClientOptions {
  baseUrl?: string;
  mcpToken?: string;
  fetchImpl?: typeof fetch;
}

export interface AgentSummary {
  id: string;
  name: string;
  description: string | null;
  subjectArea: string | null;
  articleCount: number;
  sourceCount: number;
}

export interface ArticleSummary {
  id: string;
  title: string;
  originalTitle: string | null;
  score: number;
  publishedAt: string | null;
  agentName: string | null;
  sourceName: string | null;
  url: string | null;
  description: string | null;
  language: string | null;
  detectedLang: string | null;
  isFavorite: boolean;
  status: string | null;
}

export interface TopNewsResult {
  agents: string[];
  windowHours: number;
  requestedLimit: number;
  /** True when even the 72h window was empty and the latest scored articles were returned instead (collection is stale). */
  stale: boolean;
  articles: ArticleSummary[];
}

export class NewsRadarError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "NewsRadarError";
    this.status = status;
  }
}

type JsonRecord = Record<string, unknown>;

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

/** Russian / short aliases for the subject areas (cybersec, ai, marketing, medical, design, construction, devops). */
const SUBJECT_AREA_ALIASES: Record<string, string> = {
  "маркетинг": "marketing",
  marketing: "marketing",
  "ии": "ai",
  ai: "ai",
  "искусственный интеллект": "ai",
  "кибербезопасность": "cybersec",
  "иб": "cybersec",
  cybersec: "cybersec",
  "информационная безопасность": "cybersec",
  "медицина": "medical",
  medical: "medical",
  "дизайн": "design",
  design: "design",
  "стройка": "construction",
  "строительство": "construction",
  "ремонт": "construction",
  construction: "construction",
  devops: "devops",
  "девопс": "devops",
  "инжиниринг": "devops",
};

export class NewsRadarClient {
  private readonly baseUrl: string;
  private readonly mcpToken: string;
  private readonly fetchImpl: typeof fetch;
  private workspaceId: string | null = null;

  constructor(options: NewsRadarClientOptions = {}) {
    const rawBase = options.baseUrl ?? process.env.NEWSRADAR_API_URL ?? "https://newsradar.tigerapps.pro";
    this.baseUrl = rawBase.replace(/\/+$/, "");
    const token = options.mcpToken ?? process.env.NEWSRADAR_MCP_TOKEN;
    if (!token) {
      throw new Error(
        "NEWSRADAR_MCP_TOKEN is required — generate it in Settings → MCP-доступ",
      );
    }
    this.mcpToken = token;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /**
   * Discover the token's workspace once via GET /api/v1/workspaces/me.
   * The MCP token is bound to exactly one workspace, so no workspace
   * env var or login step is needed.
   */
  async getWorkspaceId(): Promise<string> {
    if (!this.workspaceId) {
      const res = await this.fetchImpl(`${this.baseUrl}/api/v1/workspaces/me`, {
        method: "GET",
        headers: { authorization: `Bearer ${this.mcpToken}` },
      });
      if (res.status === 401) {
        throw new NewsRadarError(401, "Invalid or expired MCP token — generate a new one in Settings → MCP-доступ");
      }
      if (!res.ok) {
        throw new NewsRadarError(res.status, `NewsRadar workspace lookup failed (HTTP ${res.status})`);
      }
      const json = (await res.json()) as JsonRecord;
      const data = (json.data ?? json) as JsonRecord;
      const workspaceId = asString(data.id);
      if (!workspaceId) {
        throw new Error("NewsRadar /workspaces/me response did not contain a workspace id");
      }
      this.workspaceId = workspaceId;
    }
    return this.workspaceId;
  }

  /** GET /api/v1/agents?workspaceId=&limit= — agents are the topics (one agent = one subject area). */
  async listAgents(limit = 100): Promise<AgentSummary[]> {
    const workspaceId = await this.getWorkspaceId();
    const data = await this.request<{ data: JsonRecord[] }>(
      "GET",
      `/api/v1/agents?workspaceId=${encodeURIComponent(workspaceId)}&limit=${limit}`,
    );
    const rows = Array.isArray(data.data) ? data.data : [];
    return rows.map((row) => ({
      id: asString(row.id) ?? "",
      name: asString(row.name) ?? "",
      description: asString(row.description),
      subjectArea: asString(row.subjectArea) ?? asString(row.subject_area),
      articleCount: asNumber(row.articleCount ?? row.article_count),
      sourceCount: asNumber(row.sourceCount ?? row.source_count),
    }));
  }

  /**
   * Resolve agent names / subject areas (case-insensitive, Russian aliases
   * included, e.g. "маркетинг" -> marketing, "ИИ" -> ai) against listAgents.
   */
  async resolveAgents(names: string[]): Promise<{ matched: AgentSummary[]; unresolved: string[] }> {
    const agents = await this.listAgents();
    const matched: AgentSummary[] = [];
    const unresolved: string[] = [];
    for (const rawName of names) {
      const query = rawName.trim().toLowerCase();
      const area = SUBJECT_AREA_ALIASES[query] ?? query;
      const found = agents.find(
        (agent) =>
          agent.name.toLowerCase() === query ||
          (agent.subjectArea !== null && agent.subjectArea.toLowerCase() === area) ||
          (query.length >= 4 && agent.name.toLowerCase().includes(query)),
      );
      if (found && !matched.some((agent) => agent.id === found.id)) {
        matched.push(found);
      } else if (!found) {
        unresolved.push(rawName);
      }
    }
    return { matched, unresolved };
  }

  /** GET /api/v1/articles — cursor-paginated list, returns formatted articles. */
  async listArticles(params: {
    agentId?: string;
    sourceId?: string;
    sortBy?: "date" | "score";
    sortOrder?: "asc" | "desc";
    limit?: number;
    dateFrom?: string;
    dateTo?: string;
    isFavorite?: boolean;
    search?: string;
    cursor?: string;
  }): Promise<{ articles: ArticleSummary[]; nextCursor: string | null; hasMore: boolean }> {
    const workspaceId = await this.getWorkspaceId();
    const query = new URLSearchParams({ workspaceId });
    if (params.agentId) query.set("agentId", params.agentId);
    if (params.sourceId) query.set("sourceId", params.sourceId);
    if (params.sortBy) query.set("sortBy", params.sortBy);
    if (params.sortOrder) query.set("sortOrder", params.sortOrder);
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.dateFrom) query.set("dateFrom", params.dateFrom);
    if (params.dateTo) query.set("dateTo", params.dateTo);
    if (params.isFavorite !== undefined) query.set("isFavorite", String(params.isFavorite));
    if (params.search) query.set("search", params.search);
    if (params.cursor) query.set("cursor", params.cursor);
    const data = await this.request<{ data: JsonRecord[]; nextCursor?: string | null; hasMore?: boolean }>(
      "GET",
      `/api/v1/articles?${query.toString()}`,
    );
    const rows = Array.isArray(data.data) ? data.data : [];
    return {
      articles: rows.map((row) => formatArticle(row)),
      nextCursor: (data.nextCursor as string | null) ?? null,
      hasMore: asBoolean(data.hasMore),
    };
  }

  /** GET /api/v1/search/articles?workspaceId=&q= (q must be >= 2 chars). */
  async searchNews(q: string, agentId?: string, limit = 20): Promise<ArticleSummary[]> {
    const workspaceId = await this.getWorkspaceId();
    const query = new URLSearchParams({ workspaceId, q, limit: String(limit) });
    if (agentId) query.set("agentId", agentId);
    const data = await this.request<{ data: JsonRecord[] }>("GET", `/api/v1/search/articles?${query.toString()}`);
    const rows = Array.isArray(data.data) ? data.data : [];
    return rows.map((row) => formatArticle(row));
  }

  /** GET /api/v1/articles/:id + GET /api/v1/articles/:id/score, merged. */
  async getArticle(id: string): Promise<{ article: ArticleSummary; score: JsonRecord | null }> {
    const workspaceId = await this.getWorkspaceId();
    const article = await this.request<JsonRecord>(
      "GET",
      `/api/v1/articles/${encodeURIComponent(id)}?workspaceId=${encodeURIComponent(workspaceId)}`,
    );
    let score: JsonRecord | null = null;
    try {
      const scoreData = await this.request<{ article?: JsonRecord; score?: JsonRecord | null }>(
        "GET",
        `/api/v1/articles/${encodeURIComponent(id)}/score?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      score = scoreData.score ?? null;
    } catch {
      // Score details are best-effort; the article itself is the answer.
      score = null;
    }
    return { article: formatArticle(article), score };
  }

  /** POST /api/v1/articles/:id/favorite — marks the article as a keeper for publishing. */
  async favoriteArticle(id: string, ttlMode: "30d" | "forever" = "30d"): Promise<ArticleSummary> {
    const workspaceId = await this.getWorkspaceId();
    const data = await this.request<JsonRecord>(
      "POST",
      `/api/v1/articles/${encodeURIComponent(id)}/favorite?workspaceId=${encodeURIComponent(workspaceId)}`,
      { ttlMode },
    );
    return formatArticle(data);
  }

  /**
   * POST /api/v1/agents/:id/collect — triggers a fresh collection for the
   * agent. NOTE: this spends a collection run (usage limit) and queues
   * fetch jobs for all active sources of the agent.
   */
  async collectAgent(agentId: string): Promise<JsonRecord> {
    const workspaceId = await this.getWorkspaceId();
    return this.request<JsonRecord>(
      "POST",
      `/api/v1/agents/${encodeURIComponent(agentId)}/collect?workspaceId=${encodeURIComponent(workspaceId)}`,
    );
  }

  /** GET /api/v1/dashboard — workspace totals, per-agent counts, last operations. */
  async getDashboard(): Promise<JsonRecord> {
    const workspaceId = await this.getWorkspaceId();
    return this.request<JsonRecord>(
      "GET",
      `/api/v1/dashboard?workspaceId=${encodeURIComponent(workspaceId)}`,
    );
  }

  /**
   * Morning use case: top-N news by score across the given agents/topics.
   * Tries the `hours` window first; if it yields fewer than `limit`
   * articles, retries with a 72h window. If even that is empty (collection
   * hasn't run in a while), falls back to the latest scored articles and
   * flags the result stale — an empty list helps nobody at 8am.
   */
  async getTopNews(params: { agents: string[]; limit?: number; hours?: number }): Promise<TopNewsResult> {
    const limit = params.limit ?? 5;
    const hours = params.hours ?? 24;
    const { matched, unresolved } = await this.resolveAgents(params.agents);
    if (unresolved.length > 0) {
      const available = matched.length > 0 ? "" : ` Available agents: ${(await this.listAgents()).map((a) => `${a.name} (${a.subjectArea ?? "?"})`).join(", ") || "none"}.`;
      throw new Error(`Unknown agent(s): ${unresolved.join(", ")}.${available}`);
    }
    if (matched.length === 0) {
      throw new Error("No agents given");
    }
    const byId = new Map<string, ArticleSummary>();
    const fetchWindow = async (windowHours: number | null): Promise<void> => {
      const dateFrom = windowHours === null ? undefined : new Date(Date.now() - windowHours * 60 * 60 * 1000).toISOString();
      for (const agent of matched) {
        const { articles } = await this.listArticles({
          agentId: agent.id,
          sortBy: "score",
          sortOrder: "desc",
          limit,
          dateFrom,
        });
        for (const article of articles) {
          if (!byId.has(article.id)) byId.set(article.id, article);
        }
      }
    };
    await fetchWindow(hours);
    let windowHours = hours;
    let stale = false;
    if (byId.size < limit && hours < 72) {
      await fetchWindow(72);
      windowHours = 72;
    }
    if (byId.size === 0) {
      await fetchWindow(null);
      stale = true;
    }
    const articles = [...byId.values()]
      .sort((a, b) => b.score - a.score || (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""))
      .slice(0, limit);
    return {
      agents: matched.map((agent) => agent.name),
      windowHours,
      requestedLimit: limit,
      stale,
      articles,
    };
  }

  private async ensureAuth(): Promise<void> {
    await this.getWorkspaceId();
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    await this.ensureAuth();
    return this.doRequest<T>(method, path, body);
  }

  private async doRequest<T>(method: string, path: string, body: unknown): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.mcpToken}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401) {
      // Token-only auth: there is no refresh or re-login to fall back to.
      throw new NewsRadarError(401, "Invalid or expired MCP token — generate a new one in Settings → MCP-доступ");
    }
    if (!res.ok) {
      const message = await readErrorMessage(res);
      throw new NewsRadarError(res.status, `NewsRadar API ${method} ${path} failed (HTTP ${res.status})${message ? `: ${message}` : ""}`);
    }
    const json = (await res.json()) as JsonRecord;
    if (json.success === false) {
      const error = json.error as JsonRecord | undefined;
      throw new NewsRadarError(res.status, asString(error?.message) ?? "NewsRadar API error");
    }
    return (json.data ?? json) as T;
  }
}

/**
 * Map one raw article row (Drizzle camelCase fields + the service's
 * snake_case extras source_name / agent_name / agent_color) to the
 * compact shape MCP consumers see. `title` is the (translated) display
 * title; `originalTitle` is the source-language title when present.
 */
export function formatArticle(raw: JsonRecord): ArticleSummary {
  const description = asString(raw.description) ?? asString(raw.aiSummary);
  return {
    id: asString(raw.id) ?? "",
    title: asString(raw.title) ?? "",
    originalTitle: asString(raw.originalTitle) ?? asString(raw.original_title),
    score: asNumber(raw.score),
    publishedAt: asString(raw.publishedAt) ?? asString(raw.published_at),
    agentName: asString(raw.agentName) ?? asString(raw.agent_name),
    sourceName: asString(raw.sourceName) ?? asString(raw.source_name),
    url: asString(raw.link) ?? asString(raw.url),
    description: description === null ? null : description.slice(0, 300),
    language: asString(raw.language),
    detectedLang: asString(raw.detectedLang) ?? asString(raw.detected_lang),
    isFavorite: asBoolean(raw.isFavorite ?? raw.is_favorite),
    status: asString(raw.status),
  };
}

async function readErrorMessage(res: Response): Promise<string | null> {
  try {
    const json = (await res.json()) as JsonRecord;
    const error = json.error as JsonRecord | undefined;
    return asString(error?.message) ?? asString(json.message);
  } catch {
    return null;
  }
}
