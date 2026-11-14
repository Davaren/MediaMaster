import test from "node:test";
import assert from "node:assert/strict";
import { chatCompletionsUrl } from "./localLlm.js";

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
