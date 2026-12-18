"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { asUrl, fetchCapabilities, fileCapabilities, fileOptions, linkCapabilities, probe, ttlText, type Capabilities, type ProbeResult } from "../lib/client";
import { DropOverlay } from "./DropOverlay";
import { Fail } from "./Fail";
import { Input } from "./Input";
import { Logo } from "./Logo";
import { Options, type Source } from "./Options";

type Stage = "idle" | "probing" | "options" | "error";

const STATUS: Record<Stage, string> = {
  idle: "",
  probing: "looking at the link",
  options: "ready, pick a format",
  error: "something went wrong",
};

export function Cnvx() {
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [stage, setStage] = useState<Stage>("idle");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const [source, setSource] = useState<Source | null>(null);
  const [info, setInfo] = useState<ProbeResult | null>(null);
  const [message, setMessage] = useState("");
  const [dragging, setDragging] = useState(false);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    fetchCapabilities().then(setCaps, () => setProblem("can't reach the server. refresh to try again."));
  }, []);

  const reset = useCallback(() => {
    abort.current?.abort();
    setStage("idle");
    setSource(null);
    setInfo(null);
    setProblem("");
  }, []);

  const startUrl = useCallback((url: string) => {
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setText(url);
    setProblem("");
    setSource({ kind: "url", url });
    setInfo(null);
    setStage("probing");
    probe(url, ac.signal).then(
      (r) => { setInfo(r); setStage("options"); },
      (e: unknown) => {
        if (ac.signal.aborted) return;
        setMessage(e instanceof Error ? e.message : "something went wrong. try again.");
        setStage("error");
      },
    );
  }, []);

  const startFile = useCallback((file: File) => {
    abort.current?.abort();
    const fail = (m: string) => { setMessage(m); setStage("error"); };
    if (!caps) return fail("still starting up. try again in a moment.");
    if (!fileOptions(caps, file.name)) return fail("we can't convert that type of file.");
    if (file.size > caps.limits.maxUploadMb * 1024 * 1024) return fail(`that file is over ${caps.limits.maxUploadMb} mb.`);
    setProblem("");
    setSource({ kind: "file", file });
    setInfo(null);
    setStage("options");
  }, [caps]);

  const submitText = () => {
    const url = asUrl(text);
    if (url) startUrl(url);
    else setProblem("that doesn't look like a link.");
  };

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const file = e.clipboardData?.files[0];
      if (file) { e.preventDefault(); startFile(file); return; }
      const url = asUrl(e.clipboardData?.getData("text") ?? "");
      if (url) { e.preventDefault(); startUrl(url); }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") reset(); };

    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const onEnter = (e: DragEvent) => { if (hasFiles(e)) { depth++; setDragging(true); } };
    const onLeave = (e: DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setDragging(false); } };
    const onOver = (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const f = e.dataTransfer?.files[0];
      if (f) startFile(f);
    };

    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKey);
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("dragover", onOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("drop", onDrop);
      abort.current?.abort();
    };
  }, [startFile, startUrl, reset]);

  const sourceKey = source ? (source.kind === "url" ? source.url : `${source.file.name}:${source.file.size}:${source.file.lastModified}`) : "";

  return (
    <main className={`relative mx-auto flex min-h-dvh w-full max-w-130 flex-col px-6 pb-8 [container-type:inline-size] ${stage === "idle" ? "is-idle" : ""}`}>
      <Logo busy={stage === "probing"} onClick={reset} />
      <p className="sr-only" aria-live="polite">{STATUS[stage]}</p>
      {dragging && <DropOverlay />}

      <div key={stage} className={`rise ${stage === "idle" ? "mt-[calc(22dvh+96px)]" : "mt-20"}`}>
        {stage === "idle" && (
          <>
            <p className="mb-6 text-center text-sm text-g1">save media from any link, or convert any file.</p>
            <Input value={text} onChange={(v) => { setText(v); setProblem(""); }} onSubmit={submitText} onFile={startFile} problem={problem} />
            <div className={`mt-8 space-y-1 text-xs text-g3 ${caps ? "fade" : "opacity-0"}`}>
              <p>link → {caps ? linkCapabilities(caps).join(", ") : "…"}</p>
              <p>file → {caps ? fileCapabilities(caps).join(", ") : "…"}</p>
            </div>
          </>
        )}

        {stage === "probing" && (
          <div>
            <p className="truncate text-sm text-g1">{text}</p>
            <div className="mt-4 h-px overflow-hidden bg-line"><div className="sweep h-px w-1/4 bg-fg" /></div>
            <p className="mt-3 text-xs text-g2">looking at the link</p>
          </div>
        )}

        {stage === "options" && caps && source && <Options key={sourceKey} caps={caps} source={source} info={info} onBack={reset} />}

        {stage === "error" && <Fail message={message} onRetry={reset} />}
      </div>

      <p className="mt-auto pt-12 text-xs text-g3">{caps ? `files are deleted after ${ttlText(caps.limits.fileTtlMin)}.` : "\u00a0"}</p>
    </main>
  );
}
