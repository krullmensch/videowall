import { BeitragRenderer } from './beitragRenderer.js';
import { readWorkerConfig } from './config.js';
import { DeviceClient } from './deviceClient.js';
import { HeartbeatReporter } from './heartbeat.js';
import { LiveVideoSync } from './liveVideoSync.js';
import { PlaylistSyncManager } from './playlistSync.js';
import { StoryExpiryStore } from './storyExpiryStore.js';
import { StoryRenderer } from './storyRenderer.js';
import { WorkerLoop } from './workerLoop.js';
import { WorkerStatusStore } from './workerStatusStore.js';

/** Freshly rendered `story_*.mp4` / `<beitragId>.mp4` must survive until `fertig` reaches a server playlist. */
const ORPHAN_GRACE_MS = 10 * 60_000;

function main(): void {
  const config = readWorkerConfig();
  const client = new DeviceClient({ serverUrl: config.serverUrl, deviceToken: config.deviceToken });
  const expiryStore = new StoryExpiryStore(config.mediaDir);
  const playlistSync = new PlaylistSyncManager({ mediaDir: config.mediaDir, expiryStore, orphanGraceMs: ORPHAN_GRACE_MS });
  const renderer = new StoryRenderer({ config, client, expiryStore, playlistSync });
  const beitragRenderer = new BeitragRenderer({ config, client, playlistSync });
  const heartbeat = new HeartbeatReporter({ mediaDir: config.mediaDir, client, playlistSync });
  const statusStore = new WorkerStatusStore(config.mediaDir);
  const liveVideos = new LiveVideoSync({ mediaDir: config.mediaDir, client, ffmpegBin: config.ffmpegBin, useTaskPolicy: config.useTaskPolicy });
  const loop = new WorkerLoop({ config, client, renderer, beitragRenderer, heartbeat, liveVideos, playlistSync, statusStore });

  const shutdown = (signal: string): void => {
    console.log(`${signal} empfangen, beende wall-worker.`);
    loop.stop();
    // Give an aborted ffmpeg a moment to exit and clean its .tmp file.
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  console.log(`wall-worker gestartet (Server ${config.serverUrl}, Medien ${config.mediaDir}, Modus ${config.storyRenderMode}).`);
  loop.start();
}

main();
