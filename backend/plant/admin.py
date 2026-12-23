from django import forms
from django.contrib import admin

from plant.models import Control
from plant.operations import lock_station


class ControlForm(forms.ModelForm):
    # The page remembers what it showed: an old one must not put back what others have moved since.
    value = forms.IntegerField(show_hidden_initial=True)

    class Meta:
        model = Control
        fields = ["value"]

    def clean_value(self) -> int:
        # Django skips the table's check constraint here: `kind` is not in the form.
        value, is_pump = self.cleaned_data["value"], self.instance.kind == "pump"
        if not 0 <= value <= (1 if is_pump else 100):
            raise forms.ValidationError("A pump is 0 or 1." if is_pump else "Rods are 0 to 100 % raised.")
        return value


@admin.register(Control)
class ControlAdmin(admin.ModelAdmin):
    """A change here reaches the wall like any other: the trigger touches the root."""

    form = ControlForm
    list_display = ("__str__", "station", "kind", "value")
    list_editable = ("value",)
    ordering = ("station", "kind", "number")

    def get_changelist_form(self, request, **kwargs):
        return ControlForm

    def save_model(self, request, obj, form, change) -> None:
        lock_station(obj.station_id)  # the trigger would do it only after the row
        super().save_model(request, obj, form, change)

    # A desk has eight rod handles and six pumps; a station does not run without them.
    def has_add_permission(self, request) -> bool:
        return False

    def has_delete_permission(self, request, obj=None) -> bool:
        return False
