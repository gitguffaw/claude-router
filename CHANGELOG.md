# Changelog

All notable changes to Claude Router are documented here.

## Unreleased

## [2.5.3] — 2026-12-03

### Fixed

- `ultrareview` no longer passes Claude flags through its target. The companion appended any target string to `claude ultrareview`, and unknown options became targets, so an MCP call such as `claude_router_ultrareview {target: "--post"}` could post findings to a PR, trust the workspace, or request permission bypass without `--allow-dangerous`. A target must now be a PR number or base branch (not starting with `-`), `--timeout` must be whole minutes, and extra targets are rejected before Claude starts.
- `ultrareview` now exits non-zero when `claude ultrareview` fails, like the other managed modes. MCP callers already saw the failed status.
- Job records, the job index, and context packs no longer store API keys or bearer tokens. Only job logs were redacted before, so a key in a prompt, a flag value such as `--system-prompt`, Claude's output, an object key in structured output, or a file name in the recorded git status was kept verbatim in the owner-only state files. A running job's own file keeps its raw request until the job finishes, because the background worker launches Claude from it; the index never stores the raw request. Live output to the caller is unchanged.
- Secret redaction no longer masks words that merely contain `sk-`, such as `risk-assessment-notes`, and Anthropic keys stay `sk-ant-REDACTED` instead of being masked a second time to `sk-REDACTED`.
- A job run in a folder whose name looks like a key now finishes normally. Redaction used to rewrite the job's workspace path, so the job reported success while its real record stayed `queued` with the raw request in it. The job's workspace and log paths are now stored as-is.
- A queued job whose job file went missing or corrupt is now failed with a clear message, instead of rebuilt from the index and run with the masked prompt. This includes jobs queued before upgrading.
- Claude Code now starts the plugin's MCP server. The server is declared in `.claude-plugin/plugin.json` with `${CLAUDE_PLUGIN_ROOT}` paths, because Claude Code resolved the relative paths in `.mcp.json` against the session's working directory and the server exited with "Connection closed". `.mcp.json` is unchanged and stays relative for Codex, which resolves it against the plugin root and does not expand `${CLAUDE_PLUGIN_ROOT}`.

## [2.5.2] — 2026-09-22

### Changed

- Host-facing setup, status, result, and MCP tool output now returns whether Claude is ready plus the task result. MCP servers that did not connect, launch arguments, and session plumbing stay in the on-disk job record (`--json` on the companion) and are not sent back to the calling model. Managed print runs use Claude's stream format internally so an authentication failure in the startup event is still included, by server name. A managed failure still returns that host view, with `failureKind` when the run itself failed.

## [2.5.1] — 2026-09-13

### Fixed

- Timeout kills of managed print jobs now attach a discovered Claude session id when stdout JSON is missing, distinguish `killed-in-progress` from a hard-empty timeout, and include job log, session path, and a `claude --resume` pointer instead of reporting “no output.” Docs clarify that the 30-minute default is the managed bound and that `180000` ms is only for short smoke tests.
- Managed print argv now ends native flags with `--` before the prompt, so variadic Claude flags such as `--add-dir` cannot swallow the prompt.
- Print-mode JSON with `is_error` or “Not logged in / Please run /login” is `failed` with `failureKind` `claude-error` or `auth-failed`, not a successful model result.
- Foreground companion now exits 1 when the stored job is `failed`, `cancelled`, `interrupted`, or `blocked`. `status` / `result` / `cancel` stay 0 on a successful control call.
- Plugin MCP `tool_timeout_sec` is 2100 (35 minutes) so the host does not kill a 30-minute managed job at 15 minutes.

## [2.5.0] — 2026-09-02

### Changed

- Routed native Claude flags now parse and emit from one catalog (router-owned controls plus live `claude --help`, with a parse seed when help is down). The camelCase control bag and per-flag `append*` list are gone.
- MCP tools/call forwards one JSON request on companion stdin (`--json-request`) instead of rebuilding companion argv. Dash-leading prompts, empty `--tools`, and relative `cwd` stay data at that JSON boundary.

## [2.4.0] — 2026-08-14

### Added

- Added auth-aware lean profiles: `--lean` auto-detects the active path, `--lean=oauth` uses Claude `--safe-mode`, and `--lean=api` uses `--bare`, with minimal core prompts and route-appropriate tool defaults that explicit controls can override.
- Added a capability guide with managed-mode boundaries, live discovery semantics, lean authentication behavior, job lifecycle examples, and guarded raw-access examples.

### Changed

- Rebuilt the model catalog from installed `claude --help` on every call. Models are no longer padded with curated fallbacks, effort and permission choices are live, and the catalog now exposes all discovered CLI fields plus its `documented-examples` completeness limit.
- Added live Claude fields to managed CLI parsing and MCP schemas so newly installed native flags can route without a Claude Router release; model and effort values are opaque pass-through strings.
- Removed stale static catalog mode and model capability filtering, both of which could silently omit new models or misstate changing capabilities.
- Hardened raw passthrough so live-but-unclassified future commands require explicit mutation consent instead of defaulting to safe.

