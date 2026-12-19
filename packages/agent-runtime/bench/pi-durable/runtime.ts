/**
 * Fixture-only AgentRuntime substrate for durability benchmarks (VC-497).
 * No production wiring or exports; it never changes existing sidecars or the
 * default runtime. Its deliberately limited surface is not production parity.
 */
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  AgentDoc,
  ConversationBusy,
  createRegistry,
  Harness,
  LiveDoc,
  type Cursor,
  type EntryRecord,
  type LiveState,
  type SubmissionRecord,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { Models } from "@earendil-works/pi-ai/models";
import type { AgentRuntime, RuntimeAttachmentHandle, SessionRuntimeSpec } from "@volli/shared";
import { composeSystemPrompt } from "../../src/prompt.ts";
import {
  cursorFor,
  cursorPosition,
  observationKey,
  projectRecords,
  turnIdFor,
} from "./projection.ts";
import { spikeTools, type SpikeToolProbe } from "./tools.ts";

const context = BACKGROUND_CONTEXT;
const owners = new Set<string>();
export interface DurableSpikeOptions {
  enabled: boolean;
  fallback: AgentRuntime;
  models: Models;
  /** New checkpoint file per Session, NEVER a legacy Pi sidecar. */
  checkpointPath(sessionId: string): string;
  probe?: SpikeToolProbe;
  /**
   * A revision of the root conversation's `pi.live` reached storage. Since
   * pi-durable 1.5, streamed answers and running tool output are deferred
   * commits that watches see before storage, so a crash probe waits for this.
   */
  onStoredLive?(live: LiveState): void;
}

export function createDurableSpikeRuntime(options: DurableSpikeOptions): AgentRuntime {
  if (!options.enabled) return options.fallback;
  return {
    inspectModelAccess: (input) => options.fallback.inspectModelAccess(input),
    completeUtility: (input) => options.fallback.completeUtility(input),
    startSession: async (spec) => {
      if (spec.identity.role !== "ticket") return options.fallback.startSession(spec);
      if (
        spec.recovery ||
        spec.carry ||
        spec.promptResources?.length ||
        spec.signal ||
        spec.model.reasoningLevel !== "off"
      ) {
        throw new Error(
          "Spike cannot reopen legacy recovery, carry resources, or honor attachment cancellation",
        );
      }
      return openAttachment(spec, options);
    },
  };
}

