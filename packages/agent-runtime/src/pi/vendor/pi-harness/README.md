# Owned Pi harness compatibility (VC-496)

Pi 1.0 removed the experimental harness from `@earendil-works/pi-agent-core`.
Volli retains only the pieces used by its existing executor and compatibility
tests. **Session Engine remains the durability authority**; these modules are
private executor sidecar machinery, not a second Session engine. There is no production `pi-durable` dependency, durable harness reducer, or
new resume policy; the development-only 1.0.0 benchmark is separate.

## Provenance and license

- Upstream: https://github.com/earendil-works/pi/tree/v0.99.2/packages/agent/src/harness
- Version: `@earendil-works/pi-agent-core@0.99.2`.
- npm `gitHead`: `005af57d88ee23b33778f343a9595b32e67ff788`.
- Source: `sourcesContent` from the published package's `dist/harness/**/*.js.map`.
  Those maps contain the original TypeScript; no decompilation or behavior rewrite
  was needed. The maps describe **unpatched** sources, so both local core patches
  were then applied explicitly in TypeScript as described below.
- Published tarball integrity:
  `sha512-VX0QMcg8HKBsv1bYP2NwmutBYa44OrwmtqR6Dq7QC3Ln8X/IlpHhUxB5L1JgnXNUUkTm8Wg/HZhzS797NBDMCQ==`.
- MIT, copyright (c) 2025 Mario Zechner. Full text is
  `packages/agent-runtime/notices/pi-harness.LICENSE.txt`, copied from
  https://raw.githubusercontent.com/earendil-works/pi/v0.99.2/LICENSE.
  `package.json`'s `volli.notices` enumerates the copied files and includes this
  notice in the generated desktop notices. Volli's original code remains Apache-2.0.

## Narrow replacement seams

Consumers use `src/pi/harness-session.ts`, `harness-compaction.ts`, and
`harness-env.ts`; provider/loop types and `Agent` still come from core's root.
`pi-context.ts` uses `Context` and cancellation directly from `chord@1.10.0`.
Sidecar storage is independent of the Session Engine and does not include Pi's
deleted harness orchestration (VC-497).

## Retained modules and why

Paths below are relative to this directory. Renames are explicit.

