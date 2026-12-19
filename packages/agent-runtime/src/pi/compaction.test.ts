import { MemorySessionRepo } from "../../test-fixtures/pi-0.99.2-memory";
import { DEFAULT_COMPACTION_SETTINGS } from "./harness-compaction";
import {
  type Branch,
  type CompactionEntry,
  type CustomEntry,
  type Entry,
  type MessageEntry,
  type Session,
} from "./harness-session";
import { type AgentMessage } from "@earendil-works/pi-agent-core";
import { type JsonValue } from "@earendil-works/chord/json";
import {
  createAssistantMessageEventStream,
  createModels,
  fauxProvider,
  getCurrentSystemPrompt,
  getCurrentTools,
  type AssistantMessage,
  type Model,
  type Models,
  type Tool,
  type TranscriptContext,
  type Usage,
} from "@earendil-works/pi-ai";
import { systemHead, withoutSystemMessages, withSystemHead } from "./transcript-context";
import { projectedContextTokens } from "./token-counting";
import { describe, expect, it } from "vite-plus/test";
import { composeFirstUserMessage } from "../prompt";
import {
  compactionDue,
  compactSession,
  contextMessages,
  contextWindowOf,
  conversationPath,
  estimatedContextTokens,
  type ConversationReader,
} from "./compaction";
import { piContext } from "./pi-context";
import { MAIN_BRANCH } from "./sidecar-storage";

const PROVIDER_ID = "anthropic";
const MODEL_ID = "claude-haiku-4-5";

function usage(overrides: Partial<Usage> = {}): Usage {
  return {
    input: 100,
    output: 20,
    cacheRead: 5,
    cacheWrite: 7,
    totalTokens: 132,
    cost: { input: 0.001, output: 0.002, cacheRead: 0, cacheWrite: 0, total: 0.003 },
    ...overrides,
  };
}

function assistant(text: string, overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "anthropic-messages",
    provider: PROVIDER_ID,
    model: MODEL_ID,
    usage: usage(),
    stopReason: "stop",
    timestamp: 0,
    ...overrides,
  };
}

function user(text: string): AgentMessage {
  return { role: "user", content: text, timestamp: 0 };
}

/** A tool-change system message as Pi's loop persists one (0.86): no text, one declaration. */
function toolDelta(name: string, timestamp: number): AgentMessage {
  return {
    role: "system",
    content: "",
    toolsAdded: [{ name, description: "a tool", parameters: { type: "object" } }],
    timestamp,
  };
}

let nextSeq = 0;

function messageEntry(message: AgentMessage): MessageEntry {
  nextSeq += 1;
  return {
    type: "message",
    id: `entry-${nextSeq}`,
    seq: nextSeq,
    parentId: null,
    timestamp: nextSeq,
    message,
  };
}

function customEntry(customType: string, data?: JsonValue): CustomEntry {
  nextSeq += 1;
  return {
    type: "custom",
    id: `entry-${nextSeq}`,
    seq: nextSeq,
    parentId: null,
    timestamp: nextSeq,
    customType,
    ...(data === undefined ? {} : { data }),
  };
}

/** Reads acceptance markers the way the runtime's own sidecar writes them. */
const reader: ConversationReader = {
  acceptedMessage: (entry) =>
    entry.customType === "accepted" ? (entry.data as unknown as AgentMessage) : undefined,
  replayable: (entry) =>
    entry.message.role !== "assistant" || (entry.message as AssistantMessage).stopReason === "stop",
};

/**
 * Scripts one reply per provider call, in order, retaining what each was sent.
 *
 * What is retained is the normalized transcript pi-ai 0.86 hands the provider,
 * as is: an assertion that wants the folded prompt, the resolved tools or the
 * bare conversation derives them with Pi's own `getCurrentSystemPrompt`,
 * `getCurrentTools` and `withoutSystemMessages`, and one that wants the
 * structure — how many system messages, where, whether the head is doubled —
 * reads the list itself. Folding here would hide the second kind: two identical
 * heads fold to one string (VC-421).
 */
function scriptedModels(replies: readonly string[], sent: TranscriptContext[] = []): Models {
  const faux = fauxProvider({
    api: "anthropic-messages",
    provider: PROVIDER_ID,
    models: [{ id: MODEL_ID }],
  });
  const models = createModels();
  let call = 0;
  models.setProvider({
    ...faux.provider,
    streamSimple: ((model: Model<string>, context: TranscriptContext) => {
      sent.push(context);
      const stream = createAssistantMessageEventStream();
      const text = replies[call++];
      const message: AssistantMessage = {
        ...assistant(text ?? ""),
        api: model.api,
        provider: model.provider,
        model: model.id,
        ...(text === undefined
          ? { stopReason: "error" as const, errorMessage: "no scripted reply", content: [] }
          : {}),
      };
      stream.push(
        text === undefined
          ? { type: "error", reason: "error", error: message }
          : { type: "done", reason: "stop", message },
      );
      stream.end(message);
      return stream;
    }) as typeof faux.provider.streamSimple,
  });
  return models;
}

