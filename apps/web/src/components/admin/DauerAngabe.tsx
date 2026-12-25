import { istZuLang, MAX_BEITRAG_DAUER_SEC } from '../../lib/adminFormat';

/** Length of a contribution; marks lengths above the limit in words, not only by colour. */
export function DauerAngabe({ sekunden }: { sekunden: number }) {
  const zuLang = istZuLang(sekunden);
  return (
    <span className={zuLang ? 'whitespace-nowrap text-amber-300' : 'whitespace-nowrap'}>
      <span className="font-mono tabular-nums">{sekunden.toFixed(1)} s</span>
      {zuLang && ` · über ${MAX_BEITRAG_DAUER_SEC} s`}
    </span>
  );
}
