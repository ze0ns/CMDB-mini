FROM python:3.12-slim AS base
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
# Блок 4 аудита: контейнер стартует от непривилегированного пользователя.
# Приложение ничего не пишет на диск (только БД по сети) — прав root не нужны.
RUN groupadd --system app && useradd --system --gid app --home-dir /app app
USER app
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]

# --- Тестовый образ (Этап 7): pytest + httpx. В prod-запуске не используется. ---
# Собирается только сервисом tests (docker-compose.test.yml).
# pytest пишет кэши в /app — тесты работают под root (как и раньше).
FROM base AS test
USER root
COPY requirements-dev.txt ./requirements-dev.txt
RUN pip install --no-cache-dir -r requirements-dev.txt