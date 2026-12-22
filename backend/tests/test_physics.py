import random

from plant import physics

NOMINAL = [physics.NOMINAL_RODS] * 8
PUMPS = physics.NOMINAL_PUMPS


def settle(power: float, rods: list[int], pumps: tuple[int, ...], ticks: int = 300) -> float:
    for _ in range(ticks):
        power = physics.next_power(power, rods, pumps)
    return power


def test_power_follows_rods_and_pumps() -> None:
    assert abs(settle(0.5, NOMINAL, PUMPS) - 1) < 0.01
    assert settle(1, [100] * 8, (1,) * 6) > physics.SCRAM_POWER
    assert settle(1, [0] * 8, PUMPS) < 0.06
    assert settle(1, NOMINAL, (1, 1, 0, 0, 0, 0)) < 0.8


def test_instruments_stay_on_their_scales() -> None:
    rng = random.Random(1)
    for power in (0.05, 1, 1.3):
        for clock in range(200):
            for spec in physics.SENSORS.values():
                assert spec.min <= physics.sensor_value(spec, power, (1,) * 6, clock, rng) <= spec.max
            assert all(0 <= physics.channel_value(x, y, power, clock) <= 1 for x, y, _ in physics.CHANNELS)


def test_the_core_is_hotter_in_the_middle() -> None:
    average = lambda x, y: sum(physics.channel_value(x, y, 1, t) for t in range(100)) / 100
    assert average(11, 11) > average(11, 4) > average(11, 0)


def test_no_lamp_burns_at_nominal_and_the_right_ones_do_otherwise() -> None:
    rng = random.Random(1)

    def lamps(power: float, pumps: tuple[int, ...], clock: float, scram: bool = False) -> set[str]:
        values = {c: physics.sensor_value(s, power, pumps, clock, rng) for c, s in physics.SENSORS.items()}
        return physics.alarms_on(values, pumps, scram)

    assert set().union(*(lamps(1, PUMPS, t) for t in range(300))) <= {"Level low", "Vacuum low"}
    assert lamps(1, (1, 1, 0, 0, 0, 0), 0) >= {"Low flow", "Pump off"}
    assert "Flux high" in lamps(1.2, (1,) * 6, 0)
    assert "Scram" in lamps(0.1, PUMPS, 0, scram=True)
