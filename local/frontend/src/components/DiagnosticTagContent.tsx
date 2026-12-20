import type { ReactNode } from "react";

/** Shared two-line tag content; each rule retains its own selection handler. */
export function DiagnosticTagContent({ index, title, detail }: {
  index: number; title: ReactNode; detail: ReactNode;
}) {
  return <>
    <span className="diagnosis-tag-index">{index}</span>
    <span className="diagnosis-tag-copy"><strong>{title}</strong><small>{detail}</small></span>
  </>;
}
