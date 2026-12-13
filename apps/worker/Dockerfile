FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    BERRYBRAIN_PROMPT_DIR=/app/prompts

WORKDIR /build
RUN apt-get update \
    && apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/*
COPY apps/worker/pyproject.toml apps/worker/constraints.txt /tmp/berrybrain-worker/
RUN mkdir -p /tmp/berrybrain-worker/src/berrybrain_worker \
    && touch /tmp/berrybrain-worker/src/berrybrain_worker/__init__.py \
    && pip install --no-cache-dir -c /tmp/berrybrain-worker/constraints.txt /tmp/berrybrain-worker
COPY apps/worker ./apps/worker
RUN pip install --no-cache-dir --no-deps --force-reinstall ./apps/worker

WORKDIR /app
COPY prompts ./prompts
COPY skills ./skills
COPY scripts/validate-env.sh scripts/prepare-runtime-dirs.sh ./scripts/
RUN mkdir -p /app/data/sqlite /app/data/jobs /app/data/logs /app/data/backups /app/vault

CMD ["sh", "-c", "sh /app/scripts/validate-env.sh worker && sh /app/scripts/prepare-runtime-dirs.sh && python -u -m berrybrain_worker.main"]
