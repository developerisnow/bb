# `bb-plugin-assistant-mentions`

A server-only [GetBB](https://github.com/get-bb/bb) plugin that lets humans and coding agents `@mention` configured external assistants inside GetBB threads, records durable mention claims in SQLite, and exposes a token-authenticated HTTP API for external relays and MCP bridges to read threads and post replies back without browser scraping.

## Architecture (C4 Container)

```mermaid
flowchart LR
  User["Human / Coding Agent\n(GetBB UI or Thread)"]
  Plugin["assistant-mentions\n(GetBB Server Plugin)"]
  DB[("Plugin SQLite\nclaims table")]
  Relay["External Relay / MCP\n(outside GetBB)"]
  Ext["External Assistant\n(any chat / webhook / bridge)"]

  User -- "@alias or composer chip" --> Plugin
  Plugin -- "INSERT OR IGNORE claim\n(with #msg=seq permalink)" --> DB
  Relay -- "GET /claims (x-bb-plugin-token)" --> Plugin
  Relay -- "Notification + permalink" --> Ext
  Ext -- "GET /thread + POST /reply" --> Relay
  Relay -- "POST /reply ([from:id])" --> Plugin
  Plugin -- "bb.sdk.threads.send +\nmark replied_at" --> User
```

## Features

- **Composer `@` autocomplete** via `bb.ui.registerMentionProvider` (no custom frontend bundle).
- **Dual capture:**
  - `thread.idle` — captures coding-agent outputs when a turn completes and anchors the permalink to `#msg=<seq>` when available.
  - `message.dispatch` (fail-open, always returns `{ action: "proceed" }`) — captures user messages and composer mention chips without ever blocking delivery.
- **Anti-loop protection:** ignores fenced code blocks, inline code spans, Markdown `>` blockquotes, `[no-ping]` / `[no-relay]`, and leading `[from:<assistant-id>]` self-echo headers.
- **Token-authenticated HTTP API** (`x-bb-plugin-token`): `GET /health`, `GET /assistants`, `GET /claims`, `GET /claim`, `GET /thread`, `POST /reply`.
- **CLI commands:** `bb assistant-mentions assistants`, `bb assistant-mentions list`, `bb assistant-mentions check <text>`.
- **Zero hardcoded deployment config:** defaults ship empty (`assistants: []`, `publicUrl: bb.server.experimental_appUrl ?? ""`, `mentionLabel: "External Assistants"`).

## Configuration (Separated from Plugin Code)

All deployment-specific names, handles, menu headings, and base URLs live in GetBB plugin settings — never in plugin source code.

| Setting | Type | Default | Purpose |
|---|---|---|---|
| `publicUrl` | `string` | `bb.server.experimental_appUrl ?? ""` | Base HTTPS URL for thread permalinks (e.g. `https://bb.example.com`). |
| `mentionLabel` | `string` | `"External Assistants"` | Section header in the composer `@` autocomplete menu. |
| `assistants` | `string` (JSON) | `"[]"` | JSON array (`0..50` entries) of `{ id, name, description, aliases[] }`. |

Example configuration via `bb` CLI (applied per deployment, outside this repo):

```bash
bb plugin config assistant-mentions set publicUrl "https://bb.example.com"
bb plugin config assistant-mentions set mentionLabel "External Assistants"
bb plugin config assistant-mentions set assistants '[
  {
    "id": "reviewer",
    "name": "External-Reviewer",
    "description": "External review assistant",
    "aliases": ["External-Reviewer", "Reviewer"]
  }
]'
bb plugin reload assistant-mentions
```

## HTTP API

All routes live under `/api/v1/plugins/assistant-mentions/http/*` and require header `x-bb-plugin-token: <token>`.

| Method & Path | Query / Body | Description |
|---|---|---|
| `GET /health` | — | Plugin version, `publicUrl`, configured assistant count, total claim count, `serverTime`. |
| `GET /assistants` | — | Active configured assistant registry. |
| `GET /claims` | `?since=<ISO>&recipient=<id>&limit=1..100` | Ordered durable claims (`repliedAt`, `replySeq`, `permalink`, `snippet`). |
| `GET /claim` | `?id=<clm_...>` | Fetch a single claim by ID. |
| `GET /thread` | `?id=<thr_...>&since=<seq\|ISO>&msg=<seq>&limit=1..50` | Read conversation timeline within a bounded character budget (`80 KB`), plus latest claims for the thread. |
| `POST /reply` | `{ threadId, assistant, text, claimId?, mode? }` | Send a reply prefixed with `[from:<assistant>]` and mark matching open claim(s) with `repliedAt` & `replySeq`. |

> **Note for external relays:** If your downstream channel uses idempotency keys (such as `client_message_id`) or text-equality readback, include the unique `claim.id` (for example via `?claim=<claimId>` on the permalink and/or using the delivery key as the idempotency key) so repeat mentions in the same thread never collide with earlier pings.

## Development & Testing

```bash
npm test
npm run typecheck
bb plugin build .
bb plugin reload assistant-mentions
```

## Rollback

- Temporarily disable without deleting settings or SQLite claims: `bb plugin disable assistant-mentions`
- Re-enable: `bb plugin enable assistant-mentions`
- Warning: `bb plugin remove assistant-mentions` deletes plugin settings and secrets. Back up `.bb` first before removing.

## License

MIT — see [LICENSE](./LICENSE).
