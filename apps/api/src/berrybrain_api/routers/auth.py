from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import PurePosixPath

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from berrybrain_api.config import get_settings
from berrybrain_api.database import SessionLocal
from berrybrain_api.models import (
    AuthOtpRecord,
    LoginAttemptRecord,
    ProfileRecord,
    SecurityAuditRecord,
    UserRecord,
    UserSessionRecord,
)
from berrybrain_api.security import (
    DEVICE_COOKIE_DAYS,
    DEVICE_COOKIE_NAME,
    assert_csrf,
    assert_login_allowed,
    assert_rate_limit,
    audit_event,
    create_otp,
    create_user_session,
    get_session_user,
    hash_password,
    login_source,
    new_device_token,
    normalize_email,
    record_attempt,
    require_session_user,
    revoke_sessions,
    send_otp_email,
    validate_email,
    validate_password,
    verify_otp,
    verify_password,
)

router = APIRouter(prefix="/api/v1", tags=["auth"])


class SignupRequest(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=12, max_length=256)
    display_name: str = Field(default="", max_length=160)


class SetupAdminRequest(BaseModel):
    password: str = Field(min_length=12, max_length=256)
    display_name: str = Field(default="Local Administrator", max_length=160)


class LoginRequest(BaseModel):
    email: str = Field(min_length=1, max_length=255)
    password: str
    remember_me: bool = True


class VerifyEmailRequest(BaseModel):
    email: str
    code: str = Field(min_length=6, max_length=12)


class VerifyTwoFactorRequest(BaseModel):
    email: str
    challenge_id: str = Field(min_length=16, max_length=160)
    code: str = Field(min_length=6, max_length=12)
    remember_me: bool = True


class ResetRequest(BaseModel):
    email: str


class ResetConfirmRequest(BaseModel):
    email: str
    code: str = Field(min_length=6, max_length=12)
    password: str = Field(min_length=12, max_length=256)


class AdminUserAction(BaseModel):
    reason: str = Field(default="", max_length=300)


class AdminUserCreate(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=12, max_length=256)
    display_name: str = Field(default="", max_length=160)
    email_verified: bool = True
    two_factor_enabled: bool = False


class AdminUserUpdate(BaseModel):
    display_name: str | None = Field(default=None, max_length=160)
    email: str | None = Field(default=None, max_length=255)
    email_verified: bool | None = None
    two_factor_enabled: bool | None = None


class AdminSetPassword(BaseModel):
    password: str = Field(min_length=12, max_length=256)


class AdminProfileCreate(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    slug: str = Field(min_length=1, max_length=120)
    vault_subpath: str = Field(default="", max_length=500)


class AdminProfileUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=160)
    slug: str | None = Field(default=None, min_length=1, max_length=120)
    vault_subpath: str | None = Field(default=None, max_length=500)
    status: str | None = Field(default=None, max_length=40)


def _normalize_profile_subpath(value: str) -> str:
    """Keep profile metadata a safe relative name, not a filesystem capability."""
    normalized = value.strip()
    if not normalized:
        return ""
    parts = normalized.split("/")
    if (
        PurePosixPath(normalized).is_absolute()
        or "\\" in normalized
        or any(part in {"", ".", ".."} for part in parts)
        or any(":" in part or any(ord(char) < 32 for char in part) for part in parts)
    ):
        raise HTTPException(status_code=422, detail="Invalid profile vault subpath")
    return normalized


class UpdateProfileRequest(BaseModel):
    display_name: str = Field(min_length=1, max_length=160)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=12, max_length=256)


class ChangeEmailRequest(BaseModel):
    password: str = Field(min_length=1, max_length=256)
    email: str = Field(min_length=3, max_length=255)


class TwoFactorRequest(BaseModel):
    password: str = Field(min_length=1, max_length=256)
    enabled: bool


class DeleteAccountConfirm(BaseModel):
    code: str = Field(min_length=6, max_length=12)


def _serialize_user(user: UserRecord) -> dict:
    return {
        "id": user.id,
        "email": user.email,
        "displayName": user.display_name,
        "emailVerified": user.email_verified,
        "twoFactorEnabled": user.two_factor_enabled,
        "lockedUntil": user.locked_until.isoformat() if user.locked_until else None,
        "forcePasswordReset": user.force_password_reset,
        "createdAt": user.created_at.isoformat() if user.created_at else None,
        "lastLoginAt": user.last_login_at.isoformat() if user.last_login_at else None,
    }


def _serialize_profile(profile: ProfileRecord) -> dict:
    return {
        "id": profile.id,
        "name": profile.name,
        "slug": profile.slug,
        "vaultSubpath": profile.vault_subpath,
        "source": profile.source,
        "status": profile.status,
        "createdAt": profile.created_at.isoformat() if profile.created_at else None,
        "updatedAt": profile.updated_at.isoformat() if profile.updated_at else None,
    }


