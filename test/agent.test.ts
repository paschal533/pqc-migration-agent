import path from "node:path";
import { describe, expect, it } from "vitest";
import { contentForEcho, runAgent, SYSTEM_PROMPT, type AgentEvent } from "../src/agent.js";
import { fakeClient, message, toolUse } from "./fake-client.js";

const repo = path.join(__dirname, "..", "eval", "cases", "node-ecdh-session");

const proposal = {
  file: "src/session.ts",
  line_start: 4,
  line_end: 4,
  category: "key-exchange",
  current_code: "const ecdh = crypto.createECDH('prime256v1')",
  proposed_code: "// hybrid X25519 + ML-KEM-768",
  explanation: "ECDH is exposed to harvest-now-decrypt-later.",
  migration_notes: "Add @noble/post-quantum. Check the Node version.",
  confidence: "medium",
};

describe("runAgent", () => {
  it("runs tools, sends results back, and finishes with a summary", async () => {
    const { create, requests } = fakeClient([
      // Turn 1: two independent tool calls at once.
      message(
        [
          { type: "thinking", thinking: "", signature: "sig-1" },
          toolUse("t1", "scan_crypto", { subdir: "." }),
          toolUse("t2", "pqc_reference", { topic: "node-key-exchange" }),
        ],
        "tool_use",
      ),
      // Turn 2: one proposal.
      message([toolUse("t3", "propose_change", proposal)], "tool_use"),
      // Turn 3: done.
      message([{ type: "text", text: "Found one ECDH handshake and proposed a hybrid change." }], "end_turn"),
    ]);

    const events: AgentEvent[] = [];
    const result = await runAgent({ createMessage: create, repoPath: repo, onEvent: (e) => events.push(e) });

    expect(result.status).toBe("done");
    expect(result.turns).toBe(3);
    expect(result.summary).toBe("Found one ECDH handshake and proposed a hybrid change.");
    expect(result.proposals).toHaveLength(1);
    expect(result.usage).toEqual({ inputTokens: 300, outputTokens: 150, cacheReadTokens: 30, cacheWriteTokens: 0 });
    expect(result.messages).toHaveLength(6);

    // Request settings.
    expect(requests[0]).toMatchObject({
      model: "claude-opus-5-5",
      system: SYSTEM_PROMPT,
      output_config: { effort: "high" },
      cache_control: { type: "ephemeral" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    expect(requests[0].tools?.map((t) => ("name" in t ? t.name : ""))).toEqual([
      "list_files",
      "read_file",
      "scan_crypto",
      "pqc_reference",
      "propose_change",
      "skip_finding",
    ]);

    // Turn 2's request: the assistant turn went back unchanged (thinking
    // included), followed by ONE user message holding both tool results.
    const second = requests[1].messages;
    expect(second).toHaveLength(3);
    expect(second[1].role).toBe("assistant");
    expect((second[1].content as { type: string }[]).map((b) => b.type)).toEqual(["thinking", "tool_use", "tool_use"]);
    const results = second[2].content as { type: string; tool_use_id: string; is_error: boolean; content: string }[];
    expect(results.map((r) => r.tool_use_id)).toEqual(["t1", "t2"]);
    expect(results.every((r) => r.type === "tool_result" && !r.is_error)).toBe(true);
    expect(results[0].content).toContain("src/session.ts:4 node-ecdh");

    expect(events.filter((e) => e.type === "tool_call").map((e) => (e as { name: string }).name)).toEqual([
      "scan_crypto",
      "pqc_reference",
      "propose_change",
    ]);
  });

  it("turns a bad tool call into an error result the model can recover from", async () => {
    const { create, requests } = fakeClient([
      message([toolUse("t1", "read_file", { path: "../../package.json", start_line: 1, end_line: 0 })], "tool_use"),
      message([{ type: "text", text: "ok" }], "end_turn"),
    ]);
    const result = await runAgent({ createMessage: create, repoPath: repo });
    expect(result.status).toBe("done");
    const [toolResult] = requests[1].messages[2].content as { is_error: boolean; content: string }[];
    expect(toolResult.is_error).toBe(true);
    expect(toolResult.content).toMatch(/outside the repo/);
  });

  it("stops on a refusal and says so", async () => {
    const { create } = fakeClient([
      message([], "refusal", { stop_details: { type: "refusal", category: "cyber", explanation: null } }),
    ]);
    const result = await runAgent({ createMessage: create, repoPath: repo });
    expect(result.status).toBe("refusal");
    expect(result.summary).toContain("cyber");
  });

  it("stops after maxTurns", async () => {
    const loop = () => message([toolUse(`t${Math.random()}`, "list_files", { subdir: "." })], "tool_use");
    const { create } = fakeClient([loop(), loop(), loop()]);
    const result = await runAgent({ createMessage: create, repoPath: repo, maxTurns: 2 });
    expect(result.status).toBe("max_turns");
    expect(result.turns).toBe(2);
  });

  it("keeps what it collected when the API fails", async () => {
    let calls = 0;
    const create = async () => {
      calls++;
      if (calls === 1) return message([toolUse("t1", "propose_change", proposal)], "tool_use");
      throw new Error("529 overloaded");
    };
    const result = await runAgent({ createMessage: create, repoPath: repo });
    expect(result.status).toBe("api_error");
    expect(result.error).toBe("529 overloaded");
    expect(result.proposals).toHaveLength(1);
  });

  it("stops when shouldStop says the budget is spent", async () => {
    const loop = () => message([toolUse(`t${Math.random()}`, "list_files", { subdir: "." })], "tool_use");
    const { create, requests } = fakeClient([loop(), loop(), loop()]);
    const result = await runAgent({
      createMessage: create,
      repoPath: repo,
      shouldStop: (usage) => usage.outputTokens >= 100,
    });
    expect(result.status).toBe("budget");
    expect(requests).toHaveLength(2);
  });

  it("passes model and effort through", async () => {
    const { create, requests } = fakeClient([message([{ type: "text", text: "none" }], "end_turn")]);
    await runAgent({ createMessage: create, repoPath: repo, model: "claude-sonnet-5-5", effort: "medium" });
    expect(requests[0]).toMatchObject({ model: "claude-sonnet-5-5", output_config: { effort: "medium" } });
  });
});

describe("fix mode", () => {
  it("adds write_file and the fix-mode instructions only when asked", async () => {
    const { create, requests } = fakeClient([
      message([{ type: "text", text: "x" }], "end_turn"),
      message([{ type: "text", text: "x" }], "end_turn"),
    ]);
    await runAgent({ createMessage: create, repoPath: repo });
    await runAgent({ createMessage: create, repoPath: repo, fix: { originalRoot: repo, environmentNote: "NOTE-123" } });
    const names = (i: number) => requests[i].tools?.map((t) => ("name" in t ? t.name : ""));
    expect(names(0)).not.toContain("write_file");
    expect(names(1)).toContain("write_file");
    expect(requests[0].system).toBe(SYSTEM_PROMPT);
    expect(requests[1].system).toContain("Fix mode");
    expect(requests[1].system).toContain("NOTE-123");
  });
});

describe("contentForEcho", () => {
  it("leaves normal content alone", () => {
    const content = message([{ type: "text", text: "a" }, toolUse("t1", "list_files", { subdir: "." })], "tool_use")
      .content;
    expect(contentForEcho(content)).toBe(content);
  });

  it("drops thinking and tool_use from before the last fallback block", () => {
    const content = message(
      [
        { type: "thinking", thinking: "", signature: "a" },
        { type: "text", text: "partial" },
        toolUse("old", "list_files", { subdir: "." }),
        { type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-4-8" }, trigger: {} },
        toolUse("new", "scan_crypto", { subdir: "." }),
      ],
      "tool_use",
    ).content;
    const kept = contentForEcho(content).map((b) => (b.type === "tool_use" ? `tool_use:${b.id}` : b.type));
    expect(kept).toEqual(["text", "fallback", "tool_use:new"]);
  });
});
