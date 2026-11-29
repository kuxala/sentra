import { execFile } from "node:child_process";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { BuiltInProfileIdSchema, CUSTOMER_TYPE_LABELS, StepLogEntrySchema } from "@sentra/contracts";
import type { StepLogEntry } from "@sentra/contracts";
import { parseFindingsMarkdown } from "@sentra/api/public";
import { renderSlideshowPage } from "./slideshow-page";
import type { SlideshowFrame } from "./slideshow-page";

/**
 * Replay of a finished run: the `test` screenshots of `steps.jsonl`, one MP4 when `ffmpeg` answers on the
 * PATH, otherwise the slideshow page. Executions whose findings row is FAIL come first, and their last
 * frame stays on screen longer. The run folder is read only; everything is written into `outputDir`.
 */

const execFileAsync = promisify(execFile);

const DEFAULT_MAX_FRAMES = 600;
const FRAME_DURATION_SECONDS = 0.8;
const FAILED_GROUP_LAST_FRAME_DURATION_SECONDS = 2;
/** The concat demuxer ignores the last entry's duration; a repeated last image makes the final hold work. */
const TAIL_DURATION_SECONDS = 0.04;
const FFMPEG_PROBE_TIMEOUT_MS = 5_000;
const FFMPEG_TIMEOUT_MS = 120_000;
const FFMPEG_MAX_BUFFER = 8 * 1024 * 1024;
const CAPTION_MAX_LENGTH = 140;
/** 720p canvas: even dimensions, width at the 1280 cap, every phone or desktop frame letterboxed, never stretched. */
const VIDEO_WIDTH = 1280;
const VIDEO_HEIGHT = 720;
const VIDEO_FILTER = `scale=${VIDEO_WIDTH}:${VIDEO_HEIGHT}:force_original_aspect_ratio=decrease,pad=${VIDEO_WIDTH}:${VIDEO_HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;
const FINDINGS_FOLDERS = ["FN", "CH"] as const;

export interface BuildReplayParams {
  /** Run folder (`.../runs/<runId>`) to read; never written. */
  runFolder: string;
  /** Folder that receives `frames/`, `captions.json` and `replay.mp4` or `index.html`. */
  outputDir: string;
  /** Upper bound on frames kept. Default 600. */
  maxFrames?: number;
}

export type ReplayResult =
  | { kind: "video"; path: string; frames: number }
  /** `reason` is set when a video was attempted and ffmpeg failed, so the slideshow took over. */
  | { kind: "slideshow"; path: string; frames: number; reason?: string }
  | { kind: "none"; reason: string };

interface ReplayFrame {
  /** Absolute path of the captured screenshot inside the run folder. */
  sourcePath: string;
  caption: string;
  /** Last frame of a failed execution; it gets the longer hold in the video. */
  failedGroupLast: boolean;
}

interface FrameGroup {
  executionKey: string;
  failed: boolean;
  frames: ReplayFrame[];
}

interface CopiedFrame {
  file: string;
  path: string;
  caption: string;
  durationSeconds: number;
}

interface ReadStepsParams {
  path: string;
}

interface ResolveScreenshotParams {
  runFolder: string;
  screenshotPath: string;
}

interface CollectGroupsParams {
  runFolder: string;
  entries: StepLogEntry[];
  failedKeys: ReadonlySet<string>;
}

interface SelectFramesParams {
  groups: FrameGroup[];
  maxFrames: number;
}

interface PickEvenlyParams {
  frames: ReplayFrame[];
  count: number;
}

interface WriteFramesParams {
  outputDir: string;
  frames: ReplayFrame[];
}

interface FramesParams {
  frames: CopiedFrame[];
}

interface WriteVideoParams {
  outputDir: string;
  frames: CopiedFrame[];
}

interface WriteSlideshowParams {
  outputDir: string;
  runName: string;
  frames: CopiedFrame[];
}

/** Invalid lines are skipped: a half-written or foreign line never fails the replay. */
async function readStepEntries({ path }: ReadStepsParams): Promise<StepLogEntry[]> {
  const entries: StepLogEntry[] = [];
  try {
    const lines = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of lines) {
      if (line.trim() === "") {
        continue;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        continue;
      }
      const parsed = StepLogEntrySchema.safeParse(raw);
      if (parsed.success) {
        entries.push(parsed.data);
      }
    }
  } catch {
    // Missing or unreadable steps.jsonl: no frames.
  }
  return entries;
}

/** FAIL rows of `FN/findings.md` and `CH/findings.md`, keyed by the findings/screenshot key. */
async function readFailedKeys({ runFolder }: { runFolder: string }): Promise<Set<string>> {
  const failed = new Set<string>();
  for (const folder of FINDINGS_FOLDERS) {
    let text: string;
    try {
      text = await readFile(join(runFolder, folder, "findings.md"), "utf8");
    } catch {
      continue;
    }
    const parsed = parseFindingsMarkdown({ text });
    if (parsed.status !== "ok") {
      continue;
    }
    for (const row of parsed.value) {
      if (row.status === "FAIL") {
        failed.add(row.scenarioKey);
      }
    }
  }
  return failed;
}

/**
 * The runner stores an absolute path; older or copied folders may carry a path relative to the run folder.
 * Both are realpath-resolved and must stay under the run folder, so `..` segments, symlinks and absolute
 * paths elsewhere (`/etc/hosts`) are skipped, never copied. A skipped frame leaves no gap in the numbering.
 */
async function resolveScreenshotPath({ runFolder, screenshotPath }: ResolveScreenshotParams): Promise<string | null> {
  try {
    const folderReal = await realpath(runFolder);
    const fileReal = await realpath(resolve(folderReal, screenshotPath));
    if (!fileReal.startsWith(folderReal + sep)) {
      return null;
    }
    return (await stat(fileReal)).isFile() ? fileReal : null;
  } catch {
    return null;
  }
}

function customerLabel({ profileId }: { profileId: string }): string {
  const builtIn = BuiltInProfileIdSchema.safeParse(profileId);
  return builtIn.success ? CUSTOMER_TYPE_LABELS[builtIn.data] : profileId;
}

function captionFor({ entry, executionKey }: { entry: StepLogEntry; executionKey: string }): string {
  const label = customerLabel({ profileId: entry.profile.id });
  return `${label} · ${executionKey} · step ${entry.stepIndex}: ${entry.instruction}`.slice(0, CAPTION_MAX_LENGTH);
}

function byExecutionKey({ left, right }: { left: string; right: string }): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Groups ordered failed first, then alphabetically; frames of a group ordered by step index. */
async function collectGroups({ runFolder, entries, failedKeys }: CollectGroupsParams): Promise<FrameGroup[]> {
  const byKey = new Map<string, StepLogEntry[]>();
  for (const entry of entries) {
    if (entry.purpose !== "test" || entry.executionKey === null || entry.screenshot.status !== "captured") {
      continue;
    }
    const group = byKey.get(entry.executionKey);
    if (group === undefined) {
      byKey.set(entry.executionKey, [entry]);
    } else {
      group.push(entry);
    }
  }

  const groups: FrameGroup[] = [];
  for (const [executionKey, groupEntries] of byKey) {
    const ordered = [...groupEntries].sort((left, right) => left.stepIndex - right.stepIndex);
    const resolved = await Promise.all(
      ordered.map(async (entry) => ({
        entry,
        sourcePath:
          entry.screenshot.status === "captured"
            ? await resolveScreenshotPath({ runFolder, screenshotPath: entry.screenshot.path })
            : null,
      })),
    );
    const frames: ReplayFrame[] = [];
    for (const { entry, sourcePath } of resolved) {
      if (sourcePath !== null) {
        frames.push({ sourcePath, caption: captionFor({ entry, executionKey }), failedGroupLast: false });
      }
    }
    if (frames.length === 0) {
      continue;
    }
    const last = frames[frames.length - 1];
    const failed = failedKeys.has(executionKey);
    if (last !== undefined) {
      last.failedGroupLast = failed;
    }
    groups.push({ executionKey, failed, frames });
  }
  return groups.sort((left, right) =>
    left.failed === right.failed
      ? byExecutionKey({ left: left.executionKey, right: right.executionKey })
      : left.failed
        ? -1
        : 1,
  );
}

/** Evenly spaced frames of one group, keeping its first and last frame when more than one is kept. */
function pickEvenly({ frames, count }: PickEvenlyParams): ReplayFrame[] {
  if (count <= 0) {
    return [];
  }
  if (count >= frames.length) {
    return frames;
  }
  if (count === 1) {
    return frames.slice(0, 1);
  }
  const picked: ReplayFrame[] = [];
  for (let index = 0; index < count; index += 1) {
    const position = Math.round((index * (frames.length - 1)) / (count - 1));
    const frame = frames[position];
    if (frame !== undefined) {
      picked.push(frame);
    }
  }
  return picked;
}

/**
 * Over `maxFrames`, every frame of a failed group is kept first (even if those alone exceed the cap),
 * then the remaining budget is shared evenly across the other groups.
 */
function selectFrames({ groups, maxFrames }: SelectFramesParams): ReplayFrame[] {
  const total = groups.reduce((sum, group) => sum + group.frames.length, 0);
  if (total <= maxFrames) {
    return groups.flatMap((group) => group.frames);
  }

  const failedFrames = groups.filter((group) => group.failed).flatMap((group) => group.frames);
  const otherGroups = groups.filter((group) => !group.failed);
  const budget = maxFrames - failedFrames.length;
  if (budget <= 0 || otherGroups.length === 0) {
    return failedFrames;
  }

  const share = Math.floor(budget / otherGroups.length);
  const extra = budget % otherGroups.length;
  const selected = [...failedFrames];
  otherGroups.forEach((group, position) => {
    selected.push(...pickEvenly({ frames: group.frames, count: share + (position < extra ? 1 : 0) }));
  });
  return selected;
}

/** Frames copied as `frames/0001.png`, `0002.png`, …; the folder is rebuilt so a smaller replay leaves no stale frames. */
async function writeFrames({ outputDir, frames }: WriteFramesParams): Promise<CopiedFrame[]> {
  const framesDir = join(outputDir, "frames");
  await rm(framesDir, { recursive: true, force: true });
  await mkdir(framesDir, { recursive: true });
  const copied: CopiedFrame[] = [];
  for (const [index, frame] of frames.entries()) {
    const file = `${String(index + 1).padStart(4, "0")}.png`;
    const path = join(framesDir, file);
    await copyFile(frame.sourcePath, path);
    copied.push({
      file,
      path,
      caption: frame.caption,
      durationSeconds: frame.failedGroupLast ? FAILED_GROUP_LAST_FRAME_DURATION_SECONDS : FRAME_DURATION_SECONDS,
    });
  }
  return copied;
}

async function writeCaptions({ outputDir, frames }: { outputDir: string; frames: CopiedFrame[] }): Promise<void> {
  const captions = frames.map((frame) => frame.caption);
  await writeFile(join(outputDir, "captions.json"), `${JSON.stringify(captions, null, 2)}\n`, "utf8");
}

async function hasFfmpeg(): Promise<boolean> {
  try {
    await execFileAsync("ffmpeg", ["-version"], {
      encoding: "utf8",
      timeout: FFMPEG_PROBE_TIMEOUT_MS,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

/** Concat demuxer paths are single-quoted; forward slashes work on Windows too. */
function concatPath({ path }: { path: string }): string {
  return path.replaceAll("\\", "/").replaceAll("'", "'\\''");
}

function concatList({ frames }: FramesParams): string {
  const lines: string[] = [];
  for (const frame of frames) {
    lines.push(`file '${concatPath({ path: frame.path })}'`, `duration ${frame.durationSeconds.toFixed(2)}`);
  }
  const last = frames[frames.length - 1];
  if (last !== undefined) {
    lines.push(`file '${concatPath({ path: last.path })}'`, `duration ${TAIL_DURATION_SECONDS.toFixed(2)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** H.264, `yuv420p`, 1280x720 at most. Non-zero exit or the 120 second timeout rejects. */
async function writeVideo({ outputDir, frames }: WriteVideoParams): Promise<string> {
  const listPath = join(outputDir, "replay-frames.txt");
  await writeFile(listPath, concatList({ frames }), "utf8");
  const videoPath = join(outputDir, "replay.mp4");
  await execFileAsync(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listPath,
      "-vf",
      VIDEO_FILTER,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      videoPath,
    ],
    { encoding: "utf8", timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_MAX_BUFFER, windowsHide: true },
  );
  return videoPath;
}