async function memorySession(): Promise<Session> {
  return new MemorySessionRepo().create({}, piContext());
}

/**
 * The session's main branch, which Pi 0.85.0 made an explicit handle rather
 * than the implicit target of `Session.appendEntry` and `findEntriesOnBranch`.
 */
async function mainBranchOf(sidecar: Session): Promise<Branch> {
  const branch = await sidecar.branch(MAIN_BRANCH, piContext());
  if (branch === undefined) throw new Error("the memory session has no main branch");
  return branch;
}

describe("contextWindowOf", () => {
  it("reports a usable window", () => {
    expect(contextWindowOf({ contextWindow: 128_000.7 })).toBe(128_000);
  });

  it("reports nothing for a window no meter could divide by", () => {
    expect(contextWindowOf({ contextWindow: 0 })).toBeUndefined();
    expect(contextWindowOf({ contextWindow: Number.NaN })).toBeUndefined();
    expect(contextWindowOf({ contextWindow: -1 })).toBeUndefined();
  });
});

describe("estimatedContextTokens", () => {
  const model = scriptedModels([]).getModel(PROVIDER_ID, MODEL_ID)!;
  it("counts what a context holds without asking what the model measured", () => {
    expect(estimatedContextTokens([user("a".repeat(400))], model)).toBeGreaterThan(0);
    expect(estimatedContextTokens([], model)).toBeGreaterThanOrEqual(0);
  });

  it("ignores the stale usage a retained reply still carries", () => {
    // The one number an estimate of a *compacted* context must not start from:
    // the tail keeps the usage of the reply that overflowed, and reading it back
    // would report the window as full immediately after emptying it. Pi's own
    // `estimateContextTokens` would answer 200,000 here.
    const retained = assistant("short", { usage: usage({ input: 200_000, totalTokens: 200_000 }) });

    expect(estimatedContextTokens([retained], model)).toBeLessThan(100);
  });
});

describe("compactionDue", () => {
  it("applies Pi's reserve rule to measured occupancy", () => {
    const window = 100_000;
    const reserve = DEFAULT_COMPACTION_SETTINGS.reserveTokens;
    expect(compactionDue(window - reserve, window, DEFAULT_COMPACTION_SETTINGS)).toBe(false);
    expect(compactionDue(window - reserve + 1, window, DEFAULT_COMPACTION_SETTINGS)).toBe(true);
  });

  it("never compacts an unmeasured conversation", () => {
    expect(compactionDue(undefined, 1_000, DEFAULT_COMPACTION_SETTINGS)).toBe(false);
  });

  it("never compacts when compaction is switched off", () => {
    expect(compactionDue(999_999, 1_000, { ...DEFAULT_COMPACTION_SETTINGS, enabled: false })).toBe(
      false,
    );
  });
});

describe("conversationPath", () => {
  it("restores user messages that only a command marker holds", () => {
    const accepted = user("delivered through a command");
    const path = conversationPath(
      [
        customEntry("turn-marker"),
        // Pi 0.85.0 types `CustomEntry.data` as `JsonValue`; an `AgentMessage`
        // is JSON but is not declared as such, exactly as the runtime's own
        // marker write is.
        customEntry("accepted", accepted as unknown as JsonValue),
        messageEntry(assistant("answered")),
      ],
      reader,
    );

    expect(path.map((entry) => entry.type)).toEqual(["message", "message"]);
    expect(contextMessages(path)).toEqual([accepted, assistant("answered")]);
  });

  it("drops a message the attachment judged unreplayable", () => {
    const path = conversationPath(
      [
        messageEntry(user("start")),
        messageEntry(assistant("half-written", { stopReason: "aborted" })),
      ],
      reader,
    );

    expect(contextMessages(path)).toEqual([user("start")]);
  });

  it("passes an entry type it does not own through untouched", () => {
    const compaction: CompactionEntry = {
      type: "compaction",
      id: "compaction-1",
      seq: 99,
      parentId: null,
      timestamp: 99,
      summary: "what came before",
      retainedTail: [user("kept")],
      tokensBefore: 4_000,
      fromHook: false,
    };

    expect(conversationPath([compaction], reader)).toEqual([compaction]);
  });
});