def _normalize_slug(value: str) -> str:
    slug = (value or "").strip().lower()
    allowed = []
    previous_dash = False
    for char in slug:
        if char.isalnum():
            allowed.append(char)
            previous_dash = False
        elif char in {"-", "_", " ", "."} and not previous_dash:
            allowed.append("-")
            previous_dash = True
    normalized = "".join(allowed).strip("-")
    if not normalized:
        raise HTTPException(status_code=400, detail="Invalid profile slug")
    return normalized[:120]


def _validate_profile_status(value: str) -> str:
    status = (value or "").strip().lower()
    if status not in {"active", "archived"}:
        raise HTTPException(status_code=400, detail="Invalid profile status")
    return status


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value


def _set_auth_cookies(
    response: Response, session_token: str, csrf_token: str, remember_me: bool = True
) -> None:
    settings = get_settings()
    max_age = 30 * 24 * 60 * 60 if remember_me else None
    response.set_cookie(
        settings.session_cookie_name,
        session_token,
        httponly=True,
        secure=settings.session_secure_cookie,
        samesite="lax",
        max_age=max_age,
        path="/",
    )
    response.set_cookie(
        settings.csrf_cookie_name,
        csrf_token,
        httponly=False,
        secure=settings.session_secure_cookie,
        samesite="lax",
        max_age=max_age,
        path="/",
    )


def _remember_device(
    response: Response, user: UserRecord, remember_me: bool = True
) -> None:
    settings = get_settings()
    response.set_cookie(
        DEVICE_COOKIE_NAME,
        new_device_token(settings, user.email),
        httponly=True,
        secure=settings.session_secure_cookie,
        samesite="lax",
        max_age=DEVICE_COOKIE_DAYS * 24 * 60 * 60 if remember_me else None,
        path="/",
    )


def _clear_auth_cookies(response: Response) -> None:
    settings = get_settings()
    response.delete_cookie(settings.session_cookie_name, path="/")
    response.delete_cookie(settings.csrf_cookie_name, path="/")


@router.get("/setup/status")
def setup_status() -> dict:
    settings = get_settings()
    admin_email = normalize_email(settings.admin_email)
    with SessionLocal() as session:
        admin = session.execute(
            select(UserRecord).where(UserRecord.email == admin_email)
        ).scalar_one_or_none()
        user_count = session.execute(select(UserRecord.id)).first() is not None
        needs_setup = admin is None
        return {
            "needsSetup": needs_setup,
            "adminEmail": admin_email if needs_setup else "",
            "ownerUsername": settings.owner_username.strip() or "admin",
            "hasUsers": user_count,
        }


@router.post("/setup/admin", status_code=201)
def setup_admin(
    payload: SetupAdminRequest, request: Request, response: Response
) -> dict:
    settings = get_settings()
    admin_email = validate_email(settings.admin_email)
    validate_password(payload.password)
    with SessionLocal() as session:
        assert_rate_limit(session, request, settings, "setup", admin_email)
        existing = session.execute(
            select(UserRecord).where(UserRecord.email == admin_email)
        ).scalar_one_or_none()
        if existing is not None:
            record_attempt(
                session, request, "setup", admin_email, False, "already_configured"
            )
            raise HTTPException(status_code=409, detail="Instance already configured")
        user = UserRecord(
            email=admin_email,
            display_name=payload.display_name.strip() or "Local Administrator",
            password_hash=hash_password(payload.password, settings.session_secret),
            email_verified=True,
            two_factor_enabled=False,
        )
        session.add(user)
        try:
            session.commit()
        except IntegrityError as error:
            session.rollback()
            record_attempt(
                session, request, "setup", admin_email, False, "concurrent_setup"
            )
            raise HTTPException(
                status_code=409, detail="Instance already configured"
            ) from error
        session.refresh(user)
        audit_event(
            session,
            request,
            "SETUP_ADMIN_CREATED",
            user,
            "user",
            str(user.id),
            {"mode": "self_hosted"},
        )
        session_token, csrf_token, _session = create_user_session(
            session, settings, request, user, remember_me=True
        )
        _set_auth_cookies(response, session_token, csrf_token, remember_me=True)
        _remember_device(response, user)
        record_attempt(session, request, "setup", admin_email, True)
        return {
            "status": "configured",
            "user": _serialize_user(user),
            "csrfToken": csrf_token,
        }


@router.post("/auth/signup", status_code=410)
def signup(_payload: SignupRequest, _request: Request) -> dict:
    raise HTTPException(
        status_code=410,
        detail="Public signup is disabled for self-hosted BerryBrain. Use setup or local admin provisioning.",
    )


