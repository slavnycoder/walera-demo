import time

from django.core.management.base import BaseCommand

from plant.tick import TICK_SECONDS, Simulator


class Command(BaseCommand):
    help = "Runs the station. If the database goes away it exits, and Docker starts it again."

    def handle(self, *args: object, **options: object) -> None:
        simulator = Simulator()
        while True:
            started = time.monotonic()
            simulator.tick()
            time.sleep(max(0.0, TICK_SECONDS - (time.monotonic() - started)))
