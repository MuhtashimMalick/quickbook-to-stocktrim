import type { EntryOut, ReasonOut } from "../../api/types";
import { StatusStamp } from "../../components/StatusStamp";
import { DataTable, RowTh, Td, Th } from "../../components/Table";
import { Time } from "../../components/Time";
import { humanize, typeLabel } from "../../lib/labels";
import { entryId } from "./params";

/** Catalog entry of the code if the catalog has it, else the explanation that came with the record, else the code as words. */
export function reasonOf(e: EntryOut, catalog: Record<string, ReasonOut> | undefined): ReasonOut {
  const known = e.code ? catalog?.[e.code] : undefined;
  const reason = known ?? e.reason;
  return {
    title: reason.title || (e.code ? humanize(e.code) : "No reason given"),
    explanation: reason.explanation || "No further detail is available.",
    next_step: reason.next_step || "Contact support if you need help with this record.",
  };
}

interface Props {
  items: EntryOut[];
  catalog: Record<string, ReasonOut> | undefined;
  onOpen: (id: string) => void;
}

/** The records of one page. The item is a real button that opens the detail drawer; the whole row is a larger click target. */
export function EntriesTable({ items, catalog, onOpen }: Props) {
  return (
    <DataTable caption="Issues, most recent first">
      <thead>
        <tr>
          <Th>Status</Th>
          <Th>Type</Th>
          <Th>Item</Th>
          <Th>Reason</Th>
          <Th>Last tried</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((e) => {
          const id = entryId(e);
          return (
            <tr key={id} onClick={() => onOpen(id)} className="cursor-pointer">
              <Td>
                <StatusStamp status={e.outcome} />
              </Td>
              <Td className="whitespace-nowrap">{typeLabel(e.entity)}</Td>
              <RowTh>
                <button
                  type="button"
                  data-entry-id={id}
                  aria-haspopup="dialog"
                  className="min-h-6 cursor-pointer break-all text-left font-mono font-medium text-accent underline-offset-2 hover:text-accent-hover hover:underline"
                >
                  <bdi>{e.key}</bdi>
                </button>
                {e.qb_label && (
                  <div className="min-w-40 break-words font-normal text-ink-muted">
                    <bdi>{e.qb_label}</bdi>
                  </div>
                )}
              </RowTh>
              <Td className="min-w-48">{reasonOf(e, catalog).title}</Td>
              <Td>
                <Time at={e.updated_at} />
              </Td>
            </tr>
          );
        })}
      </tbody>
    </DataTable>
  );
}

const SKELETON_ROWS = 8;

/** Placeholder rows while the first page loads (static, no looping motion). */
export function TableSkeleton() {
  return (
    <div role="status">
      <span className="sr-only">Loading issues…</span>
      <div aria-hidden="true">
        {Array.from({ length: SKELETON_ROWS }, (_, i) => (
          <div key={i} className="flex h-row items-center gap-4 border-b border-line">
            <div className="h-3 w-20 rounded-full bg-line" />
            <div className="h-3 w-24 rounded-full bg-line" />
            <div className="h-3 w-48 rounded-full bg-line" />
            <div className="h-3 flex-1 rounded-full bg-line" />
          </div>
        ))}
      </div>
    </div>
  );
}
