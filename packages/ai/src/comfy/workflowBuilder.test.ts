import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  presetForGeneration,
  resolveComfyPresetId,
  resolveWan22ExpertPair,
} from "./presets.js";
import { buildComfyWorkflow, buildEnhancePrompt } from "./workflowBuilder.js";

describe("comfy presets", () => {
  it("resolves aliases and defaults", () => {
    assert.equal(resolveComfyPresetId("qwen-txt2img"), "qwen-rapid-aio");
    assert.equal(resolveComfyPresetId("wan-t2v"), "wan-video");
    assert.equal(presetForGeneration("image"), "qwen-rapid-aio");
    assert.equal(presetForGeneration("video"), "minimax-h3");
    assert.equal(presetForGeneration("image", "wan-video"), "qwen-rapid-aio");
    assert.equal(resolveComfyPresetId("minimax"), "minimax-h3");
  });

  it("detects Wan 2.2 high/low expert pairs from settings", () => {
    const pair = resolveWan22ExpertPair(
      "wan2.2_t2v_high_noise_14B_fp8_scaled.safetensors",
      "wan2.2_t2v_low_noise_14B_fp8_scaled.safetensors",
    );
    assert.ok(pair);
    assert.match(pair!.high, /high/i);
    assert.match(pair!.low, /low/i);
    assert.equal(
      resolveWan22ExpertPair("flux1-dev.safetensors", "wan_i2v.safetensors"),
      undefined,
    );
  });
});

