// Friendly messages only. Raw tool output never reaches the user.

export class AppError extends Error {
  constructor(
    message: string,
    public readonly status: number = 400,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const MSG = {
  badUrl: "that doesn't look like a valid link. check it and try again.",
  blockedUrl: "that link can't be used.",
  unsupportedFile: "this file type isn't supported.",
  fileMismatch: "this file doesn't look like what its extension says.",
  tooLarge: (mb: number) => `this file is too large. the limit is ${mb} mb.`,
  rateLimited: "too many requests. wait a moment and try again.",
  busy: "we're busy right now. try again in a minute.",
  tooManyJobs: "that's a lot of jobs from one place. wait a few minutes and try again.",
  notFound: "this file isn't available. it may have expired.",
  tooLong: (min: number) => `this is longer than we allow. the limit is ${min} minutes.`,
  outputTooLarge: "the result would be larger than we allow. try a shorter or smaller file.",
  timeout: "this took too long and was stopped. try a shorter or smaller file.",
  generic: "something went wrong. try again.",
} as const;

// Ordered: first match wins. Patterns are matched against yt-dlp / ffmpeg /
// pandoc stderr, lowercased.
const TOOL_ERRORS: ReadonlyArray<readonly [RegExp, string]> = [
  [/private video|this video is private|private account|private post/, "this one is private. only the owner can access it."],
  [/sign in to confirm your age|age[- ]restricted|confirm your age/, "this video is age restricted and can't be fetched."],
  [/http error 40[13]|unauthorized|forbidden/, "this site doesn't let us fetch that link."],
  [/sign in|log ?in|login required|cookies|authentication/, "this needs a login, so it can't be fetched."],
  [/not available in your country|geo[- ]?restrict|blocked it in your country|not made this video available/, "this isn't available in our region."],
  [/video (is )?unavailable|has been removed|no longer available|does not exist|been deleted|http error 404/, "this has been removed or doesn't exist."],
  [/unsupported url|no suitable extractor|unable to extract|no video formats found|no video could be found/, "we couldn't find media at that link."],
  [/http error 429|too many requests|rate[- ]limit/, "the site is limiting requests right now. try again in a few minutes."],
  [/does not pass filter|longer than/, "this is longer than we allow."],
  [/larger than max-filesize|file is larger|max-filesize/, "this is larger than we allow."],
  [/timed out|timeout|connection reset|temporary failure in name resolution/, "the connection failed. try again."],
  [/invalid data found|moov atom not found|could not find codec|error while decoding|unknown format/, "this file looks damaged or isn't a valid media file."],
  [/no space left/, "we're out of room right now. try again in a minute."],
];

export function friendlyMessage(raw: unknown): string {
  if (raw instanceof AppError) return raw.message;
  const text = (raw instanceof Error ? raw.message : String(raw ?? "")).toLowerCase();
  for (const [pattern, message] of TOOL_ERRORS) {
    if (pattern.test(text)) return message;
  }
  return MSG.generic;
}

// these two ask our server to log in, so say which sites it is instead of leaving people guessing
const WALLED = /(^|\.)(youtube\.com|youtu\.be|reddit\.com|redd\.it)$/;
export const WALLED_MSG = "youtube and reddit links don't work right now. try a link from somewhere else.";

/** The same error, or a clearer one when youtube or reddit refused us. */
export function explainWalled(url: URL, err: unknown): unknown {
  const refused = /needs a login|doesn't let us fetch/.test(friendlyMessage(err));
  return refused && WALLED.test(url.hostname.toLowerCase()) ? new AppError(WALLED_MSG) : err;
}

// The worker stores failures on the job as "friendly: <text>" so the status
// route can tell its own messages from BullMQ internals (stalled, lock lost...).
const FRIENDLY_PREFIX = "friendly: ";

export function toStoredFailure(raw: unknown): Error {
  return new Error(FRIENDLY_PREFIX + friendlyMessage(raw));
}

export function readStoredFailure(reason: string | undefined): string {
  return reason?.startsWith(FRIENDLY_PREFIX) ? reason.slice(FRIENDLY_PREFIX.length) : MSG.generic;
}
