import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { NewsRadarClient } from "./client.js";
import { registerTools } from "./tools.js";

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return undefined;
  return JSON.parse(text) as unknown;
}

/**
 * Streamable HTTP transport (stateless: one McpServer + transport per
 * request, shared NewsRadarClient for auth). Endpoints:
 *   GET  /health — { "status": "ok" }
 *   POST /mcp    — MCP Streamable HTTP endpoint (JSON responses)
 */
export async function startHttpServer(): Promise<void> {
  const port = Number(process.env.MCP_PORT ?? "3002");
  const client = new NewsRadarClient();
  const server = createServer(async (req, res) => {
    try {
      if (req.url === "/health" && req.method === "GET") {
        sendJson(res, 200, { status: "ok" });
        return;
      }
      if (req.url === "/mcp") {
        const body = req.method === "POST" ? await readJsonBody(req) : undefined;
        const mcp = new McpServer({ name: "newsradar-mcp", version: "3.2.0" });
        registerTools(mcp, client);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true,
        });
        res.on("close", () => {
          void mcp.close();
        });
        await mcp.connect(transport);
        await transport.handleRequest(req, res, body);
        return;
      }
      sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      console.error("[newsradar-mcp] http error:", err instanceof Error ? err.message : String(err));
      if (!res.headersSent) {
        sendJson(res, 500, { error: "internal_error" });
      }
    }
  });
  await new Promise<void>((resolve) => {
    server.listen(port, () => {
      console.error(`[newsradar-mcp] http server listening on :${port} (POST /mcp, GET /health)`);
      resolve();
    });
  });
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(data));
}
