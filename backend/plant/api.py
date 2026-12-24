"""Every POST of the station, on django-modern-rest."""

import time
from http import HTTPStatus
from typing import Annotated, Any, Literal, Self

import msgspec
from django.conf import settings
from django.contrib.auth import login
from django.contrib.auth.models import User
from django.http.request import split_domain_port
from django.middleware.csrf import get_token
from django.utils.crypto import constant_time_compare
from dmr import APIError, Body, Controller, Path, ResponseSpec, modify
from dmr.endpoint import Endpoint
from dmr.errors import ErrorType
from dmr.plugins.msgspec import MsgspecSerializer
from dmr.security import AuthenticatedHttpRequest
from dmr.security.django_session import DjangoSessionSyncAuth

from plant import operations
from plant.physics import UNITS
from plant.snapshot import Columns, Rows, open_screen

TTL_SECONDS = 4  # how soon an open stream learns that its rights have changed
DELAY_SECONDS = 2


def error(status: HTTPStatus) -> ResponseSpec:
    return ResponseSpec(Controller.error_model, status_code=status)


def refusal(
    controller: Controller[Any], text: str, status: HTTPStatus, kind: ErrorType = ErrorType.security,
) -> APIError:
    return APIError(controller.format_error(text, error_type=kind), status_code=status)


# --- Walera ---


class WaleraRequest(msgspec.Struct):
    channel: str
    user_id: str | None = None  # set for a stream that is open already


class WaleraGrant(msgspec.Struct, omit_defaults=True):
    user_id: str
    tables: Columns
    ttl_seconds: int  # no default: it would be omitted
    initial_data: Rows | None = None
    expires_at: int | None = None


class WaleraController(Controller[MsgspecSerializer]):
    """Walera asks here who may open a stream, and for the state of the screen.

    No DjangoSessionSyncAuth: it demands a CSRF token, which Walera does not
    have. Walera forwards the browser's session cookie when a stream opens, and
    later names the user instead.
    """

    @modify(
        status_code=HTTPStatus.OK,  # a POST answers 201 by default, which Walera refuses
        extra_responses=[
            error(HTTPStatus.UNAUTHORIZED), error(HTTPStatus.FORBIDDEN), error(HTTPStatus.SERVICE_UNAVAILABLE),
        ],
    )
    def post(self, parsed_body: Body[WaleraRequest]) -> WaleraGrant:
        if not constant_time_compare(self.request.headers.get("X-Walera-Secret", ""), settings.WALERA_AUTH_SECRET):
            raise refusal(self, "this is not Walera, or its secret is wrong", HTTPStatus.SERVICE_UNAVAILABLE)
        opening = parsed_body.user_id is None
        expires_at = None
        if opening:
            user = self.request.user
            if user.is_authenticated:  # the stream ends with the session it was opened with
                expires_at = int(self.request.session.get_expiry_date().timestamp())
        else:
            user = User.objects.filter(pk=parsed_body.user_id, is_active=True).first()
        if user is None or not user.is_authenticated:  # nor is a deactivated one
            raise refusal(self, "no session", HTTPStatus.UNAUTHORIZED)
        screen = open_screen(parsed_body.channel, user.is_staff, with_rows=opening)
        if screen is None:
            raise refusal(self, "no such screen", HTTPStatus.FORBIDDEN)
        tables, rows = screen
        return WaleraGrant(
            user_id=str(user.pk), tables=tables, ttl_seconds=TTL_SECONDS, initial_data=rows, expires_at=expires_at,
        )


# --- The browser ---


class Session(msgspec.Struct):
    user: str
    role: Literal["operator", "visitor"]
    delay: bool


class Done(msgspec.Struct):
    tx_id: str


class RodsBody(msgspec.Struct):
    value: Annotated[int, msgspec.Meta(ge=0, le=100)]


class CoreBody(msgspec.Struct):
    open: bool


