from django.db import models


class Station(models.Model):
    """The root: the screen subscribes to this row, and every change touches it."""

    name = models.TextField()
    tick = models.BigIntegerField(default=0)
    power = models.FloatField(default=1)  # 1 is nominal
    scram_until = models.DateTimeField(null=True, blank=True)
    core_open = models.BooleanField(default=False)  # may visitors see the core

    class Meta:
        db_table = "stations"

    def __str__(self) -> str:
        return self.name


class Child(models.Model):
    station = models.ForeignKey(Station, models.CASCADE)

    class Meta:
        abstract = True


class Sensor(Child):
    code = models.TextField()
    name = models.TextField()
    unit = models.TextField(blank=True)
    kind = models.TextField(choices=[("dial", "Dial"), ("edge", "Edge meter")])
    min = models.FloatField()
    max = models.FloatField()
    value = models.FloatField()

    class Meta:
        db_table = "sensors"
        constraints = [models.UniqueConstraint(fields=["station", "code"], name="one_sensor")]


class Channel(Child):
    x = models.SmallIntegerField()
    y = models.SmallIntegerField()
    is_rod = models.BooleanField()
    value = models.FloatField()  # 0 to 1

    class Meta:
        db_table = "channels"


class Control(Child):
    kind = models.TextField(choices=[("rods", "Control rods, 0 to 100 % raised"), ("pump", "Pump, 0 or 1")])
    number = models.SmallIntegerField()
    value = models.SmallIntegerField()

    class Meta:
        db_table = "controls"
        constraints = [
            models.UniqueConstraint(fields=["station", "kind", "number"], name="one_control"),
            models.CheckConstraint(
                condition=models.Q(kind="rods", value__range=(0, 100)) | models.Q(kind="pump", value__in=(0, 1)),
                name="control_value",
            ),
        ]

    def __str__(self) -> str:
        return f"{self.kind} {self.number}"


class Alarm(Child):
    position = models.SmallIntegerField()
    name = models.TextField()
    is_critical = models.BooleanField(default=False)
    is_on = models.BooleanField(default=False)
    until = models.DateTimeField(null=True, blank=True)  # set for lamps that go out by themselves

    class Meta:
        db_table = "alarms"


class Event(Child):
    at = models.DateTimeField()
    text = models.TextField()

    class Meta:
        db_table = "events"


class Sample(Child):
    at = models.DateTimeField()
    power = models.FloatField()
    flow = models.FloatField()
    pressure = models.FloatField()

    class Meta:
        db_table = "samples"
