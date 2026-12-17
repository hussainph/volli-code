# Upstream: Pi

`@volli/agent-runtime` is the product-owned boundary; the executor behind it is
Pi, consumed from npm.

- Repository: https://github.com/earendil-works/pi
- Previously `badlogic/pi-mono`, published under the `@mariozechner/*` npm scope.
  Both are stale — the current packages are `@earendil-works/*`.
- Pinned releases: `pi-agent-core`, `pi-ai` and `pi-codemode` at `1.10.0`.
  Keep these aligned on every bump.
- Node floor: `>=22.19.0`. ESM only.

## Packages consumed

Direct dependencies, pinned exactly:

- `@earendil-works/pi-agent-core` `1.10.0` — only `Agent`, the agent loop
  (including `runToolCall`) and their types. The removed harness is owned
  locally; see `src/pi/vendor/pi-harness/README.md`.
- `@earendil-works/pi-ai` `1.10.0` — model catalog, provider streams, and
  message types
- `@earendil-works/pi-codemode` `1.10.0` (VC-471) — the Code Mode sandbox: a
  QuickJS VM (WebAssembly, from its one dependency `quickjs-wasi` 3.6.2, MIT) in
  a worker per run, whose only capability is calling the tools it is handed.
  Standalone: no Pi dependency and no Pi extension API. Used through
  `CodemodeSandbox`, `loadQuickJSWasm`, `renderDeclarations`/`renderToolSample`
  and `parseCodemodeSource`; the coding agent's codemode extension (exposure,
  `tool_search`, the session store) is not. Keep it on the same release as
  `pi-agent-core`. Volli's layer over it is `src/codemode/`.

`@earendil-works/chord` and `@earendil-works/pi-telemetry` are now direct,
exact-pinned `1.10.0` dependencies for the owned compatibility modules.
Cancellation uses chord's `Context`, `BACKGROUND_CONTEXT` and `withAbortSignal`
(`/context`); `JsonValue` comes from `/json` since Chord 1.5.1 made v2 its root.
Telemetry remains a no-op in this embedding: no exporter or network code is
added. `diff@8.0.4` and `typebox@1.3.27` are exact baseline dependencies of the
copied edit/tool contracts. The coding-agent TUI, client and protocol packages
remain absent. `@earendil-works/pi-durable@1.10.0` remains a development-only benchmark
dependency, not an executor: the VC-497 spike in `bench/pi-durable` follows the
conversation view's `pi.live` for streamed deltas (1.5 removed `watchEvents`),
returns tool `output`, tagged compaction results, and takes crash checkpoints
from stored commits (`observeCommits`), since progress commits are deferred and
watches see them before storage. Desktop and host-core exact-pin `pi-mcp@1.10.0`.

## Process sandbox runtime

Direct dependency, pinned exactly to `0.0.79`, used by the injectable
`ScopedExecutionEnv`:

- `@anthropic-ai/sandbox-runtime` — https://github.com/anthropic-experimental/sandbox-runtime,
  Apache-2.0, macOS Seatbelt process boundary.
  Its access policy is inherited by bash children rather than reimplemented in
  Volli.

When explicitly injected, `ScopedExecutionEnv` supplies a canonical worktree
and sanitized environment, uses SRT's policy for worktree-only writes,
user-home denial outside that worktree and no network, and fails closed when
the runtime or policy is unavailable. Its sanitized PATH retains fixed
system/global toolchain roots (`/opt/homebrew`, `/usr/local`, and system paths);
user-home toolchains and credentials are excluded.

Ordinary desktop Sessions do not inject this environment. They use
`piExecutionEnv`'s host-native file and command tools, with credential-file
safeguards and a filtered subprocess environment, not filesystem containment.
The working directory is not a sandbox. Host process-group abort, timeout and
close are best-effort lifecycle hygiene only; they do not promise cleanup of
daemonized or reparented descendants.

Upgrade checks: review SRT's exact version, license, macOS Seatbelt policy and
its inheritance by shell children; rerun outside-worktree/user-home write and
network-denial tests; verify the sanitized environment and fail-closed startup
path; and record any policy or API divergence here before bumping the pin.

## Local patches

One Pi patch is declared in `pnpm-workspace.yaml` and stored in
`patches/` at the repo root:

