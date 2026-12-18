export type ExtractKind = "video" | "audio" | "image" | "gif" | "file";
export type Category = "video" | "audio" | "image" | "document";

export type Stage =
  | "queued"
  | "fetching"
  | "downloading"
  | "processing"
  | "converting"
  | "finishing";

export interface ExtractJobData {
  type: "extract";
  jobId: string;
  url: string;
  kind: ExtractKind;
  quality?: string;
  format?: string;
}

export interface ConvertJobData {
  type: "convert";
  jobId: string;
  /** Absolute path of the uploaded file inside the job dir. */
  inputPath: string;
  /** Sanitized original file name. */
  originalName: string;
  category: Category;
  format: string;
  quality?: number;
}

export type JobData = ExtractJobData | ConvertJobData;

/** What the worker returns; download streams exactly this file. */
export interface JobResult {
  path: string;
  name: string;
  mime: string;
  size: number;
}

/** Shape passed to job.updateProgress. pct is null when unknown. */
export interface JobProgress {
  pct: number | null;
  stage: Stage;
}

export interface StatusResponse {
  status: "processing" | "done" | "error";
  progress: number | null;
  stage: Stage;
  downloadUrl?: string;
  name?: string;
  size?: number;
  error?: string;
}

export interface ProbeResult {
  title: string;
  thumbnail: string | null;
  duration: number | null;
  uploader: string | null;
  hasVideo: boolean;
  hasAudio: boolean;
  /** What can be extracted from this link. A video link offers video and audio, never images. */
  kinds: ExtractKind[];
  /** How many pictures a post has (a carousel), when known. */
  count?: number;
  source: string;
}
