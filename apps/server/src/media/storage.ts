import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

export class MediaStorage {
  readonly uploadsDir: string;
  readonly assetsDir: string;
  readonly previewsDir: string;
  readonly videoPreviewsDir: string;
  readonly instagramDir: string;
  readonly renderedDir: string;
  readonly liveVideosDir: string;

  constructor(readonly dataDir: string) {
    for (const name of ['uploads', 'assets', 'previews', 'video-previews', 'instagram', 'rendered', 'live-videos']) {
      mkdirSync(resolve(dataDir, name), { recursive: true });
    }
    this.uploadsDir = realpathSync(resolve(dataDir, 'uploads'));
    this.assetsDir = realpathSync(resolve(dataDir, 'assets'));
    this.previewsDir = realpathSync(resolve(dataDir, 'previews'));
    this.videoPreviewsDir = realpathSync(resolve(dataDir, 'video-previews'));
    this.instagramDir = realpathSync(resolve(dataDir, 'instagram'));
    this.renderedDir = realpathSync(resolve(dataDir, 'rendered'));
    this.liveVideosDir = realpathSync(resolve(dataDir, 'live-videos'));
  }

  private safeName(name: string): string {
    if (!name || name === '.' || name === '..' || basename(name) !== name || name.includes('/') || name.includes('\\') || name.includes('\0')) {
      throw new Error('Ungültiger Medienpfad.');
    }
    return name;
  }

  uploadPath(name: string): string { return join(this.uploadsDir, this.safeName(name)); }
  assetPath(name: string): string { return join(this.assetsDir, this.safeName(name)); }
  videoPreviewPath(assetId: string): string { return join(this.videoPreviewsDir, `${this.safeName(assetId)}.mp4`); }
  videoPosterPath(assetId: string): string { return join(this.videoPreviewsDir, `${this.safeName(assetId)}.jpg`); }
  videoFilmstripPath(assetId: string): string { return join(this.videoPreviewsDir, `${this.safeName(assetId)}.filmstrip.jpg`); }
  renderedPath(beitragId: string): string { return join(this.renderedDir, `${this.safeName(beitragId)}.mp4`); }
  liveVideoPath(id: string, version: string): string { return join(this.liveVideosDir, `${this.safeName(id)}~${this.safeName(version)}.mp4`); }
  previewPath(id: string, mimeType: 'image/jpeg' | 'image/png' = 'image/jpeg'): string {
    return join(this.previewsDir, `${this.safeName(id)}.${mimeType === 'image/png' ? 'png' : 'jpg'}`);
  }

  /** Per-channel Instagram media file path; creates the channel directory. */
  instagramMediaPath(channelId: string, fileName: string): string {
    const channelDir = join(this.instagramDir, this.safeName(channelId));
    const path = join(channelDir, this.safeName(fileName));
    mkdirSync(channelDir, { recursive: true });
    // A pre-planted symlinked channel directory must not lead outside the Instagram media dir.
    if (!this.contained(realpathSync(channelDir), this.instagramDir)) throw new Error('Ungültiger Medienpfad.');
    return this.resolveFile(path, [this.instagramDir]);
  }

  private contained(path: string, dir: string): boolean {
    const rel = relative(realpathSync(dir), path);
    return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  }

  private resolveFile(path: string, dirs: string[]): string {
    const absolute = resolve(path);
    if (!dirs.some((dir) => this.contained(absolute, dir))) throw new Error('Ungültiger Medienpfad.');
    // Never serve a symlink that can point beyond the media directory.
    if (existsSync(absolute) && !dirs.some((dir) => this.contained(realpathSync(absolute), dir))) {
      throw new Error('Ungültiger Medienpfad.');
    }
    return absolute;
  }

  resolveAssetPath(path: string): string { return this.resolveFile(path, [this.assetsDir]); }

  resolveInstagramPath(path: string): string { return this.resolveFile(path, [this.instagramDir]); }

  resolveRenderedPath(path: string): string { return this.resolveFile(path, [this.renderedDir]); }

  /** Remove a channel's whole Instagram media directory (no-op when absent). */
  removeChannelInstagramDir(channelId: string): void {
    const target = join(this.instagramDir, this.safeName(channelId));
    // rmSync never follows a symlinked directory; it only removes the link itself.
    rmSync(target, { recursive: true, force: true });
  }

  deleteFile(path: string): void {
    const target = this.resolveFile(path, [
      this.uploadsDir,
      this.assetsDir,
      this.previewsDir,
      this.videoPreviewsDir,
      this.instagramDir,
      this.renderedDir,
      this.liveVideosDir,
    ]);
    if (existsSync(target)) {
      if (!lstatSync(target).isFile()) throw new Error('Ungültiger Medienpfad.');
      unlinkSync(target);
    }
  }

  writePreview(id: string, data: Buffer, mimeType: 'image/jpeg' | 'image/png'): string {
    const path = this.previewPath(id, mimeType);
    const previous = this.previewPath(id, mimeType === 'image/png' ? 'image/jpeg' : 'image/png');
    this.deleteFile(previous);
    // Refuse symlink overwrite, including one installed between requests.
    if (existsSync(path) && !lstatSync(path).isFile()) throw new Error('Ungültiger Medienpfad.');
    this.resolveFile(path, [this.previewsDir]);
    writeFileSync(path, data, { flag: 'w' });
    return path;
  }

  findPreview(id: string): { path: string; mimeType: 'image/jpeg' | 'image/png' } | null {
    for (const mimeType of ['image/jpeg', 'image/png'] as const) {
      const path = this.previewPath(id, mimeType);
      if (existsSync(path)) {
        this.resolveFile(path, [this.previewsDir]);
        if (statSync(path).isFile()) return { path, mimeType };
      }
    }
    return null;
  }

  readPreview(id: string): { data: Buffer; mimeType: 'image/jpeg' | 'image/png' } | null {
    const preview = this.findPreview(id);
    return preview ? { data: readFileSync(preview.path), mimeType: preview.mimeType } : null;
  }

  measureUsedBytes(): number {
    const measure = (dir: string): number => readdirSync(dir, { withFileTypes: true }).reduce((total, entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return total + measure(path);
      return total + (entry.isFile() ? statSync(path).size : 0);
    }, 0);
    return [
      this.uploadsDir,
      this.assetsDir,
      this.previewsDir,
      this.videoPreviewsDir,
      this.instagramDir,
      this.renderedDir,
      this.liveVideosDir,
    ].reduce((total, dir) => total + measure(dir), 0);
  }
}