- `@earendil-works/pi-codemode@1.10.0` — retains configurable
  `maxOutputChars` and `maxCallChars`. Upstream added fixed output caps in
  1.0.1, but they do not replace Volli's lower per-run limit or its call,
  return-value and error bounds. Host/VM bounds
  cover text, console/image output, return values, error text and serialized
  call arguments before an oversized worker message reaches Electron main.
  Error truncation counts JSON escape widths in one pass per prefix, including
  lone UTF-16 surrogates, then serializes once; it does not repeatedly encode
  near-limit message/stack strings. Defaults and failure text remain identical.
  `src/codemode/tool.test.ts` covers each bound and the host/worker path.

The `pi-ai` Claude Code identity patch (pi#11969: subscription requests for
Claude Fable 5.2 need at least `2.1.290`; the patch advertised `2.1.321`) is
dropped at 1.7: upstream 1.5.2 ships `2.1.322`. `src/pi/anthropic-oauth.test.ts`
still captures the outgoing request through Pi's real Anthropic SDK and fails if
a later pin advertises less than `2.1.321`.

The VC-1074 streaming-argument patch is dropped at 1.5: upstream now uses an
incremental `StreamingJsonParser`/`ToolCallArgumentsStream` for every provider,
reading each delta once rather than re-parsing a geometrically coalesced prefix.
The real Anthropic SDK/SSE regression remains in
`src/pi/tool-call-streaming.test.ts`; benchmark arms use the installed parser.

The deleted `pi-agent-core@0.99.2` patch is folded into owned TypeScript:

- `vendor/pi-harness/compaction/compaction.ts`: optional `estimateMessage`
  in `findCutPoint` and `prepareCompaction`; the model-aware estimator prices
  both cuts and `tokensBefore`. Omitted, upstream behavior. Covered by
  `src/pi/compaction-preparation.test.ts`.
- `vendor/pi-harness/session/jsonl/storage.ts`: V4 binary/newline-batched replay
  yields after 8 ms, preserving recovered state, UTF-8/BOM, torn-tail repair,
  and corrupt-line numbering. Covered by `src/pi/sidecar-load.test.ts` and
  retained SessionRepo conformance tests.

All paths above are under `src/pi/`. See the vendor README for npm/source-map
provenance, MIT notice, every retained module and the omitted harness paths.
Session Engine remains the durability authority; JSONL format does not change.

The earlier Claude Code identity patch (`claudeCodeVersion`, added in
`a1ce395c` for `2.1.75`) was dropped at the 0.85.1 bump when upstream caught
up. The patch above restores that compatibility measure for the newer gate.

When bumping the pin, audit each patch against the new tarball before
regenerating it: diff the release against the previous one and check whether
the patched hunk moved or landed upstream. Regenerate through
`pnpm patch <pkg>@<version>` and `pnpm patch-commit`; never hand-edit
`node_modules` as the source of truth.

## Replicated Pi code

`src/pi/tool-path.ts` reproduces `normalizeToolPath` from
`dist/harness/tools/path-utils.js`: it collapses the Unicode spaces
`U+00A0`, `U+2000`–`U+200A`, `U+202F`, `U+205F` and `U+3000` to an ASCII
space and strips one leading `@`. Every Pi
file tool runs its `path` through it before opening anything, so saved-output trust marking must use the same normalization as the
read tool. This replica no longer feeds an authority gate.

Originally copied because the normalization helper was module-private. In Pi
1.0 the four tool implementations are now owned under `src/pi/vendor/pi-harness`;
the output-trust replica remains pure and separately tested.

A copy is a divergence waiting to happen, so it is not trusted on inspection:
`tool-path.test.ts` drives the retained `createWriteTool`/`createEditTool`
against a stub `ExecutionEnv` that records the string Pi passes to
`absolutePath`, and asserts the replica agrees for every transformation. Changes
to the owned normalization code must preserve this agreement.

`src/pi/tool-output.ts` restates a format, not code: the middle cut that
`pi-coding-agent` 0.99's MCP extension applies to long results (Codex's
`…N chars truncated…` marker, half the byte budget from each end, cut on a
character boundary, behind `Warning: truncated output (original token count:
N)`). The coding-agent package is not a dependency, so nothing pins the two
together; if Pi changes its format, this one stays as it is until someone
decides otherwise. What differs on purpose is where the whole text goes and how
long it lives: a directory beside the attachment's sidecar, under a per-file,
per-attachment and runtime-wide bound (oldest removed first), with lines over
16 KiB split so `read` reaches all of it, instead of an unbounded file in the OS
temp directory.