@router.post("/auth/verify-email")
def verify_email(
    payload: VerifyEmailRequest, request: Request, response: Response
) -> dict:
    settings = get_settings()
    email = validate_email(payload.email)
    with SessionLocal() as session:
        assert_rate_limit(session, request, settings, "verify_email", email)
        user = session.execute(
            select(UserRecord).where(UserRecord.email == email)
        ).scalar_one_or_none()
        if user is None:
            record_attempt(session, request, "verify_email", email, False, "not_found")
            raise HTTPException(status_code=400, detail="Invalid or expired code")
        verify_otp(session, settings, email, "email_verification", payload.code)
        user.email_verified = True
        user.updated_at = datetime.now(UTC)
        session.commit()
        record_attempt(session, request, "verify_email", email, True)
        audit_event(session, request, "EMAIL_VERIFIED", user, "user", str(user.id))
        # Email verification already proved possession; auto-login so the
        # legacy verification endpoint does not bounce to a second 2FA prompt.
        user.failed_login_count = 0
        user.locked_until = None
        session_token, csrf_token, _session = create_user_session(
            session, settings, request, user, remember_me=payload.remember_me
        )
        _set_auth_cookies(
            response, session_token, csrf_token, remember_me=payload.remember_me
        )
        return {
            "status": "authenticated",
            "user": _serialize_user(user),
            "csrfToken": csrf_token,
        }


@router.post("/auth/login")
def login(payload: LoginRequest, request: Request, response: Response) -> dict:
    settings = get_settings()
    identifier = payload.email.strip().lower()
    owner_username = settings.owner_username.strip().lower() or "admin"
    email = (
        normalize_email(settings.admin_email)
        if identifier == owner_username
        else normalize_email(identifier)
    )
    with SessionLocal() as session:
        source = login_source(request, settings, email)
        assert_login_allowed(session, settings, email, source)
        generic_error = HTTPException(
            status_code=401, detail="Invalid username/email or password"
        )
        user = session.execute(
            select(UserRecord).where(UserRecord.email == email)
        ).scalar_one_or_none()
        if user is None:
            record_attempt(
                session, request, "login", email, False, "not_found", source=source
            )
            raise generic_error
        locked_until = _as_utc(user.locked_until)
        if locked_until and locked_until > datetime.now(UTC):
            record_attempt(
                session, request, "login", email, False, "locked", source=source
            )
            raise HTTPException(status_code=423, detail="Account temporarily locked")
        if not verify_password(
            payload.password, user.password_hash, settings.session_secret
        ):
            # ``locked_until`` also ends open sessions, so only an administrator
            # sets it. Guessing is stopped per source in assert_login_allowed.
            user.failed_login_count += 1
            session.commit()
            record_attempt(
                session, request, "login", email, False, "bad_password", source=source
            )
            raise generic_error
        if not user.email_verified:
            code, _challenge = create_otp(
                session, settings, user, email, "email_verification"
            )
            delivery = send_otp_email(settings, email, code, "email_verification")
            record_attempt(
                session,
                request,
                "login",
                email,
                False,
                "email_unverified",
                source=source,
            )
            return {
                "status": "verification_required",
                "delivery": delivery["status"],
                "email": email,
            }
        if user.two_factor_enabled:
            code, challenge = create_otp(session, settings, user, email, "login_2fa")
            delivery = send_otp_email(settings, email, code, "login_2fa")
            record_attempt(session, request, "login", email, True, source=source)
            audit_event(
                session,
                request,
                "LOGIN_2FA_SENT",
                user,
                "user",
                str(user.id),
                {"delivery": delivery["status"]},
            )
            return {
                "status": "2fa_required",
                "challengeId": challenge,
                "delivery": delivery["status"],
                "email": email,
            }
        user.failed_login_count = 0
        user.locked_until = None
        session_token, csrf_token, _session = create_user_session(
            session, settings, request, user, remember_me=payload.remember_me
        )
        _set_auth_cookies(
            response,
            session_token,
            csrf_token,
            remember_me=payload.remember_me,
        )
        _remember_device(response, user, payload.remember_me)
        record_attempt(session, request, "login", email, True, source=source)
        audit_event(session, request, "LOGIN_COMPLETED", user, "user", str(user.id))
        return {
            "status": "authenticated",
            "user": _serialize_user(user),
            "csrfToken": csrf_token,
        }


@router.post("/auth/verify-2fa")
def verify_2fa(
    payload: VerifyTwoFactorRequest, request: Request, response: Response
) -> dict:
    settings = get_settings()
    email = validate_email(payload.email)
    with SessionLocal() as session:
        assert_rate_limit(session, request, settings, "verify_2fa", email)
        user = session.execute(
            select(UserRecord).where(UserRecord.email == email)
        ).scalar_one_or_none()
        if user is None:
            record_attempt(session, request, "verify_2fa", email, False, "not_found")
            raise HTTPException(status_code=400, detail="Invalid or expired code")
        verify_otp(
            session, settings, email, "login_2fa", payload.code, payload.challenge_id
        )
        session_token, csrf_token, _session = create_user_session(
            session, settings, request, user, remember_me=payload.remember_me
        )
        _set_auth_cookies(
            response, session_token, csrf_token, remember_me=payload.remember_me
        )
        _remember_device(response, user, payload.remember_me)
        record_attempt(session, request, "verify_2fa", email, True)
        audit_event(session, request, "LOGIN_COMPLETED", user, "user", str(user.id))
        return {
            "status": "authenticated",
            "user": _serialize_user(user),
            "csrfToken": csrf_token,
        }


