import { describe, it, expect, vi } from "vitest";
import { NewsRadarClient, NewsRadarError } from "../src/client.js";

const BASE = "https://example.test";
const TOKEN = "nr_mcp_testtoken0123456789abcdef";

type FetchFn = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

function mockResponse(body: unknown, status = 200, setCookie?: string): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => (name.toLowerCase() === "set-cookie" ? (setCookie ?? null) : null),
      getSetCookie: () => (setCookie ? [setCookie] : []),
    },
    json: async () => body,
  } as unknown as Response;
}

function workspaceBody(id = "ws-1"): Record<string, unknown> {
  return { success: true, data: { id, name: "Test workspace", plan: "free" } };
}

function agentsBody(): Record<string, unknown> {
  return {
    success: true,
    data: {
      data: [
        { id: "a-mkt", name: "Маркетинг", description: "Маркетинг", subjectArea: "marketing", articleCount: 42, sourceCount: 5 },
        { id: "a-ai", name: "ИИ", description: "ИИ", subjectArea: "ai", articleCount: 30, sourceCount: 4 },
      ],
      nextCursor: null,
      hasMore: false,
    },
  };
}

function article(id: string, score: string, agentName: string): Record<string, unknown> {
  return {
    id,
    title: `Title ${id}`,
    originalTitle: null,
    score,
    publishedAt: "2026-12-03T08:00:00.000Z",
    agent_name: agentName,
    source_name: "Test Source",
    link: `https://example.com/${id}`,
    description: `Description ${id}`,
    language: "ru",
    detectedLang: "ru",
    isFavorite: false,
    status: "scored",
  };
}

function articlesBody(rows: Record<string, unknown>[]): Record<string, unknown> {
  return { success: true, data: { data: rows, nextCursor: null, hasMore: false } };
}

function makeClient(fetchImpl: FetchFn): NewsRadarClient {
  return new NewsRadarClient({ baseUrl: BASE, mcpToken: TOKEN, fetchImpl });
}

/** Default mock: workspace discovery + agents, no login endpoints at all. */
function baseFetchMock(extra?: (parsed: URL) => Response | null): FetchFn {
  return vi.fn<FetchFn>(async (url) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/api/v1/workspaces/me") return mockResponse(workspaceBody());
    if (parsed.pathname === "/api/v1/agents") return mockResponse(agentsBody());
    const handled = extra?.(parsed);
    if (handled) return handled;
    throw new Error(`unexpected ${parsed.pathname} — token mode must never call login/refresh`);
  });
}

describe("NewsRadarClient token-only auth", () => {
  it("throws a clear error without NEWSRADAR_MCP_TOKEN and never tries to log in", () => {
    const prev = process.env.NEWSRADAR_MCP_TOKEN;
    delete process.env.NEWSRADAR_MCP_TOKEN;
    try {
      expect(() => new NewsRadarClient({ baseUrl: BASE })).toThrow(
        /NEWSRADAR_MCP_TOKEN is required — generate it in Settings → MCP-доступ/,
      );
    } finally {
      if (prev !== undefined) process.env.NEWSRADAR_MCP_TOKEN = prev;
    }
  });

  it("discovers the workspace via /workspaces/me and returns mapped agents", async () => {
    const fetchMock = baseFetchMock();
    const client = makeClient(fetchMock);
    const agents = await client.listAgents();
    expect(agents).toHaveLength(2);
    expect(agents[0]).toMatchObject({ id: "a-mkt", name: "Маркетинг", subjectArea: "marketing", articleCount: 42, sourceCount: 5 });
    // No login/refresh calls at all.
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/api/v1/auth/"), expect.anything());
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/workspaces/me"),
      expect.objectContaining({ headers: expect.objectContaining({ authorization: `Bearer ${TOKEN}` }) }),
    );
  });

  it("discovers the workspace only once (cached)", async () => {
    const fetchMock = baseFetchMock();
    const client = makeClient(fetchMock);
    await client.listAgents();
    await client.listAgents();
    const meCalls = (fetchMock as unknown as { mock: { calls: unknown[][] } }).mock.calls.filter(([url]) =>
      String(url).includes("/api/v1/workspaces/me"),
    );
    expect(meCalls).toHaveLength(1);
  });

  it("resolves Russian agent names to subject areas", async () => {
    const fetchMock = baseFetchMock();
    const client = makeClient(fetchMock);
    const { matched, unresolved } = await client.resolveAgents(["маркетинг", "ИИ"]);
    expect(unresolved).toEqual([]);
    expect(matched.map((a) => a.id)).toEqual(["a-mkt", "a-ai"]);
  });

  it("get_top_news throws listing available agents for unknown names", async () => {
    const fetchMock = baseFetchMock();
    const client = makeClient(fetchMock);
    await expect(client.getTopNews({ agents: ["неизвестная тема"], limit: 5 })).rejects.toThrow(/Unknown agent.*неизвестная тема/);
    await expect(client.getTopNews({ agents: ["неизвестная тема"], limit: 5 })).rejects.toThrow(/Маркетинг/);
  });

  it("fails with a clear 401 error when the token is rejected — no refresh, no re-login", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn<FetchFn>(async (url, init) => {
      const parsed = new URL(String(url));
      calls.push(`${init?.method ?? "GET"} ${parsed.pathname}`);
      if (parsed.pathname === "/api/v1/workspaces/me") {
        return mockResponse({ success: false, error: { message: "Invalid or expired token" } }, 401);
      }
      throw new Error(`unexpected ${parsed.pathname}`);
    });
    const client = makeClient(fetchMock);
    await expect(client.listAgents()).rejects.toThrow(/Invalid or expired MCP token/);
    expect(calls).not.toContain("POST /api/v1/auth/login");
    expect(calls).not.toContain("POST /api/v1/auth/refresh");
  });
});

