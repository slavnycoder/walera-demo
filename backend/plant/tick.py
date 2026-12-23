"""One step of a station: reads the controls, writes the instruments."""

import random
from datetime import datetime, timedelta

from django.db import transaction
from django.db.models import F
from django.utils import timezone

from plant import physics
from plant.models import Alarm, Channel, Control, Sample, Sensor
from plant.operations import drop_rods, lock_station, log, prune

TICK_SECONDS = 0.2
SECOND = 5  # ticks
SCAN = 5  # a channel is read every fifth tick, like a real scanner does
SAMPLES_KEPT = 300  # one per second
HANDS_OFF = timedelta(seconds=60)
OVERPOWER = timedelta(seconds=5)

Controls = dict[str, list[int]]


class Simulator:
    """Runs one station. Remembers only what a restart may lose."""

    def __init__(self, unit: int, rng: random.Random | None = None) -> None:
        self.unit = unit
        self.rng = rng or random.Random()
        self.count = 0
        self.seen: Controls | None = None  # the controls after the last tick
        self.touched_at = timezone.now()
        self.over_since: datetime | None = None
        self.autopilot = False

    @transaction.atomic
    def tick(self, now: datetime | None = None) -> None:
        now = now or timezone.now()
        clock = physics.unit_clock(now.timestamp(), self.unit)
        self.count += 1
        station = lock_station(self.unit)
        controls = self.read_controls()
        if controls != self.seen:  # somebody else changed them, wherever that was
            self.touched_at = now
            self.autopilot = False
        scram = station.scram_until is not None and station.scram_until > now
        if self.count % SECOND == 0 and now - self.touched_at > HANDS_OFF and not scram:
            self.steer_to_normal(controls, now)

        station.power = physics.next_power(station.power, controls["rods"], controls["pump"], clock)
        if station.power <= physics.SCRAM_POWER:
            self.over_since = None
        elif self.over_since is None:
            self.over_since = now
        elif now - self.over_since > OVERPOWER:
            drop_rods(station, now)
            log(self.unit, "Automatic scram: power above 115 %", now)
            controls["rods"] = [0] * len(controls["rods"])
            scram, self.over_since = True, None
        station.tick = F("tick") + 1  # the trigger may have raised it meanwhile
        station.save(update_fields=["tick", "power", "scram_until"])  # once, or each frame has the row twice

        values = self.write_sensors(station.power, controls["pump"], clock)
        self.write_channels(station.power, clock)
        self.write_alarms(physics.alarms_on(values, controls["pump"], scram), now)
        if self.count % SECOND == 0:
            self.write_sample(values, now)
        self.seen = controls

    def read_controls(self) -> Controls:
        controls: Controls = {"rods": [], "pump": []}
        rows = Control.objects.filter(station=self.unit).order_by("kind", "number")
        for kind, value in rows.values_list("kind", "value"):
            controls[kind].append(value)
        return controls

    def steer_to_normal(self, controls: Controls, now: datetime) -> None:
        """Nobody at the desk: one step a second back to normal, so the wall stays alive."""
        rods = [value + max(-5, min(5, physics.NOMINAL_RODS - value)) for value in controls["rods"]]
        pumps = list(controls["pump"])
        for index, (value, wanted) in enumerate(zip(pumps, physics.NOMINAL_PUMPS)):  # psql may have deleted one
            if value != wanted:
                pumps[index] = wanted
                break
        if (rods, pumps) == (controls["rods"], controls["pump"]):
            self.autopilot = False
            return
        if not self.autopilot:
            log(self.unit, "Nobody at the desk, autopilot returns to normal", now)
            self.autopilot = True
        for kind, old, new in (("rods", controls["rods"], rods), ("pump", controls["pump"], pumps)):
            for number, (before, after) in enumerate(zip(old, new, strict=True), start=1):
                if before != after:
                    Control.objects.filter(station=self.unit, kind=kind, number=number).update(value=after)
            controls[kind] = new

    def write_sensors(self, power: float, pumps: list[int], clock: float) -> dict[str, float]:
        sensors = list(Sensor.objects.filter(station=self.unit))
        for sensor in sensors:
            sensor.value = physics.sensor_value(physics.SENSORS[sensor.code], power, pumps, clock, self.rng)
        Sensor.objects.bulk_update(sensors, ["value"])
        return {sensor.code: sensor.value for sensor in sensors}

    def write_channels(self, power: float, clock: float) -> None:
        cells = Channel.objects.filter(station=self.unit, is_rod=False)
        channels = [c for c in cells if (c.x + c.y * 2) % SCAN == self.count % SCAN]
        for channel in channels:
            channel.value = physics.channel_value(channel.x, channel.y, power, clock)
        Channel.objects.bulk_update(channels, ["value"])

    def write_alarms(self, on: set[str], now: datetime) -> None:
        for alarm in Alarm.objects.filter(station=self.unit):
            before = alarm.is_on, alarm.until
            if alarm.until is not None:
                if alarm.until <= now:
                    alarm.is_on, alarm.until = False, None
            elif alarm.name in physics.SERVICE:
                if self.rng.random() < 0.001:
                    alarm.is_on, alarm.until = True, now + timedelta(seconds=4)
            elif alarm.name not in {"Rod blocked", "Link lost"}:
                alarm.is_on = alarm.name in on
            if (alarm.is_on, alarm.until) != before:
                alarm.save(update_fields=["is_on", "until"])

    def write_sample(self, values: dict[str, float], now: datetime) -> None:
        Sample.objects.create(
            station_id=self.unit, at=now, power=values["P01"], flow=values["F01"], pressure=values["P02"],
        )
        prune(Sample, self.unit, SAMPLES_KEPT)
