import random
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import pytest
from django.core.management import call_command
from django.db import connection, transaction
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from plant import operations, physics
from plant.models import Alarm, Channel, Control, Event, Sample, Sensor, Station
from plant.physics import UNITS
from plant.tick import HANDS_OFF, SECOND, Simulator
from tests.conftest import RootGuard, everything_of


def rods(unit: int = 1) -> list[int]:
    return list(Control.objects.filter(station=unit, kind="rods").order_by("number").values_list("value", flat=True))


def pumps(unit: int = 1) -> tuple[int, ...]:
    return tuple(Control.objects.filter(station=unit, kind="pump").order_by("number").values_list("value", flat=True))


def lamp(name: str) -> bool:
    return Alarm.objects.get(station=1, name=name).is_on


def ticks() -> dict[int, int]:
    return dict(Station.objects.values_list("pk", "tick"))


def last_event(unit: int = 1) -> str:
    return Event.objects.filter(station=unit).latest("pk").text


@pytest.fixture
def simulator(station: Station) -> Simulator:
    return Simulator(1, random.Random(1))


def test_the_migrations_match_the_models(station: Station) -> None:
    call_command("makemigrations", check=True, dry_run=True)


def test_a_tick_moves_the_instruments_with_the_root(simulator: Simulator, root_guard: RootGuard) -> None:
    sensors = Sensor.objects.filter(station=1)
    before = dict(sensors.values_list("code", "value"))
    with root_guard(1):
        simulator.tick()
    after = dict(sensors.values_list("code", "value"))
    assert sum(before[code] != after[code] for code in after) > 40


def test_a_tick_writes_its_root_once(simulator: Simulator) -> None:
    """Or every frame would carry it twice."""
    with CaptureQueriesContext(connection) as queries:
        simulator.tick()
    assert sum(query["sql"].startswith('UPDATE "stations"') for query in queries) == 1


def test_five_ticks_read_every_channel_and_write_one_sample(simulator: Simulator) -> None:
    Channel.objects.update(value=-1)
    last = Sample.objects.latest("pk").pk
    for _ in range(SECOND):
        simulator.tick()
    assert not Channel.objects.filter(station=1, is_rod=False, value=-1).exists()
    assert Sample.objects.filter(station=1, pk__gt=last).count() == 1
    assert Sample.objects.filter(station=1).count() == 300


def test_set_rods(station: Station, root_guard: RootGuard) -> None:
    with root_guard(1):
        tx_id = operations.set_rods(1, 3, 70)
    assert tx_id.isdigit()
    assert rods() == [50, 50, 70, 50, 50, 50, 50, 50]
    assert last_event() == "Rods 3 set to 70 %"


def test_rods_do_not_rise_with_too_few_pumps(simulator: Simulator, root_guard: RootGuard) -> None:
    for number in (1, 2, 3):
        operations.set_pump(1, number, on=False)
    with root_guard(1), pytest.raises(operations.Refused, match="fewer than 3 pumps"):
        operations.set_rods(1, 3, 70)
    assert rods() == [50] * 8
    assert lamp("Rod blocked")
    assert "refused: fewer than 3 pumps" in last_event()
    operations.set_rods(1, 3, 20)  # down is always allowed
    simulator.tick(timezone.now() + timedelta(seconds=4))
    assert not lamp("Rod blocked")


def test_scram_drops_the_rods_and_holds_them(simulator: Simulator, root_guard: RootGuard) -> None:
    with root_guard(1):
        operations.scram(1)
    assert rods() == [0] * 8
    with pytest.raises(operations.Refused, match="shutting down"):
        operations.set_rods(1, 1, 10)
    simulator.tick()
    assert lamp("Scram")
    Station.objects.update(scram_until=timezone.now() - timedelta(seconds=1))
    operations.set_rods(1, 1, 10)


