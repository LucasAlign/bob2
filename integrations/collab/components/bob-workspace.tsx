"use client";

import { useEffect, useRef } from "react";

export function BobWorkspace() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let disposed = false;
    let cleanup: (() => void) | undefined;
    const moduleUrl = "/bob/workspace.js";
    import(/* webpackIgnore: true */ moduleUrl).then((module: {
      mountBob: (element: HTMLElement) => () => void;
    }) => {
      if (!disposed && root.current) cleanup = module.mountBob(root.current);
    }).catch(() => {
      if (!disposed && root.current) root.current.textContent = "Bob could not load. Reload to try again.";
    });
    return () => { disposed = true; cleanup?.(); };
  }, []);
  return <div ref={root} className="bob-workspace"><p role="status">Loading Bob…</p></div>;
}