### Fixed

- Made `status --wait` reconcile the tracked worker and foreground companion on every polling cycle, so an inactive execution owner transitions atomically to `failed` / `stale-process` with `waitTimedOut: false` instead of remaining falsely `running` until the deadline.

## [2.3.1] — 2026-07-11

### Fixed

- Fixed a race where a concurrent status call could mark an exited foreground Claude child stale before the companion committed its result, discarding a successful job as failed; stale-marking now skips jobs whose supervising companion is still alive and re-verifies process identity under the state lock.
- Stopped job retention from pruning queued, running, or cancelling jobs; only terminal records count against the 50-job cap, so long-running jobs can no longer lose their index entry, job file, and log mid-flight.
- Serialized stale state-lock recovery through a reaper sidecar lock and added commit-time lock-ownership verification with bounded retries, closing an ABA race that could let two processes write state concurrently.
- Replaced the MCP server's synchronous untimed dispatch with async concurrent dispatch (16-slot FIFO limit, 20MB output cap, 35-minute outer deadline via `CLAUDE_ROUTER_MCP_OUTER_TIMEOUT_MS`), so one slow tool call no longer blocks status and cancel for the whole server; in-flight companions are swept on shutdown.
- Quarantined corrupt state and job files as `.corrupt-<timestamp>` and rebuilt the index from readable job files instead of silently resetting to empty state and permanently baking in the loss on the next save.
- Classified raw top-level `rm`, `stop`, and `respawn` as mutating so destructive session commands require `--allow-mutating` consent.
- Settled managed child processes on stdio close with a bounded drain instead of process exit, preventing truncated JSON results from successful jobs while keeping no-timeout callers from hanging on inherited pipes.
- Required an explicit `--raw-arg-string` marker for slash-command argument retokenization so flag-like text in a direct single-argument prompt can no longer become live options.
- Verified the whole POSIX process group during cancellation and escalate until it is empty, so SIGTERM-trapping descendants can no longer survive a job reported as cancelled; escalation halts if the leader pid is detected as reused.
- Made job log writes non-throwing so a full disk or deleted log directory cannot crash the supervising companion and orphan its Claude child.
- Resolved MCP `cwd` once at the server boundary, fixing relative paths that were resolved twice into `repo/repo`.
- Declared process timers before the spawn-tracking path, fixing a temporal-dead-zone error that left the process promise unsettled forever when tracking failed after a fast child exit.
- Hardened process timeouts against Node's 32-bit `setTimeout` clamp, JSON-RPC parse errors now include `id: null`, and spawn failures report the underlying error instead of `exit null`.

## [2.3.0] — 2026-07-11

### Added

- Workspace state lock (`state.lock`) serializing all state mutations across concurrent companion and MCP processes, with stale-lock recovery keyed to holder process identity and env-tunable timeouts (`CLAUDE_ROUTER_STATE_LOCK_TIMEOUT_MS`, `CLAUDE_ROUTER_STATE_LOCK_STALE_MS`).
- Atomic conditional job transitions (`transitionJob`) that write the job index and per-job file together under the state lock.
- Process identity records (PID plus start time) with fail-closed PID-reuse verification for tracked jobs and lock holders.
- Cancel ownership protocol: cancellation atomically claims a job before any kill, releases ownership when a kill fails, and finalizes idempotently whether the runner or the canceller observes child exit first.
- Foreground jobs now track the Claude child process identity separately from the companion wrapper, so `cancel` terminates the Claude process tree rather than the wrapper.
- Graceful process-tree termination with SIGTERM to SIGKILL escalation and post-kill verification; active jobs whose recorded process is gone are marked failed as stale.
- MCP tool input validation returning JSON-RPC `-32602` invalid-params errors; read-only routed commands no longer advertise write-capable controls in their MCP schemas.

### Fixed

- Preserved explicit `--tools ""` (disable all built-in tools) through raw-string tokenization, routing, and MCP flag plumbing.
- Treated `--tmux` as a bare boolean flag so inline `--tmux=classic` no longer consumes the following token.

## [2.2.4] — 2026-07-09

### Fixed

- Centralized routed command and control metadata so companion CLI parsing, MCP tool schemas, and command-surface validation no longer duplicate the same flag lists.
- Scoped MCP input schemas by command type so setup, raw, status, result, cancel, models, and ultrareview no longer advertise routed controls they ignore.
- Preserved raw Claude passthrough flags that resemble routed controls, such as `--resume` and `--allowed-tools`, instead of consuming them before `--`.
- Rejected unsupported routed `--timeout`, `--base`, and `--scope` usage clearly instead of silently treating them as ineffective routed controls.
- Preserved numeric `0` timeout values for raw and status wait paths while continuing to reject invalid negative or non-numeric timeouts.
- Hardened MCP JSON-RPC tests to handle newline-delimited responses split across stdout chunks.

## [2.2.3] — 2026-07-02

### Fixed

