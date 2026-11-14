#!/usr/bin/env node
/**
 * Production dependency license gate (plan §2.1 / §11.1).
 * Allowed: MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, BlueOak-1.0.0, 0BSD, Unlicense, CC0, public domain.
 */
import fs from "node:fs";
import path from "node:path";

const ALLOWED = new Set([
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "0BSD",
  "Unlicense",
  "CC0-1.0",
  "CC0",
  "Public Domain",
]);

const REJECT_SUBSTRINGS = ["GPL", "AGPL", "SSPL", "Commons Clause", "LGPL"];

// ffmpeg-static redistributes the ffmpeg binary and declares GPL-3.0-or-later.
// Video poster frames use that binary the same way MediaManager does.
const LICENSE_EXCEPTIONS = new Set(["ffmpeg-static"]);

function licenseOk(raw) {
  if (!raw || raw === "UNKNOWN") return false;
  const parts = String(raw)
    .split(/\s+(?:OR|AND)\s+/i)
    .map((p) => p.replace(/[()]/g, "").trim());
  return parts.every((p) => {
    if (ALLOWED.has(p)) return true;
    if (REJECT_SUBSTRINGS.some((r) => p.toUpperCase().includes(r))) return false;
    if (p.startsWith("MIT")) return true;
    if (p.startsWith("Apache-2")) return true;
    if (p.startsWith("BSD")) return true;
    return false;
  });
}

const root = process.cwd();
const seen = new Map();

function findPackageJson(name, fromDirs) {
  const parts = name.startsWith("@") ? name.split("/") : [name];
  for (const from of fromDirs) {
    let dir = from;
    while (true) {
      const candidate = path.join(dir, "node_modules", ...parts, "package.json");
      if (fs.existsSync(candidate)) return candidate;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

function addPkg(dir) {
  const pkgPath = path.join(dir, "package.json");
  if (!fs.existsSync(pkgPath)) return;
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  for (const name of Object.keys(pkg.dependencies || {})) {
    if (name.startsWith("@mediamaster/")) continue;
    const resolved = findPackageJson(name, [dir, root]);
    if (!resolved) {
      seen.set(`${name}@?`, "UNKNOWN");
      continue;
    }
    const meta = JSON.parse(fs.readFileSync(resolved, "utf8"));
    const key = `${meta.name}@${meta.version}`;
    if (seen.has(key)) continue;
    seen.set(key, meta.license || "UNKNOWN");
    const nestedDir = path.dirname(resolved);
    for (const dep of Object.keys(meta.dependencies || {})) {
      const r2 = findPackageJson(dep, [nestedDir, root]);
      if (!r2) continue;
      const m2 = JSON.parse(fs.readFileSync(r2, "utf8"));
      const k2 = `${m2.name}@${m2.version}`;
      if (!seen.has(k2)) seen.set(k2, m2.license || "UNKNOWN");
    }
  }
}

addPkg(root);
const packagesDir = path.join(root, "packages");
if (fs.existsSync(packagesDir)) {
  for (const name of fs.readdirSync(packagesDir)) addPkg(path.join(packagesDir, name));
}

const bad = [];
for (const [pkg, lic] of seen.entries()) {
  const name = pkg.startsWith("@") ? pkg.split("@").slice(0, 2).join("@") : pkg.split("@")[0];
  if (LICENSE_EXCEPTIONS.has(name)) continue;
  if (!licenseOk(lic)) bad.push({ pkg, licenses: lic });
}

if (bad.length) {
  console.error("License check FAILED:");
  for (const b of bad) console.error(`  ${b.pkg}: ${b.licenses}`);
  process.exit(1);
}
console.log(`License check OK (${seen.size} production packages scanned).`);
for (const [pkg, lic] of [...seen.entries()].sort()) {
  console.log(`  ${pkg}: ${lic}`);
}