def _sign_in_owner(
    session, settings, request: Request, response: Response
) -> tuple[UserRecord, UserSessionRecord] | None:
    """Open a session for the owner on an instance set to sign visitors in by itself."""
    if not settings.auto_sign_in_owner or settings.environment.lower() in {
        "prod",
        "production",
    }:
        return None
    owner = session.execute(
        select(UserRecord).where(
            UserRecord.email == normalize_email(settings.admin_email)
        )
    ).scalar_one_or_none()
    if owner is None:
        return None
    locked_until = _as_utc(owner.locked_until)
    if locked_until and locked_until > datetime.now(UTC):
        return None
    session_token, csrf_token, session_record = create_user_session(
        session, settings, request, owner, remember_me=True
    )
    _set_auth_cookies(response, session_token, csrf_token, remember_me=True)
    audit_event(session, request, "LOGIN_AUTOMATIC", owner, "user", str(owner.id))
    return owner, session_record


@router.get("/auth/me")
def me(request: Request, response: Response) -> dict:
    settings = get_settings()
    with SessionLocal() as session:
        signed_in = get_session_user(session, settings, request) or _sign_in_owner(
            session, settings, request, response
        )
        if signed_in is None:
            raise HTTPException(status_code=401, detail="Unauthorized")
        user, session_record = signed_in
        is_admin = normalize_email(user.email) == normalize_email(settings.admin_email)
        return {
            "user": _serialize_user(user),
            "sessionId": session_record.id,
            "isAdmin": is_admin,
        }


@router.post("/auth/logout")
def logout(request: Request, response: Response) -> dict:
    settings = get_settings()
    with SessionLocal() as session:
        result = require_session_user(session, settings, request)
        user, session_record = result
        assert_csrf(settings, request, session_record)
        session_record.revoked_at = datetime.now(UTC)
        session.commit()
        audit_event(session, request, "LOGOUT", user, "session", str(session_record.id))
    _clear_auth_cookies(response)
    return {"status": "logged_out"}


@router.post("/auth/logout-all")
def logout_all(request: Request, response: Response) -> dict:
    settings = get_settings()
    with SessionLocal() as session:
        user, session_record = require_session_user(session, settings, request)
        assert_csrf(settings, request, session_record)
        count = revoke_sessions(session, user.id)
        audit_event(
            session,
            request,
            "LOGOUT_ALL",
            user,
            "user",
            str(user.id),
            {"revoked": count},
        )
    _clear_auth_cookies(response)
    return {"status": "logged_out", "revokedSessions": count}


@router.post("/auth/password-reset/request")
def request_password_reset(payload: ResetRequest, request: Request) -> dict:
    settings = get_settings()
    email = normalize_email(payload.email)
    with SessionLocal() as session:
        assert_rate_limit(session, request, settings, "password_reset", email)
        # ponytail: admin resets only through /admin, never self-service OTP.
        # Treat admin like a missing account so the response stays generic.
        if normalize_email(email) != normalize_email(settings.admin_email):
            user = session.execute(
                select(UserRecord).where(UserRecord.email == email)
            ).scalar_one_or_none()
            if user is not None:
                code, _challenge = create_otp(
                    session, settings, user, email, "password_reset"
                )
                delivery = send_otp_email(settings, email, code, "password_reset")
                audit_event(
                    session,
                    request,
                    "PASSWORD_RESET_REQUESTED",
                    user,
                    "user",
                    str(user.id),
                    {"delivery": delivery["status"]},
                )
        record_attempt(session, request, "password_reset", email, True)
        return {"status": "if_account_exists_email_sent"}


@router.post("/auth/password-reset/confirm")
def confirm_password_reset(payload: ResetConfirmRequest, request: Request) -> dict:
    settings = get_settings()
    email = validate_email(payload.email)
    validate_password(payload.password)
    with SessionLocal() as session:
        assert_rate_limit(session, request, settings, "password_reset_confirm", email)
        # ponytail: block admin self-service reset; mirror the missing-account
        # response so the admin email cannot be distinguished from a random one.
        if normalize_email(email) == normalize_email(settings.admin_email):
            record_attempt(
                session,
                request,
                "password_reset_confirm",
                email,
                False,
                "admin_blocked",
            )
            raise HTTPException(status_code=400, detail="Invalid or expired code")
        user = session.execute(
            select(UserRecord).where(UserRecord.email == email)
        ).scalar_one_or_none()
        if user is None:
            record_attempt(
                session, request, "password_reset_confirm", email, False, "not_found"
            )
            raise HTTPException(status_code=400, detail="Invalid or expired code")
        verify_otp(session, settings, email, "password_reset", payload.code)
        user.password_hash = hash_password(payload.password, settings.session_secret)
        user.force_password_reset = False
        user.failed_login_count = 0
        user.locked_until = None
        user.updated_at = datetime.now(UTC)
        revoked = revoke_sessions(session, user.id)
        session.commit()
        record_attempt(session, request, "password_reset_confirm", email, True)
        audit_event(
            session,
            request,
            "PASSWORD_RESET_COMPLETED",
            user,
            "user",
            str(user.id),
            {"revokedSessions": revoked},
        )
        return {"status": "password_reset"}


