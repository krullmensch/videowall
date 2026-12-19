import { useEffect, useState } from 'react';
import { filmstripLayout, resolveVideoSourceTime, type Asset, type Clip } from '@videowand/shared';
import { MediaImage, Movie } from 'iconoir-react';
import { assetFilmstripUrl, assetFileUrl, assetVideoPosterUrl } from '../api/client';

type SpriteState = 'pending' | 'ready' | 'failed';

const POLL_INTERVAL_MS = 3000;
const MAX_POLLS = 20;
const MAX_TILES = 200;

const spriteStatus = new Map<string, SpriteState>();

/** Tracks whether the server-side sprite is ready; polls while the server answers 202. */
function useSpriteState(url: string | null): SpriteState {
  const [state, setState] = useState<SpriteState>(() => (url ? (spriteStatus.get(url) ?? 'pending') : 'failed'));

  useEffect(() => {
    if (!url) {
      setState('failed');
      return;
    }
    const cached = spriteStatus.get(url);
    if (cached === 'ready') {
      setState('ready');
      return;
    }
    setState('pending');
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;

    const check = async () => {
      tries += 1;
      let next: SpriteState;
      try {
        const res = await fetch(url, { method: 'HEAD' });
        next = res.status === 200 ? 'ready' : res.status === 202 ? 'pending' : 'failed';
      } catch {
        next = 'failed';
      }
      if (cancelled) return;
      if (next === 'pending' && tries >= MAX_POLLS) next = 'failed';
      if (next === 'ready') spriteStatus.set(url, 'ready');
      setState(next);
      if (next === 'pending') timer = setTimeout(() => void check(), POLL_INTERVAL_MS);
    };
    void check();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [url]);

  return state;
}

export interface ClipFilmstripProps {
  asset: Asset | undefined;
  clip: Clip;
  widthPx: number;
  heightPx: number;
}

export function ClipFilmstrip({ asset, clip, widthPx, heightPx }: ClipFilmstripProps) {
  const layout = asset ? filmstripLayout(asset) : null;
  const spriteUrl = asset && layout ? assetFilmstripUrl(asset.id) : null;
  const sprite = useSpriteState(spriteUrl);

  const aspect = asset && asset.breite > 0 && asset.hoehe > 0 ? asset.breite / asset.hoehe : 16 / 9;
  const tileWidth = Math.max(1, heightPx * aspect);
  const tileCount =
    widthPx > 0 && heightPx > 0 ? Math.min(MAX_TILES, Math.max(1, Math.ceil(widthPx / tileWidth))) : 0;
  const tileSec = widthPx > 0 ? (tileWidth / widthPx) * clip.dauer : 0;

  const fallbackImage =
    asset?.typ === 'bild'
      ? assetFileUrl(asset.id)
      : asset?.typ === 'video'
        ? assetVideoPosterUrl(asset.id)
        : null;

  const tileStyle = (k: number): React.CSSProperties => {
    const base: React.CSSProperties = { width: tileWidth, height: heightPx, flex: 'none' };
    if (asset && layout && sprite === 'ready' && spriteUrl) {
      const scale = heightPx / layout.frameHeight;
      const t = resolveVideoSourceTime(clip, asset, k * tileSec);
      const idx = Math.min(layout.frames - 1, Math.max(0, Math.floor(t / layout.interval)));
      return {
        ...base,
        backgroundImage: `url("${spriteUrl}")`,
        backgroundRepeat: 'no-repeat',
        backgroundSize: `${layout.frames * layout.frameWidth * scale}px ${heightPx}px`,
        backgroundPosition: `${-idx * layout.frameWidth * scale}px 0px`,
      };
    }
    if (fallbackImage) {
      return {
        ...base,
        backgroundImage: `url("${fallbackImage}")`,
        backgroundRepeat: 'no-repeat',
        backgroundSize: 'cover',
        backgroundPosition: 'center',
      };
    }
    return base;
  };

  const Icon = asset?.typ === 'video' ? Movie : MediaImage;

  return (
    <div
      data-testid="clip-filmstrip"
      className="pointer-events-none flex overflow-hidden bg-zinc-800"
      style={{ width: widthPx, height: heightPx }}
      aria-hidden="true"
    >
      {Array.from({ length: tileCount }, (_, k) => (
        <div
          key={k}
          data-testid="filmstrip-tile"
          className={fallbackImage ? undefined : 'flex items-center justify-center bg-zinc-800 text-zinc-500'}
          style={tileStyle(k)}
        >
          {!fallbackImage && k === 0 && <Icon className="size-4" aria-hidden="true" />}
        </div>
      ))}
    </div>
  );
}
