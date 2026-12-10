# Получение списка оборудования сотрудника по email

Как получить список КЕ (оборудования), закреплённого за сотрудником, зная
только его адрес электронной почты. Два способа — для внутреннего клиента
(пользовательский вход) и для внешней системы (сервисный JWT).

Связь «сотрудник ↔ оборудование» в CMDB двухканальная, эндпоинты учитывают
оба канала автоматически:

1. формальная ссылка `CI.employee_id → Employee.id` (проставляется при
   перемещении КЕ и при сохранении карточки);
2. текстовый ответственный `CI.managed_by` = ФИО сотрудника (КЕ, заведённые
   до появления сотрудника в справочнике).

---

## Способ 1. Внутренний API — `GET /api/employees/by-email/{email}/cis`

### Аутентификация

Заголовок `Authorization: Bearer <user_jwt>` — токен пользовательского входа
(`POST /api/auth/login`). Доступно **любой аутентифицированной роли**
(admin / engineer / helpdesk). Без токена — `401`.

### Параметры

| Параметр | Где | Тип | По умолчанию | Описание |
|---|---|---|---|---|
| `email` | path | string | — | Адрес электронной почты сотрудника |
| `page` | query | int ≥ 1 | `1` | Номер страницы |
| `page_size` | query | int | `50` | Размер страницы |

### Семантика сопоставления email

- **Точное совпадение без учёта регистра**: `Petrov_P@example.COM` найдёт
  `petrov_p@example.com`.
- **Подстрока НЕ ищется**: `petrov_p` (без домена) → `404`. Это отличие от
  параметра `q` в `GET /api/employees`, где поиск нестрогий.
- Если email встречается у **нескольких** сотрудников (данные AD не
  гарантируют уникальность), возвращается `409` — уточните сотрудника по
  `id` через `GET /api/employees?q=<email>`.

### Успешный ответ — `200 OK`, `Page[CIOut]`

```json
{
  "items": [
    {
      "id": 159,
      "name": " 27\" Монитор Xiaomi Monitor A27i",
      "ci_type_id": 13,
      "status": "in_service",
      "description": "!!!! КПП Изобильный",
      "attributes": {
        "inv": "МПЗ07_00541",
        "model": "A27i",
        "bu_cod": "БП-00019214",
        "screen": "27",
        "locations": "Изобильный",
        "manufacturer": "Xiaomi"
      },
      "zabbix_host_id": null,
      "managed_by": "Петров Константин Владимирович",
      "employee_id": 40,
      "employee": {
        "id": 40,
        "full_name": "Петров Константин Владимирович"
      },
      "created_at": "2026-10-20T06:37:29.633574Z",
      "updated_at": "2026-12-08T12:53:56.848029Z"
    }
  ],
  "total": 158,
  "page": 1,
  "page_size": 50
}
```

Поля строки `items[]` (КЕ):

| Поле | Тип | Описание |
|---|---|---|
| `id` | int | Id КЕ в реестре |
| `name` | string | Наименование |
| `ci_type_id` | int | Id типа КЕ (справочник `GET /api/ci/types`) |
| `status` | string | `purchased` / `deployment` / `in_service` / `repair` / `archive` |
| `description` | string\|null | Описание |
| `attributes` | object | Атрибуты КЕ (JSONB): `inv` (инв. номер), `model`, `bu_cod` (код по БУ), `locations` и др. — состав зависит от типа КЕ |
| `zabbix_host_id` | string\|null | Hostid в Zabbix, если синхронизирован |
| `managed_by` | string\|null | Текстовый ответственный (ФИО) |
| `employee_id` | int\|null | Формальная ссылка на сотрудника |
| `employee` | object\|null | `{id, full_name}` — сотрудник, если ссылка проставлена |
| `created_at`, `updated_at` | datetime (UTC) | Даты создания/изменения |

Корневой объект: `items` (строка страницы), `total` (всего КЕ у сотрудника
под фильтром), `page`, `page_size`.

### Ошибки

| Код | Когда | Тело |
|---|---|---|
| `401` | Нет/просрочен пользовательский токен | `{"detail": ...}` |
| `404` | Сотрудник с таким email не найден (в т.ч. запрос подстрокой) | `{"detail": "Сотрудник с таким email не найден"}` |
| `409` | Email у нескольких сотрудников | `{"detail": "Email встречается у N сотрудников — уточните сотрудника по id (/api/employees?q=...)"}` |
| `422` | Пустой email (только пробелы) | `{"detail": "email: пустое значение"}` |

