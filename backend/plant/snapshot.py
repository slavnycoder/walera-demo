"""Who may see what. Walera gets the columns, the browser the rows."""

from typing import Any

from django.db import connection, transaction

from plant.models import Alarm, Channel, Control, Event, Sample, Sensor, Station
from plant.physics import UNITS

SCREEN = {model._meta.db_table: model for model in (Station, Sensor, Channel, Control, Alarm, Event, Sample)}
CHANNELS = {"stations:all": None} | {f"stations:{unit}": unit for unit in UNITS}

Columns = dict[str, list[str]]
Rows = dict[str, list[dict[str, Any]]]


def open_screen(channel: str, is_staff: bool, with_rows: bool) -> tuple[Columns, Rows | None] | None:
    """The grant and its rows as of one moment, or None if there is no such screen.

    The rows are read by the columns of the grant, so the two cannot differ.
    """
    if channel not in CHANNELS:
        return None
    unit = CHANNELS[channel]
    with transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        columns = allowed_columns(unit, is_staff)
        return columns, read_rows(unit, columns) if with_rows else None


def allowed_columns(unit: int | None, is_staff: bool) -> Columns:
    if unit is None:  # the overview; the list of units is no secret
        return {"stations": ["id", "name", "power", "scram_until"]}
    columns = {table: [field.attname for field in model._meta.fields] for table, model in SCREEN.items()}
    if not is_staff:
        del columns["controls"]
        if not Station.objects.get(pk=unit).core_open:
            columns["channels"].remove("value")
    return columns


def read_rows(unit: int | None, columns: Columns) -> Rows:
    rows = {}
    for table, names in columns.items():
        found = SCREEN[table].objects.order_by("pk")
        if unit is not None:
            found = found.filter(**{"pk" if table == "stations" else "station": unit})
        rows[table] = list(found.values(*names))
    return rows
