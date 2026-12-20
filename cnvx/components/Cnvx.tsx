"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError, asUrl, cancelJob, fetchCapabilities, fileCapabilities, fileOptions, getStatus, linkCapabilities, probe,
  startConvert, startExtract, ttlText, type Capabilities, type ProbeResult,
} from "../lib/client";
import type { StatusResponse } from "../lib/types";
import { Done } from "./Done";
import { DropOverlay } from "./DropOverlay";
import { Fail } from "./Fail";
import { Input } from "./Input";
import { Logo } from "./Logo";
import { Options, type Choice, type Source } from "./Options";
import { Progress } from "./Progress";
import { Settings, usePrefs } from "./Settings";

type Stage = "idle" | "probing" | "options" | "uploading" | "processing" | "done" | "error";
type Result = { name: string; size: number; url: string };

const STATUS: Partial<Record<Stage, string>> = {
  probing: "looking at the link",
  options: "ready, pick a format",
  done: "done, your file is ready",
};

const POLL_FAST_MS = 700;
const POLL_SLOW_MS = 2000;
const SLOW_AFTER_MS = 60_000;
const MAX_POLL_FAILS = 3;

export function Cnvx() {
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [stage, setStage] = useState<Stage>("idle");
  const [text, setText] = useState("");
  const [problem, setProblem] = useState("");
  const [source, setSource] = useState<Source | null>(null);
  const [info, setInfo] = useState<ProbeResult | null>(null);
  const [message, setMessage] = useState("");
  const [dragging, setDragging] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [uploadPct, setUploadPct] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [confirming, setConfirming] = useState(false);
  // where a failure happened decides what "try again" returns to
  const [failedAt, setFailedAt] = useState<"probe" | "job">("probe");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [prefs, setPrefs] = usePrefs();
  const abort = useRef<AbortController | null>(null);

  const busy = stage === "uploading" || stage === "processing";

  useEffect(() => {
    fetchCapabilities().then(setCaps, () => setProblem("can't reach the server. refresh to try again."));
  }, []);

  const fail = useCallback((m: string, at: "probe" | "job") => {
    setMessage(m);
    setFailedAt(at);
    setStage("error");
  }, []);

  const reset = useCallback(() => {
    abort.current?.abort();
    setStage("idle");
    setSource(null);
    setInfo(null);
    setProblem("");
    setConfirming(false);
  }, []);

  const startOver = useCallback(() => {
    reset();
    setText("");
    setResult(null);
  }, [reset]);

  const startUrl = useCallback((url: string) => {
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setText(url);
    setProblem("");
    setSource({ kind: "url", url });
    setInfo(null);
    setResult(null);
    setStage("probing");
    probe(url, ac.signal).then(
      (r) => { setInfo(r); setStage("options"); },
      (e: unknown) => { if (!ac.signal.aborted) fail(e instanceof Error ? e.message : "something went wrong. try again.", "probe"); },
    );
  }, [fail]);

  const startFile = useCallback((file: File) => {
    abort.current?.abort();
    setResult(null);
    if (!caps) return fail("still starting up. try again in a moment.", "probe");
    if (!fileOptions(caps, file.name)) return fail("we can't convert that type of file.", "probe");
    if (file.size > caps.limits.maxUploadMb * 1024 * 1024) return fail(`that file is over ${caps.limits.maxUploadMb} mb.`, "probe");
    setProblem("");
    setSource({ kind: "file", file });
    setInfo(null);
    setStage("options");
  }, [caps, fail]);

  const submitText = () => {
    const url = asUrl(text);
    if (url) startUrl(url);
    else setProblem("that doesn't look like a link.");
  };

  // queue the job: a link goes to /api/extract, a file is uploaded to /api/convert
  const start = (choice: Choice) => {
    if (!source) return;
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setJobId(null); // never poll the previous job while the new one is being queued
    setResult(null);
    setStatus(null);
    setUploadPct(0);
    setConfirming(false);
    const queued =
      source.kind === "url" && choice.kind
        ? (setStage("processing"), startExtract(source.url, choice.kind, choice.format, choice.quality, ac.signal))
        : source.kind === "file"
          ? (setStage("uploading"), startConvert(source.file, choice.format, setUploadPct, ac.signal))
          : null;
    queued?.then(
      (id) => { setJobId(id); setStage("processing"); },
      (e: unknown) => { if (!ac.signal.aborted) fail(e instanceof Error ? e.message : "something went wrong. try again.", "job"); },
    );
  };

  // poll the job; one timer and one request in flight at a time, all cleaned up on stage change or unmount
  useEffect(() => {
    if (stage !== "processing" || !jobId) return;
    const ac = new AbortController();
    const began = Date.now();
    let timer: number | undefined;
    let misses = 0;
    const tick = async () => {
      try {
        const s = await getStatus(jobId, ac.signal);
        misses = 0;
        if (s.status === "done" && s.downloadUrl) {
          setResult({ name: s.name ?? "file", size: s.size ?? 0, url: s.downloadUrl });
          setStage("done");
          return;
        }
        if (s.status === "error") return fail(s.error ?? "something went wrong. try again.", "job");
        setStatus(s);
      } catch (e) {
        if (ac.signal.aborted) return;
        if (e instanceof ApiError && e.status === 404) return fail("this job expired. start again.", "job");
        if (++misses >= MAX_POLL_FAILS) return fail("we lost the connection. check it and try again.", "job");
      }
      timer = window.setTimeout(tick, Date.now() - began > SLOW_AFTER_MS ? POLL_SLOW_MS : POLL_FAST_MS);
    };
    void tick();
    return () => { ac.abort(); window.clearTimeout(timer); };
  }, [stage, jobId, fail]);

  const cancel = useCallback(() => {
    abort.current?.abort();
    if (stage === "processing" && jobId) void cancelJob(jobId);
    setConfirming(false);
    setJobId(null);
    setStage(source ? "options" : "idle");
  }, [stage, jobId, source]);

  // the "press esc again" prompt goes away by itself
  useEffect(() => {
    if (!confirming) return;
    const t = window.setTimeout(() => setConfirming(false), 3000);
    return () => window.clearTimeout(t);
  }, [confirming]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (busy) return; // a running job can't be swapped out
      const file = e.clipboardData?.files[0];
      if (file) { e.preventDefault(); startFile(file); return; }
      // a paste anywhere must look like a full link: "report.pdf" is a file name, not a site
      const text = e.clipboardData?.getData("text") ?? "";
      const url = /^\s*https?:\/\//i.test(text) ? asUrl(text) : null;
      if (url) { e.preventDefault(); startUrl(url); }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (settingsOpen) { setSettingsOpen(false); return; }
      if (busy) { if (confirming) cancel(); else setConfirming(true); return; }
      if (stage === "done") startOver();
      else reset();
    };

    let depth = 0;
    const hasFiles = (e: DragEvent) => !busy && !!e.dataTransfer?.types.includes("Files");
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
    };
  }, [startFile, startUrl, reset, startOver, cancel, busy, confirming, stage, settingsOpen]);

  useEffect(() => () => abort.current?.abort(), []);

  const sourceKey = source ? (source.kind === "url" ? source.url : `${source.file.name}:${source.file.size}:${source.file.lastModified}`) : "";
  const working = stage === "probing" || busy;
  const sourceName = source ? (source.kind === "url" ? text : source.file.name) : "";
  const shownStage = stage === "uploading" ? "uploading" : (status?.stage ?? "queued");
  const shownPct = stage === "uploading" ? uploadPct : (status?.progress ?? null);

  return (
    <main className={`relative mx-auto flex min-h-dvh w-full max-w-130 flex-col px-6 pb-8 short:pb-3 [container-type:inline-size] ${stage === "idle" ? "is-idle" : ""}`}>
      <Settings caps={caps} prefs={prefs} onChange={setPrefs} open={settingsOpen} onToggle={() => setSettingsOpen((o) => !o)} />
      <Logo busy={working} idle={stage === "idle"} flash={stage === "done" && result ? `.${result.name.split(".").pop()}` : undefined} onClick={() => { if (!busy) startOver(); }} />
      <p className="sr-only" aria-live="polite">{STATUS[stage] ?? ""}</p>
      {dragging && <DropOverlay />}

      <div key={stage === "uploading" ? "processing" : stage} className={`rise ${stage === "idle" ? "mt-[calc(var(--top)+6rem)] short:mt-20" : "mt-20"}`}>
        {stage === "idle" && (
          <>
            <p className="mb-6 text-center text-sm text-g1">save media from any link, or convert any file.</p>
            <Input value={text} onChange={(v) => { setText(v); setProblem(""); }} onSubmit={submitText} onFile={startFile} problem={problem} />
            <div className={`mt-8 short:mt-2 space-y-1 text-xs text-g3 ${caps ? "fade" : "opacity-0"}`}>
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

        {stage === "options" && caps && source && <Options key={sourceKey} caps={caps} source={source} info={info} prefs={prefs} onBack={reset} onStart={start} />}

        {busy && <Progress stage={shownStage} pct={shownPct} name={sourceName} confirming={confirming} onCancel={cancel} />}

        {stage === "done" && result && <Done name={result.name} size={result.size} url={result.url} onNew={startOver} />}

        {stage === "error" && <Fail message={message} onRetry={failedAt === "job" && source ? () => setStage("options") : reset} />}
      </div>

      <p className="mt-auto pt-12 short:pt-4 text-xs text-g3">{caps ? `files are deleted after ${ttlText(caps.limits.fileTtlMin)}.` : "\u00a0"}</p>
    </main>
  );
}
