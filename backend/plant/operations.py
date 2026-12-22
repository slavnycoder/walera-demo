"""What the operator can do. Each operation is one transaction that touches the root."""

from datetime import datetime, timedelta

from django.db import connection, transaction
from django.db.models import F
from django.utils import timezone

from plant.models import Alarm, Control, Event, Station
from plant.physics import MIN_PUMPS

STATION = 1
SCRAM_TIME = timedelta(seconds=15)
EVENTS_KEPT = 50


class Refused(Exception):
    """The protection system said no; the text is the reason."""


def touch_station() -> Station:
    """First in every transaction: marks the root as changed and locks it.

    Walera sends a transaction to the screen only if it changes the root row.
    """
    Station.objects.filter(pk=STATION).update(tick=F("tick") + 1)
    return Station.objects.get(pk=STATION)


def current_tx_id() -> str:
    """The browser waits until this transaction comes back through Walera."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_current_xact_id()::text")
        return cursor.fetchone()[0]


def log(text: str, at: datetime | None = None) -> None:
    event = Event.objects.create(station_id=STATION, at=at or timezone.now(), text=text)
    Event.objects.filter(pk__lte=event.pk - EVENTS_KEPT).delete()


def drop_rods(station: Station, now: datetime) -> None:
    Control.objects.filter(station=station, kind="rods").update(value=0)
    station.scram_until = now + SCRAM_TIME
    station.save(update_fields=["scram_until"])


def set_rods(number: int, value: int) -> str:
    try:
        with transaction.atomic():
            station = touch_station()
            rods = Control.objects.get(station=station, kind="rods", number=number)
            if value > rods.value:
                check_raise(station)
            rods.value = value
            rods.save(update_fields=["value"])
            log(f"Rods {number} set to {value} %")
            return current_tx_id()
    except Refused as refusal:
        with transaction.atomic():  # the first one was rolled back
            touch_station()
            Alarm.objects.filter(name="Rod blocked").update(is_on=True, until=timezone.now() + timedelta(seconds=3))
            log(f"Rods {number} refused: {refusal}")
        raise


def check_raise(station: Station) -> None:
    if station.scram_until and station.scram_until > timezone.now():
        raise Refused("the reactor is shutting down")
    running = Control.objects.filter(station=station, kind="pump", value=1).count()
    if running < MIN_PUMPS:
        raise Refused(f"fewer than {MIN_PUMPS} pumps are running")


@transaction.atomic
def set_pump(number: int, on: bool) -> str:
    station = touch_station()
    pump = Control.objects.get(station=station, kind="pump", number=number)
    pump.value = int(on)
    pump.save(update_fields=["value"])
    log(f"Pump {number} {'started' if on else 'stopped'}")
    return current_tx_id()


@transaction.atomic
def scram() -> str:
    drop_rods(touch_station(), timezone.now())
    log("Scram by the operator")
    return current_tx_id()


@transaction.atomic
def cut_link() -> str:
    touch_station()
    log("Link to the control room cut")
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT pg_terminate_backend(active_pid) FROM pg_replication_slots"
            " WHERE slot_name LIKE 'walera%' AND database = current_database() AND active_pid IS NOT NULL",
        )
    return current_tx_id()
