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

## Auth — token only

The server authenticates to the NewsRadar API with a single MCP access
token (`NEWSRADAR_MCP_TOKEN`, env var only — never hardcoded). Generate it
in the web UI: **Settings → MCP-доступ → «Сгенерировать токен»**, copy the
token and the endpoint, and paste them into the MCP client config.

There is no email/password login for MCP — no login, no refresh, no
re-login. If the token is missing, the server exits with a clear error
(`NEWSRADAR_MCP_TOKEN is required — generate it in Settings → MCP-доступ`);
if it is rejected (401), the client fails instead of retrying. The token
is bound to one workspace, which the client discovers via
`GET /api/v1/workspaces/me`. Tokens are never logged, can be copied again
anytime from Settings, and stop working immediately when deleted there.

## Run locally (stdio, default)

```bash
cd packages/mcp
cp .env.example .env   # fill NEWSRADAR_MCP_TOKEN
npm install
npm run build
npm start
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

The `mcp` service is part of `docker-compose.yml` (builds
`packages/mcp/Dockerfile`, talks to the API at `http://api:3001`).
Set these env vars in Coolify before / right after deploy:

| Variable | Value |
|---|---|
| `NEWSRADAR_MCP_TOKEN` | MCP token from Settings → MCP-доступ (`nr_mcp_…`) |

Without it the compose deploy fails (`NEWSRADAR_MCP_TOKEN required`) and
the previous deployment keeps running — set the var and redeploy.
The MCP HTTP port (3002) is internal until a domain is added for the
`mcp` service in Coolify.

## Tests

```bash
npm test   # vitest, mocked fetch — no live API needed
```
