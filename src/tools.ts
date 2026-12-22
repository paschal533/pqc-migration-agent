// The tools Claude can call, and the code that runs them.
//
// Every tool is read-only except propose_change, and even that one only
// records a proposal in memory. The agent never writes to the repo it reviews.

import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type Anthropic from "@anthropic-ai/sdk";
import { listSourceFiles, scanRepoDetailed, MAX_FILE_BYTES } from "./scanner.js";

type Tool = Anthropic.Beta.Messages.BetaTool;

export const TOPICS = [
  "hybrid",
  "sizes",
  "libp2p-noise",
  "libp2p-identity",
  "node-key-exchange",
  "key-transport",
  "node-signatures",
  "jwt",
  "tls",
] as const;
export type Topic = (typeof TOPICS)[number];

export interface Proposal {
  file: string;
  line_start: number;
  line_end: number;
  category: "key-exchange" | "signature";
  current_code: string;
  proposed_code: string;
  explanation: string;
  migration_notes: string;
  confidence: "low" | "medium" | "high";
}

export interface Skipped {
  file: string;
  line: number;
  reason: string;
}

/** What the agent collects while it works. The report is built from this. */
export interface Collected {
  proposals: Proposal[];
  skipped: Skipped[];
}

const READ_LIMIT_LINES = 400;
const LIST_LIMIT = 300;
const SCAN_LIMIT = 150;

/**
 * Files the agent may never read, even inside the repo. Their contents would
 * be sent to the API, and nothing in a crypto review needs a real secret.
 */
const SECRET_FILE = /(^|\/)(\.env(\..*)?|\.npmrc|id_rsa|id_ed25519|.*\.(pem|key|p12|pfx|jks|keystore))$/i;

export const TOOL_DEFINITIONS: Tool[] = [
  {
    name: "list_files",
    description:
      "List JS/TS source files in the repo (node_modules, .git and build output are skipped). Paths are relative to the repo root.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        subdir: { type: "string", description: "Folder to list, relative to the repo root. Use \".\" for everything." },
      },
      required: ["subdir"],
      additionalProperties: false,
    },
  },
  {
    name: "read_file",
    description:
      `Read a text file in the repo with line numbers. Returns at most ${READ_LIMIT_LINES} lines per call. Use end_line 0 to read to the end (still capped). Secret files such as .env or *.pem are refused.`,
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path relative to the repo root." },
        start_line: { type: "integer", description: "First line to return, 1-based." },
        end_line: { type: "integer", description: "Last line to return, or 0 for the end of the file." },
      },
      required: ["path", "start_line", "end_line"],
      additionalProperties: false,
    },
  },
  {
    name: "scan_crypto",
    description:
      `Run the deterministic scanner for classical public-key crypto (key exchange and signatures) and for post-quantum code that is already there. Returns one line per finding, at most ${SCAN_LIMIT}; scan a sub-folder to see more. Findings are candidates only. Read the code to confirm each one.`,
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        subdir: { type: "string", description: "Folder to scan, relative to the repo root. Use \".\" for everything." },
      },
      required: ["subdir"],
      additionalProperties: false,
    },
  },
  {
    name: "pqc_reference",
    description:
      "Read one section of the PQC migration notes. These notes are your source of truth for algorithms, package names, sizes and migration shapes.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        topic: { type: "string", enum: [...TOPICS] },
      },
      required: ["topic"],
      additionalProperties: false,
    },
  },
  {
    name: "propose_change",
    description:
      "Record one proposed post-quantum change for one location. Call it once per real finding you want to change. current_code must be copied from the file between line_start and line_end (lines may be left out with a line that is just ...). It does not edit any file.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        file: { type: "string", description: "File path relative to the repo root." },
        line_start: { type: "integer" },
        line_end: { type: "integer" },
        category: { type: "string", enum: ["key-exchange", "signature"] },
        current_code: { type: "string", description: "The code as it is now, copied from the file." },
        proposed_code: { type: "string", description: "The replacement code." },
        explanation: { type: "string", description: "Why this location is at risk and what the change does, in two or three sentences." },
        migration_notes: { type: "string", description: "New dependencies, protocol or format changes, rollout order, and anything the notes say to check." },
        confidence: { type: "string", enum: ["low", "medium", "high"] },
      },
      required: [
        "file",
        "line_start",
        "line_end",
        "category",
        "current_code",
        "proposed_code",
        "explanation",
        "migration_notes",
        "confidence",
      ],
      additionalProperties: false,
    },
  },
  {
    name: "skip_finding",
    description:
      "Record that a scanner finding needs no change (a false positive, test-only code, or code that is already hybrid), with the reason.",
    strict: true,
    input_schema: {
      type: "object",
      properties: {
        file: { type: "string" },
        line: { type: "integer" },
        reason: { type: "string" },
      },
      required: ["file", "line", "reason"],
      additionalProperties: false,
    },
  },
];

