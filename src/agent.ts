// The agent loop.
//
// This is the whole "agent": send the conversation to Claude, run any tools
// it asks for, send the results back, and repeat until Claude stops asking.
// It is written by hand on purpose, so every step is visible.

import type Anthropic from "@anthropic-ai/sdk";
import { TOOL_DEFINITIONS, ToolError, WRITE_FILE_TOOL, runTool, type Collected } from "./tools.js";

type Message = Anthropic.Beta.Messages.BetaMessage;
type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type ContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
type ToolUseBlock = Anthropic.Beta.Messages.BetaToolUseBlock;
type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;
type CreateParams = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

/**
 * The one thing the agent needs from the SDK. In the CLI this is
 * `(p) => client.beta.messages.create(p)`. In tests it is a fake that
 * returns scripted responses, so tests run offline and cost nothing.
 */
export type CreateMessage = (params: CreateParams) => Promise<Message>;

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AgentOptions {
  createMessage: CreateMessage;
  repoPath: string;
  model?: string;
  effort?: Effort;
  maxTurns?: number;
  onEvent?: (event: AgentEvent) => void;
  /**
   * Checked after every turn. Return true to stop, for example when a spending
   * limit is reached. The run then ends with status "budget".
   */
  shouldStop?: (usage: Usage) => boolean;
  /**
   * Fix mode. repoPath is then a scratch copy that the agent may edit with
   * write_file, and originalRoot is the untouched repo. environmentNote tells
   * the agent what is installed where the patch will be checked.
   */
  fix?: { originalRoot: string; environmentNote: string };
}

export type AgentEvent =
  | { type: "turn"; turn: number }
  | { type: "text"; text: string }
  | { type: "tool_call"; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; name: string; isError: boolean; output: string }
  | { type: "fallback"; from: string; to: string };

export type StopStatus = "done" | "max_turns" | "max_tokens" | "refusal" | "error" | "api_error" | "budget";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface AgentResult extends Collected {
  status: StopStatus;
  summary: string;
  turns: number;
  usage: Usage;
  durationMs: number;
  /** Set when the API call itself failed (after the SDK's own retries). */
  error?: string;
  /** The whole conversation, so a run can be saved and read back later. */
  messages: MessageParam[];
}

export const DEFAULT_MODEL = "claude-opus-5-5";

export const SYSTEM_PROMPT = `You review a JavaScript or TypeScript repository for classical public-key cryptography and propose post-quantum migrations.

Goal: every real use of classical key exchange or signatures in the repo ends up either with a proposed change (propose_change) or a recorded reason for leaving it alone (skip_finding). Then you write a short summary.

How to work:
- Start with scan_crypto on ".". Its findings are candidates, not facts. The scanner only matches text, so also list the files and read any that handle keys, handshakes or sessions, even without a finding.
- Read the code around each candidate with read_file before deciding. Comments, tests, mocks and dead code are not real uses.
- Read the matching section of the notes with pqc_reference before proposing a change. The notes are your source of truth. Do not invent package names, APIs or protocol ids that the notes do not give. Where the notes say to check something, say so in migration_notes and lower your confidence.
- Prefer hybrid changes (classical plus ML-KEM or ML-DSA) over removing the classical primitive. If code is already hybrid, skip it. Classical code kept only as a fallback after a hybrid option is offered is fine too; skip it with that reason.
- Key exchange comes before signatures because of harvest-now-decrypt-later.
- One propose_change per location that needs a change. Keep proposed_code small and close to the existing style.
- You can call several tools at once when the calls do not depend on each other.

When you are done, reply with a summary of at most five sentences: what you found, what you proposed, and the most important thing for the team to check. Do not repeat the proposals in full; they are reported separately.`;

export const FIX_MODE_PROMPT = `Fix mode: you are working on a scratch copy of the repository, and your patch will be run for real afterwards.
- For each change you propose, also apply it with write_file, writing the whole patched file. Keep the rest of the file as it was.
- Keep classical fallbacks so peers or clients that don't support the hybrid option can still connect.
- Only import packages that are already used in the file or that the environment note below names.
- Still call propose_change for each change, with current_code copied from the original file, so the change is reported.`;

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/**
 * Prepare a response's content to be sent back as the assistant turn.
 *
 * With server-side fallback, if the first model declines partway through, the
 * response contains a `fallback` block. The docs say to drop thinking and
 * tool_use blocks that appear before the last fallback block (they belong to
 * the model that declined) and keep everything else where it is.
 */
export function contentForEcho(content: ContentBlock[]): ContentBlock[] {
  let lastFallback = -1;
  content.forEach((block, i) => {
    if (block.type === "fallback") lastFallback = i;
  });
  if (lastFallback < 0) return content;
  const dropBefore = new Set(["thinking", "redacted_thinking", "tool_use", "server_tool_use"]);
  return content.filter((block, i) => i >= lastFallback || !dropBefore.has(block.type));
}

