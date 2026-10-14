# CMDB Portal — типовые операции (make-обёртки над docker compose).
SHELL := /bin/bash
COMPOSE := docker compose -f docker-compose.yml
COMPOSE_TEST := docker compose -f docker-compose.yml -f docker-compose.test.yml
COMPOSE_MON := docker compose -f docker-compose.yml -f docker-compose.monitoring.yml

.DEFAULT_GOAL := help

.PHONY: help ca cert up down build migrate seed test monitoring backup restore logs ps

help: ## Показать список команд
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

ca: ## Создать корневой УЦ (один раз)
	./infra/ca/gen_ca.sh

cert: ## Выпустить/перевыпустить серверный сертификат (FORCE=1 make cert)
	FORCE=$(FORCE) ./infra/gen_cert.sh

up: ## Поднять основной стек
	$(COMPOSE) up -d --build

down: ## Остановить стек
	$(COMPOSE) down

build: ## Пересобрать образы
	$(COMPOSE) build

migrate: ## Применить миграции Alembic
	$(COMPOSE) run --rm backend alembic upgrade head

seed: ## Засеять справочники и пользователей (пароль: SEED_USER_PASSWORD; в проде только он)
	$(COMPOSE) run --rm backend python -m app.seed

test: ## Запустить pytest (изолированная cmdb_test)
	$(COMPOSE_TEST) run --rm tests

monitoring: ## Поднять Prometheus + Grafana
	$(COMPOSE_MON) up -d

backup: ## Ручной бэкап PostgreSQL -> ./backups
	./infra/backup/backup.sh

restore: ## Восстановить из дампа: make restore FILE=backups/xxx.sql.gz
	./infra/backup/restore.sh $(FILE)

logs: ## Логи основного стека
	$(COMPOSE) logs -f --tail=100

ps: ## Статус контейнеров
	$(COMPOSE) ps
