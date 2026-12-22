from collections.abc import Callable
from contextlib import AbstractContextManager, contextmanager

import pytest
from django.db import connection

from plant.models import Alarm, Channel, Control, Event, Sample, Sensor, Station

CHILDREN = (Sensor, Channel, Control, Alarm, Event, Sample)
RootGuard = Callable[[int], AbstractContextManager[None]]


@pytest.fixture
def station(django_db_serialized_rollback: None, transactional_db: None) -> Station:
    """Unit 1. Both stations are as the migration builds them, restored after each test."""
    return Station.objects.get(pk=1)


def everything_of(unit: int) -> list[list[tuple]]:
    """Every row of one station, to see that nobody else changes it."""
    rows = [Station.objects.filter(pk=unit)] + [model.objects.filter(station=unit) for model in CHILDREN]
    return [list(found.order_by("pk").values_list()) for found in rows]


def writers(table: str, station_column: str = "station_id") -> set[tuple[int, str]]:
    """Which transactions wrote the rows of which station."""
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT DISTINCT {station_column}, xmin::text FROM {table}")
        return set(cursor.fetchall())


@pytest.fixture
def root_guard() -> RootGuard:
    """Fails unless one transaction changed child rows of this station, its root, and no other root.

    PostgreSQL keeps in `xmin` the transaction that wrote a row version. Works
    for blocks with one such transaction; deleted rows leave no trace.
    """

    def written() -> tuple[set, set]:
        children = set().union(*(writers(model._meta.db_table) for model in CHILDREN))
        return children, writers("stations", "id")

    @contextmanager
    def guard(unit: int):
        children_before, roots_before = written()
        yield
        children, roots = written()
        children, roots = children - children_before, roots - roots_before
        assert len(roots) == 1, f"one root must change, these did: {roots}"
        assert children == roots, "child rows changed without their root"
        assert {station for station, _ in roots} == {unit}, "the wrong station"

    return guard
