import type { ReactNode } from "react";

/** A real table: caption for assistive tech, scrolls sideways inside its card on a narrow screen. Rows light up on hover. */
export function DataTable({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm [&_tbody_tr:hover]:bg-subtle [&_tbody_tr:last-child>*]:border-b-0">
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  );
}

const CELL = "h-row border-b border-line px-3 py-2 align-middle";

export function Th({ children, align = "left" }: { children?: ReactNode; align?: "left" | "right" }) {
  return (
    <th scope="col" className={`h-control whitespace-nowrap bg-canvas px-3 font-medium text-ink-muted first:rounded-l-sm last:rounded-r-sm ${align === "right" ? "text-right" : ""}`}>
      {children}
    </th>
  );
}

/** First cell of a row: the row's header. */
export function RowTh({ children }: { children: ReactNode }) {
  return (
    <th scope="row" className={`${CELL} text-left font-medium`}>
      {children}
    </th>
  );
}

export function Td({ children, align = "left", className = "" }: { children?: ReactNode; align?: "left" | "right"; className?: string }) {
  return <td className={`${CELL} ${align === "right" ? "text-right tabular-nums" : ""} ${className}`}>{children}</td>;
}