@router.patch("/auth/me")
def update_own_profile(payload: UpdateProfileRequest, request: Request) -> dict:
    settings = get_settings()
    with SessionLocal() as session:
        user, session_record = require_session_user(session, settings, request)
        assert_csrf(settings, request, session_record)
        user.display_name = payload.display_name.strip()
        user.updated_at = datetime.now(UTC)
        session.commit()
        audit_event(session, request, "PROFILE_UPDATED", user, "user", str(user.id))
        return {"user": _serialize_user(user)}


@router.post("/auth/change-password")
def change_own_password(
    payload: ChangePasswordRequest, request: Request, response: Response
) -> dict:
    settings = get_settings()
    validate_password(payload.new_password)
    with SessionLocal() as session:
        user, session_record = require_session_user(session, settings, request)
        assert_csrf(settings, request, session_record)
        if not verify_password(
            payload.current_password, user.password_hash, settings.session_secret
        ):
            record_attempt(
                session, request, "change_password", user.email, False, "bad_password"
            )
            raise HTTPException(status_code=400, detail="Current password is incorrect")
        user.password_hash = hash_password(
            payload.new_password, settings.session_secret
        )
        user.force_password_reset = False
        user.updated_at = datetime.now(UTC)
        revoke_sessions(session, user.id)
        session_token, csrf_token, _record = create_user_session(
            session, settings, request, user
        )
        audit_event(session, request, "PASSWORD_CHANGED", user, "user", str(user.id))
    _set_auth_cookies(response, session_token, csrf_token)
    return {"status": "password_changed", "csrfToken": csrf_token}


@router.post("/auth/change-email")
def change_own_email(
    payload: ChangeEmailRequest, request: Request, response: Response
) -> dict:
    settings = get_settings()
    new_email = validate_email(payload.email)
    with SessionLocal() as session:
        user, session_record = require_session_user(session, settings, request)
        assert_csrf(settings, request, session_record)
        if not verify_password(
            payload.password, user.password_hash, settings.session_secret
        ):
            record_attempt(
                session, request, "change_email", user.email, False, "bad_password"
            )
            raise HTTPException(status_code=400, detail="Password is incorrect")
        if normalize_email(user.email) == normalize_email(settings.admin_email):
            raise HTTPException(
                status_code=400, detail="Cannot change the admin account email"
            )
        if new_email != user.email:
            clash = session.execute(
                select(UserRecord).where(UserRecord.email == new_email)
            ).scalar_one_or_none()
            if clash is not None:
                raise HTTPException(status_code=409, detail="Email already in use")
        user.email = new_email
        user.updated_at = datetime.now(UTC)
        revoke_sessions(session, user.id)
        session_token, csrf_token, _record = create_user_session(
            session, settings, request, user
        )
        audit_event(session, request, "EMAIL_CHANGED", user, "user", str(user.id))
    _set_auth_cookies(response, session_token, csrf_token)
    return {"status": "email_changed", "csrfToken": csrf_token}


@router.post("/auth/2fa")
def set_own_two_factor(payload: TwoFactorRequest, request: Request) -> dict:
    settings = get_settings()
    with SessionLocal() as session:
        user, session_record = require_session_user(session, settings, request)
        assert_csrf(settings, request, session_record)
        if not verify_password(
            payload.password, user.password_hash, settings.session_secret
        ):
            raise HTTPException(status_code=400, detail="Password is incorrect")
        user.two_factor_enabled = payload.enabled
        user.updated_at = datetime.now(UTC)
        session.commit()
        audit_event(
            session,
            request,
            "TWO_FACTOR_UPDATED",
            user,
            "user",
            str(user.id),
            {"enabled": payload.enabled},
        )
        return {"user": _serialize_user(user)}


@router.post("/auth/delete-account/request")
def request_account_deletion(request: Request) -> dict:
    settings = get_settings()
    with SessionLocal() as session:
        user, session_record = require_session_user(session, settings, request)
        assert_csrf(settings, request, session_record)
        if normalize_email(user.email) == normalize_email(settings.admin_email):
            raise HTTPException(
                status_code=400, detail="The admin account cannot be deleted"
            )
        code, _challenge = create_otp(
            session, settings, user, user.email, "account_delete"
        )
        delivery = send_otp_email(settings, user.email, code, "account_delete")
        audit_event(
            session,
            request,
            "ACCOUNT_DELETE_REQUESTED",
            user,
            "user",
            str(user.id),
            {"delivery": delivery["status"]},
        )
        return {"status": "verification_required", "delivery": delivery["status"]}