def test_a_lever_waits_for_the_station_and_sees_its_scram(station: Station) -> None:
    def raise_rods() -> None:
        try:
            operations.set_rods(1, 1, 60)
        finally:
            connection.close()  # it is this thread's own

    with ThreadPoolExecutor() as desk:
        with transaction.atomic(), connection.cursor() as cursor:
            operations.touch_station(1)
            lever = desk.submit(raise_rods)
            waiting, deadline = 0, time.monotonic() + 10
            while not waiting and time.monotonic() < deadline:
                cursor.execute(
                    "SELECT count(*) FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))",
                )
                waiting = cursor.fetchone()[0]
            operations.scram(1)
        with pytest.raises(operations.Refused, match="shutting down"):
            lever.result(timeout=10)
    assert waiting
    assert rods() == [0] * 8


def test_pump(station: Station, root_guard: RootGuard) -> None:
    with root_guard(1):
        operations.set_pump(1, 5, on=True)
    assert pumps() == (1, 1, 1, 1, 1, 1)


def test_the_core_key(station: Station, root_guard: RootGuard) -> None:
    for is_open, text in ((True, "Core opened to visitors"), (False, "Core closed to visitors")):
        with root_guard(1):
            operations.set_core(1, is_open)
        station.refresh_from_db()
        assert (station.core_open, last_event()) == (is_open, text)


def test_overpower_scrams_by_itself(simulator: Simulator, root_guard: RootGuard) -> None:
    Control.objects.filter(kind="rods").update(value=100)
    Station.objects.update(power=1.2)
    now = timezone.now()
    simulator.tick(now)
    assert rods() == [100] * 8
    with root_guard(1):
        simulator.tick(now + timedelta(seconds=6))
    assert rods() == [0] * 8
    assert Event.objects.filter(station=1, text__startswith="Automatic scram").exists()


def test_overpower_has_to_last(simulator: Simulator) -> None:
    now = timezone.now()
    for second, power in ((0, 1.2), (3, 1.0), (4, 1.2), (7, 1.2)):
        Station.objects.update(power=power)
        simulator.tick(now + timedelta(seconds=second))
    assert rods() == [50] * 8


def test_the_autopilot_waits_for_the_end_of_a_scram(simulator: Simulator) -> None:
    now = timezone.now()
    Control.objects.filter(kind="rods").update(value=0)
    simulator.tick(now)
    later = now + HANDS_OFF + timedelta(seconds=1)
    Station.objects.update(scram_until=later + timedelta(seconds=1))  # pressed again with the rods down
    for _ in range(SECOND):
        simulator.tick(later)
    assert rods() == [0] * 8


def test_a_lost_pump_does_not_mislead_the_autopilot(simulator: Simulator) -> None:
    pump = Control.objects.filter(station=1, kind="pump")
    pump.filter(number=3).delete()
    pump.filter(number=4).update(value=0)
    now = timezone.now()
    simulator.tick(now)
    for minute in (1, 2):
        for _ in range(SECOND):
            simulator.tick(now + minute * (HANDS_OFF + timedelta(seconds=1)))
    assert dict(pump.values_list("number", "value")) == {1: 1, 2: 1, 4: 1, 5: 0, 6: 1}
    assert Event.objects.filter(station=1, text__startswith="Nobody at the desk").count() == 1


def test_autopilot_returns_to_normal_when_nobody_is_there(simulator: Simulator) -> None:
    now = timezone.now()
    simulator.tick(now)
    Control.objects.filter(station=1, kind="rods", number=1).update(value=62)  # in psql, say
    Control.objects.filter(station=1, kind="pump", number=2).update(value=0)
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


def test_a_hand_at_one_desk_does_not_stop_the_other_autopilot(station: Station) -> None:
    now = timezone.now()
    simulators = [Simulator(unit) for unit in UNITS]
    Control.objects.filter(kind="rods", number=1).update(value=53)
    for simulator in simulators:
        simulator.tick(now)
    operations.set_rods(1, 1, 54)
    for _ in range(SECOND):
        for simulator in simulators:
            simulator.tick(now + HANDS_OFF + timedelta(seconds=1))
    assert (rods(1)[0], rods(2)[0]) == (54, 50)


