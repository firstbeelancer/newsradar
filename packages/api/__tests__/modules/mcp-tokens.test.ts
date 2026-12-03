/**
 * MCP tokens — service + auth middleware tests.
 *
 * The real DB is not available in unit tests, so `db/index.js` is mocked
 * with an in-memory token store. Crypto is real (except randomBytes, which
 * the shared setup mocks to deterministic 0xff bytes), so the
 * encrypt → decrypt round-trip in create/reveal is genuinely exercised.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import "../setup";

const mockDb = vi.hoisted(() => ({
  tokens: [] as Record<string, unknown>[],
  tokenRow: null as Record<string, unknown> | null,
  userRow: { id: "user-1", email: "owner@example.com" } as Record<string, unknown> | null,
  workspaceRow: {
    id: "ws-1",
    userId: "user-1",
    name: "Test workspace",
    plan: "free",
    periodEnd: null,
  } as Record<string, unknown> | null,
  deleteResult: [] as Record<string, unknown>[],
}));

vi.mock("../../src/db/index.js", () => ({
  db: {
    query: {
      mcpTokens: {
        findFirst: vi.fn(async () => mockDb.tokenRow),
        findMany: vi.fn(async () => [...mockDb.tokens]),
      },
      users: {
        findFirst: vi.fn(async () => mockDb.userRow),
      },
      workspaces: {
        findFirst: vi.fn(async () => mockDb.workspaceRow),
      },
    },
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        returning: async () => {
          const row = {
            id: "tok-1",
            ...values,
            lastUsedAt: null,
            revokedAt: null,
            createdAt: new Date("2026-12-03T00:00:00.000Z"),
            updatedAt: new Date("2026-12-03T00:00:00.000Z"),
          };
          mockDb.tokens.push(row);
          return [row];
        },
      }),
    }),
    update: () => ({
      set: () => ({ where: async () => [] }),
    }),
    delete: () => ({
      where: () => ({ returning: async () => mockDb.deleteResult }),
    }),
  },
}));

// Deterministic JWT verification for the authMiddleware JWT path
// (independent of the shared setup's jsonwebtoken mock).
vi.mock("../../src/lib/jwt.js", () => ({
  verifyAccessToken: () => ({ sub: "user-1", email: "owner@example.com" }),
  signAccessToken: () => "mock.jwt.token",
  signRefreshToken: () => "mock.refresh.token",
  verifyRefreshToken: () => ({ sub: "user-1" }),
}));

import { authMiddleware, authWithMcpScope } from "../../src/middleware/auth.js";
import { workspaceAuth } from "../../src/middleware/workspace-auth.js";
import {
  createMcpToken,
  deleteMcpToken,
  listMcpTokens,
  revealMcpToken,
} from "../../src/modules/mcp-tokens/service.js";

const USER_ID = "user-1";
const WORKSPACE_ID = "ws-1";
const readNewsAuth = authWithMcpScope("news:read");

function mockReq(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { headers: {}, query: {}, params: {}, body: {}, ...overrides };
}

beforeEach(() => {
  mockDb.tokens = [];
  mockDb.tokenRow = null;
  mockDb.userRow = { id: "user-1", email: "owner@example.com" };
  mockDb.workspaceRow = {
    id: "ws-1",
    userId: "user-1",
    name: "Test workspace",
    plan: "free",
    periodEnd: null,
  };
  mockDb.deleteResult = [];
  vi.clearAllMocks();
});

describe("mcp-tokens service", () => {
  it("creates a token with nr_mcp_ prefix and returns the plain value once", async () => {
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "MCP на сервере", null);
    expect(created.token.startsWith("nr_mcp_")).toBe(true);
    expect(created.token).toHaveLength(47); // "nr_mcp_" + 40 hex chars
    expect(created.tokenPrefix.startsWith("nr_mcp_")).toBe(true);
    expect(created.scopes).toEqual(["news:read"]);
    expect(created.expiresAt).toBeNull();
  });

  it("sets expiresAt from expiresInDays", async () => {
    const before = Date.now();
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "Временный", 30);
    expect(created.expiresAt).not.toBeNull();
    const diffDays = ((created.expiresAt as Date).getTime() - before) / 86_400_000;
    expect(diffDays).toBeGreaterThan(29.9);
    expect(diffDays).toBeLessThan(30.1);
  });

  it("lists tokens without ever exposing hash or encrypted value", async () => {
    await createMcpToken(USER_ID, WORKSPACE_ID, "Первый", null);
    const list = await listMcpTokens(WORKSPACE_ID);
    expect(list).toHaveLength(1);
    expect(list[0]).not.toHaveProperty("tokenHash");
    expect(list[0]).not.toHaveProperty("tokenEncrypted");
    expect(list[0]).not.toHaveProperty("token");
    expect(list[0]).toMatchObject({ name: "Первый", tokenPrefix: expect.stringContaining("nr_mcp_") });
  });

  it("reveals the same plain token again (decrypt round-trip)", async () => {
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "Копия", null);
    mockDb.tokenRow = mockDb.tokens[0] ?? null;
    const revealed = await revealMcpToken(WORKSPACE_ID, created.id);
    expect(revealed.token).toBe(created.token);
  });

  it("reveal throws 404 for an unknown token", async () => {
    mockDb.tokenRow = null;
    await expect(revealMcpToken(WORKSPACE_ID, "no-such-id")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("reveal throws 410 for an expired token", async () => {
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "Просроченный", null);
    mockDb.tokenRow = {
      ...mockDb.tokens[0],
      expiresAt: new Date(Date.now() - 1000),
    };
    await expect(revealMcpToken(WORKSPACE_ID, created.id)).rejects.toMatchObject({ statusCode: 410 });
  });

  it("deletes a token and returns { deleted: true }", async () => {
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "На удаление", null);
    mockDb.deleteResult = [{ id: created.id }];
    await expect(deleteMcpToken(WORKSPACE_ID, created.id)).resolves.toEqual({ deleted: true });
  });

  it("delete throws 404 for an unknown token", async () => {
    mockDb.deleteResult = [];
    await expect(deleteMcpToken(WORKSPACE_ID, "no-such-id")).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe("authMiddleware with MCP tokens", () => {
  it("accepts a valid MCP token: sets req.user + req.mcpToken, 200 path", async () => {
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "Валидный", null);
    mockDb.tokenRow = { ...mockDb.tokens[0], revokedAt: null, expiresAt: null };
    const req = mockReq({
      headers: { authorization: `Bearer ${created.token}` },
      query: { workspaceId: WORKSPACE_ID },
    });
    const next = vi.fn();
    await readNewsAuth(req as never, {} as never, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]?.length).toBe(0); // no error passed
    expect((req as Record<string, unknown>).user).toMatchObject({ sub: USER_ID, email: "owner@example.com" });
    expect((req as Record<string, unknown>).mcpToken).toMatchObject({
      workspaceId: WORKSPACE_ID,
      scopes: ["news:read"],
    });
  });

  it("rejects an expired MCP token with 401", async () => {
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "Просроченный", null);
    mockDb.tokenRow = { ...mockDb.tokens[0], revokedAt: null, expiresAt: new Date(Date.now() - 1000) };
    const req = mockReq({ headers: { authorization: `Bearer ${created.token}` } });
    const next = vi.fn();
    await readNewsAuth(req as never, {} as never, next);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ statusCode: 401 });
  });

  it("rejects a revoked MCP token with 401", async () => {
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "Отозванный", null);
    mockDb.tokenRow = { ...mockDb.tokens[0], revokedAt: new Date(), expiresAt: null };
    const req = mockReq({ headers: { authorization: `Bearer ${created.token}` } });
    const next = vi.fn();
    await readNewsAuth(req as never, {} as never, next);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ statusCode: 401 });
  });

  it("rejects a deleted/unknown MCP token with 401", async () => {
    mockDb.tokenRow = null;
    const req = mockReq({ headers: { authorization: "Bearer nr_mcp_0000000000000000000000000000000000000000" } });
    const next = vi.fn();
    await readNewsAuth(req as never, {} as never, next);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ statusCode: 401 });
  });

  it("rejects even a valid MCP token on JWT-only endpoints", async () => {
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "Только MCP", null);
    mockDb.tokenRow = mockDb.tokens[0] ?? null;
    const req = mockReq({ headers: { authorization: `Bearer ${created.token}` } });
    const next = vi.fn();
    await authMiddleware(req as never, {} as never, next);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ statusCode: 401 });
  });

  it("blocks another workspace before a news route can handle the request", async () => {
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "Чужое пространство", null);
    mockDb.tokenRow = mockDb.tokens[0] ?? null;
    const req = mockReq({
      headers: { authorization: `Bearer ${created.token}` },
      query: { workspaceId: "another-workspace" },
    });
    const next = vi.fn();
    await readNewsAuth(req as never, {} as never, next);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ statusCode: 403 });
  });

  it("keeps JWT auth working (mocked verify in setup)", async () => {
    const req = mockReq({ headers: { authorization: "Bearer some.jwt.token" } });
    const next = vi.fn();
    await authMiddleware(req as never, {} as never, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]?.length).toBe(0);
    expect((req as Record<string, unknown>).user).toBeDefined();
  });

  it("returns 401 when no Authorization header is present", async () => {
    const req = mockReq();
    const next = vi.fn();
    await authMiddleware(req as never, {} as never, next);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ statusCode: 401 });
  });
});

describe("workspaceAuth with MCP tokens", () => {
  it("returns 403 when the token's workspace differs from the requested one", async () => {
    const req = mockReq({
      query: { workspaceId: "ws-other" },
      user: { sub: USER_ID },
      mcpToken: { id: "tok-1", workspaceId: WORKSPACE_ID, scopes: ["news:read"] },
    });
    const next = vi.fn();
    await workspaceAuth(req as never, {} as never, next);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ statusCode: 403 });
  });

  it("passes when the token's workspace matches the requested one", async () => {
    const req = mockReq({
      query: { workspaceId: WORKSPACE_ID },
      user: { sub: USER_ID },
      mcpToken: { id: "tok-1", workspaceId: WORKSPACE_ID, scopes: ["news:read"] },
    });
    const next = vi.fn();
    await workspaceAuth(req as never, {} as never, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]?.length).toBe(0);
  });
});

describe("MCP write scopes", () => {
  const collectAuth = authWithMcpScope("news:collect");

  it("returns 403 when the MCP token lacks the required scope", async () => {
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "Только чтение", null);
    mockDb.tokenRow = mockDb.tokens[0] ?? null;
    const req = mockReq({
      headers: { authorization: `Bearer ${created.token}` },
      query: { workspaceId: WORKSPACE_ID },
    });
    const next = vi.fn();
    await collectAuth(req as never, {} as never, next);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ statusCode: 403 });
  });

  it("passes when an existing MCP token has the required scope", async () => {
    const created = await createMcpToken(USER_ID, WORKSPACE_ID, "Сбор", null);
    mockDb.tokenRow = { ...mockDb.tokens[0], scopes: ["news:read", "news:collect"] };
    const req = mockReq({
      headers: { authorization: `Bearer ${created.token}` },
      query: { workspaceId: WORKSPACE_ID },
    });
    const next = vi.fn();
    await collectAuth(req as never, {} as never, next);
    expect(next.mock.calls[0]?.length).toBe(0);
  });

  it("continues accepting JWTs for web UI requests", async () => {
    const req = mockReq({ headers: { authorization: "Bearer some.jwt.token" } });
    const next = vi.fn();
    await collectAuth(req as never, {} as never, next);
    expect(next.mock.calls[0]?.length).toBe(0);
  });
});
