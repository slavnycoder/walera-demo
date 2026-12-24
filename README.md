# Walera demo: a control room

The control room of a toy nuclear power station, live in the browser. The state
of the station is a set of rows in PostgreSQL; a simulator changes them five
times a second, and [Walera](https://github.com/slavnycoder/walera) streams every
change to the open pages. Django decides who sees what and takes the commands,
the screen is React with TanStack DB. Nothing that moves is made up in the browser.

![A lever obeys, another is refused and slides back, the link is cut and comes back](docs/control-room.gif)

## Start

You need only Docker.

```bash
git clone https://github.com/slavnycoder/walera-demo.git
cd walera-demo
docker compose up
```

Then open <http://localhost:8081>. The first start downloads about 260 MB of images
and then takes about half a minute to build and start.

- Stop: Ctrl+C, or `docker compose down`.
- Start over with a new station: `docker compose down -v`, then `docker compose up`.
- Another port: `PORT=9000 docker compose up`.

The passwords are in this repository and visitors sign in without one, so the demo
listens only on your own machine. Keep it that way.

## What to try

### A visitor beside the operator

![The operator turns the key, and the core lights up on the visitor's open page](docs/visitor.gif)

Parts of both pages: the operator on the left, the visitor on the right.

1. Click "Open as a visitor" on the plate at the top right and put the two windows
   side by side. The visitor has no levers, and the core is grey. The levers and the
   values of the core are not hidden on that page: they are never sent to it.
2. As the operator, turn the key "Core open to visitors". The core lights up on the
   visitor's page, without a reload. This takes up to 6 seconds: Walera asks Django
   again about every open stream every 4 seconds, the first time up to 2 seconds later.
3. Open the user `visitor` in the [admin](http://localhost:8081/admin/auth/user/),
   clear "Active" and save. The visitor's page goes empty within the same time. Set
   "Active" again and press "Reload" there.

The visitor's page is the same page at `127.0.0.1` instead of `localhost`. A browser
keeps cookies per host name, so for it these are two sites with two sessions, and the
demo signs you in by the name you came with.

The journal is public by choice: a visitor reads there what the operator does,
positions of the levers included.

### The rest

- **Pull a lever.** It moves at once and is yellow until the change has come back from
  the database; the power follows. Turn on "API delay" to see the wait. With all levers
  at the top the reactor shuts itself down.
- **Get refused.** Stop three pumps, then raise a lever. The server says no: the lever
  slides back, "Rod blocked" lights up, the journal has the reason.
- **Open a second window.** Both show the same, refusals included.
- **Write past the page.** Change a pump in the
  [admin](http://localhost:8081/admin/plant/control/) (user `operator`, password
  `operator`, if it asks) or in SQL. The page follows whoever writes:

  ```bash
  docker compose exec postgres psql -U app -d station -c \
    "UPDATE controls SET value = 0 WHERE station_id = 1 AND kind = 'pump' AND number = 4"
  ```

- **Cut the link.** The button ends Walera's connection to PostgreSQL for real. The
  needles of both units stop, "Link lost" lights up, and after a few seconds a new
  snapshot sets everything right.
- **Read the teletype.** The button "Teletype" shows the frames this window receives:
  transaction, rows per table, size. Click a line to stop the tape and see its JSON.
- **Open the [overview](http://localhost:8081/grid)** beside a hall with its teletype
  out. The same transaction, by its `tx` number, is about 120 rows and 17 KB in the hall
  and one row of 200 bytes here: each channel has its own permissions.
- **Leave it alone.** After a minute without a command the autopilot brings the station
  back to normal.

![The overview: both units, and the teletype with a line per transaction](docs/overview.png)

## How it works

```
browser ─── POST /api/… ───► Django ─── one transaction ───► PostgreSQL ◄─── simulator
   ▲                           ▲                                 │
   │                           │ POST /auth/permissions          │ WAL
   │                           │                                 │
   └─────────── SSE ───────── Walera ◄───────────────────────────┘
```

You read through Walera and write through your own API. Caddy stands in front: it serves
the pages, passes `/api` and `/admin` to Django and `/sse` to Walera. One address means
no CORS, and Walera gets Django's session cookie and forwards it when a stream opens.
Later it asks Django by the ID of the user. A secret that both know tells Django that it is
Walera who asks.

A hall subscribes to one row of `stations`, its unit, and receives every transaction that
changes this row, with the rows of the other tables in it. The overview subscribes to the
whole table `stations`.

| To see | Look at |
| --- | --- |
| Permissions per role and channel, and the snapshot | [`backend/plant/snapshot.py`](backend/plant/snapshot.py); the answer to Walera is `WaleraController` in [`api.py`](backend/plant/api.py) |
| A command that returns `tx_id`, and a refusal | `set_rods` in [`backend/plant/operations.py`](backend/plant/operations.py) |
| Why the admin and SQL reach the page too: triggers touch the `stations` row. Three of them, because a trigger with a transition table takes one kind of event | [`backend/plant/migrations/0002_live.py`](backend/plant/migrations/0002_live.py) |
| How to test that every write touches its root row | `root_guard` in [`backend/tests/conftest.py`](backend/tests/conftest.py) |
| Tables as live TanStack DB collections | [`frontend/src/walera.ts`](frontend/src/walera.ts) |
| A control that moves first, waits for its `tx_id`, and goes back when refused | [`frontend/src/operations.ts`](frontend/src/operations.ts) |
| The overview without a framework, on `@walera/client` alone | [`frontend/src/grid.ts`](frontend/src/grid.ts) |
| The teletype: a `fetch` that reads along | [`frontend/src/teletype.ts`](frontend/src/teletype.ts) |

The backend uses
[django-modern-rest](https://github.com/wemake-services/django-modern-rest). The two
JavaScript packages are [`@walera/client`](https://www.npmjs.com/package/@walera/client)
and [`@walera/tanstack-db`](https://www.npmjs.com/package/@walera/tanstack-db).

## Traps

This demo met them, and you may too.

- **A `POST` in django-modern-rest answers `201` by default.** Walera accepts only `200`
  from `/auth/permissions`, so the status is set explicitly.
- **Its session authentication demands a CSRF token.** Walera has none, so the
  `/auth/permissions` handler checks the session itself. It changes nothing, and Caddy does
  not expose it.
- **Deletes need a trigger as well.** Without one, a control deleted in SQL would stay on
  the page: Walera sends a change of a child row only with a change of its root row.
- **Six connections.** Over HTTP/1.1 a browser opens at most six to one host, and each
  window keeps one for its stream. Stop at five windows per address, or requests start to
  wait. HTTP/2 lifts this, but browsers speak it only over TLS.
- **One transaction over two root rows.** Change pumps of both units in the admin list and
  save them together: this is one transaction, and Walera closes the streams of both halls
  with `multi_root`. They reconnect at once with a new snapshot. The overview receives the
  transaction as usual.

## Numbers

One tick of a unit is one transaction of about 120 rows, five times a second. Measured on
a desktop computer for a minute each, with one page open in headless Chromium, or one
stream read by a script:

| | Stream | Main thread of the page |
| --- | --- | --- |
| Operator's hall | 84 KB/s | 13 % |
| Visitor's hall, core closed | 79 KB/s | 13 % |
| Overview | 2 KB/s | 4 % |

The visitor's stream is hardly smaller: the other columns of `channels` are still granted,
so its rows are still sent, only without the value.

With one hall open Walera took 5 % of one CPU core and 12 MB of memory, the simulator of
both units 25 % and 57 MB.

## Development

| Command | What it does |
| --- | --- |
| `make up`, `make down` | build and start in the background; stop |
| `make reset` | stop and delete the data |
| `make logs`, `make psql` | follow the logs; open `psql` |
| `make test` | all tests: `test-backend` (pytest in Docker), `test-frontend`, `test-e2e` (Playwright, against the running demo) |
| `make record` | make the pictures of this page again; needs `ffmpeg` |

Node.js 22.6+ is needed only for the frontend and browser tests and for `make record`.

## License

MIT, see [LICENSE](LICENSE).
