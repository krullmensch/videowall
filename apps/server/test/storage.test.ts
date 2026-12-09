import { afterEach, expect, it } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MediaStorage } from '../src/media/storage.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it('creates media directories, stores previews, and measures recursive file bytes', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'videowand-storage-'));
  dirs.push(dir);
  const storage = new MediaStorage(join(dir, 'media'));
  expect(existsSync(storage.uploadsDir)).toBe(true);
  expect(existsSync(storage.assetsDir)).toBe(true);
  expect(existsSync(storage.previewsDir)).toBe(true);
  writeFileSync(storage.assetPath('one.png'), Buffer.from('1234'));
  mkdirSync(join(storage.assetsDir, 'nested'));
  writeFileSync(join(storage.assetsDir, 'nested', 'two.png'), Buffer.from('12'));
  const preview = storage.writePreview('beitrag-1', Buffer.from('abc'), 'image/png');
  expect(readFileSync(preview).toString()).toBe('abc');
  expect(storage.findPreview('beitrag-1')).toEqual({ path: preview, mimeType: 'image/png' });
  expect(storage.measureUsedBytes()).toBe(9);
  storage.deleteFile(preview);
  expect(storage.findPreview('beitrag-1')).toBeNull();
});

it('rejects traversal and symlink escape without deleting files outside media', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'videowand-storage-'));
  dirs.push(dir);
  const storage = new MediaStorage(join(dir, 'media'));
  const outside = join(dir, 'outside.txt');
  writeFileSync(outside, 'keep');
  expect(() => storage.assetPath('../outside.txt')).toThrow();
  expect(() => storage.deleteFile(outside)).toThrow();
  const symlink = storage.assetPath('link');
  symlinkSync(outside, symlink);
  expect(() => storage.resolveAssetPath(symlink)).toThrow();
  expect(storage.measureUsedBytes()).toBe(0);
  expect(readFileSync(outside, 'utf8')).toBe('keep');
});

it('stores Instagram media per channel, validates names, counts bytes and removes channel dirs', () => {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'videowand-storage-'));
  dirs.push(dir);
  const storage = new MediaStorage(join(dir, 'media'));
  expect(existsSync(storage.instagramDir)).toBe(true);

  const path = storage.instagramMediaPath('chan-1', 'story.mp4');
  expect(path).toBe(join(storage.instagramDir, 'chan-1', 'story.mp4'));
  writeFileSync(path, Buffer.from('12345'));
  expect(storage.resolveInstagramPath(path)).toBe(path);
  expect(storage.measureUsedBytes()).toBe(5);

  expect(() => storage.instagramMediaPath('../evil', 'a.mp4')).toThrow('Ungültiger Medienpfad.');
  expect(() => storage.instagramMediaPath('chan-1', '../a.mp4')).toThrow('Ungültiger Medienpfad.');
  expect(() => storage.instagramMediaPath('', 'a.mp4')).toThrow('Ungültiger Medienpfad.');
  expect(() => storage.resolveInstagramPath(join(storage.assetsDir, 'x.png'))).toThrow('Ungültiger Medienpfad.');
  expect(() => storage.resolveInstagramPath(storage.instagramDir)).toThrow('Ungültiger Medienpfad.');

  storage.deleteFile(path);
  expect(existsSync(path)).toBe(false);

  writeFileSync(storage.instagramMediaPath('chan-2', 'a.jpg'), Buffer.from('xx'));
  storage.removeChannelInstagramDir('chan-2');
  expect(existsSync(join(storage.instagramDir, 'chan-2'))).toBe(false);
  expect(() => storage.removeChannelInstagramDir('../assets')).toThrow('Ungültiger Medienpfad.');
  storage.removeChannelInstagramDir('never-existed');
});
