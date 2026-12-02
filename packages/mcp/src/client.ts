/**
 * NewsRadar API client.
 *
 * Talks to the NewsRadar HTTP API (see packages/api/src/index.ts for the
 * route table). Auth is login-based: POST /api/v1/auth/login returns
 * `data.accessToken` (JWT, 7d TTL — see packages/api/src/lib/jwt.ts) and
 * `data.workspaceId`; the refresh token arrives only as an httpOnly
 * `refresh_token` Set-Cookie. On 401 the client tries refresh first, then
 * re-login, then gives up. Tokens are never logged.
 *
 * Credentials come only from env vars (NEWSRADAR_EMAIL /
 * NEWSRADAR_PASSWORD) or explicit constructor options — never hardcoded.
 */

export interface NewsRadarClientOptions {
  baseUrl?: string;
  email?: string;
  password?: string;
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
  private readonly email: string | undefined;
  private readonly password: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private accessToken: string | null = null;
  private workspaceId: string | null = null;
  private refreshCookie: string | null = null;

  constructor(options: NewsRadarClientOptions = {}) {
    const rawBase = options.baseUrl ?? process.env.NEWSRADAR_API_URL ?? "https://newsradar.tigerapps.pro";
    this.baseUrl = rawBase.replace(/\/+$/, "");
    this.email = options.email ?? process.env.NEWSRADAR_EMAIL;
    this.password = options.password ?? process.env.NEWSRADAR_PASSWORD;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** POST /api/v1/auth/login — stores accessToken + workspaceId, captures the refresh_token cookie. */
  async login(): Promise<void> {
    if (!this.email || !this.password) {
      throw new Error("NEWSRADAR_EMAIL and NEWSRADAR_PASSWORD must be set (env vars or client options)");
    }
    const res = await this.fetchImpl(`${this.baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: this.email, password: this.password }),
    });
    if (!res.ok) {
      throw new NewsRadarError(res.status, `NewsRadar login failed (HTTP ${res.status})`);
    }
    const json = (await res.json()) as JsonRecord;
    const data = (json.data ?? {}) as JsonRecord;
    const token = asString(data.accessToken) ?? asString(data.access_token);
    const workspaceId = asString(data.workspaceId);
    if (!token || !workspaceId) {
      throw new Error("NewsRadar login response did not contain accessToken/workspaceId");
    }
    this.accessToken = token;
    this.workspaceId = workspaceId;
    this.captureRefreshCookie(res);
  }

  /** POST /api/v1/auth/refresh — uses the captured refresh_token cookie. */
  async refresh(): Promise<void> {
    if (!this.refreshCookie) {
      throw new Error("No refresh token available");
    }
    const res = await this.fetchImpl(`${this.baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: { cookie: this.refreshCookie },
    });
    if (!res.ok) {
      this.refreshCookie = null;
      throw new NewsRadarError(res.status, `NewsRadar token refresh failed (HTTP ${res.status})`);
    }
    const json = (await res.json()) as JsonRecord;
    const data = (json.data ?? {}) as JsonRecord;
    const token = asString(data.accessToken) ?? asString(data.access_token);
    if (!token) {
      throw new Error("NewsRadar refresh response did not contain accessToken");
    }
    this.accessToken = token;
    this.captureRefreshCookie(res);
  }

  async getWorkspaceId(): Promise<string> {
    await this.ensureAuth();
    // ensureAuth guarantees workspaceId is set.
    return this.workspaceId as string;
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
    if (!this.accessToken) {
      await this.login();
    }
  }

  private captureRefreshCookie(res: Response): void {
    const headers = res.headers as Headers & { getSetCookie?: () => string[] };
    const cookies = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
    for (const cookie of cookies) {
      if (cookie.startsWith("refresh_token=")) {
        this.refreshCookie = cookie.split(";")[0];
        return;
      }
    }
    const single = res.headers.get("set-cookie");
    if (single && single.includes("refresh_token=")) {
      this.refreshCookie = single.split(";")[0];
    }
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    await this.ensureAuth();
    const data = await this.doRequest<T>(method, path, body, false);
    return data;
  }

  private async doRequest<T>(method: string, path: string, body: unknown, retried: boolean): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.accessToken as string}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 401 && !retried) {
      try {
        await this.refresh();
      } catch {
        await this.login();
      }
      return this.doRequest<T>(method, path, body, true);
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
