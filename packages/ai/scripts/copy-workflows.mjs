import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "src", "comfy", "workflows");
const dest = join(root, "dist", "comfy", "workflows");
if (!existsSync(src)) {
  console.error("Missing workflow assets at", src);
  process.exit(1);
}
mkdirSync(dirname(dest), { recursive: true });
cpSync(src, dest, { recursive: true });
console.log("Copied Comfy workflows →", dest);
