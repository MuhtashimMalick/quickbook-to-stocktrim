import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import { keys } from "../../api/queryKeys";
import type { PoSendRequest } from "../../api/types";
import { POLL_IDLE_MS, usePollInterval } from "../../lib/polling";
import { isWaiting } from "./orderState";

/** StockTrim's Approved orders, checked. Read live from StockTrim, so it can be slow; it is not polled. */
export function usePoPreview() {
  return useQuery({
    queryKey: keys.poPreview,
    queryFn: () => unwrap(api.GET("/api/v1/po-writeback/preview")),
  });
}

type Polled = { links: { status: string; error_code: string | null; st_error_code: string | null; st_next_attempt_at: string | null }[] };

/** In QuickBooks, and StockTrim is still going to be updated. */
const stockTrimToCome = (l: Polled["links"][number]) => l.status === "created" && !l.error_code && (!l.st_error_code || Boolean(l.st_next_attempt_at));

/** What has been sent so far. Polled while an order is still on its way, slowly while StockTrim is still to be updated, then not at all. */
export function usePoLinks() {
  const sending = usePollInterval<Polled>((data) => Boolean(data?.links.some((l) => isWaiting(l.status))), false);
  const marking = usePollInterval<Polled>((data) => Boolean(data?.links.some(stockTrimToCome)), false);
  return useQuery({
    queryKey: keys.poLinks,
    queryFn: () => unwrap(api.GET("/api/v1/po-writeback/links")),
    refetchInterval: (query) => sending(query) || (marking(query) && POLL_IDLE_MS),
  });
}

/** Whatever the answer, the ledger and the sync state may have changed. */
function useRefreshAfterWrite() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: keys.poLinks });
    void qc.invalidateQueries({ queryKey: keys.overview });
  };
}

export function useSendOrders() {
  const onSettled = useRefreshAfterWrite();
  return useMutation({ mutationFn: (body: PoSendRequest) => unwrap(api.POST("/api/v1/po-writeback/send", { body })), onSettled });
}

export type LinkAction = "retry" | "cancel";

export function useLinkAction(linkId: number) {
  const onSettled = useRefreshAfterWrite();
  return useMutation({
    mutationFn: (action: LinkAction) => {
      const init = { params: { path: { link_id: linkId } } };
      return unwrap(action === "retry" ? api.POST("/api/v1/po-writeback/links/{link_id}/retry", init) : api.POST("/api/v1/po-writeback/links/{link_id}/cancel", init));
    },
    onSettled,
  });
}
