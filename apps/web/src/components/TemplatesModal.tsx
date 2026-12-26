import { useEffect, useRef, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Check, Copy, Download, Xmark } from 'iconoir-react';
import { AGENT_STANDARD_PROMPT } from '../config/agentPrompt';
import { WALL_TEMPLATE_ITEMS } from '../config/templates';
import { cn, ui } from '../lib/ui';
import { showToast } from './ui/Toaster';

export interface TemplatesModalProps {
  open: boolean;
  onClose: () => void;
}

const SPECS = [
  '3438 × 1920 px',
  '3 Monitore à 1080 × 1920 px',
  '99 px Stege',
  '30 fps',
  'Kein Ton',
  'max. 60 s',
];

const SOFTWARE_HINTS = [
  {
    name: 'Adobe',
    hint: 'Photoshop: PSD öffnen, die Hilfslinien sind schon angelegt. Illustrator: SVG. After Effects und Premiere: 3438 × 1920, 30 fps, Overlay-PNG als oberste Ebene.',
  },
  { name: 'DaVinci Resolve', hint: 'Timeline 3438 × 1920, 30 fps. Overlay-PNG auf die oberste Videospur.' },
  {
    name: 'Affinity',
    hint: 'Designer: SVG oder PSD. Photo: PSD, eigene Ebenen zwischen Hintergrund und Monitor_Rahmen.',
  },
];

const heading = 'text-[13px] font-semibold text-zinc-100';
const COPIED_LABEL_MS = 2500;

/** Read-only prompt with copy button; mounted with the popup, so its status resets on close. */
function PromptSection() {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  useEffect(() => {
    if (status !== 'copied') return;
    const timer = setTimeout(() => setStatus('idle'), COPIED_LABEL_MS);
    return () => clearTimeout(timer);
  }, [status]);

  /** For plain HTTP or a denied permission: copy the selection of the visible field. */
  const copySelection = () => {
    const field = fieldRef.current;
    if (!field) return false;
    field.focus();
    field.setSelectionRange(0, field.value.length);
    try {
      return document.execCommand?.('copy') === true;
    } catch {
      return false;
    }
  };

  const copy = async () => {
    let copied = false;
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(AGENT_STANDARD_PROMPT);
        copied = true;
      }
    } catch {
      // Fall back below.
    }
    copied ||= copySelection();
    setStatus(copied ? 'copied' : 'failed');
    if (copied) showToast({ id: 'templates-prompt-copied', title: 'Prompt kopiert', durationMs: 4000 });
  };

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h3 id="templates-prompt-title" className={heading}>
          Standard-Prompt für KI-Agents
        </h3>
        <button type="button" onClick={() => void copy()} className={ui.secondary}>
          {status === 'copied' ? (
            <Check className="size-4" aria-hidden="true" />
          ) : (
            <Copy className="size-4" aria-hidden="true" />
          )}
          {status === 'copied' ? 'Kopiert' : 'Prompt kopieren'}
        </button>
      </div>
      {status === 'failed' && (
        <p role="alert" className="text-[12px] text-amber-300">
          Automatisches Kopieren ist nicht möglich. Der Text ist markiert, bitte manuell kopieren.
        </p>
      )}
      <textarea
        ref={fieldRef}
        readOnly
        rows={10}
        value={AGENT_STANDARD_PROMPT}
        aria-labelledby="templates-prompt-title"
        className="w-full resize-y rounded-md border border-white/10 bg-black p-3 font-mono text-[16px] leading-relaxed text-zinc-300 outline-none focus:border-white/50 focus:ring-2 focus:ring-white/50 sm:text-[12px]"
      />
    </section>
  );
}

/** „Vorlagen“ popup: wall specs, static template downloads and the standard agent prompt. */
export function TemplatesModal({ open, onClose }: TemplatesModalProps) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop data-testid="templates-backdrop" className="fixed inset-0 z-50 bg-black/75" />
        <Dialog.Popup
          aria-modal="true"
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[90dvh] w-[min(94vw,640px)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-white/10 bg-zinc-950 text-zinc-50 shadow-2xl shadow-black/80 outline-none"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 py-2 pl-4 pr-2">
            <Dialog.Title className="text-[15px] font-semibold">Vorlagen & KI-Prompt</Dialog.Title>
            <Dialog.Close type="button" aria-label="Schließen" title="Schließen" className={ui.icon}>
              <Xmark className="size-4" aria-hidden="true" />
            </Dialog.Close>
          </div>

          <div className="flex min-h-0 flex-col gap-5 overflow-y-auto overscroll-contain p-4">
            <ul aria-label="Eckdaten" className="flex flex-wrap gap-1.5">
              {SPECS.map((spec) => (
                <li key={spec} className={cn(ui.badge, 'tabular-nums')}>
                  {spec}
                </li>
              ))}
            </ul>

            <section className="flex flex-col gap-2">
              <h3 className={heading}>Vorlagen herunterladen</h3>
              <ul className="flex flex-col divide-y divide-white/[0.08] rounded-md border border-white/10">
                {WALL_TEMPLATE_ITEMS.map((item) => (
                  <li key={item.id} className="flex items-center gap-3 p-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-[13px] font-medium text-zinc-100">{item.title}</span>
                      <span className="text-[11px] uppercase tracking-wide text-zinc-500">{item.software}</span>
                      <span className="text-[12px] text-zinc-400">{item.description}</span>
                    </div>
                    <a
                      href={item.path}
                      download
                      aria-label={`${item.title} herunterladen`}
                      title={`${item.title} herunterladen`}
                      className={cn(ui.secondary, 'shrink-0')}
                    >
                      <Download className="size-4" aria-hidden="true" />
                      <span className={ui.srLabel}>Laden</span>
                    </a>
                  </li>
                ))}
              </ul>
              <dl className="flex flex-col gap-1.5 text-[12px]">
                {SOFTWARE_HINTS.map(({ name, hint }) => (
                  <div key={name}>
                    <dt className="inline font-semibold text-zinc-200">{name}: </dt>
                    <dd className="inline text-zinc-400">{hint}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-[12px] text-amber-300">Overlay und Hilfsebenen vor dem Export ausblenden.</p>
            </section>

            <PromptSection />
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
