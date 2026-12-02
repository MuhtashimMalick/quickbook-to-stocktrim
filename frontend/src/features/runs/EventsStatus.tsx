import { ErrorState } from "../../components/ErrorState";
import { Loading } from "../../components/Loading";

interface Q {
  isError: boolean;
  isPending: boolean;
  fetchStatus: string;
  refetch: () => Promise<unknown>;
}

/** Loading and error line for the (incremental) event queries: the activity already shown stays visible when a poll fails. */
export function EventsStatus({ queries }: { queries: Q[] }) {
  const failed = queries.find((q) => q.isError);
  const loading = queries.some((q) => q.isPending && q.fetchStatus !== "idle");
  return (
    <>
      {loading && <Loading label="Loading activity" />}
      {failed && <ErrorState title="Couldn't load the latest activity" message="Everything else on this page is up to date." onRetry={() => void Promise.all(queries.map((q) => q.refetch()))} />}
    </>
  );
}
