import os
import tempfile
import unittest
from importlib import import_module
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

os.environ["BERRYBRAIN_VAULT_WATCHER_ENABLED"] = "false"


class SecurityAuthTest(unittest.TestCase):
    @staticmethod
    def _lifecycle_password(*, replacement: bool = False) -> str:
        prefix = "Replacement" if replacement else "Strong"
        return prefix + "Pass123" + ("!" if replacement else "")

    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp_dir = tempfile.TemporaryDirectory()
        db_path = Path(cls.tmp_dir.name) / "security.db"
        vault_path = Path(cls.tmp_dir.name) / "vault"
        vault_path.mkdir()

        import berrybrain_api.database as db_mod
        import berrybrain_api.models  # noqa: F401
        from berrybrain_api.config import get_settings
        from berrybrain_api.database import Base

        cls.settings = get_settings()
        cls.original = {
            "database_url": cls.settings.database_url,
            "vault_path": cls.settings.vault_path,
            "vault_watcher_enabled": cls.settings.vault_watcher_enabled,
            "api_token": cls.settings.api_token,
            "session_secret": cls.settings.session_secret,
            "session_secure_cookie": cls.settings.session_secure_cookie,
            "smtp_host": cls.settings.smtp_host,
            "admin_email": cls.settings.admin_email,
            "owner_username": cls.settings.owner_username,
        }
        cls.settings.database_url = f"sqlite:///{db_path}"
        cls.settings.vault_path = vault_path
        cls.settings.vault_watcher_enabled = False
        cls.settings.api_token = ""
        cls.settings.session_secret = "test-secret"
        cls.settings.session_secure_cookie = False
        cls.settings.smtp_host = ""
        cls.settings.admin_email = "admin@example.com"
        cls.settings.owner_username = "admin"

        cls.original_engine = db_mod.engine
        cls.original_session_local = db_mod.SessionLocal
        new_engine = create_engine(
            cls.settings.database_url, connect_args={"check_same_thread": False}
        )
        cls.new_engine = new_engine
        db_mod.engine = new_engine
        db_mod.SessionLocal = sessionmaker(
            bind=new_engine, autoflush=False, autocommit=False
        )
        Base.metadata.create_all(bind=new_engine)

        cls.patched = []
        for module_name in (
            "berrybrain_api.main",
            "berrybrain_api.routers.auth",
            "berrybrain_api.routers.settings",
        ):
            module = import_module(module_name)
            if hasattr(module, "SessionLocal"):
                cls.patched.append(module)
                module.SessionLocal = db_mod.SessionLocal
        cls.client = TestClient(import_module("berrybrain_api.main").app)

    @classmethod
    def tearDownClass(cls) -> None:
        import berrybrain_api.database as db_mod

        db_mod.engine = cls.original_engine
        db_mod.SessionLocal = cls.original_session_local
        for module in cls.patched:
            module.SessionLocal = cls.original_session_local
        cls.client.close()
        cls.new_engine.dispose()
        for key, value in cls.original.items():
            setattr(cls.settings, key, value)
        cls.tmp_dir.cleanup()

    def test_security_headers_are_present(self) -> None:
        response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["x-content-type-options"], "nosniff")
        self.assertEqual(response.headers["x-frame-options"], "DENY")

    def test_signup_is_disabled_for_self_hosted_instances(self) -> None:
        response = self.client.post(
            "/api/v1/auth/signup",
            json={
                "email": "new@example.com",
                "password": "StrongPass123",
                "display_name": "New User",
            },
        )
        self.assertEqual(response.status_code, 410)

    def test_setup_creates_admin_once_and_logs_in(self) -> None:
        previous = self.settings.admin_email
        self.settings.admin_email = "setup-admin@example.com"
        try:
            status = self.client.get("/api/v1/setup/status")
            self.assertEqual(status.status_code, 200)
            self.assertTrue(status.json()["needsSetup"])
            self.assertEqual(status.json()["ownerUsername"], "admin")
            self.assertEqual(status.json()["adminEmail"], "setup-admin@example.com")

            created = self.client.post(
                "/api/v1/setup/admin",
                json={
                    "password": "StrongPass123",
                    "display_name": "Setup Admin",
                },
            )
            self.assertEqual(created.status_code, 201)
            self.assertEqual(created.json()["status"], "configured")
            self.assertIn("bb_session", created.cookies)

            configured_status = self.client.get("/api/v1/setup/status")
            self.assertFalse(configured_status.json()["needsSetup"])
            self.assertEqual(configured_status.json()["adminEmail"], "")

            duplicate = self.client.post(
                "/api/v1/setup/admin",
                json={
                    "password": "StrongPass123",
                    "display_name": "Setup Admin",
                },
            )
            self.assertEqual(duplicate.status_code, 409)
        finally:
            self.settings.admin_email = previous

    def test_login_uses_generic_error_for_missing_user(self) -> None:
        response = self.client.post(
            "/api/v1/auth/login",
            json={"email": "missing@example.com", "password": "StrongPass123"},
        )
        self.assertEqual(response.status_code, 401)
        self.assertEqual(
            response.json()["detail"], "Invalid username/email or password"
        )

    def test_owner_can_login_with_configured_username_alias(self) -> None:
        app = import_module("berrybrain_api.main").app
        self._create_user("admin@example.com")
        previous = self.settings.owner_username
        self.settings.owner_username = "brain-owner"
        try:
            client = TestClient(app)
            response = client.post(
                "/api/v1/auth/login",
                json={
                    "email": "brain-owner",
                    "password": "StrongPass123",
                    "remember_me": False,
                },
            )
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["status"], "authenticated")
            self.assertEqual(response.json()["user"]["email"], "admin@example.com")
        finally:
            self.settings.owner_username = previous

    def test_owner_is_signed_in_automatically_only_when_configured(self) -> None:
        app = import_module("berrybrain_api.main").app
        self._create_user("admin@example.com")

        visitor = TestClient(app)
        self.assertEqual(visitor.get("/api/v1/auth/me").status_code, 401)

        previous_environment = self.settings.environment
        self.settings.auto_sign_in_owner = True
        try:
            first = visitor.get("/api/v1/auth/me")
            self.assertEqual(first.status_code, 200)
            self.assertEqual(first.json()["user"]["email"], "admin@example.com")
            self.assertTrue(first.json()["isAdmin"])
            self.assertIn("bb_session", first.cookies)
            self.assertIn("bb_csrf", first.cookies)

            # The session it opened is kept: no new one on every visit.
            second = visitor.get("/api/v1/auth/me")
            self.assertEqual(second.json()["sessionId"], first.json()["sessionId"])
            self.assertNotIn("bb_session", second.cookies)

            # Never in production, even when the setting is left on.
            self.settings.environment = "production"
            self.assertEqual(TestClient(app).get("/api/v1/auth/me").status_code, 401)
        finally:
            self.settings.auto_sign_in_owner = False
            self.settings.environment = previous_environment

    def test_login_respects_remember_me_cookie_lifetime(self) -> None:
        app = import_module("berrybrain_api.main").app
        self._create_user("session-only@example.com")

        session_client = TestClient(app)
        session_login = session_client.post(
            "/api/v1/auth/login",
            json={
                "email": "session-only@example.com",
                "password": "StrongPass123",
                "remember_me": False,
            },
        )
        self.assertEqual(session_login.status_code, 200)
        session_cookies = session_login.headers.get_list("set-cookie")
        self.assertTrue(any("bb_session=" in value for value in session_cookies))
        self.assertFalse(any("Max-Age=" in value for value in session_cookies))

        persistent_client = TestClient(app)
        persistent_login = persistent_client.post(
            "/api/v1/auth/login",
            json={
                "email": "session-only@example.com",
                "password": "StrongPass123",
                "remember_me": True,
            },
        )
        self.assertEqual(persistent_login.status_code, 200)
        persistent_cookies = persistent_login.headers.get_list("set-cookie")
        self.assertTrue(any("Max-Age=2592000" in value for value in persistent_cookies))

    def _create_user(
        self,
        email: str,
        password: str = "StrongPass123",
        *,
        verified: bool = True,
        two_factor: bool = False,
    ) -> None:
        from berrybrain_api.database import SessionLocal
        from berrybrain_api.models import UserRecord
        from berrybrain_api.security import hash_password, normalize_email

        email = normalize_email(email)
        with SessionLocal() as session:
            user = session.execute(
                select(UserRecord).where(UserRecord.email == email)
            ).scalar_one_or_none()
            if user is None:
                user = UserRecord(email=email, display_name=email.split("@", 1)[0])
                session.add(user)
            user.password_hash = hash_password(password, self.settings.session_secret)
            user.email_verified = verified
            user.two_factor_enabled = two_factor
            user.locked_until = None
            user.force_password_reset = False
            user.failed_login_count = 0
            session.commit()

    def _authenticated_client(
        self, email: str, password: str = "StrongPass123"
    ) -> tuple[TestClient, str]:
        app = import_module("berrybrain_api.main").app
        client = TestClient(app)
        login = client.post(
            "/api/v1/auth/login",
            json={"email": email, "password": password},
        )
        self.assertEqual(login.status_code, 200, login.text)
        self.assertEqual(login.json()["status"], "authenticated")
        return client, login.json()["csrfToken"]

    def test_admin_requires_session_and_configured_email(self) -> None:
        app = import_module("berrybrain_api.main").app
        unauthenticated = TestClient(app)
        denied = unauthenticated.get("/api/v1/admin/users")
        self.assertEqual(denied.status_code, 401)

        self._create_user("user@example.com")
        user_client = TestClient(app)
        login = user_client.post(
            "/api/v1/auth/login",
            json={"email": "user@example.com", "password": "StrongPass123"},
        )
        self.assertEqual(login.status_code, 200)
        self.assertEqual(login.json()["status"], "authenticated")
        forbidden = user_client.get("/api/v1/admin/users")
        self.assertEqual(forbidden.status_code, 403)

        self._create_user("admin@example.com")
        admin_client = TestClient(app)
        admin_login = admin_client.post(
            "/api/v1/auth/login",
            json={"email": "admin@example.com", "password": "StrongPass123"},
        )
        self.assertEqual(admin_login.status_code, 200)
        allowed = admin_client.get("/api/v1/admin/users")
        self.assertEqual(allowed.status_code, 200)
        self.assertIn("users", allowed.json())

    def test_admin_mutation_requires_explicit_csrf_header(self) -> None:
        app = import_module("berrybrain_api.main").app
        self._create_user("admin@example.com")
        self._create_user("target@example.com")

        admin_client = TestClient(app)
        login = admin_client.post(
            "/api/v1/auth/login",
            json={"email": "admin@example.com", "password": "StrongPass123"},
        )
        self.assertEqual(login.status_code, 200)
        csrf = login.json()["csrfToken"]

        users = admin_client.get("/api/v1/admin/users").json()["users"]
        target_id = next(
            user["id"] for user in users if user["email"] == "target@example.com"
        )

        missing_header = admin_client.post(
            f"/api/v1/admin/users/{target_id}/lock",
            json={"reason": "test"},
        )
        self.assertEqual(missing_header.status_code, 403)

        allowed = admin_client.post(
            f"/api/v1/admin/users/{target_id}/lock",
            json={"reason": "test"},
            headers={"X-CSRF-Token": csrf},
        )
        self.assertEqual(allowed.status_code, 200)

    def test_settings_require_owner_session_and_csrf(self) -> None:
        app = import_module("berrybrain_api.main").app
        self._create_user("admin@example.com")

        anonymous = TestClient(app)
        self.assertEqual(anonymous.get("/api/v1/settings").status_code, 401)
        self.assertEqual(
            anonymous.put(
                "/api/v1/settings/ai_api_key", json={"value": "not-a-real-key"}
            ).status_code,
            401,
        )

        owner = TestClient(app)
        login = owner.post(
            "/api/v1/auth/login",
            json={
                "email": "admin@example.com",
                "password": "Strong" + "Pass123",
            },
        )
        csrf = login.json()["csrfToken"]
        self.assertEqual(
            owner.put(
                "/api/v1/settings/ai_api_key", json={"value": "not-a-real-key"}
            ).status_code,
            403,
        )
        saved = owner.put(
            "/api/v1/settings/ai_api_key",
            json={"value": "not-a-real-key"},
            headers={"X-CSRF-Token": csrf},
        )
        self.assertEqual(saved.status_code, 200)
        batch = owner.put(
            "/api/v1/settings/batch",
            json={"values": {"ai_provider": "local", "ollama_model": "qwen3:8b"}},
            headers={"X-CSRF-Token": csrf},
        )
        self.assertEqual(batch.status_code, 200)
        self.assertEqual(batch.json()["count"], 2)

    def test_admin_profile_crud_requires_admin_and_csrf(self) -> None:
        app = import_module("berrybrain_api.main").app
        self._create_user("admin@example.com")

        unauthenticated = TestClient(app)
        denied = unauthenticated.get("/api/v1/admin/profiles")
        self.assertEqual(denied.status_code, 401)

        admin_client = TestClient(app)
        login = admin_client.post(
            "/api/v1/auth/login",
            json={"email": "admin@example.com", "password": "StrongPass123"},
        )
        self.assertEqual(login.status_code, 200)
        csrf = login.json()["csrfToken"]

        missing_csrf = admin_client.post(
            "/api/v1/admin/profiles",
            json={"name": "Research", "slug": "research", "vault_subpath": "research"},
        )
        self.assertEqual(missing_csrf.status_code, 403)

        created = admin_client.post(
            "/api/v1/admin/profiles",
            json={"name": "Research", "slug": "research", "vault_subpath": "research"},
            headers={"X-CSRF-Token": csrf},
        )
        self.assertEqual(created.status_code, 201)
        profile_id = created.json()["profile"]["id"]

        for unsafe_path in (
            "../outside",
            "/absolute",
            "research/../outside",
            "research//notes",
            "research\\notes",
            "C:private",
        ):
            rejected = admin_client.patch(
                f"/api/v1/admin/profiles/{profile_id}",
                json={"vault_subpath": unsafe_path},
                headers={"X-CSRF-Token": csrf},
            )
            self.assertEqual(rejected.status_code, 422, unsafe_path)
        unchanged = admin_client.get("/api/v1/admin/profiles")
        self.assertEqual(unchanged.status_code, 200)
        self.assertEqual(
            next(
                item
                for item in unchanged.json()["profiles"]
                if item["id"] == profile_id
            )["vaultSubpath"],
            "research",
        )

        rejected_create = admin_client.post(
            "/api/v1/admin/profiles",
            json={"name": "Unsafe", "slug": "unsafe", "vault_subpath": "../outside"},
            headers={"X-CSRF-Token": csrf},
        )
        self.assertEqual(rejected_create.status_code, 422)

        duplicate = admin_client.post(
            "/api/v1/admin/profiles",
            json={"name": "Research 2", "slug": "research", "vault_subpath": ""},
            headers={"X-CSRF-Token": csrf},
        )
        self.assertEqual(duplicate.status_code, 409)

        archived = admin_client.post(
            f"/api/v1/admin/profiles/{profile_id}/archive",
            json={"reason": "test"},
            headers={"X-CSRF-Token": csrf},
        )
        self.assertEqual(archived.status_code, 200)
        self.assertEqual(archived.json()["profile"]["status"], "archived")

    def test_account_security_lifecycle_persists_and_revokes_sessions(self) -> None:
        self._create_user("lifecycle@example.com")
        client, csrf = self._authenticated_client("lifecycle@example.com")
        headers = {"X-CSRF-Token": csrf}

        me = client.get("/api/v1/auth/me")
        self.assertEqual(me.status_code, 200)
        self.assertFalse(me.json()["isAdmin"])

        profile = client.patch(
            "/api/v1/auth/me",
            json={"display_name": "Lifecycle User"},
            headers=headers,
        )
        self.assertEqual(profile.status_code, 200)
        self.assertEqual(profile.json()["user"]["displayName"], "Lifecycle User")

        wrong_password = client.post(
            "/api/v1/auth/change-password",
            json={
                "current_password": "WrongPass123!",
                "new_password": "ReplacementPass123!",
            },
            headers=headers,
        )
        self.assertEqual(wrong_password.status_code, 400)

        changed = client.post(
            "/api/v1/auth/change-password",
            json={
                "current_password": self._lifecycle_password(),
                "new_password": self._lifecycle_password(replacement=True),
            },
            headers=headers,
        )
        self.assertEqual(changed.status_code, 200)
        self.assertEqual(changed.json()["status"], "password_changed")

        replacement_client, replacement_csrf = self._authenticated_client(
            "lifecycle@example.com", self._lifecycle_password(replacement=True)
        )
        replacement_headers = {"X-CSRF-Token": replacement_csrf}
        changed_email = replacement_client.post(
            "/api/v1/auth/change-email",
            json={
                "password": self._lifecycle_password(replacement=True),
                "email": "lifecycle-renamed@example.com",
            },
            headers=replacement_headers,
        )
        self.assertEqual(changed_email.status_code, 200)
        self.assertEqual(changed_email.json()["status"], "email_changed")
        renamed_csrf = changed_email.json()["csrfToken"]
        renamed_me = replacement_client.get("/api/v1/auth/me")
        self.assertEqual(
            renamed_me.json()["user"]["email"], "lifecycle-renamed@example.com"
        )

        two_factor = replacement_client.post(
            "/api/v1/auth/2fa",
            json={
                "password": self._lifecycle_password(replacement=True),
                "enabled": True,
            },
            headers={"X-CSRF-Token": renamed_csrf},
        )
        self.assertEqual(two_factor.status_code, 200)
        self.assertTrue(two_factor.json()["user"]["twoFactorEnabled"])

        logout_all = replacement_client.post(
            "/api/v1/auth/logout-all",
            headers={"X-CSRF-Token": renamed_csrf},
        )
        self.assertEqual(logout_all.status_code, 200)
        self.assertGreaterEqual(logout_all.json()["revokedSessions"], 1)
        self.assertEqual(replacement_client.get("/api/v1/auth/me").status_code, 401)

    def test_admin_user_management_lifecycle_is_audited(self) -> None:
        self._create_user("admin@example.com")
        admin, csrf = self._authenticated_client("admin@example.com")
        headers = {"X-CSRF-Token": csrf}

        created = admin.post(
            "/api/v1/admin/users",
            json={
                "email": "managed@example.com",
                "password": "ManagedPass123!",
                "display_name": "Managed User",
                "email_verified": True,
                "two_factor_enabled": False,
            },
            headers=headers,
        )
        self.assertEqual(created.status_code, 201, created.text)
        user_id = created.json()["user"]["id"]

        updated = admin.patch(
            f"/api/v1/admin/users/{user_id}",
            json={"display_name": "Managed Updated", "two_factor_enabled": True},
            headers=headers,
        )
        self.assertEqual(updated.status_code, 200)
        self.assertTrue(updated.json()["user"]["twoFactorEnabled"])

        locked = admin.post(
            f"/api/v1/admin/users/{user_id}/lock",
            json={"reason": "security test"},
            headers=headers,
        )
        self.assertEqual(locked.status_code, 200)
        self.assertIsNotNone(locked.json()["user"]["lockedUntil"])
        unlocked = admin.post(
            f"/api/v1/admin/users/{user_id}/unlock",
            json={"reason": "security test complete"},
            headers=headers,
        )
        self.assertEqual(unlocked.status_code, 200)
        self.assertIsNone(unlocked.json()["user"]["lockedUntil"])

        password = admin.post(
            f"/api/v1/admin/users/{user_id}/set-password",
            json={"password": "ManagedReplacement123!"},
            headers=headers,
        )
        self.assertEqual(password.status_code, 200)
        forced = admin.post(
            f"/api/v1/admin/users/{user_id}/force-password-reset",
            json={"reason": "rotation policy"},
            headers=headers,
        )
        self.assertEqual(forced.status_code, 200)
        self.assertTrue(forced.json()["user"]["forcePasswordReset"])
        revoked = admin.post(
            f"/api/v1/admin/users/{user_id}/revoke-sessions",
            json={"reason": "security test"},
            headers=headers,
        )
        self.assertEqual(revoked.status_code, 200)

        events = admin.get("/api/v1/admin/audit-events", params={"limit": 500})
        self.assertEqual(events.status_code, 200)
        actions = {event["action"] for event in events.json()["events"]}
        self.assertTrue(
            {
                "ADMIN_USER_CREATED",
                "ADMIN_USER_UPDATED",
                "ADMIN_USER_LOCKED",
                "ADMIN_USER_UNLOCKED",
                "ADMIN_PASSWORD_SET",
                "ADMIN_FORCE_PASSWORD_RESET",
                "ADMIN_SESSIONS_REVOKED",
            }.issubset(actions)
        )

        deleted = admin.delete(f"/api/v1/admin/users/{user_id}", headers=headers)
        self.assertEqual(deleted.status_code, 200)
        self.assertEqual(deleted.json()["status"], "deleted")


if __name__ == "__main__":
    unittest.main()
