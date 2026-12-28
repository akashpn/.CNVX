"use client";

import { useRef, useSyncExternalStore } from "react";

// the longest line that fits beside the button at this width
const placeholderFor = () =>
  window.matchMedia("(max-width: 359px)").matches ? "paste a link"
    : window.matchMedia("(max-width: 420px)").matches ? "paste a link or file"
      : "paste a link or drop a file here";
const subscribe = (cb: () => void) => {
  window.addEventListener("resize", cb);
  return () => window.removeEventListener("resize", cb);
};

export function Input({ value, onChange, onSubmit, onFile, problem }: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onFile: (f: File) => void;
  problem: string;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const placeholder = useSyncExternalStore(subscribe, placeholderFor, () => "paste a link or drop a file here");
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
      <div className="flex border border-line focus-within:border-g3">
        <input
          autoFocus
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label="link"
          aria-invalid={!!problem}
          placeholder={placeholder}
          className="h-11 min-w-0 flex-1 bg-transparent px-3 text-sm outline-none placeholder:text-sm pointer-coarse:text-base"
          autoComplete="off"
          spellCheck={false}
        />
        <button type="button" onClick={() => picker.current?.click()} className="h-11 shrink-0 border-l border-line px-3 text-sm text-g1 hover:text-fg">
          choose file
        </button>
        <input
          ref={picker}
          type="file"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) onFile(f);
          }}
        />
      </div>
      <p className="mt-2 min-h-4 text-xs text-err" role="alert">{problem}</p>
      <p className="mt-1 text-xs text-g2">youtube and reddit links don&apos;t work right now</p>
      <p className="mt-1 text-xs text-g3 pointer-coarse:hidden">paste anywhere · enter to go</p>
    </form>
  );
}