- Fixed background cancellation so the worker process group also owns the live Claude child process, preventing detached Claude children from surviving after `cancel`.
- Added a default bounded timeout for managed routed Claude print jobs, plus `--timeout-ms` / `timeout_ms` override support.
- Made `cancel` fail closed when hard-kill verification still sees the process alive instead of falsely marking the job `cancelled`.
- Updated the model catalog and docs for current Claude permission modes: `default`, `acceptEdits`, `auto`, `plan`, `dontAsk`, and `bypassPermissions`.
- Clarified that `--long-context` and `--ultrathink` are Claude Router convenience controls, not native Claude CLI flags.

## [2.2.2] — 2026-07-02

### Fixed

- Added PID identity records with process start time for background jobs so cancellation does not signal a reused PID.
- Added stale active-job detection during `status` and `result`, marking unverifiable/stale process records failed instead of leaving them running forever.
- Added SIGTERM-to-SIGKILL process-group escalation primitives with bounded polling for background job cancellation and process cleanup.

## [2.2.1] — 2026-07-02

### Fixed

- Hardened raw Claude CLI guardrails so global flags, literal `help` arguments, `--help=false`, and `--dry-run=false` cannot hide mutating commands.
- Blocked routed dangerous permission bypasses through `--permission-mode bypassPermissions` and `--allow-dangerously-skip-permissions` unless `--allow-dangerous` is explicitly supplied.
- Preserved repeated routed values and inline values containing `=`, including tool allowlists and prompt/system-prompt controls.
- Required `cancel` to target an active job and made state/job writes atomic to avoid partial JSON reads during background job races.

## [2.2.0] — 2026-07-02

### Added

- Claude Code plugin marketplace metadata and plugin manifest for installing Claude Router directly into Claude Code.
- `/claude-router:*` command palette files for setup, version, models, surface, help, analyze, plan, exec, review, adversarial-review, ultrareview, status, result, cancel, raw, and cli.
- `adversarial-review` routed mode for read-only challenge reviews of approach, assumptions, and design tradeoffs.

## [2.1.1] — 2026-07-02

### Added

- Live model selector discovery from installed `claude --help`, including new aliases such as `fable` and full names such as `claude-fable-5` when the local Claude CLI advertises them.
- `claude_router_version` MCP tool and companion `version` / `-v` / `--version` command reporting both Claude Router and Claude CLI versions.
- Router-aware `help` / `-h` / `--help` output with command summaries, model controls, and examples.

### Changed

- `claude_router_models` now returns `discovery` and `models` sections in addition to curated tiers, effort levels, modifiers, permission modes, and presets.

## [2.1.0] — 2026-07-01

### Added

- `claude_router_models` MCP tool and `models` companion mode for discovering available Claude model tiers, effort levels, modifiers, permission modes, and presets.
- Optional `capability` filter parameter (long_context, ultrathink, chrome) to narrow the catalog to tiers supporting a specific capability. Unknown values are rejected.
- Permission modes exposed in the catalog: default (interactive approval), plan (read-only), bypassPermissions (requires `--allow-dangerous`).
- Presets section in the catalog (`--best` resolves to opus).
- `models-output.schema.json` for validating catalog output.
- `renderModelCatalog()` renderer producing markdown tables for the companion CLI.
- 18 new tests covering catalog structure, capability filtering, schema validation, MCP tool integration, rendering, and permission mode guards (63 total).
- Model Catalog Language section in CONTEXT.md defining terms: Model Catalog, Model Tier, Effort Level, Modifier, Permission Mode, Capability Filter, Preset.
- Model Catalog Reference section in README.md with permission modes table, capability filtering docs, and catalog section descriptions.
- Model Catalog Output section in AGY SKILL.md with permission modes table and capability filter docs.
- Expanded `claude_router_models` documentation in Codex SKILL.md with full catalog structure breakdown.
- AGY install and uninstall documentation in README.md.

## [2.0.0] — 2026-06-25

### Added

- AGY host adapter: `.agy/plugin.json` and `.agy/skills/claude-router/SKILL.md` for AGY plugin registration.
- AGY install, uninstall, enable, and disable commands in README.md.
- `validate:manifests` script for cross-host version alignment checks.
- `ultrareview` mode for Claude cloud-hosted multi-agent review.

### Changed

- README rewritten for dual-host (Codex + AGY) audience.

### Fixed

- Background job result wait handling.

## [1.0.0] — 2026-06-23

### Added

- Initial Claude Router plugin for Codex.
- Policy-backed modes: setup, surface, help, analyze, plan, exec, review, raw.
- MCP server (`claude-router-mcp.mjs`) exposing `claude_router_*` tools over JSON-RPC stdio.
- Companion CLI (`claude-companion.mjs`) for direct runtime usage.
- Background job tracking with status, result retrieval, and cancellation.
- Read-only mode git status snapshots with `completed-with-warnings` on unexpected file changes.
- Mutation and dangerous-permission guardrails on `raw` mode.
- Plugin validation script.
- Context and terminology definitions in CONTEXT.md.
- 45 tests covering MCP protocol, companion CLI, job lifecycle, and rendering.