def _purge_user_dependents(session: Session, user_id: int) -> None:
    # ponytail: models define no FK cascade, so delete dependents explicitly
    user = session.get(UserRecord, user_id)
    email = user.email if user is not None else None
    session.execute(
        delete(UserSessionRecord).where(UserSessionRecord.user_id == user_id)
    )
    session.execute(delete(AuthOtpRecord).where(AuthOtpRecord.user_id == user_id))
    if email is not None:
        session.execute(
            delete(LoginAttemptRecord).where(LoginAttemptRecord.email == email)
        )
    session.execute(
        delete(SecurityAuditRecord).where(SecurityAuditRecord.actor_user_id == user_id)
    )


@router.post("/auth/delete-account/confirm")
def confirm_account_deletion(
    payload: DeleteAccountConfirm, request: Request, response: Response
) -> dict:
    settings = get_settings()
    with SessionLocal() as session:
        user, session_record = require_session_user(session, settings, request)
        assert_csrf(settings, request, session_record)
        if normalize_email(user.email) == normalize_email(settings.admin_email):
            raise HTTPException(
                status_code=400, detail="The admin account cannot be deleted"
            )
        verify_otp(session, settings, user.email, "account_delete", payload.code)
        email = user.email
        user_id = user.id
        revoke_sessions(session, user_id)
        _purge_user_dependents(session, user_id)
        session.delete(user)
        session.commit()
        audit_event(
            session,
            request,
            "ACCOUNT_DELETED",
            None,
            "user",
            str(user_id),
            {"email": email},
        )
    _clear_auth_cookies(response)
    return {"status": "deleted"}


def _require_admin(session, request: Request) -> tuple[UserRecord, UserSessionRecord]:
    settings = get_settings()
    user, session_record = require_session_user(session, settings, request)
    if normalize_email(user.email) != normalize_email(settings.admin_email):
        raise HTTPException(status_code=403, detail="Admin access denied")
    return user, session_record


@router.get("/admin/users")
def admin_users(request: Request) -> dict:
    with SessionLocal() as session:
        admin, _session_record = _require_admin(session, request)
        users = list(
            session.execute(
                select(UserRecord).order_by(UserRecord.created_at.desc())
            ).scalars()
        )
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_USERS_VIEWED",
                target_type="admin",
                target_id=admin.email,
            )
        )
        session.commit()
        return {"users": [_serialize_user(user) for user in users]}


@router.get("/admin/profiles")
def admin_profiles(request: Request) -> dict:
    with SessionLocal() as session:
        _admin, _session_record = _require_admin(session, request)
        profiles = list(
            session.execute(
                select(ProfileRecord).order_by(ProfileRecord.created_at.asc())
            ).scalars()
        )
        return {"profiles": [_serialize_profile(profile) for profile in profiles]}


@router.post("/admin/profiles", status_code=201)
def admin_create_profile(payload: AdminProfileCreate, request: Request) -> dict:
    with SessionLocal() as session:
        admin, session_record = _require_admin(session, request)
        settings = get_settings()
        assert_csrf(settings, request, session_record)
        slug = _normalize_slug(payload.slug)
        existing = session.execute(
            select(ProfileRecord).where(ProfileRecord.slug == slug)
        ).scalar_one_or_none()
        if existing is not None:
            raise HTTPException(status_code=409, detail="Profile slug already exists")
        profile = ProfileRecord(
            name=payload.name.strip(),
            slug=slug,
            vault_subpath=_normalize_profile_subpath(payload.vault_subpath),
            source="manual",
            status="active",
        )
        session.add(profile)
        session.commit()
        session.refresh(profile)
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_PROFILE_CREATED",
                target_type="profile",
                target_id=profile.slug,
                audit_metadata=json.dumps(
                    {"name": profile.name, "source": profile.source},
                    ensure_ascii=False,
                ),
            )
        )
        session.commit()
        return {"profile": _serialize_profile(profile)}


@router.patch("/admin/profiles/{profile_id}")
def admin_update_profile(
    profile_id: int, payload: AdminProfileUpdate, request: Request
) -> dict:
    with SessionLocal() as session:
        admin, session_record = _require_admin(session, request)
        settings = get_settings()
        assert_csrf(settings, request, session_record)
        profile = session.get(ProfileRecord, profile_id)
        if profile is None:
            raise HTTPException(status_code=404, detail="Profile not found")
        changes: dict = {}
        if payload.name is not None:
            profile.name = payload.name.strip()
            changes["name"] = profile.name
        if payload.slug is not None:
            slug = _normalize_slug(payload.slug)
            if profile.slug == "default" and slug != "default":
                raise HTTPException(
                    status_code=400, detail="Cannot rename the default profile"
                )
            if slug != profile.slug:
                clash = session.execute(
                    select(ProfileRecord).where(ProfileRecord.slug == slug)
                ).scalar_one_or_none()
                if clash is not None:
                    raise HTTPException(
                        status_code=409, detail="Profile slug already exists"
                    )
                profile.slug = slug
                changes["slug"] = slug
        if payload.vault_subpath is not None:
            profile.vault_subpath = _normalize_profile_subpath(payload.vault_subpath)
            changes["vaultSubpath"] = profile.vault_subpath
        if payload.status is not None:
            status = _validate_profile_status(payload.status)
            if profile.slug == "default" and status == "archived":
                raise HTTPException(
                    status_code=400, detail="Cannot archive the default profile"
                )
            profile.status = status
            changes["status"] = status
        profile.updated_at = datetime.now(UTC)
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_PROFILE_UPDATED",
                target_type="profile",
                target_id=profile.slug,
                audit_metadata=json.dumps(changes, ensure_ascii=False),
            )
        )
        session.commit()
        return {"profile": _serialize_profile(profile)}


