# ==========================================
# Newsradar MCP — TypeScript build
# ==========================================
FROM node:22-alpine

WORKDIR /app

# Copy package files first for layer caching
COPY packages/mcp/package.json ./
RUN npm install

# Copy source code (invalidates cache when files change)
COPY packages/mcp ./

# Build TypeScript -> dist/
RUN npm run build

EXPOSE 3002

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${MCP_PORT:-3002}/health" || exit 1

# MCP_TRANSPORT=http is set in docker-compose.yml; index.js dispatches to the
# Streamable HTTP server on MCP_PORT (3002) in that case.
CMD ["node", "dist/index.js"]
