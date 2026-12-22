// Run the eval set.
//
//   npx tsx eval/run-eval.ts                      offline: scanner and the two no-AI baselines, free
//   npx tsx --env-file=.env eval/run-eval.ts --live --case node-ecdh-session --max-dollars 1
//   npx tsx eval/run-eval.ts --live --max-dollars 10
//   npx tsx eval/run-eval.ts --live --resume eval/results/<run folder>
//
// Options: --trials N (runs per case, default 1), --model id, --effort level.
//
// Live runs save every case to its own JSON file (result, score, cost, time and
// the full transcript) the moment it finishes, and print a line for it. If the
// API fails or the spending limit is reached, finished cases are kept, and
// --resume carries on from where the run stopped.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { runAgent, DEFAULT_MODEL, type AgentResult, type Effort } from "../src/agent.js";
import { doNothing, ruleBaseline } from "../src/baselines.js";
import { checkApiAccess } from "../src/preflight.js";
import { estimateCost, formatDollars } from "../src/pricing.js";
import { scanRepo } from "../src/scanner.js";
import { scoreAgent, scoreScanner, type AgentScore, type CaseExpectation } from "../src/score.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const expected: Record<string, CaseExpectation> = JSON.parse(readFileSync(path.join(here, "expected.json"), "utf8"));

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const live = process.argv.includes("--live");
const only = flag("--case");
const resume = flag("--resume");

// A resumed run keeps the settings it started with, so its cases stay comparable.
const resumed: { model?: string; effort?: Effort; trials?: number } =
  resume && existsSync(path.join(resume, "run.json")) ? JSON.parse(readFileSync(path.join(resume, "run.json"), "utf8")) : {};
const model = resumed.model ?? flag("--model") ?? DEFAULT_MODEL;
const effort = (resumed.effort ?? flag("--effort") ?? "high") as Effort;
const trials = resumed.trials ?? Number(flag("--trials") ?? "1");
const maxDollars = Number(flag("--max-dollars") ?? "10");

interface SavedCase {
  case: string;
  trial: number;
  model: string;
  effort: Effort;
  status: AgentResult["status"];
  error?: string;
  pass: boolean;
  problems: string[];
  costDollars: number | null;
  durationMs: number;
  turns: number;
  usage: AgentResult["usage"];
  summary: string;
  proposals: AgentResult["proposals"];
  skipped: AgentResult["skipped"];
  transcript: AgentResult["messages"];
}

