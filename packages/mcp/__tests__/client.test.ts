import { describe, it, expect, vi } from "vitest";
import { NewsRadarClient } from "../src/client.js";

const BASE = "https://example.test";
const EMAIL = "test@example.com";
const PASSWORD = "test-password";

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

function loginBody(token = "access-1"): Record<string, unknown> {
  return {
    success: true,
    data: { accessToken: token, access_token: token, workspaceId: "ws-1", userId: "u-1" },
  };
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
  return new NewsRadarClient({ baseUrl: BASE, email: EMAIL, password: PASSWORD, fetchImpl });
}

describe("NewsRadarClient login + agents", () => {
  it("logs in and returns mapped agents", async () => {
    const fetchMock = vi.fn<FetchFn>(async (url) => {
      const { pathname } = new URL(String(url));
      if (pathname === "/api/v1/auth/login") return mockResponse(loginBody(), 200, "refresh_token=refresh-1; Path=/; HttpOnly");
      if (pathname === "/api/v1/agents") return mockResponse(agentsBody());
      throw new Error(`unexpected ${pathname}`);
    });
    const client = makeClient(fetchMock);
    const agents = await client.listAgents();
    expect(agents).toHaveLength(2);
    expect(agents[0]).toMatchObject({ id: "a-mkt", name: "Маркетинг", subjectArea: "marketing", articleCount: 42, sourceCount: 5 });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/auth/login"),
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("resolves Russian agent names to subject areas", async () => {
    const fetchMock = vi.fn<FetchFn>(async (url) => {
      const { pathname } = new URL(String(url));
      if (pathname === "/api/v1/auth/login") return mockResponse(loginBody());
      if (pathname === "/api/v1/agents") return mockResponse(agentsBody());
      throw new Error(`unexpected ${pathname}`);
    });
    const client = makeClient(fetchMock);
    const { matched, unresolved } = await client.resolveAgents(["маркетинг", "ИИ"]);
    expect(unresolved).toEqual([]);
    expect(matched.map((a) => a.id)).toEqual(["a-mkt", "a-ai"]);
  });

  it("get_top_news throws listing available agents for unknown names", async () => {
    const fetchMock = vi.fn<FetchFn>(async (url) => {
      const { pathname } = new URL(String(url));
      if (pathname === "/api/v1/auth/login") return mockResponse(loginBody());
      if (pathname === "/api/v1/agents") return mockResponse(agentsBody());
      throw new Error(`unexpected ${pathname}`);
    });
    const client = makeClient(fetchMock);
    await expect(client.getTopNews({ agents: ["неизвестная тема"], limit: 5 })).rejects.toThrow(/Unknown agent.*неизвестная тема/);
    await expect(client.getTopNews({ agents: ["неизвестная тема"], limit: 5 })).rejects.toThrow(/Маркетинг/);
  });
});

describe("get_top_news window fallback", () => {
  it("retries with a 72h window when 24h yields fewer than limit", async () => {
    const fetchMock = vi.fn<FetchFn>(async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === "/api/v1/auth/login") return mockResponse(loginBody());
      if (parsed.pathname === "/api/v1/agents") return mockResponse(agentsBody());
      if (parsed.pathname === "/api/v1/articles") {
        const agentId = parsed.searchParams.get("agentId");
        const dateFrom = new Date(parsed.searchParams.get("dateFrom") ?? "");
        const hours = (Date.now() - dateFrom.getTime()) / 3_600_000;
        if (agentId === "a-mkt") {
          return mockResponse(articlesBody(hours < 48 ? [article("m1", "0.900", "Маркетинг")] : [article("m1", "0.900", "Маркетинг"), article("m2", "0.850", "Маркетинг"), article("m3", "0.700", "Маркетинг")]));
        }
        return mockResponse(articlesBody(hours < 48 ? [article("a1", "0.800", "ИИ")] : [article("a1", "0.800", "ИИ"), article("a2", "0.950", "ИИ"), article("a3", "0.600", "ИИ")]));
      }
      throw new Error(`unexpected ${parsed.pathname}`);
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
    const fetchMock = vi.fn<FetchFn>(async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === "/api/v1/auth/login") return mockResponse(loginBody());
      if (parsed.pathname === "/api/v1/agents") return mockResponse(agentsBody());
      if (parsed.pathname === "/api/v1/articles") {
        if (parsed.searchParams.has("dateFrom")) return mockResponse(articlesBody([]));
        const agentId = parsed.searchParams.get("agentId");
        return mockResponse(
          articlesBody(agentId === "a-mkt" ? [article("m-old", "0.700", "Маркетинг")] : [article("a-old", "0.900", "ИИ")]),
        );
      }
      throw new Error(`unexpected ${parsed.pathname}`);
    });
    const client = makeClient(fetchMock);
    const result = await client.getTopNews({ agents: ["маркетинг", "ИИ"], limit: 5, hours: 24 });
    expect(result.windowHours).toBe(72);
    expect(result.stale).toBe(true);
    expect(result.articles.map((a) => a.id)).toEqual(["a-old", "m-old"]);
  });
});