function ffmpegFailureReason({ error }: { error: unknown }): string {
  if (typeof error === "object" && error !== null) {
    const failure = error as { killed?: boolean; stderr?: string | Buffer; message?: string };
    if (failure.killed === true) {
      return `ffmpeg timed out after ${FFMPEG_TIMEOUT_MS / 1000} seconds`;
    }
    const stderr = typeof failure.stderr === "string" ? failure.stderr : (failure.stderr?.toString("utf8") ?? "");
    const line = stderr
      .split("\n")
      .map((value) => value.trim())
      .find((value) => value.length > 0);
    if (line !== undefined) {
      return line.slice(0, 300);
    }
    if (failure.message !== undefined) {
      return failure.message.slice(0, 300);
    }
  }
  return "ffmpeg failed";
}

async function writeSlideshow({ outputDir, runName, frames }: WriteSlideshowParams): Promise<string> {
  const pageFrames: SlideshowFrame[] = frames.map((frame) => ({ file: frame.file, caption: frame.caption }));
  const html = renderSlideshowPage({ frames: pageFrames, title: `Sentra replay · ${runName}` });
  const path = join(outputDir, "index.html");
  await writeFile(path, html, "utf8");
  return path;
}

export interface PruneReplayIntermediatesParams {
  outputDir: string;
}