describe("contextMessages", () => {
  it("elides everything before the last compaction entry", () => {
    const compaction = (id: string, summary: string): CompactionEntry => ({
      type: "compaction",
      id,
      seq: 0,
      parentId: null,
      timestamp: 0,
      summary,
      retainedTail: [user(`tail of ${summary}`)],
      tokensBefore: 1,
      fromHook: false,
    });
    const path: Entry[] = [
      messageEntry(user("first")),
      compaction("c1", "older"),
      messageEntry(user("second")),
      compaction("c2", "newer"),
      messageEntry(user("third")),
    ];

    const messages = contextMessages(path);

    expect(messages).toEqual([
      { role: "compactionSummary", summary: "newer", tokensBefore: 1, timestamp: 0 },
      user("tail of newer"),
      user("third"),
    ]);
  });

  it("prices a realistic opaque OpenAI checkpoint conservatively but bounded", () => {
    // The failure this guards is specific: a 2 MB `encrypted_content` blob run
    // through a tokenizer produces a number in the hundreds of thousands, and a
    // request budget built on it concludes a freshly compacted Session has no
    // room left — the exact outcome compaction exists to prevent.
    const opaque = "A1b2C3d4+/".repeat(200_000); // ~2 MB of base64-shaped state
    const retainedText = "the user asked about the parser bug. ".repeat(200);
    const entry: CompactionEntry = {
      type: "compaction",
      id: "c1",
      seq: 0,
      parentId: null,
      timestamp: 0,
      summary: "Provider-native context checkpoint.",
      retainedTail: [],
      tokensBefore: 250_000,
      details: {
        providerCompaction: {
          kind: "openai-responses",
          items: [
            {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: retainedText }],
            },
            { type: "compaction", id: "cpt_1", encrypted_content: opaque },
          ],
          model: MODEL_ID,
          compactedAt: 1,
        },
      } as unknown as JsonValue,
      fromHook: false,
    };
    const model = scriptedModels([]).getModel(PROVIDER_ID, MODEL_ID)!;
    const tokens = estimatedContextTokens(contextMessages([entry]), model);
    // Conservative: the checkpoint is never free, and the real text OpenAI
    // retained is counted rather than hidden behind a placeholder sentence.
    expect(tokens).toBeGreaterThan(estimatedContextTokens([user(retainedText)], model));
    // Bounded: well inside a small window, so the output ceiling and the
    // compaction threshold both still have room to work with.
    expect(tokens).toBeLessThan(100_000);
    // A small checkpoint is priced on what it actually serializes, so the cap
    // is a ceiling rather than a flat charge.
    const small = contextMessages([
      {
        ...entry,
        details: {
          providerCompaction: {
            kind: "openai-responses",
            items: [{ type: "compaction", id: "cpt_1", encrypted_content: "short" }],
            model: MODEL_ID,
            compactedAt: 1,
          },
        } as unknown as JsonValue,
      },
    ]);
    expect(estimatedContextTokens(small, model)).toBeLessThan(200);
  });

  it("does not replay a failed assistant message as conversation context", () => {
    expect(
      contextMessages([
        messageEntry(user("start")),
        messageEntry(assistant("failed", { stopReason: "aborted" })),
      ]),
    ).toEqual([user("start")]);
  });

  it("projects branch summaries and ignores custom entries like Pi 0.85.0", () => {
    const path: Entry[] = [
      {
        type: "branch_summary",
        id: "summary-1",
        parentId: null,
        seq: 1,
        timestamp: 10,
        fromId: "entry-1",
        summary: "work on the sibling branch",
        fromHook: false,
      },
      {
        type: "branch_summary",
        id: "summary-empty",
        parentId: "summary-1",
        seq: 2,
        timestamp: 11,
        fromId: null,
        summary: "",
        fromHook: false,
      },
      {
        type: "custom",
        id: "custom-1",
        parentId: "summary-empty",
        seq: 3,
        timestamp: 12,
        customType: "application.marker",
        data: { ignored: true },
      },
      messageEntry(user("carry on")),
    ];

    expect(contextMessages(path)).toEqual([
      {
        role: "branchSummary",
        summary: "work on the sibling branch",
        fromId: "entry-1",
        timestamp: 10,
      },
      user("carry on"),
    ]);
  });

  it("expands a retained tail without its reasoning, and everything after it whole (VC-242)", () => {
    // Keep-tail compaction is the shape the preserved-thinking doc names as
    // failing: the kept turns' reasoning was produced against the history the
    // summary replaced, so it fails behind it. The repair is the doc's own —
    // strip `thinking` and `redacted_thinking` from every turn carried across,
    // keep `text` and `tool_use` — and it is applied at the read, so an entry
    // written before the rule existed is expanded under it too. A reply made
    // AFTER the compaction is bound to the compacted context itself, and is
    // left exactly as the model produced it.
    const kept = assistant("the recent answer", {
      content: [
        { type: "thinking", thinking: "", thinkingSignature: "bound-to-the-full-history" },
        { type: "text", text: "the recent answer" },
        { type: "toolCall", id: "tc-1", name: "read", arguments: { path: "a.ts" } },
      ],
    });
    const later = assistant("after the summary", {
      content: [
        { type: "thinking", thinking: "", thinkingSignature: "bound-to-the-summary" },
        { type: "text", text: "after the summary" },
      ],
    });
    const entry: CompactionEntry = {
      type: "compaction",
      id: "c1",
      seq: 0,
      parentId: null,
      timestamp: 0,
      summary: "older history",
      retainedTail: [user("recent request"), kept],
      tokensBefore: 1,
      fromHook: false,
    };

    const messages = contextMessages([
      messageEntry(user("first")),
      entry,
      messageEntry(user("carry on")),
      messageEntry(later),
    ]);

    expect(messages).toEqual([
      { role: "compactionSummary", summary: "older history", tokensBefore: 1, timestamp: 0 },
      user("recent request"),
      {
        ...kept,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        content: [
          { type: "text", text: "the recent answer" },
          { type: "toolCall", id: "tc-1", name: "read", arguments: { path: "a.ts" } },
        ],
      },
      user("carry on"),
      later,
    ]);
    // The read is a projection, never an edit: Pi's durable entry still holds
    // the tail exactly as Pi wrote it.
    expect(entry.retainedTail[1]).toBe(kept);
    expect((entry.retainedTail[1] as AssistantMessage).content[0]?.type).toBe("thinking");
    expect((entry.retainedTail[1] as AssistantMessage).usage.totalTokens).toBe(132);
    expect((messages[2] as AssistantMessage).usage.totalTokens).toBe(0);
  });

  it("elides the Brief and the Turn Reminder the first message carried", () => {
    // "Everything before the last compaction entry" includes the first message,
    // and the first message is where Volli puts everything volatile it has to
    // say (VC-164): the Runtime Brief, and any Turn Reminder the Session's
    // measured facts earn. Both therefore end at the first compaction — the
    // Brief always did, and VC-156's dependency fact now shares its fate,
    // having moved out of the system prompt where it would have survived
    // forever. That is deliberate; `runtime.test.ts` carries the reasoning and
    // pins the same behaviour end to end.
    const opening = composeFirstUserMessage(
      {
        identity: { role: "ticket" },
        brief: { text: "VC-12 — read the marker." },
        tools: { tools: ["read"] },
        workspaceEnvironment: { dependencies: "absent", installCommand: "pnpm install" },
      },
      "start here",
    );
    // The real bytes, not a stand-in: this test fails the day a reminder is
    // given a delivery that outlives compaction without anyone saying so.
    expect(opening).toContain("BEGIN TICKET BRIEF");
    expect(opening).toContain("BEGIN WORKSPACE ENVIRONMENT");

    const path: Entry[] = [
      messageEntry(user(opening)),
      messageEntry(assistant("working on it")),
      {
        type: "compaction",
        id: "c1",
        seq: 0,
        parentId: null,
        timestamp: 0,
        summary: "read the marker, then report the token",
        retainedTail: [assistant("working on it")],
        tokensBefore: 200_000,
        fromHook: false,
      },
      messageEntry(user("carry on")),
    ];

    const admitted = JSON.stringify(contextMessages(path));

    expect(admitted).not.toContain("BEGIN TICKET BRIEF");
    expect(admitted).not.toContain("BEGIN WORKSPACE ENVIRONMENT");
    expect(admitted).toContain("read the marker, then report the token");
  });
});