/**
 * Fix mode adds one tool. It writes whole files, and only to files that
 * already exist in the scratch copy, never the original repo.
 */
export const WRITE_FILE_TOOL: Tool = {
  name: "write_file",
  description:
    "Fix mode only. Replace the whole content of an existing file in the scratch copy with your patched version. The original repo is never touched. After writing, read the file back if you want to check it.",
  strict: true,
  input_schema: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path relative to the repo root. The file must already exist." },
      content: { type: "string", description: "The full new content of the file." },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
};

/** Thrown for bad tool input. The loop turns it into an is_error tool result. */
export class ToolError extends Error {}

/**
 * Resolve a path the model gave us and make sure it stays inside the repo.
 * This is the one safety check that really matters: the model must not be
 * able to read ../../.ssh/id_rsa by asking nicely.
 */
export async function resolveInside(root: string, relative: string): Promise<string> {
  const realRoot = await fs.realpath(root);
  const isInside = (p: string) => {
    const rel = path.relative(realRoot, p);
    return !rel.startsWith("..") && !path.isAbsolute(rel);
  };

  // First check the path as written, so "../x" is refused before we look at
  // the disk at all. Then check where it really points, to catch symlinks.
  const candidate = path.resolve(realRoot, relative);
  if (!isInside(candidate)) throw new ToolError(`Path is outside the repo: ${relative}`);
  let real: string;
  try {
    real = await fs.realpath(candidate);
  } catch {
    throw new ToolError(`No such file or folder: ${relative}`);
  }
  if (!isInside(real)) throw new ToolError(`Path is outside the repo: ${relative}`);
  return real;
}

let notesCache: Map<string, string> | null = null;