async function openAttachment(
  spec: SessionRuntimeSpec,
  options: DurableSpikeOptions,
): Promise<RuntimeAttachmentHandle> {
  const extension = spikeTools(spec, options.probe);
  const path = resolve(options.checkpointPath(spec.identity.sessionId));
  if (owners.has(path)) throw new Error("Checkpoint store already owned in this process");
  owners.add(path);
  let harness: Harness;
  let storage: Awaited<ReturnType<typeof openNodeSqliteStorage>> | undefined;
  try {
    await mkdir(dirname(path), { recursive: true });
    storage = await openNodeSqliteStorage(path);
    const registry = createRegistry();
    registry.install(extension);
    harness = await Harness.open(
      storage,
      {
        models: options.models,
        registry,
        settings: {
          toolExecution: "sequential",
          // Since pi-durable 1.6 a model request in flight at a crash is a failed
          // attempt, never silently resent: one quick retry resumes the stream.
          retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 },
          compaction: { enabled: false, backgroundTokens: 0 },
        },
        env: ({ cwd }) => new NodeExecutionEnv({ cwd: cwd ?? spec.workspacePath }),
      },
      context,
    );
  } catch (error) {
    await storage?.close(context);
    owners.delete(path);
    throw error;
  }
  try {
    const root = await harness.root(context, {
      agent: {
        model: { provider: spec.model.providerId, modelId: spec.model.modelId },
        cwd: spec.workspacePath,
        tools: extension.tools,
        thinkingLevel: "off",
        instructions: composeSystemPrompt({ role: spec.identity.role, tools: spec.tools }),
      },
    });
    // root() ignores options after reopen: fail closed if a caller changed frozen membership.
    const storedAgent = await harness.snapshot(AgentDoc, root.id, context);
    if (
      !Array.isArray(storedAgent?.tools) ||
      JSON.stringify(storedAgent.tools) !== JSON.stringify(spec.tools.tools)
    ) {
      throw new Error("Checkpoint's frozen tools disagree with Session birth surface");
    }
    // watchEvents() is gone (pi-durable 1.5): deltas come from the conversation
    // view's `pi.live` partial, diffed against what this attachment already sent.
    const watch = await root.watch(context, { min: 1 });
    let closed = false;
    let failed: unknown;
    const stored = harness.observeCommits({
      advance: (publication) => {
        for (const change of publication.changes)
          if (
            change.type === "document" &&
            change.kind === "change" &&
            change.conversationId === root.id &&
            change.record.kind === LiveDoc.definition.kind
          )
            options.onStoredLive?.(change.value as LiveState);
      },
      // Close ends it `failed` ("session closed"); anything else is a real fault.
      end: (end) => {
        if (!closed && "error" in end) failed ??= end.error;
      },
    });
    const seen = new Set<string>();
    const records = () =>
      harness.commit(async () => {
        const entries: EntryRecord[] = [];
        const submissions: SubmissionRecord[] = [];
        let cursor: Cursor | undefined;
        do {
          const page = await storage!.scanEntries(
            { conversationId: root.id },
            256,
            cursor,
            context,
          );
          entries.push(...page.items);
          cursor = page.next;
        } while (cursor);
        do {
          const page = await storage!.scanSubmissions(
            { conversationId: root.id },
            256,
            cursor,
            context,
          );
          submissions.push(...page.items);
          cursor = page.next;
        } while (cursor);
        return projectRecords(spec.identity.sessionId, entries, submissions);
      }, context);
    let deliveryLine = Promise.resolve();
    const closedTurns = new Set<string>();
    const settledPartials = new Set<string>();
    // Per partial content block: how much of its text this attachment already sent.
    const sent = new Map<string, number>();
    const flushNow = async () => {
      const projection = await records();
      for (const observation of projection.observations) {
        const key = observationKey(observation);
        if (key && seen.has(key)) continue;
        await spec.observer(observation);
        if (key) seen.add(key); // acknowledge only AFTER the product sink commits
        if (observation.kind === "turn" && observation.state !== "started")
          closedTurns.add(observation.turnId);
        if (observation.kind === "message-settled")
          settledPartials.add(`${observation.turnId}:${observation.occurredAt}`);
      }
    };
    const flush = () => {
      deliveryLine = deliveryLine.then(flushNow);
      return deliveryLine;
    };
    watch.start(async (call) => {
      if (call.kind !== "value") {
        failed ??= call.error;
        return;
      }
      // Track identity from this serialized value, never from newer live state.
      // Whole-history repair may have already settled an old value's message:
      // suppress its late deltas instead of emitting after the settled row.
      const live = call.value.docs[LiveDoc.definition.kind] as LiveState | undefined;
      const input = live?.run?.inputs[0];
      const partial = live?.generation?.message;
      deliveryLine = deliveryLine.then(async () => {
        if (input !== undefined && partial?.role === "assistant") {
          const turnId = turnIdFor(spec.identity.sessionId, input);
          const message = `${turnId}:${partial.timestamp}`;
          if (!closedTurns.has(turnId) && !settledPartials.has(message))
            for (const [index, block] of partial.content.entries()) {
              const text =
                block.type === "text"
                  ? block.text
                  : block.type === "thinking"
                    ? block.thinking
                    : undefined;
              if (text === undefined) continue;
              const key = `${message}:${index}`;
              const from = sent.get(key) ?? 0;
              if (text.length <= from) continue;
              sent.set(key, text.length);
              await spec.observer({
                kind: "delta",
                turnId,
                channel: block.type === "text" ? "text" : "reasoning",
                text: text.slice(from),
              });
            }
        }
        await flushNow();
      });
      try {
        await deliveryLine;
      } catch (error) {
        failed = error;
        throw error;
      }
    });
    await flush();
    harness.resume();
    return {
      // Intentionally not masquerading as RuntimeRecoveryRef.runtime="pi"; no disk format migration.
      recovery: undefined,
      submitUserMessage: async (
        text,
        delivery = "queue",
        commandId,
        images,
        resources,
        settle = "turn",
      ) => {
        if (closed) return { kind: "rejected", reason: "closed", message: "Attachment closed" };
        if (failed) throw failed;
        if (!commandId || images?.length || resources?.length)
          throw new Error("Spike requires a Command ID and text-only input");
        if (delivery === "replace")
          return {
            kind: "rejected",
            reason: "replace-unsupported",
            message: "Spike does not replace",
          };
        // Only one run at a time: queued input grouping needs explicit product Turn semantics.
        const previous = await storage!.submissionByRequest(root.id, commandId, context);
        let submission;
        try {
          submission = await root.submit(
            { type: "input", content: text, requestId: commandId, whenBusy: "reject" },
            context,
          );
        } catch (error) {
          if (error instanceof ConversationBusy)
            return {
              kind: "rejected",
              reason: "busy-unsupported",
              message: "Spike does not queue or steer a busy run",
            };
          throw error;
        }
        if (settle === "turn") await submission.wait(context);
        await flush();
        if (failed) throw failed;
        return {
          kind: "delivered",
          delivery: "prompt",
          ...(settle === "opened" && !previous ? { turnOpened: true } : {}),
        };
      },
      selectModel: async (selection) => {
        if (closed) return { kind: "rejected", reason: "closed", message: "Attachment closed" };
        if ((await harness.inspect(context)).tasks.length)
          return { kind: "rejected", reason: "busy-unsupported", message: "Busy" };
        if (selection.reasoningLevel !== "off")
          return {
            kind: "rejected",
            reason: "reasoning-unsupported",
            message: "Spike is reasoning-off only",
          };
        if (!options.models.getModel(selection.providerId, selection.modelId))
          return { kind: "rejected", reason: "model-unavailable", message: "Model unavailable" };
        await root.configure(
          { model: { provider: selection.providerId, modelId: selection.modelId } },
          context,
        );
        return { kind: "selected" };
      },
      retry: async () => ({
        kind: "rejected",
        reason: "retry-unavailable",
        message: "Spike only tests Command retries with the same requestId",
      }),
      compact: async () => ({
        kind: "rejected",
        reason: "summary-failed",
        message: "Compaction parity is tested separately; disabled in this adapter",
      }),
      interrupt: async () => {
        await root.abort(context);
        await flush();
      },
      close: async () => {
        if (closed) return;
        closed = true;
        try {
          stored.detach();
          await watch.stop();
          await harness.close(context);
        } finally {
          owners.delete(path);
        }
      },
      reconcile: async (cursor) => {
        const projection = await records();
        const position = cursorPosition(spec.identity.sessionId, cursor);
        if (position > projection.observations.length)
          throw new Error("Cursor exceeds spike history");
        return {
          cursor: cursorFor(spec.identity.sessionId, projection.observations.length),
          observations: projection.observations.slice(position),
          receipts: projection.receipts,
        };
      },
    };
  } catch (error) {
    await harness.close(context);
    owners.delete(path);
    throw error;
  }
}
