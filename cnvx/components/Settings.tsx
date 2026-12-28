"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { Capabilities } from "../lib/client";

export interface Prefs {
  quality: string;
  videoFormat: string;
  audioFormat: string;
  imageFormat: string;
}

const KEY = "cnvx:settings";
const DEFAULTS: Prefs = { quality: "best", videoFormat: "mp4", audioFormat: "mp3", imageFormat: "jpg" };

let memory: string | null = null; // used when storage is blocked, so choices still apply for this visit
const EVENT = "cnvx-prefs";
const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => { window.removeEventListener(EVENT, cb); window.removeEventListener("storage", cb); };
};
const read = () => {
  if (memory !== null) return memory;
  try { return localStorage.getItem(KEY); } catch { return null; }
};

/** Saved defaults. The server render has none, so they appear after hydration; a corrupt value falls back to the defaults. */
export function usePrefs(): [Prefs, (p: Prefs) => void] {
  const raw = useSyncExternalStore(subscribe, read, () => null);
  const prefs = useMemo<Prefs>(() => {
    try { return { ...DEFAULTS, ...(raw ? (JSON.parse(raw) as Partial<Prefs>) : {}) }; } catch { return DEFAULTS; }
  }, [raw]);
  const save = (p: Prefs) => {
    const json = JSON.stringify(p);
    try { localStorage.setItem(KEY, json); memory = null; } catch { memory = json; }
    window.dispatchEvent(new Event(EVENT));
  };
  return [prefs, save];
}

function Row({ label, items, value, onPick }: { label: string; items: readonly string[]; value: string; onPick: (v: string) => void }) {
  return (
    <div className="mt-4 first:mt-0">
      <p className="mb-2 text-xs text-g2">{label}</p>
      <div className="flex flex-wrap gap-2">
        {items.map((it) => (
          <button
            key={it}
            type="button"
            aria-pressed={it === value}
            onClick={() => onPick(it)}
            className={`h-11 min-w-11 border px-3 text-sm transition-colors duration-150 ease-out ${it === value ? "border-fg text-fg" : "border-line text-g1 hover:border-g3"}`}
          >
            {it}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Settings({ caps, prefs, onChange, open, onToggle }: {
  caps: Capabilities | null;
  prefs: Prefs;
  onChange: (p: Prefs) => void;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div data-settings className="absolute right-6 top-3 z-20 flex flex-col items-end">
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls="settings-panel" className="h-11 px-1 text-xs text-g2 hover:text-fg">
        settings
      </button>
      {open && (
        <div id="settings-panel" role="group" aria-label="settings" className="fade w-[calc(100vw-48px)] sm:w-80 border border-line bg-bg p-4">
          {caps && (
            <>
              <Row label="default video quality" items={caps.extract.qualities} value={prefs.quality} onPick={(quality) => onChange({ ...prefs, quality })} />
              <Row label="default video format" items={caps.extract.formats.video} value={prefs.videoFormat} onPick={(videoFormat) => onChange({ ...prefs, videoFormat })} />
              <Row label="default audio format" items={caps.extract.formats.audio} value={prefs.audioFormat} onPick={(audioFormat) => onChange({ ...prefs, audioFormat })} />
              <Row label="default image format" items={caps.extract.formats.image} value={prefs.imageFormat} onPick={(imageFormat) => onChange({ ...prefs, imageFormat })} />
            </>
          )}
          <p className="mt-4 text-xs text-g3">saved on this device. used as defaults only.</p>
        </div>
      )}
    </div>
  );
}
