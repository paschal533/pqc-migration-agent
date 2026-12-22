import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { TOPICS, TOOL_DEFINITIONS, ToolError, WRITE_FILE_TOOL, loadNotes, runTool, type Collected } from "../src/tools.js";

let root: string;
let outside: string;
const fresh = (): Collected => ({ proposals: [], skipped: [] });

beforeAll(() => {
  outside = mkdtempSync(path.join(os.tmpdir(), "pqc-outside-"));
  writeFileSync(path.join(outside, "secret.txt"), "do not read");
  root = mkdtempSync(path.join(os.tmpdir(), "pqc-repo-"));
  mkdirSync(path.join(root, "src"));
  mkdirSync(path.join(root, "node_modules", "dep"), { recursive: true });
  writeFileSync(path.join(root, "src", "a.ts"), "line one\nconst e = crypto.createECDH('prime256v1')\nline three\n");
  writeFileSync(path.join(root, "node_modules", "dep", "index.js"), "noise()");
  writeFileSync(path.join(root, ".env"), "ANTHROPIC_API_KEY=not-a-real-key");
  mkdirSync(path.join(root, "certs"));
  writeFileSync(path.join(root, "certs", "server.pem"), "-----BEGIN PRIVATE KEY-----");
  symlinkSync(path.join(outside, "secret.txt"), path.join(root, "src", "link.ts"));
});

const run = (name: string, input: Record<string, unknown>, collected = fresh()) =>
  runTool(name, input, { root, collected });

describe("path safety", () => {
  it("refuses paths that climb out of the repo", async () => {
    await expect(run("read_file", { path: "../secret.txt", start_line: 1, end_line: 0 })).rejects.toThrow(ToolError);
  });

  it("refuses absolute paths outside the repo", async () => {
    await expect(
      run("read_file", { path: path.join(outside, "secret.txt"), start_line: 1, end_line: 0 }),
    ).rejects.toThrow(/outside the repo/);
  });

  it("refuses symlinks that point outside the repo", async () => {
    await expect(run("read_file", { path: "src/link.ts", start_line: 1, end_line: 0 })).rejects.toThrow(
      /outside the repo/,
    );
  });
});

describe("read-only tools", () => {
  it("lists source files and skips node_modules", async () => {
    const out = await run("list_files", { subdir: "." });
    expect(out).toContain("src/a.ts");
    expect(out).not.toContain("node_modules");
  });

  it("reads a line range with line numbers", async () => {
    const out = await run("read_file", { path: "src/a.ts", start_line: 2, end_line: 2 });
    expect(out).toBe("   2 | const e = crypto.createECDH('prime256v1')\n(2 more lines)");
  });

  it("scans and returns one short line per finding", async () => {
    const out = await run("scan_crypto", { subdir: "." });
    expect(out.split("\n")).toEqual([
      "Scanned 1 file(s), 1 finding(s).",
      "src/a.ts:2 node-ecdh [high key-exchange, notes: node-key-exchange] const e = crypto.createECDH('prime256v1')",
    ]);
  });

  it("refuses to read files that may hold secrets", async () => {
    await expect(run("read_file", { path: ".env", start_line: 1, end_line: 0 })).rejects.toThrow(/secrets/);
    await expect(run("read_file", { path: "certs/server.pem", start_line: 1, end_line: 0 })).rejects.toThrow(/secrets/);
  });

  it("has a notes section for every topic the tool offers", () => {
    const notes = loadNotes();
    for (const topic of TOPICS) expect(notes.get(topic), topic).toBeTruthy();
  });

  it("returns one section of the notes", async () => {
    const out = await run("pqc_reference", { topic: "libp2p-noise" });
    expect(out).toContain("connectionEncrypters");
    expect(out).not.toContain("## ");
  });

  it("rejects a topic outside the list", async () => {
    await expect(run("pqc_reference", { topic: "quantum-magic" })).rejects.toThrow(/must be one of/);
  });
});

