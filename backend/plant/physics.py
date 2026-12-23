"""A toy power station. Pure functions: no database, no clock."""

import math
import random
from collections.abc import Collection
from dataclasses import dataclass

UNITS = (1, 2)
NOMINAL_RODS = 50
NOMINAL_PUMPS = (1, 1, 1, 1, 0, 1)  # pump 5 is the spare
MIN_PUMPS = 3
SCRAM_POWER = 1.15
SIZE = 23  # the core is a disc in a grid of 23 by 23
RADIUS = 11.3


@dataclass(frozen=True)
class SensorSpec:
    code: str
    name: str
    unit: str
    kind: str
    min: float
    max: float
    nominal: float
    follows: str = ""  # "power", "flow" or nothing
    gain: float = 1.0


DIALS = (
    SensorSpec("P01", "Thermal power", "MW", "dial", 0, 4000, 3100, "power"),
    SensorSpec("N01", "Neutron flux", "%", "dial", 0, 120, 92, "power"),
    SensorSpec("F01", "Core flow", "t/h ×1000", "dial", 0, 60, 46, "flow"),
    SensorSpec("T01", "Outlet temp.", "°C", "dial", 0, 400, 284, "power", 0.5),
    SensorSpec("P02", "Drum pressure", "bar", "dial", 0, 100, 69, "power", 0.6),
    SensorSpec("L01", "Drum level", "mm", "dial", -400, 400, 40),
    SensorSpec("S01", "Turbine 1", "rpm", "dial", 0, 4000, 3000, "power", 0.15),
    SensorSpec("S02", "Turbine 2", "rpm", "dial", 0, 4000, 2996, "power", 0.15),
    SensorSpec("G01", "Generator 1", "MW", "dial", 0, 600, 494, "power"),
    SensorSpec("G02", "Generator 2", "MW", "dial", 0, 600, 488, "power"),
    SensorSpec("C01", "Condenser", "kPa", "dial", 0, 12, 4.8),
    SensorSpec("F02", "Feedwater", "t/h ×1000", "dial", 0, 7, 5.3, "power"),
)
EDGES = tuple(
    SensorSpec(f"T{101 + i}", f"T{101 + i}", "", "edge", 0, 100, round(48 + 26 * math.sin(i * 1.7), 1), "power", 0.5)
    for i in range(36)
)
SENSORS = {spec.code: spec for spec in DIALS + EDGES}

CHANNELS = tuple(
    (x, y, (x * 2 + y * 3) % 7 == 0)
    for y in range(SIZE)
    for x in range(SIZE)
    if math.hypot(x - 11, y - 11) <= RADIUS
)

# Lamps in the order of the panel. The browser lights "Link lost" itself.
ALARMS = (
    "Low flow", "High pressure", "Rod blocked", "Pump off", "Turbine trip", "Level low",
    "Flux high", "Vacuum low", "Feed low", "Link lost", "Xenon", "Scram",
    "Bus 1", "Bus 2", "Diesel start", "Seal leak", "Vibration 1", "Vibration 2",
    "Oil temp.", "Grid freq.", "Door 4", "Fire panel", "Air filter", "Test",
)
CRITICAL = frozenset({"Rod blocked", "Link lost", "Scram"})
SERVICE = ALARMS[12:]  # come on now and then


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def short(value: float) -> float:
    """Three significant digits: frames get smaller, a needle does not show more."""
    return float(f"{value:.3g}")


def unit_clock(timestamp: float, unit: int) -> float:
    """The units live by one physics, but their waves are out of step."""
    return timestamp % 100_000 + unit * 1000


def next_power(power: float, rods: Collection[int], pumps: Collection[int], clock: float) -> float:
    lift = sum(rods) / len(rods) / NOMINAL_RODS
    swell = 1 + 0.015 * math.sin(clock / 6)
    target = clamp(lift * (0.55 + 0.09 * sum(pumps)) * swell, 0.05, 1.3)
    speed = 0.05 if target > power else 0.1  # it falls faster than it rises
    # Finer than short(): the next step starts here, and with three digits small steps would be lost.
    return round(power + (target - power) * speed, 4)


def sensor_value(spec: SensorSpec, power: float, pumps: Collection[int], clock: float, rng: random.Random) -> float:
    level = {"power": power, "flow": sum(pumps) / sum(NOMINAL_PUMPS)}.get(spec.follows, 1.0)
    phase = sum(map(ord, spec.code))
    noise = 0.012 * math.sin(clock / (2 + phase % 5) + phase) + 0.006 * rng.uniform(-1, 1)
    value = spec.nominal * (1 + (level - 1) * spec.gain) + (spec.max - spec.min) * noise
    return short(clamp(value, spec.min, spec.max))


def channel_value(x: int, y: int, power: float, clock: float) -> float:
    """Hotter in the middle, with a slow wave across the core."""
    distance = math.hypot(x - 11, y - 11) / RADIUS
    wave = 0.07 * math.sin(clock * 0.4 + x * 0.6 - y * 0.4) + 0.05 * math.sin(clock * 0.7 + x * 1.9 + y * 2.3)
    return short(clamp(power * (0.92 - 0.55 * distance**2) + wave * power, 0, 1))


def alarms_on(values: dict[str, float], pumps: Collection[int], scram: bool) -> set[str]:
    """The lamps that follow the state of the station."""
    conditions = {
        "Low flow": sum(pumps) < MIN_PUMPS,
        "High pressure": values["P02"] > 76,
        "Pump off": sum(pumps) < sum(NOMINAL_PUMPS),
        "Turbine trip": values["S01"] < 2700,
        "Level low": values["L01"] < 20,
        "Flux high": values["N01"] > 101,
        "Vacuum low": values["C01"] > 5,
        "Feed low": values["F02"] < 3,
        "Scram": scram,
    }
    return {name for name, on in conditions.items() if on}
