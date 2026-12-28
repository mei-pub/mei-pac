#!/usr/bin/env node
/**
 * Download and extract pinned Mihomo sidecar binaries into src-tauri/binaries/.
 *
 * Zero external npm dependencies (uses Node.js built-in fetch, zlib, crypto, fs).
 *
 * Usage:
 *   node scripts/fetch-mihomo.mjs [--target <rust-target-triple>] [--version <tag>] [--out-dir <dir>] [--force] [--dry-run]
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import zlib from "node:zlib";

const DEFAULT_VERSION = "v1.19.10";
const RELEASE_BASE_URL = "https://github.com/MetaCubeX/mihomo/releases/download";
const MIN_BINARY_BYTES = 100 * 1024; // 100 KiB sanity floor to reject HTML/error responses

const SUPPORTED_TARGETS = {
  "aarch64-apple-darwin": {
    assetPrefix: "mihomo-darwin-arm64",
    archiveExt: ".gz",
    binaryExt: "",
    isUnix: true,
  },
  "x86_64-apple-darwin": {
    assetPrefix: "mihomo-darwin-amd64",
    archiveExt: ".gz",
    binaryExt: "",
    isUnix: true,
  },
  "x86_64-pc-windows-msvc": {
    assetPrefix: "mihomo-windows-amd64",
    archiveExt: ".zip",
    binaryExt: ".exe",
    isUnix: false,
  },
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

function printHelp() {
  console.log(`Usage: node scripts/fetch-mihomo.mjs [options]

Options:
  --target <triple>   Rust target triple (default: auto-detected from host)
  --version <tag>     Mihomo release tag (default: $MIHOMO_VERSION or ${DEFAULT_VERSION})
  --out-dir <dir>     Output directory (default: src-tauri/binaries)
  --force             Re-download even if target binary already exists
  --dry-run           Print resolved download URL and output path without fetching
  -h, --help          Show this help message

Supported targets:
  ${Object.keys(SUPPORTED_TARGETS).join("\n  ")}`);
}

function parseArgs(argv) {
  const opts = {
    target: null,
    version: process.env.MIHOMO_VERSION || DEFAULT_VERSION,
    outDir: path.resolve(process.cwd(), "src-tauri/binaries"),
    force: false,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--force") {
      opts.force = true;
    } else if (arg === "--target") {
      opts.target = argv[++i] ?? null;
    } else if (arg.startsWith("--target=")) {
      opts.target = arg.slice("--target=".length);
    } else if (arg === "--version") {
      opts.version = argv[++i] ?? "";
    } else if (arg.startsWith("--version=")) {
      opts.version = arg.slice("--version=".length);
    } else if (arg === "--out-dir") {
      const val = argv[++i];
      if (!val) {
        throw new Error("--out-dir requires a directory path");
      }
      opts.outDir = path.resolve(process.cwd(), val);
    } else if (arg.startsWith("--out-dir=")) {
      opts.outDir = path.resolve(process.cwd(), arg.slice("--out-dir=".length));
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function normalizeVersion(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) {
    throw new Error("Mihomo version must not be empty");
  }
  return trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
}

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * Pure-Node ZIP extractor for single executable archives (supports Stored=0 and Deflate=8).
 * Reads the Central Directory so archives with data descriptors work reliably across OSes.
 */