export function loadNotes(): Map<string, string> {
  if (notesCache) return notesCache;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const text = readFileSync(path.join(here, "knowledge", "pqc-notes.md"), "utf8");
  const sections = new Map<string, string>();
  for (const part of text.split(/^## /m).slice(1)) {
    const newline = part.indexOf("\n");
    sections.set(part.slice(0, newline).trim(), part.slice(newline + 1).trim());
  }
  notesCache = sections;
  return sections;
}

function asString(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  if (typeof value !== "string") throw new ToolError(`"${key}" must be a string`);
  return value;
}

function asInt(input: Record<string, unknown>, key: string): number {
  const value = input[key];
  if (typeof value !== "number" || !Number.isInteger(value)) throw new ToolError(`"${key}" must be an integer`);
  return value;
}

function asEnum<T extends string>(input: Record<string, unknown>, key: string, allowed: readonly T[]): T {
  const value = asString(input, key);
  if (!allowed.includes(value as T)) throw new ToolError(`"${key}" must be one of ${allowed.join(", ")}`);
  return value as T;
}

/**
 * Run one tool call and return the text Claude will see.
 * Inputs are checked here too, even with strict schemas, so the tools are safe
 * to call from tests or any other client.
 */
export interface ToolContext {
  /** The folder the tools read from (in fix mode, the scratch copy). */
  root: string;
  collected: Collected;
  /**
   * Fix mode only: the untouched original. Proposals are checked against it,
   * because the scratch copy has already been edited by then.
   */
  originalRoot?: string;
}

export async function runTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  switch (name) {
    case "list_files": {
      const dir = await resolveInside(ctx.root, asString(input, "subdir"));
      const { files, truncated } = await listSourceFiles(dir);
      const prefix = toPosix(path.relative(await fs.realpath(ctx.root), dir));
      const shown = files.slice(0, LIST_LIMIT).map((f) => (prefix ? `${prefix}/${f}` : f));
      if (!shown.length) return "(no JS/TS source files found)";
      const more = files.length - shown.length;
      const notes = [
        more > 0 ? `(${more} more files not shown. List a sub-folder to see them.)` : "",
        truncated ? "(The walk stopped at its file limit, so even the count above is incomplete.)" : "",
      ].filter(Boolean);
      return [...shown, ...notes].join("\n");
    }

    case "read_file": {
      const relative = asString(input, "path");
      const file = await resolveInside(ctx.root, relative);
      const fromRoot = toPosix(path.relative(await fs.realpath(ctx.root), file));
      if (SECRET_FILE.test(fromRoot)) throw new ToolError("That file may hold secrets, so it is not read");
      const stat = await fs.stat(file);
      if (!stat.isFile()) throw new ToolError("That path is a folder, not a file");
      if (stat.size > MAX_FILE_BYTES) throw new ToolError("File is too large to read");
      const lines = (await fs.readFile(file, "utf8")).split(/\r?\n/);
      const start = Math.max(1, asInt(input, "start_line"));
      const requestedEnd = asInt(input, "end_line");
      const end = Math.min(lines.length, requestedEnd === 0 ? lines.length : requestedEnd, start + READ_LIMIT_LINES - 1);
      if (start > lines.length) throw new ToolError(`File has only ${lines.length} lines`);
      const body = lines
        .slice(start - 1, end)
        .map((text, i) => `${String(start + i).padStart(4)} | ${text}`)
        .join("\n");
      const more = end < lines.length ? `\n(${lines.length - end} more lines)` : "";
      return body + more;
    }

    case "scan_crypto": {
      const subdir = asString(input, "subdir");
      await resolveInside(ctx.root, subdir);
      const scan = await scanRepoDetailed(ctx.root, subdir);
      const notes: string[] = [`Scanned ${scan.filesScanned} file(s), ${scan.findings.length} finding(s).`];
      if (scan.truncated) notes.push("The file limit was reached, so some files were not scanned. Scan sub-folders.");
      if (scan.skippedLarge.length) notes.push(`Skipped as too large: ${scan.skippedLarge.join(", ")}`);
      if (scan.findings.length > SCAN_LIMIT) {
        notes.push(`Showing the first ${SCAN_LIMIT}. Scan a sub-folder to see the rest.`);
      }
      // One short line per finding. Indented JSON costs several times the
      // tokens and gets resent on every later turn.
      const lines = scan.findings
        .slice(0, SCAN_LIMIT)
        .map((f) => `${f.file}:${f.line} ${f.ruleId} [${f.priority} ${f.category}, notes: ${f.topic}] ${f.snippet}`);
      return [...notes, ...lines].join("\n");
    }

    case "pqc_reference": {
      const topic = asEnum(input, "topic", TOPICS);
      const section = loadNotes().get(topic);
      if (!section) throw new ToolError(`No notes for topic ${topic}`);
      return section;
    }

    case "propose_change": {
      const proposal: Proposal = {
        file: asString(input, "file"),
        line_start: asInt(input, "line_start"),
        line_end: asInt(input, "line_end"),
        category: asEnum(input, "category", ["key-exchange", "signature"] as const),
        current_code: asString(input, "current_code"),
        proposed_code: asString(input, "proposed_code"),
        explanation: asString(input, "explanation"),
        migration_notes: asString(input, "migration_notes"),
        confidence: asEnum(input, "confidence", ["low", "medium", "high"] as const),
      };
      // Check the proposal against the real file, so a report never points at
      // an invented path, a line that doesn't exist, or code that isn't there.
      const full = await resolveInside(ctx.originalRoot ?? ctx.root, proposal.file);
      const lines = (await fs.readFile(full, "utf8")).split(/\r?\n/);
      checkProposalAgainstFile(proposal, lines);
      ctx.collected.proposals.push(proposal);
      return `Recorded proposal ${ctx.collected.proposals.length} for ${proposal.file}:${proposal.line_start}.`;
    }

    case "skip_finding": {
      const skipped: Skipped = {
        file: asString(input, "file"),
        line: asInt(input, "line"),
        reason: asString(input, "reason"),
      };
      ctx.collected.skipped.push(skipped);
      return `Recorded that ${skipped.file}:${skipped.line} needs no change.`;
    }

    case "write_file": {
      // Only offered in fix mode, where ctx.root is a scratch copy.
      if (!ctx.originalRoot) throw new ToolError("write_file is only available in fix mode");
      const relative = asString(input, "path");
      const file = await resolveInside(ctx.root, relative);
      const fromRoot = toPosix(path.relative(await fs.realpath(ctx.root), file));
      if (SECRET_FILE.test(fromRoot)) throw new ToolError("That file may hold secrets, so it is not written");
      const content = asString(input, "content");
      if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new ToolError("Content is too large");
      await fs.writeFile(file, content);
      return `Wrote ${fromRoot} (${content.split("\n").length} lines) in the scratch copy.`;
    }

    default:
      throw new ToolError(`Unknown tool: ${name}`);
  }
}

/**
 * The line range must exist, and every line of current_code (apart from "..."
 * placeholders) must appear in that range, ignoring indentation.
 */
export function checkProposalAgainstFile(p: Proposal, lines: string[]): void {
  if (p.line_start < 1 || p.line_end < p.line_start || p.line_end > lines.length) {
    throw new ToolError(`Lines ${p.line_start}-${p.line_end} are not in ${p.file}, which has ${lines.length} lines`);
  }
  if (!p.proposed_code.trim()) throw new ToolError("proposed_code is empty");
  const range = lines.slice(p.line_start - 1, p.line_end).map((l) => l.trim());
  const wanted = p.current_code
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && l !== "..." && l !== "// ...");
  const missing = wanted.filter((l) => !range.some((r) => r.includes(l)));
  if (wanted.length === 0) throw new ToolError("current_code is empty");
  if (missing.length) {
    throw new ToolError(
      `current_code does not match ${p.file}:${p.line_start}-${p.line_end}. Not found there: ${missing[0]}. Read the file again and copy the code exactly.`,
    );
  }
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}
