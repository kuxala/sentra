import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SENTRA_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SOURCE_DIRS = [join("apps", "runner", "src"), join("packages", "contracts", "src")];
const SOURCE_FILE = /\.ts$/;
const TEST_FILE = /\.test\.ts$/;

function sourceFilesOf({ dir }: { dir: string }): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sourceFilesOf({ dir: path });
      return entry.isFile() && SOURCE_FILE.test(entry.name) && !TEST_FILE.test(entry.name) ? [path] : [];
    });
  } catch {
    return [];
  }
}

/** Path, size and mtime of every runner and contracts source file: a daemon whose value differs runs older code than the CLI. */
export function runnerSourceVersion(): string {
  const hash = createHash("sha1");
  for (const path of SOURCE_DIRS.flatMap((dir) => sourceFilesOf({ dir: join(SENTRA_ROOT, dir) })).sort()) {
    const stats = statSync(path, { throwIfNoEntry: false });
    hash.update(`${relative(SENTRA_ROOT, path)}\0${stats?.size ?? -1}\0${stats?.mtimeMs ?? -1}\n`);
  }
  return hash.digest("hex").slice(0, 16);
}
