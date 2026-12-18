"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const CYCLE = [".mp4", ".mp3", ".gif", ".webp", ".pdf"];
const HOME = ".cnvx";
const REPLAY_MS = 14_000;

type Frame = { text: string; ms: number };

/** Types each word out, holds it, deletes it; then types .cnvx and stops there. */
function frames(words: string[], hold: number): Frame[] {
  const out: Frame[] = [];
  for (const w of words) {
    for (let i = 1; i <= w.length; i++) out.push({ text: w.slice(0, i), ms: i === w.length ? hold : 55 });
    for (let i = w.length - 1; i >= 1; i--) out.push({ text: w.slice(0, i), ms: 30 });
  }
  for (let i = 1; i <= HOME.length; i++) out.push({ text: HOME.slice(0, i), ms: 70 });
  return out;
}

/** For people who asked for less motion: no typing, no looping. Each extension just swaps in once, slowly. */
const calm = (words: string[]): Frame[] => [...words.map((w) => ({ text: w, ms: 450 })), { text: HOME, ms: 0 }];

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Types through real extensions, then locks onto .cnvx. It plays on load, on hover, every so often
 * while idle, and keeps cycling while a job runs. `flash` types one extension (job done).
 * When the system asks for reduced motion it only swaps the extensions in once, with no typing or looping.
 */
export function Logo({ busy, idle, flash, onClick }: { busy: boolean; idle: boolean; flash?: string; onClick: () => void }) {
  const [text, setText] = useState(HOME);
  const [typing, setTyping] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const stop = useCallback(() => window.clearTimeout(timer.current), []);

  const run = useCallback((list: Frame[], then?: () => void) => {
    stop();
    let i = 0;
    const step = () => {
      const f = list[i++]!;
      setTyping(true);
      setText(f.text);
      if (i < list.length) timer.current = window.setTimeout(step, f.ms);
      else { setTyping(false); then?.(); }
    };
    timer.current = window.setTimeout(step, 0); // state is set from a timer, not from the effect body
  }, [stop]);

  const play = useCallback(() => run(reduced() ? calm(CYCLE) : frames(CYCLE, 260)), [run]);

  useEffect(() => { play(); return stop; }, [play, stop]); // on load

  useEffect(() => { // now and then while nothing is happening
    if (!idle || busy || reduced()) return;
    const t = window.setInterval(play, REPLAY_MS);
    return () => window.clearInterval(t);
  }, [idle, busy, play]);

  useEffect(() => { // while a job runs, keep cycling; settle on .cnvx after
    if (!busy || reduced()) return;
    let alive = true;
    const loop = () => run(frames(CYCLE, 500), () => { if (alive) timer.current = window.setTimeout(loop, 400); });
    loop();
    return () => { alive = false; stop(); setText(HOME); setTyping(false); };
  }, [busy, run, stop]);

  useEffect(() => { if (flash) run(reduced() ? calm([flash]) : frames([flash], 900)); }, [flash, run]);

  return (
    <button type="button" className="logo text-left" aria-label="cnvx, start over" onClick={onClick} onMouseEnter={() => { if (!busy) play(); }}>
      <span className={busy ? "pulse" : undefined}>{text[0]}</span>
      {text.slice(1)}
      <span aria-hidden className={`${typing ? "" : "cursor"} ml-px inline-block h-[0.85em] w-[0.5em] translate-y-px bg-fg align-baseline`} />
    </button>
  );
}
