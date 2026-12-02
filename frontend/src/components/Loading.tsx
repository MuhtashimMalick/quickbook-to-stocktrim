/** Static placeholder lines (no looping animation) with a polite status for assistive tech. */
export function Loading({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" className="py-2">
      <span className="sr-only">{label}…</span>
      <div aria-hidden="true" className="space-y-3">
        <div className="h-3 w-1/3 rounded-full bg-line" />
        <div className="h-3 w-full rounded-full bg-line" />
        <div className="h-3 w-2/3 rounded-full bg-line" />
      </div>
    </div>
  );
}
