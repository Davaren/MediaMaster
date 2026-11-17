import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ASSISTANT_CAPABILITIES } from "@mediamaster/shared";
import { isAssistantJobTool, isAssistantLookupTool } from "./assistantTools.js";
import { AiQueue } from "./queue.js";

test("lookup tools and job tools are classified for the chat loop", () => {
  assert.equal(isAssistantLookupTool("query_library"), true);
  assert.equal(isAssistantLookupTool("list_people"), true);
  assert.equal(isAssistantLookupTool("describe_selected"), true);
  assert.equal(isAssistantLookupTool("enhance_photo"), false);
  assert.equal(isAssistantJobTool("enhance_photo"), true);
  assert.equal(isAssistantJobTool("swap_face"), true);
  assert.equal(isAssistantJobTool("query_library"), false);
});

test("lookup tool result fed back can be followed by enhance_photo", async () => {
  const prevUrl = process.env.MEDIAMASTER_CATALOGUE_URL;
  const prevToken = process.env.MEDIAMASTER_INTERNAL_TOKEN;
  process.env.MEDIAMASTER_CATALOGUE_URL = "http://catalogue.test";
  process.env.MEDIAMASTER_INTERNAL_TOKEN = "tok";

  const originalFetch = globalThis.fetch;
  let chatTurns = 0;
  let sawToolResult = false;

  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/chat/completions")) {
      chatTurns += 1;
      const body = JSON.parse(String(init?.body || "{}")) as {
        messages?: Array<{ role?: string; content?: string }>;
      };
      if (chatTurns === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  tool_calls: [
                    {
                      id: "call_lookup",
                      type: "function",
                      function: {
                        name: "query_library",
                        arguments: JSON.stringify({ text: "living room", kind: "photo" }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const hasTool = (body.messages || []).some((m) => m.role === "tool");
      sawToolResult = hasTool;
      assert.ok(hasTool, "second model turn should include the lookup tool result");
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    id: "call_enhance",
                    type: "function",
                    function: {
                      name: "enhance_photo",
                      arguments: JSON.stringify({
                        primaryFileId: "room-1",
                        sources: [
                          {
                            fileId: "rug-1",
                            instruction: "add the rug from this photo to the room",
                          },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/query")) {
      return new Response(
        JSON.stringify({
          total: 2,
          items: [
            { id: "room-1", name: "living-room.jpg", kind: "photo" },
            { id: "rug-1", name: "rug.jpg", kind: "photo" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;

  try {
    const queue = new AiQueue();
    const result = await queue.assistantChat("profile-1", "Please continue with the enhance tools.", {
      capabilities: {
        ...DEFAULT_ASSISTANT_CAPABILITIES,
        chatUrl: "http://llm.test/v1",
        chatModel: "test-model",
      },
      catalogIds: ["cat-1"],
    });
    assert.equal(chatTurns, 2);
    assert.equal(sawToolResult, true);
    assert.equal(result.tool, "generateMedia");
    assert.equal(result.generation?.action, "enhance");
    assert.equal(result.generation?.primaryFileId, "room-1");
    assert.equal(result.generation?.sources?.length, 1);
    assert.equal(result.generation?.sources?.[0]?.fileId, "rug-1");
  } finally {
    globalThis.fetch = originalFetch;
    if (prevUrl === undefined) delete process.env.MEDIAMASTER_CATALOGUE_URL;
    else process.env.MEDIAMASTER_CATALOGUE_URL = prevUrl;
    if (prevToken === undefined) delete process.env.MEDIAMASTER_INTERNAL_TOKEN;
    else process.env.MEDIAMASTER_INTERNAL_TOKEN = prevToken;
  }
});