| Modules                                                                    | Reason retained                                                                                                                                                                                           |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context.ts`                                                               | Chord cancellation exports; summary requests use Chord's no-op `context.telemetry` span. Unused context helpers are omitted.                                                                              |
| `types.ts`                                                                 | File/shell capabilities, typed failures/results, four-tool execution contract and stream-option shape referenced by legacy stored lane configuration. Skill/resource and unused helper types are omitted. |
| `messages.ts`                                                              | Existing custom/bash/branch/compaction message augmentation, summary framing, and `convertToLlm` conversion. These affect transcript/provider replay.                                                     |
| `env/nodejs.ts`                                                            | Existing Node filesystem/process implementation behind Volli's scoped execution and authority checks.                                                                                                     |
| `utils/truncate.ts`                                                        | Exact UTF-8 byte, line, head/tail truncation and size formatting semantics.                                                                                                                               |
| `execution/output-capture.ts` (upstream `utils/output-capture.ts`)         | Source-side bounded shell capture, spilling, sanitation and updates.                                                                                                                                      |
| `execution/adaptive-publisher.ts` (upstream `utils/adaptive-publisher.ts`) | Existing capture update batching/publication.                                                                                                                                                             |
| `execution/shell-output.ts` (upstream `utils/shell-output.ts`)             | Shell capture adapter used by scoped execution.                                                                                                                                                           |
| `tools/read.ts`, `write.ts`, `edit.ts`, `bash.ts`                          | The four existing coding tools, with unchanged schemas, descriptions, progress and result details.                                                                                                        |
| `tools/edit-diff.ts`                                                       | Existing fuzzy edit matching, multi-edit application and diff generation.                                                                                                                                 |
| `tools/file-mutation-queue.ts`                                             | Serializes mutations by canonical file path, including symlink aliases.                                                                                                                                   |
| `tools/path-utils.ts`                                                      | Existing addressed/canonical tool-path resolution. Volli's policy remains outside this module.                                                                                                            |
| `tools/image.ts`                                                           | MIME detection and encoding needed by read's image path.                                                                                                                                                  |
| `tools/tool-context.ts`                                                    | Injected execution environment contract for the four tools.                                                                                                                                               |
| `tools/index.ts`                                                           | Four-tool-only export facade (no other harness tools).                                                                                                                                                    |
| `compaction/compaction.ts`                                                 | Original thresholds, partition/cut rules, iterative/split-turn prompts and summary generation, plus the estimator patch.                                                                                  |
| `compaction/utils.ts`                                                      | File-operation accounting and exact conversation serialization for summaries.                                                                                                                             |
| `compaction/branch-summarization.ts`                                       | **Type only**: `BranchPreparation` shape referenced by legacy stored lane operations. Branch-summary execution is not copied.                                                                             |
| `session/types.ts`, `values.ts`                                            | Existing entry/storage/session contracts and value-store addresses; legacy lane shapes remain decodable.                                                                                                  |
| `session/commit.ts`                                                        | Transaction preparation/validation and original sequence/id semantics.                                                                                                                                    |
| `session/in-memory-storage-state.ts`                                       | JSONL replay's existing indexed state, list/value/usage projection, scans and fork state. Not a new memory durability authority.                                                                          |
| `session/mutation-line.ts`                                                 | Existing mutation serialization and close/admission ordering.                                                                                                                                             |
| `session/session.ts`                                                       | Storage-backed Session/Branch facade used by the current runtime.                                                                                                                                         |
| `session/context.ts`                                                       | Existing branch/compaction context reconstruction.                                                                                                                                                        |
| `session/fork-policy.ts`                                                   | Fork selection/projection used by JSONL and indexed storage, including existing conformance tests.                                                                                                        |
| `session/usage.ts` (upstream `utils/usage.ts`)                             | Usage aggregation shared by replay, legacy migration and compaction; copied once.                                                                                                                         |
| `session/jsonl/types.ts`                                                   | Original v4/storage-version-1 header and repo metadata contracts.                                                                                                                                         |
| `session/jsonl/codec.ts`                                                   | Existing v3/v4 header detection and validation.                                                                                                                                                           |
| `session/jsonl/io.ts`                                                      | Transaction framing, complete-line reads and atomic publication/repair.                                                                                                                                   |
| `session/jsonl/legacy-v3.ts`                                               | Existing v3 read/migration compatibility; old on-disk sessions must still open.                                                                                                                           |
| `session/jsonl/storage.ts`                                                 | Existing v4 replay, append, sequence and torn-tail behavior, including the event-loop-yield patch.                                                                                                        |
| `session/jsonl/repo.ts`                                                    | Existing sidecar discovery/open/create/close and filename/directory rules.                                                                                                                                |
| `session/jsonl/fork.ts`                                                    | Streaming fork implementation required by repo/conformance behavior.                                                                                                                                      |
| `test-fixtures/pi-0.99.2-session-conformance.ts` (outside this directory)  | **Test only**: existing repo conformance used by `sidecar-load.test.ts`, including close-isolation and the existing skipped unsupported race case. No production import reaches it.                       |
| `test-fixtures/pi-0.99.2-memory.ts` (outside this directory)               | **Test only**: old memory repo supporting compaction tests, rather than shipping an unused production backend.                                                                                            |
| `test-fixtures/pi-0.99.2-prompt-templates.ts` (outside this directory)     | **Test only**: the three pure grammar functions, frozen as the oracle for the existing renderer-safe port in `@volli/shared`. No template loader is copied.                                               |

Omitted: `AgentHarness`, harness event bus, reducer/durable runtime, pico3,
assistant/tool orchestration, effect gates, skills, filesystem prompt-template
loader, system-prompt helpers, search, telemetry schemas, unused tools and
branch-summary execution. `Agent`/agent loop are **not** vendored.

## Local divergences

1. Internal imports are relocated. Core message/loop/tool types use the supported
   1.5 root; context uses chord directly. Tool/output helpers moved from upstream
   `utils/` into `execution/`; usage helpers are shared under `session/`.
2. **Former estimator patch:** `findCutPoint` and `prepareCompaction` accept the
   optional estimator. Both the retained-tail cut and `tokensBefore` use it.
   Without it, upstream token/usage behavior is unchanged.
3. **Former JSONL patch:** V4 replay reads binary bytes, decodes newline-terminated
   batches around 256 KiB, and yields after 8 ms. Complete UTF-8 lines, leading
   BOM, torn-tail repair and `line N` errors retain the patched 0.99.2 behavior.
4. Only needed exports/types remain; a few narrow lint suppressions preserve
   upstream control flow rather than changing it to satisfy repository lint.
   Initial file/shell/tool code was checked for emitted-JavaScript parity;
   subsequent pruning removes demonstrably unused exports or unreachable guards,
   with retained contracts tested directly. Removed exports include seven unused
   operation/pending value-address helpers, `createCustomMessage`,
   `materializeCommittedEntry`, `operationScopeOf`, `getLastAssistantUsage`,
   `generateSummary`, `generateSummaryWithUsage`, and grep-only `truncateLine`.
   Message conversion, committed-entry materialization, summary requests and all
   legacy address decoding remain. Bounds-checked image reads, synchronous edit
   cancellation, output prefix/trim invariants, filtered compaction/legacy entry
   projections and single-settlement process listeners replace unreachable guards.
   Nonempty spill chunks receive an explicitly initialized stream. Test-only
   conformance code lives beside the old memory fixture, not in production `src`;
   unused conformance aggregation wrappers, callback options and `StorageFixture`
   are omitted. JSONL cleanup/capture queues are always fulfilled, storage versions
   are validated before repo publication, and once-only close callbacks cannot
   delete a replacement handle; duplicate unreachable guards are omitted while
   failed commits and competing publications remain covered. Coverage thresholds
   and production source inclusion are unchanged.
5. The copied core patch is deleted; ownership now lives here. Codemode is not
   vendored: its configurable output/call-size patch is retained on 1.10.0 because
   upstream's fixed output caps do not bound calls, errors or returned values
   to Volli's lower per-run budgets.
6. **Edit byte preservation:** `edit` reads bytes and decodes strict UTF-8,
   refusing a file that does not decode instead of writing U+FFFD back. Matching
   (exact, then fuzzy) still runs on the LF-normalized view, but the result is
   overlaid onto the original text: untouched lines keep their own CRLF, LF or
   lone-CR endings and edited lines take their region's ending, where upstream
   rewrote the whole file with its first line ending. `applyEditsToContent`
   (upstream `applyEditsToNormalizedContent`) takes the original text, and the
   reported `patch` is built from the original and written text so it applies
   to the file's bytes. `detectLineEnding` and `restoreLineEndings` are removed.
7. **Bounded read (VC-801):** `read` no longer calls `readBinaryFile`. It opens
   the file through a new `FileSystem.openFileReader` (Node: opened
   `O_NONBLOCK | O_NOCTTY` and judged by `fstat` on the descriptor, so a
   directory, FIFO, device or socket is refused at once without a pathname
   check/use window, symlinks followed; see
   `docs/development/codeql-triage.md`) and reads
   the first 8 KiB. An image signature there still reads the whole file into
   the unchanged image path; a NUL byte there answers a binary notice (a
   UTF-16 notice when a UTF-16 BOM leads) instead of decoded text; anything
   else streams in 256 KiB reads into one reused buffer, finding lines by
   their LF byte and decoding only the prefix the 2,000-line / 50 KiB cut can
   show. Every byte is still read, so the hint can name the line count. Text,
   continuation offsets and truncation wording are unchanged;
   `details.truncation.totalBytes` and an oversized first line's size are
   counted in the file's bytes (less a leading BOM), which differs from
   decoding everything only for invalid UTF-8. A negative `limit` now selects
   no lines where `Array.prototype.slice` counted from the end.
8. **Bounded shell spills (VC-820):** `env/nodejs.ts` uses Volli's owned
   `ShellSpillBudget` before queueing/writing. Capture metadata carries an optional
   `spillTruncatedAt` byte cap through updates and completion; `tools/bash.ts`
   appends a cap notice, including on failure, without changing the inline tail,
   tool declaration or existing `Full output:` framing. Attachment temp-directory
   ownership and deletion live outside the vendor in `execution-env.ts`.
9. **Redacted shell spills (VC-865):** `ShellOutputCaptureOptions.spillRedaction`
   names a per-execution byte transform. `env/nodejs.ts` passes every spilled
   byte through it, in stream order and before `ShellSpillBudget`, through
   Volli's owned `ShellSpillRedactor`, and releases what it held when the command
   ends. Any failure fails the spill with one fixed message; a spill stopped
   that way still closes its stream. Without the option, bytes spill unchanged.
10. **Bounded edit diff (VC-1074):** `edit` takes its display diff and patch from
    `generateEditDiff`, one jsdiff line comparison bounded by
    `EDIT_DIFF_BOUNDS` (100 ms shared wall time, 20,000 changed lines). When the
    file has no BOM and no CR, the patch is derived from that same comparison
    and is byte-identical to `generateUnifiedPatch`'s; otherwise the bytes get a
    second comparison inside the remaining budget. A comparison past the bounds
    still writes the edit but reports
    `(diff omitted: the change is too large to compare)` as `diff`, the first
    changed line, and no `patch`. Upstream ran two unbounded comparisons
    synchronously, seconds for scattered changes across a large file.

11. **Pi 1.5 telemetry:** summary request options use `telemetry: context.telemetry`
    instead of the removed `telemetryContext` option. The embedding still uses
    Chord's no-op parent, with no exporter or network telemetry. The former
    context-key helper is removed; cancellation and request routing are unchanged.

12. **Billed compaction failures (VC-805):** an aborted or errored summary
    response still returns the `usage` it reported, on a `BilledCompactionError`
    (`CompactionError` plus `usage`) that `generateSummaryWithRequest`,
    `generateTurnPrefixSummary`, `compactWithRequest` and `compact` now return
    on their failure arm. A split turn whose prefix summary fails adds the
    history summary it already paid for. Upstream returned the bare error, so
    a failed compaction left no trace of its spend. Prompts, retries, the
    success result and its usage sum are unchanged.

## Compatibility evidence

`fixtures/pi-0.99.2-sidecar.jsonl` was produced by the saved, patched 0.99.2
installed build before upgrading. It is a **synthetic, credential-free profile**,
not a copied user's profile: v4/storageVersion 1, both branch tips, signed
assistant content, custom entry, retained-tail compaction, opaque details,
identity, list values and a usage row. Storage preserves its unknown details;
its invalid product checkpoint and incomplete settlement marker are explicitly
asserted as recovery cases, not successful compaction replay.

Additional portable, native and isolated malformed-checkpoint fixtures were
written through the old harness's compaction operation. The committed generator
and fixture README disclose that native blocks and product markers are synthetic
inputs, not real provider responses. Captured old-build contexts independently
check valid summary/tail replay, exclusion of summarized history and siblings,
native wire projection, and exactly-once failed-checkpoint recovery. Runtime
continuations across restart preserve the recovery locator, inode and original
byte prefix. The older genuine 0.87.1 runtime fixture remains in the suite.

These fixtures verify storage and runtime compatibility; they do not substitute
for authenticated application smoke tests.
