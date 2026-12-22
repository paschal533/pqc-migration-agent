// Build the labelling sheet for the real-repo eval.
//
//   npx tsx eval/real/make-sites.ts <folder with the repos checked out>
//
// Each repo in repos.json must be checked out at its commit in
// <folder>/<name>. The script runs the scanner and writes sites.csv: one row
// per finding in code that looks shipped (not tests, examples or scripts),
// with the label columns left empty for a person to fill in by hand.

import { writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { scanRepoDetailed } from "../../src/scanner.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repos: { name: string; url: string; commit: string }[] = JSON.parse(readFileSync(path.join(here, "repos.json"), "utf8"));

/** Rough split by folder name. Good enough to sort the sheet, not to grade. */
export const NOT_SHIPPED = /(^|\/)(test|tests|__tests__|spec|specs|e2e|interop|example|examples|demo|benchmarks?|bench|fixtures?|mocks?|scripts)(\/|$)|\.(test|spec)\.[cm]?[jt]sx?$/;

const csv = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;

async function main(): Promise<void> {
  const folder = process.argv[2];
  if (!folder) throw new Error("Usage: npx tsx eval/real/make-sites.ts <folder with the repos>");
  const rows = [["id", "repo", "file", "line", "rule", "category", "snippet", "link", "real_use", "action", "label_category", "why"].join(",")];
  const counts: string[] = [];

  for (const repo of repos) {
    const dir = path.join(folder, repo.name);
    const head = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    if (head !== repo.commit) throw new Error(`${repo.name} is at ${head}, expected ${repo.commit}`);
    const scan = await scanRepoDetailed(dir);
    const classical = scan.findings.filter((f) => f.category !== "pq-already");
    const shipped = classical.filter((f) => !NOT_SHIPPED.test(f.file));
    counts.push(
      `${repo.name}: ${classical.length} findings, ${shipped.length} in shipped code, ${scan.findings.length - classical.length} PQ markers` +
        (scan.truncated ? ", file limit hit" : "") +
        (scan.skippedLarge.length ? `, ${scan.skippedLarge.length} large files skipped` : ""),
    );
    shipped.forEach((f, i) => {
      rows.push(
        [
          `${repo.name}-${i + 1}`,
          repo.name,
          f.file,
          f.line,
          f.ruleId,
          f.category,
          f.snippet,
          `${repo.url}/blob/${repo.commit}/${f.file}#L${f.line}`,
          "",
          "",
          "",
          "",
        ].map(csv).join(","),
      );
    });
  }

  writeFileSync(path.join(here, "sites.csv"), rows.join("\n") + "\n");
  console.log(counts.join("\n"));
  console.log(`\nWrote ${rows.length - 1} sites to eval/real/sites.csv`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
