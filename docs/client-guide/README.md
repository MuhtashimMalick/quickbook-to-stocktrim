# Client guide (PDF)

`guide.html` is the source (A4 print CSS, IBM Plex Sans from `fonts/`, the Segwayz logo from `backend/app/notify/assets`). `guide.md` has the same text. `capture.py` takes the screenshots of the local app and prints the PDF. Outputs go to `out/` (git-ignored): `out/*.png`, `out/guide.pdf`.

The screenshots are read-only (a route guard aborts every request except login, refresh and the readiness check). Product codes, names, order numbers and amounts are blurred; the header's account area, Users and Server settings are never shown. The local database is a dev copy (syncing off, old syncs), so `capture.py` adjusts a few GET responses in the browser only (overview, cycles, settings, schedule, purchase-order preview) to show a running system. Nothing is written anywhere.

## Run (from the repo root; Docker only)
1. Start the local stack at https://localhost:8443 (base compose plus Caddy's port; with port 5432 free you can use `-f compose.dev.yml` instead):
   `docker compose up -d --build` with a `ports: !override ["127.0.0.1:8443:443"]` for caddy and `DOMAIN: localhost`.
2. Create a throwaway user (the password is prompted): `docker compose exec app python -m app.cli users add guide`, and disable it afterwards (`users disable guide`).
3. Screenshots and PDF, one command (password only through the environment):

```
docker run --rm --add-host host.docker.internal:host-gateway -e GUIDE_USER=guide -e GUIDE_PW="$GUIDE_PW" -v "$PWD/docs/client-guide:/work" -v "$PWD/backend/app/notify/assets:/logo:ro" -w /work mcr.microsoft.com/playwright/python:v1.49.0-noble sh -c 'grep -v localhost /etc/hosts > /tmp/h; cat /tmp/h > /etc/hosts; echo "$(getent ahostsv4 host.docker.internal | head -1 | cut -d" " -f1) localhost" >> /etc/hosts; pip install -q playwright==1.49.0 && python capture.py all'
```

(`localhost` is pointed at the Docker host because Caddy only serves a certificate for that name.) `python capture.py shots` / `pdf` / `email` run one part. The email picture comes from `email_preview.py` (sample lines, no database, nothing sent), run in the app image: `docker build -t qb-guide-app --target runtime backend && docker run --rm -e PYTHONPATH=/app -v "$PWD/docs/client-guide:/work" qb-guide-app python /work/email_preview.py`.
