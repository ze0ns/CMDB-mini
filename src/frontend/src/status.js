// Человекочитаемые метки и цвета из моделей backend'а.

export const STATUS_META = {
  purchased: { label: 'Закуплено', color: 'default', hex: '#d9d9d9' },
  deployment: { label: 'Внедрение', color: 'processing', hex: '#1677ff' },
  in_service: { label: 'В эксплуатации', color: 'success', hex: '#52c41a' },
  repair: { label: 'В ремонте', color: 'warning', hex: '#faad14' },
  archive: { label: 'Архив', color: 'default', hex: '#bfbfbf' },
};

export const SEVERITY_META = {
  disaster: { label: 'Disaster', color: 'red' },
  high: { label: 'High', color: 'volcano' },
  average: { label: 'Average', color: 'gold' },
  warning: { label: 'Warning', color: 'yellow' },
  info: { label: 'Info', color: 'blue' },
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