### Пример

```bash
TOK=$(curl -s -X POST -H 'Content-Type: application/json' \
  http://localhost:8010/api/auth/login \
  -d '{"username":"admin","password":"cmdb-dev-pass"}' \
  | python3 -c 'import json,sys;print(json.load(sys.stdin)["access_token"])')

curl -H "Authorization: Bearer $TOK" \
  "http://localhost:8010/api/employees/by-email/petrov_kv@ptgs.ru/cis?page_size=100"
```

---

## Способ 2. Интеграционный API — `GET /api/integration/v1/cis?employee_email=...`

Для внешних систем: сервисный JWT со scope `ci:read`, пользовательский вход
не требуется. Выпуск/ротация токена — в `guide_integration.md` (разделы 1, 4).

### Параметры

| Параметр | Тип | По умолчанию | Описание |
|---|---|---|---|
| `employee_email` | string | — | Точный email сотрудника (без учёта регистра); резолвится в `employee_id` по справочнику |
| `status` | CSV | — | Фильтр статусов: `purchased,deployment,in_service,repair,archive` |
| `updated_since` | ISO 8601 | — | Только КЕ, изменённые не раньше момента |
| `page` | int ≥ 1 | `1` | Страница |
| `page_size` | int 1…200 | `50` | Размер страницы |

`employee_email` можно комбинировать с `managed_by` / `employee_id`
(объединение по AND); хотя бы один из трёх идентификаторов обязателен.
Важно: интеграционный фильтр работает **только по формальной ссылке**
`CI.employee_id` — текстовый fallback `managed_by` здесь не подмешивается
(в отличие от способа 1).

### Успешный ответ — `200 OK`, `Page[IntegrationCIOut]`

Минимальный набор полей (состав управляется scope-полем токена):

```json
{
  "items": [
    {
      "id": 159,
      "name": " 27\" Монитор Xiaomi Monitor A27i",
      "type": "monitor",
      "status": "in_service",
      "managed_by": "Петров Константин Владимирович",
      "inv": "МПЗ07_00541",
      "location": "Изобильный",
      "ip": null
    }
  ],
  "total": 158,
  "page": 1,
  "page_size": 50
}
```

| Поле | Описание |
|---|---|
| `id`, `name`, `type`, `status`, `managed_by`, `inv`, `location` | Отдаются всегда |
| `ip` | PII: `null`, если поле `ip` не включено в `fields` сервисного токена |

### Ошибки

| Код | Когда |
|---|---|
| `401` | Нет сервисного токена / токен отозван / пользовательский JWT вместо сервисного |
| `422` | Не передан ни один идентификатор; неизвестный email; email у нескольких сотрудников; пустое значение; неизвестный `status`; `page_size` вне диапазона |
| `429` | Превышен лимит запросов на токен |

### Пример

```bash
curl -H "Authorization: Bearer $TOK" \
  "https://cmdb.example.local/api/integration/v1/cis?employee_email=petrov_kv@ptgs.ru"
```

---

## Какой способ выбрать

| | Способ 1 (внутренний) | Способ 2 (интеграционный) |
|---|---|---|
| Кем используется | UI, скрипты под логином пользователя | Внешние системы (1С, Zabbix-боты и т.п.) |
| Аутентификация | Пользовательский Bearer (любая роль) | Сервисный JWT, scope `ci:read` |
| Ответ | Полный `CIOut` (атрибуты, employee, даты) | Минимальный `IntegrationCIOut` |
| Fallback `managed_by` | Да | Нет (только `employee_id`) |
| Дубликат email | `409` | `422` |

## Известные ограничения

- `Employee.email` может быть `NULL` (сотрудники из AD без атрибута `mail`) —
  такой сотрудник по email не найдётся никогда; используйте поиск по ФИО.
- Печать ведомости по сотруднику (реквизиты организации, до 2000 позиций):
  `GET /api/employees/{id}/report` — id берите из ответа поиска
  `GET /api/employees?q=<email>`.
- Индекс по `lower(email)` не создавался: справочник сотрудников мал
  (~100 записей), последовательное сканирование дёшево. При росте справочника
  до десятков тысяч записей имеет смысл добавить partial-индекс
  `ON employee (lower(email)) WHERE email IS NOT NULL`.