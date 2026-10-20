// Словарь полей QR-кода КЕ: подписи стандартных полей и частых атрибутов.
// Любые другие ключи атрибутов тоже разрешены — в настройках добавляются
// свободным вводом (режим Select tags). Порядок списка = порядок строк в QR.

// Дефолт совпадает с историческим набором карточки КЕ.
export const CI_QR_DEFAULT_FIELDS = [
  'inv',
  'name',
  'description',
  'managed_by',
  'serial',
];

// Подписи частых атрибутов, когда у типа ключ в конструкторе не заведён.
export const CI_QR_ATTR_LABELS = {
  inv: 'Инвентарный номер',
  inventory_no: 'Инвентарный номер (ex-ключ)',
  inv_no: 'Инвентарный номер',
  serial: 'Серийный номер',
  sn: 'Серийный номер',
  ip: 'IP-адрес',
  dns: 'DNS-имя',
  os: 'Операционная система',
  locations: 'Локация',
  location: 'Локация',
  model: 'Модель',
  vendor: 'Вендор',
  version: 'Версия',
};

// Опции селекта в настройках: value — ключ поля, label — человекочитаемая
// подпись (стандартные поля и частые атрибуты раздельными группами).
export const CI_QR_FIELD_OPTIONS = [
  { value: 'id', label: 'ID КЕ' },
  { value: 'name', label: 'Имя' },
  { value: 'type', label: 'Тип КЕ' },
  { value: 'status', label: 'Статус' },
  { value: 'description', label: 'Описание' },
  { value: 'managed_by', label: 'Ответственный' },
  { value: 'inv', label: 'Инвентарный номер (в конце — ID КЕ)' },
  ...Object.entries(CI_QR_ATTR_LABELS)
    .filter(([key]) => key !== 'inv' && key !== 'inventory_no' && key !== 'inv_no')
    .map(([key, label]) => ({ value: key, label: `Атрибут: ${label}` })),
];
