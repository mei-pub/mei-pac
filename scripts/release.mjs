#!/usr/bin/env node
/**
 * Mei PAC / MeiRoute Release Script
 *
 * Synchronizes version across package.json, src-tauri/Cargo.toml, and
 * src-tauri/tauri.conf.json, runs full Lite + Full verification checks,
 * commits, creates an annotated git tag `vX.Y.Z`, and pushes to `origin`
 * to trigger the GitHub Actions Release workflow.
 *
 * Usage:
 *   npm run release -- [current|patch|minor|major|X.Y.Z] [--dry-run] [--skip-tests] [--allow-branch]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const PKG_PATH = path.join(ROOT, "package.json");
const CARGO_PATH = path.join(ROOT, "src-tauri", "Cargo.toml");
const TAURI_CONF_PATH = path.join(ROOT, "src-tauri", "tauri.conf.json");

function printHelp() {
  console.log(`Usage: npm run release -- [current|patch|minor|major|X.Y.Z] [options]

Options:
  --dry-run        Print planned actions without modifying files, tagging, or pushing
  --skip-tests     Skip local typecheck and Rust test suites
  --allow-branch   Allow releasing from a branch other than main
  --help, -h       Show this help message
`);
}

function parseArgs(argv) {
  const opts = {
    bump: "current",
    dryRun: false,
    skipTests: false,
    allowBranch: false,
    help: false,
  };
  for (const arg of argv) {
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--skip-tests") opts.skipTests = true;
    else if (arg === "--allow-branch") opts.allowBranch = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (!arg.startsWith("-")) opts.bump = arg;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return opts;
}

function computeNextVersion(current, bump) {
  if (bump === "current") return current;
  const match = current.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) throw new Error(`Invalid current semver: ${current}`);
  let [, major, minor, patch] = match.map(Number);
  if (bump === "patch") return `${major}.${minor}.${patch + 1}`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  if (bump === "major") return `${major + 1}.0.0`;
  const clean = bump.replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(clean)) {
    throw new Error(`Invalid version target: ${bump}`);
  }
  return clean;
}

function run(cmd, args, { capture = false } = {}) {
  const env = {
    ...process.env,
    PATH: `${process.env.HOME || ""}/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ""}`,
  };
  if (capture) {
    return execFileSync(cmd, args, { cwd: ROOT, env, encoding: "utf8" }).trim();
  }
  execFileSync(cmd, args, { cwd: ROOT, env, stdio: "inherit" });
  return "";
}

function updateVersionFiles(nextVersion) {
  // 1. package.json
  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  pkg.version = nextVersion;
  fs.writeFileSync(PKG_PATH, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

  // 2. src-tauri/tauri.conf.json
  const tauriConf = JSON.parse(fs.readFileSync(TAURI_CONF_PATH, "utf8"));
  tauriConf.version = nextVersion;
  fs.writeFileSync(TAURI_CONF_PATH, `${JSON.stringify(tauriConf, null, 2)}\n`, "utf8");

  // 3. src-tauri/Cargo.toml (package.version only)
  const cargoRaw = fs.readFileSync(CARGO_PATH, "utf8");
  const updatedCargo = cargoRaw.replace(
    /(\[package\][\s\S]*?\nversion\s*=\s*")[^"]+(")/,
    `$1${nextVersion}$2`
  );
  if (updatedCargo === cargoRaw && !cargoRaw.includes(`version = "${nextVersion}"`)) {
    throw new Error("Failed to update version in src-tauri/Cargo.toml");
  }
  fs.writeFileSync(CARGO_PATH, updatedCargo, "utf8");
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, "utf8"));
  const currentVersion = pkg.version;
  const nextVersion = computeNextVersion(currentVersion, opts.bump);
  const tag = `v${nextVersion}`;

  const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"], { capture: true });
  const dirty = run("git", ["status", "--porcelain"], { capture: true });
  const existingTag = run("git", ["tag", "-l", tag], { capture: true });

  console.log(`[release] Branch:  ${branch}`);
  console.log(`[release] Version: ${currentVersion} -> ${nextVersion} (tag: ${tag})`);
  console.log(`[release] Mode:    ${opts.dryRun ? "DRY RUN" : "LIVE"}`);

  if (!opts.allowBranch && branch !== "main") {
    throw new Error(`Release must run on 'main' branch (current: '${branch}'). Pass --allow-branch to override.`);
  }
  if (dirty) {
    throw new Error("Working tree has uncommitted changes. Commit or stash them before releasing.");
  }
  if (existingTag) {
    throw new Error(`Git tag '${tag}' already exists.`);
  }

  if (opts.dryRun) {
    console.log(`[release] Dry run checks passed. Would verify tests, tag '${tag}', and push to origin.`);
    return;
  }

  if (!opts.skipTests) {
    console.log("[release] Running frontend typecheck...");
    run("npm", ["run", "typecheck"]);
    console.log("[release] Running Rust tests (Mei PAC / Lite)...");
    run("cargo", ["test", "--manifest-path", "src-tauri/Cargo.toml"]);
    console.log("[release] Running Rust tests (MeiRoute / Full)...");
    run("cargo", ["test", "--manifest-path", "src-tauri/Cargo.toml", "--features", "core-mihomo"]);
  }

  if (nextVersion !== currentVersion) {
    console.log(`[release] Bumping version files to ${nextVersion}...`);
    updateVersionFiles(nextVersion);
    run("git", ["add", "package.json", "src-tauri/Cargo.toml", "src-tauri/tauri.conf.json"]);
    run("git", ["commit", "-m", `chore(release): ${tag}`]);
  }

  console.log(`[release] Creating annotated tag ${tag}...`);
  run("git", ["tag", "-a", tag, "-m", `Release ${tag}`]);

  console.log(`[release] Pushing ${branch} and ${tag} to origin...`);
  run("git", ["push", "origin", branch]);
  run("git", ["push", "origin", tag]);

  console.log(`[release] Done! GitHub Actions release workflow triggered for ${tag}.`);
}

try {
  main();
} catch (err) {
  console.error(`[release] ERROR: ${err.message}`);
  process.exit(1);
}
