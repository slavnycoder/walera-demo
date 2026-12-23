"""What the operator can do. Each operation is one transaction in one unit and touches its root."""

from datetime import datetime, timedelta

from django.db import connection, transaction
from django.db.models import F, Model
from django.utils import timezone

from plant.models import Alarm, Control, Event, Station
from plant.physics import MIN_PUMPS

SCRAM_TIME = timedelta(seconds=15)
EVENTS_KEPT = 50


class Refused(Exception):
    """The protection system said no; the text is the reason."""


def lock_station(unit: int) -> Station:
    """First in every transaction, so that they queue here and never end in a deadlock."""
    return Station.objects.select_for_update(no_key=True).get(pk=unit)


def touch_station(unit: int) -> Station:
    """Marks the root as changed, which locks it too.

    Walera sends a transaction to the screen only if it changes the root row.
    """
    Station.objects.filter(pk=unit).update(tick=F("tick") + 1)
    return Station.objects.get(pk=unit)


def current_tx_id() -> str:
    """The browser waits until this transaction comes back through Walera."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_current_xact_id()::text")
        return cursor.fetchone()[0]


def log(unit: int, text: str, at: datetime | None = None) -> None:
    Event.objects.create(station_id=unit, at=at or timezone.now(), text=text)
    prune(Event, unit, EVENTS_KEPT)


def prune(model: type[Model], unit: int, kept: int) -> None:
    """The units share the keys of a table, so it counts rows and not keys."""
    old = model.objects.filter(station=unit).order_by("-pk")[kept:]
    model.objects.filter(pk__in=old.values("pk")).delete()


def drop_rods(station: Station, now: datetime) -> None:
    Control.objects.filter(station=station, kind="rods").update(value=0)
    station.scram_until = now + SCRAM_TIME  # the caller saves it


def set_rods(unit: int, number: int, value: int) -> str:
    try:
        with transaction.atomic():
            station = touch_station(unit)
            rods = Control.objects.get(station=station, kind="rods", number=number)
            if value > rods.value:
                check_raise(station)
            rods.value = value
            rods.save(update_fields=["value"])
            log(unit, f"Rods {number} set to {value} %")
            return current_tx_id()
    except Refused as refusal:
        with transaction.atomic():  # the first one was rolled back
            station = touch_station(unit)
            lamp = Alarm.objects.filter(station=station, name="Rod blocked")
            lamp.update(is_on=True, until=timezone.now() + timedelta(seconds=3))
            log(unit, f"Rods {number} refused: {refusal}")
        raise


def check_raise(station: Station) -> None:
    if station.scram_until and station.scram_until > timezone.now():
        raise Refused("the reactor is shutting down")
    running = Control.objects.filter(station=station, kind="pump", value=1).count()
    if running < MIN_PUMPS:
        raise Refused(f"fewer than {MIN_PUMPS} pumps are running")


@transaction.atomic
def set_pump(unit: int, number: int, on: bool) -> str:
    station = touch_station(unit)
    pump = Control.objects.get(station=station, kind="pump", number=number)
    pump.value = int(on)
    pump.save(update_fields=["value"])
    log(unit, f"Pump {number} {'started' if on else 'stopped'}")
    return current_tx_id()


@transaction.atomic
def scram(unit: int) -> str:
    station = touch_station(unit)
    drop_rods(station, timezone.now())
    station.save(update_fields=["scram_until"])
    log(unit, "Scram by the operator")
    return current_tx_id()


@transaction.atomic
def set_core(unit: int, is_open: bool) -> str:
    """The key of the core: Walera asks for the visitors' columns again within a few seconds."""
    station = touch_station(unit)
    station.core_open = is_open
    station.save(update_fields=["core_open"])
    log(unit, f"Core {'opened' if is_open else 'closed'} to visitors")
    return current_tx_id()


@transaction.atomic
def cut_link(unit: int) -> str:
    """Walera has one connection, so both control rooms lose the link."""
    touch_station(unit)
    log(unit, "Link to the control room cut")
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT pg_terminate_backend(active_pid) FROM pg_replication_slots"
            " WHERE slot_name LIKE 'walera%' AND database = current_database() AND active_pid IS NOT NULL",
        )
    return current_tx_id()