describe("compactSession", () => {
  const settings = DEFAULT_COMPACTION_SETTINGS;

  /** A history long enough that Pi's cut point leaves something behind it. */
  function longPath(): MessageEntry[] {
    return [
      messageEntry(user("the original request")),
      messageEntry(assistant("a long early answer")),
      messageEntry(user("x".repeat(90_000))),
      messageEntry(assistant("the recent answer")),
    ];
  }

  it("appends a durable compaction entry and returns the elided context", async () => {
    const sidecar = await memorySession();
    const models = scriptedModels(["## Goal\nfinish the ticket"]);
    const model = models.getModel(PROVIDER_ID, MODEL_ID)!;
    const path = longPath();

    const outcome = await compactSession({ sidecar, path, models, model, settings });

    expect(outcome.kind).toBe("compacted");
    if (outcome.kind !== "compacted") return;
    expect(outcome.entry.type).toBe("compaction");
    expect(outcome.entry.summary).toContain("finish the ticket");
    expect(outcome.entry.tokensBefore).toBeGreaterThan(0);
    // Billed to the Session: the summarization call's own usage rides on the entry.
    expect(outcome.entry.usage).toEqual(usage());
    // And is reported in Volli's vocabulary, so a Session's total includes the
    // cost of keeping itself inside its own context window.
    expect(outcome.usage).toEqual({
      cause: "compaction",
      providerId: PROVIDER_ID,
      modelId: MODEL_ID,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 5,
      cacheWriteTokens: 7,
      costUsd: 0.003,
      costBasis: "catalog-estimate",
    });
    expect(outcome.entry.retainedTail).toEqual([path[2]?.message, path[3]?.message]);
    // The entry is a real one in the tree, not a marker: Pi can find it by type.
    expect(
      await mainBranchOf(sidecar).then((branch) =>
        branch.findEntries({ type: "compaction" }, piContext()),
      ),
    ).toEqual([outcome.entry]);
    // The early exchange is summarized away; the recent tail survives verbatim.
    expect(JSON.stringify(outcome.messages)).not.toContain("a long early answer");
    expect(JSON.stringify(outcome.messages)).toContain("the recent answer");
  });

  it("persists the tail its caller shaped, and expands the context from that (VC-242)", async () => {
    // The one shaping step the durable entry admits, and it exists for a byte
    // identity: whatever sits between the summary and the kept turns in the
    // live context has to be what a later attach reads back from the entry.
    // The runtime uses it to put restored skill resources INTO the entry; the
    // hook is handed Pi's tail and its answer is what is written and returned.
    const sidecar = await memorySession();
    const models = scriptedModels(["## Goal\nfinish the ticket"]);
    const model = models.getModel(PROVIDER_ID, MODEL_ID)!;
    const path = longPath();
    const handed: (readonly AgentMessage[])[] = [];

    const outcome = await compactSession({
      sidecar,
      path,
      models,
      model,
      settings,
      retainedTail: (tail) => {
        handed.push(tail);
        return [user("restored ahead of the tail"), ...tail];
      },
    });

    expect(outcome.kind).toBe("compacted");
    if (outcome.kind !== "compacted") return;
    expect(handed).toEqual([[path[2]?.message, path[3]?.message]]);
    expect(outcome.entry.retainedTail).toEqual([
      user("restored ahead of the tail"),
      path[2]?.message,
      path[3]?.message,
    ]);
    expect(outcome.messages.map((message) => message.role)).toEqual([
      "compactionSummary",
      "user",
      "user",
      "assistant",
    ]);
    expect(outcome.messages[1]).toEqual(user("restored ahead of the tail"));
    expect(
      await mainBranchOf(sidecar).then((branch) =>
        branch.findEntries({ type: "compaction" }, piContext()),
      ),
    ).toEqual([outcome.entry]);
  });

  it("prices tokensBefore once for a tool the sidecar declares beside the attachment's own", async () => {
    // The durable number on the entry, and the one the summary text quotes
    // to the model. The path is read off the sidecar, which never holds the
    // head but can hold a tool-change system message Pi persisted; priced
    // beside the attachment's own tools, that declaration used to count twice
    // (VC-421). A system message is not a cut point and
    // says nothing to the summarizer, so the only difference between the two
    // runs is the one declaration — and it must make none.
    //
    // No reply here carries a measurement: the projection would otherwise
    // read the last one and estimate only what follows it, which is the
    // shape of a fresh Session, not of one whose retained replies had their
    // usage cleared by an earlier compaction. This is the path the whole
    // request is estimated on, and the one the double count lived on.
    const unmeasured = usage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 });
    const tool: Tool = {
      name: "read_file",
      description: "Read a file from disk.",
      parameters: { type: "object", properties: {} } as Tool["parameters"],
    };
    const redeclared: AgentMessage = {
      role: "system",
      content: "",
      toolsAdded: [tool],
      timestamp: 0,
    };
    const compactWith = async (path: Entry[]) => {
      const sidecar = await memorySession();
      const models = scriptedModels(["## Goal\nfinish the ticket"]);
      const model = models.getModel(PROVIDER_ID, MODEL_ID)!;
      const outcome = await compactSession({
        sidecar,
        path,
        models,
        model,
        settings,
        systemPrompt: "You are the runtime.",
        tools: [tool],
      });
      expect(outcome.kind).toBe("compacted");
      return outcome.kind === "compacted" ? outcome.entry.tokensBefore : Number.NaN;
    };
    const plain = [
      messageEntry(user("the original request")),
      messageEntry(assistant("a long early answer", { usage: unmeasured })),
      messageEntry(user("x".repeat(90_000))),
      messageEntry(assistant("the recent answer", { usage: unmeasured })),
    ];
    const withDelta = [plain[0]!, plain[1]!, messageEntry(redeclared), ...plain.slice(2)];
    const before = await compactWith(plain);
    expect(before).toBeGreaterThan(0);
    expect(await compactWith(withDelta)).toBe(before);
  });

  it("prices tokensBefore as the transcript the live turn sends: the head, then the path", async () => {
    // The one spelling the estimator has (VC-421): the sidecar
    // conversation behind the attachment's head, composed here from the same
    // prompt and tools the native request carries in fields of its own. So
    // the durable number is the projection of exactly that array — prompt and
    // declarations inside, once — and a path priced with no prompt and no
    // tools is the bare conversation, as Pi would send it.
    const unmeasured = usage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 });
    const tool: Tool = {
      name: "read_file",
      description: "Read a file from disk.",
      parameters: { type: "object", properties: {} } as Tool["parameters"],
    };
    const path = [
      messageEntry(user("the original request")),
      messageEntry(assistant("a long early answer", { usage: unmeasured })),
      messageEntry(user("x".repeat(90_000))),
      messageEntry(assistant("the recent answer", { usage: unmeasured })),
    ];
    const compactWith = async (pair: { systemPrompt?: string; tools?: readonly Tool[] }) => {
      const sidecar = await memorySession();
      const models = scriptedModels(["## Goal\nfinish the ticket"]);
      const model = models.getModel(PROVIDER_ID, MODEL_ID)!;
      const outcome = await compactSession({ sidecar, path, models, model, settings, ...pair });
      expect(outcome.kind).toBe("compacted");
      return {
        model,
        tokensBefore: outcome.kind === "compacted" ? outcome.entry.tokensBefore : Number.NaN,
      };
    };
    const systemPrompt = "You are the runtime. ".repeat(40);
    const bare = await compactWith({});
    const headed = await compactWith({ systemPrompt, tools: [tool] });
    // Tools with no prompt: Pi's head for that is declarations under an empty
    // prompt, and costs the declarations alone.
    const toolsOnly = await compactWith({ tools: [tool] });
    const conversation = contextMessages(path);
    expect(bare.tokensBefore).toBe(projectedContextTokens(conversation, bare.model));
    expect(headed.tokensBefore).toBe(
      projectedContextTokens(
        withSystemHead(systemHead(systemPrompt, [tool]), conversation),
        headed.model,
      ),
    );
    expect(toolsOnly.tokensBefore).toBe(
      projectedContextTokens(withSystemHead(systemHead("", [tool]), conversation), toolsOnly.model),
    );
    expect(headed.tokensBefore).toBeGreaterThan(toolsOnly.tokensBefore);
    expect(toolsOnly.tokensBefore).toBeGreaterThan(bare.tokensBefore);
  });

  it("summarizes through a request that shares no prefix with the Session", async () => {
    // Why VC-164's "the compaction request itself reuses the parent's exact
    // prefix" was struck rather than implemented, pinned at the boundary where
    // it would have had to be implemented. Pi builds the summarization request
    // itself, and builds it to be standalone: its own system prompt, no tools,
    // and the history flattened into one <conversation> blob instead of the
    // message array — so there is no prefix here to share, and obtaining one
    // would mean reimplementing `compact()`, which is the single thing this
    // module exists to forbid.
    //
    // Failing this test means Pi changed its mind about that. It is then worth
    // re-reading the struck clause, not worth working around here.
    const sidecar = await memorySession();
    const sent: TranscriptContext[] = [];
    const models = scriptedModels(["## Goal\nfinish the ticket"], sent);
    const model = models.getModel(PROVIDER_ID, MODEL_ID)!;

    await compactSession({
      sidecar,
      path: longPath(),
      models,
      model,
      settings,
      // The attachment's own pair, which the summarization request must not
      // inherit: neither as a second head nor folded into Pi's prompt.
      systemPrompt: "You are the runtime.",
      tools: [
        {
          name: "read_file",
          description: "Read a file from disk.",
          parameters: { type: "object", properties: {} } as Tool["parameters"],
        },
      ],
    });

    expect(sent).toHaveLength(1);
    const [summarization] = sent;
    const transcript = summarization?.messages ?? [];
    // The real list, not a fold of it: exactly one system message, leading,
    // and it is Pi's summarizer prompt with no tools declared — nothing this
    // runtime composed or could compose, since the module hands `compact()` a
    // model and a path, never a prompt.
    expect(transcript.map((message) => message.role)).toEqual(["system", "user"]);
    expect(getCurrentTools(transcript)).toEqual([]);
    expect(getCurrentSystemPrompt(transcript)).toContain("summarization");
    expect(getCurrentSystemPrompt(transcript)).not.toContain("You are the runtime.");
    expect(withoutSystemMessages(transcript)).toHaveLength(1);
    expect(JSON.stringify(withoutSystemMessages(transcript))).toContain("<conversation>");
  });

  it("carries a persisted tool-change system message through compaction, never as a head", async () => {
    // The sidecar can hold system messages of its own: the tool-change deltas
    // Pi's loop persisted (0.86). They are conversation to a compaction, not
    // prompt — one in the kept region rides the retained tail verbatim, one in
    // the elided region is summarized with its neighbours, and neither is a
    // cut point or a second head on the summarization request. The head
    // itself is never on the path, so the transcript Pi sends the summarizer
    // leads with Pi's own prompt and nothing this runtime composed.
    const early = toolDelta("early_tool", 1);
    const late = toolDelta("late_tool", 2);
    const sidecar = await memorySession();
    const sent: TranscriptContext[] = [];
    const models = scriptedModels(["## Goal\nfinish the ticket"], sent);
    const model = models.getModel(PROVIDER_ID, MODEL_ID)!;
    const path = [
      messageEntry(user("the original request")),
      messageEntry(early),
      messageEntry(assistant("a long early answer")),
      messageEntry(user("x".repeat(90_000))),
      messageEntry(late),
      messageEntry(assistant("the recent answer")),
    ];

    const outcome = await compactSession({
      sidecar,
      path,
      models,
      model,
      settings,
      systemPrompt: "You are the runtime.",
    });

    expect(outcome.kind).toBe("compacted");
    if (outcome.kind !== "compacted") return;
    // The kept region, delta included, exactly as the sidecar holds it.
    expect(outcome.entry.retainedTail).toEqual([path[3]!.message, late, path[5]!.message]);
    expect(outcome.messages.map((message) => message.role)).toEqual([
      "compactionSummary",
      "user",
      "system",
      "assistant",
    ]);
    // The elided region went to the summarizer as conversation. The request
    // itself has one system message, leading, and it is Pi's: the early delta
    // is inside the <conversation> blob, not declared on the request.
    const [summarization] = sent;
    const transcript = summarization?.messages ?? [];
    expect(transcript.map((message) => message.role)).toEqual(["system", "user"]);
    expect(getCurrentTools(transcript)).toEqual([]);
    expect(getCurrentSystemPrompt(transcript)).not.toContain("You are the runtime.");
    expect(JSON.stringify(withoutSystemMessages(transcript))).toContain("a long early answer");
  });

  it("writes nothing when Pi finds nothing to compact", async () => {
    const sidecar = await memorySession();
    const models = scriptedModels([]);
    const model = models.getModel(PROVIDER_ID, MODEL_ID)!;

    expect(await compactSession({ sidecar, path: [], models, model, settings })).toEqual({
      kind: "skipped",
    });
    expect(await sidecar.findEntries(undefined, piContext())).toEqual([]);
  });

  it("writes nothing when summarization fails, and sanitizes what it reports", async () => {
    const sidecar = await memorySession();
    const models = scriptedModels([]);
    const model = models.getModel(PROVIDER_ID, MODEL_ID)!;

    const outcome = await compactSession({
      sidecar,
      path: longPath(),
      models,
      model,
      settings,
      customInstructions: "focus on the failing test",
    });

    expect(outcome.kind).toBe("failed");
    if (outcome.kind !== "failed") return;
    expect(outcome.message).toContain("Summarization failed");
    expect(await sidecar.findEntries(undefined, piContext())).toEqual([]);
    // The errored reply was still billed for its prompt, so the bill survives
    // the failure (VC-805).
    expect(outcome.usage).toEqual({
      cause: "compaction",
      providerId: PROVIDER_ID,
      modelId: MODEL_ID,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 5,
      cacheWriteTokens: 7,
      costUsd: 0.003,
      costBasis: "catalog-estimate",
    });
  });

  it("bills a split turn's history summary when its prefix summary fails (VC-805)", async () => {
    const sidecar = await memorySession();
    // History succeeds; the prefix request errors after being billed.
    const models = scriptedModels(["## Goal\nthe history"]);
    const model = models.getModel(PROVIDER_ID, MODEL_ID)!;
    // The cut lands on the long reply inside the second turn, so the turn is split.
    const path = [
      messageEntry(user("the original request")),
      messageEntry(assistant("an early answer")),
      messageEntry(user("the current request")),
      messageEntry(assistant("x".repeat(90_000))),
      messageEntry(assistant("the recent answer")),
    ];

    const outcome = await compactSession({ sidecar, path, models, model, settings });

    expect(outcome.kind).toBe("failed");
    if (outcome.kind !== "failed") return;
    expect(outcome.message).toContain("Turn prefix summarization failed");
    expect(await sidecar.findEntries(undefined, piContext())).toEqual([]);
    // Both requests, once each: the history summary and the failed prefix.
    expect(outcome.usage).toEqual({
      cause: "compaction",
      providerId: PROVIDER_ID,
      modelId: MODEL_ID,
      inputTokens: 200,
      outputTokens: 40,
      cacheReadTokens: 10,
      cacheWriteTokens: 14,
      costUsd: 0.006,
      costBasis: "catalog-estimate",
    });
  });

  it.each([
    { api: "openai-completions" },
    { api: "openai-responses" },
    { api: "anthropic-messages" },
  ] as const)(
    "sends one stable OpenCode Go session header on summarization through $api (VC-349 follow-up)",
    async ({ api }) => {
      const GO_PROVIDER = "opencode-go";
      const GO_MODEL = `go-${api}`;
      const seen: Array<Record<string, string> | undefined> = [];
      const faux = fauxProvider({ api, provider: GO_PROVIDER, models: [{ id: GO_MODEL }] });
      const models = createModels();
      let call = 0;
      models.setProvider({
        ...faux.provider,
        streamSimple: ((
          model: Model<string>,
          _context: TranscriptContext,
          options?: { headers?: Record<string, string> },
        ) => {
          seen.push(options?.headers);
          const stream = createAssistantMessageEventStream();
          const text = [
            "## Goal\nfirst summary",
            "## Goal\nsecond summary",
            "## Goal\nthird summary",
          ][call++];
          const message: AssistantMessage = {
            ...assistant(text ?? ""),
            api: model.api,
            provider: model.provider,
            model: model.id,
            ...(text === undefined
              ? { stopReason: "error" as const, errorMessage: "no scripted reply", content: [] }
              : {}),
          };
          stream.push(
            text === undefined
              ? { type: "error", reason: "error", error: message }
              : { type: "done", reason: "stop", message },
          );
          stream.end(message);
          return stream;
        }) as typeof faux.provider.streamSimple,
      });
      const model = models.getModel(GO_PROVIDER, GO_MODEL)!;

      // Two compactions in one conversation share the header; a third in
      // another conversation sends a different one. The value is the opaque
      // sidecar id, never prompt material or a credential.
      const firstSidecar = await memorySession();
      const first = await compactSession({
        sidecar: firstSidecar,
        path: longPath(),
        models,
        model,
        settings,
        sessionId: "sidecar-1",
      });
      expect(first.kind).toBe("compacted");
      const secondSidecar = await memorySession();
      const second = await compactSession({
        sidecar: secondSidecar,
        path: longPath(),
        models,
        model,
        settings,
        sessionId: "sidecar-1",
      });
      expect(second.kind).toBe("compacted");
      const thirdSidecar = await memorySession();
      const third = await compactSession({
        sidecar: thirdSidecar,
        path: longPath(),
        models,
        model,
        settings,
        sessionId: "sidecar-2",
      });
      expect(third.kind).toBe("compacted");

      expect(seen).toHaveLength(3);
      expect(seen[0]?.["x-opencode-session"]).toBe("sidecar-1");
      expect(seen[1]?.["x-opencode-session"]).toBe("sidecar-1");
      expect(seen[2]?.["x-opencode-session"]).toBe("sidecar-2");
    },
  );

  it("does not send the OpenCode Go session header to an unrelated provider", async () => {
    const seen: Array<Record<string, string> | undefined> = [];
    const faux = fauxProvider({
      api: "anthropic-messages",
      provider: PROVIDER_ID,
      models: [{ id: MODEL_ID }],
    });
    const models = createModels();
    models.setProvider({
      ...faux.provider,
      streamSimple: ((
        model: Model<string>,
        _context: TranscriptContext,
        options?: { headers?: Record<string, string> },
      ) => {
        seen.push(options?.headers);
        const stream = createAssistantMessageEventStream();
        const message: AssistantMessage = {
          ...assistant("## Goal\nfinish the ticket"),
          api: model.api,
          provider: model.provider,
          model: model.id,
        };
        stream.push({ type: "done", reason: "stop", message });
        stream.end(message);
        return stream;
      }) as typeof faux.provider.streamSimple,
    });
    const model = models.getModel(PROVIDER_ID, MODEL_ID)!;
    const sidecar = await memorySession();

    const outcome = await compactSession({
      sidecar,
      path: longPath(),
      models,
      model,
      settings,
      sessionId: "sidecar-1",
    });

    expect(outcome.kind).toBe("compacted");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.["x-opencode-session"]).toBeUndefined();
  });

  it("uses Pi's fresh summary routing id when the caller supplies no stable session id", async () => {
    const GO_PROVIDER = "opencode-go";
    const GO_MODEL = "go-model";
    const seen: Array<Record<string, string> | undefined> = [];
    const faux = fauxProvider({
      api: "openai-completions",
      provider: GO_PROVIDER,
      models: [{ id: GO_MODEL }],
    });
    const models = createModels();
    models.setProvider({
      ...faux.provider,
      streamSimple: ((
        model: Model<string>,
        _context: TranscriptContext,
        options?: { headers?: Record<string, string> },
      ) => {
        seen.push(options?.headers);
        const stream = createAssistantMessageEventStream();
        const message: AssistantMessage = {
          ...assistant("## Goal\nfinish the ticket"),
          api: model.api,
          provider: model.provider,
          model: model.id,
        };
        stream.push({ type: "done", reason: "stop", message });
        stream.end(message);
        return stream;
      }) as typeof faux.provider.streamSimple,
    });
    const model = models.getModel(GO_PROVIDER, GO_MODEL)!;
    const sidecar = await memorySession();

    const outcome = await compactSession({ sidecar, path: longPath(), models, model, settings });

    expect(outcome.kind).toBe("compacted");
    expect(seen).toHaveLength(1);
    // Pi 1.4 applies routing headers to Models requests too. The retained
    // summarizer creates a fresh request id; no durable Session id is invented.
    expect(seen[0]?.["x-opencode-session"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  });
});
