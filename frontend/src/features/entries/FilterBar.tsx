import { Check, Download } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReasonOut } from "../../api/types";
import { Button } from "../../components/Button";
import { Field } from "../../components/Field";
import { SEGMENT_TRACK, segmentClass } from "../../components/segment";
import { Select } from "../../components/Select";
import { STATUS } from "../../components/statusMeta";
import { ICON_SIZE } from "../../lib/icons";
import { humanize, typeLabel } from "../../lib/labels";
import { OUTCOMES, type EntryParams, type Outcome } from "./params";
import type { useCsvExport } from "./useCsvExport";

const SEARCH_DEBOUNCE_MS = 300;
const n = (v: number) => v.toLocaleString("en-GB");

/** A text box that writes to the URL 300 ms after the last keystroke (not on every one). */
function SearchBox({ value, onCommit }: { value: string; onCommit: (q: string) => void }) {
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    // the URL changed elsewhere (Clear filters, browser Back): show it
    setSeen(value);
    setText(value);
  }
  const commit = useRef(onCommit); // a parent re-render must never restart the debounce
  useEffect(() => {
    commit.current = onCommit;
  });
  useEffect(() => {
    if (text.trim() === value) return;
    const id = setTimeout(() => commit.current(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text, value]);
  return (
    <div className="min-w-0 basis-full sm:basis-56 sm:flex-1">
      <Field label="Search" type="search" value={text} maxLength={100} placeholder="Name, SKU or QuickBooks ID" onChange={(e) => setText(e.target.value)} />
    </div>
  );
}

function OutcomeToggle({ outcome, count, pressed, onToggle }: { outcome: Outcome; count: number | undefined; pressed: boolean; onToggle: () => void }) {
  const { label, icon } = STATUS[outcome];
  const Icon = pressed ? Check : icon;
  return (
    <button type="button" aria-pressed={pressed} onClick={onToggle} className={segmentClass(pressed)}>
      <Icon size={ICON_SIZE} aria-hidden="true" className={pressed ? "text-accent" : ""} />
      {label} <span className="tabular-nums text-ink-muted">{count === undefined ? "-" : n(count)}</span>
    </button>
  );
}

interface Props {
  params: EntryParams;
  counts: Record<string, number> | undefined;
  total: number | undefined;
  entities: string[];
  reasons: Record<string, ReasonOut> | undefined;
  /** The reasons that apply here; without it the whole catalog is offered. */
  codes?: string[];
  csv: ReturnType<typeof useCsvExport>;
  onChange: (patch: Partial<EntryParams>) => void;
}

/** Filter bar: status toggles with live counts, type, reason, search, and the CSV export. Sticks to the top on wider screens. */
export function FilterBar({ params, counts, total, entities, reasons, codes, csv, onChange }: Props) {
  const toggle = (o: Outcome) => {
    const has = params.outcomes.includes(o);
    if (has && params.outcomes.length === 1) return; // one status always stays selected
    onChange({ outcomes: OUTCOMES.filter((x) => (x === o ? !has : params.outcomes.includes(x))) });
  };
  const commitSearch = useCallback((q: string) => onChange({ q }), [onChange]);
  const offered = new Set([...(codes ?? Object.keys(reasons ?? {})), ...(params.code ? [params.code] : [])]);
  const reasonOptions = [...offered].map((code) => ({ code, title: reasons?.[code]?.title ?? humanize(code) })).sort((a, b) => a.title.localeCompare(b.title));
  const types = [...new Set([...entities, ...(params.entity ? [params.entity] : [])])].sort((a, b) => typeLabel(a).localeCompare(typeLabel(b)));
  const busy = csv.status === "busy";

  return (
    <div className="space-y-3 rounded-t-lg border-b border-line bg-surface p-4 sm:px-5 md:sticky md:top-0 md:z-10">
      <div role="group" aria-label="Status" className={SEGMENT_TRACK}>
        {OUTCOMES.map((o) => (
          <OutcomeToggle key={o} outcome={o} count={counts?.[o]} pressed={params.outcomes.includes(o)} onToggle={() => toggle(o)} />
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Select className="w-full sm:w-44" label="Type" value={params.entity} onChange={(e) => onChange({ entity: e.target.value })}>
          <option value="">All types</option>
          {types.map((e) => (
            <option key={e} value={e}>
              {typeLabel(e)}
            </option>
          ))}
        </Select>
        <Select className="w-full sm:w-64" label="Reason" value={params.code} onChange={(e) => onChange({ code: e.target.value })}>
          <option value="">All reasons</option>
          {reasonOptions.map((r) => (
            <option key={r.code} value={r.code}>
              {r.title}
            </option>
          ))}
        </Select>
        <SearchBox value={params.q} onCommit={commitSearch} />
        <Button variant="secondary" disabled={busy || total === 0} onClick={() => void csv.run()}>
          <Download size={ICON_SIZE} aria-hidden="true" />
          {busy ? "Preparing…" : "Export CSV"}
        </Button>
        <span role="status" aria-live="polite" className="sr-only">
          {busy ? "Preparing the export…" : ""}
        </span>
      </div>
    </div>
  );
}