export async function runAgent(options: AgentOptions): Promise<AgentResult> {
  const {
    createMessage,
    repoPath,
    model = DEFAULT_MODEL,
    effort = "high",
    maxTurns = 30,
    onEvent = () => {},
    shouldStop = () => false,
    fix,
  } = options;
  const system = fix ? `${SYSTEM_PROMPT}\n\n${FIX_MODE_PROMPT}\n\nEnvironment note: ${fix.environmentNote}` : SYSTEM_PROMPT;
  const tools = fix ? [...TOOL_DEFINITIONS, WRITE_FILE_TOOL] : TOOL_DEFINITIONS;

  const collected: Collected = { proposals: [], skipped: [] };
  const usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const started = Date.now();
  const messages: MessageParam[] = [
    {
      role: "user",
      content:
        "Review this repository and propose post-quantum migrations. The repository root is the folder your tools read from.",
    },
  ];

  let summary = "";
  let status: StopStatus = "max_turns";
  let turn = 0;

  while (turn < maxTurns) {
    turn++;
    onEvent({ type: "turn", turn });

    let response: Message;
    try {
      response = await createMessage({
        model,
        max_tokens: 16000,
        system,
        tools,
        messages,
        // Cache the conversation so far. Each turn resends everything before it,
        // so later turns read most of their input from the cache at a tenth of
        // the price.
        cache_control: { type: "ephemeral" },
        // Thinking is adaptive by default on this model. Effort is the dial for
        // how hard it thinks; the model's own default is "medium".
        output_config: { effort },
        // If a safety classifier declines, the API retries on a fallback model
        // inside the same call instead of failing the run.
        betas: [FALLBACK_BETA],
        fallbacks: "default",
      });
    } catch (err) {
      // The SDK already retried. Stop here, but keep everything collected so
      // far so the caller can save a partial result instead of losing it.
      const error = err instanceof Error ? err.message : String(err);
      return {
        ...collected,
        status: "api_error",
        summary: "",
        turns: turn,
        usage,
        durationMs: Date.now() - started,
        messages,
        error,
      };
    }

    usage.inputTokens += response.usage.input_tokens;
    usage.outputTokens += response.usage.output_tokens;
    usage.cacheReadTokens += response.usage.cache_read_input_tokens ?? 0;
    usage.cacheWriteTokens += response.usage.cache_creation_input_tokens ?? 0;

    const content = contentForEcho(response.content);
    for (const block of content) {
      if (block.type === "text" && block.text.trim()) onEvent({ type: "text", text: block.text });
      if (block.type === "fallback") onEvent({ type: "fallback", from: block.from.model, to: block.to.model });
    }

    // Always append the assistant turn exactly as returned (minus the blocks
    // the fallback rules say to drop). Thinking blocks must go back unchanged.
    messages.push({ role: "assistant", content });

    if (response.stop_reason === "tool_use" && shouldStop(usage)) {
      status = "budget";
      summary = "Stopped at the spending limit.";
      break;
    }

    if (response.stop_reason === "end_turn" || response.stop_reason === "stop_sequence") {
      summary = textOf(content);
      status = "done";
      break;
    }
    if (response.stop_reason === "pause_turn") continue;
    if (response.stop_reason === "max_tokens") {
      summary = textOf(content);
      status = "max_tokens";
      break;
    }
    if (response.stop_reason === "refusal") {
      summary = `The model declined to continue${response.stop_details?.category ? ` (${response.stop_details.category})` : ""}.`;
      status = "refusal";
      break;
    }
    if (response.stop_reason !== "tool_use") {
      summary = `Stopped with ${response.stop_reason}.`;
      status = "error";
      break;
    }

    // Run every tool call from this turn, then send all results back in one
    // user message. Splitting them up teaches the model to stop batching.
    const calls = content.filter((b): b is ToolUseBlock => b.type === "tool_use");
    const results: ToolResult[] = [];
    for (const call of calls) {
      const input = (call.input ?? {}) as Record<string, unknown>;
      onEvent({ type: "tool_call", name: call.name, input });
      let output: string;
      let isError = false;
      try {
        output = await runTool(call.name, input, { root: repoPath, collected, originalRoot: fix?.originalRoot });
      } catch (err) {
        // A bad path or bad input goes back to the model as an error it can
        // recover from. Anything unexpected still stops the run.
        if (!(err instanceof ToolError)) throw err;
        output = err.message;
        isError = true;
      }
      onEvent({ type: "tool_result", name: call.name, isError, output });
      results.push({ type: "tool_result", tool_use_id: call.id, content: output, is_error: isError });
    }
    messages.push({ role: "user", content: results });
  }

  return { ...collected, status, summary, turns: turn, usage, durationMs: Date.now() - started, messages };
}

function textOf(content: ContentBlock[]): string {
  return content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n")
    .trim();
}
