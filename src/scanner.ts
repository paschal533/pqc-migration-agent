// A plain, deterministic scanner. No AI here.
//
// It walks a repo, reads JS/TS source files and runs every rule over every
// line. The agent uses it as a tool, and the eval uses it as a baseline, so
// it has to be fast, predictable and easy to test.

import { promises as fs } from "node:fs";
import path from "node:path";
import { RULES, type Category, type Priority, type Rule } from "./rules.js";

export interface Finding {
  ruleId: string;
  primitive: string;
  category: Category;
  priority: Priority;
  topic: string;
  /** Path relative to the repo root, always with forward slashes. */
  file: string;
  /** 1-based line number. */
  line: number;
  snippet: string;
}

export const SOURCE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx"]);

export const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".next", "out"]);

/** Files bigger than this are skipped. Generated bundles are noise, not source. */
export const MAX_FILE_BYTES = 200_000;

/** Default cap on how many files one scan or listing walks. */
export const MAX_FILES = 10_000;

export interface FileListing {
  files: string[];
  /** True when the walk stopped at the limit, so some files were not listed. */
  truncated: boolean;
}

/** List source files under root, relative paths, sorted so output is stable. */
export async function listSourceFiles(root: string, limit = MAX_FILES): Promise<FileListing> {
  const files: string[] = [];
  let truncated = false;

  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(full);
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
        if (files.length >= limit) {
          truncated = true;
          return;
        }
        files.push(toPosix(path.relative(root, full)));
      }
    }
  }

  await walk(root);
  return { files, truncated };
}

/**
 * Remove comments from one line, keeping track of block comments that span
 * lines. This is a rough lexer: it ignores comment markers inside strings,
 * which is enough to stop the scanner flagging documentation and TODOs.
 */
export function stripComments(line: string, state: { inBlock: boolean }): string {
  let result = "";
  let quote: string | null = null;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];

    if (state.inBlock) {
      if (ch === "*" && next === "/") {
        state.inBlock = false;
        i++;
      }
      continue;
    }

    if (quote) {
      result += ch;
      if (ch === "\\") {
        result += next ?? "";
        i++;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      result += ch;
    } else if (ch === "/" && next === "/") {
      break;
    } else if (ch === "/" && next === "*") {
      state.inBlock = true;
      i++;
    } else {
      result += ch;
    }
  }

  return result;
}

/** Scan one file's text. Exported on its own so tests need no filesystem. */
export function scanText(file: string, text: string, rules: Rule[] = RULES): Finding[] {
  const findings: Finding[] = [];
  const state = { inBlock: false };
  const lines = text.split(/\r?\n/);

  lines.forEach((raw, index) => {
    const code = stripComments(raw, state);
    if (!code.trim()) return;

    for (const rule of rules) {
      if (!rule.pattern.test(code)) continue;
      if (rule.exclude?.test(code)) continue;
      findings.push({
        ruleId: rule.id,
        primitive: rule.primitive,
        category: rule.category,
        priority: rule.priority,
        topic: rule.topic,
        file,
        line: index + 1,
        snippet: raw.trim().slice(0, 200),
      });
    }
  });

  return findings;
}

export interface ScanResult {
  findings: Finding[];
  filesScanned: number;
  /** Files skipped because they are bigger than MAX_FILE_BYTES. */
  skippedLarge: string[];
  /** True when the file limit was reached. */
  truncated: boolean;
}

/** Scan a whole repo, or a sub-folder of it, and say what was left out. */
export async function scanRepoDetailed(root: string, subdir = "."): Promise<ScanResult> {
  const base = path.resolve(root, subdir);
  const { files, truncated } = await listSourceFiles(base);
  const findings: Finding[] = [];
  const skippedLarge: string[] = [];

  for (const rel of files) {
    const full = path.join(base, rel);
    const fileFromRoot = toPosix(path.relative(root, full));
    const stat = await fs.stat(full);
    if (stat.size > MAX_FILE_BYTES) {
      skippedLarge.push(fileFromRoot);
      continue;
    }
    const text = await fs.readFile(full, "utf8");
    findings.push(...scanText(fileFromRoot, text));
  }

  return { findings, filesScanned: files.length - skippedLarge.length, skippedLarge, truncated };
}

/** Just the findings, for callers that don't need the rest. */
export async function scanRepo(root: string, subdir = "."): Promise<Finding[]> {
  return (await scanRepoDetailed(root, subdir)).findings;
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}
