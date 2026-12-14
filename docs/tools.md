# Tools

The tools the MCP server offers in each profile.

## Profiles

One image, two tool sets, selected by `ZAMMAD_PROFILE`:

- **`user`** — employee self-service: `zammad_create_ticket`, `zammad_list_tickets`, `zammad_get_ticket` (full conversation), `zammad_reply_ticket` (always public), `zammad_update_ticket` (title/state only), `zammad_download_attachment`, `zammad_search_knowledge_base`, `zammad_whoami`.
- **`technician`** — everything above plus `zammad_search_tickets` (Elasticsearch syntax), `zammad_open_tickets_overview` (all open tickets at a glance in a fixed form, `outputSchema`), internal notes + article-type control on replies (type `email` really sends mail), owner/priority/group on updates, ticket creation on behalf of customers (unknown emails auto-created via Zammad's `guess:` syntax), `zammad_list_users` / `zammad_manage_user` (explicit allowlist of profile/contact fields; roles, groups, organization memberships and passwords refused; email only on create), `zammad_list_organizations`, `zammad_manage_tags`, `zammad_list_reference_data`.

**No delete tools in the MCP server** — ticket and user deletion is permanent in Zammad. The embedded gateway has two delete tools for what has no history (a customer without tickets and a ticket's unsent shared draft); see [embedding.md](embedding.md).
