import { useEffect, useMemo, useState } from 'react';
import { Alert, App as AntdApp, Modal, Select, Typography } from 'antd';
import { api } from '../api';

// Массовая очистка одного поля у выбранных КЕ (реестр КЕ).
// Поле выбирается из стандартных nullable-полей и необязательных атрибутов
// типов, представленных в выборе. Обязательные атрибуты исключены: бэкенд
// всё равно вернёт их в failed — здесь просто не предлагаем.
const STD_FIELDS = [
  { value: 'managed_by', label: 'Ответственный' },
  { value: 'description', label: 'Описание' },
  { value: 'inv', label: 'Инвентарный № (inv / inv_no / inventory_no)' },
  { value: 'location', label: 'Локация (location / locations)' },
];
// Ключи, которые закрыты стандартными пунктами — не дублируем в списке атрибутов.
const RESERVED = new Set(['inv', 'inv_no', 'inventory_no', 'location', 'locations']);

function buildOptions(types, cis) {
  const byId = new Map((types ?? []).map((t) => [t.id, t]));
  const selectedTypes = new Set((cis ?? []).map((c) => c.ci_type_id));
  const seen = new Set();
  const attrs = [];
  for (const typeId of selectedTypes) {
    for (const d of byId.get(typeId)?.attribute_defs ?? []) {
      if (d.required || RESERVED.has(d.key) || seen.has(d.key)) continue;
      seen.add(d.key);
      attrs.push({ value: `attr:${d.key}`, label: `${d.label} (${d.key})` });
    }
  }
  // Ключи, оставшиеся от старого конструктора (нет в дефах) — их тоже можно
  // вычистить: удаление из карточки доступно только по одному.
  const orphans = new Set();
  for (const ci of cis ?? []) {
    for (const key of Object.keys(ci.attributes ?? {})) {
      if (RESERVED.has(key) || seen.has(key) || orphans.has(key)) continue;
      const defined = (byId.get(ci.ci_type_id)?.attribute_defs ?? []).some(
        (d) => d.key === key,
      );
      if (!defined) orphans.add(key);
    }
  }
  for (const key of orphans) attrs.push({ value: `attr:${key}`, label: `${key} (нет в конструкторе)` });
  return [...STD_FIELDS, ...attrs];
}

export default function BulkClearFieldModal({ open, ciIds, cis = [], types = [], onClose, onDone }) {
  const { message } = AntdApp.useApp();
  const [field, setField] = useState(undefined);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!open) return;
    setField(undefined);
    setResult(null);
  }, [open]);

  const options = useMemo(() => buildOptions(types, cis), [types, cis]);
  const done = !!result;

  const onClear = async () => {
    if (!field) {
      message.warning('Выберите поле для очистки');
      return;
    }
    setSaving(true);
    try {
      const data = await api('/api/ci/bulk-clear', {
        method: 'POST',
        body: { ci_ids: ciIds, field },
      });
      setResult(data);
      if (data.updated > 0) {
        message.success(`Очищено: ${data.updated}`);
        onDone?.();
      }
    } catch (e) {
      message.error(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={done ? 'Результат очистки' : `Очистка поля (${ciIds.length} КЕ)`}
      okText={done ? 'Готово' : 'Очистить'}
      okButtonProps={done ? undefined : { danger: true }}
      onOk={() => (done ? onClose() : onClear())}
      onCancel={onClose}
      confirmLoading={saving}
      width={560}
      destroyOnHidden
    >
      {done ? (
        <Alert
          type={result.failed?.length ? 'warning' : 'success'}
          showIcon
          message={`Очищено: ${result.updated}${
            result.skipped ? `, уже пусто: ${result.skipped}` : ''
          }${result.failed?.length ? `, не очищено: ${result.failed.length}` : ''}`}
          description={
            result.failed?.length ? (
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {result.failed.map((f) => (
                  <li key={f.ci_id}>
                    {f.ci_name ?? `КЕ #${f.ci_id}`}: {f.error}
                  </li>
                ))}
              </ul>
            ) : (
              'Значения удалены; старые значения остались в журнале аудита.'
            )
          }
        />
      ) : (
        <>
          <Typography.Paragraph type="secondary">
            Значения выбранного поля будут очищены у всех отмеченных КЕ
            ({ciIds.length}). Действие необратимо, но каждое изменение
            фиксируется в журнале аудита.
          </Typography.Paragraph>
          {cis.length > 0 && (
            <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
              В выборке: {cis.slice(0, 5).map((c) => c.name).join(', ')}
              {ciIds.length > 5 ? ` … и ещё ${ciIds.length - 5}` : ''}
            </Typography.Paragraph>
          )}
          <Select
            aria-label="Поле для очистки"
            placeholder="Выберите поле"
            style={{ width: '100%' }}
            value={field}
            onChange={setField}
            options={options}
            showSearch
            optionFilterProp="label"
          />
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
            Обязательные атрибуты и поля «Имя», «Тип», «Статус» не очищаются.
          </Typography.Paragraph>
        </>
      )}
    </Modal>
  );
}
