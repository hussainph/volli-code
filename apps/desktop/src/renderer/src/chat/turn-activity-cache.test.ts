import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { DynamicToolUIPart, UIMessage } from "ai";
import { ACTIVITY_METADATA_KEY } from "@volli/shared";
import { selectTurnActivity, type TurnActivityInput } from "./turn-activity";

// Every classification reads the part's descriptor exactly once, so counting
// descriptor reads counts classifications.
const descriptorReads = vi.hoisted(() => ({ count: 0 }));
vi.mock("@volli/shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@volli/shared")>();
  return {
    ...actual,
    readActivityDescriptor: (...args: Parameters<typeof actual.readActivityDescriptor>) => {
      descriptorReads.count += 1;
      return actual.readActivityDescriptor(...args);
    },
  };
});

function bash(id: string, command: string, done: boolean): DynamicToolUIPart {
  const base = {
    type: "dynamic-tool" as const,
    toolName: "volli.activity",
    toolCallId: id,
    toolMetadata: {
      [ACTIVITY_METADATA_KEY]: {
        kind: "run-command",
        nativeToolName: "bash",
        subject: { label: command, path: null, lineRange: null },
        outcome: null,
        startedAt: 100,
        endedAt: done ? 200 : null,
      },
    },
    input: { command },
  };
  return done
    ? { ...base, state: "output-available", output: {} }
    : { ...base, state: "input-available" };
}

function turn(parts: UIMessage["parts"]): TurnActivityInput {
  return {
    messages: [
      { id: "user", role: "user", parts: [{ type: "text", text: "go" }] },
      { id: "assistant", role: "assistant", parts },
    ],
    working: true,
    turnActive: true,
    projection: null,
    liveCompaction: null,
  };
}

const commands = [
  "git commit -m 'wip'",
  "pnpm --filter @volli/desktop test",
  "rg -n needle src",
  "git push origin HEAD",
  "vp run build",
  "ls -la",
];
const settled = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    bash(`call-${i}`, `${commands[i % commands.length]} ${"x".repeat(i % 7)}`, true),
  );

describe("turn activity classification memo", () => {
  beforeEach(() => {
    descriptorReads.count = 0;
  });

  it("classifies each settled call once across streamed chunks", () => {
    const calls = settled(50);
    const running = bash("call-live", "git commit -m 'done'", false);
    let reply = "";
    const results = [];
    for (let chunk = 0; chunk < 20; chunk += 1) {
      reply += "word ";
      // A streamed chunk: new message list and a new text part, same tool part objects.
      results.push(
        selectTurnActivity(
          "s",
          turn([...calls, running, { type: "text", text: reply, state: "streaming" }]),
        ),
      );
    }
    expect(descriptorReads.count).toBe(calls.length + 1);
    expect(new Set(results.map((result) => JSON.stringify(result))).size).toBe(1);
    expect(results[0]).toMatchObject({ activity: "git", word: "Committing" });
  });

  it("reclassifies only the part that changed, with output identical to a fresh walk", () => {
    const calls = settled(10);
    const { toolName, toolCallId, toolMetadata } = bash("call-live", "git", false);
    const streaming: DynamicToolUIPart = {
      type: "dynamic-tool",
      toolName,
      toolCallId,
      toolMetadata,
      state: "input-streaming",
      input: { command: "git" },
    };
    selectTurnActivity("s", turn([...calls, streaming]));
    descriptorReads.count = 0;
    const available = bash("call-live", "git push", false);
    const cached = selectTurnActivity("s", turn([...calls, available]));
    expect(descriptorReads.count).toBe(1);
    // Structurally equal but fresh objects bypass the memo entirely.
    const fresh = selectTurnActivity(
      "s",
      turn(structuredClone([...calls, available]) as UIMessage["parts"]),
    );
    expect(cached).toEqual(fresh);
    expect(cached).toMatchObject({ activity: "git", word: "Pushing" });
  });

  it("keys the memo on the session, so one part never leaks another session's key", () => {
    const part = bash("call-1", "ls", false);
    expect(selectTurnActivity("a", turn([part]))?.key).toBe("a:call:call-1");
    expect(selectTurnActivity("b", turn([part]))?.key).toBe("b:call:call-1");
  });

  it("reclassifies a part whose fields were edited in place", () => {
    const part = bash("call-1", "ls", false);
    expect(selectTurnActivity("s", turn([part]))).toMatchObject({ activity: "run" });
    (part as { input: unknown }).input = { command: "rg needle" };
    expect(selectTurnActivity("s", turn([part]))).toMatchObject({ activity: "search" });
  });
});
