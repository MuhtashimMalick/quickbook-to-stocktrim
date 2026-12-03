# StockTrim Sync web UI (overview, purchase orders, history, issues, settings)

React 19 + TypeScript (strict, no `any`) + Tailwind v4 + GSAP. Nothing needs a local Node install; everything runs through Docker.

## Commands
```
docker compose --profile test run --rm --build test-web      # lint + typecheck + vitest
# deploy (one image at a time, 2 GB server; the full runbook is `Deploying the admin UI release` in backend/README.md):
GIT_SHA=$(git rev-parse --short HEAD) docker compose build migrate && docker compose build web
GIT_SHA=$(git rev-parse --short HEAD) docker compose up -d --remove-orphans && docker compose up -d --force-recreate caddy
# dev overlay (https://localhost:8443): add -f docker-compose.yml -f compose.dev.yml
# ad-hoc npm (node_modules in a named volume):
docker run --rm -v "$PWD/frontend:/app" -v qb_web_nm:/app/node_modules -w /app node:22.23.5-alpine sh -c "npm ci && npm run gen:api"
```
Vite dev server: `npm run dev` proxies `/api` to `VITE_API_PROXY` (default `https://caddy`, i.e. run it on the compose `edge` network).

## Layout
`src/api` (openapi.json, generated schema.d.ts, client, in-memory session), `src/app` (shell, routes), `src/features/{auth,overview,runs,entries,operations,settings,purchaseOrders}`, `src/components` (Panel, StatusStamp, Disclosure, Loading, ErrorState, EmptyState, ...), `src/lib`, `src/styles/tokens.css`, `src/test`.

## API types
`src/api/openapi.json` comes from the backend (public routes only):
`docker compose exec -T app python -m app.cli openapi > frontend/src/api/openapi.json`, then `npm run gen:api` writes `src/api/schema.d.ts`. Commit both.

## Auth contract
Same-origin `/api/v1`. The access token lives in memory only (`src/api/session.ts`). A refresh (HttpOnly cookie, 24 h absolute) runs on load and on a 401 `token_expired`/`invalid_token`; it is single-flight, only a 401 `refresh_race` is retried (once, after 300 ms; every other 401 ends the session at once), and a definitive failure clears the token and sends the user to `/login` (`?next=` is honoured only for same-origin relative paths).

## Serving
`web` (nginx-unprivileged, port 8080, not published, read-only root fs) sits behind Caddy, which owns the security headers and the SPA CSP; nginx only sets `Cache-Control` (immutable for `/assets`, `no-cache` for `index.html`). `web` sits on an internal `spa` network shared with Caddy only, with all capabilities dropped. A broken SPA never stops `/qbwc`: Caddy does not depend on `web`. `npm ci` uses `.npmrc` `legacy-peer-deps=true` (npm 10 crashes resolving the vitest peer tree otherwise), so peer deps such as `@testing-library/dom` are listed explicitly.

Login and refresh return `session_expires_at` (the absolute end of the 24 h session; a refresh never moves it). `features/auth/SessionEndNotice` shows a calm notice 5 minutes before it and signs the user out like any expiry at the end.

## Screens
`/` overview (`GET /overview`, the last 5 cycles and, while a push runs, its progress; "Sync now" = `POST /scheduler/run-now` behind a confirm dialog, 202 goes to `/runs/<cycle_id>`, 409 `cycle_running` and 403 `scheduler_disabled` shown calmly; "Check readiness" = `POST /preflight` in a drawer, read-only, run only on request). `/purchase-orders` reads `GET /po-writeback/preview` (not polled) and `/links` (every 2 s while an order is `pending` or `sent_to_qb`, then not at all); rows follow the links, so the slow StockTrim read is not repeated. The send limit is `po_writeback_max_per_send`, the gates are `preview.gates`, and each confirmation has its own `request_id`. `/runs` is History (cycles, `?view=push` for push runs, "Show more" uses the `before` cursor), `/runs/:cycleId` (steps, result, progress, activity log), `/runs/push/:runId` (one push run). `/entries` is Issues: the failed / skipped / excluded records of one push run. All state is in the URL query: `run` (default: the latest real run), repeatable `outcome` (default failed + skipped), `entity`, `code`, `q` (debounced 300 ms), `page` (50 rows), `entry` (the detail drawer). The API has no entry id, so an entry is `source|entity|key|code` (`features/entries/params.ts`). CSV export fetches through the authenticated client and saves a Blob. `/settings` holds the schedule (`GET/PUT /schedule`; Save only when dirty and valid, errors mapped from the 422 body by `features/operations/scheduleForm.ts`), users, and a read-only view of `GET /settings`; `/operations` redirects there. Cancel and resume are CLI-only, so the commands sit in a closed "Details for support". `ApiError.detail` carries the server's error detail (a code, or the 422 field list). Writes and the scheduler are server flags: the pages explain them, never change them. Wording rules: `DESIGN.md`.

Run one test file: `docker compose -f docker-compose.yml -f compose.dev.yml --profile test run --rm test-web npx vitest run src/features/runs`.
