/**
 * One-time download of local MiniMax H3 weights into a ComfyUI models folder.
 * Does not run during generation — ComfyUI may be remote.
 *
 * Usage:
 *   node scripts/download-minimax-h3-models.mjs
 *   COMFYUI_MODELS_DIR=D:\path\to\ComfyUI\models node scripts/download-minimax-h3-models.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const DEFAULT_MODELS_DIR = "D:\\Development\\ComfyUI\\models";
const HF_BASE = "https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main";

const FILES = [
  {
    rel: "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    expectedBytes: 20_970_379_616,
  },
  {
    rel: "text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
    expectedBytes: 15_687_142_551,
  },
  {
    rel: "vae/minimax_h3_video_vae_fp16.safetensors",
    expectedBytes: 5_207_808_496,
  },
  {
    rel: "vae/minimax_h3_audio_vae_fp32.safetensors",
    expectedBytes: 605_254_808,
  },
];

const modelsDir = process.env.COMFYUI_MODELS_DIR?.trim() || DEFAULT_MODELS_DIR;

function formatBytes(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  return `${n} B`;
}

async function downloadFile(rel, expectedBytes) {
  const dest = path.join(modelsDir, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest)) {
    const size = fs.statSync(dest).size;
    if (size === expectedBytes) {
      console.log(`OK  ${rel} (${formatBytes(size)})`);
      return;
    }
    console.log(`Replace incomplete ${rel} (${formatBytes(size)} ≠ ${formatBytes(expectedBytes)})`);
  } else {
    console.log(`Download ${rel} (${formatBytes(expectedBytes)})…`);
  }

  const url = `${HF_BASE}/${rel}`;
  const tmp = `${dest}.partial`;
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  const size = fs.statSync(tmp).size;
  if (size !== expectedBytes) {
    fs.unlinkSync(tmp);
    throw new Error(`Size mismatch for ${rel}: got ${size}, expected ${expectedBytes}`);
  }
  fs.renameSync(tmp, dest);
  console.log(`Saved ${rel}`);
}

console.log(`ComfyUI models dir: ${modelsDir}`);
for (const file of FILES) {
  await downloadFile(file.rel, file.expectedBytes);
}
console.log("MiniMax H3 models ready.");
