import type { EntryOut, PushRunOut } from "../../api/types";
import type { EntryParams } from "./params";

/**
 * The reason codes worth offering for this update, from data already on the page (the API has no facet for them yet).
 * The update's `error_codes` cover failed and skipped records; reasons for left-out records are only known from loaded rows,
 * so while those are shown the list cannot be narrowed (`undefined` = offer the whole catalog).
 */
export function reasonCodesOf(params: Pick<EntryParams, "outcomes" | "entity">, run: PushRunOut | undefined, loaded: EntryOut[]): string[] | undefined {
  if (!run || params.outcomes.includes("excluded")) return undefined;
  const fromRun = Object.entries(run.error_codes)
    .filter(([entity]) => !params.entity || entity === params.entity)
    .flatMap(([, codes]) => Object.keys(codes));
  return [...new Set([...fromRun, ...loaded.flatMap((e) => (e.code ? [e.code] : []))])];
}
