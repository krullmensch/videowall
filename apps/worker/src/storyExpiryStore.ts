import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Writes `<path>.tmp.<pid>` and renames it over `path`, so readers never see a partial file. */
export function writeFileAtomic(path: string, data: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}`;
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, path);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // temp file may not exist
    }
    throw error;
  }
}

/**
 * Persists `<story render file> -> expiresAt (ISO)` in `<mediaDir>/.story-expiry.json` so the
 * worker can enforce story expiry from the Mac's own clock, even while wall-server is unreachable.
 * Every call re-reads the file; a missing or corrupt file is treated as empty.
 */
export class StoryExpiryStore {
  private readonly path: string;

  constructor(mediaDir: string) {
    this.path = join(mediaDir, '.story-expiry.json');
  }

  record(fileName: string, expiresAtIso: string): void {
    const entries = this.load();
    entries[fileName] = expiresAtIso;
    this.save(entries);
  }

  /** File names whose `expiresAt` is at or before `now`. */
  listExpired(now: Date): string[] {
    const nowMs = now.getTime();
    return Object.entries(this.load())
      .filter(([, iso]) => Date.parse(iso) <= nowMs)
      .map(([fileName]) => fileName);
  }

  remove(fileName: string): void {
    const entries = this.load();
    if (!(fileName in entries)) return;
    delete entries[fileName];
    this.save(entries);
  }

  /** Drops every entry whose file name is not in `validFileNames`. */
  pruneToSet(validFileNames: ReadonlySet<string>): void {
    const entries = this.load();
    let changed = false;
    for (const fileName of Object.keys(entries)) {
      if (!validFileNames.has(fileName)) {
        delete entries[fileName];
        changed = true;
      }
    }
    if (changed) this.save(entries);
  }

  private load(): Record<string, string> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch {
      return {};
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const entries: Record<string, string> = {};
    for (const [fileName, iso] of Object.entries(parsed)) {
      if (typeof iso === 'string' && Number.isFinite(Date.parse(iso))) entries[fileName] = iso;
    }
    return entries;
  }

  private save(entries: Record<string, string>): void {
    writeFileAtomic(this.path, JSON.stringify(entries, null, 2));
  }
}
