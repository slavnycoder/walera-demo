"""The trigger and the publication for Walera, and the two stations themselves."""

import random
from datetime import timedelta

from django.contrib.auth.hashers import make_password
from django.db import migrations
from django.utils import timezone

from plant import physics

TOUCH_ROOT = """
CREATE FUNCTION touch_station() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE stations SET tick = tick + 1 WHERE id IN (SELECT DISTINCT station_id FROM changed);
    RETURN NULL;
END $$;

-- Walera sends a transaction to the screen only if it changes the root row. The
-- code touches it itself; this is for the admin, psql and anything else. Three
-- triggers: one with a transition table takes a single event.
CREATE TRIGGER controls_insert_touch AFTER INSERT ON controls
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION touch_station();
CREATE TRIGGER controls_update_touch AFTER UPDATE ON controls
    REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION touch_station();
CREATE TRIGGER controls_delete_touch AFTER DELETE ON controls
    REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION touch_station();
"""

PUBLICATION = """
CREATE PUBLICATION wall FOR TABLE stations, sensors, channels, controls, alarms, events, samples
    WITH (publish = 'insert, update, delete');
"""


def build_stations(apps, schema_editor):
    for unit in physics.UNITS:
        build_station(apps, unit)
    users = apps.get_model("auth", "User").objects
    users.create(username="operator", password=make_password("operator"), is_staff=True, is_superuser=True)
    users.create(username="visitor", password=make_password(None))  # signs in by address only


def build_station(apps, unit):
    model = lambda name: apps.get_model("plant", name)
    now = timezone.now()
    rng = random.Random(unit)
    clock = lambda at: physics.unit_clock(at.timestamp(), unit)
    model("Station").objects.create(id=unit, name=f"Unit {unit}")
    model("Sensor").objects.bulk_create(
        model("Sensor")(
            station_id=unit, code=spec.code, name=spec.name, unit=spec.unit, kind=spec.kind,
            min=spec.min, max=spec.max, value=spec.nominal,
        )
        for spec in physics.SENSORS.values()
    )
    model("Channel").objects.bulk_create(
        model("Channel")(station_id=unit, x=x, y=y, is_rod=is_rod, value=physics.channel_value(x, y, 1, clock(now)))
        for x, y, is_rod in physics.CHANNELS
    )
    model("Control").objects.bulk_create(
        [model("Control")(station_id=unit, kind="rods", number=n, value=physics.NOMINAL_RODS) for n in range(1, 9)]
        + [
            model("Control")(station_id=unit, kind="pump", number=n, value=value)
            for n, value in enumerate(physics.NOMINAL_PUMPS, start=1)
        ],
    )
    model("Alarm").objects.bulk_create(
        model("Alarm")(station_id=unit, position=position, name=name, is_critical=name in physics.CRITICAL)
        for position, name in enumerate(physics.ALARMS)
    )
    model("Event").objects.create(station_id=unit, at=now, text="Shift accepted")
    history = []
    for second in range(300, 0, -1):  # the recorders start with five minutes of paper
        at = now - timedelta(seconds=second)
        power, flow, pressure = (
            physics.sensor_value(physics.SENSORS[code], 1, physics.NOMINAL_PUMPS, clock(at), rng)
            for code in ("P01", "F01", "P02")
        )
        history.append(model("Sample")(station_id=unit, at=at, power=power, flow=flow, pressure=pressure))
    model("Sample").objects.bulk_create(history)


class Migration(migrations.Migration):
    dependencies = [("plant", "0001_initial"), ("auth", "0012_alter_user_first_name_max_length")]

    operations = [
        migrations.RunSQL(TOUCH_ROOT),
        migrations.RunSQL(PUBLICATION),
        migrations.RunPython(build_stations, migrations.RunPython.noop),
    ]
