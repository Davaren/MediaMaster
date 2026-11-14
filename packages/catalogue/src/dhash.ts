import path from "node:path";
import sharp from "sharp";
import { openImageForSharp } from "./imageDecode.js";

/** 64-bit difference hash for photo similarity (spec §10). */
export async function computeDHash(absPath: string): Promise<string | null> {
  try {
    const source = await openImageForSharp(absPath, path.extname(absPath));
    const raw = await sharp(source, { failOn: "none" })
      .greyscale()
      .resize(9, 8, { fit: "fill" })
      .raw()
      .toBuffer();
    let bits = 0n;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const left = raw[y * 9 + x]!;
        const right = raw[y * 9 + x + 1]!;
        if (left > right) bits |= 1n << BigInt(y * 8 + x);
      }
    }
    return bits.toString(16).padStart(16, "0");
  } catch {
    return null;
  }
}

export function hammingHex(a: string, b: string): number {
  const x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  let v = x;
  while (v) {
    n += Number(v & 1n);
    v >>= 1n;
  }
  return n;
}
