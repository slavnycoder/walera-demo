"""What the screen may see. Walera gets the columns, the browser the rows."""

from typing import Any

from django.db import connection, transaction

from plant.models import Alarm, Channel, Control, Event, Sample, Sensor, Station

SCREEN = (Station, Sensor, Channel, Control, Alarm, Event, Sample)
COLUMNS = {model._meta.db_table: [field.attname for field in model._meta.fields] for model in SCREEN}


def take_snapshot() -> dict[str, list[dict[str, Any]]]:
    """All rows of the screen as of one moment."""
    with transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        return {
            model._meta.db_table: list(model.objects.order_by("pk").values(*COLUMNS[model._meta.db_table]))
            for model in SCREEN
        }
