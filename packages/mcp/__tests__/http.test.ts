import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMcpHttpServer } from "../src/http.js";

const firstToken = `nr_mcp_${"1".repeat(40)}`;
const secondToken = `nr_mcp_${"2".repeat(40)}`;
const allowedOrigin = "https://newsradar.example.test";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

describe("NewsRadar Streamable HTTP", () => {
  let api: Server;
  let mcp: Server;
  let endpoint: URL;
  let workspaces: Map<string, string>;

  beforeEach(async () => {
    workspaces = new Map([[firstToken, "workspace-one"], [secondToken, "workspace-two"]]);
    api = createServer((req, res) => {
      const workspace = workspaces.get(req.headers.authorization?.slice(7) ?? "");
      const url = new URL(req.url ?? "/", "http://localhost");
      res.setHeader("content-type", "application/json");
      if (!workspace) {
        res.writeHead(401).end(JSON.stringify({ success: false }));
      } else if (url.pathname === "/api/v1/workspaces/me") {
        res.end(JSON.stringify({ data: { id: workspace, scopes: ["news:read"] } }));
      } else if (url.pathname === "/api/v1/articles" && url.searchParams.get("workspaceId") === workspace) {
        res.end(JSON.stringify({ data: { data: [{ id: workspace, title: `News for ${workspace}` }] } }));
      } else {
        res.writeHead(403).end(JSON.stringify({ success: false }));
      }
    });
    vi.stubEnv("NEWSRADAR_API_URL", await listen(api));
    vi.stubEnv("NEWSRADAR_MCP_TOKEN", undefined);
    mcp = createMcpHttpServer(allowedOrigin);
    endpoint = new URL("/mcp", await listen(mcp));
  });

  afterEach(async () => {
    await Promise.all([close(mcp), close(api)]);
    vi.unstubAllEnvs();
  });

  it("rejects missing or unknown tokens and rejects a mismatched Origin", async () => {
    const missing = await fetch(endpoint, { method: "POST" });
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toMatch(/^Bearer /);
    const unknown = await fetch(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer nr_mcp_${"0".repeat(40)}` },
    });
    expect(unknown.status).toBe(401);
    const wrongOrigin = await fetch(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${firstToken}`, origin: "https://other.example.test" },
    });
    expect(wrongOrigin.status).toBe(403);
  });

  it("reads each token's workspace with the MCP SDK and checks token revocation on the next request", async () => {
    const clients = [firstToken, secondToken].map((token) => {
      const client = new Client({ name: "newsradar-test", version: "1" });
      const transport = new StreamableHTTPClientTransport(endpoint, {
        requestInit: { headers: { authorization: `Bearer ${token}`, origin: allowedOrigin } },
      });
      return { client, transport };
    });
    try {
      await Promise.all(clients.map(({ client, transport }) => client.connect(transport)));
      const { tools } = await clients[0].client.listTools();
      expect(tools.map(({ name }) => name)).toEqual([
        "list_agents", "get_top_news", "list_articles", "search_news", "get_article", "get_dashboard",
      ]);

      const results = await Promise.all(clients.map(({ client }) => client.callTool({ name: "list_articles", arguments: {} })));
      expect(JSON.stringify(results[0])).toContain("News for workspace-one");
      expect(JSON.stringify(results[0])).not.toContain("workspace-two");
      expect(JSON.stringify(results[1])).toContain("News for workspace-two");
      expect(JSON.stringify(results[1])).not.toContain("workspace-one");

      workspaces.delete(firstToken);
      await expect(clients[0].client.listTools()).rejects.toMatchObject({ code: 401 });
      await expect(clients[1].client.listTools()).resolves.toMatchObject({ tools: expect.any(Array) });
    } finally {
      await Promise.all(clients.map(({ client }) => client.close()));
    }
  });
});
