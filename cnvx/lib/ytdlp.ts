import fs from "node:fs";
import { config } from "./config";

/** `--cookies <file>` when COOKIES_FILE is set and exists (shared by yt-dlp and gallery-dl). */
export function cookieArgs(): string[] {
  return config.cookiesFile && fs.existsSync(config.cookiesFile) ? ["--cookies", config.cookiesFile] : [];
}

/** Flags every yt-dlp call gets. User input never goes in here. */
export function ytdlpBaseArgs(): string[] {
  return ["--no-playlist", "--no-warnings", "--socket-timeout", "15", ...cookieArgs()];
}