describe("401 handling", () => {
  it("refreshes the token and retries on 401", async () => {
    const calls: string[] = [];
    let articlesCalls = 0;
    const fetchMock = vi.fn<FetchFn>(async (url, init) => {
      const parsed = new URL(String(url));
      calls.push(`${init?.method ?? "GET"} ${parsed.pathname}`);
      if (parsed.pathname === "/api/v1/auth/login") return mockResponse(loginBody("access-1"), 200, "refresh_token=refresh-1; Path=/; HttpOnly");
      if (parsed.pathname === "/api/v1/auth/refresh") return mockResponse(loginBody("access-2"));
      if (parsed.pathname === "/api/v1/articles") {
        articlesCalls += 1;
        if (articlesCalls === 1) return mockResponse({ success: false, error: { message: "Unauthorized" } }, 401);
        return mockResponse(articlesBody([article("x1", "0.500", "Маркетинг")]));
      }
      throw new Error(`unexpected ${parsed.pathname}`);
    });
    const client = makeClient(fetchMock);
    const result = await client.listArticles({ limit: 5 });
    expect(result.articles).toHaveLength(1);
    expect(result.articles[0]?.id).toBe("x1");
    expect(calls).toContain("POST /api/v1/auth/refresh");
  });

  it("re-logs in and retries when refresh fails", async () => {
    const calls: string[] = [];
    let articlesCalls = 0;
    let loginCalls = 0;
    const fetchMock = vi.fn<FetchFn>(async (url, init) => {
      const parsed = new URL(String(url));
      calls.push(`${init?.method ?? "GET"} ${parsed.pathname}`);
      if (parsed.pathname === "/api/v1/auth/login") {
        loginCalls += 1;
        return mockResponse(loginBody(loginCalls === 1 ? "access-1" : "access-2"), 200, "refresh_token=refresh-1; Path=/; HttpOnly");
      }
      if (parsed.pathname === "/api/v1/auth/refresh") {
        return mockResponse({ success: false, error: { message: "Invalid refresh token" } }, 401);
      }
      if (parsed.pathname === "/api/v1/articles") {
        articlesCalls += 1;
        if (articlesCalls === 1) return mockResponse({ success: false, error: { message: "Unauthorized" } }, 401);
        return mockResponse(articlesBody([article("x2", "0.400", "ИИ")]));
      }
      throw new Error(`unexpected ${parsed.pathname}`);
    });
    const client = makeClient(fetchMock);
    const result = await client.listArticles({ limit: 5 });
    expect(result.articles).toHaveLength(1);
    expect(result.articles[0]?.id).toBe("x2");
    expect(loginCalls).toBe(2);
    expect(calls).toContain("POST /api/v1/auth/refresh");
  });
});
