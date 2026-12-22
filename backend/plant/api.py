"""Every POST of the station, on django-modern-rest."""

import time
from http import HTTPStatus
from typing import Annotated, Any

import msgspec
from django.contrib.auth import login
from django.contrib.auth.models import User
from django.middleware.csrf import get_token
from dmr import APIError, Body, Controller, Path, ResponseSpec, modify
from dmr.errors import ErrorType
from dmr.plugins.msgspec import MsgspecSerializer
from dmr.security import AuthenticatedHttpRequest
from dmr.security.django_session import DjangoSessionSyncAuth

from plant import operations
from plant.snapshot import COLUMNS, take_snapshot

CHANNEL = f"stations:{operations.STATION}"
DELAY_SECONDS = 2


def error(status: HTTPStatus) -> ResponseSpec:
    return ResponseSpec(Controller.error_model, status_code=status)


# --- Walera ---


class WaleraRequest(msgspec.Struct):
    channel: str
    snapshot: bool


class WaleraGrant(msgspec.Struct, omit_defaults=True):
    user_id: str
    tables: dict[str, list[str]]
    initial_data: dict[str, list[dict[str, Any]]] | None = None


class WaleraController(Controller[MsgspecSerializer]):
    """Walera asks here who may open a stream, and for the state of the screen.

    No DjangoSessionSyncAuth: it demands a CSRF token, which Walera does not
    have. Walera forwards the browser's session cookie.
    """

    @modify(
        status_code=HTTPStatus.OK,  # a POST answers 201 by default, which Walera refuses
        extra_responses=[error(HTTPStatus.UNAUTHORIZED), error(HTTPStatus.FORBIDDEN)],
    )
    def post(self, parsed_body: Body[WaleraRequest]) -> WaleraGrant:
        user = self.request.user
        if not user.is_authenticated:
            raise self.refusal("no session", HTTPStatus.UNAUTHORIZED)
        if parsed_body.channel != CHANNEL:
            raise self.refusal("no such screen", HTTPStatus.FORBIDDEN)
        return WaleraGrant(
            user_id=str(user.pk),
            tables=COLUMNS,
            initial_data=take_snapshot() if parsed_body.snapshot else None,
        )

    def refusal(self, text: str, status: HTTPStatus) -> APIError:
        return APIError(self.format_error(text, error_type=ErrorType.security), status_code=status)


# --- The browser ---


class Session(msgspec.Struct):
    user: str
    delay: bool


class Done(msgspec.Struct):
    tx_id: str


class RodsBody(msgspec.Struct):
    value: Annotated[int, msgspec.Meta(ge=0, le=100)]


class RodsPath(msgspec.Struct):
    number: Annotated[int, msgspec.Meta(ge=1, le=8)]


class PumpPath(msgspec.Struct):
    number: Annotated[int, msgspec.Meta(ge=1, le=6)]


class SwitchBody(msgspec.Struct):
    on: bool


class SessionController(Controller[MsgspecSerializer]):
    @modify(status_code=HTTPStatus.OK)
    def post(self) -> Session:
        """Signs the visitor in as the operator: a demo asks for no password."""
        if not self.request.user.is_authenticated:
            login(self.request, User.objects.get(username="operator"))
        get_token(self.request)  # sets the CSRF cookie
        return Session(user="operator", delay=self.request.session.get("delay", False))


class OperatorController(Controller[MsgspecSerializer]):
    request: AuthenticatedHttpRequest[User]
    auth = (DjangoSessionSyncAuth(),)

    def pause(self) -> None:
        """"API delay" of the desk. Before the transaction: inside, it would stop the station."""
        if self.request.session.get("delay"):
            time.sleep(DELAY_SECONDS)


class RodsController(OperatorController):
    @modify(status_code=HTTPStatus.OK, extra_responses=[error(HTTPStatus.CONFLICT)])
    def post(self, parsed_path: Path[RodsPath], parsed_body: Body[RodsBody]) -> Done:
        self.pause()
        try:
            return Done(operations.set_rods(parsed_path.number, parsed_body.value))
        except operations.Refused as refusal:
            raise APIError(
                self.format_error(str(refusal), error_type=ErrorType.user_msg),
                status_code=HTTPStatus.CONFLICT,
            ) from None


class PumpController(OperatorController):
    @modify(status_code=HTTPStatus.OK)
    def post(self, parsed_path: Path[PumpPath], parsed_body: Body[SwitchBody]) -> Done:
        self.pause()
        return Done(operations.set_pump(parsed_path.number, parsed_body.on))


class ScramController(OperatorController):
    @modify(status_code=HTTPStatus.OK)
    def post(self) -> Done:
        self.pause()
        return Done(operations.scram())


class CutLinkController(OperatorController):
    @modify(status_code=HTTPStatus.OK)
    def post(self) -> Done:
        return Done(operations.cut_link())


class DelayController(OperatorController):
    @modify(status_code=HTTPStatus.OK)
    def post(self, parsed_body: Body[SwitchBody]) -> SwitchBody:
        self.request.session["delay"] = parsed_body.on
        return parsed_body
