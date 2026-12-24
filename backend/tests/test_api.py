import json
import re
import time
from typing import Any

import pytest
from django.conf import settings
from django.contrib.auth.models import User
from django.db import connection
from django.test import Client
from django.test.utils import CaptureQueriesContext

from plant import operations, snapshot
from plant.models import Control, Station
from plant.physics import UNITS
from tests.conftest import RootGuard, everything_of

# Written out: this is what leaves the server.
OPERATOR = {
    "stations": ["id", "name", "tick", "power", "scram_until", "core_open"],
    "sensors": ["id", "station_id", "code", "name", "unit", "kind", "min", "max", "value"],
    "channels": ["id", "station_id", "x", "y", "is_rod", "value"],
    "controls": ["id", "station_id", "kind", "number", "value"],
    "alarms": ["id", "station_id", "position", "name", "is_critical", "is_on", "until"],
    "events": ["id", "station_id", "at", "text"],
    "samples": ["id", "station_id", "at", "power", "flow", "pressure"],
}
VISITOR_CORE_OPEN = {table: columns for table, columns in OPERATOR.items() if table != "controls"}
VISITOR = VISITOR_CORE_OPEN | {"channels": ["id", "station_id", "x", "y", "is_rod"]}
OVERVIEW = {"stations": ["id", "name", "power", "scram_until"]}
ROWS = {"stations": 1, "sensors": 48, "channels": 401, "controls": 14, "alarms": 24, "events": 1, "samples": 300}

OPERATIONS = (
    ("units/2/rods/2", {"value": 60}),
    ("units/2/pumps/1", {"on": False}),
    ("units/2/core", {"open": True}),
    ("units/2/cut-link", None),
    ("units/2/scram", None),
)


class Browser:
    """Checks CSRF, like a real one is checked."""

    def __init__(self, host: str = "localhost:8081") -> None:
        self.client = Client(enforce_csrf_checks=True, HTTP_HOST=host)

    def post(self, url: str, body: Any = None, csrf: bool = True, **more: str) -> tuple[int, Any]:
        token = self.client.cookies.get("csrftoken")
        headers = {"X-CSRFToken": token.value} if csrf and token else {}
        response = self.client.post(url, json.dumps(body), content_type="application/json", headers=headers | more)
        return response.status_code, json.loads(response.content)

    def ask(self, channel: str, secret: str = settings.WALERA_AUTH_SECRET) -> tuple[int, Any]:
        """What Walera asks when this browser opens a stream."""
        return self.post("/auth/permissions", {"channel": channel}, csrf=False, **{"X-Walera-Secret": secret})


def ask_again(username: str, channel: str, secret: str = settings.WALERA_AUTH_SECRET) -> tuple[int, Any]:
    """What Walera asks while the stream is open: it has no cookie any more."""
    body = {"channel": channel, "user_id": str(User.objects.get(username=username).pk)}
    return Browser("backend:8000").post("/auth/permissions", body, csrf=False, **{"X-Walera-Secret": secret})


@pytest.fixture
def browser(station: Station) -> Browser:
    browser = Browser()
    assert browser.post("/api/session") == (200, {"user": "operator", "role": "operator", "delay": False})
    return browser


@pytest.fixture
def visitor(station: Station) -> Browser:
    visitor = Browser("127.0.0.1:8081")
    assert visitor.post("/api/session") == (200, {"user": "visitor", "role": "visitor", "delay": False})
    return visitor


def test_the_address_decides_only_for_a_newcomer(browser: Browser, visitor: Browser) -> None:
    browser.client.defaults["HTTP_HOST"] = "127.0.0.1:8081"
    assert browser.post("/api/session")[1]["user"] == "operator"
    visitor.client.defaults["HTTP_HOST"] = "localhost:8081"
    assert visitor.post("/api/session")[1]["user"] == "visitor"


def test_a_foreign_name_for_this_address_signs_nobody_in(station: Station) -> None:
    client = Client(HTTP_HOST="evil.example:8081")
    assert client.post("/api/session", "null", content_type="application/json").status_code == 400
    assert not client.cookies


@pytest.mark.parametrize("open_units", [(), (1,), (2,)])
def test_grant_and_snapshot(browser: Browser, visitor: Browser, open_units: tuple[int, ...]) -> None:
    Station.objects.filter(pk__in=open_units).update(core_open=True)
    cases = [(browser, "stations:all", OVERVIEW), (visitor, "stations:all", OVERVIEW)]
    for unit in UNITS:
        cases.append((browser, f"stations:{unit}", OPERATOR))
        cases.append((visitor, f"stations:{unit}", VISITOR_CORE_OPEN if unit in open_units else VISITOR))
    for who, channel, tables in cases:
        status, answer = who.ask(channel)
        snapshot = answer.pop("initial_data")
        assert (status, answer.pop("user_id").isdigit()) == (200, True)
        assert answer.pop("expires_at") == pytest.approx(time.time() + settings.SESSION_COOKIE_AGE, abs=60)
        assert answer == {"tables": tables, "ttl_seconds": 4}, channel
        assert set(snapshot) == set(tables)
        for table, rows in snapshot.items():
            assert all(list(row) == tables[table] for row in rows), (channel, table)
        if channel == "stations:all":
            assert [row["id"] for row in snapshot["stations"]] == [1, 2]
            continue
        assert {table: len(rows) for table, rows in snapshot.items()} == {table: ROWS[table] for table in tables}
        stations = {row.get("station_id", row["id"]) for rows in (snapshot[t] for t in ("stations", "sensors")) for row in rows}
        assert stations == {int(channel[-1])}


