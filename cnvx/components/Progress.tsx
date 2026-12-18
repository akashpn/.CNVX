"use client";

export const STAGE_TEXT: Record<string, string> = {
  uploading: "uploading",
  queued: "waiting in line",
  fetching: "getting started",
  downloading: "downloading",
  processing: "processing",
  converting: "converting",
  finishing: "finishing up",
};

/** One real progress line. A known percent fills it; an unknown one shows a short sweep. */
export function Progress({ stage, pct, name, confirming, onCancel }: {
  stage: string;
  pct: number | null;
  name: string;
  confirming: boolean;
  onCancel: () => void;
}) {
  const known = pct !== null;
  const bucket = known ? Math.floor(pct / 10) * 10 : null;
  return (
    <div>
      <p className="truncate text-sm text-g1">{name}</p>
      <div className="mt-4 h-px overflow-hidden bg-line">
        {known ? (
          <div className="h-px origin-left bg-fg transition-transform duration-200 ease-out" style={{ transform: `scaleX(${Math.min(pct, 100) / 100})` }} />
        ) : (
          <div className="sweep h-px w-1/4 bg-fg" />
        )}
      </div>
      <div className="mt-3 flex justify-between text-xs text-g2">
        <span>{STAGE_TEXT[stage] ?? stage}</span>
        {known && <span>{Math.floor(pct)}%</span>}
      </div>
      {/* announced politely, and only when the stage or the 10% step changes */}
      <p className="sr-only" aria-live="polite">{STAGE_TEXT[stage] ?? stage}{bucket !== null ? ` ${bucket}%` : ""}</p>
      <button type="button" onClick={onCancel} className="mt-8 h-11 text-xs text-g2 hover:text-fg">
        {confirming ? "press esc again to cancel" : "cancel"}
        {!confirming && <kbd className="ml-2 font-[inherit] text-g3 pointer-coarse:hidden">esc</kbd>}
      </button>
    </div>
  );
}
