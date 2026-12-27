import { AppError, MSG } from "./errors";

/** Run at most `max` tasks at once; up to `maxWaiting` more wait their turn, the rest are refused. */
export function limiter(max: number, maxWaiting: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < max) active++;
    else if (waiting.length < maxWaiting) await new Promise<void>((go) => waiting.push(go)); // the slot is handed over
    else throw new AppError(MSG.busy, 503, 30);
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}
