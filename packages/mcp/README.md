# NewsRadar MCP

MCP server for NewsRadar — lets an AI agent check the news without opening
the web UI. One agent = one topic (subject area: `cybersec`, `ai`,
`marketing`, `medical`, `design`).

Morning use case: *«топ-5 про маркетинг и ИИ»* → `get_top_news` resolves
the agent names, pulls the highest-scored articles of the last 24h
(72h fallback if the window is thin), and returns title, score, date,
source and link — ready to pick what goes to the tech audience and what
goes to the channel.

## Tools

| Tool | What it does |
|---|---|
| `list_agents` | Agents (topics) with article/source counts |
| `get_top_news` | Top-N by score across agents/topics, 24h window with 72h fallback |
| `list_articles` | Feed with filters (agent, date range, favorites, search, sort by date/score) |
| `search_news` | Full-text search (Russian morphology), optionally per agent |
| `get_article` | Full article + score breakdown |
| `favorite_article` | Mark an article as a keeper for publishing (30d / forever) |
| `collect_agent` | Trigger a fresh collection for an agent — **spends a collection run**, use only on explicit request |
| `get_dashboard` | Workspace totals, per-agent counts, last operations |

## Connect a remote agent

1. In NewsRadar, open **Настройки → MCP-доступ → Сгенерировать токен**.
2. In your agent's MCP settings, choose **Streamable HTTP** and enter
   `https://newsradar.tigerapps.pro/mcp`.
3. Paste the token in the Bearer token field. If your client takes custom
   headers, add `Authorization: Bearer <token>`.

New tokens grant read access to news in one workspace. The HTTP server
validates the token on every request and lists tools according to its scopes.
The favorite and collection tools require their corresponding write scopes.
Delete a token in Settings to revoke it immediately.

## Run locally (stdio, default)

```bash
cd packages/mcp
cp .env.example .env   # fill NEWSRADAR_MCP_TOKEN
npm install
npm run build
node --env-file=.env dist/index.js
```

Example MCP client config (Claude Code / any MCP client):

```json
{
  "mcpServers": {
    "newsradar": {
      "command": "node",
      "args": ["/absolute/path/to/newsradar/packages/mcp/dist/index.js"],
      "env": {
        "NEWSRADAR_API_URL": "https://newsradar.tigerapps.pro",
        "NEWSRADAR_MCP_TOKEN": "nr_mcp_…"
      }
    }
  }
}
```

## Run as HTTP (Coolify / remote)

```bash
MCP_TRANSPORT=http MCP_PORT=3002 npm start
# POST /mcp — Streamable HTTP endpoint (JSON responses, stateless)
# GET  /health — { "status": "ok" }
```

## Deploy (Coolify)

The `mcp` service in `docker-compose.yml` uses the internal API at
`http://api:3001`. The `web` service proxies `/mcp` on the main HTTPS domain
to internal port 3002. Agent credentials arrive in the request header.
Clients that send an `Origin` header must match `MCP_ALLOWED_ORIGIN`, which
defaults to `https://${DOMAIN}` in Compose.

## Tests

```bash
npm test   # vitest, mocked fetch — no live API needed
```