## Transcript-carried prompt and tools (0.86+)

In pi-ai 0.86, provider stream inputs moved from `Context` (`systemPrompt`,
`messages`, `tools`) to normalized `TranscriptContext`: the system prompt and
tool declarations are system messages inside `messages`. The leading system
message carries both; later system messages carry prompt additions and
`toolsAdded`/`toolsRemoved` deltas. `AgentState.systemPrompt` is now a read-only
replay, and `AgentContext` no longer has `systemPrompt`.

`src/pi/transcript-context.ts` restates pi-ai's `createInitialSystemMessage`
as `systemHead` (PI-RESTATED; `transcript-context.test.ts` pins it against the
original). The runtime must prepend this head itself: `Agent` seeds one only
when its input array does not already start with a system message, so arrays
rebuilt from the sidecar during compaction or model switches would otherwise
lose the prompt. The head is never persisted; it is recomposed per attachment.
Tool-change system messages emitted by Pi's loop through `message_end` ARE
persisted and replayed in place, and Pi reconciles them against executable tools
on the next request.

`src/pi/token-counting.ts` prices `system` messages using pi-ai's
`getSystemMessageText` rendered text, tool declarations at the per-tool rate,
and removed names. This makes a normalized transcript cost exactly what the
old `(systemPrompt, tools)` pair cost. The transcript is the ONLY spelling the
estimator accepts: `estimateContextTokens`, `projectedContextTokens` and the
projector take `(messages, model)` and nothing beside them, so there is no
parameter through which the prompt or a declaration could be handed over a
second time. A caller holding a sidecar conversation and the attachment's own
prompt and tools (compaction's `tokensBefore`) composes the head with
`systemHead` and prices `withSystemHead(head, conversation)` — the same array
the runtime sends. A whole-request estimate prices declarations once per name
over the whole transcript, through pi-ai's own `getCurrentTools` (later
declarations win, removed tools are gone) — which is what every adapter is
sent — so a persisted tool-change message that re-declares a tool the head
declares is not counted twice.

Native compaction in `src/pi/provider-compaction.ts` strips system messages from
the conversation sent to `/responses/compact` and Anthropic's compaction
request: those endpoints carry prompts in their own `instructions`/`system` and
`tools` fields.

`ToolCall.arguments` is now `JsonObject`; `ToolResultMessage.details` is
JSON-only (`JsonValue` arrays readonly). Runtime tools already produced JSON,
so only test fixtures needed retyping. `ExecutionEnv` gained
`openTextLineReader`; `ScopedExecutionEnv` returns `not_supported`, as it does
for `readTextLines`. (VC-801 later added a Volli-owned `openFileReader`, which
`read` uses; `ScopedExecutionEnv` guards and delegates it like
`readBinaryFile`, and `refusingCredentialReads` refuses it for credential
files.)

The optional `Model.inputLimits` and `Model.promptCache` fields arrived in 0.87.
Volli's send-time image guard (`provider-images.ts`) now reads built-in
`inputLimits`; models without them use conservative defaults.
`model-catalog.ts`'s pi.dev-feed allowlist does not admit either field.
`promptCache` remains unused by this runtime.

## The 0.99 bump (VC-469)

0.88 through 0.98 were never published; 0.99.0–0.99.2 followed 0.87.1. Audited
against the `pi-agent-core` and `pi-ai` changelogs and a diff of the published
tarballs:

- **Tool results.** `AgentToolResult` gained `structuredContent` (JSON for
  programmatic callers, never sent to the model) and `isError` (report a
  failure without throwing; `details` and `structuredContent` survive), and
  `AgentTool` gained `outputSchema`. Neither reaches a provider:
  `toToolDeclaration` still sends only name, description and parameters, and
  `ToolResultMessage` carries no `structuredContent`, so the sidecar and the
  token estimate are unchanged by them. `afterToolCall` drops a result's
  `structuredContent` when it replaces `content` without it. The MCP wrapper
  uses all three, also showing the model the structured data as compact JSON
  unless a text block already carries it; see
  `docs/mcp.md`, "What a call returns".
