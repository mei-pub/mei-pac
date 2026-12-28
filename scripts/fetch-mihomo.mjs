#!/usr/bin/env node
/**
 * Download and verify Mihomo sidecar binaries into src-tauri/binaries/.
 *
 * Usage:
 *   node scripts/fetch-mihomo.mjs [--target <rust-target-triple>] [--version <tag>]
 *
 * Note: Full download & SHA256 verification implementation is finalized in the
 * release pipeline task; this scaffold validates arguments and target naming.
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const SUPPORTED_TARGETS = {
  "aarch64-apple-darwin": "mihomo-darwin-arm64",
  "x86_64-apple-darwin": "mihomo-darwin-amd64",
  "x86_64-pc-windows-msvc": "mihomo-windows-amd64",
};

function detectDefaultTarget() {
  if (process.platform === "darwin" && process.arch === "arm64") {
    return "aarch64-apple-darwin";
  }
  if (process.platform === "darwin" && process.arch === "x64") {
    return "x86_64-apple-darwin";
  }
  if (process.platform === "win32" && process.arch === "x64") {
    return "x86_64-pc-windows-msvc";
  }
  return null;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("Usage: node scripts/fetch-mihomo.mjs [--target <triple>] [--version <tag>]");
    console.log("Supported targets:", Object.keys(SUPPORTED_TARGETS).join(", "));
    process.exit(0);
  }

  const targetIdx = args.indexOf("--target");
  const target = targetIdx !== -1 ? args[targetIdx + 1] : detectDefaultTarget();
  if (!target || !SUPPORTED_TARGETS[target]) {
    console.error(`Unsupported or unknown target triple: ${target ?? "none"}`);
    console.error("Supported targets:", Object.keys(SUPPORTED_TARGETS).join(", "));
    process.exit(1);
  }

  const ext = target.includes("windows") ? ".exe" : "";
  const outDir = path.resolve(process.cwd(), "src-tauri/binaries");
  const outFile = path.join(outDir, `mihomo-${target}${ext}`);

  fs.mkdirSync(outDir, { recursive: true });
  console.log(`[fetch-mihomo] Target: ${target} -> ${outFile}`);
  console.log("[fetch-mihomo] Scaffold ready (release download pipeline wired in CI/release task).");
}

main();
