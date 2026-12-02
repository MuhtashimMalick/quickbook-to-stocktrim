import { APP_NAME } from "../lib/app";

/** The mark and the product name (the same artwork as the browser tab icon). */
export function Brand() {
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap text-heading">
      <img src="/favicon.svg" alt="" width={28} height={28} className="size-7" />
      {APP_NAME}
    </span>
  );
}
