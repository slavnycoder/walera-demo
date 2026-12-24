from django.contrib import admin
from django.urls import path

from plant import api

urlpatterns = [
    path("api/session", api.SessionController.as_view()),
    path("api/units/<int:unit>/rods/<int:number>", api.RodsController.as_view()),
    path("api/units/<int:unit>/pumps/<int:number>", api.PumpController.as_view()),
    path("api/units/<int:unit>/scram", api.ScramController.as_view()),
    path("api/units/<int:unit>/core", api.CoreController.as_view()),
    path("api/units/<int:unit>/cut-link", api.CutLinkController.as_view()),
    path("api/demo/delay", api.DelayController.as_view()),
    path("auth/permissions", api.WaleraController.as_view()),  # for Walera; Caddy does not expose it
    path("admin/", admin.site.urls),
]