- **`runToolCall`** runs one call through argument preparation, validation and
  both hooks without emitting events. Used by Code Mode for each nested call, preserving argument validation and
  the same bound host tool implementation as direct calls.
- **`thinkingLevel` on assistant messages.** The agent loop now stamps the
  requested level on every assistant message, so new sidecar entries carry it
  and entries written by 0.87.1 do not. Nothing here reads it.
- **`onProviderStreamEvent`.** An optional observer of provider events before
  normalization. Not wired: observability is metadata-only by design.
- **Model types.** Image models joined the regular `Provider`/`Models` surface
  and classifier models were added. `Model` is now the chat member of
  `AnyModel`; unqualified reads stay chat-only. `ModelsStoreEntry.models` and
  `Provider.getAllModels` hold every type, so `withRefreshableCatalog` restores
  only chat entries and answers `getAllModels` with its own chat list beside the
  base provider's other types. Nothing removed (`ImagesModels` and friends) was
  used here.
- **Anthropic workload identity federation** (`ANTHROPIC_FEDERATION_RULE_ID`
  and friends) resolves Anthropic auth from an identity-token file; the test
  setup clears those variables like the other ambient credentials.
- **Sign in with ChatGPT.** The `openai` provider gained an OAuth login that
  sends OpenAI a stable installation UUID as the agent host id, read from
  `LoginOptions.getDeviceId`, and throws before asking anything without one.
  `piSignIn` takes a `deviceId` and passes it; main mints one per installation
  (`installation-id.ts`, kept in `app_state`). `sign-in.integration.test.ts`
  runs the real flow up to the browser step, with and without it.
- **Classifier-only providers.** 0.99.2 ships `typesafe`, which lists a
  classifier and no chat model. Model Access is a chat-model page, so it leaves
  out any provider that lists models but no chat ones (a provider listing
  nothing yet, such as a dynamic one before its first refresh, stays).
  Classifier models use a separate Settings slot (VC-478).
- **Transitive:** `openai` 6.40 → 7.19 (pi-ai's OpenAI adapters; this runtime
  does not import it). Notices regenerated.
- **Unchanged and re-checked:** the patched compaction and storage modules,
  `harness/tools/path-utils.js` (so the `normalizeToolPath` replica below still
  holds), the JSONL storage format (a 0.87.1 sidecar reopens unchanged;
  `pi-0.87.1-reattach.test.ts` pins that with a real one).

The 0.99.2 built-in model catalog was generated 2026-09-30 and lists 42
providers (adding `typesafe`, which serves only classifier models).

## The 1.0 bump (VC-496)