@router.post("/admin/profiles/{profile_id}/archive")
def admin_archive_profile(
    profile_id: int, payload: AdminUserAction, request: Request
) -> dict:
    with SessionLocal() as session:
        admin, session_record = _require_admin(session, request)
        assert_csrf(get_settings(), request, session_record)
        profile = session.get(ProfileRecord, profile_id)
        if profile is None:
            raise HTTPException(status_code=404, detail="Profile not found")
        if profile.slug == "default":
            raise HTTPException(
                status_code=400, detail="Cannot archive the default profile"
            )
        profile.status = "archived"
        profile.updated_at = datetime.now(UTC)
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_PROFILE_ARCHIVED",
                target_type="profile",
                target_id=profile.slug,
                audit_metadata=json.dumps(
                    {"reason": payload.reason}, ensure_ascii=False
                ),
            )
        )
        session.commit()
        return {"profile": _serialize_profile(profile)}


@router.post("/admin/users", status_code=201)
def admin_create_user(payload: AdminUserCreate, request: Request) -> dict:
    with SessionLocal() as session:
        admin, session_record = _require_admin(session, request)
        settings = get_settings()
        assert_csrf(settings, request, session_record)
        email = validate_email(payload.email)
        validate_password(payload.password)
        existing = session.execute(
            select(UserRecord).where(UserRecord.email == email)
        ).scalar_one_or_none()
        if existing is not None:
            raise HTTPException(status_code=409, detail="Email already registered")
        user = UserRecord(
            email=email,
            display_name=payload.display_name.strip(),
            password_hash=hash_password(payload.password, settings.session_secret),
            email_verified=payload.email_verified,
            two_factor_enabled=payload.two_factor_enabled,
        )
        session.add(user)
        session.commit()
        session.refresh(user)
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_USER_CREATED",
                target_type="user",
                target_id=str(user.id),
                audit_metadata=json.dumps({"email": email}, ensure_ascii=False),
            )
        )
        session.commit()
        return {"user": _serialize_user(user)}


@router.patch("/admin/users/{user_id}")
def admin_update_user(user_id: int, payload: AdminUserUpdate, request: Request) -> dict:
    with SessionLocal() as session:
        admin, session_record = _require_admin(session, request)
        settings = get_settings()
        assert_csrf(settings, request, session_record)
        user = session.get(UserRecord, user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        is_admin_account = normalize_email(user.email) == normalize_email(
            settings.admin_email
        )
        changes: dict = {}
        if payload.display_name is not None:
            user.display_name = payload.display_name.strip()
            changes["displayName"] = user.display_name
        if payload.email is not None:
            new_email = validate_email(payload.email)
            if new_email != user.email:
                # Block renaming the configured admin so the panel
                # can't orphan its own admin access.
                if is_admin_account:
                    raise HTTPException(
                        status_code=400,
                        detail="Cannot change the configured admin email",
                    )
                clash = session.execute(
                    select(UserRecord).where(UserRecord.email == new_email)
                ).scalar_one_or_none()
                if clash is not None:
                    raise HTTPException(
                        status_code=409, detail="Email already registered"
                    )
                user.email = new_email
                changes["email"] = new_email
        if payload.email_verified is not None:
            user.email_verified = payload.email_verified
            changes["emailVerified"] = payload.email_verified
        if payload.two_factor_enabled is not None:
            user.two_factor_enabled = payload.two_factor_enabled
            changes["twoFactorEnabled"] = payload.two_factor_enabled
        user.updated_at = datetime.now(UTC)
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_USER_UPDATED",
                target_type="user",
                target_id=str(user.id),
                audit_metadata=json.dumps(changes, ensure_ascii=False),
            )
        )
        session.commit()
        return {"user": _serialize_user(user)}


@router.post("/admin/users/{user_id}/set-password")
def admin_set_password(
    user_id: int, payload: AdminSetPassword, request: Request
) -> dict:
    with SessionLocal() as session:
        admin, session_record = _require_admin(session, request)
        settings = get_settings()
        assert_csrf(settings, request, session_record)
        user = session.get(UserRecord, user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        validate_password(payload.password)
        user.password_hash = hash_password(payload.password, settings.session_secret)
        user.force_password_reset = False
        user.failed_login_count = 0
        user.locked_until = None
        user.updated_at = datetime.now(UTC)
        revoked = revoke_sessions(session, user.id)
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_PASSWORD_SET",
                target_type="user",
                target_id=str(user.id),
                audit_metadata=json.dumps({"revoked": revoked}, ensure_ascii=False),
            )
        )
        session.commit()
        return {"user": _serialize_user(user), "revokedSessions": revoked}


