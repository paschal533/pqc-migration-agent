#!/usr/bin/env node
// Command line entry point.
//
//   pqc-agent <repo>                 run the agent and print a markdown report
//   pqc-agent <repo> --scan-only     run only the deterministic scanner (no API calls)
//   pqc-agent <repo> --out report.md write the report to a file
//   pqc-agent <repo> --verbose       print each tool call as it happens

import { promises as fs } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_MODEL, runAgent, type AgentEvent, type Effort } from "./agent.js";
import { renderReport } from "./report.js";
import { scanRepo } from "./scanner.js";

interface Args {
  repo: string;
  scanOnly: boolean;
  verbose: boolean;
  out?: string;
  model: string;
  effort: Effort;
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { repo: "", scanOnly: false, verbose: false, model: DEFAULT_MODEL, effort: "high" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--scan-only") args.scanOnly = true;
    else if (a === "--verbose" || a === "-v") args.verbose = true;
    else if (a === "--out") args.out = argv[++i];
    else if (a === "--model") args.model = argv[++i];
    else if (a === "--effort") args.effort = argv[++i] as Effort;
    else if (!a.startsWith("-") && !args.repo) args.repo = a;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!args.repo) throw new Error("Usage: pqc-agent <repo> [--scan-only] [--out file] [--verbose] [--model id] [--effort level]");
  return args;
}

export function formatEvent(event: AgentEvent): string | null {
  switch (event.type) {
    case "turn":
      return `\n--- turn ${event.turn} ---`;
    case "text":
      return `claude: ${event.text}`;
    case "tool_call":
      return `-> ${event.name} ${JSON.stringify(shorten(event.input))}`;
    case "tool_result": {
      const first = event.output.split("\n").slice(0, 3).join(" | ");
      return `<- ${event.name}${event.isError ? " (error)" : ""}: ${first.slice(0, 160)}`;
    }
    case "fallback":
      return `(fallback: ${event.from} declined, ${event.to} continued)`;
  }
}

function shorten(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    out[k] = typeof v === "string" && v.length > 60 ? `${v.slice(0, 57)}...` : v;
  }
  return out;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const repo = path.resolve(args.repo);
  const findings = await scanRepo(repo);

  if (args.scanOnly) {
    for (const f of findings) console.log(`${f.file}:${f.line}  [${f.priority}] ${f.primitive}  ${f.snippet}`);
    console.log(`\n${findings.length} finding(s).`);
    return;
  }

  // Credentials come from ANTHROPIC_API_KEY or an `ant auth login` profile.
  const client = new Anthropic();
  const result = await runAgent({
    createMessage: (params) => client.beta.messages.create(params),
    repoPath: repo,
    model: args.model,
    effort: args.effort,
    onEvent: (event) => {
      if (!args.verbose) return;
      const line = formatEvent(event);
      if (line) console.error(line);
    },
  });

  const report = renderReport(path.basename(repo), result, findings);
  if (args.out) {
    await fs.writeFile(args.out, report);
    console.error(`Report written to ${args.out}`);
  } else {
    console.log(report);
  }
  if (result.status !== "done") process.exitCode = 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).replace(/\.ts$/, ".js") ===
  new URL(import.meta.url).pathname.replace(/\.ts$/, ".js");
if (isMain) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
