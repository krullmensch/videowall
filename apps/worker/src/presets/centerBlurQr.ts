import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { MONITOR_HEIGHT, MONITOR_WIDTH, canvasSize, type CenterBlurQrConfig } from '@videowand/shared';
import { generateQrCardPng } from '../qrCard.js';
import { COVER_MONITOR, sourceInput } from './shared.js';
import type { StoryRenderPreset } from './types.js';

const BLUR_SIGMA = { medium: 12, strong: 24 } as const;
/** The blurred background is computed at ¼ resolution (cheap, and blur hides the loss anyway). */
const BG_DIVISOR = 4;

const even = (value: number): number => Math.round(value / 2) * 2;

/**
 * Sharp story on the center monitor; left/right monitors show a zoomed, blurred, darkened
 * version of it, optionally with a QR card to the Instagram channel.
 */
export const centerBlurQrPreset: StoryRenderPreset = {
  id: 'center_blur_qr',
  async buildFilterComplex(ctx) {
    const config = ctx.job.presetConfig as CenterBlurQrConfig;
    const { width: canvasW, height: canvasH } = canvasSize(ctx.job.bezelPx);
    // Even dimensions keep yuv420p / gblur happy for any bezelPx.
    const w4 = even(canvasW / BG_DIVISOR);
    const h4 = even(canvasH / BG_DIVISOR);
    const zoom = config.zoomFactor;
    const sigma = BLUR_SIGMA[config.blurStrength];
    const rightX = 2 * (MONITOR_WIDTH + ctx.job.bezelPx);
    const fps = ctx.job.fps;

    const inputs = [sourceInput(ctx)];
    const chains: string[] = [
      `[0:v]fps=${fps},split=2[srcbg][srcmid]`,
      // Background: cover the ¼ canvas, zoom (even dims), crop the centre, blur, darken, back up to the full canvas.
      `[srcbg]scale=${w4}:${h4}:force_original_aspect_ratio=increase,` +
        `scale=trunc(iw*${zoom}/2)*2:trunc(ih*${zoom}/2)*2,` +
        `crop=${w4}:${h4},gblur=sigma=${sigma},` +
        `colorchannelmixer=rr=0.72:gg=0.72:bb=0.72,` +
        `scale=${canvasW}:${canvasH},setsar=1,split=2[bgl][bgr]`,
      `[bgl]crop=${MONITOR_WIDTH}:${MONITOR_HEIGHT}:0:0[left0]`,
      `[bgr]crop=${MONITOR_WIDTH}:${MONITOR_HEIGHT}:${rightX}:0[right0]`,
      `[srcmid]${COVER_MONITOR}[mid]`,
    ];

    let left = 'left0';
    let right = 'right0';
    if (config.showQr) {
      const card = await generateQrCardPng({
        url: ctx.job.profileUrl,
        handle: ctx.job.channelHandle,
        showHandleLabel: config.showHandleLabel,
      });
      const qrPath = join(ctx.workDir, 'qr-card.png');
      await writeFile(qrPath, card.buffer);
      inputs.push(['-i', qrPath]);

      const x = Math.round((MONITOR_WIDTH - card.width) / 2);
      const y = Math.round((MONITOR_HEIGHT - card.height) / 2);
      const overlay = `overlay=x=${x}:y=${y}:eof_action=repeat:repeatlast=1`;
      const wantLeft = config.qrPlacement === 'left' || config.qrPlacement === 'both';
      const wantRight = config.qrPlacement === 'right' || config.qrPlacement === 'both';
      if (wantLeft && wantRight) {
        chains.push('[1:v]format=rgba,split=2[qrl][qrr]');
      } else {
        chains.push(`[1:v]format=rgba${wantLeft ? '[qrl]' : '[qrr]'}`);
      }
      if (wantLeft) {
        chains.push(`[left0][qrl]${overlay}[left1]`);
        left = 'left1';
      }
      if (wantRight) {
        chains.push(`[right0][qrr]${overlay}[right1]`);
        right = 'right1';
      }
    }

    chains.push(`[${left}][mid][${right}]hstack=inputs=3,format=yuv420p[v]`);
    return { inputs, filterComplex: chains.join(';'), outputLabel: 'v' };
  },
};
