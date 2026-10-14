// Человекочитаемые метки и цвета из моделей backend'а.

export const STATUS_META = {
  purchased: { label: 'Закуплено', color: 'default', hex: '#d9d9d9' },
  deployment: { label: 'Внедрение', color: 'processing', hex: '#1677ff' },
  in_service: { label: 'В эксплуатации', color: 'success', hex: '#52c41a' },
  repair: { label: 'В ремонте', color: 'warning', hex: '#faad14' },
  archive: { label: 'Архив', color: 'default', hex: '#bfbfbf' },
};

// R4-5: русские метки severity (Zabbix-уровни)
export const SEVERITY_META = {
  disaster: { label: 'Катастрофа', color: 'red' },
  high: { label: 'Высокая', color: 'volcano' },
  average: { label: 'Средняя', color: 'gold' },
  warning: { label: 'Предупреждение', color: 'yellow' },
  info: { label: 'Информация', color: 'blue' },
};

// ИТ-Активы (ITAM): статусы жизненного цикла и категории
export const ASSET_STATUS_META = {
  planned: { label: 'Планируется', color: 'orange', hex: '#faad14' },
  in_use: { label: 'В эксплуатации', color: 'green', hex: '#52c41a' },
  retired: { label: 'Списан', color: 'default', hex: '#bfbfbf' },
};

export const ASSET_CATEGORY_LABELS = {
  equipment: 'Оборудование',
  service: 'Сервис',
  purchase: 'Закупка',
  other: 'Прочее',
};

export const ACTION_LABELS = {
  create: 'Создание',
  update: 'Изменение',
  delete: 'Удаление',
  mapping: 'Маппинг',
  login: 'Вход',
  login_failed: 'Ошибка входа',
};

export const ROLE_LABELS = {
  admin: 'Администратор',
  engineer: 'Инженер ИТ',
  viewer: 'Хелпдеск',
};

export const ROLE_COLORS = { admin: 'red', engineer: 'blue', viewer: 'green' };

// R4-8: единый источник — GET /api/ci/meta (Topology/CITypes читают его).
// Локальные словари ниже — фолбак до ответа метаэндпоинта и тип-безопасность
// при офлайне бэка; расхождение ловится smoke-проверкой легенды.
// Типы КЕ в графе топологии (ТЗ 4.6) — цвет узла по типу
export const GRAPH_TYPE_META = {
  business_service: { label: 'Бизнес-сервис', color: '#722ed1' },
  software: { label: 'ПО', color: '#1677ff' },
  server: { label: 'Сервер', color: '#13c2c2' },
  network_device: { label: 'Сетевое устройство', color: '#52c41a' },
};

// P2-5: типы связей в топологии — русские метки и цвета рёбер (легенда)
export const EDGE_TYPE_META = {
  runs_on: { label: 'работает на', color: '#1677ff' },
  uses: { label: 'использует', color: '#722ed1' },
  connected_to: { label: 'соединён с', color: '#13c2c2' },
  depends_on: { label: 'зависит от', color: '#faad14' },
  includes: { label: 'включает', color: '#52c41a' },
  hosts: { label: 'размещён на', color: '#eb2f96' },
  part_of: { label: 'часть', color: '#8c8c8c' },
};

export const SW_TYPE_LABELS = { system: 'Системное', application: 'Прикладное' };

export const LICENSE_TYPE_LABELS = {
  personal: 'Персональная',
  pool: 'Пул',
  subscription: 'Подписка',
};

export const SYNC_STATUS_COLORS = {
  success: 'green',
  ok: 'green',
  error: 'red',
  started: 'blue',
  running: 'blue',
};

// R4-5: русские метки статусов синхронизации (раньше в колонке был сырой enum)
export const SYNC_STATUS_LABELS = {
  success: 'успех',
  ok: 'ок',
  error: 'ошибка',
  started: 'запущено',
  running: 'выполняется',
};