@router.delete("/admin/users/{user_id}")
def admin_delete_user(user_id: int, request: Request) -> dict:
    with SessionLocal() as session:
        admin, session_record = _require_admin(session, request)
        settings = get_settings()
        assert_csrf(settings, request, session_record)
        user = session.get(UserRecord, user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        # Never delete the acting admin or the configured admin row -
        # that would lock everyone out of /admin.
        if user.id == admin.id or normalize_email(user.email) == normalize_email(
            settings.admin_email
        ):
            raise HTTPException(
                status_code=400, detail="Cannot delete the admin account"
            )
        email = user.email
        revoke_sessions(session, user.id)
        _purge_user_dependents(session, user.id)
        session.delete(user)
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_USER_DELETED",
                target_type="user",
                target_id=str(user_id),
                audit_metadata=json.dumps({"email": email}, ensure_ascii=False),
            )
        )
        session.commit()
        return {"status": "deleted"}


@router.post("/admin/users/{user_id}/lock")
def admin_lock_user(user_id: int, payload: AdminUserAction, request: Request) -> dict:
    with SessionLocal() as session:
        admin, session_record = _require_admin(session, request)
        assert_csrf(get_settings(), request, session_record)
        user = session.get(UserRecord, user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        # Do not let the admin lock the configured admin account out.
        if normalize_email(user.email) == normalize_email(get_settings().admin_email):
            raise HTTPException(status_code=400, detail="Cannot lock the admin account")
        user.locked_until = datetime.now(UTC) + timedelta(days=3650)
        user.updated_at = datetime.now(UTC)
        revoke_sessions(session, user.id, autocommit=False)
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_USER_LOCKED",
                target_type="user",
                target_id=str(user.id),
                audit_metadata=json.dumps(
                    {"reason": payload.reason}, ensure_ascii=False
                ),
            )
        )
        session.commit()
        return {"user": _serialize_user(user)}


@router.post("/admin/users/{user_id}/unlock")
def admin_unlock_user(user_id: int, payload: AdminUserAction, request: Request) -> dict:
    with SessionLocal() as session:
        admin, session_record = _require_admin(session, request)
        assert_csrf(get_settings(), request, session_record)
        user = session.get(UserRecord, user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        user.locked_until = None
        user.failed_login_count = 0
        user.updated_at = datetime.now(UTC)
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_USER_UNLOCKED",
                target_type="user",
                target_id=str(user.id),
                audit_metadata=json.dumps(
                    {"reason": payload.reason}, ensure_ascii=False
                ),
            )
        )
        session.commit()
        return {"user": _serialize_user(user)}


@router.post("/admin/users/{user_id}/revoke-sessions")
def admin_revoke_sessions(
    user_id: int, payload: AdminUserAction, request: Request
) -> dict:
    with SessionLocal() as session:
        admin, session_record = _require_admin(session, request)
        assert_csrf(get_settings(), request, session_record)
        user = session.get(UserRecord, user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        count = revoke_sessions(session, user.id)
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_SESSIONS_REVOKED",
                target_type="user",
                target_id=str(user.id),
                audit_metadata=json.dumps(
                    {"reason": payload.reason, "revoked": count}, ensure_ascii=False
                ),
            )
        )
        session.commit()
        return {"status": "revoked", "revokedSessions": count}


@router.post("/admin/users/{user_id}/force-password-reset")
def admin_force_password_reset(
    user_id: int, payload: AdminUserAction, request: Request
) -> dict:
    with SessionLocal() as session:
        admin, session_record = _require_admin(session, request)
        assert_csrf(get_settings(), request, session_record)
        user = session.get(UserRecord, user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        user.force_password_reset = True
        user.updated_at = datetime.now(UTC)
        revoked = revoke_sessions(session, user.id)
        session.add(
            SecurityAuditRecord(
                actor_user_id=admin.id,
                actor_email=admin.email,
                action="ADMIN_FORCE_PASSWORD_RESET",
                target_type="user",
                target_id=str(user.id),
                audit_metadata=json.dumps(
                    {"reason": payload.reason, "revoked": revoked}, ensure_ascii=False
                ),
            )
        )
        session.commit()
        return {"user": _serialize_user(user), "revokedSessions": revoked}


@router.get("/admin/audit-events")
def admin_audit_events(request: Request, limit: int = 100) -> dict:
    with SessionLocal() as session:
        _admin, _session_record = _require_admin(session, request)
        events = list(
            session.execute(
                select(SecurityAuditRecord)
                .order_by(SecurityAuditRecord.created_at.desc())
                .limit(max(1, min(limit, 500)))
            ).scalars()
        )
        return {
            "events": [
                {
                    "id": event.id,
                    "actorEmail": event.actor_email,
                    "action": event.action,
                    "targetType": event.target_type,
                    "targetId": event.target_id,
                    "ipAddress": event.ip_address,
                    "createdAt": event.created_at.isoformat()
                    if event.created_at
                    else None,
                }
                for event in events
            ]
        }
