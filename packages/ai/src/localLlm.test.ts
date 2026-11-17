import test from "node:test";
import assert from "node:assert/strict";
import { chatCompletionsUrl, parseToolArguments, parseToolCalls } from "./localLlm.js";

test("chatCompletionsUrl normalizes OpenAI-compatible bases", () => {
  assert.equal(
    chatCompletionsUrl("http://127.0.0.1:11434/v1"),
    "http://127.0.0.1:11434/v1/chat/completions",
  );
  assert.equal(
    chatCompletionsUrl("http://127.0.0.1:11434/v1/"),
    "http://127.0.0.1:11434/v1/chat/completions",
  );
  assert.equal(
    chatCompletionsUrl("http://127.0.0.1:11434/v1/chat/completions"),
    "http://127.0.0.1:11434/v1/chat/completions",
  );
  assert.equal(
    chatCompletionsUrl("http://127.0.0.1:11434"),
    "http://127.0.0.1:11434/v1/chat/completions",
  );
});

test("parseToolCalls accepts object or JSON string arguments", () => {
  assert.deepEqual(parseToolArguments({ prompt: "x" }), { prompt: "x" });
  assert.deepEqual(parseToolCalls(undefined), []);
  assert.deepEqual(
    parseToolCalls([{ function: { name: "generate_image", arguments: { prompt: "cat" } } }]),
    [{ name: "generate_image", arguments: { prompt: "cat" } }],
  );
});
