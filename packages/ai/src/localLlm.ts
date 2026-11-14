/**
 * OpenAI-compatible chat completions (Ollama, OpenAI, OpenRouter, Grok, custom).
 * Used by Library Assistant — never by batch analysis.
 */

export type ChatCompletionOpts = {
  url: string;
  model?: string;
  apiKey?: string;
  systemPrompt?: string;
  userMessage: string;
  /** Local 27B models can be slow on first token. */
  timeoutMs?: number;
};

export function chatCompletionsUrl(url: string): string {
  const trimmed = url.replace(/\/$/, "");
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  if (trimmed.endsWith("/v1")) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

const DEFAULT_SYSTEM =
  "You are the MediaMaster library assistant. Keep replies short and helpful. " +
  "Do not claim you already changed files. Refuse sexual content involving minors.";

export async function completeChat(opts: ChatCompletionOpts): Promise<string | null> {
  const endpoint = chatCompletionsUrl(opts.url);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const key = opts.apiKey?.trim();
  if (key) headers.Authorization = `Bearer ${key}`;

  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: opts.model?.trim() || "llama3.2",
        messages: [
          { role: "system", content: opts.systemPrompt?.trim() || DEFAULT_SYSTEM },
          { role: "user", content: opts.userMessage },
        ],
        temperature: 0.4,
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      console.warn(`[ai] chat completion HTTP ${res.status}: ${errText.slice(0, 200)}`);
      return null;
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
      message?: { content?: string };
      response?: string;
    };
    const choice = data.choices?.[0]?.message?.content;
    if (typeof choice === "string" && choice.trim()) return stripThinking(choice.trim());
    if (Array.isArray(choice)) {
      const text = choice
        .map((part) => (typeof part?.text === "string" ? part.text : ""))
        .join("")
        .trim();
      if (text) return stripThinking(text);
    }
    // Ollama native-shaped fallbacks if a proxy remaps
    if (typeof data.message?.content === "string" && data.message.content.trim()) {
      return stripThinking(data.message.content.trim());
    }
    if (typeof data.response === "string" && data.response.trim()) {
      return stripThinking(data.response.trim());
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

/** Drop Qwen/DeepSeek-style thinking blocks from the visible reply. */
function stripThinking(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/^\s*Thinking:[\s\S]*?\n\n/i, "")
    .trim();
}