def test_the_snapshot_is_of_one_moment(browser: Browser, monkeypatch: pytest.MonkeyPatch) -> None:
    levels: list[str] = []

    def spy(*args: Any) -> snapshot.Rows:
        with connection.cursor() as cursor:
            cursor.execute("SHOW transaction_isolation")
            levels.append(cursor.fetchone()[0])
        return read_rows(*args)

    read_rows = snapshot.read_rows
    monkeypatch.setattr(snapshot, "read_rows", spy)
    assert browser.ask("stations:1")[0] == 200
    assert levels == ["repeatable read"]


def test_a_refresh_brings_the_same_grant_and_no_snapshot(browser: Browser, visitor: Browser) -> None:
    for username, who in (("operator", browser), ("visitor", visitor)):
        for channel in ("stations:1", "stations:2", "stations:all"):
            opened, refreshed = who.ask(channel)[1], ask_again(username, channel)[1]
            del opened["initial_data"], opened["expires_at"]
            assert refreshed == opened


@pytest.mark.parametrize("secret", ["", "x", "demo"])
def test_only_walera_gets_an_answer(browser: Browser, secret: str) -> None:
    for status, answer in (browser.ask("stations:1", secret), ask_again("operator", "stations:1", secret)):
        assert status == 503
        assert "tables" not in answer


def test_walera_is_refused(browser: Browser, visitor: Browser) -> None:
    assert Browser().ask("stations:1")[0] == 401
    for channel in ("sensors:all", "controls:1", "stations:3", "stations:01", "stations:", "stations", "all"):
        assert browser.ask(channel)[0] == 403, channel
        assert visitor.ask(channel)[0] == 403, channel


def test_a_deactivated_user_is_out(browser: Browser, visitor: Browser) -> None:
    User.objects.filter(username="visitor").update(is_active=False)
    assert visitor.ask("stations:1")[0] == 401
    assert ask_again("visitor", "stations:all")[0] == 401
    assert visitor.post("/api/session")[0] == 403
    assert visitor.post("/api/units/1/scram")[0] == 401
    newcomer = Browser("127.0.0.1:8081")
    assert newcomer.post("/api/session")[0] == 403
    assert "sessionid" not in newcomer.client.cookies
    assert browser.ask("stations:1")[0] == 200


def test_operations(browser: Browser) -> None:
    neighbour = everything_of(1)
    for path, body in OPERATIONS:
        status, done = browser.post(f"/api/{path}", body)
        assert (status, set(done)) == (200, {"tx_id"}), path
        with connection.cursor() as cursor:
            cursor.execute("SELECT xmin::text FROM stations WHERE id = 2")
            assert cursor.fetchone()[0] == done["tx_id"]
    status, refusal = browser.post("/api/units/2/rods/2", {"value": 90})
    assert (status, refusal["detail"][0]["msg"]) == (409, "the reactor is shutting down")
    assert everything_of(1) == neighbour


def test_a_visitor_operates_nothing(visitor: Browser, monkeypatch: pytest.MonkeyPatch) -> None:
    pauses: list[float] = []
    monkeypatch.setattr("plant.api.time.sleep", pauses.append)
    session = visitor.client.session
    session["delay"] = True
    session.save()
    before = [everything_of(unit) for unit in UNITS]
    for path, body in (*OPERATIONS, ("demo/delay", {"on": True})):
        status, refusal = visitor.post(f"/api/{path}", body)
        assert (status, refusal["detail"][0]["msg"]) == (403, "staff only"), path
    assert [everything_of(unit) for unit in UNITS] == before
    assert pauses == []


def test_bad_requests(browser: Browser) -> None:
    assert browser.post("/api/units/1/rods/2", {"value": 101})[0] == 400
    assert browser.post("/api/units/1/rods/9", {"value": 10})[0] == 400
    assert browser.post("/api/units/3/rods/2", {"value": 10})[0] == 400
    assert browser.post("/api/units/3/scram")[0] == 400
    assert browser.post("/api/units/1/rods/2", {"value": 10}, csrf=False)[0] == 403
    assert Browser().post("/api/units/1/rods/2", {"value": 10})[0] == 401


