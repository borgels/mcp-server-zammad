# Security

Where the responsibility of the server ends and that of the gateway or host begins. Report vulnerabilities as described in [SECURITY.md](../SECURITY.md). How the token is kept out of results is described in [embedding.md](embedding.md).

## Security model

- The server calls Zammad with one configured API token. With `ZAMMAD_TRUST_FORWARDED_USER=true` each request is executed as the forwarded user via Zammad's `From` impersonation header, so Zammad's permissions for that user apply; otherwise every request runs as the token user.
- Authenticating end users and deciding who may use which identity belongs in an identity-aware proxy or gateway in front of this server. `MCP_HTTP_TOKEN` only authenticates that caller; the proxy must strip `X-MCP-User` from client traffic and set it itself.
- Tool access is not data access: the profile limits which tools exist, while the data a tool can reach is limited only by the Zammad permissions of the acting user.
- The HTTP server does not terminate TLS. Run it on a private network or behind a TLS-terminating proxy.
- Upstream redirects are never followed, so the token is only sent to `ZAMMAD_BASE_URL`.
