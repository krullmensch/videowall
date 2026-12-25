/** Failed rendering in plain words with the next step; the raw text of the player stays under „Details“. */
export function RenderFehler({ fehler, hinweis }: { fehler?: string | null; hinweis: string }) {
  return (
    <div className="text-[12px] leading-snug">
      <p className="text-red-400">Das Rendern ist fehlgeschlagen. {hinweis}</p>
      {fehler && (
        <details className="mt-1 text-zinc-400">
          <summary className="inline-flex min-h-6 cursor-pointer items-center">Details</summary>
          <p className="break-words font-mono text-[11px]">{fehler}</p>
        </details>
      )}
    </div>
  );
}
