// Turn what the agent collected into a markdown report a person can review.

import type { AgentResult } from "./agent.js";
import type { Finding } from "./scanner.js";

export function renderReport(repoName: string, result: AgentResult, findings: Finding[]): string {
  const out: string[] = [];
  out.push(`# PQC migration report for ${repoName}`, "");

  if (result.status !== "done") {
    out.push(`> The agent stopped early (${result.status}). This report may be incomplete.`, "");
  }

  out.push("## Summary", "", result.summary || "(no summary)", "");

  const classical = findings.filter((f) => f.category !== "pq-already");
  out.push(
    `Scanner candidates: ${classical.length}. Proposed changes: ${result.proposals.length}. Left as is: ${result.skipped.length}.`,
    "",
  );

  const order = { "key-exchange": 0, signature: 1 } as const;
  const proposals = [...result.proposals].sort(
    (a, b) => order[a.category] - order[b.category] || a.file.localeCompare(b.file) || a.line_start - b.line_start,
  );

  if (proposals.length) {
    out.push("## Proposed changes", "");
    proposals.forEach((p, i) => {
      const lines = p.line_end > p.line_start ? `${p.line_start}-${p.line_end}` : `${p.line_start}`;
      out.push(`### ${i + 1}. ${p.file}:${lines} (${p.category}, ${p.confidence} confidence)`, "");
      out.push(p.explanation, "");
      out.push("Current:", "", fence(p.current_code), "");
      out.push("Proposed:", "", fence(p.proposed_code), "");
      out.push(`Migration notes: ${p.migration_notes}`, "");
    });
  }

  if (result.skipped.length) {
    out.push("## Left as is", "");
    for (const s of result.skipped) out.push(`- ${s.file}:${s.line}. ${s.reason}`);
    out.push("");
  }

  const handled = new Set([
    ...result.proposals.map((p) => p.file),
    ...result.skipped.map((s) => s.file),
  ]);
  const untouched = classical.filter((f) => !handled.has(f.file));
  if (untouched.length) {
    out.push("## Scanner candidates the agent did not address", "");
    for (const f of untouched) out.push(`- ${f.file}:${f.line} ${f.primitive}`);
    out.push("");
  }

  out.push(
    "---",
    `Turns: ${result.turns}. Tokens: ${result.usage.inputTokens} in, ${result.usage.outputTokens} out, ${result.usage.cacheReadTokens} read from cache.`,
  );
  return out.join("\n") + "\n";
}

function fence(code: string): string {
  return "```ts\n" + code.replace(/\s+$/, "") + "\n```";
}