async function main(): Promise<void> {
  const names = Object.keys(expected).filter((n) => !only || n === only);
  if (names.length === 0) throw new Error(`No case named ${only}`);
  if (!Number.isInteger(trials) || trials < 1) throw new Error("--trials needs a whole number of 1 or more");
  if (!Number.isFinite(maxDollars) || maxDollars <= 0) throw new Error("--max-dollars needs a positive number");

  // Offline part: scanner and baselines. Free, and printed every time so the
  // agent's score is always read next to them.
  const offline: { name: string; scannerOk: boolean; scannerNote: string; nothing: AgentScore; rule: AgentScore }[] = [];
  for (const name of names) {
    const repo = path.join(here, "cases", name);
    const findings = await scanRepo(repo);
    const s = scoreScanner(findings, expected[name]);
    offline.push({
      name,
      scannerOk: s.ok,
      scannerNote: s.ok ? "" : `missing ${s.missing.join(", ")} unexpected ${s.unexpected.join(", ")}`,
      nothing: scoreAgent(doNothing(), expected[name], findings),
      rule: scoreAgent(await ruleBaseline(repo, findings), expected[name], findings),
    });
  }
  const count = (f: (o: (typeof offline)[number]) => boolean) => offline.filter(f).length;
  console.log(`Scanner exact: ${count((o) => o.scannerOk)}/${names.length}`);
  console.log(`Baseline, do nothing: ${count((o) => o.nothing.pass)}/${names.length}`);
  console.log(`Baseline, no-AI rule: ${count((o) => o.rule.pass)}/${names.length}`);

  if (!live) {
    console.log("\nAgent not run. Add --live to run it (uses your API key and costs money).");
    if (count((o) => o.scannerOk) !== names.length) process.exitCode = 1;
    return;
  }

  if (estimateCost(model, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }) === null) {
    throw new Error(`No prices known for ${model}, so the spending limit can't work. Add it to src/pricing.ts first.`);
  }

  const client = new Anthropic();
  await checkApiAccess(client, model);

  // Where this run's files go. --resume reuses an earlier folder.
  const runDir = resume
    ? path.resolve(resume)
    : path.join(here, "results", `${new Date().toISOString().replace(/[:.]/g, "-")}-${model}-${effort}`);
  mkdirSync(runDir, { recursive: true });
  if (!resume) writeFileSync(path.join(runDir, "run.json"), JSON.stringify({ model, effort, trials, maxDollars }, null, 2));
  console.log(`\nSaving each case to ${path.relative(process.cwd(), runDir)}`);
  console.log(`Spending limit: ${formatDollars(maxDollars)} for this run.\n`);

  const saved = loadSaved(runDir);
  let spent = saved.reduce((sum, c) => sum + (c.costDollars ?? 0), 0);
  if (saved.length) console.log(`Resuming: ${saved.length} finished case runs found, ${formatDollars(spent)} already spent.\n`);

  const jobs = names.flatMap((name) => Array.from({ length: trials }, (_, i) => ({ name, trial: i + 1 })));
  let stoppedForBudget = false;

  for (const [index, job] of jobs.entries()) {
    const file = path.join(runDir, `${job.name}.trial${job.trial}.json`);
    if (existsSync(file)) continue;
    if (spent >= maxDollars) {
      stoppedForBudget = true;
      break;
    }

    const repo = path.join(here, "cases", job.name);
    const findings = await scanRepo(repo);
    let result: AgentResult;
    try {
      result = await runAgent({
        createMessage: (p) => client.beta.messages.create(p),
        repoPath: repo,
        model,
        effort,
        // Stop mid-case too, so one long case can't blow through the limit.
        shouldStop: (usage) => spent + (estimateCost(model, usage) ?? 0) >= maxDollars,
      });
    } catch (err) {
      // runAgent already turns API errors into a status. Anything that lands
      // here is a bug, so record it and move on to the next case.
      const message = err instanceof Error ? err.message : String(err);
      console.log(`[${index + 1}/${jobs.length}] ${job.name} trial ${job.trial}  CRASH  ${message}`);
      continue;
    }

    const score = scoreAgent(result, expected[job.name], findings);
    const cost = estimateCost(model, result.usage);
    spent += cost ?? 0;
    const pass = score.pass && result.status === "done";
    const record: SavedCase = {
      case: job.name,
      trial: job.trial,
      model,
      effort,
      status: result.status,
      error: result.error,
      pass,
      problems: result.status === "done" ? score.problems : [`stopped: ${result.status}`, ...score.problems],
      costDollars: cost,
      durationMs: result.durationMs,
      turns: result.turns,
      usage: result.usage,
      summary: result.summary,
      proposals: result.proposals,
      skipped: result.skipped,
      transcript: result.messages,
    };

    // A case stopped by an API error or the limit is not saved, so --resume
    // runs it again instead of counting a half-finished run as a fail.
    if (result.status === "api_error" || result.status === "budget") {
      const why = result.status === "budget" ? "spending limit reached" : `API error: ${result.error}`;
      console.log(`[${index + 1}/${jobs.length}] ${job.name} trial ${job.trial}  NOT SAVED (${why})  ${formatDollars(cost)}`);
      if (result.status === "budget") {
        stoppedForBudget = true;
        break;
      }
      continue;
    }

    writeFileSync(file, JSON.stringify(record, null, 2));
    console.log(
      `[${index + 1}/${jobs.length}] ${job.name} trial ${job.trial}  ${pass ? "pass" : "FAIL"}  ` +
        `${result.turns} turns  ${(result.durationMs / 1000).toFixed(1)} s  ${formatDollars(cost)}  ` +
        `(total ${formatDollars(spent)} of ${formatDollars(maxDollars)})` +
        (pass ? "" : `\n      ${record.problems.join("; ")}`),
    );
  }

  const all = loadSaved(runDir);
  const summary = renderSummary(all, offline, names.length * trials);
  writeFileSync(path.join(runDir, "summary.md"), summary);
  console.log("\n" + summary);

  if (stoppedForBudget || all.length < jobs.length) {
    console.log(`Not every case finished. To carry on, run the same command with --resume "${path.relative(process.cwd(), runDir)}"`);
  }
}

function loadSaved(runDir: string): SavedCase[] {
  return readdirSync(runDir)
    .filter((f) => f.endsWith(".json") && f !== "run.json")
    .map((f) => JSON.parse(readFileSync(path.join(runDir, f), "utf8")) as SavedCase)
    .filter((c) => !only || c.case === only);
}

function renderSummary(
  all: SavedCase[],
  offline: { name: string; nothing: AgentScore; rule: AgentScore }[],
  planned: number,
): string {
  const passed = all.filter((c) => c.pass).length;
  const cost = all.reduce((s, c) => s + (c.costDollars ?? 0), 0);
  const seconds = all.reduce((s, c) => s + c.durationMs, 0) / 1000;
  const cases = offline.length;
  const out = [
    "# Eval summary",
    "",
    `Model ${all[0]?.model ?? model}, effort ${all[0]?.effort ?? effort}. ${all.length} of ${planned} case runs finished.`,
    "",
    "| Arm | Passed |",
    "|---|---|",
    `| Do nothing | ${offline.filter((o) => o.nothing.pass).length}/${cases} |`,
    `| No-AI rule | ${offline.filter((o) => o.rule.pass).length}/${cases} |`,
    `| Agent | ${passed}/${all.length} finished runs |`,
    "",
    `Agent cost ${formatDollars(cost)}, time ${seconds.toFixed(0)} s in total.`,
    "",
    "| Case | Trial | Result | Turns | Seconds | Cost | Problems |",
    "|---|---|---|---|---|---|---|",
    ...all
      .sort((a, b) => a.case.localeCompare(b.case) || a.trial - b.trial)
      .map(
        (c) =>
          `| ${c.case} | ${c.trial} | ${c.pass ? "pass" : "FAIL"} | ${c.turns} | ${(c.durationMs / 1000).toFixed(1)} | ${formatDollars(c.costDollars)} | ${c.problems.join("; ")} |`,
      ),
    "",
  ];
  return out.join("\n");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
