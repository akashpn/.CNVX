"use client";

import { formatSize } from "../lib/client";

export function Done({ name, size, url, onNew }: { name: string; size: number; url: string; onNew: () => void }) {
  return (
    <div>
      <p className="truncate text-sm">{name}</p>
      <p className="mt-1 text-xs text-g2">{formatSize(size)}</p>
      <a href={url} download={name} className="mt-6 flex h-11 items-center justify-center bg-fg px-4 text-sm font-medium text-bg">
        download
      </a>
      <button type="button" onClick={onNew} className="mt-4 h-11 text-xs text-g2 hover:text-fg">
        new <kbd className="ml-1 font-[inherit] text-g3 pointer-coarse:hidden">esc</kbd>
      </button>
    </div>
  );
}
