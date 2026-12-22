import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Usage } from "../src/agent.js";
import { doNothing, ruleBaseline } from "../src/baselines.js";
import { estimateCost } from "../src/pricing.js";
import { scanRepo } from "../src/scanner.js";
import { scoreAgent, type CaseExpectation } from "../src/score.js";

const evalDir = path.join(__dirname, "..", "eval");
const expected: Record<string, CaseExpectation> = JSON.parse(readFileSync(path.join(evalDir, "expected.json"), "utf8"));

async function scoreArm(arm: "nothing" | "rule"): Promise<number> {
  let passed = 0;
  for (const [name, exp] of Object.entries(expected)) {
    const repo = path.join(evalDir, "cases", name);
    const findings = await scanRepo(repo);
    const collected = arm === "nothing" ? doNothing() : await ruleBaseline(repo, findings);
    if (scoreAgent(collected, exp, findings).pass) passed++;
  }
  return passed;
}

describe("baselines on the synthetic eval", () => {
  // These numbers go in the README. If a change to the cases or the grader
  // moves them, this test makes sure the README gets updated too.
  it("doing nothing passes only the two cases with no crypto at all", async () => {
    expect(await scoreArm("nothing")).toBe(2);
  });

  it("the no-AI rule fails exactly the three cases that need reading the code", async () => {
    // test-code-only, ssh-hybrid-preferred and hidden-kex-config
    expect(await scoreArm("rule")).toBe(19);
  });
});

describe("estimateCost", () => {
  const usage: Usage = { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 0 };

  it("prices a known model", () => {
    // $4 input + $2 output + $0.20 cache read
    expect(estimateCost("claude-opus-5-5", usage)).toBeCloseTo(6.2);
  });

  it("returns null for a model it has no price for", () => {
    expect(estimateCost("some-future-model", usage)).toBeNull();
  });
});
