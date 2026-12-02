import type { Overview, ReasonOut, ScheduleOut } from "../api/types";
import { overview, scheduleOut } from "./fixtures";
import { renderApp } from "./render";
import { http, HttpResponse, liveData, server, signedIn } from "./server";

interface Opts {
  schedule?: ScheduleOut;
  overview?: Overview;
  /** An overview that can change during the test (evaluated on every request). */
  overviewNow?: () => Overview;
  settings?: Parameters<typeof signedIn>[0];
  catalog?: Record<string, ReasonOut>;
}

/** A screen with the handlers it reads on load (schedule, overview, settings, catalog); tests add their POST/PUT handlers first. */
function open(path: string, o: Opts) {
  server.use(
    http.get("*/api/v1/schedule", () => HttpResponse.json(o.schedule ?? scheduleOut())),
    http.get("*/api/v1/reason-codes", () => HttpResponse.json(o.catalog ?? {})),
    ...(o.overviewNow ? [http.get("*/api/v1/overview", () => HttpResponse.json(o.overviewNow?.()))] : []),
    ...liveData(o.overview ?? overview()),
    ...signedIn(o.settings),
  );
  return renderApp(path);
}

/** The overview, with syncing allowed unless the test says otherwise. */
export const openOverview = (o: Opts = {}) => open("/", o);
export const openSettings = (o: Opts = {}) => open("/settings", o);
