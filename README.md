# mcp-server-zammad

A [Model Context Protocol](https://modelcontextprotocol.io) server for the [Zammad](https://docs.zammad.org/en/latest/api/intro.html) helpdesk. It lets Claude, or any other MCP-capable assistant, help employees raise and follow up on their own tickets, and help support staff search, answer, assign and tag tickets.

This is an independent, unofficial project. It is not developed, endorsed or supported by Zammad.

- **Every call as the real person.** Behind an authenticating gateway, each Zammad call runs as the person asking (Zammad's `From` header), so Zammad's own permissions apply: customers see only their tickets, and every reply and change is credited to the right person.
- **Two profiles.** `user` for employee self-service, `technician` for support staff.
- **Nothing is deleted** through the MCP server; ticket and user deletion is permanent in Zammad.

## What you can ask

The answers below are shortened. The people and tickets are made up.

**"My laptop won't connect to the VPN since this morning. Open a ticket."**
> Ticket #10482 *VPN does not connect since this morning* is created in the group IT Support.

Uses `zammad_create_ticket`.

**"What is the status of my ticket about the new monitor?"**
> Ticket #10391 is *pending*. Emil from IT replied yesterday: the monitor arrives on Thursday.

Uses `zammad_list_tickets` and `zammad_get_ticket`.

**"Which open tickets in the group Sales Support have had no answer for two days?"** *(technician)*
> 4 tickets, the oldest #10377 from Northwind Retail, opened 5 days ago.

Uses `zammad_search_tickets`.

**"How do the open tickets look today?"** *(technician)*
> 38 open tickets, 5 new today and 3 escalated. Most are in IT Support (21). The most pressing is #10377 from Northwind Retail, escalated since yesterday.

Uses `zammad_open_tickets_overview`.

**"Add an internal note to #10377 that we are waiting for the supplier, and assign it to Maria."** *(technician)*
> Internal note added to #10377, and Maria Holm is now the owner.

Uses `zammad_reply_ticket` and `zammad_update_ticket`.

**"How do I reset my password? Check the knowledge base."**
> The article *Reset your password* says: go to the login page, choose *Forgot password* and follow the link in the mail.

Uses `zammad_search_knowledge_base`.

## What it covers

| Profile | What the assistant can do |
|---|---|
| `user` | Create, list and read your own tickets, reply, change title or state, download attachments, search the knowledge base |
| `technician` | All of the above, plus searching all tickets, internal notes, owner, priority and group, tickets on behalf of customers, users and organizations, tags and reference data |

The tools in each profile are in [docs/tools.md](docs/tools.md).

## Quick start

Requires Node.js 22.19 or later, your Zammad address and an API token (it needs `admin.user` to act as each person). Build from source:

```bash
git clone https://github.com/borgels/mcp-server-zammad.git
cd mcp-server-zammad
npm ci
npm run build
# the stdio server is then: node dist/stdio.js
```

Claude Code:

```bash
claude mcp add zammad \
  --env ZAMMAD_BASE_URL=<https://helpdesk.example.com> --env ZAMMAD_API_TOKEN=<token> \
  --env ZAMMAD_PROFILE=user \
  -- node /path/to/mcp-server-zammad/dist/stdio.js
```

Claude Desktop (`claude_desktop_config.json`), or any client that starts stdio servers:

```json
{
  "mcpServers": {
    "zammad": {
      "command": "node",
      "args": ["/path/to/mcp-server-zammad/dist/stdio.js"],
      "env": {
        "ZAMMAD_BASE_URL": "<https://helpdesk.example.com>",
        "ZAMMAD_API_TOKEN": "<token>",
        "ZAMMAD_PROFILE": "user"
      }
    }
  }
}
```

stdio always runs as the token's user. Acting as each person needs the HTTP transport behind a gateway; see [docs/configuration.md](docs/configuration.md) and `.env.example`. Docker images: `ghcr.io/borgels/mcp-server-zammad`.

## Security in short

- With a gateway in front, every call runs as the forwarded person and Zammad's permissions for that person apply. Without one, every call runs as the token's user.
- The HTTP transport fails closed: without a trusted person or an explicit single-user setting, requests are refused.
- The token is sent only to your Zammad address and redacted from errors, logs and results.
- Ticket text is written by customers and colleagues; it is passed on as it is, so treat it as untrusted input, and it reaches the language model your client uses.

The security model is in [docs/security.md](docs/security.md). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Documentation

- [docs/tools.md](docs/tools.md): the tools in each profile.
- [docs/configuration.md](docs/configuration.md): identity, settings, the HTTP transport and development.
- [docs/security.md](docs/security.md): security model.
- [docs/embedding.md](docs/embedding.md): running the tools inside your own application (`./gateway`).
- [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The code is source-available under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE) (FSL-1.1-ALv2).

In plain words:

- **Allowed:** reading the code, running it, changing it, using it inside your own organisation (also commercially), using it for non-commercial education and research, and contributing changes back.
- **Not allowed:** making it, or something built from it, available to others as a commercial product or service that competes with it, for example a hosted service with the same functionality.
- **Becomes Apache-2.0:** each version is also licensed under the Apache License 2.0 from two years after it is released.
- **Earlier versions:** versions released before 0.5.0 were licensed under Apache-2.0 and remain so.

The terms in [LICENSE](LICENSE) are what apply; this summary does not replace them. See also [NOTICE](NOTICE).
