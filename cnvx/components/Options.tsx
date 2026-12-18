"use client";

import { useEffect, useState } from "react";
import { fileOptions, formatDuration, formatSize, type Capabilities, type ProbeResult } from "../lib/client";

export type Source = { kind: "url"; url: string } | { kind: "file"; file: File };
type Kind = "video" | "audio" | "image";
const KEYS: Record<string, Kind> = { v: "video", a: "audio", i: "image" };

function Chips({ label, items, value, onPick, hint }: {
  label: string;
  items: readonly string[];
  value: string;
  onPick: (v: string) => void;
  hint?: (v: string) => string | undefined;
}) {
  return (
    <div className="mt-6">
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
            {hint?.(it) && <kbd className="ml-2 font-[inherit] text-xs text-g3 pointer-coarse:hidden">{hint(it)}</kbd>}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Options({ caps, source, info, onBack }: {
  caps: Capabilities;
  source: Source;
  info: ProbeResult | null;
  onBack: () => void;
}) {
  const kinds = (info?.kinds ?? []).filter((k) => (caps.extract.formats[k]?.length ?? 0) > 0);
  const file = source.kind === "file" ? fileOptions(caps, source.file.name) : null;

  const [kind, setKind] = useState<Kind>(kinds[0] ?? "video");
  const [format, setFormat] = useState<string>((file?.outputs ?? caps.extract.formats[kinds[0] ?? "video"] ?? [])[0] ?? "");
  const [quality, setQuality] = useState("best");
  const [thumbOk, setThumbOk] = useState(true);

  const pickKind = (k: Kind) => {
    setKind(k);
    setFormat(caps.extract.formats[k][0] ?? "");
  };

  useEffect(() => {
    if (source.kind !== "url") return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (t && (t.closest("input, textarea, select, [contenteditable]") || t.closest("[data-settings]"))) return;
      const k = KEYS[e.key.toLowerCase()];
      if (k && kinds.includes(k)) {
        setKind(k);
        setFormat(caps.extract.formats[k][0] ?? "");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div>
      {source.kind === "url" && info ? (
        <div className="flex gap-4">
          {info.thumbnail && thumbOk && (
            // plain img on purpose: next/image would proxy a third-party picture through our server
            // eslint-disable-next-line @next/next/no-img-element
            <img src={info.thumbnail} alt="" referrerPolicy="no-referrer" onError={() => setThumbOk(false)} className="size-16 shrink-0 object-cover" />
          )}
          <div className="min-w-0">
            <p className="line-clamp-2 text-sm">{info.title}</p>
            <p className="mt-1 text-xs text-g2">{[info.uploader, info.duration ? formatDuration(info.duration) : null].filter(Boolean).join(" · ")}</p>
          </div>
        </div>
      ) : source.kind === "file" ? (
        <div className="min-w-0">
          <p className="truncate text-sm">{source.file.name}</p>
          <p className="mt-1 text-xs text-g2">{formatSize(source.file.size)} · {file?.category}</p>
        </div>
      ) : null}

      {source.kind === "url" ? (
        <>
          <Chips label="get" items={kinds} value={kind} onPick={(k) => pickKind(k as Kind)} hint={(k) => Object.keys(KEYS).find((x) => KEYS[x] === k)} />
          <Chips label="format" items={caps.extract.formats[kind]} value={format} onPick={setFormat} />
          {kind === "video" && <Chips label="quality" items={caps.extract.qualities} value={quality} onPick={setQuality} />}
        </>
      ) : file && file.outputs.length > 0 ? (
        <Chips label="convert to" items={file.outputs} value={format} onPick={setFormat} />
      ) : (
        <p className="mt-6 text-sm text-g1">nothing to convert this file to on this server.</p>
      )}

      <button type="button" onClick={onBack} className="mt-8 h-11 text-xs text-g2 hover:text-fg">
        back <kbd className="ml-1 font-[inherit] text-g3 pointer-coarse:hidden">esc</kbd>
      </button>
    </div>
  );
}
