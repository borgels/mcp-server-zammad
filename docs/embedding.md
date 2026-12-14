# Embedding (`./gateway`)

## Gateway

`mcp-server-zammad/gateway` lets a host application run the tools in-process
instead of over MCP, in the same shape as `mcp-server-template`. One process
can run several gateway instances, for example one per tenant.

```ts
import { createZammadGateway, normalizeZammadBaseUrl, zammadToolCatalog } from 'mcp-server-zammad/gateway';

// Before storing an address a customer typed: throws GatewayConfigError, or returns https://<host>.
const baseUrl = normalizeZammadBaseUrl(input.address);

const gateway = createZammadGateway({
  apiToken: tenant.zammadToken,
  baseUrl,
  policy: { enableWrites: true, audit: record => log(record) },
});
const result = await gateway.callTool('list_tickets', { query: 'state.name:open' }, { caller: 'user-1' });
```

The module exports:

- `createZammadGateway({ apiToken, baseUrl, fetchImpl?, timeoutMs?, resolveHost?, policy? })`.
  `apiToken` is a Zammad personal access token (sent as
  `Authorization: Bearer`), `baseUrl` the customer's Zammad address
  (`https://company.zammad.com` or a self-hosted https address; the client adds
  `/api/v1`). Both are required and never read from the environment. The
  gateway reads no `ZAMMAD_*` variable at all: not `ZAMMAD_API_TOKEN`,
  `ZAMMAD_BASE_URL`, `ZAMMAD_PROFILE` (the gateway always has the technician
  tool set), `ZAMMAD_TRUST_FORWARDED_USER`/`ZAMMAD_ALLOW_TOKEN_USER`,
  `ZAMMAD_TIMEOUT_MS` (default 30 seconds), `ZAMMAD_DEFAULT_GROUP` (a ticket
  without a group goes to `Users`) or `ZAMMAD_AUDIT_LOG`.
