// Витрина домена картриджей: подписи статусов/слотов/действий.
// B5: статусы — серверная настройка cart_lifecycle; lifecycle.js мутирует
// CART_STATUS_META при bootstrap (дефолты здесь). ЦВЕТА слотов и подписи
// действий остаются статичными. Единый источник для реестра, модалок,
// блока карточки МФУ, дашборда и глобального поиска.

export const CART_STATUS_META = {
  in_stock: { label: 'На складе', color: 'geekblue' },
  in_use: { label: 'В работе', color: 'green' },
  service: { label: 'На заправку', color: 'orange' },
  discarded: { label: 'Списан', color: 'default' },
};

export const CART_COLOR_META = {
  k: { label: 'Чёрный (K)', color: 'default' },
  c: { label: 'Голубой (C)', color: 'cyan' },
  m: { label: 'Пурпурный (M)', color: 'magenta' },
  y: { label: 'Жёлтый (Y)', color: 'gold' },
  mono: { label: 'Моно', color: 'geekblue' },
  waste: { label: 'Отработка', color: 'volcano' },
};

export const CART_ACTION_LABELS = {
  created: 'Оприходован',
  installed: 'Установлен в МФУ',
  removed: 'Снят с МФУ',
  refilled: 'Возвращён с заправки',
  disposed: 'Списан',
  edited: 'Правка данных',
  status_changed: 'Смена статуса',
};

export function cartStatusMeta(key) {
  return CART_STATUS_META[key] || { label: key, color: 'default' };
}

export function cartColorMeta(color) {
  return CART_COLOR_META[color] || { label: color, color: 'default' };
}

// Статусы заявок на закупку (ключи = enum бэкенда).
export const REQ_STATUS_META = {
  draft: { label: 'В закупку', color: 'blue' },
  ordered: { label: 'В закупке', color: 'gold' },
  received: { label: 'Принято', color: 'green' },
  cancelled: { label: 'Отменена', color: 'default' },
};

export function reqStatusMeta(key) {
  return REQ_STATUS_META[key] || { label: key, color: 'default' };
}

export function cartActionLabel(action) {
  return CART_ACTION_LABELS[action] || action;
}
