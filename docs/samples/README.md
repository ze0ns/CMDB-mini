# Примеры CSV для ручного импорта

Готовые шаблоны для раздела **Администрирование → Синхронизация → «Ручной импорт данных (CSV)»**.

| Файл | Тип импорта (`kind`) | Тип КЕ (`type_code`) |
|---|---|---|
| `ci_import_servers.csv` | КЕ | `server` |
| `ci_import_network_devices.csv` | КЕ | `network_device` |
| `ci_import_workstations.csv` | КЕ | `workstation` |
| `ci_import_business_services.csv` | КЕ | `business_service` |
| `software_import.csv` | ПО | — (каталог ПО и лицензий) |

## Правила формата
- Кодировка **UTF-8** (BOM допускается), разделитель — **запятая**; первая строка — заголовки.
- Обязательные столбцы: `name`, `type_code` (для ПО — только `name`).
- Опциональные служебные столбцы КЕ: `status`, `description`, `managed_by`.
- `status`: `purchased` | `deployment` | `in_service` | `repair` | `archive`.
  Пусто → при создании `purchased`, при обновлении значение не меняется.
- Все остальные столбцы — **ключи атрибутов соответствующего типа КЕ**. Неизвестный
  столбец даёт ошибку строки, поэтому один файл — для одного типа КЕ.
- Существующие записи обновляются по совпадению `name` (точное совпадение).
  Столбцы `id` и `zabbix_host_id` игнорируются.
- Типы КЕ: `server`, `network_device`, `workstation`, `software`, `license`,
  `business_service`. Для ПО (каталог) используется отдельный тип импорта.

## Атрибуты (базовый сид)
- `server`: `ip`, `dns`, `os`, `serial`, `cpu` (целое), `ram_gb` (целое), `virtual` (булево).
- `network_device`: `ip`, `model`, `serial`, `firmware`.
- `workstation`: `ip`, `os`, `serial`, `form_factor` (`tower|laptop|mini|rack`).
- `business_service`: `owner`, `criticality` (`high|medium|low`).
- ПО (каталог): `vendor`, `version`, поле `sw_type` (`system` | `application`).

Булевы значения: `1`/`true`/`yes`/`y`/`да`/`истина`. Целые принимают запятую
как десятичный разделитель (`8,0`).

> Ключи атрибутов могут быть изменены в конструкторе «Администрирование → Типы КЕ»;
> актуальный список — `GET /api/ci/types`.

## Пример ответа импорта
```
Обработано 3, создано 2, обновлено 1, ошибок 0
```
Типичные ошибки в отчёте: «неизвестный тип КЕ '…'», «неизвестный атрибут '…'
для типа '…'», недопустимое значение `select`.