def test_delay(browser: Browser, monkeypatch: pytest.MonkeyPatch) -> None:
    pauses: list[float] = []
    monkeypatch.setattr("plant.api.time.sleep", pauses.append)
    browser.post("/api/units/1/pumps/1", {"on": False})
    assert browser.post("/api/demo/delay", {"on": True}) == (200, {"on": True})
    assert pauses == []
    for path, body in OPERATIONS:
        browser.post(f"/api/{path}", body)
    assert pauses == [2] * len(OPERATIONS)
    assert browser.post("/api/session")[1]["delay"] is True


def test_a_change_in_the_admin_reaches_its_root(browser: Browser, root_guard: RootGuard) -> None:
    pump = Control.objects.get(station=2, kind="pump", number=1)
    form = {
        "form-TOTAL_FORMS": 1, "form-INITIAL_FORMS": 1, "form-0-id": pump.pk, "form-0-value": 0, "_save": "Save",
        "csrfmiddlewaretoken": browser.client.cookies["csrftoken"].value,
    }
    with root_guard(2):
        response = browser.client.post(f"/admin/plant/control/?id={pump.pk}", form)
    assert response.status_code == 302, response.content[:2000]
    pump.refresh_from_db()
    assert pump.value == 0


def test_an_old_page_of_the_admin_puts_nothing_back(browser: Browser, root_guard: RootGuard) -> None:
    page = browser.client.get("/admin/plant/control/").content.decode()
    form = dict(re.findall(r'name="((?:initial-)?form-[^"]+)" value="([^"]*)"', page))
    pump = Control.objects.get(station=1, kind="pump", number=4)
    field = next(name for name, value in form.items() if name.endswith("-id") and value == str(pump.pk))
    operations.set_rods(2, 1, 20)  # meanwhile, at the desk
    form |= {field.replace("-id", "-value"): 0, "_save": "Save"}
    form["csrfmiddlewaretoken"] = browser.client.cookies["csrftoken"].value
    with root_guard(1):
        assert browser.client.post("/admin/plant/control/", form).status_code == 302
    pump.refresh_from_db()
    assert (pump.value, Control.objects.get(station=2, kind="rods", number=1).value) == (0, 20)


def test_the_admin_locks_the_station_first(browser: Browser) -> None:
    """Like the operations and the ticks do, or they end in a deadlock."""
    lever = Control.objects.get(station=1, kind="rods", number=1)
    token = browser.client.cookies["csrftoken"].value
    with CaptureQueriesContext(connection) as queries:
        url = f"/admin/plant/control/{lever.pk}/change/"
        assert browser.client.post(url, {"value": 40, "csrfmiddlewaretoken": token}).status_code == 302
    order = [q["sql"] for q in queries if re.search("FOR NO KEY UPDATE|^UPDATE", q["sql"])]
    assert ['"stations"' in order[0], order[1].startswith('UPDATE "controls"')] == [True, True], order


def test_the_admin_keeps_every_control_and_its_range(browser: Browser) -> None:
    pump = Control.objects.get(station=1, kind="pump", number=1)
    token = {"csrfmiddlewaretoken": browser.client.cookies["csrftoken"].value}
    row = {"form-TOTAL_FORMS": 1, "form-INITIAL_FORMS": 1, "form-0-id": pump.pk, "form-0-value": 12, "_save": "Save"}
    response = browser.client.post(f"/admin/plant/control/?id={pump.pk}", row | token)
    assert response.status_code == 200
    assert b"A pump is 0 or 1" in response.content
    assert b'<td class="field-station nowrap">Unit 1</td>' in response.content
    response = browser.client.post(f"/admin/plant/control/{pump.pk}/change/", {"value": 12} | token)
    assert b"A pump is 0 or 1" in response.content
    assert browser.client.post(f"/admin/plant/control/{pump.pk}/delete/", {"post": "yes"} | token).status_code == 403
    assert browser.client.get("/admin/plant/control/add/").status_code == 403
    assert Control.objects.count() == 28


def test_the_admin_shuts_the_visitor_out_and_lets_him_back(browser: Browser, visitor: Browser) -> None:
    user = User.objects.get(username="visitor")
    form = {
        "username": "visitor", "date_joined_0": "2026-01-01", "date_joined_1": "00:00:00",
        "csrfmiddlewaretoken": browser.client.cookies["csrftoken"].value,
    }
    for active, status in (({}, 401), ({"is_active": "on"}, 200)):
        response = browser.client.post(f"/admin/auth/user/{user.pk}/change/", form | active)
        assert response.status_code == 302, response.content[:2000]
        assert visitor.ask("stations:1")[0] == status


def test_a_visitor_has_no_admin_and_no_password(visitor: Browser) -> None:
    assert visitor.client.get("/admin/plant/control/").status_code == 302
    assert not User.objects.get(username="visitor").has_usable_password()
