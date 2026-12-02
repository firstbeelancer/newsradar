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

## Auth

The server logs in to the NewsRadar API with `NEWSRADAR_EMAIL` /
`NEWSRADAR_PASSWORD` (env vars only — never hardcoded). Login returns a
JWT access token (7d TTL) and the workspace id; the refresh token arrives
as an httpOnly cookie and is used on 401, with re-login as fallback.
Tokens are never logged.

## Run locally (stdio, default)

```bash
cd packages/mcp
cp .env.example .env   # fill NEWSRADAR_EMAIL / NEWSRADAR_PASSWORD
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
        "NEWSRADAR_EMAIL": "you@example.com",
        "NEWSRADAR_PASSWORD": "…"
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
| `NEWSRADAR_EMAIL` | NewsRadar account email |
| `NEWSRADAR_PASSWORD` | NewsRadar account password |

Without them the compose deploy fails (`NEWSRADAR_EMAIL required`) and
the previous deployment keeps running — set the vars and redeploy.
The MCP HTTP port (3002) is internal until a domain is added for the
`mcp` service in Coolify.

## Tests

```bash
npm test   # vitest, mocked fetch — no live API needed
```
