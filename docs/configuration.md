# Configuration

Whose identity a call runs with, the settings, the HTTP transport and running from source.

## Identity

The HTTP transport reads `X-MCP-User` (set by your gateway from a verified token) and binds it per request when `ZAMMAD_TRUST_FORWARDED_USER=true`. The API token needs `admin.user` for impersonation.

The HTTP transport fails closed:

- With `ZAMMAD_TRUST_FORWARDED_USER=true`, `MCP_HTTP_TOKEN` must be set (the server refuses to start otherwise), and every request without a valid `X-MCP-User` is rejected with 401.
- With the trust flag off, requests are rejected unless `ZAMMAD_ALLOW_TOKEN_USER=true` is set explicitly, in which case every request runs as the API token user (single-user / trusted-network deployments only).
- stdio always runs as the token user.

## Settings

See `.env.example`. Required: `ZAMMAD_BASE_URL`, `ZAMMAD_API_TOKEN` (sent as `Authorization: Bearer`).
Numeric settings such as `ZAMMAD_TIMEOUT_MS` must be plain integers; an invalid value stops the server at startup.

### HTTP transport

| Variable | Default | Meaning |
|---|---|---|
| `MCP_HTTP_HOST` / `HOST` | `127.0.0.1` | Bind address. |
| `PORT` | `3000` | Listen port. |
| `MCP_HTTP_TOKEN` | – | Bearer token required on `/mcp`. At least 32 printable ASCII characters, e.g. `openssl rand -hex 32`. Required for any non-loopback bind, with `MCP_ALLOW_ANY_ORIGIN=true`, and with `ZAMMAD_TRUST_FORWARDED_USER=true`. |
| `MCP_HTTP_ALLOW_UNAUTHENTICATED` | `false` | Serve a non-loopback bind without a token (only when access is restricted by other means). Does not lift the token requirement of `ZAMMAD_TRUST_FORWARDED_USER`. |
| `MCP_ALLOWED_ORIGINS` | localhost origins | Comma-separated exact `Origin` values allowed. Requests without `Origin` (server-to-server) are allowed. |
| `MCP_ALLOW_ANY_ORIGIN` | `false` | Allow every origin (requires `MCP_HTTP_TOKEN`). |
| `MCP_ALLOWED_HOSTS` | – | Comma-separated host names accepted in the `Host` header. Without it, a loopback bind only accepts localhost names and no check is done on other binds. |
| `MCP_MAX_BODY_BYTES` | `10485760` | Maximum request body. |
| `MCP_AUTH_FAILURE_LIMIT` | `20` | Failed authentication attempts per client address and window before further failures get 429; `0` disables. Valid tokens are never throttled. |
| `MCP_AUTH_FAILURE_WINDOW_MS` | `60000` | Window for the limit above. |

`GET /healthz` answers `{"status":"ok"}` without authentication. The server shuts down gracefully on SIGTERM/SIGINT.

## Development

```bash
npm install
npm run dev          # stdio
npm run dev:http     # streamable HTTP on :3000/mcp (stateless)
npm test
```

Docker images: `ghcr.io/borgels/mcp-server-zammad` (published on push to `main`).