describe("buildComfyWorkflow", () => {
  it("loads qwen graph and applies prompt/size", () => {
    const graph = buildComfyWorkflow("qwen-rapid-aio", {
      prompt: "a cat",
      negativePrompt: "blur",
      seed: 42,
      width: 768,
      height: 512,
    });
    assert.ok(graph["1"]?.class_type === "CheckpointLoaderSimple");
    const promptNode = Object.values(graph).find(
      (n) => n.class_type === "TextEncodeQwenImageEditPlus" && n.inputs.prompt === "a cat",
    );
    assert.ok(promptNode);
    assert.equal(graph["9"]?.inputs.width, 768);
    assert.equal(graph["9"]?.inputs.height, 512);
    assert.equal(graph["2"]?.inputs.seed, 42);
  });

  it("switches wan to i2v when reference image is set", () => {
    const graph = buildComfyWorkflow("wan-video", {
      prompt: "walk",
      negativePrompt: "",
      seed: 1,
      width: 832,
      height: 480,
      checkpoint: "wan_t2v.safetensors",
      referenceCheckpoint: "wan_i2v.safetensors",
      clipName: "clip.safetensors",
      vaeName: "vae.safetensors",
      inputImage: "ref.png",
      durationSeconds: 5,
    });
    const load = Object.values(graph).find((n) => n.class_type === "LoadImage");
    assert.ok(load);
    assert.equal(load!.inputs.image, "ref.png");
    const unet = Object.values(graph).find((n) => n.class_type === "UNETLoader");
    assert.ok(unet);
    assert.equal(unet!.inputs.unet_name, "wan_i2v.safetensors");
  });

  it("overrides flux checkpoint when provided", () => {
    const graph = buildComfyWorkflow("flux-txt2img", {
      prompt: "sunset",
      negativePrompt: "",
      seed: 7,
      width: 1024,
      height: 1024,
      checkpoint: "flux1-dev.safetensors",
    });
    const ckpt = Object.values(graph).find((n) => n.class_type === "CheckpointLoaderSimple");
    const unet = Object.values(graph).find((n) => n.class_type === "UNETLoader");
    if (ckpt) assert.equal(ckpt.inputs.ckpt_name, "flux1-dev.safetensors");
    if (unet) assert.equal(unet.inputs.unet_name, "flux1-dev.safetensors");
    assert.ok(ckpt || unet);
  });

  it("builds MiniMax H3 local text-to-video graph", () => {
    const graph = buildComfyWorkflow("minimax-h3", {
      prompt: "a red ball rolls, soft whoosh",
      negativePrompt: "",
      seed: 9,
      width: 832,
      height: 480,
      durationSeconds: 6,
      // Wan Settings must not overwrite MiniMax loaders
      checkpoint: "wan2.2_t2v_high_noise_14B_fp8_scaled.safetensors",
      clipName: "umt5_xxl_fp8_e4m3fn_scaled.safetensors",
      vaeName: "wan_2.1_vae.safetensors",
    });
    assert.equal(graph["1"]?.class_type, "UNETLoader");
    assert.equal(
      graph["1"]?.inputs.unet_name,
      "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    );
    assert.equal(
      graph["2"]?.inputs.clip_name,
      "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
    );
    assert.equal(graph["3"]?.inputs.vae_name, "minimax_h3_video_vae_fp16.safetensors");
    assert.equal(graph["5"]?.class_type, "MiniMaxH3ImageToVideo");
    assert.equal(graph["5"]?.inputs.prompt, "a red ball rolls, soft whoosh");
    assert.equal(graph["5"]?.inputs.width, 1344);
    assert.equal(graph["5"]?.inputs.height, 768);
    assert.equal(graph["5"]?.inputs.length, 141);
    assert.equal(graph["6"]?.inputs.noise_seed, 9);
    assert.equal(graph["13"]?.inputs.fps, 24);
    assert.equal(graph["14"]?.class_type, "SaveVideo");
    assert.equal(graph["5"]?.inputs.first_frame, undefined);
  });

  it("builds MiniMax H3 local image-to-video when reference is set", () => {
    const graph = buildComfyWorkflow("minimax-h3", {
      prompt: "camera push in",
      negativePrompt: "",
      seed: 3,
      width: 768,
      height: 1344,
      inputImage: "ref.png",
      durationSeconds: 5,
    });
    assert.equal(graph["5"]?.class_type, "MiniMaxH3ImageToVideo");
    assert.equal(graph["15"]?.class_type, "LoadImage");
    assert.equal(graph["15"]?.inputs.image, "ref.png");
    assert.deepEqual(graph["5"]?.inputs.first_frame, ["15", 0]);
    assert.equal(graph["5"]?.inputs.width, 768);
    assert.equal(graph["5"]?.inputs.height, 1344);
    assert.equal(graph["5"]?.inputs.length, 124);
  });

  it("wires Qwen enhance with only a primary and drops unused LoadImage nodes", () => {
    const graph = buildComfyWorkflow("qwen-rapid-aio", {
      prompt: "restore detail",
      negativePrompt: "",
      seed: 1,
      width: 1024,
      height: 768,
      editInputImages: ["primary.jpg"],
    });
    assert.equal(graph["7"]?.inputs.image, "primary.jpg");
    assert.equal(graph["8"], undefined);
    assert.equal(graph["10"], undefined);
    assert.deepEqual(graph["3"]?.inputs.image1, ["7", 0]);
    assert.equal(graph["3"]?.inputs.image2, undefined);
  });

  it("wires Qwen enhance with two source images on image2 and image3", () => {
    const graph = buildComfyWorkflow("qwen-rapid-aio", {
      prompt: buildEnhancePrompt(undefined, [
        { instruction: "add the rug from this photo to the room" },
        { instruction: "change the person's clothing to the clothing in this photo" },
      ]),
      negativePrompt: "",
      seed: 2,
      width: 1024,
      height: 1024,
      editInputImages: ["room.jpg", "rug.jpg", "outfit.jpg"],
    });
    assert.equal(graph["7"]?.inputs.image, "room.jpg");
    assert.equal(graph["8"]?.inputs.image, "rug.jpg");
    assert.equal(graph["10"]?.inputs.image, "outfit.jpg");
    assert.deepEqual(graph["3"]?.inputs.image2, ["8", 0]);
    assert.deepEqual(graph["3"]?.inputs.image3, ["10", 0]);
    assert.match(String(graph["3"]?.inputs.prompt), /From image 2: add the rug/);
    assert.match(String(graph["3"]?.inputs.prompt), /From image 3: change the person's clothing/);
  });

  it("ignores a fourth Qwen edit image slot", () => {
    const graph = buildComfyWorkflow("qwen-rapid-aio", {
      prompt: "edit",
      negativePrompt: "",
      seed: 3,
      width: 512,
      height: 512,
      editInputImages: ["a.jpg", "b.jpg", "c.jpg", "d.jpg"],
    });
    assert.equal(graph["7"]?.inputs.image, "a.jpg");
    assert.equal(graph["8"]?.inputs.image, "b.jpg");
    assert.equal(graph["10"]?.inputs.image, "c.jpg");
  });

  it("builds image face-swap without a KSampler", () => {
    const graph = buildComfyWorkflow("face-swap-image", {
      prompt: "Face swap",
      negativePrompt: "",
      seed: 1,
      width: 1024,
      height: 1024,
      faceSwapTarget: "target.png",
      faceSwapSource: "face.jpg",
    });
    assert.equal(graph["1"]?.inputs.image, "target.png");
    assert.equal(graph["2"]?.inputs.image, "face.jpg");
    assert.equal(graph["3"]?.class_type, "ReActorFaceSwap");
    assert.deepEqual(graph["3"]?.inputs.input_image, ["1", 0]);
    assert.deepEqual(graph["3"]?.inputs.source_image, ["2", 0]);
    assert.ok(!Object.values(graph).some((n) => n.class_type === "KSampler"));
  });

  it("builds video face-swap with fps and audio wiring", () => {
    const graph = buildComfyWorkflow("face-swap-video", {
      prompt: "Face swap",
      negativePrompt: "",
      seed: 1,
      width: 1280,
      height: 720,
      faceSwapVideo: "clip.mp4",
      faceSwapSource: "face.jpg",
    });
    assert.equal(graph["1"]?.class_type, "VHS_LoadVideo");
    assert.equal(graph["1"]?.inputs.video, "clip.mp4");
    assert.equal(graph["2"]?.inputs.image, "face.jpg");
    assert.deepEqual(graph["3"]?.inputs.input_image, ["1", 0]);
    assert.deepEqual(graph["5"]?.inputs.frame_rate, ["4", 0]);
    assert.deepEqual(graph["5"]?.inputs.audio, ["1", 2]);
    assert.deepEqual(graph["5"]?.inputs.images, ["3", 0]);
  });

  it("loads a custom API-format workflow path", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mm-comfy-"));
    const file = path.join(dir, "custom.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        "10": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 0] } },
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "base.safetensors" } },
      }),
    );
    const graph = buildComfyWorkflow(
      "qwen-rapid-aio",
      {
        prompt: "hello",
        negativePrompt: "",
        seed: 1,
        width: 512,
        height: 512,
      },
      { customWorkflowPath: file, nodeMapping: { prompt: "10", checkpoint: "1" } },
    );
    assert.equal(graph["10"]?.inputs.text, "hello");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
