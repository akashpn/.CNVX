"use client";

export function Fail({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div>
      <p className="text-sm text-err" role="alert">{message}</p>
      <button type="button" onClick={onRetry} className="mt-6 h-11 border border-line px-4 text-sm hover:border-fg">
        try again
      </button>
    </div>
  );
}