@pytest.mark.parametrize("unit", UNITS)
def test_an_operation_stays_in_its_unit(station: Station, root_guard: RootGuard, unit: int) -> None:
    neighbour = 3 - unit
    before = everything_of(neighbour)
    for operation in (
        lambda: operations.set_rods(unit, 3, 70),
        lambda: operations.set_pump(unit, 5, on=True),
        lambda: operations.set_core(unit, True),
        lambda: operations.set_core(unit, False),
        lambda: operations.cut_link(unit),
        lambda: operations.scram(unit),
        lambda: pytest.raises(operations.Refused, operations.set_rods, unit, 3, 70),
    ):
        with root_guard(unit):
            operation()
        assert everything_of(neighbour) == before


def test_a_refusal_looks_at_its_own_unit(station: Station) -> None:
    operations.scram(1)
    operations.set_rods(2, 1, 60)
    for number in (1, 2, 3):
        operations.set_pump(2, number, on=False)
    with pytest.raises(operations.Refused, match="fewer than 3 pumps"):
        operations.set_rods(2, 1, 70)


@pytest.mark.parametrize("unit", UNITS)
def test_a_tick_stays_in_its_unit(station: Station, root_guard: RootGuard, unit: int) -> None:
    """Through an automatic scram, the autopilot, the lamps and the samples."""
    neighbour, now = 3 - unit, timezone.now()
    simulator = Simulator(unit, random.Random(1))
    Station.objects.update(power=1.2)
    Control.objects.filter(kind="rods").update(value=100)
    Alarm.objects.filter(name="Test").update(is_on=True, until=now)
    before = everything_of(neighbour)
    for seconds in [0, 6] + [6 + HANDS_OFF.seconds + second / SECOND for second in range(1, 2 * SECOND)]:
        with root_guard(unit):
            simulator.tick(now + timedelta(seconds=seconds))
        assert everything_of(neighbour) == before
    assert rods(unit) == [10] * 8  # scrammed, then two steps of the autopilot


def test_the_journal_and_the_recorder_are_cut_per_unit(station: Station) -> None:
    for _ in range(60):
        operations.set_pump(1, 5, on=True)
    operations.set_pump(2, 5, on=True)
    journals = [Event.objects.filter(station=unit).order_by("pk") for unit in UNITS]
    assert [journal.count() for journal in journals] == [50, 2]
    assert journals[1].first().text == "Shift accepted"

    recorders = [Sample.objects.filter(station=unit).order_by("pk") for unit in UNITS]
    seconds = [recorder[1].pk for recorder in recorders]
    simulators = [Simulator(unit) for unit in UNITS]
    for _ in range(SECOND):
        for simulator in simulators:
            simulator.tick()
    assert [recorder.count() for recorder in recorders] == [300, 300]
    assert [recorder.first().pk for recorder in recorders] == seconds  # only the oldest one went


def test_one_process_runs_both_units(station: Station, monkeypatch: pytest.MonkeyPatch) -> None:
    class Stop(Exception):
        pass

    def stop(_: float) -> None:
        raise Stop

    monkeypatch.setattr("plant.management.commands.run_plant.time.sleep", stop)
    before = ticks()
    with pytest.raises(Stop):
        call_command("run_plant")
    assert ticks() == {unit: before[unit] + 1 for unit in UNITS}
    with connection.cursor() as cursor:
        cursor.execute("SELECT count(DISTINCT xmin::text) FROM stations")
        assert cursor.fetchone()[0] == 2  # a transaction with two roots would close both screens


@pytest.mark.parametrize("unit", UNITS)
def test_any_sql_on_controls_touches_its_root(station: Station, unit: int) -> None:
    pump = f"WHERE station_id = {unit} AND kind = 'pump' AND number = 6"
    for sql in (
        f"UPDATE controls SET value = 0 {pump}",
        f"DELETE FROM controls {pump}",
        f"INSERT INTO controls (station_id, kind, number, value) VALUES ({unit}, 'pump', 6, 1)",
    ):
        before = ticks()
        with connection.cursor() as cursor:
            cursor.execute(sql)
        assert ticks() == before | {unit: before[unit] + 1}, sql
