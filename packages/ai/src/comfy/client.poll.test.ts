import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import {
  DEFAULT_VIDEO_GENERATION_TIMEOUT_MS,
  isComfyPromptActive,
  runComfyWorkflowGeneration,
} from "./client.js";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  mock.restoreAll();
});

describe("isComfyPromptActive", () => {
  it("returns true when prompt is running", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          queue_running: [[0, "prompt-abc", {}, {}, []]],
          queue_pending: [],
        }),
        { status: 200 },
      )) as typeof fetch;
    assert.equal(await isComfyPromptActive("http://127.0.0.1:8188", "prompt-abc"), true);
  });

  it("returns true when queue check itself fails (busy Comfy)", async () => {
    globalThis.fetch = (async () => {
      throw new DOMException("The operation was aborted", "TimeoutError");
    }) as typeof fetch;
    assert.equal(await isComfyPromptActive("http://127.0.0.1:8188", "prompt-abc"), true);
  });

  it("returns false when prompt is absent", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ queue_running: [], queue_pending: [] }), { status: 200 })) as typeof fetch;
    assert.equal(await isComfyPromptActive("http://127.0.0.1:8188", "prompt-abc"), false);
  });
});

describe("runComfyWorkflowGeneration poll resilience", () => {
  it("keeps waiting after transient history poll failures while Comfy still runs", async () => {
    assert.ok(DEFAULT_VIDEO_GENERATION_TIMEOUT_MS >= 7_200_000);

    let historyCalls = 0;
    const png1x1 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/system_stats")) {
        return new Response("{}", { status: 200 });
      }
      if (url.endsWith("/prompt") && init?.method === "POST") {
        return new Response(JSON.stringify({ prompt_id: "job-slow" }), { status: 200 });
      }
      if (url.includes("/history/job-slow")) {
        historyCalls += 1;
        if (historyCalls <= 2) {
          throw new DOMException("The operation was aborted", "TimeoutError");
        }
        return new Response(
          JSON.stringify({
            "job-slow": {
              outputs: {
                "9": {
                  images: [{ filename: "out.png", type: "output" }],
                },
              },
              status: { status_str: "success", messages: [] },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/view?")) {
        return new Response(Buffer.from(png1x1, "base64"), { status: 200 });
      }
      if (url.endsWith("/queue")) {
        return new Response(
          JSON.stringify({
            queue_running: historyCalls < 3 ? [[0, "job-slow", {}, {}, []]] : [],
            queue_pending: [],
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const result = await runComfyWorkflowGeneration({
      kind: "image",
      baseUrl: "http://127.0.0.1:8188",
      prompt: "test",
      checkpoint: "model.safetensors",
      workflowPreset: "flux-txt2img",
      timeoutMs: 30_000,
    });

    assert.ok(result.previewUrl, result.message);
    assert.ok(historyCalls >= 3, `expected retries, got ${historyCalls}`);
  });

  it("does not treat a still-running Comfy job as an immediate failure on poll errors", async () => {
    const progress: string[] = [];
    let historyCalls = 0;

    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/system_stats")) return new Response("{}", { status: 200 });
      if (url.endsWith("/prompt")) {
        return new Response(JSON.stringify({ prompt_id: "job-video" }), { status: 200 });
      }
      if (url.includes("/history/job-video")) {
        historyCalls += 1;
        throw new DOMException("The operation was aborted", "TimeoutError");
      }
      if (url.endsWith("/queue")) {
        return new Response(
          JSON.stringify({ queue_running: [[0, "job-video", {}, {}, []]], queue_pending: [] }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    }) as typeof fetch;

    const result = await runComfyWorkflowGeneration({
      kind: "video",
      baseUrl: "http://127.0.0.1:8188",
      prompt: "slow local video",
      checkpoint: "wan.safetensors",
      workflowPreset: "wan-video-t2v",
      timeoutMs: 8_000,
      onProgress: (_p, message) => {
        progress.push(message);
      },
    });

    assert.equal(result.previewUrl, undefined);
    assert.match(result.message, /still running|timed out|wait limit/i);
    assert.ok(historyCalls >= 2, "should have retried history polls instead of failing once");
    assert.ok(
      progress.some((m) => /waiting on comfyui|still running/i.test(m)),
      `expected wait progress, got ${JSON.stringify(progress)}`,
    );
  });
});
