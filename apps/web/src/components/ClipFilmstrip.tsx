import { memo, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { filmstripLayout, resolveVideoSourceTime, type Asset, type Clip } from '@videowand/shared';
import { MediaImage, Movie } from 'iconoir-react';
import { isTutorialDemoAsset } from '../tutorial/demoIds';
import { assetFilmstripUrl, assetFileUrl, assetVideoPosterUrl } from '../api/client';

type SpriteState = 'pending' | 'ready' | 'failed';

const POLL_INTERVAL_MS = 3000;
const MAX_POLLS = 20;
const MAX_TILES = 200;

/** One in-flight/settled readiness probe per sprite URL, shared by every clip of the asset. */
const probes = new Map<string, Promise<'ready' | 'failed'>>();
const settled = new Map<string, 'ready' | 'failed'>();

export function __resetFilmstripCacheForTests() {
  probes.clear();
  settled.clear();
}

function probeSprite(url: string): Promise<'ready' | 'failed'> {
  const existing = probes.get(url);
  if (existing) return existing;
  const promise = (async () => {
    for (let tries = 0; tries < MAX_POLLS; tries += 1) {
      if (tries > 0) await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      try {
        const res = await fetch(url, { method: 'HEAD' });
        if (res.status === 200) return 'ready' as const;
        if (res.status !== 202) return 'failed' as const;
      } catch {
        return 'failed' as const;
      }
    }
    return 'gaveUp' as const;
  })().then((result) => {
    if (result === 'gaveUp') {
      // Still generating after the poll budget: do not cache, so the next mount probes again.
      probes.delete(url);
      return 'failed' as const;
    }
    settled.set(url, result);
    return result;
  });
  probes.set(url, promise);
  return promise;
}

/** Tracks whether the server-side sprite is ready (shared, deduplicated across clips). */
function useSpriteState(url: string | null): SpriteState {
  const [state, setState] = useState<SpriteState>(() => (url ? (settled.get(url) ?? 'pending') : 'failed'));

  useEffect(() => {
    if (!url) {
      setState('failed');
      return;
    }
    const known = settled.get(url);
    if (known) {
      setState(known);
      return;
    }
    setState('pending');
    let cancelled = false;
    void probeSprite(url).then((result) => {
      if (!cancelled) setState(result);
    });
    return () => {
      cancelled = true;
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

export const ClipFilmstrip = memo(function ClipFilmstrip({ asset, clip, widthPx, heightPx }: ClipFilmstripProps) {
  const layout = useMemo(() => (asset ? filmstripLayout(asset) : null), [asset]);
  // The tutorial demo has no server-side sprite (its URL would 404): use the poster fallback directly.
  const spriteUrl = asset && layout && !isTutorialDemoAsset(asset.id) ? assetFilmstripUrl(asset.id) : null;
  const sprite = useSpriteState(spriteUrl);
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);

  const rawFallback =
    asset?.typ === 'bild' ? assetFileUrl(asset.id) : asset?.typ === 'video' ? assetVideoPosterUrl(asset.id) : null;
  const fallbackImage = rawFallback && rawFallback !== brokenUrl ? rawFallback : null;
  const spriteReady = sprite === 'ready';
  // Only probe the fallback image when it is actually shown.
  const probeUrl = !spriteReady && fallbackImage ? fallbackImage : asset?.typ === 'bild' ? fallbackImage : null;

  const tiles = useMemo(() => {
    const aspect = asset && asset.breite > 0 && asset.hoehe > 0 ? asset.breite / asset.hoehe : 16 / 9;
    const tileWidth = Math.max(1, heightPx * aspect);
    const tileCount =
      widthPx > 0 && heightPx > 0 ? Math.min(MAX_TILES, Math.max(1, Math.ceil(widthPx / tileWidth))) : 0;
    const tileSec = widthPx > 0 ? (tileWidth / widthPx) * clip.dauer : 0;
    const Icon = asset?.typ === 'video' ? Movie : MediaImage;

    const tileStyle = (k: number): CSSProperties => {
      const base: CSSProperties = { width: tileWidth, height: heightPx, flex: 'none' };
      if (asset && layout && spriteReady && spriteUrl) {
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

    return Array.from({ length: tileCount }, (_, k) => (
      <div
        key={k}
        data-testid="filmstrip-tile"
        className={
          spriteReady || fallbackImage ? undefined : 'flex items-center justify-center bg-zinc-800 text-zinc-500'
        }
        style={tileStyle(k)}
      >
        {!spriteReady && !fallbackImage && k === 0 && <Icon className="size-4" aria-hidden="true" />}
      </div>
    ));
  }, [asset, clip, layout, widthPx, heightPx, spriteReady, spriteUrl, fallbackImage]);

  return (
    <div
      data-testid="clip-filmstrip"
      className="pointer-events-none flex overflow-hidden bg-zinc-800"
      style={{ width: widthPx, height: heightPx }}
      aria-hidden="true"
    >
      {probeUrl && (
        <img
          key={probeUrl}
          src={probeUrl}
          alt=""
          hidden
          data-testid="filmstrip-fallback-probe"
          onError={() => setBrokenUrl(probeUrl)}
        />
      )}
      {tiles}
    </div>
  );
});