describe("get_top_news window fallback", () => {
  it("retries with a 72h window when 24h yields fewer than limit", async () => {
    const fetchMock = baseFetchMock((parsed) => {
      if (parsed.pathname === "/api/v1/articles") {
        const agentId = parsed.searchParams.get("agentId");
        const dateFrom = new Date(parsed.searchParams.get("dateFrom") ?? "");
        const hours = (Date.now() - dateFrom.getTime()) / 3_600_000;
        if (agentId === "a-mkt") {
          return mockResponse(articlesBody(hours < 48 ? [article("m1", "0.900", "Маркетинг")] : [article("m1", "0.900", "Маркетинг"), article("m2", "0.850", "Маркетинг"), article("m3", "0.700", "Маркетинг")]));
        }
        return mockResponse(articlesBody(hours < 48 ? [article("a1", "0.800", "ИИ")] : [article("a1", "0.800", "ИИ"), article("a2", "0.950", "ИИ"), article("a3", "0.600", "ИИ")]));
      }
      return null;
    });
    const client = makeClient(fetchMock);
    const result = await client.getTopNews({ agents: ["маркетинг", "ИИ"], limit: 5, hours: 24 });
    expect(result.windowHours).toBe(72);
    expect(result.stale).toBe(false);
    expect(result.articles).toHaveLength(5);
    expect(result.articles.map((a) => a.id)).toEqual(["a2", "m1", "m2", "a1", "m3"]);
    expect(result.articles[0]?.score).toBe(0.95);
  });

  it("falls back to latest articles flagged stale when even 72h is empty", async () => {
    const fetchMock = baseFetchMock((parsed) => {
      if (parsed.pathname === "/api/v1/articles") {
        if (parsed.searchParams.has("dateFrom")) return mockResponse(articlesBody([]));
        const agentId = parsed.searchParams.get("agentId");
        return mockResponse(
          articlesBody(agentId === "a-mkt" ? [article("m-old", "0.700", "Маркетинг")] : [article("a-old", "0.900", "ИИ")]),
        );
      }
      return null;
    });
    const client = makeClient(fetchMock);
    const result = await client.getTopNews({ agents: ["маркетинг", "ИИ"], limit: 5, hours: 24 });
    expect(result.windowHours).toBe(72);
    expect(result.stale).toBe(true);
    expect(result.articles.map((a) => a.id)).toEqual(["a-old", "m-old"]);
  });
});

describe("401 handling (token mode)", () => {
  it("throws 401 on a rejected token instead of retrying", async () => {
    const calls: string[] = [];
    let articlesCalls = 0;
    const fetchMock = vi.fn<FetchFn>(async (url, init) => {
      const parsed = new URL(String(url));
      calls.push(`${init?.method ?? "GET"} ${parsed.pathname}`);
      if (parsed.pathname === "/api/v1/workspaces/me") return mockResponse(workspaceBody());
      if (parsed.pathname === "/api/v1/articles") {
        articlesCalls += 1;
        return mockResponse({ success: false, error: { message: "Unauthorized" } }, 401);
      }
      throw new Error(`unexpected ${parsed.pathname}`);
    });
    const client = makeClient(fetchMock);
    await expect(client.listArticles({ limit: 5 })).rejects.toThrow(NewsRadarError);
    await expect(client.listArticles({ limit: 5 })).rejects.toMatchObject({ status: 401 });
    expect(articlesCalls).toBe(2); // one attempt per call, no silent retry
    expect(calls).not.toContain("POST /api/v1/auth/login");
    expect(calls).not.toContain("POST /api/v1/auth/refresh");
  });
});
