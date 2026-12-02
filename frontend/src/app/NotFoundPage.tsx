import { ButtonLink } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { Page } from "../components/Page";
import { Panel } from "../components/Panel";

export default function NotFoundPage() {
  return (
    <Page title="Page not found">
      <Panel>
        <EmptyState title="There's nothing at this address." hint="Check the link, or go back to the overview.">
          <ButtonLink to="/" variant="primary">
            Back to overview
          </ButtonLink>
        </EmptyState>
      </Panel>
    </Page>
  );
}
