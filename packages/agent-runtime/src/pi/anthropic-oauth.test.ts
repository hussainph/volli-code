import { normalizeContext } from "@earendil-works/pi-ai";
import { stream } from "@earendil-works/pi-ai/api/anthropic-messages";
import { getBuiltinModel } from "@earendil-works/pi-ai/providers/all";
import { describe, expect, it } from "vite-plus/test";

// Subscription requests for Claude Fable 5.2 need a Claude Code identity of at
// least 2.1.290 (pi#11969); Volli patched Pi up to 2.1.321 until Pi 1.6 shipped
// 2.1.322 itself. Exercise the installed Pi through the real Anthropic SDK and
// guard that floor, so a later Pi that regresses the identity fails here.
// The injected transport captures the request without credentials or network.
const CLAUDE_CODE_IDENTITY_FLOOR = [2, 1, 321] as const;

function atLeast(version: readonly number[], floor: readonly number[]): boolean {
  for (let index = 0; index < floor.length; index++) {
    const part = version[index] ?? 0;
    if (part !== floor[index]) return part > floor[index]!;
  }
  return true;
}

describe("Anthropic OAuth client identity", () => {
  it("advertises Claude Code 2.1.321 or newer on subscription requests", async () => {
    const requests: Request[] = [];
    const response = await stream(
      getBuiltinModel("anthropic", "claude-fable-5-1"),
      normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 0 }] }),
      {
        apiKey: "sk-ant-oat-test-token",
        maxRetries: 0,
        fetch: async (input, init) => {
          requests.push(new Request(input, init));
          return new Response(
            JSON.stringify({
              type: "error",
              error: { type: "invalid_request_error", message: "test" },
            }),
            { status: 400, headers: { "content-type": "application/json" } },
          );
        },
      },
    ).result();

    expect(response.stopReason).toBe("error");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe("https://api.anthropic.com/v1/messages?beta=true");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer sk-ant-oat-test-token");
    const userAgent = requests[0]?.headers.get("user-agent") ?? "";
    expect(userAgent).toMatch(/^claude-cli\/\d+\.\d+\.\d+$/u);
    const version = userAgent.slice("claude-cli/".length).split(".").map(Number);
    expect(atLeast(version, CLAUDE_CODE_IDENTITY_FLOOR)).toBe(true);
    expect(requests[0]?.headers.get("x-app")).toBe("cli");
  });
});
