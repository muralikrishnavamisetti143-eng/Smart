from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    APP_NAME: str = "Hospital HRMS API"
    APP_ENV: str = "development"
    DEBUG: bool = False
    API_PREFIX: str = "/api/v1"
    CORS_ORIGINS: str = ""
    ORG_TIMEZONE: str = "Asia/Kolkata"
    DEFAULT_CURRENCY: str = "INR"
    # Custom domains: companies get <subdomain>.<APP_BASE_DOMAIN>; their own domain must CNAME to APP_CNAME_TARGET
    APP_BASE_DOMAIN: str = "hrms.example.com"
    APP_CNAME_TARGET: str = "app.hrms.example.com"

    MONGO_URI: str = "mongodb://localhost:27017"
    MONGO_DB: str = "hospital_hrms"
    MONGO_TRANSACTIONS: bool = False

    JWT_SECRET: str
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_MINUTES: int = 30
    REFRESH_TOKEN_DAYS: int = 7
    PASSWORD_MIN_LENGTH: int = 8
    MAX_FAILED_LOGINS: int = 5
    LOCKOUT_MINUTES: int = 15
    OTP_TTL_MINUTES: int = 10

    FIELD_ENCRYPTION_KEY: str
    SIGNING_SECRET: str

    STORAGE_BACKEND: str = "local"
    STORAGE_LOCAL_PATH: str = "./storage"
    MAX_UPLOAD_MB: int = 10
    ALLOWED_UPLOAD_TYPES: str = "application/pdf,image/jpeg,image/png"
    SIGNED_URL_SECONDS: int = 300
    S3_ENDPOINT: str = ""
    S3_BUCKET: str = ""
    S3_ACCESS_KEY: str = ""
    S3_SECRET_KEY: str = ""
    S3_REGION: str = ""

    SMTP_HOST: str = ""
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_FROM: str = "hrms@example.com"
    SMTP_TLS: bool = True

    SMS_PROVIDER_URL: str = ""
    SMS_API_KEY: str = ""
    PUSH_PROVIDER_KEY: str = ""

    SCHEDULER_ENABLED: bool = True
    RATE_LIMIT_ENABLED: bool = True

    SEED_ADMIN_EMAIL: str = "admin@hospital.local"
    SEED_ADMIN_PASSWORD: str = ""
    SEED_PLATFORM_EMAIL: str = "superadmin@hrms.local"   # first platform Super Admin (manages companies)
    SEED_PLATFORM_PASSWORD: str = ""                     # empty = same as SEED_ADMIN_PASSWORD
    DEMO_PASSWORD: str = ""  # shared login password for `python -m app.seed_demo` users (dev/demo databases only)

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]

    @property
    def allowed_upload_types(self) -> set[str]:
        return {t.strip() for t in self.ALLOWED_UPLOAD_TYPES.split(",") if t.strip()}


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
