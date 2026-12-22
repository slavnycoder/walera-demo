import random
from datetime import timedelta

import pytest
from django.db import connection
from django.utils import timezone

from plant import operations, physics
from plant.models import Alarm, Channel, Control, Event, Sample, Sensor, Station
from plant.tick import HANDS_OFF, SECOND, Simulator


def rods() -> list[int]:
    return list(Control.objects.filter(kind="rods").order_by("number").values_list("value", flat=True))


def pumps() -> tuple[int, ...]:
    return tuple(Control.objects.filter(kind="pump").order_by("number").values_list("value", flat=True))


def lamp(name: str) -> bool:
    return Alarm.objects.get(name=name).is_on


@pytest.fixture
def simulator(station: Station) -> Simulator:
    return Simulator(random.Random(1))


def test_a_tick_moves_the_instruments_with_the_root(simulator: Simulator, root_guard) -> None:
    before = dict(Sensor.objects.values_list("code", "value"))
    with root_guard():
        simulator.tick()
    after = dict(Sensor.objects.values_list("code", "value"))
    assert sum(before[code] != after[code] for code in after) > 40


def test_five_ticks_read_every_channel_and_write_one_sample(simulator: Simulator) -> None:
    Channel.objects.update(value=-1)
    last = Sample.objects.latest("pk").pk
    for _ in range(SECOND):
        simulator.tick()
    assert not Channel.objects.filter(is_rod=False, value=-1).exists()
    assert Sample.objects.filter(pk__gt=last).count() == 1
    assert Sample.objects.count() == 300


def test_set_rods(station: Station, root_guard) -> None:
    with root_guard():
        tx_id = operations.set_rods(3, 70)
    assert tx_id.isdigit()
    assert rods() == [50, 50, 70, 50, 50, 50, 50, 50]
    assert Event.objects.latest("pk").text == "Rods 3 set to 70 %"


def test_rods_do_not_rise_with_too_few_pumps(simulator: Simulator, root_guard) -> None:
    for number in (1, 2, 3):
        operations.set_pump(number, on=False)
    with root_guard(), pytest.raises(operations.Refused, match="fewer than 3 pumps"):
        operations.set_rods(3, 70)
    assert rods() == [50] * 8
    assert lamp("Rod blocked")
    assert "refused: fewer than 3 pumps" in Event.objects.latest("pk").text
    operations.set_rods(3, 20)  # down is always allowed
    simulator.tick(timezone.now() + timedelta(seconds=4))
    assert not lamp("Rod blocked")


def test_scram_drops_the_rods_and_holds_them(simulator: Simulator, root_guard) -> None:
    with root_guard():
        operations.scram()
    assert rods() == [0] * 8
    with pytest.raises(operations.Refused, match="shutting down"):
        operations.set_rods(1, 10)
    simulator.tick()
    assert lamp("Scram")
    Station.objects.update(scram_until=timezone.now() - timedelta(seconds=1))
    operations.set_rods(1, 10)


def test_pump(station: Station, root_guard) -> None:
    with root_guard():
        operations.set_pump(5, on=True)
    assert pumps() == (1, 1, 1, 1, 1, 1)


def test_overpower_scrams_by_itself(simulator: Simulator, root_guard) -> None:
    Control.objects.filter(kind="rods").update(value=100)
    Station.objects.update(power=1.2)
    now = timezone.now()
    simulator.tick(now)
    assert rods() == [100] * 8
    with root_guard():
        simulator.tick(now + timedelta(seconds=6))
    assert rods() == [0] * 8
    assert Event.objects.filter(text__startswith="Automatic scram").exists()


def test_autopilot_returns_to_normal_when_nobody_is_there(simulator: Simulator) -> None:
    now = timezone.now()
    simulator.tick(now)
    Control.objects.filter(kind="rods", number=1).update(value=62)  # in psql, say
    Control.objects.filter(kind="pump", number=2).update(value=0)
    simulator.tick(now)
    for _ in range(SECOND):
        simulator.tick(now + HANDS_OFF - timedelta(seconds=1))
    assert rods()[0] == 62
    for second in range(4):
        for _ in range(SECOND):
            simulator.tick(now + HANDS_OFF + timedelta(seconds=second + 1))
    assert rods() == [50] * 8
    assert pumps() == physics.NOMINAL_PUMPS
    assert Event.objects.filter(text__startswith="Nobody at the desk").count() == 1


def test_the_journal_stays_short(station: Station) -> None:
    for _ in range(60):
        operations.set_pump(5, on=True)
    assert Event.objects.count() == 50


def test_any_sql_on_controls_touches_the_root(station: Station) -> None:
    pump = "WHERE kind = 'pump' AND number = 6"
    for sql in (
        f"UPDATE controls SET value = 0 {pump}",
        f"DELETE FROM controls {pump}",
        "INSERT INTO controls (station_id, kind, number, value) VALUES (1, 'pump', 6, 1)",
    ):
        with connection.cursor() as cursor:
            cursor.execute(sql)
        before, _ = station.tick, station.refresh_from_db()
        assert station.tick == before + 1, sql
