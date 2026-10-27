import { ReloadOutlined } from '@ant-design/icons';
import {
  Button,
  Card,
  Col,
  Empty,
  Progress,
  Row,
  Space,
  Spin,
  Statistic,
  Switch,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useAsyncList from '../hooks/useAsyncList';
import useDocumentTitle from '../hooks/useDocumentTitle';
import { fmtDate, fmtDateTime, fmtTime } from '../lib/format';
import { ASSET_CATEGORY_LABELS, ASSET_STATUS_META, SEVERITY_META } from '../status';
import { CART_STATUS_META } from '../cartStatuses';

function daysTag(days) {
  const color = days <= 7 ? 'red' : days <= 14 ? 'orange' : 'blue';
  return <Tag color={color}>{days} дн.</Tag>;
}

// P2-2: авто-обновление дашборда (60 с) + метка «Обновлено в HH:MM:SS»
const AUTO_REFRESH_MS = 60_000;

export default function Dashboard() {
  const [auto, setAuto] = useState(true);

  useDocumentTitle('Дашборд');

  // R1-2: useAsyncList — seq-guard гасит наложения интервала авто-обновления
  // с ручным «Обновить» (раньше поздний ответ мог перезаписать более новый).
  const { data, error, reload: load } = useAsyncList(
    async (signal) => {
      const d = await api('/api/dashboard', { signal });
      // метка «Обновлено в» проставляется тем же апдейтом, что и данные
      // (один render, без second-state эффекта)
      return { ...d, fetchedAt: new Date() };
    },
    [],
    { initial: null },
  );

  // P2-2: интервал авто-обновления; останавливается при переходе со страницы.
  // R2-8: в фоновой вкладке тик не запускает запрос (10 клиентов не плодят
  // N×сканов в минуту); возврат на видимую вкладку обновляет сразу.
  useEffect(() => {
    if (!auto) return undefined;
    const timer = setInterval(() => {
      if (!document.hidden) load();
    }, AUTO_REFRESH_MS);
    const onVis = () => {
      if (!document.hidden) load();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [auto, load]);

  if (error) {
    return (
      <ErrorState title="Не удалось загрузить дашборд" error={error} onRetry={load} />
    );
  }
  if (!data) return <div className="center-block"><Spin size="large" /></div>;

  const {
    asset_by_status: assetByStatus,
    asset_by_category: assetByCategory,
  } = data;
  const assetStatusMax = Math.max(1, ...Object.values(assetByStatus));

  return (
    <>
      <PageHeader
        title="Дашборд"
        extra={
          <Space size="middle" wrap>
            <Typography.Text type="secondary">
              Обновлено в {fmtTime(data.fetchedAt)}
            </Typography.Text>
            <Switch
              checked={auto}
              checkedChildren="авто"
              unCheckedChildren="вручную"
              onChange={setAuto}
              title="Авто-обновление каждые 60 секунд"
              aria-label="Авто-обновление каждые 60 секунд"
            />
            <Button size="small" icon={<ReloadOutlined />} onClick={load}>
              Обновить
            </Button>
          </Space>
        }
      />
      <Row gutter={[16, 16]}>
      <Col xs={24} md={8}>
        <Card title="Всего ИТ-активов">
          <Link to="/it-assets" title="Перейти к реестру ИТ-активов">
            <Statistic value={data.asset_total} style={{ cursor: 'pointer' }} />
          </Link>
          <div style={{ marginTop: 12 }}>
            {assetByCategory.map((c) => (
              <Link
                key={c.category}
                to={`/it-assets?category=${c.category}`}
                title="Показать активы этой категории"
              >
                <Tag style={{ margin: 4 }}>
                  {ASSET_CATEGORY_LABELS[c.category] || c.category}: {c.count}
                </Tag>
              </Link>
            ))}
          </div>
          <Typography.Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
            КЕ в реестре: {data.ci_total}
          </Typography.Text>
        </Card>
      </Col>

      <Col xs={24} md={16}>
        <Card title="ИТ-активы по статусам жизненного цикла">
          {Object.entries(assetByStatus).map(([code, count]) => {
            const meta = ASSET_STATUS_META[code] || { label: code, hex: '#1677ff' };
            return (
              <Link
                key={code}
                to={`/it-assets?status=${code}`}
                title={`Показать активы: ${meta.label}`}
                style={{ display: 'block' }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '2px 4px',
                    borderRadius: 6,
                  }}
                >
                  <span style={{ width: 150, flexShrink: 0 }}>{meta.label}</span>
                  <Progress
                    percent={Math.round((count / assetStatusMax) * 100)}
                    format={() => count}
                    strokeColor={meta.hex}
                    style={{ flex: 1, marginBottom: 2 }}
                  />
                </div>
              </Link>
            );
          })}
        </Card>
      </Col>

      <Col xs={24} md={12}>
        <Card title={`Проблемы с лицензиями (горизонт ${data.license_alerts.warning_days} дн.)`}>
          <Typography.Text strong>Истекающие</Typography.Text>
          <DataTable
            size="small"
            rowKey="license_id"
            style={{ marginTop: 8, marginBottom: 16 }}
            dataSource={data.license_alerts.expiring}
            pagination={false}
            emptyText={<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Нет истекающих" />}
            columns={[
              { title: 'ПО', dataIndex: 'software' },
              { title: 'Истекает', dataIndex: 'expires_at', render: (v) => fmtDate(v) },
              { title: 'Осталось', dataIndex: 'days_left', render: daysTag },
            ]}
          />
          <Typography.Text strong>Нехватка лицензий (назначено больше, чем куплено)</Typography.Text>
          <DataTable
            size="small"
            rowKey="software_id"
            style={{ marginTop: 8 }}
            dataSource={data.license_alerts.deficit}
            pagination={false}
            emptyText={<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Дефицита нет" />}
            columns={[
              { title: 'ПО', dataIndex: 'software' },
              { title: 'Куплено', dataIndex: 'purchased', width: 90 },
              { title: 'Назначено', dataIndex: 'assigned', width: 100 },
              { title: 'Нехватка', dataIndex: 'shortage', width: 100, render: (v) => <Tag color="red">{v}</Tag> },
            ]}
          />
        </Card>
      </Col>

      <Col xs={24} md={12}>
        <Card title="Zabbix: критичные алармы">
          <DataTable
            size="small"
            rowKey="id"
            dataSource={data.critical_alarms}
            pagination={false}
            emptyText={<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Критичных алармов нет" />}
            columns={[
              {
                title: 'Уровень',
                dataIndex: 'severity',
                width: 110,
                render: (s) => {
                  const meta = SEVERITY_META[s] || { label: s, color: 'default' };
                  return <Tag color={meta.color}>{meta.label}</Tag>;
                },
              },
              {
                title: 'КЕ',
                dataIndex: 'ci_name',
                width: 160,
                render: (name, row) =>
                  row.ci_id ? <Link to={`/ci/${row.ci_id}`}>{name || row.ci_id}</Link> : name,
              },
              { title: 'Описание', dataIndex: 'title' },
              {
                title: 'Начало',
                dataIndex: 'started_at',
                width: 150,
                render: (v) => fmtDateTime(v),
              },
            ]}
          />
        </Card>
      </Col>

      <Col xs={24} md={12}>
        <Card title="Учёт картриджей">
          {(() => {
            const cg = data.cartridges || {};
            const bs = cg.by_status || {};
            const pages = cg.pages || {};
            return (
              <>
                <Space wrap size={6} style={{ marginBottom: 8 }}>
                  {['in_stock', 'in_use', 'service', 'discarded'].map((k) => {
                    const meta = CART_STATUS_META[k];
                    return (
                      <Link key={k} to={`/cartridges?status=${k}`} title="Открыть реестр с фильтром">
                        <Tag color={meta.color}>
                          {meta.label}: {bs[k] ?? 0}
                        </Tag>
                      </Link>
                    );
                  })}
                  <Link to="/requests" title="Заявки на закупку">
                    <Tag color="purple">
                      Заявки: {cg.requests?.draft ?? 0} в закупку · {cg.requests?.ordered ?? 0} в закупке
                    </Tag>
                  </Link>
                </Space>
                {cg.recommended?.length ? (
                  <div>
                    <Typography.Text strong style={{ fontSize: 13 }}>
                      Рекомендуем докупить
                    </Typography.Text>
                    <div style={{ marginTop: 4 }}>
                      {cg.recommended.map((r) => (
                        <div key={`${r.model}-${r.mfp_id}`} style={{ fontSize: 13 }}>
                          <Link to={`/requests?q=${encodeURIComponent(r.model || '')}`}>
                            {r.model || '—'}
                          </Link>{' '}
                          <Typography.Text type="secondary">
                            {r.mfp_name} · {r.reason}
                          </Typography.Text>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <Typography.Text type="secondary">Рекомендаций нет — ресурс и аварии в норме</Typography.Text>
                )}
                <div style={{ marginTop: 8 }}>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    Счётчик страниц: {pages.with_pages ?? 0}/{pages.mfu_total ?? 0} МФУ
                    {pages.sync_enabled ? '' : ' · сбор выключен (Настройки → Zabbix)'}
                  </Typography.Text>
                </div>
              </>
            );
          })()}
        </Card>
      </Col>
      </Row>
    </>
  );
}
