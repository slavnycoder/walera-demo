from django.contrib import admin
from django.urls import include, path
from dmr.routing import Router

from plant import api

router = Router(
    "api/",
    [
        path("session", api.SessionController.as_view(), name="session"),
        path("rods/<int:number>", api.RodsController.as_view(), name="rods"),
        path("pumps/<int:number>", api.PumpController.as_view(), name="pump"),
        path("scram", api.ScramController.as_view(), name="scram"),
        path("demo/cut-link", api.CutLinkController.as_view(), name="cut-link"),
        path("demo/delay", api.DelayController.as_view(), name="delay"),
    ],
)

urlpatterns = [
    path(router.prefix, include((router.urls, "api"), namespace="api")),
    path("auth/sessions", api.WaleraController.as_view()),  # for Walera; Caddy does not expose it
    path("admin/", admin.site.urls),
]
