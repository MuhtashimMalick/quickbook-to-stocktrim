import type { Finding, PreflightReport } from "../../api/types";

export interface Row {
  finding: Finding;
  blocking: boolean;
}

/** Blocking findings first, then warnings; the API's order is kept inside each group. */
export const orderFindings = (v: PreflightReport["verdict"]): Row[] => [
  ...v.blocking.map((finding) => ({ finding, blocking: true })),
  ...v.warnings.map((finding) => ({ finding, blocking: false })),
];
