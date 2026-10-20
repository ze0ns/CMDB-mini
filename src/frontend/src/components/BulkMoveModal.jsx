import { useEffect, useState } from 'react';
import {
  App as AntdApp,
  Alert,
  DatePicker,
  Divider,
  Form,
  Input,
  Modal,
  Space,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import { api } from '../api';
import EmployeeCisSummary from './EmployeeCisSummary';
import SearchSelect from './SearchSelect';
import useDirtyClose from '../hooks/useDirtyClose';
import { toISODate } from '../lib/format';

// Групповое перемещение КЕ на одного сотрудника (карточка КЕ, одиночное
// перемещение — см. MoveModal в CICard). Реквизиты акта общие для группы;
// на каждую КЕ создаётся своё перемещение и печатается свой акт.
// Пропущенные КЕ (уже за этим сотрудником / не найдены) не блокируют
// остальные — показываются списком в предупреждении.
export default function BulkMoveModal({ open, ciIds, onClose, onDone, cis = [] }) {
  const { message } = AntdApp.useApp();
  const [form] = Form.useForm();
  const requestClose = useDirtyClose(form); // R4-4
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  // выбранный сотрудник — показываем, что на нём уже числится
  const toEmpId = Form.useWatch('to_employee_id', form);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    form.resetFields();
    setResult(null);
    form.setFieldsValue({ act_date: dayjs() });
    // основание по умолчанию — из реквизитов организации (как в одиночном move)
    api('/api/admin/integrations/org')
      .then((org) => {
        if (!cancelled && org?.basis) form.setFieldsValue({ reason: org.basis });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, form]);

  const done = !!(result && result.moved.length);

  const onFinish = async (values) => {
    setSaving(true);
    try {
      const data = await api('/api/ci/move/bulk', {
        method: 'POST',
        body: {
          ci_ids: ciIds,
          to_employee_id: values.to_employee_id,
          comment: values.comment || null,
          act_number: values.act_number || null,
          act_date: toISODate(values.act_date) ?? null,
          reason: values.reason || null,
          condition: values.condition || null,
        },
      });
      setResult(data);
      if (data.moved.length) {
        message.success(`Перемещено: ${data.moved.length}`);
        onDone();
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
      title={done ? 'Результат группового перемещения' : `Групповое перемещение (${ciIds.length} КЕ)`}
      okText={done ? 'Готово' : 'Переместить'}
      onOk={() => (done ? onClose() : form.submit())}
      onCancel={() => requestClose(onClose)}
      confirmLoading={saving}
      width={560}
      destroyOnHidden
    >
      {done ? (
        <Alert
          type={result.failed.length ? 'warning' : 'success'}
          showIcon
          message={`Перемещено: ${result.moved.length}${
            result.failed.length ? `, пропущено: ${result.failed.length}` : ''
          }`}
          description={
            result.failed.length ? (
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {result.failed.map((f) => (
                  <li key={f.ci_id}>
                    {f.ci_name ?? `КЕ #${f.ci_id}`}: {f.error}
                  </li>
                ))}
              </ul>
            ) : (
              'Акт печатается по каждой КЕ — из журнала или карточки.'
            )
          }
        />
      ) : (
        <Form form={form} layout="vertical" onFinish={onFinish}>
          <Typography.Text type="secondary">
            Все выбранные КЕ будут закреплены за одним сотрудником.
          </Typography.Text>
          {/* P1: предпросмотр выбора — видно ЧТО именно переносим и с кого;
              при выборе цели строки «уже за ним» помечаются (бэкенд их пропустит) */}
          {cis.length > 0 && (
            <>
              <div style={{ maxHeight: 168, overflowY: 'auto', marginTop: 8, marginBottom: 4 }}>
                {cis.map((r) => (
                  <div
                    key={r.id}
                    style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '3px 0' }}
                  >
                    <span
                      style={{
                        flex: '1 1 auto',
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {r.name}
                    </span>
                    <span style={{ flex: '0 0 auto', fontSize: 12, color: 'var(--cmdb-text-secondary, #888)' }}>
                      {r.managed_by || '—'}
                    </span>
                    {toEmpId && r.employee_id === toEmpId && (
                      <Tag color="orange" style={{ marginInlineEnd: 0, flex: '0 0 auto' }}>
                        уже за ним — пропустим
                      </Tag>
                    )}
                  </div>
                ))}
              </div>
              {ciIds.length > cis.length && (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  … и ещё {ciIds.length - cis.length} выбранных
                </Typography.Text>
              )}
            </>
          )}
          <Form.Item
            name="to_employee_id"
            label="Сотрудник"
            style={{ marginTop: 12 }}
            rules={[{ required: true, message: 'Выберите сотрудника' }]}
          >
            <SearchSelect
              url="/api/employees"
              // в подсказках сразу видим загрузку: «ФИО — отдел · N КЕ»
              label={(e) =>
                `${e.full_name}${e.department ? ` — ${e.department}` : ''}${
                  e.cis_count != null ? ` · ${e.cis_count} КЕ` : ''
                }`
              }
              extraParams={{ active_only: 'true', page_size: 30 }}
              placeholder="Начните вводить ФИО…"
              aria-label="Сотрудник для перемещения"
            />
          </Form.Item>
          {toEmpId ? <EmployeeCisSummary employeeId={toEmpId} /> : null}

          <Divider plain style={{ margin: '8px 0 16px' }}>
            Акт приёма-передачи (общие реквизиты, необязательно)
          </Divider>
          <Space size="middle" style={{ display: 'flex' }}>
            <Form.Item name="act_number" label="Номер акта" style={{ flex: 1 }}>
              <Input maxLength={64} placeholder="напр. 42" />
            </Form.Item>
            <Form.Item name="act_date" label="Дата акта" style={{ flex: 1 }}>
              <DatePicker style={{ width: '100%' }} format="DD.MM.YYYY" />
            </Form.Item>
          </Space>
          <Form.Item name="reason" label="Основание">
            <Input maxLength={2000} placeholder="служебная записка, заявка…" />
          </Form.Item>
          <Form.Item name="condition" label="Состояние / комплектность">
            <Input maxLength={512} placeholder="рабочее, комплект полный" />
          </Form.Item>
          <Form.Item name="comment" label="Комментарий к перемещению">
            <Input.TextArea rows={2} maxLength={1000} />
          </Form.Item>
        </Form>
      )}
      {!done && result && result.moved.length === 0 && (
        <Alert
          type="warning"
          showIcon
          message="Не перемещено ни одной КЕ"
          description={
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {result.failed.map((f) => (
                <li key={f.ci_id}>
                  {f.ci_name ?? `КЕ #${f.ci_id}`}: {f.error}
                </li>
              ))}
            </ul>
          }
        />
      )}
    </Modal>
  );
}