- **Acting as a person (`actAs`).** A host that verified the person a call
  is made for passes `actAs: { email }` in the call context
  (`gateway.callTool(name, input, { caller, actAs })`, `src/act-as.ts`, the
  template's shared shape). Every **change** (the write tools) then first
  finds exactly one active Zammad user whose email is that address
  (`GET /api/v1/users/search` as the token's user, compared
  case-insensitively) and is sent with `From: <that user's id>`, Zammad's
  documented header for acting on behalf of another user
  ([API intro](https://docs.zammad.org/en/latest/api/intro.html)), so Zammad
  applies the person's own permissions and records them as the author (a
  reply, a note, a ticket, a state or tag change). The token's user needs
  `admin.user` for Zammad to accept `From`.
  - No such user, an inactive one, more than one, or a full page of search
    results (100, so a second user may be missing): nothing is sent, and the
    result is an error with `actAsRefused: 'no_user'`.
  - Zammad answering 401 to a request with `From` (the token's user lacks
    `admin.user`): `actAsRefused: 'not_permitted'`, not a refused token.
  - A malformed `actAs` (`null` included): `actAsRefused: 'invalid'`, before
    anything is sent.
  - A change is never made as the token's own user instead.
  - **Reads run as the token's own user**, with or without `actAs`: the host
    decides who may read what.
  - The server adds the email to no audit record, text or field of its own.
    Zammad's own data is passed on as it is.

  Without `actAs` every call runs as the token's own user, as before. The
  gateway never reads `X-MCP-User` or `ZAMMAD_TRUST_FORWARDED_USER`.
- `normalizeZammadBaseUrl(url)`: a pure check a host can run before it stores
  an address. It returns `https://<host>` (lower case, no trailing slash or
  dot) or throws `GatewayConfigError` with a message starting
  `Zammad address refused:` (`ADDRESS_REFUSED`) that never quotes the value.
  Refused: anything but `https://`, a user name or password, a port, a path,
  a query string or a fragment, an IP address, `localhost` and local or
  single-label names (`.local`, `.internal`, `.lan`, `.home.arpa`, ...).
- `gateway.tools` (the tools enabled on the instance) and
  `gateway.callTool(name, input, { caller, requestId, actAs })`. Names are accepted
  with or without the `zammad_` prefix. Input is validated with the tool's zod
  schema before anything is sent, and unknown fields are refused. The audit
  records of a call hold `caller` only as an HMAC pseudonym (a per-process
  key) and a request id of the server's own; the host's `requestId` is not
  written. An error is recorded as a fixed code (`http_<status>`, `timeout`
  or `error`), never as its message.
- `zammadGatewayTools`: the definitions (`name` without prefix, `title`,
  `description`, `riskLevel`, `enabledByDefault`, `inputSchema` as JSON
  Schema derived from the zod schema the call is validated with).
- `zammadToolCatalog`: the same tools, deeply frozen, with `upstream` (method
  and path template of every Zammad request the tool may make) and `broad`
  (no Zammad tool is broad).
- `GatewayConfigError`, `KEY_REFUSED`, `ADDRESS_REFUSED`,
  `PRIVATE_ADDRESS_REFUSED` and the types (`ZammadGatewayOptions`,
  `ZammadGateway`, `InstancePolicy`, `AuditSink`, `GatewayToolDefinition`,
  `GatewayToolCatalogEntry`, `GatewayUpstreamOperation`, `GatewayToolResult`,
  `GatewayCallContext` and the JSON types such as `GatewayJsonObject`).

| Tool | Risk | Default | Zammad requests (on `baseUrl`) |
|---|---|---|---|
| `search_capabilities` | read | on | none |
| `check_connection` | read | on | `GET /api/v1/users/me` |
| `list_tickets` | read | on | `GET /api/v1/tickets`, `GET /api/v1/tickets/search` |
| `search_tickets` | read | on | `GET /api/v1/tickets/search` |
| `open_tickets_overview` | read | on | `GET /api/v1/ticket_states`, `GET /api/v1/tickets/search`, `GET /api/v1/users/{userId}` |
| `get_ticket` | read | on | `GET /api/v1/tickets/{ticketId}`, `GET /api/v1/ticket_articles/by_ticket/{ticketId}` |
| `search_knowledge_base` | read | on | `GET /api/v1/search`, `GET /api/v1/knowledge_bases/{knowledgeBaseId}/answers/{answerId}` |
| `list_users` | read | on | `GET /api/v1/users`, `GET /api/v1/users/search`, `GET /api/v1/users/{userId}` |
| `list_organizations` | read | on | `GET /api/v1/organizations`, `GET /api/v1/organizations/search`, `GET /api/v1/organizations/{organizationId}` |
| `list_reference_data` | read | on | `GET /api/v1/groups`, `GET /api/v1/ticket_states`, `GET /api/v1/ticket_priorities` |
| `list_tags` | read | on | `GET /api/v1/tags` |
| `create_ticket` | write | off | `POST /api/v1/tickets` |
| `add_note` | write | off | `POST /api/v1/ticket_articles` (internal note) |
| `send_reply` | write | off | `GET /api/v1/tickets/{ticketId}`, `GET /api/v1/users/{userId}`, `POST /api/v1/ticket_articles` (email to the customer) |
| `update_ticket` | write | off | `PUT /api/v1/tickets/{ticketId}` |
| `add_tag` | write | off | `POST /api/v1/tags/add` |
| `remove_tag` | write | off | `DELETE /api/v1/tags/remove` |
| `manage_user` | write | off | `POST /api/v1/users`, `PUT /api/v1/users/{userId}` |
| `delete_customer` | destructive | off | `GET /api/v1/users/{userId}`, `GET /api/v1/ticket_customer`, `DELETE /api/v1/users/{userId}` |
| `delete_ticket_draft` | destructive | off | `GET /api/v1/tickets/{ticketId}/shared_draft`, `DELETE /api/v1/tickets/{ticketId}/shared_draft` |

`add_note` adds an internal note (the customer does not see it, no mail is
sent). `send_reply` makes Zammad **send a real email** to the ticket's
customer (the customer's email address, the ticket title as subject). The two delete tools read the record first and delete only what has no history; a field that is left out refuses. `delete_customer` deletes a user whose roles are exactly `Customer`, with `organization_id` null and `organization_ids` empty, `preferences.tickets_open` and `preferences.tickets_closed` both 0, and no open or closed ticket in `GET /ticket_customer`; Zammad itself then refuses with 422 a user that any other record refers to (`model_references_check` in `UsersController#destroy`: articles, chats and the like), which the tool reports as a refusal; it cannot be undone. `delete_ticket_draft` deletes a ticket's shared draft (`shared_draft_id` must be given). Both read again afterwards and answer `deleted: true` only when the record is gone (a 404, or `shared_draft_id` null), otherwise `deleted: 'unknown'`. Articles (notes and replies), tickets and organizations are never deleted: articles and tickets are history, and Zammad's REST API documents no way to prove an organization has no tickets. There is no attachment download in the gateway. Read tools
get a client that can only `GET`. Every write tool's `upstream` starts with
`GET /api/v1/users/search`, the lookup of the person in `actAs`. The MCP server's own tools
(`zammad_reply_ticket`, `zammad_manage_tags`, ...) are unchanged.

**Address and network.** Every connection goes only to public addresses:
the host name is resolved and every address must be public unicast
(private, loopback, link-local, carrier-grade NAT, unique local, metadata
and documentation ranges, and IPv4 embedded in IPv6 are refused). With the
built-in fetch the check runs in the connection's own lookup, so the address
checked is the address used (DNS rebinding is checked per connection). With
a host `fetchImpl` the name is checked before every request. A refusal
happens at the call, not at construction, as an error result
`Refused: the Zammad address points to a private or local network address.`
(`PRIVATE_ADDRESS_REFUSED`); a name that does not resolve gives
`Network error calling the Zammad API (GET) (ENOTFOUND).` Redirects are never
followed.

**Instance policy.** With `policy: { enableWrites, disabledTools, audit }`
the host decides the instance's policy: write tools run only with
`enableWrites: true`; disabled tools are left out of `tools` (and out of
`search_capabilities`) and refused when called; audit records go to `audit`
(none without it). `disabledTools` must name gateway tools. A sink that
throws on a start record refuses the call. Without `policy` the instance uses
the default policy (no writes, no disabled tools, no audit records). Every
call runs in a call scope of its own (AsyncLocalStorage), so a call made from
inside another instance's call never inherits its policy, sink, redactor or
caller. There is no process-wide registry of secrets.

**Results.** A successful result is a short English summary line, a blank
line and the data as compact JSON, exactly equal to `structuredContent`. The
data is redacted twice before it is serialised: credential-shaped text
(Authorization headers, Bearer, Basic and `Token token=` values, JSON Web
Tokens, credential assignments) and the value of credential-named fields are
masked, and the instance's token (exact, encoded, and any piece of 6
characters or more, in strings, keys and the string form of numbers) is
replaced by `‹redacted›`. An answer from Zammad that is not JSON is refused.

**Fixed form.** `open_tickets_overview` has an `outputSchema` in the catalog
and in `zammadGatewayTools` (JSON Schema, object root, no extra fields): its
`structuredContent` is checked against the form after redaction, and an
answer that does not fit is given as text only, behind
`OUTPUT_NOT_IN_FORM_NOTE`, without `structuredContent` and with
`isError: true` for the protocol only. The overview reads the open states
(`GET /ticket_states?expand=true`: state types new, open, pending reminder
and pending action), then the open tickets the token's user can see, 200 a
page, oldest first, up to 10 pages (2,000 tickets), and counts across every
page: `openTotal` (Zammad's `total_count` from 6.4, otherwise the tickets
read), `newToday` in `timeZone` (`period`), `pending`, `pendingReminderDue`,
`escalated` (`escalation_at` passed), `unassigned`, and counts by state type,
state, group and priority. `rows` are the most pressing tickets (escalated
first by escalation time, then the oldest), with the customer's first and
last name from `GET /users/{id}` and never an email. `complete` is false,
with `incompleteReason`, when there were more tickets than it reads
(`too_many_tickets`), Zammad returned a ticket that is not open
(`search_not_filtered`), or Zammad's count changed between pages
(`changed_while_reading`). A customer name that holds an email is `null`. A value Zammad did not give is `null`.

**Errors.** An error result carries our own English text, never Zammad's
response body or message, a redirect's `Location` or the configured address.
An HTTP failure starts with `Zammad API request failed with HTTP <status>`,
followed by our own hint (401, 403, 404, 422, 429) and the parsed
`retry-after` where there is one. Other errors start with
`Invalid input for <tool>:`, `Unsupported Zammad gateway tool.`,
`Zammad API responded with a redirect (HTTP <status>)`,
`Network error calling the Zammad API`, `Zammad API request timed out after`,
`Zammad answered with something that is not JSON`, `Refused: the Zammad
address points to a private or local network address.`, or a policy
refusal (`writes are disabled. ...`, `tool is disabled on this instance by
the embedding host: <tool>`).
When Zammad answered with an HTTP error, the error result also has
`failure: { httpStatus, requestId? }`: the status, and Zammad's request id
from a response header (`REQUEST_ID_HEADERS` in `src/errors.ts`; Zammad, a
Rails application, sends `X-Request-Id`) only when it is a hex id of 8 to 64
characters (one run of hex digits, or groups of four or more joined by single
hyphens, as in a UUID) and does not hold the shape of a personal number. A
host can count failures from it without reading their text. Never the
response body, Zammad's error code or message.

**Token admission and the sink check.** A gateway accepts only a token of
printable ASCII (0x21-0x7E) of at least 16 characters that shares no piece of
6 characters with a string literal in `src/` (`src/fixed-corpus.generated.ts`,
kept up to date by a test), with the fixed fallbacks (`src/fallbacks.ts`) or
with the tool list. A refused token throws `GatewayConfigError` at
construction (`options.apiToken: A credential was refused: ...`), before
anything is built or sent; the refusal holds no piece of the token, and every
error a gateway throws has no `cause` and a `stack` of only `name: message`.
As the very last step every output (the tool list, each result, each audit
record) is checked in its final form, and one that still holds a piece of the
token is replaced by a fixed fallback. Whether Zammad accepts the token is
only known at the first call (`check_connection`: HTTP 401).