Audited all entries after 0.99.2 in the release-tag changelogs for
[agent](https://github.com/earendil-works/pi/blob/v1.0.0/packages/agent/CHANGELOG.md),
[AI](https://github.com/earendil-works/pi/blob/v1.0.0/packages/ai/CHANGELOG.md), and
[codemode](https://github.com/earendil-works/pi/blob/v1.0.0/packages/codemode/CHANGELOG.md):

- **Core breaking removal:** `./node`, `./harness/*`, and `./experimental/pico3`
  are gone. All production/test imports now use the root for Agent/loop types,
  chord for cancellation, or the three owned harness facades. Harness events
  were only used to name compaction reasons; these are now a local union of
  the unchanged reasons. `runToolCall`, `AgentContext` and `AgentLoopConfig`
  survive. `convertToLlm` does not: its existing transcript conversion is
  retained locally. Removed orchestration, skills, prompt loader, search,
  telemetry schemas and pico3 were never used and are not copied. The three
  pure prompt grammar functions are a frozen, test-only oracle, not a product
  dependency on deleted exports.
- **AI:** no breaking changes in this interval. Anthropic OAuth gains a
  copy-code choice through the existing login prompt bridge; OAuth browser
  pages change their logo. OpenAI Responses now drops an incompatible `fc_`
  item ID when replaying grammar calls as `custom_tool_call` (which requires
  `ctc_`). `src/pi/pi-1.0-compat.test.ts` exercises same-provider and gateway
  replay, including the corresponding output. No transcript rewrite is needed.
- **Codemode:** new `renderToolOutputType()` is additive; Volli's existing
  declaration renderer stays. Reading a missing tool/global member now throws
  a diagnostic rather than returning `undefined`; supported membership tests
  use `"name" in tools`. Static tool names still fail Volli's admission check
  before execution; computed reads reach the new diagnostic, cannot call a
  tool, and are covered by `src/codemode/tool.test.ts`. The store-size message
  is clearer; limits/host authority are unchanged.
- **Unreleased is not 1.0.0:** upstream main's "Selected model is at capacity"
  retry fix is under `[Unreleased]`, and the published 1.0.0 classifier does
  not contain it. This migration does not claim that fix shipped or silently
  substitute a main-branch build for the exact release pin. The unreleased
  inline-Anthropic-tool beta change is likewise not taken.

## The 1.5 bump (VC-1173)

Audited the release-tag changelogs from 1.0.0 through 1.5.0 for
[AI](https://github.com/earendil-works/pi/blob/v1.5.0/packages/ai/CHANGELOG.md),
[agent-core](https://github.com/earendil-works/pi/blob/v1.5.0/packages/agent/CHANGELOG.md),
[codemode](https://github.com/earendil-works/pi/blob/v1.5.0/packages/codemode/CHANGELOG.md),
[MCP](https://github.com/earendil-works/pi/blob/v1.5.0/packages/mcp/CHANGELOG.md),
Chord and telemetry. This is the published release, not upstream main.

- **Schema validation:** AI/core no longer re-export TypeBox and validate JSON
  Schema through `pi-schema`. Volli imports its existing exact-pinned TypeBox
  directly, retaining the same schema JSON and tool declaration bytes. The
  retained harness's TypeBox static type is adapted at `bindContext`; schemas
  are not rebuilt with pi-schema's differently defaulted object builders.
  Tool arguments now receive upstream's JSON Schema coercion and diagnostics.
- **Telemetry:** summary requests use Chord's `context.telemetry` span instead
  of the removed `telemetryContext` request option. The embedding keeps its
  no-op parent; there is no new exporter or content telemetry.
- **Code Mode:** the rebased patch retains configurable host/VM output, call,
  return and error bounds. Its opt-in `legacy` renderer preserves 1.0's
  declarations and tool samples (including MCP shorthand), rather than letting
  1.2's constraint comments rewrite existing Sessions' frozen prefix. The
  existing deterministic clock/random prelude runs through the patch's
  host-only `initializationCode` before upstream freezes built-ins. The host
  holds scheduler capacity through actual worker exit, not just 1.3's earlier
  execution/close settlement. QuickJS remains `3.6.2`.
- **Catalog:** keep the default staleness floor from
  `getBuiltinModelDataGeneratedAt()` and the baseline API/origin redirection
  guard. Feed and restored models carry bounded object-valued
  `samplingParamsByThinkingLevel` alongside `thinkingLevelMap`, `compat` and
  ordinary sampling overrides. The installed catalog timestamp is exercised
  without a synthetic floor; a stale feed still cannot roll back the package.
  The generated image limits also change: Sonnet 4.5 allows 100 images per
  request, while Sonnet 4.6 still allows 600. The send-time guard follows each
  model's entry rather than retaining the old catalog's larger cap.
- **Azure identity:** 1.0.3 renamed the provider to `azure`. Volli keeps the
  frozen durable id `azure-openai-responses` for credentials, selections,
  caches, callbacks and emitted assistant messages, plus the existing
  `Azure OpenAI` provider label in sign-in and model controls. A request-time copy
  of the model/history uses Pi's native id so its signed-thinking and composite tool-id
  replay checks still agree; neither stored history nor credentials are
  migrated. The public feed is read under `azure` and re-keyed only after the
  existing admission guard. An independently upgraded Pi CLI's native `azure`
  credential key is not alias-read: Volli continues using the legacy key.
  Newly offered completions models cannot run on older builds; upstream-retired
  chat models are not reconstructed. `azure-provider-compat.test.ts` drives the
  real Models/SDK transport, legacy credentials, cache restoration and replay.
- **OpenCode routing:** Pi now supplies routing headers at the Models layer
  too. Explicit sidecar routing ids still win; a standalone summary without
  one uses the retained summarizer's fresh request UUID.
- **MCP:** 1.5 validates the redirect issuer during code exchange too. The
  broker forwards `iss` after its own RFC 9207 check, so a valid issuer succeeds
  and wrong/missing promised issuers are refused before token exchange. The
  real transport/loopback OAuth tests cover the change.
- **Replay:** the owned 0.99.2 harness and sidecar codecs remain the source of
  compatibility, not a new upstream harness. Frozen-surface baseline fixtures
  are not regenerated. No model-catalog entry for Fable 5.2 is added here.

## The 1.10 bump (VC-1281)

Audited the changelogs for 1.8.0 through 1.10.0 of
[AI](https://github.com/earendil-works/pi/blob/v1.10.0/packages/ai/CHANGELOG.md),
[agent-core](https://github.com/earendil-works/pi/blob/v1.10.0/packages/agent/CHANGELOG.md),
[codemode](https://github.com/earendil-works/pi/blob/v1.10.0/packages/codemode/CHANGELOG.md)
and [MCP](https://github.com/earendil-works/pi/blob/v1.10.0/packages/mcp/CHANGELOG.md),
plus a diff of the published codemode tarballs. Upstream's unreleased changes
(`missingToolError`, the `User-Agent` client token) are not in 1.10.0.

- **Agent core:** no changes in 1.8 through 1.10.
- **AI:** `openrouter-images` is now OpenRouter's `/images` endpoint and the
  chat-completions image API is `openrouter-chat-images` (1.8); Volli names
  neither. The new `google-interactions` API (Google AI Ultra, not in
  `builtinProviders()`) prices with `calculateCost`, so `transcript.ts` files it
  as a catalog estimate. The catalog drops Claude Sonnet 4.5, so
  `provider-images.test.ts` pins the 100-image limit through Haiku 4.5. The
  `claudeCodeToolNames` default keeps Claude Code's names, as before.
- **Code Mode:** declaration rendering is unchanged (1.9 only adds
  `describeToolOutput` beside it), so frozen declarations keep their bytes. The
  patch re-applies with one hunk re-anchored. Behaviour changes reach scripts,
  not the frozen surface: a member that differs from exactly one tool only in
  case and punctuation calls it (`tools.Bash`), a namespace can be written as a
  member (`tools.mcp.radius.list()`), a script's own `const tools` no longer
  fails to parse, and a missing member points to `ALL_TOOLS` (Volli declares no
  `api`). Pending namespaces (1.10) post through the same `call` bridge, so
  `maxCallChars` bounds them; Volli passes none.
- **MCP:** 1.8 adds the stateless `2026-07-28` revision: a server that rejects
  `initialize` is asked `server/discover` and may connect on it. Adopting the
  revision is VC-494, so `client.ts` closes such a connection as
  `McpProtocolEraError` and classifies a failed fallback by its `initialize`
  refusal, keeping 1.7's outcomes. 1.9 ends a stdio server's process group when
  the server exits on its own, so a helper it leaves goes at once rather than at
  the attachment's close. cross-spawn is 7.1.2 (GHSA-ghv9-86vm-4v8m).

## The 1.7 bump (VC-1265)

Audited the release-tag changelogs after 1.5.0 through 1.7.0 for
[AI](https://github.com/earendil-works/pi/blob/v1.7.0/packages/ai/CHANGELOG.md),
[agent-core](https://github.com/earendil-works/pi/blob/v1.7.0/packages/agent/CHANGELOG.md),
[codemode](https://github.com/earendil-works/pi/blob/v1.7.0/packages/codemode/CHANGELOG.md),
[MCP](https://github.com/earendil-works/pi/blob/v1.7.0/packages/mcp/CHANGELOG.md),
[Chord](https://github.com/earendil-works/pi/blob/v1.7.0/packages/chord/CHANGELOG.md)
and the coding agent's release notes, plus a diff of the published tarballs.

- **Catalog:** GPT-6.2 Sol and Astra join `openai`, `openai-codex` and Azure
  (under Volli's durable `azure-openai-responses` id). Neither offers `off`;
  only Codex offers `minimal`, which it sends as `low`. Context windows: OpenAI
  272K for both, Codex 500K Sol and 272K Astra, Azure 1.05M. Volli derives
  levels and windows from the catalog (`getSupportedThinkingLevels`), hardcodes
  no default model, and `models.test.ts` pins these entries. Upstream's new
  per-provider defaults (GPT-6.2 Sol; GLM 5.3 on Cloudflare) are coding-agent
  defaults Volli does not read. Radius image/classifier entries join the
  generated catalog; Model Access stays chat-only.
- **Anthropic message threads: shipped off.** 1.5.1 added them, on by default
  for any model whose baseUrl is `api.anthropic.com`. With a `sessionId`, Pi
  puts the threads beta on every such request, and `disableContinuation`
  drops only the `thread` field, not the beta. Volli's native-compaction path
  replaces `anthropic-beta` with the compact beta alone, which would send
  `thread: create` without its beta. `runtime.ts` therefore sets
  `compat.supportsMessageThreads: false` on every `anthropic-messages` request
  model (`ANTHROPIC_MESSAGE_THREADS`), so neither the field nor the beta is
  sent and the wire matches 1.5.0. `cacheRetention: "none"` would also stop
  threads, but it also turns off prompt caching. `runtime.test.ts` drives Pi's
  real adapter with a fake socket, with and without a native checkpoint.
  VC-1272 holds the live checks before turning them on.
- **Per-session provider state:** Pi keeps Anthropic thread state and the
  Codex WebSocket per session id, process-wide. An attachment's `close()` now
  calls `cleanupSessionResources` when the last open attachment holding that id
  closes. A timed-out attach that finishes late is released while the live
  attachment still uses the id, and releasing then would close the live
  attachment's socket mid-turn. A cleanup failure is reported after the rest of
  the close has run.
- **`onResponse`** also fires for HTTP error responses and retried attempts.
  Both Volli consumers (stop-detail capture and usage-window headers) are
  idempotent per response, and a 429's usage headers now reach the meter.
- **OpenAI reasoning diagnostics:** `openai_input_transformations` diagnostics
  on assistant messages are withheld by `safeProviderMessage`, as other
  non-Anthropic diagnostics are, so the sidecar shape is unchanged.
- **Agent loop:** calls skipped by an abort mid-batch now get an "Operation
  aborted" result from Pi itself; 1.5 left them unanswered. After a Stop that
  is the truth about calls that never ran. A quit is unchanged: from the
  shutdown abort on, no reply or tool result reaches the sidecar, so a quit
  that cuts a sequential batch still recovers as `tool-in-flight` and waits for
  the person (VC-450, VC-1245). `runtime.test.ts` pins this through the real
  sidecar. Activity observations are still written after a quit, so a call the
  quit skipped now shows a durable activity "failed: Operation aborted", and
  on resume the model is told that call may have run. Resume classification
  reads messages only and is unaffected; VC-1275 decides whether a skipped
  call should record activity at all.
- **Code Mode:** declarations for valid schemas render byte-identically; only a
  malformed `$ref` escape, which threw on 1.5.0, now renders as `unknown`.
  `console.*` prints `NaN`/`Infinity` instead of `null`. The codemode patch
  re-applies with offsets only; `models.generateImages()` is coding-agent API
  that Volli's Code Mode does not expose.
- **Chord:** v2 became the root at 1.5.1. Volli's imports moved to the
  `/context` and `/json` subpaths, which carry the same types.
- **MCP:** string-echoed request ids now match their responses, and large
  Streamable HTTP SSE events parse in linear time. Stdio server children are
  now cleaned up on disconnect on POSIX even after the server's main process
  exits (1.5.1). The OAuth sign-in rework (`startMcpSignIn`, loopback helpers,
  `refreshOnly`) is additive: Volli's broker still drives `authorizeMcp` and
  `refreshAuthorization`. A code exchange whose client was removed fails with a
  clearer message. The licence folder is now `THIRD_PARTY_NOTICES/`, which
  `notices/sources.json` follows.
- **Claude Fable 5.2** (`claude-fable-5-2`) joins the Anthropic catalog. It is
  not in native compaction's model list (`provider-compaction.ts`), so its
  Sessions compact with the local summarizer. It should be added once a live
  compaction request confirms Anthropic accepts the compact beta for it; that
  is not done here.
- **Codex effort:** GPT-6 requests now start at the selected effort instead of
  `medium` (1.6.1), so a Session at `low` spends less and one at `high` or
  above spends more than before.
- **`openai-completions`:** it no longer sends `tools: []` when there are no
  tools but the history holds tool calls (1.5.1). Older proxies, LiteLLM in
  front of Anthropic among them, may reject such requests on custom providers;
  `compat.requiresToolsWithToolHistory` restores the old field. The `developer`
  role now goes only to `api.openai.com`; other hosts get `system` (1.6.0).
- **Prompt cache:** the first warm turn after upgrading may miss the cache
  once. Codex now sends the system prompt as a leading `developer` item instead
  of `instructions`, and non-strict Anthropic tool schemas that set a root
  `additionalProperties` now send it. Either can change the bytes of a cached
  prefix.
- **Not applicable:** coding-agent changes, which Volli does not depend on:
  the `find` tool's path patterns (Volli exposes no `find`), the removed
  install telemetry settings, extension `render()` arrays and the TUI.
- **`undici`:** the Pi packages Volli consumes carry no `undici`; 1.6's 8.12.4
  bump is the CLI's. Volli's own copies stay on their major and move to the
  patched release: both Miniflare betas to 7.30.2 (per-parent overrides;
  Electron's fetcher and the AI SDK already resolve 7.30.2), jsdom, unifont and
  openai's optional peer to 8.12.4. node-gyp's
  6.29.1 (build-time) is not covered by these advisories' fixed versions.
- **Transitive:** `openai` 7.19 → 7.59, `@google/genai` 2.21 → 3.6.1.
- **Replay:** sidecar codecs and frozen-surface fixtures are unchanged and not
  regenerated; `pi-1.0-compat.test.ts` and the reattach suites pass as is.

## Credentials

Pi owns provider credentials and refresh behavior. `@earendil-works/pi-ai`
ships only `InMemoryCredentialStore` and states that "Apps inject persistent
stores", so `builtinModels()` on its own reports every provider as
unconfigured however a person is logged in.

The persistent store upstream — `AuthStorage` in
`packages/coding-agent/src/core/auth-storage.ts` — is **not exported**: the
published `@earendil-works/pi-coding-agent` `exports` map is `.`,
`./rpc-entry` and `./client`, and the barrel re-exports only
`readStoredCredential`. Depending on that package would also drag in the
coding-agent TUI this boundary deliberately excludes. So `src/pi/models.ts`
implements the `CredentialStore` seam against Pi's own file instead, and
matches Pi's conventions rather than inventing any:

- Path: `$PI_CODING_AGENT_DIR` (leading `~` expanded), else `~/.pi/agent`,
  then `auth.json` — Pi's `getAgentDir()`/`getAuthPath()`.
- Format: `{ "<providerId>": Credential }`, `JSON.stringify(…, null, 2)`.
- Mode: `0600`.
- Lock: Pi 0.84.1's `FileAuthStorageBackend` creates the parent and an empty
  `0600` file first, then locks `auth.json` itself with `proper-lockfile`
  (`realpath: false`, `stale: 30_000`, retrying `ELOCKED` for up to 30 seconds)
  across every async read-modify-write. This store follows that protocol for
  `modify` and `delete`, while retaining its atomic temp-file rename.

Refresh is still Pi's: `Models.getAuth()` runs the OAuth exchange inside
`CredentialStore.modify()`, so a rotated token is written back through this
store by Pi. Nothing here parses, mints, or refreshes a token.

Divergence worth knowing: Pi writes in place while this store writes a `0600`
temporary file and atomically renames it over `auth.json`. Both sides use the
same advisory lock, so each mutation re-reads a settled map and preserves
providers that were updated by the other process.

## Divergence policy

Exact pin, no ranges. Version bumps are deliberate and recorded in the commit
that makes them, together with the tag and commit hash above. Forking or
vendoring Pi requires a concrete, documented need.

## Injectable workspace boundary

`ScopedExecutionEnv` loads the retained `read`, `edit` and `write` tools as
guarded host-native operations, and adds Bash only after the pinned SRT
boundary preflights. SRT protects Bash and its subprocesses, not the native
file tools. Those tools retain Volli's resolved-path/component checks and
direct-symlink guard. Direct-symlink rejection tests compensate for, but do not
eliminate, the accepted TOCTOU limit: an external process with write access to
the worktree could replace a validated component with a symlink before the
delegated filesystem operation opens it. Descriptor-relative `O_NOFOLLOW`
operations are deferred hardening. This optional boundary is not the default
desktop execution path.

## License

Pi is MIT licensed.

```text
MIT License

Copyright (c) 2025 Mario Zechner

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
