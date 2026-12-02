/** The grey track and its pills: main navigation, view switches, radio groups and filters share one look. */
export const SEGMENT_TRACK = "inline-flex max-w-full flex-wrap gap-1 rounded-md bg-subtle p-1";

const BASE = "inline-flex h-8 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-sm px-3 font-medium motion-safe:transition-colors";

export const segmentClass = (selected: boolean): string => `${BASE} ${selected ? "bg-surface text-ink shadow-card" : "text-ink-muted hover:text-ink"}`;
