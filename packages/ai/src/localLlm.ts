/**
 * OpenAI-compatible chat completions (Ollama, OpenAI, OpenRouter, Grok, custom).
 * Used by Library Assistant — never by batch analysis.
 */

import type { AssistantLlmToolCall, ChatToolDefinition } from "./assistantTools.js";
import { assistantToolsSystemAppendix } from "./assistantTools.js";

export type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
};

export type ChatCompletionOpts = {
  url: string;
  model?: string;
  apiKey?: string;
  systemPrompt?: string;
  userMessage: string;
  /** Full message list; when set, replaces the default system+user pair (system still prepended). */
  messages?: ChatMessage[];
  /** Ambient library / selection context prepended for the model. */
  contextBlock?: string;
  /** Local 27B models can be slow on first token. */
  timeoutMs?: number;
  /** OpenAI-style tools for hybrid assistant routing. */
  tools?: ChatToolDefinition[];
};

export type ChatCompletionResult = {
  text?: string;
  toolCalls?: AssistantLlmToolCall[];
  /** Raw tool call ids from the provider (for multi-turn tool messages). */
  rawToolCalls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
};

export function chatCompletionsUrl(url: string): string {
  const trimmed = url.replace(/\/$/, "");
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

const DEFAULT_SYSTEM =
  "You are the MediaMaster library assistant. Keep replies short and helpful. " +
  "Use the provided library and selection context when the user refers to 'this', 'these', or the current library. " +
  "Do not claim you already changed files. Refuse sexual content involving minors.";

export async function completeChat(opts: ChatCompletionOpts): Promise<ChatCompletionResult | null> {
  const endpoint = chatCompletionsUrl(opts.url);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const key = opts.apiKey?.trim();
  if (key) headers.Authorization = `Bearer ${key}`;

  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const context = opts.contextBlock?.trim();
  const tools = opts.tools?.length ? opts.tools : undefined;
  const systemBase = opts.systemPrompt?.trim() || DEFAULT_SYSTEM;
  const withCaps = tools
    ? `${systemBase}\n\n${assistantToolsSystemAppendix(tools)}`
    : systemBase;
  const systemContent = context
    ? `${withCaps}\n\nCurrent session context:\n${context}`
    : withCaps;

  const conversation =
    opts.messages && opts.messages.length
      ? [{ role: "system", content: systemContent }, ...opts.messages]
      : [
          { role: "system", content: systemContent },
          { role: "user", content: opts.userMessage },
        ];
  const body: Record<string, unknown> = {
    model: opts.model?.trim() || "qwen3.8:27b",
    messages: conversation,
    temperature: 0.4,
    stream: false,
  };
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = "auto";
  }

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.warn(`[ai] chat completion HTTP ${res.status}: ${errText.slice(0, 200)}`);
      return null;
    }
    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: string; text?: string }> | null;
          tool_calls?: Array<{
            id?: string;
            type?: string;
            function?: { name?: string; arguments?: string | Record<string, unknown> };
          }>;
        };
      }>;
      message?: { content?: string };
      response?: string;
    };

    const message = data.choices?.[0]?.message;
    const toolCalls = parseToolCalls(message?.tool_calls);
    if (toolCalls.length) {
      const rawToolCalls = (message?.tool_calls || [])
        .map((tc, i) => {
          const name = tc.function?.name?.trim();
          if (!name) return null;
          const args =
            typeof tc.function?.arguments === "string"
              ? tc.function.arguments
              : JSON.stringify(tc.function?.arguments ?? {});
          return {
            id: tc.id || `call_${i}`,
            type: "function" as const,
            function: { name, arguments: args },
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));
      return { toolCalls, rawToolCalls };
    }

    const choice = message?.content;
    if (typeof choice === "string" && choice.trim()) {
      return { text: stripThinking(choice.trim()) };
    }
    if (Array.isArray(choice)) {
      const text = choice
        .map((part) => (typeof part?.text === "string" ? part.text : ""))
        .join("")
        .trim();
      if (text) return { text: stripThinking(text) };
    }
    if (typeof data.message?.content === "string" && data.message.content.trim()) {
      return { text: stripThinking(data.message.content.trim()) };
    }
    if (typeof data.response === "string" && data.response.trim()) {
      return { text: stripThinking(data.response.trim()) };
    }
    return null;
  } catch (e) {
    console.warn(
      `[ai] chat completion failed: ${e instanceof Error ? e.message : "unknown error"}`,
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function parseToolCalls(
  raw:
    | Array<{
        function?: { name?: string; arguments?: string | Record<string, unknown> };
      }>
    | undefined,
): AssistantLlmToolCall[] {
  if (!Array.isArray(raw) || !raw.length) return [];
  const out: AssistantLlmToolCall[] = [];
  for (const item of raw) {
    const name = item.function?.name?.trim();
    if (!name) continue;
    out.push({ name, arguments: parseToolArguments(item.function?.arguments) });
  }
  return out;
}

export function parseToolArguments(
  value: string | Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string") return {};
  const trimmed = value.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed JSON from the model
  }
  return {};
}

/** Drop Qwen/DeepSeek-style thinking blocks from the visible reply. */
function stripThinking(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^\s*Thinking:[\s\S]*?\n\n/i, "")
    .trim();
}
