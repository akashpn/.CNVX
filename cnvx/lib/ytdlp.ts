import fs from "node:fs";
import { config } from "./config";

/** Flags every yt-dlp call gets. User input never goes in here. */
export function ytdlpBaseArgs(): string[] {
  const args = ["--no-playlist", "--no-warnings", "--socket-timeout", "15"];
  if (config.cookiesFile && fs.existsSync(config.cookiesFile)) {
    args.push("--cookies", config.cookiesFile);
  }
  return args;
}
