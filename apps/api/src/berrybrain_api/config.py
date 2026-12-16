import os
from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


def _discover_project_root() -> Path:
    configured = os.getenv("BERRYBRAIN_PROJECT_ROOT", "").strip()
    if configured:
        return Path(configured).expanduser().resolve()

    module_path = Path(__file__).resolve()
    for candidate in module_path.parents:
        if (candidate / "docker-compose.yml").is_file() and (
            candidate / "apps"
        ).is_dir():
            return candidate
    return Path.cwd().resolve()


PROJECT_ROOT = _discover_project_root()


class Settings(BaseSettings):
    environment: str = "local"
    api_host: str = "0.0.0.0"
    api_port: int = 8000
    database_url: str = "sqlite:////app/data/sqlite/berrybrain.db"
    vault_path: Path = Path("/app/vault")
    jobs_path: Path = Path("/app/data/jobs")
    log_path: Path = Path("/app/data/logs")
    vault_watcher_enabled: bool = True
    vault_watcher_interval_seconds: int = 10
    api_token: str = ""
    allowed_hosts: str = "localhost,127.0.0.1,testserver"
    # Attachments travel as base64, a third larger: this fits the default 25 MB.
    max_request_body_bytes: int = 36 * 1024 * 1024
    trust_x_forwarded_for: bool = False
    trusted_proxy_hops: int = Field(default=1, ge=1, le=10)
    cors_origins: str = "http://localhost:3000"
    backup_path: Path = Path("/app/data/backups")
    searxng_url: str = "http://localhost:8888"
    public_app_url: str = "http://localhost:3000"
    backend_url: str = "http://localhost:8000"
    session_secret: str = ""
    session_cookie_name: str = "bb_session"
    session_secure_cookie: bool = False
    csrf_cookie_name: str = "bb_csrf"
    require_auth: bool = True
    donation_url: str = ""
    auth_rate_limit_window_seconds: int = 900
    auth_rate_limit_max_attempts: int = 8
    auth_lockout_minutes: int = 15
    auth_otp_ttl_minutes: int = 10
    auth_otp_resend_cooldown_seconds: int = 60
    admin_email: str = "admin@local.berrybrain"
    owner_username: str = "admin"
    enable_default_owner: bool = False
    default_owner_password: str = ""
    default_owner_force_password_reset: bool = False
    # A visitor without a session is signed in as the owner. Only for demonstration and
    # test instances: whoever reaches the address uses the instance and its AI provider.
    # Refused in production.
    auto_sign_in_owner: bool = False
    attachment_ocr_executable: str = "tesseract"
    attachment_ocr_language: str = "eng"
    attachment_transcription_executable: str = "faster-whisper"
    attachment_transcription_model: str = (
        "/opt/berrybrain/models/faster-whisper-tiny.en"
    )
    attachment_extractor_timeout_seconds: int = 300
    # Local models (Ollama). The context is allocated in memory by the server.
    ollama_num_ctx: int = Field(default=8192, ge=2048, le=262_144)
    local_ai_timeout: int = Field(default=300, ge=30, le=3600)
    flow_context_token_budget: int = 8192
    flow_recent_turns: int = 6

    smtp_host: str = Field(default="", validation_alias="SMTP_HOST")
    smtp_port: int = Field(default=587, validation_alias="SMTP_PORT")
    smtp_user: str = Field(default="", validation_alias="SMTP_USER")
    smtp_password: str = Field(default="", validation_alias="SMTP_PASSWORD")
    smtp_from: str = Field(default="", validation_alias="SMTP_FROM")
    support_email: str = ""
    hipporag_url: str = "http://localhost:8000"
    hipporag_service_token: str = ""

    model_config = SettingsConfigDict(
        env_prefix="BERRYBRAIN_",
        env_file=PROJECT_ROOT / ".env",
        extra="ignore",
    )


@lru_cache
def get_settings() -> Settings:
    return Settings()
