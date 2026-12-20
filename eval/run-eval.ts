// Run the eval set.
//
//   npm run eval                 scanner only, offline, free
//   npm run eval -- --live       also run the agent on every case (uses your API key, costs money)
//   npm run eval -- --live --case node-ecdh-session
//
// Live runs print a table of which cases passed and why the others did not.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { runAgent, DEFAULT_MODEL, type Effort } from "../src/agent.js";
import { scanRepo } from "../src/scanner.js";
import { scoreAgent, scoreScanner, type CaseExpectation } from "../src/score.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const expected: Record<string, CaseExpectation> = JSON.parse(
  readFileSync(path.join(here, "expected.json"), "utf8"),
);

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const live = process.argv.includes("--live");
const only = flag("--case");
const model = flag("--model") ?? DEFAULT_MODEL;
const effort = (flag("--effort") ?? "high") as Effort;

async function main(): Promise<void> {
  const names = Object.keys(expected).filter((n) => !only || n === only);
  if (names.length === 0) throw new Error(`No case named ${only}`);

  const client = live ? new Anthropic() : null;
  let scannerOk = 0;
  let agentOk = 0;
  const rows: string[] = [];
  let tokensIn = 0;
  let tokensOut = 0;

  for (const name of names) {
    const repo = path.join(here, "cases", name);
    const findings = await scanRepo(repo);
    const s = scoreScanner(findings, expected[name]);
    if (s.ok) scannerOk++;

    let agentCell = "-";
    let detail = s.ok ? "" : `scanner missing ${s.missing.join(", ")} unexpected ${s.unexpected.join(", ")}`;

    if (client) {
      const result = await runAgent({
        createMessage: (p) => client.beta.messages.create(p),
        repoPath: repo,
        model,
        effort,
      });
      tokensIn += result.usage.inputTokens;
      tokensOut += result.usage.outputTokens;
      const a = scoreAgent(result, expected[name]);
      if (a.pass && result.status === "done") agentOk++;
      agentCell = a.pass && result.status === "done" ? "pass" : "FAIL";
      const extra = result.status === "done" ? a.problems : [`stopped: ${result.status}`, ...a.problems];
      detail = [detail, ...extra].filter(Boolean).join("; ");
      agentCell += ` (${result.proposals.length} proposed, ${result.skipped.length} skipped)`;
    }

    rows.push(`| ${name} | ${s.ok ? "pass" : "FAIL"} | ${agentCell} | ${detail} |`);
  }

  console.log("| Case | Scanner | Agent | Notes |");
  console.log("|---|---|---|---|");
  for (const r of rows) console.log(r);
  console.log("");
  console.log(`Scanner: ${scannerOk}/${names.length} cases exact.`);
  if (client) {
    console.log(`Agent: ${agentOk}/${names.length} cases passed with ${model} at effort ${effort}.`);
    console.log(`Tokens: ${tokensIn} in, ${tokensOut} out.`);
  } else {
    console.log("Agent: not run. Add --live to run it (uses your API key).");
  }
  if (scannerOk !== names.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
