import { describe, expect, it } from "vitest";
import type { AgentResult } from "../src/agent.js";
import { parseArgs } from "../src/cli.js";
import { renderReport } from "../src/report.js";
import { scanText } from "../src/scanner.js";
import { scoreAgent, type CaseExpectation } from "../src/score.js";
import type { Proposal } from "../src/tools.js";

const p = (file: string, category: Proposal["category"], line = 1): Proposal => ({
  file,
  line_start: line,
  line_end: line,
  category,
  current_code: "old()",
  proposed_code: "new()",
  explanation: "because",
  migration_notes: "check things",
  confidence: "medium",
});

describe("scoreAgent", () => {
  const exp: CaseExpectation = {
    scanner: [],
    mustPropose: [{ file: "src/a.ts", category: "key-exchange" }],
    allowFiles: ["test/a.test.ts"],
  };

  it("passes when every required proposal is there", () => {
    expect(scoreAgent({ proposals: [p("src/a.ts", "key-exchange")], skipped: [] }, exp)).toEqual({
      pass: true,
      problems: [],
    });
  });

  it("allows proposals for allowed files", () => {
    const r = scoreAgent({ proposals: [p("src/a.ts", "key-exchange"), p("test/a.test.ts", "signature")], skipped: [] }, exp);
    expect(r.pass).toBe(true);
  });

  it("fails on a missing proposal or the wrong category", () => {
    const r = scoreAgent({ proposals: [p("src/a.ts", "signature")], skipped: [] }, exp);
    expect(r.problems).toEqual(["missing key-exchange proposal for src/a.ts"]);
  });

  it("fails on proposals for files that need no change", () => {
    const r = scoreAgent({ proposals: [p("src/a.ts", "key-exchange"), p("src/other.ts", "signature", 9)], skipped: [] }, exp);
    expect(r.problems).toEqual(["unexpected proposal for src/other.ts:9"]);
  });

  it("fails a no-change case that got a proposal", () => {
    const none: CaseExpectation = { scanner: [], mustPropose: [], allowFiles: [], noChange: true };
    expect(scoreAgent({ proposals: [p("src/h.ts", "key-exchange")], skipped: [] }, none).pass).toBe(false);
    expect(scoreAgent({ proposals: [], skipped: [{ file: "src/h.ts", line: 2, reason: "already hybrid" }] }, none).pass).toBe(true);
  });
});

describe("renderReport", () => {
  const base: AgentResult = {
    status: "done",
    summary: "One handshake and one signature.",
    turns: 4,
    usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0 },
    proposals: [p("src/sign.ts", "signature", 3), p("src/kex.ts", "key-exchange", 7)],
    skipped: [{ file: "test/x.test.ts", line: 2, reason: "test only" }],
  };

  it("lists key exchange before signatures and shows skips", () => {
    const out = renderReport("demo", base, []);
    expect(out.indexOf("src/kex.ts:7")).toBeLessThan(out.indexOf("src/sign.ts:3"));
    expect(out).toContain("- test/x.test.ts:2. test only");
    expect(out).toContain("Tokens: 1000 in, 200 out");
  });

  it("lists scanner candidates the agent never addressed", () => {
    const findings = scanText("src/forgotten.ts", "nacl.box(m, n, pk, sk)");
    const out = renderReport("demo", base, findings);
    expect(out).toContain("did not address");
    expect(out).toContain("src/forgotten.ts:1");
  });

  it("warns when the run stopped early", () => {
    expect(renderReport("demo", { ...base, status: "max_turns" }, [])).toContain("stopped early (max_turns)");
  });
});

describe("parseArgs", () => {
  it("reads the repo and flags", () => {
    expect(parseArgs(["./repo", "--scan-only", "--effort", "medium"])).toMatchObject({
      repo: "./repo",
      scanOnly: true,
      effort: "medium",
      model: "claude-opus-5-5",
    });
  });

  it("needs a repo", () => {
    expect(() => parseArgs([])).toThrow(/Usage/);
  });
});
