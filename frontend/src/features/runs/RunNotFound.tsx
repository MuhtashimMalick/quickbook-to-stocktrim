import { ApiError } from "../../api/client";
import { ButtonLink } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { Page } from "../../components/Page";
import { Panel } from "../../components/Panel";

/** The API answers 404 for an unknown id and 422 for something that is not an id at all: both are "not found" to a person. */
export const isNotFound = (error: unknown): boolean => error instanceof ApiError && (error.status === 404 || error.status === 422);

const NOUNS = { Sync: "sync", "StockTrim update": "StockTrim update", Update: "update" } as const;

export function RunNotFound({ what }: { what: keyof typeof NOUNS }) {
  return (
    <Page title={`${what} not found`}>
      <Panel>
        <EmptyState title={`This ${NOUNS[what]} doesn't exist, or it's too old to keep.`}>
          <ButtonLink to="/runs" variant="primary">
            Back to history
          </ButtonLink>
        </EmptyState>
      </Panel>
    </Page>
  );
}
