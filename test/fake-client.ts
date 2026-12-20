// A fake Messages API for tests. It returns scripted responses in order and
// records a copy of every request, so tests can check what the agent sent.

import type Anthropic from "@anthropic-ai/sdk";
import type { CreateMessage } from "../src/agent.js";

type Message = Anthropic.Beta.Messages.BetaMessage;
type Params = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

export type ScriptedBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "thinking"; thinking: string; signature: string }
  | { type: "fallback"; from: { model: string }; to: { model: string }; trigger: unknown };

export function message(
  content: ScriptedBlock[],
  stop_reason: Message["stop_reason"],
  extra: Partial<Record<string, unknown>> = {},
): Message {
  return {
    id: `msg_${Math.random().toString(36).slice(2)}`,
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content,
    stop_reason,
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 10 },
    ...extra,
  } as unknown as Message;
}

export function fakeClient(script: Message[]): { create: CreateMessage; requests: Params[] } {
  const requests: Params[] = [];
  let i = 0;
  const create: CreateMessage = async (params) => {
    requests.push(structuredClone(params));
    if (i >= script.length) throw new Error("fake client ran out of scripted responses");
    return script[i++];
  };
  return { create, requests };
}

export const toolUse = (id: string, name: string, input: Record<string, unknown>): ScriptedBlock => ({
  type: "tool_use",
  id,
  name,
  input,
});
