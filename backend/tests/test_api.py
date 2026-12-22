import json
from typing import Any

import pytest
from django.db import connection
from django.test import Client

from plant.models import Control, Station
from plant.snapshot import COLUMNS

OPEN = {"channel": "stations:1", "snapshot": True}


class Browser:
    """Checks CSRF, like a real one is checked."""

    def __init__(self) -> None:
        self.client = Client(enforce_csrf_checks=True)

    def post(self, url: str, body: Any = None, csrf: bool = True) -> tuple[int, Any]:
        token = self.client.cookies.get("csrftoken")
        headers = {"X-CSRFToken": token.value} if csrf and token else {}
        response = self.client.post(url, json.dumps(body), content_type="application/json", headers=headers)
        return response.status_code, json.loads(response.content)


@pytest.fixture
def browser(station: Station) -> Browser:
    browser = Browser()
    assert browser.post("/api/session") == (200, {"user": "operator", "delay": False})
    return browser


def test_walera_gets_the_grant_and_the_snapshot(browser: Browser) -> None:
    status, grant = browser.post("/auth/sessions", OPEN, csrf=False)
    assert status == 200
    assert grant["user_id"]
    assert grant["tables"] == COLUMNS
    snapshot = grant["initial_data"]
    assert {table: set(rows[0]) for table, rows in snapshot.items()} == {t: set(c) for t, c in COLUMNS.items()}
    assert {table: len(rows) for table, rows in snapshot.items()} == {
        "stations": 1, "sensors": 48, "channels": 401, "controls": 14, "alarms": 24, "events": 1, "samples": 300,
    }


def test_a_refresh_brings_no_snapshot(browser: Browser) -> None:
    status, grant = browser.post("/auth/sessions", {"channel": "stations:1", "snapshot": False}, csrf=False)
    assert (status, set(grant)) == (200, {"user_id", "tables"})


def test_walera_is_refused(browser: Browser) -> None:
    assert Browser().post("/auth/sessions", OPEN)[0] == 401
    assert browser.post("/auth/sessions", {"channel": "stations:all", "snapshot": True}, csrf=False)[0] == 403


def test_operations(browser: Browser) -> None:
    status, done = browser.post("/api/rods/2", {"value": 60})
    assert status == 200
    with connection.cursor() as cursor:
        cursor.execute("SELECT xmin::text FROM controls WHERE kind = 'rods' AND number = 2")
        assert cursor.fetchone()[0] == done["tx_id"]
    assert browser.post("/api/pumps/1", {"on": False})[0] == 200
    assert browser.post("/api/scram")[0] == 200
    status, refusal = browser.post("/api/rods/2", {"value": 90})
    assert (status, refusal["detail"][0]["msg"]) == (409, "the reactor is shutting down")
    assert browser.post("/api/demo/cut-link")[0] == 200


def test_bad_requests(browser: Browser) -> None:
    assert browser.post("/api/rods/2", {"value": 101})[0] == 400
    assert browser.post("/api/rods/9", {"value": 10})[0] == 400
    assert browser.post("/api/rods/2", {"value": 10}, csrf=False)[0] == 403
    assert Browser().post("/api/rods/2", {"value": 10})[0] == 401


def test_delay(browser: Browser, monkeypatch: pytest.MonkeyPatch) -> None:
    pauses: list[float] = []
    monkeypatch.setattr("plant.api.time.sleep", pauses.append)
    browser.post("/api/pumps/1", {"on": False})
    assert browser.post("/api/demo/delay", {"on": True}) == (200, {"on": True})
    browser.post("/api/pumps/1", {"on": True})
    assert pauses == [2]
    assert browser.post("/api/session")[1]["delay"] is True


def test_a_change_in_the_admin_reaches_the_root(browser: Browser, root_guard) -> None:
    pump = Control.objects.get(kind="pump", number=1)
    form = {
        "form-TOTAL_FORMS": 1, "form-INITIAL_FORMS": 1, "form-0-id": pump.pk, "form-0-value": 0, "_save": "Save",
        "csrfmiddlewaretoken": browser.client.cookies["csrftoken"].value,
    }
    with root_guard():
        response = browser.client.post(f"/admin/plant/control/?id={pump.pk}", form)
    assert response.status_code == 302, response.content[:2000]
    pump.refresh_from_db()
    assert pump.value == 0


def test_the_admin_keeps_every_control_and_its_range(browser: Browser) -> None:
    pump = Control.objects.get(kind="pump", number=1)
    token = {"csrfmiddlewaretoken": browser.client.cookies["csrftoken"].value}
    row = {"form-TOTAL_FORMS": 1, "form-INITIAL_FORMS": 1, "form-0-id": pump.pk, "form-0-value": 12, "_save": "Save"}
    response = browser.client.post(f"/admin/plant/control/?id={pump.pk}", row | token)
    assert response.status_code == 200
    assert b"A pump is 0 or 1" in response.content
    response = browser.client.post(f"/admin/plant/control/{pump.pk}/change/", {"value": 12} | token)
    assert b"A pump is 0 or 1" in response.content
    assert browser.client.post(f"/admin/plant/control/{pump.pk}/delete/", {"post": "yes"} | token).status_code == 403
    assert browser.client.get("/admin/plant/control/add/").status_code == 403
    assert Control.objects.count() == 14
