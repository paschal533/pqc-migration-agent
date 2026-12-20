// Demo on the libp2p sample repo.
//
//   npm run demo            offline replay: Claude's turns are scripted, the tools and report are real
//   npm run demo -- --live  the same repo with the real API (needs ANTHROPIC_API_KEY or `ant auth login`)
//
// The offline replay exists so anyone can see how the loop works without a key.
// It is not a recording of a real model run.

import path from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { runAgent, type CreateMessage } from "../src/agent.js";
import { formatEvent } from "../src/cli.js";
import { renderReport } from "../src/report.js";
import { scanRepo } from "../src/scanner.js";

type Message = Anthropic.Beta.Messages.BetaMessage;

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..", "eval", "cases", "libp2p-noise-basic");
const live = process.argv.includes("--live");

function scripted(content: unknown[], stop_reason: Message["stop_reason"]): Message {
  return {
    id: "msg_replay",
    type: "message",
    role: "assistant",
    model: "replay",
    content,
    stop_reason,
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 },
  } as unknown as Message;
}

const use = (id: string, name: string, input: Record<string, unknown>) => ({ type: "tool_use", id, name, input });

const REPLAY: Message[] = [
  scripted(
    [{ type: "text", text: "I'll start with a scan of the whole repo." }, use("r1", "scan_crypto", { subdir: "." })],
    "tool_use",
  ),
  scripted(
    [
      { type: "text", text: "Three candidates in one file. Reading it, and the notes for Noise and peer identity." },
      use("r2", "read_file", { path: "src/node.ts", start_line: 1, end_line: 0 }),
      use("r3", "pqc_reference", { topic: "libp2p-noise" }),
      use("r4", "pqc_reference", { topic: "libp2p-identity" }),
    ],
    "tool_use",
  ),
  scripted(
    [
      {
        type: "text",
        text: "The Noise encrypter is the real risk. The Ed25519 identity can wait until ML-DSA peer IDs are released.",
      },
      use("r5", "propose_change", {
        file: "src/node.ts",
        line_start: 3,
        line_end: 13,
        category: "key-exchange",
        current_code: "import { noise } from '@chainsafe/libp2p-noise'\n...\nconnectionEncrypters: [noise()],",
        proposed_code: [
          "import { noise } from '@chainsafe/libp2p-noise'",
          "// Hybrid X25519 + ML-KEM-768 Noise (XXhfs). Pending: no released js package yet,",
          "// see libp2p/js-libp2p#3683 and libp2p/specs#727 for the work in progress.",
          "import { noiseHfs } from './pending/noise-hfs.js'",
          "...",
          "connectionEncrypters: [noiseHfs(), noise()],",
        ].join("\n"),
        explanation:
          "Every connection uses Noise XX with X25519, so recorded traffic could be decrypted later by a quantum computer. Listing a hybrid X25519 + ML-KEM-768 encrypter first gives upgraded peers hybrid key exchange while older peers still negotiate plain Noise.",
        migration_notes:
          "The hybrid encrypter is not released for js-libp2p yet, so the import is a placeholder. Check the package name and protocol id once the js work lands. The handshake grows by about 2.3 KB.",
        confidence: "medium",
      }),
      use("r6", "skip_finding", {
        file: "src/node.ts",
        line: 8,
        reason:
          "Ed25519 peer identity. ML-DSA identities are not in released js-libp2p, and forging needs a quantum computer at the time of attack, so this waits until after the Noise change.",
      }),
    ],
    "tool_use",
  ),
  scripted(
    [
      {
        type: "text",
        text: "The node uses classical Noise (X25519) for every connection and an Ed25519 peer identity. I proposed listing a hybrid X25519 + ML-KEM-768 Noise encrypter ahead of plain Noise and left the identity for later. The most important thing to check is the hybrid encrypter's package name and protocol id, because the js release is still pending.",
      },
    ],
    "end_turn",
  ),
];

function replayClient(): CreateMessage {
  let i = 0;
  return async () => {
    if (i >= REPLAY.length) throw new Error("replay ran out of turns");
    return REPLAY[i++];
  };
}

async function main(): Promise<void> {
  console.log(
    live
      ? "Live run against the Claude API.\n"
      : "Offline replay. Claude's turns are scripted so this runs without an API key.\nThe tool calls, their results and the report below are real. Use --live for a real run.\n",
  );

  let createMessage: CreateMessage;
  if (live) {
    const client = new Anthropic();
    createMessage = (p) => client.beta.messages.create(p);
  } else {
    createMessage = replayClient();
  }

  const result = await runAgent({
    createMessage,
    repoPath: repo,
    onEvent: (event) => {
      const line = formatEvent(event);
      if (line) console.log(line);
    },
  });

  console.log("\n==================== report ====================\n");
  console.log(renderReport("libp2p-noise-basic", result, await scanRepo(repo)));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
