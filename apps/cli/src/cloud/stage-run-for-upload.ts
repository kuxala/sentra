import { execFile } from "node:child_process";
import { cpSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { promisify } from "node:util";

/**
 * Upload copy of a run folder. Screenshots are recompressed as PNG in place (same name, same format, so
 * every path in the run JSON still resolves and the content type stays right): downscaled to
 * `MAX_WIDTH` and reduced to a 128 colour palette. The local run folder is never touched.
 * Needs ImageMagick (`magick`) or `ffmpeg`; without either the copy keeps the original PNGs.
 */

const execFileAsync = promisify(execFile);

const MAX_WIDTH = 1280;
const PALETTE_COLORS = 128;
const CONVERT_TIMEOUT_MS = 30_000;
const CONCURRENCY = 4;
const PROBE_TIMEOUT_MS = 5_000;

export interface StageRunForUploadParams {
  runFolder: string;
  /** Replaced on every call. */
  stagingDir: string;
}

type PngEncoder = "magick" | "ffmpeg" | "none";

interface RecompressPngParams {
  encoder: Exclude<PngEncoder, "none">;
  path: string;
}

async function isRunnable({ command, args }: { command: string; args: readonly string[] }): Promise<boolean> {
  try {
    await execFileAsync(command, [...args], { timeout: PROBE_TIMEOUT_MS, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function detectEncoder(): Promise<PngEncoder> {
  if (await isRunnable({ command: "magick", args: ["-version"] })) return "magick";
  if (await isRunnable({ command: "ffmpeg", args: ["-version"] })) return "ffmpeg";
  return "none";
}

function listPngs({ root }: { root: string }): string[] {
  const found: string[] = [];
  const pending: string[] = [root];
  while (pending.length > 0) {
    const directory = pending.pop();
    if (directory === undefined) continue;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile() && extname(entry.name).toLowerCase() === ".png") found.push(path);
    }
  }
  return found;
}

function encoderArgs({ encoder, input, output }: { encoder: Exclude<PngEncoder, "none">; input: string; output: string }): {
  command: string;
  args: string[];
} {
  if (encoder === "magick") {
    return {
      command: "magick",
      args: [input, "-resize", `${MAX_WIDTH}x>`, "-colors", String(PALETTE_COLORS), "-define", "png:compression-level=9", `PNG8:${output}`],
    };
  }
  const filter =
    `scale='min(${MAX_WIDTH},iw)':-2,split[a][b];[a]palettegen=max_colors=${PALETTE_COLORS}[p];` +
    "[b][p]paletteuse=dither=bayer:bayer_scale=5";
  return { command: "ffmpeg", args: ["-v", "error", "-y", "-i", input, "-vf", filter, "-compression_level", "9", "-f", "image2", output] };
}

/** Replaces the file only when the result is smaller; any failure leaves the original in place. */
async function recompressPng({ encoder, path }: RecompressPngParams): Promise<void> {
  const temporary = `${path}.tmp.png`;
  try {
    const { command, args } = encoderArgs({ encoder, input: path, output: temporary });
    await execFileAsync(command, args, { timeout: CONVERT_TIMEOUT_MS, windowsHide: true });
    if (statSync(temporary).size < statSync(path).size) {
      renameSync(temporary, path);
    }
  } catch {
    // keep the original screenshot
  } finally {
    rmSync(temporary, { force: true });
  }
}

export async function stageRunForUpload({ runFolder, stagingDir }: StageRunForUploadParams): Promise<string> {
  rmSync(stagingDir, { recursive: true, force: true });
  const staged = join(stagingDir, basename(runFolder));
  cpSync(runFolder, staged, { recursive: true });
  const encoder = await detectEncoder();
  if (encoder === "none") {
    return staged;
  }
  const queue = listPngs({ root: staged });
  const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
      await recompressPng({ encoder, path });
    }
  });
  await Promise.all(workers);
  return staged;
}