function extractExeFromZip(zipBuf) {
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  const minEocdOffset = Math.max(0, zipBuf.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= minEocdOffset; i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: End of Central Directory record not found");
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  let cursor = cdOffset;
  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("Invalid ZIP archive: malformed Central Directory header");
    }
    const compressionMethod = zipBuf.readUInt16LE(cursor + 10);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const fileNameLength = zipBuf.readUInt16LE(cursor + 28);
    const extraLength = zipBuf.readUInt16LE(cursor + 30);
    const commentLength = zipBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);
    const fileName = zipBuf
      .subarray(cursor + 46, cursor + 46 + fileNameLength)
      .toString("utf8");

    cursor += 46 + fileNameLength + extraLength + commentLength;

    if (!fileName.toLowerCase().endsWith(".exe")) {
      continue;
    }

    if (zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP archive: bad Local File Header for ${fileName}`);
    }
    const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedData = zipBuf.subarray(dataStart, dataStart + compressedSize);

    if (compressionMethod === 0) {
      return { fileName, data: Buffer.from(compressedData) };
    }
    if (compressionMethod === 8) {
      return { fileName, data: zlib.inflateRawSync(compressedData) };
    }
    throw new Error(
      `Unsupported ZIP compression method ${compressionMethod} for ${fileName}`
    );
  }

  throw new Error("No .exe binary found inside Mihomo ZIP archive");
}

function extractBinary(archiveBuf, archiveExt) {
  if (archiveExt === ".gz") {
    if (archiveBuf.length < 2 || archiveBuf[0] !== 0x1f || archiveBuf[1] !== 0x8b) {
      throw new Error("Downloaded file is not a valid gzip archive");
    }
    return { entryName: "gzip-stream", data: zlib.gunzipSync(archiveBuf) };
  }
  if (archiveExt === ".zip") {
    const { fileName, data } = extractExeFromZip(archiveBuf);
    return { entryName: fileName, data };
  }
  throw new Error(`Unsupported archive format: ${archiveExt}`);
}

async function downloadArchive(url) {
  const headers = {
    "User-Agent": "mei-pac-fetch-mihomo/1.0",
    Accept: "application/octet-stream",
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const res = await fetch(url, { headers, redirect: "follow" });
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status} ${res.statusText}`);
  }
  const arrayBuf = await res.arrayBuffer();
  return Buffer.from(arrayBuf);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const target = opts.target || detectDefaultTarget();
  if (!target || !SUPPORTED_TARGETS[target]) {
    console.error(`Unsupported or unknown target triple: ${target ?? "none"}`);
    console.error(`Supported targets: ${Object.keys(SUPPORTED_TARGETS).join(", ")}`);
    process.exit(1);
  }

  const version = normalizeVersion(opts.version);
  const spec = SUPPORTED_TARGETS[target];
  const assetName = `${spec.assetPrefix}-${version}${spec.archiveExt}`;
  const downloadUrl = `${RELEASE_BASE_URL}/${version}/${assetName}`;
  const outFile = path.join(opts.outDir, `mihomo-${target}${spec.binaryExt}`);

  console.log(`[fetch-mihomo] Version : ${version}`);
  console.log(`[fetch-mihomo] Target  : ${target}`);
  console.log(`[fetch-mihomo] Asset   : ${assetName}`);
  console.log(`[fetch-mihomo] URL     : ${downloadUrl}`);
  console.log(`[fetch-mihomo] Output  : ${outFile}`);

  if (opts.dryRun) {
    console.log("[fetch-mihomo] Dry run complete (no network request or file writes performed).");
    return;
  }

  if (!opts.force && fs.existsSync(outFile)) {
    const stat = fs.statSync(outFile);
    if (stat.size >= MIN_BINARY_BYTES) {
      console.log(
        `[fetch-mihomo] Existing binary found (${stat.size} bytes). Use --force to re-download.`
      );
      return;
    }
  }

  fs.mkdirSync(opts.outDir, { recursive: true });

  console.log(`[fetch-mihomo] Downloading ${downloadUrl} ...`);
  const archiveBuf = await downloadArchive(downloadUrl);
  console.log(
    `[fetch-mihomo] Downloaded ${archiveBuf.length} bytes (sha256: ${sha256Hex(archiveBuf)})`
  );

  const { entryName, data: binaryBuf } = extractBinary(archiveBuf, spec.archiveExt);
  if (binaryBuf.length < MIN_BINARY_BYTES) {
    throw new Error(
      `Extracted binary is unexpectedly small (${binaryBuf.length} bytes < ${MIN_BINARY_BYTES} bytes)`
    );
  }

  const tmpFile = `${outFile}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmpFile, binaryBuf);
    if (spec.isUnix && process.platform !== "win32") {
      fs.chmodSync(tmpFile, 0o755);
    }
    fs.renameSync(tmpFile, outFile);
  } catch (err) {
    if (fs.existsSync(tmpFile)) {
      fs.rmSync(tmpFile, { force: true });
    }
    throw err;
  }

  console.log(
    `[fetch-mihomo] Extracted ${entryName} -> ${outFile} (${binaryBuf.length} bytes, sha256: ${sha256Hex(binaryBuf)})`
  );
}

main().catch((err) => {
  console.error(`[fetch-mihomo] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
