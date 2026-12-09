import QRCode from 'qrcode';
import sharp from 'sharp';

export interface QrCardArgs {
  url: string;
  handle: string;
  showHandleLabel: boolean;
}

export interface QrCardResult {
  buffer: Buffer;
  width: number;
  height: number;
}

/** QR code incl. its own quiet zone (4 modules per spec), rendered as a square of this many px. */
const QR_SIZE_PX = 520;
/** Extra white border around the QR so the card stays scannable on a busy, blurred background. */
const CARD_PADDING_PX = 28;
const LABEL_HEIGHT_PX = 96;

const escapeXml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

function labelSvg(handle: string, width: number): Buffer {
  const text = `@${handle}`;
  // Average glyph width of a bold sans-serif is ~0.6em; keep the label within 90 % of the card.
  const fontSize = Math.max(18, Math.min(52, Math.floor((width * 0.9) / (Math.max(1, text.length) * 0.6))));
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${LABEL_HEIGHT_PX}">` +
    `<rect width="100%" height="100%" fill="#ffffff"/>` +
    `<text x="${width / 2}" y="${LABEL_HEIGHT_PX / 2 + fontSize * 0.35}" text-anchor="middle" ` +
    `font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-weight="700" font-size="${fontSize}" ` +
    `fill="#111111">${escapeXml(text)}</text></svg>`;
  return Buffer.from(svg);
}

/**
 * White, high-contrast QR card (PNG) with a safe quiet zone and an optional `@handle` label.
 * Rendered with `qrcode` + `sharp` because the local ffmpeg build has no `drawtext`.
 */
export async function generateQrCardPng(args: QrCardArgs): Promise<QrCardResult> {
  const qr = await QRCode.toBuffer(args.url, {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 4,
    width: QR_SIZE_PX,
    color: { dark: '#000000ff', light: '#ffffffff' },
  });

  const width = QR_SIZE_PX + 2 * CARD_PADDING_PX;
  const qrHeight = QR_SIZE_PX + 2 * CARD_PADDING_PX;
  const height = args.showHandleLabel ? qrHeight + LABEL_HEIGHT_PX : qrHeight;

  const layers: sharp.OverlayOptions[] = [{ input: qr, left: CARD_PADDING_PX, top: CARD_PADDING_PX }];
  if (args.showHandleLabel) layers.push({ input: labelSvg(args.handle, width), left: 0, top: qrHeight - CARD_PADDING_PX / 2 });

  const buffer = await sharp({
    create: { width, height, channels: 3, background: '#ffffff' },
  })
    .composite(layers)
    .png()
    .toBuffer();

  return { buffer, width, height };
}
