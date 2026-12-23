# Walera demo: a control room

A nuclear power station with 450 instruments, live in the browser. Every needle
moves because a row changed in PostgreSQL;
[Walera](https://github.com/slavnycoder/walera) brings the changes, and nothing
is made up in the browser.

![The control room](docs/control-room.gif)

```bash
docker compose up    # then open http://localhost:8081
```

## What to try

- **Open as a visitor.** The same unit at `127.0.0.1`: for the browser another site,
  so another person, side by side with the operator at `localhost`. The levers and the
  core's values are not hidden there, they are never sent. Turn the key "Core open to
  visitors": it reaches the open page within 6 seconds. The journal is public, so a
  visitor reads there what the operator does.
- **Pull a lever.** It obeys at once, turns yellow until the change has come back
  from the database, and the power follows. Turn on "API delay" to see the wait.
- **Get refused.** Stop pumps until fewer than three run, then raise a lever. The
  server says no, the lever slides back, "Rod blocked" lights up.
- **Open a second window.** Both show the same, refusals included. Stop at five:
  over HTTP/1.1 a browser opens six connections to a site, and each window keeps one.
- **Change a pump in the [Django admin](http://localhost:8081/admin/plant/control/)**,
  or in `make psql`: `UPDATE controls SET value = 0 WHERE station_id = 1 AND kind = 'pump' AND number = 4;`.
  The wall follows whoever writes.
- **Cut the link.** It ends Walera's connection to PostgreSQL for real. The
  needles stop, "Link lost" lights up, and a fresh snapshot sets everything right.
- **Leave it alone.** After a minute the autopilot takes over.

## How it works

```
browser ── POST /api/units/1/rods/3 ──► Django ── one transaction ──► PostgreSQL ◄── simulator, 5 times a second
   ▲                              ▲                               │
   │                              └── POST /auth/sessions ──┐     │ WAL
   └────────────── SSE: snapshot, then transactions ───── Walera ◄┘
```

You read through Walera and write through your own API.

| To see | Look at |
| --- | --- |
| Who may watch, and the snapshot: Walera asks Django with the browser's session cookie | [`backend/plant/api.py`](backend/plant/api.py), `WaleraController`; [`snapshot.py`](backend/plant/snapshot.py) |
| A write that returns `tx_id`, and a refusal | [`operations.py`](backend/plant/operations.py), `set_rods` |
| Why the admin works too: a trigger touches the root row | [`migrations/0002_live.py`](backend/plant/migrations/0002_live.py) |
| The test that every transaction touches the root | [`tests/conftest.py`](backend/tests/conftest.py), `root_guard` |
| Tables as live collections | [`frontend/src/walera.ts`](frontend/src/walera.ts) |
| The control that moves first and asks later | [`frontend/src/operations.ts`](frontend/src/operations.ts) |

The backend is Django with
[django-modern-rest](https://github.com/wemake-services/django-modern-rest); the
screen is React with [TanStack DB](https://tanstack.com/db) and
[`@walera/tanstack-db`](https://github.com/slavnycoder/walera/tree/master/clients/js/tanstack-db).

## Numbers

One tick changes about 130 rows in one transaction, five times a second. On a
desktop computer an open window receives about 80 KB/s, and Walera takes 2 % of
one core and 15 MB of memory.

## Development

`make test` runs everything; the frontend and browser tests need Node.js 22.6+.
`make reset` starts over. Another port: `PORT=9000 docker compose up`. The user of the
admin is `operator`, password `operator`. This is a demo: its passwords are in the
repository, so keep it on your machine.
