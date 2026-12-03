import { createServer, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { NewsRadarClient, NewsRadarError } from "./client.js";
import { registerTools } from "./tools.js";

/** Stateless Streamable HTTP. Each request uses its own workspace-bound client. */
export function createMcpHttpServer(allowedOrigin = process.env.MCP_ALLOWED_ORIGIN) {
  return createServer(async (req, res) => {
    if (req.url === "/health" && req.method === "GET") {
      sendJson(res, 200, { status: "ok" });
      return;
    }
    if (req.url !== "/mcp") {
      sendJson(res, 404, { error: "not_found" });
      return;
    }
    if (req.headers.origin !== undefined && req.headers.origin !== allowedOrigin) {
      sendJson(res, 403, { error: "invalid_origin" });
      return;
    }

    const token = /^Bearer (nr_mcp_[a-f0-9]{40})$/i.exec(req.headers.authorization ?? "")?.[1];
    if (!token) {
      unauthorized(res);
      return;
    }

    const client = new NewsRadarClient({ mcpToken: token });
    try {
      const { scopes } = await client.getAccess();
      if (req.method !== "POST") {
        res.setHeader("Allow", "POST");
        sendJson(res, 405, { error: "method_not_allowed" });
        return;
      }

      const mcp = new McpServer({ name: "newsradar-mcp", version: "3.2.0" });
      registerTools(mcp, client, scopes);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on("close", () => {
        void mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res);
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof NewsRadarError) {
        if (err.status === 401) return unauthorized(res);
        if (err.status === 403) return sendJson(res, 403, { error: "insufficient_scope" });
        if (err.status === 429) return sendJson(res, 429, { error: "rate_limited" });
      }
      sendJson(res, 502, { error: "newsradar_unavailable" });
    }
  });
}

export async function startHttpServer(): Promise<void> {
  const port = Number(process.env.MCP_PORT ?? "3002");
  const host = process.env.MCP_HOST ?? "127.0.0.1";
  const server = createMcpHttpServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      console.error(`[newsradar-mcp] HTTP server listening on ${host}:${port}`);
      resolve();
    });
  });
}

function unauthorized(res: ServerResponse): void {
  res.setHeader("WWW-Authenticate", 'Bearer realm="NewsRadar MCP"');
  sendJson(res, 401, { error: "invalid_token" });
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}
