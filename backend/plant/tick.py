"""One step of a station: reads the controls, writes the instruments."""

import random
from collections.abc import Collection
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

Controls = dict[str, dict[int, int]]  # {kind: {number: value}}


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

        rods, pumps = controls["rods"].values(), controls["pump"].values()
        station.power = physics.next_power(station.power, rods, pumps, clock)
        if station.power <= physics.SCRAM_POWER:
            self.over_since = None
        elif self.over_since is None:
            self.over_since = now
        elif now - self.over_since > OVERPOWER:
            drop_rods(station, now)
            log(self.unit, "Automatic scram: power above 115 %", now)
            controls["rods"] = dict.fromkeys(controls["rods"], 0)
            scram, self.over_since = True, None
        station.tick = F("tick") + 1  # the trigger may have raised it meanwhile
        station.save(update_fields=["tick", "power", "scram_until"])  # once, or each frame has the row twice

        values = self.write_sensors(station.power, pumps, clock)
        self.write_channels(station.power, clock)
        self.write_alarms(physics.alarms_on(values, pumps, scram), now)
        if self.count % SECOND == 0:
            self.write_sample(values, now)
        self.seen = controls

    def read_controls(self) -> Controls:
        controls: Controls = {"rods": {}, "pump": {}}
        rows = Control.objects.filter(station=self.unit)
        for kind, number, value in rows.values_list("kind", "number", "value"):
            controls[kind][number] = value
        return controls

    def steer_to_normal(self, controls: Controls, now: datetime) -> None:
        """Nobody at the desk: one step a second back to normal, so the wall stays alive."""
        rods = {n: value + max(-5, min(5, physics.NOMINAL_RODS - value)) for n, value in controls["rods"].items()}
        pumps = dict(controls["pump"])
        for number, wanted in enumerate(physics.NOMINAL_PUMPS, start=1):
            if pumps.get(number, wanted) != wanted:  # psql may have deleted one
                pumps[number] = wanted
                break
        if (rods, pumps) == (controls["rods"], controls["pump"]):
            self.autopilot = False
            return
        if not self.autopilot:
            log(self.unit, "Nobody at the desk, autopilot returns to normal", now)
            self.autopilot = True
        for kind, old, new in (("rods", controls["rods"], rods), ("pump", controls["pump"], pumps)):
            for number, after in new.items():
                if old[number] != after:
                    Control.objects.filter(station=self.unit, kind=kind, number=number).update(value=after)
            controls[kind] = new

    def write_sensors(self, power: float, pumps: Collection[int], clock: float) -> dict[str, float]:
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
