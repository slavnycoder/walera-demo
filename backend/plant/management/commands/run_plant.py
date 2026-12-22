import time

from django.core.management.base import BaseCommand

from plant.physics import UNITS
from plant.tick import TICK_SECONDS, Simulator


class Command(BaseCommand):
    help = "Runs both stations. If the database goes away it exits, and Docker starts it again."

    def handle(self, *args: object, **options: object) -> None:
        simulators = [Simulator(unit) for unit in UNITS]
        while True:
            started = time.monotonic()
            for simulator in simulators:
                simulator.tick()
            time.sleep(max(0.0, TICK_SECONDS - (time.monotonic() - started)))
