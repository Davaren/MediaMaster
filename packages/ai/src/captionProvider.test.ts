import assert from "node:assert/strict";
import test from "node:test";
import { AiQueue } from "./queue.js";

test("runVisionPass skips when captionProvider is none", async () => {
  const queue = new AiQueue();
  const result = await (
    queue as unknown as {
      runVisionPass: (
        taskId: string,
        opts: {
          profileId: string;
          captionProvider?: string;
          captionEndpoint?: { url: string };
          steps?: { tags?: boolean; captions?: boolean };
          nsfw?: boolean;
        },
        fileIds: string[],
        update: () => boolean,
      ) => Promise<{ captions: number; tags: number; skipped?: string; failed: number }>;
    }
  ).runVisionPass(
    "t1",
    {
      profileId: "p1",
      captionProvider: "none",
      captionEndpoint: { url: "http://127.0.0.1:11434/v1" },
      steps: { tags: true, captions: true },
      nsfw: false,
    },
    ["f1"],
    () => true,
  );
  assert.equal(result.skipped, "no_caption_provider");
  assert.equal(result.captions, 0);
  assert.equal(result.tags, 0);
});
