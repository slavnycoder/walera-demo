"""One step of the station: reads the controls, writes the instruments."""

import random
from datetime import datetime, timedelta

from django.db import transaction
from django.utils import timezone

from plant import physics
from plant.models import Alarm, Channel, Control, Sample, Sensor
from plant.operations import drop_rods, log, touch_station

TICK_SECONDS = 0.2
SECOND = 5  # ticks
SCAN = 5  # a channel is read every fifth tick, like a real scanner does
HISTORY = 300  # samples, one per second
HANDS_OFF = timedelta(seconds=60)
OVERPOWER = timedelta(seconds=5)

Controls = dict[str, list[int]]


class Simulator:
    """Remembers only what a restart may lose."""

    def __init__(self, rng: random.Random | None = None) -> None:
        self.rng = rng or random.Random()
        self.count = 0
        self.seen: Controls | None = None  # the controls after the last tick
        self.touched_at = timezone.now()
        self.over_since: datetime | None = None
        self.autopilot = False

    @transaction.atomic
    def tick(self, now: datetime | None = None) -> None:
        now = now or timezone.now()
        clock = now.timestamp() % 100_000
        self.count += 1
        station = touch_station()
        controls = self.read_controls()
        if controls != self.seen:  # somebody else changed them, wherever that was
            self.touched_at = now
            self.autopilot = False
        if self.count % SECOND == 0 and now - self.touched_at > HANDS_OFF:
            self.steer_to_normal(controls, now)

        scram = station.scram_until is not None and station.scram_until > now
        station.power = physics.short(physics.next_power(station.power, controls["rods"], controls["pump"]))
        if station.power <= physics.SCRAM_POWER:
            self.over_since = None
        elif self.over_since is None:
            self.over_since = now
        elif now - self.over_since > OVERPOWER:
            drop_rods(station, now)
            log("Automatic scram: power above 115 %", now)
            controls["rods"] = [0] * len(controls["rods"])
            scram, self.over_since = True, None
        station.save(update_fields=["power"])

        values = self.write_sensors(station.power, controls["pump"], clock)
        self.write_channels(station.power, clock)
        self.write_alarms(physics.alarms_on(values, controls["pump"], scram), now)
        if self.count % SECOND == 0:
            self.write_sample(values, now)
        self.seen = controls

    def read_controls(self) -> Controls:
        controls: Controls = {"rods": [], "pump": []}
        for kind, value in Control.objects.order_by("kind", "number").values_list("kind", "value"):
            controls[kind].append(value)
        return controls

    def steer_to_normal(self, controls: Controls, now: datetime) -> None:
        """Nobody at the desk: one step a second back to normal, so the wall stays alive."""
        rods = [value + max(-5, min(5, physics.NOMINAL_RODS - value)) for value in controls["rods"]]
        pumps = list(controls["pump"])
        for index, wanted in enumerate(physics.NOMINAL_PUMPS):
            if pumps[index] != wanted:
                pumps[index] = wanted
                break
        if (rods, pumps) == (controls["rods"], controls["pump"]):
            self.autopilot = False
            return
        if not self.autopilot:
            log("Nobody at the desk, autopilot returns to normal", now)
            self.autopilot = True
        for kind, old, new in (("rods", controls["rods"], rods), ("pump", controls["pump"], pumps)):
            for number, (before, after) in enumerate(zip(old, new, strict=True), start=1):
                if before != after:
                    Control.objects.filter(kind=kind, number=number).update(value=after)
            controls[kind] = new

    def write_sensors(self, power: float, pumps: list[int], clock: float) -> dict[str, float]:
        sensors = list(Sensor.objects.all())
        for sensor in sensors:
            sensor.value = physics.sensor_value(physics.SENSORS[sensor.code], power, pumps, clock, self.rng)
        Sensor.objects.bulk_update(sensors, ["value"])
        return {sensor.code: sensor.value for sensor in sensors}

    def write_channels(self, power: float, clock: float) -> None:
        channels = [c for c in Channel.objects.filter(is_rod=False) if (c.x + c.y * 2) % SCAN == self.count % SCAN]
        for channel in channels:
            channel.value = physics.channel_value(channel.x, channel.y, power, clock)
        Channel.objects.bulk_update(channels, ["value"])

    def write_alarms(self, on: set[str], now: datetime) -> None:
        for alarm in Alarm.objects.all():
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
        sample = Sample.objects.create(
            station_id=1, at=now, power=values["P01"], flow=values["F01"], pressure=values["P02"],
        )
        Sample.objects.filter(pk__lte=sample.pk - HISTORY).delete()
