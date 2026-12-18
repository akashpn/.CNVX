"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const CYCLE = [".mp4", ".mp3", ".gif", ".webp", ".pdf"];
const HOME = ".cnvx";

/** Types through real extensions, then locks onto .cnvx. `flash` shows one extension briefly (job done). */
export function Logo({ busy, flash, onClick }: { busy: boolean; flash?: string; onClick: () => void }) {
  const [text, setText] = useState(HOME);
  const timer = useRef<number | undefined>(undefined);

  const play = useCallback((words: string[], ms: number) => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    window.clearTimeout(timer.current);
    const seq = [...words, HOME];
    let i = 0;
    const step = () => {
      setText(seq[i++]!);
      if (i < seq.length) timer.current = window.setTimeout(step, ms);
    };
    step();
  }, []);

  useEffect(() => {
    play(CYCLE, 160);
    return () => window.clearTimeout(timer.current);
  }, [play]);

  useEffect(() => {
    if (flash) play([flash], 700);
  }, [flash, play]);

  return (
    <button type="button" className="logo text-left" aria-label="cnvx, start over" onClick={onClick} onMouseEnter={() => play(CYCLE, 160)}>
      <span className={busy ? "pulse" : undefined}>{text[0]}</span>
      {text.slice(1)}
      <span aria-hidden className="cursor ml-px inline-block h-[0.85em] w-[0.5em] translate-y-px bg-fg align-baseline" />
    </button>
  );
}
