#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { NewsRadarClient } from "./client.js";
import { registerTools } from "./tools.js";

/**
 * NewsRadar MCP server — entry point.
 * Default transport is stdio (for local MCP clients). Set
 * MCP_TRANSPORT=http to run the Streamable HTTP server instead
 * (see src/http.ts, default port 3002, endpoint /mcp).
 */
async function main(): Promise<void> {
  if (process.env.MCP_TRANSPORT === "http") {
    const { startHttpServer } = await import("./http.js");
    await startHttpServer();
    return;
  }
  const client = new NewsRadarClient();
  const server = new McpServer({ name: "newsradar-mcp", version: "3.2.0" });
  registerTools(server, client);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[newsradar-mcp] stdio server running");
}

main().catch((err) => {
  console.error("[newsradar-mcp] fatal:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