class SwitchBody(msgspec.Struct):
    on: bool


class UnitPath(msgspec.Struct):
    unit: Annotated[int, msgspec.Meta(ge=UNITS[0], le=UNITS[-1])]


class RodsPath(UnitPath):
    number: Annotated[int, msgspec.Meta(ge=1, le=8)]


class PumpPath(UnitPath):
    number: Annotated[int, msgspec.Meta(ge=1, le=6)]


class SessionController(Controller[MsgspecSerializer]):
    @modify(status_code=HTTPStatus.OK, extra_responses=[error(HTTPStatus.FORBIDDEN)])
    def post(self) -> Session:
        """Signs a newcomer in by the address, without a password: this is a demo.

        For a browser the two addresses are two sites with their own cookies, so
        the operator and the visitor can be open side by side.
        """
        if not self.request.user.is_authenticated:
            host, _ = split_domain_port(self.request.get_host())
            user = User.objects.get(username="visitor" if host == "127.0.0.1" else "operator")
            if not user.is_active:
                raise refusal(self, "this user is deactivated", HTTPStatus.FORBIDDEN)
            login(self.request, user)
        get_token(self.request)  # sets the CSRF cookie
        user = self.request.user
        return Session(
            user=user.username,
            role="operator" if user.is_staff else "visitor",
            delay=self.request.session.get("delay", False),
        )


class StaffAuth(DjangoSessionSyncAuth):
    def authenticate(self, endpoint: Endpoint, controller: Controller[Any]) -> Self | None:
        passed = super().authenticate(endpoint, controller)
        if passed and not controller.request.user.is_staff:
            raise refusal(controller, "staff only", HTTPStatus.FORBIDDEN)
        return passed


class OperatorController(Controller[MsgspecSerializer]):
    request: AuthenticatedHttpRequest[User]
    auth = (StaffAuth(),)

    def pause(self) -> None:
        """"API delay" of the desk. Before the transaction: inside, it would stop the station."""
        if self.request.session.get("delay"):
            time.sleep(DELAY_SECONDS)


class RodsController(OperatorController):
    @modify(status_code=HTTPStatus.OK, extra_responses=[error(HTTPStatus.CONFLICT)])
    def post(self, parsed_path: Path[RodsPath], parsed_body: Body[RodsBody]) -> Done:
        self.pause()
        try:
            return Done(operations.set_rods(parsed_path.unit, parsed_path.number, parsed_body.value))
        except operations.Refused as reason:
            raise refusal(self, str(reason), HTTPStatus.CONFLICT, ErrorType.user_msg) from None


class PumpController(OperatorController):
    @modify(status_code=HTTPStatus.OK)
    def post(self, parsed_path: Path[PumpPath], parsed_body: Body[SwitchBody]) -> Done:
        self.pause()
        return Done(operations.set_pump(parsed_path.unit, parsed_path.number, parsed_body.on))


class ScramController(OperatorController):
    @modify(status_code=HTTPStatus.OK)
    def post(self, parsed_path: Path[UnitPath]) -> Done:
        self.pause()
        return Done(operations.scram(parsed_path.unit))


class CoreController(OperatorController):
    @modify(status_code=HTTPStatus.OK)
    def post(self, parsed_path: Path[UnitPath], parsed_body: Body[CoreBody]) -> Done:
        self.pause()
        return Done(operations.set_core(parsed_path.unit, parsed_body.open))


class CutLinkController(OperatorController):
    @modify(status_code=HTTPStatus.OK)
    def post(self, parsed_path: Path[UnitPath]) -> Done:
        self.pause()
        return Done(operations.cut_link(parsed_path.unit))


class DelayController(OperatorController):
    @modify(status_code=HTTPStatus.OK)
    def post(self, parsed_body: Body[SwitchBody]) -> SwitchBody:
        self.request.session["delay"] = parsed_body.on
        return parsed_body
