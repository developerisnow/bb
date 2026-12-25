# `bb-plugin-assistant-mentions`

A server-only [GetBB](https://github.com/get-bb/bb) plugin that lets humans and coding agents `@mention` configured external assistants inside GetBB threads, records durable mention claims in SQLite, and exposes a token-authenticated HTTP API so external bridges, bots, or MCP assistants can read the thread and reply back without browser scraping or echo loops.

## Architecture

```mermaid
flowchart LR
  User["Human / Coding Agent\n(GetBB UI or Thread)"]
  Plugin["assistant-mentions\n(GetBB Server Plugin)"]
  DB[("Plugin SQLite\nclaims table")]
  Bridge["External Bridge / Relay\n(outside GetBB)"]
  Ext["External Assistant\n(LLM / webhook / chat / MCP)"]

  User -- "@alias or composer chip" --> Plugin
  Plugin -- "INSERT OR IGNORE claim\n(with #msg=seq permalink)" --> DB
  Bridge -- "GET /claims (x-bb-plugin-token)" --> Plugin
  Bridge -- "Notification + thread context" --> Ext
  Ext -- "Reply text" --> Bridge
  Bridge -- "POST /reply (with replyHeader)" --> Plugin
  Plugin -- "bb.sdk.threads.send +\nmark replied_at" --> User
```

## 5-Minute Setup

1. **Install the plugin** from this directory into your running GetBB server:

   ```bash
   bb plugin install ./plugins/assistant-mentions --yes
   ```

2. **Configure your external assistant(s)** (defaults ship empty — zero hardcoded deployment settings):

   ```bash
   bb plugin config assistant-mentions set publicUrl "https://bb.example.com"
   bb plugin config assistant-mentions set mentionLabel "External Assistants"
   bb plugin config assistant-mentions set assistants '[
     {
       "id": "reviewer",
       "name": "External-Reviewer",
       "description": "External review assistant",
       "aliases": ["External-Reviewer", "Reviewer"],
       "replyHeader": "[From: Reviewer]"
     }
   ]'
   bb plugin reload assistant-mentions
   ```

3. **Print the plugin HTTP token** and check health:

   ```bash
   TOKEN="$(bb plugin token assistant-mentions)"
   curl -fsS -H "x-bb-plugin-token: $TOKEN" \
     http://127.0.0.1:38886/api/v1/plugins/assistant-mentions/http/health
   ```

4. **Mention `@External-Reviewer`** in any GetBB thread (from the composer `@` menu or in a coding agent's reply), then poll claims and post a reply:

   ```bash
   curl -fsS -H "x-bb-plugin-token: $TOKEN" \
     "http://127.0.0.1:38886/api/v1/plugins/assistant-mentions/http/claims?recipient=reviewer"

   curl -fsS -X POST \
     -H "x-bb-plugin-token: $TOKEN" \
     -H "content-type: application/json" \
     -d '{"threadId":"thr_...","assistant":"reviewer","claimId":"clm_...","text":"Reviewed — looks good."}' \
     http://127.0.0.1:38886/api/v1/plugins/assistant-mentions/http/reply
   ```

## Features

- **Composer `@` autocomplete** via `bb.ui.registerMentionProvider` (zero frontend bundle or GetBB core changes).
- **Dual capture:**
  - `thread.idle` — captures coding-agent outputs when a turn finishes and anchors permalinks to `#msg=<seq>` when available.
  - `message.dispatch` (fail-open, always returns `{ action: "proceed" }`) — captures human messages and composer mention chips without ever blocking delivery.
- **Anti-loop protection:** ignores fenced code blocks, inline code spans, Markdown `>` blockquotes, `[no-ping]` / `[no-relay]`, and leading self-echo author headers (`[from:<assistant-id>]`, `[reply:<id>]`, `[by:<id>]`, localized `[от <name/alias>]`, or each assistant's configured `replyHeader`). Mentioning a *different* assistant inside a reply still triggers handoff cleanly.
- **Durable SQLite claims queue:** deduplicated with `INSERT OR IGNORE`, tracks `repliedAt` and `replySeq`.
- **Token-authenticated HTTP API** (`x-bb-plugin-token`): `GET /health`, `GET /assistants`, `GET /claims`, `GET /claim`, `GET /thread`, `POST /reply`.
- **CLI commands:** `bb assistant-mentions assistants`, `bb assistant-mentions list`, `bb assistant-mentions check <text>`.

## Settings

| Setting | Type | Default | Purpose |
|---|---|---|---|
| `publicUrl` | `string` | `bb.server.experimental_appUrl ?? ""` | Base URL for thread permalinks (e.g. `https://bb.example.com`). |
| `mentionLabel` | `string` | `"External Assistants"` | Section header in the composer `@` autocomplete menu (reload plugin after changing). |
| `assistants` | `string` (JSON) | `"[]"` | JSON array (`0..50` entries) of `{ id, name, description, aliases[], replyHeader? }`. |

## HTTP API

All routes live under `/api/v1/plugins/assistant-mentions/http/*` and require `x-bb-plugin-token: <token>`.

| Method & Path | Query / Body | Description |
|---|---|---|
| `GET /health` | — | Plugin version, `publicUrl`, configured assistant count, total claim count, `serverTime`. |
| `GET /assistants` | — | Active configured assistant registry. |
| `GET /claims` | `?since=<ISO>&recipient=<id>&limit=1..100` | Ordered durable claims (`repliedAt`, `replySeq`, `permalink`, `snippet`). |
| `GET /claim` | `?id=<clm_...>` | Fetch a single claim by ID. |
| `GET /thread` | `?id=<thr_...>&since=<seq\|ISO>&msg=<seq>&limit=1..50` | Read conversation timeline within an `80 KB` character budget, plus latest claims for the thread. |
| `POST /reply` | `{ threadId, assistant, text, claimId?, mode? }` | Post a reply prefixed with the assistant's `replyHeader` (default `[from:<assistant>]`) and mark matching open claim(s) with `repliedAt` & `replySeq`. |

> **Idempotency tip for external bridges:** If your downstream channel deduplicates by text or `client_message_id`, include the unique `claim.id` (e.g. `?claim=<claimId>` on the permalink or using `claim.id` as the idempotency key) so repeated mentions in the same thread never collide.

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
- Warning: `bb plugin remove assistant-mentions` deletes plugin settings and secrets. Back up `.bb` before removing.

## License

MIT — see [LICENSE](./LICENSE).