/**
 * Drops the inputs of the MP4 (`frames/`, `replay-frames.txt`, `captions.json`) once a video exists.
 * Callers keep them for a slideshow result, where the frames are the replay.
 */
export async function pruneReplayIntermediates({ outputDir }: PruneReplayIntermediatesParams): Promise<void> {
  await rm(join(outputDir, "frames"), { recursive: true, force: true });
  await rm(join(outputDir, "replay-frames.txt"), { force: true });
  await rm(join(outputDir, "captions.json"), { force: true });
}

export async function buildReplay({
  runFolder,
  outputDir,
  maxFrames = DEFAULT_MAX_FRAMES,
}: BuildReplayParams): Promise<ReplayResult> {
  const entries = await readStepEntries({ path: join(runFolder, "steps.jsonl") });
  const failedKeys = await readFailedKeys({ runFolder });
  const groups = await collectGroups({ runFolder, entries, failedKeys });
  const selected = selectFrames({ groups, maxFrames });
  if (selected.length === 0) {
    return { kind: "none", reason: "no screenshots" };
  }

  const frames = await writeFrames({ outputDir, frames: selected });
  await writeCaptions({ outputDir, frames });
  const runName = basename(runFolder);

  if (await hasFfmpeg()) {
    try {
      const path = await writeVideo({ outputDir, frames });
      return { kind: "video", path, frames: frames.length };
    } catch (error) {
      const reason = ffmpegFailureReason({ error });
      await rm(join(outputDir, "replay.mp4"), { force: true });
      const path = await writeSlideshow({ outputDir, runName, frames });
      return { kind: "slideshow", path, frames: frames.length, reason };
    }
  }

  const path = await writeSlideshow({ outputDir, runName, frames });
  return { kind: "slideshow", path, frames: frames.length };
}
