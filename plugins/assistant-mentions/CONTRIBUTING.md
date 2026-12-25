# Contributing to `assistant-mentions`

Thank you for helping improve `bb-plugin-assistant-mentions`.

## Upstream Workflow (`get-bb/bb`)

When contributing this plugin to [`get-bb/bb`](https://github.com/get-bb/bb):

1. **Follow `get-bb/bb`'s `CONTRIBUTING.md`:**
   - Open a feature issue on `get-bb/bb` first and align with maintainers on scope.
   - Obtain contributor approval in GetBB's `#contributors` Discord channel (`.github/APPROVED_CONTRIBUTORS`) before opening a pull request.
2. **Keep generic plugin code strictly separated from deployment config:**
   - Do **not** hardcode organization names, personal assistant names, instance URLs, relay addresses, internal hostnames, or secrets in plugin source, manifest, skills, tests, or docs.
   - All workspace-specific values live in GetBB plugin settings (`publicUrl`, `mentionLabel`, `assistants`) and the external relay's private configuration.
3. **Preserve safety invariants:**
   - `message.dispatch` hook must always fail-open (`return { action: "proceed" }`).
   - All HTTP routes require `{ auth: "token" }` (`x-bb-plugin-token`).
   - Echo-loop suppression (`[no-ping]`, `[no-relay]`, leading `[from:<id>]`, code/quote stripping) must stay covered by unit tests.

## Local Verification

```bash
npm run test
npm run typecheck
bb plugin build .
```

All tests and typechecks must pass with zero warnings and zero deployment-specific strings before proposing a PR.
