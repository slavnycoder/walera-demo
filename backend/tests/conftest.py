from collections.abc import Callable, Iterator
from contextlib import contextmanager

import pytest
from django.db import connection

from plant import operations
from plant.models import Alarm, Channel, Control, Event, Sample, Sensor, Station

CHILDREN = (Sensor, Channel, Control, Alarm, Event, Sample)


@pytest.fixture
def station(django_db_serialized_rollback: None, transactional_db: None) -> Station:
    """The station as the migration builds it, restored after each test."""
    return Station.objects.get(pk=operations.STATION)


def last_changed_by(table: str) -> set[str]:
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT DISTINCT xmin::text FROM {table}")
        return {xmin for (xmin,) in cursor.fetchall()}


@pytest.fixture
def root_guard() -> Callable[[], Iterator[None]]:
    """Fails if a transaction changed child rows without the root row.

    PostgreSQL keeps in `xmin` the transaction that wrote a row version. Works
    for blocks with one such transaction; deleted rows leave no trace.
    """

    @contextmanager
    def guard() -> Iterator[None]:
        before = {model: last_changed_by(model._meta.db_table) for model in CHILDREN}
        yield
        written = set().union(*(last_changed_by(m._meta.db_table) - before[m] for m in CHILDREN))
        assert written, "nothing was changed"
        assert written == last_changed_by("stations"), "child rows changed without their root"

    return guard