describe("recording tools", () => {
  const proposal = {
    file: "src/a.ts",
    line_start: 2,
    line_end: 2,
    category: "key-exchange",
    current_code: "crypto.createECDH('prime256v1')",
    proposed_code: "hybrid()",
    explanation: "why",
    migration_notes: "notes",
    confidence: "medium",
  };

  it("records a proposal", async () => {
    const collected = fresh();
    await run("propose_change", proposal, collected);
    expect(collected.proposals).toHaveLength(1);
    expect(collected.proposals[0].file).toBe("src/a.ts");
  });

  it("refuses a proposal whose current_code is not in the file", async () => {
    const collected = fresh();
    await expect(
      run("propose_change", { ...proposal, current_code: "crypto.createECDH('secp256k1')" }, collected),
    ).rejects.toThrow(/does not match/);
    expect(collected.proposals).toHaveLength(0);
  });

  it("refuses a proposal for lines that don't exist", async () => {
    await expect(run("propose_change", { ...proposal, line_start: 50, line_end: 51 })).rejects.toThrow(/not in src\/a.ts/);
  });

  it("accepts ... in current_code for skipped lines", async () => {
    const collected = fresh();
    await run(
      "propose_change",
      { ...proposal, line_start: 1, line_end: 3, current_code: "line one\n...\nline three" },
      collected,
    );
    expect(collected.proposals).toHaveLength(1);
  });

  it("refuses a proposal for a file that does not exist", async () => {
    const collected = fresh();
    await expect(run("propose_change", { ...proposal, file: "src/made-up.ts" }, collected)).rejects.toThrow(
      /No such file/,
    );
    expect(collected.proposals).toHaveLength(0);
  });

  it("records a skipped finding", async () => {
    const collected = fresh();
    await run("skip_finding", { file: "src/a.ts", line: 2, reason: "test only" }, collected);
    expect(collected.skipped).toEqual([{ file: "src/a.ts", line: 2, reason: "test only" }]);
  });

  it("rejects an unknown tool", async () => {
    await expect(run("rm_rf", {})).rejects.toThrow(/Unknown tool/);
  });
});

describe("write_file (fix mode)", () => {
  it("is refused outside fix mode", async () => {
    await expect(run("write_file", { path: "src/a.ts", content: "x" })).rejects.toThrow(/only available in fix mode/);
  });

  it("writes an existing file in the scratch copy and checks proposals against the original", async () => {
    const scratch = mkdtempSync(path.join(os.tmpdir(), "pqc-scratch-"));
    mkdirSync(path.join(scratch, "src"));
    writeFileSync(path.join(scratch, "src", "a.ts"), "line one\nconst e = crypto.createECDH('prime256v1')\nline three\n");
    const collected = fresh();
    const ctx = { root: scratch, collected, originalRoot: root };
    await runTool("write_file", { path: "src/a.ts", content: "patched\n" }, ctx);
    expect(readFileSync(path.join(scratch, "src", "a.ts"), "utf8")).toBe("patched\n");
    // The scratch file changed, but current_code still matches the original.
    await runTool(
      "propose_change",
      {
        file: "src/a.ts",
        line_start: 2,
        line_end: 2,
        category: "key-exchange",
        current_code: "const e = crypto.createECDH('prime256v1')",
        proposed_code: "ml_kem768",
        explanation: "x",
        migration_notes: "x",
        confidence: "low",
      },
      ctx,
    );
    expect(collected.proposals).toHaveLength(1);
  });

  it("won't create new files, write outside the copy, or write secret files", async () => {
    const ctx = { root, collected: fresh(), originalRoot: outside };
    await expect(runTool("write_file", { path: "src/new.ts", content: "x" }, ctx)).rejects.toThrow(/No such file/);
    await expect(runTool("write_file", { path: "../secret.txt", content: "x" }, ctx)).rejects.toThrow(/outside the repo/);
    await expect(runTool("write_file", { path: ".env", content: "x" }, ctx)).rejects.toThrow(/secrets/);
  });
});

describe("tool definitions", () => {
  it("are strict and closed so the model's inputs always match the schema", () => {
    for (const tool of [...TOOL_DEFINITIONS, WRITE_FILE_TOOL]) {
      expect(tool.strict, tool.name).toBe(true);
      expect(tool.input_schema.additionalProperties, tool.name).toBe(false);
      expect(tool.input_schema.required, tool.name).toEqual(Object.keys(tool.input_schema.properties ?? {}));
    }
  });
});
