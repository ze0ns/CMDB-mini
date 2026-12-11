import { AppstoreAddOutlined, ClearOutlined, CopyOutlined, DownloadOutlined, PlusOutlined, SearchOutlined, SwapOutlined } from '@ant-design/icons';
import { Alert, App as AntdApp, Button, Checkbox, Input, Modal, Segmented, Select, Space, Switch, Tag, Typography } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, apiAll } from '../api';
import { useAuth } from '../auth';
import BulkAssetModal from '../components/BulkAssetModal';
import BulkClearFieldModal from '../components/BulkClearFieldModal';
import BulkMoveModal from '../components/BulkMoveModal';
import ColumnSettings from '../components/ColumnSettings';
import CIFormModal from '../components/CIFormModal';
import DataTable from '../components/DataTable';
import ErrorState from '../components/ErrorState';
import GroupedTable from '../components/GroupedTable';
import PageHeader from '../components/PageHeader';
import useAsyncList from '../hooks/useAsyncList';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useDocumentTitle from '../hooks/useDocumentTitle';
import useQueryState from '../hooks/useQueryState';
import { STATUS_META } from '../status';
import { downloadCsv } from '../utils/csv';
import { activatable } from '../utils/a11y';
import { highlight } from '../utils/highlight';

const PAGE_SIZE_OPTIONS = ['10', '20', '50', '100'];
const GROUP_PAGE = 50; // R2-5: строк на группу при серверной группировке

// Колонки CSV-экспорта: ключи = параметр cols бэкенда (/api/ci/export),
// порядок = порядок в файле. inv/location — паритет с колонками реестра.
// attrs — особый кейс: разворачивается бэкендом во все ключи атрибутов
// отфильтрованного набора (шапки — из конструктора атрибутов).
const CSV_COLS_BASE = [
  { value: 'id', label: 'ID' },
  { value: 'name', label: 'Имя' },
  { value: 'type', label: 'Тип' },
  { value: 'inv', label: 'Инвентарный №' },
  { value: 'location', label: 'Локация' },
  { value: 'bu_cod', label: 'Код по БУ' },
  { value: 'status', label: 'Статус' },
  { value: 'ip', label: 'IP' },
  { value: 'os', label: 'ОС' },
  { value: 'managed_by', label: 'Ответственный' },
  { value: 'description', label: 'Описание' },
  { value: 'created_at', label: 'Создано' },
];
const CSV_COLS = [
  ...CSV_COLS_BASE,
  { value: 'type_code', label: 'Код типа' },
  { value: 'updated_at', label: 'Обновлено' },
  { value: 'zabbix_host_id', label: 'Zabbix hostid' },
  { value: 'attrs', label: 'Все атрибуты (динамически)' },
];

const COL_META = [
  { key: 'type', label: 'Тип' },
  { key: 'inv', label: 'Инвентарный №' },
  { key: 'location', label: 'Локация' },
  { key: 'bu_cod', label: 'Код по БУ' },
  { key: 'status', label: 'Статус' },
  { key: 'ip', label: 'IP' },
  { key: 'os', label: 'ОС' },
  { key: 'managed_by', label: 'Ответственный' },
  { key: 'description', label: 'Описание' },
];

export default function CIList() {
  const { message } = AntdApp.useApp(); // R3-4: контекст antd <App> вместо статического импорта
  const navigate = useNavigate();
  const { canWrite } = useAuth();
  // модалка формы: {open, ci, duplicate} — создание / редактирование /
  // копирование (копирует карточку через CIFormModal в режиме duplicate)
  const [formState, setFormState] = useState({ open: false, ci: null, duplicate: false });
  // групповое перемещение: выбранные КЕ (сохраняется между фильтрами/страницами)
  const [selectedKeys, setSelectedKeys] = useState([]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkAssetOpen, setBulkAssetOpen] = useState(false);
  const [bulkClearOpen, setBulkClearOpen] = useState(false);
  const [grouped, setGrouped] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportCols, setExportCols] = useState(CSV_COLS_BASE.map((c) => c.value));

  useDocumentTitle('Реестр КЕ');

  // R1-3: единый URL-стейт вместо хенд-ролла useSearchParams+updateParams.
  const [st, setSt] = useQueryState({
    page: 1,
    page_size: 20,
    q: '',
    type: undefined,
    status: undefined,
    location: undefined,
    sort: undefined,
    order: 'asc',
  });
  const page = st.page;
  const pageSize = st.page_size;
  const q = st.q;
  const type = st.type;
  const status = st.status;
  const location = st.location;
  const sort = st.sort;
  const order = st.order;

  // P1-6: debounce-поиск (250 мс) без кнопки «Найти»
  const [qInput, setQInput] = useState(q);
  const qDeb = useDebouncedValue(qInput, 250);
  useEffect(() => setQInput(q), [q]);
  useEffect(() => {
    if (qDeb !== q) {
      setSt({ q: qDeb || undefined, page: 1 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qDeb]);

  const typesList = useAsyncList((signal) => api('/api/ci/types', { signal }), [], {
    initial: [],
  });
  const types = typesList.data ?? [];
  // глобальный фильтр «Локация»: options — distinct фактических значений из /meta
  const metaList = useAsyncList((signal) => api('/api/ci/meta', { signal }), [], {
    initial: null,
  });

  const filters = { q, type, status, location, sort, order };
  Object.entries(filters).forEach(([k, v]) => {
    if (!v) delete filters[k];
  });
  const groupFilters = { q, type, status, location };
  Object.entries(groupFilters).forEach(([k, v]) => {
    if (!v) delete groupFilters[k];
  });

  // R1-2: abort + seq-guard из useAsyncList.
  // R2-5: группировка — серверный /grouped (cap GROUP_PAGE строк на группу,
  // честные total) вместо последовательного apiAll всего множества.
  const { data, loading, error, reload } = useAsyncList(
    (signal) =>
      grouped
        ? api(`/api/ci/grouped?${new URLSearchParams({ ...groupFilters, per_group: String(GROUP_PAGE) })}`, {
            signal,
          })
        : api(
            `/api/ci?${new URLSearchParams({
              page: String(page),
              page_size: String(pageSize),
              ...filters,
            })}`,
            { signal },
          ),
    [page, pageSize, q, type, status, location, sort, order, grouped],
    { initial: null },
  );

  // «Показать все» группы: досчитываем полную группу отдельным запросом.
  const [fullGroups, setFullGroups] = useState({});
  const [loadingGroup, setLoadingGroup] = useState(null);
  useEffect(() => {
    setFullGroups({});
  }, [q, type, status, location, grouped]);

  const rows = useMemo(() => {
    if (!data) return [];
    if (grouped) {
      const groups = data.groups ?? [];
      return groups.flatMap((g) => fullGroups[g.type_id] ?? g.items);
    }
    return data.items ?? [];
  }, [data, grouped, fullGroups]);
  const total = data?.total ?? 0;
  const groupTotals = useMemo(
    () => Object.fromEntries((data?.groups ?? []).map((g) => [g.type_id, g.total])),
    [data],
  );

  const showAllGroup = useCallback(
    async (typeId) => {
      const grp = (data?.groups ?? []).find((g) => g.type_id === typeId);
      if (!grp) return;
      setLoadingGroup(typeId);
      try {
        const gf = { type: grp.type_code };
        if (q) gf.q = q;
        if (status) gf.status = status;
        if (location) gf.location = location;
        const all = await apiAll('/api/ci', gf, { pageSize: 500, cap: 5000 });
        setFullGroups((prev) => ({ ...prev, [typeId]: all.items }));
        if (all.truncated) {
          message.warning(`Группа показана частично: ${all.items.length} из ${all.total}`);
        }
      } catch (e) {
        message.error(e.message);
      } finally {
        setLoadingGroup(null);
      }
    },
    // message — стейбллен within App-контекста, но правило требует в deps
    [data, q, status, location, message],
  );

  const typeName = (id) => types.find((t) => t.id === id)?.name || `#${id}`;
  // R2-5: стабильные ссылки колбэков — иначе GroupedTable пересобирает Map
  // на каждый рендер страницы.
  const groupKeyCi = useCallback((r) => r.ci_type_id, []);
  const groupLabelCi = useCallback(
    (k) => (typesList.data ?? []).find((t) => t.id === k)?.name || `#${k}`,
    [typesList.data],
  );
  const groupOrderCi = useMemo(() => (typesList.data ?? []).map((t) => t.id), [typesList.data]);
  const rowClickCi = useCallback(
    (record) => {
      const open = (e) => {
        // клик по чекбоксу группового выбора не должен вести в карточку
        if (e?.target?.closest?.('.ant-table-selection-column')) return;
        navigate(`/ci/${record.id}`);
      };
      return {
        style: { cursor: 'pointer' },
        className: 'row-clickable',
        onClick: open,
        // R4-1: строка достижима Tab и открывается Enter/Space (как ссылка)
        ...activatable(open, `Открыть КЕ: ${record.name}`, 'link'),
      };
    },
    [navigate],
  );

  // antd-конфиг мультивыбора — только с правом записи; preserveSelectedRowKeys
  // сохраняет выбор при смене фильтров/пагинации (id КЕ валидны всегда)
  // кэш строк по id: после смены фильтра/страницы выбранные КЕ остаются,
  // но в данных их нет — копируем строки в ref, чтобы модалка показала СПИСОК
  // P2 (U18): скрытые колонки + персист в localStorage
  const [hiddenCols, setHiddenCols] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('cmdb:ci-hidden-cols') || '[]');
    } catch {
      return [];
    }
  });
  const applyHiddenCols = useCallback((h) => {
    setHiddenCols(h);
    try {
      localStorage.setItem('cmdb:ci-hidden-cols', JSON.stringify(h));
    } catch {
      /* приватный режим — не персистим */
    }
  }, []);

  const selCache = useRef(new Map());
  const selectionConfig = useMemo(
    () => ({
      selectedRowKeys: selectedKeys,
      preserveSelectedRowKeys: true,
      onChange: (keys, rows) => {
        const keep = new Set(keys.map(String));
        for (const r of rows) if (r) selCache.current.set(String(r.id), r);
        for (const k of [...selCache.current.keys()]) if (!keep.has(k)) selCache.current.delete(k);
        setSelectedKeys(keys);
      },
    }),
    // setSelectedKeys — стабильный setter; keys/rows приходят от antd
     
    [selectedKeys],
  );
  const selectedCis = useMemo(
    () => selectedKeys.map((k) => selCache.current.get(String(k))).filter(Boolean),
    [selectedKeys],
  );

  // R2-4: экспорт CSV — серверный, наследует фильтры И сортировку; полный
  // отфильтрованный набор без клиентского cap. Колонки выбираются в модалке.
  const exportRows = async () => {
    setExporting(true);
    try {
      await downloadCsv(
        '/api/ci/export',
        { q, type, status, location, sort, order, cols: exportCols.join(',') },
        'cmdb_ci',
      );
      setExportOpen(false);
    } catch (e) {
      message.error(`Не удалось выгрузить CSV: ${e.message}`);
    } finally {
      setExporting(false);
    }
  };

  const sortOrderFor = (field) =>
    sort === field ? (order === 'asc' ? 'ascend' : 'descend') : null;

  const columns = [
    {
      title: 'Имя',
      dataIndex: 'name',
      sorter: true,
      sortOrder: sortOrderFor('name'),
      render: (name, row) => <Link to={`/ci/${row.id}`}>{highlight(name, q)}</Link>,
    },
    {
      title: 'Тип',
      colKey: 'type',
      dataIndex: 'ci_type_id',
      width: 170,
      sorter: true,
      sortOrder: sortOrderFor('ci_type_id'),
      render: typeName,
    },
    {
      title: 'Инвентарный №',
      colKey: 'inv',
      width: 150,
      // значение живёт в атрибутах (inv — рабочее поле, inv_no —
      // исторический), отдельного столбца в БД нет
      render: (_, row) => row.attributes?.inv ?? row.attributes?.inv_no ?? '—',
    },
    {
      title: 'Локация',
      colKey: 'location',
      width: 140,
      // locations — ключ конструктора в живой базе; location — общий запасной
      render: (_, row) => row.attributes?.locations ?? row.attributes?.location ?? '—',
    },
    {
      title: 'Код по БУ',
      colKey: 'bu_cod',
      width: 120,
      // Код по БУ хранится в атрибутах (bu_cod) — отдельной колонки в БД нет
      render: (_, row) => row.attributes?.bu_cod ?? '—',
    },
    {
      title: 'Статус',
      colKey: 'status',
      dataIndex: 'status',
      width: 160,
      sorter: true,
      sortOrder: sortOrderFor('status'),
      render: (s) => {
        const meta = STATUS_META[s] || { label: s, color: 'default' };
        return <Tag color={meta.color}>{meta.label}</Tag>;
      },
    },
    {
      title: 'IP',
      colKey: 'ip',
      width: 150,
      render: (_, row) => highlight(row.attributes?.ip, q),
    },
    {
      title: 'ОС',
      colKey: 'os',
      render: (_, row) => highlight(row.attributes?.os, q),
    },
    {
      title: 'Ответственный',
      colKey: 'managed_by',
      dataIndex: 'managed_by',
      width: 170,
      sorter: true,
      sortOrder: sortOrderFor('managed_by'),
      render: (v) => v || '—',
    },
    {
      title: 'Описание',
      colKey: 'description',
      dataIndex: 'description',
      ellipsis: true,
      render: (_, row) => highlight(row.description, q),
    },
    ...(canWrite
      ? [
          {
            title: 'Действия',
            key: 'actions',
            width: 96,
            render: (_, row) => (
              // строка реестра сама по себе кликабельна — гасим click/Enter,
              // чтобы кнопка копирования не уводила в карточку
              <span
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <Button
                  size="small"
                  type="text"
                  icon={<CopyOutlined />}
                  title="Копировать КЕ"
                  aria-label={`Копировать КЕ: ${row.name}`}
                  onClick={() => setFormState({ open: true, ci: row, duplicate: true })}
                />
              </span>
            ),
          },
        ]
      : []),
  ];

  // P2 (U18): скрытие колонок — localStorage, переживает перезагрузку и фильтры
  const visibleColumns = columns.filter((c) => !c.colKey || !hiddenCols.includes(c.colKey));

  // P1-4: серверная сортировка — клик по заголовку перезаписывает sort/order в URL
  const onTableChange = (pag, _filters, sorter) => {
    const patch = { page: pag.current, page_size: pag.pageSize };
    if (sorter && sorter.order && sorter.field != null) {
      patch.sort = sorter.field;
      patch.order = sorter.order === 'ascend' ? 'asc' : 'desc';
    } else {
      patch.sort = undefined;
      patch.order = undefined;
    }
    setSt(patch);
  };

  const resetFilters = () => {
    setQInput('');
    setSt({ q: undefined, type: undefined, status: undefined, location: undefined, page: 1 });
  };

  return (
    <>
      <PageHeader
        title="Реестр конфигурационных единиц"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Реестр КЕ' }]}
      />

      <Space wrap style={{ marginBottom: 16, rowGap: 12 }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="Поиск: имя, IP, ОС, инв. №, локация, ответственный"
          style={{ width: 260 }}
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
        />
        <span className="ci-location-filter">
          <Select
            allowClear
            showSearch
            placeholder="Локация"
            style={{ width: 180 }}
            value={location}
            onChange={(v) => setSt({ location: v || undefined, page: 1 })}
            options={(metaList.data?.locations ?? []).map((v) => ({ value: v, label: v }))}
          />
        </span>
        <Select
          allowClear
          placeholder="Тип КЕ"
          style={{ width: 180 }}
          value={type}
          onChange={(v) => setSt({ type: v || undefined, page: 1 })}
        >
          {types.map((t) => (
            <Select.Option key={t.code} value={t.code}>
              {t.name}
            </Select.Option>
          ))}
        </Select>
        <Select
          allowClear
          placeholder="Статус"
          style={{ width: 180 }}
          value={status}
          onChange={(v) => setSt({ status: v || undefined, page: 1 })}
        >
          {Object.entries(STATUS_META).map(([value, meta]) => (
            <Select.Option key={value} value={value}>
              {meta.label}
            </Select.Option>
          ))}
        </Select>
        <Button onClick={resetFilters}>Сброс</Button>
        <ColumnSettings
          options={COL_META.map((c) => ({ key: c.key, label: c.label }))}
          hidden={hiddenCols}
          onChange={applyHiddenCols}
        />
        <Button
          icon={<DownloadOutlined />}
          loading={exporting}
          onClick={() => setExportOpen(true)}
          title="Выгрузить текущие фильтры и сортировку в CSV (серверно, весь набор); колонки выбираются"
        >
          Экспорт CSV
        </Button>
        {canWrite && (
          <Button
            type="primary"
            ghost
            icon={<PlusOutlined />}
            onClick={() => setFormState({ open: true, ci: null, duplicate: false })}
          >
            Создать КЕ
          </Button>
        )}
      </Space>

      {error && (
        <div style={{ marginBottom: 12 }}>
          <ErrorState error={error} onRetry={reload} />
        </div>
      )}

      {canWrite && selectedKeys.length > 0 && (
        // P1: видимая полоса выбора — видно СКОЛЬКО и что учтены строки
        // вне текущей страницы; отмена и переход к перемещению здесь
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message={
            <Space wrap>
              <span>
                КЕ выбрано: <b>{selectedKeys.length}</b>
              </span>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                учитываются и строки вне текущей страницы
              </Typography.Text>
              <Button
                size="small"
                onClick={() => {
                  selCache.current.clear();
                  setSelectedKeys([]);
                }}
              >
                Снять выбор
              </Button>
              <Button size="small" type="primary" icon={<SwapOutlined />} onClick={() => setBulkOpen(true)}>
                Переместить на сотрудника ({selectedKeys.length})
              </Button>
              <Button
                size="small"
                icon={<AppstoreAddOutlined />}
                onClick={() => setBulkAssetOpen(true)}
              >
                Создать ИТ-Актив ({selectedKeys.length})
              </Button>
              <Button
                size="small"
                danger
                icon={<ClearOutlined />}
                onClick={() => setBulkClearOpen(true)}
              >
                Очистить поле ({selectedKeys.length})
              </Button>
            </Space>
          }
        />
      )}

      <div style={{ marginBottom: 12 }}>
        <Space wrap style={{ width: '100%' }}>
          <Switch checked={grouped} aria-label="Группировать по типу" onChange={setGrouped} />
          <span>Группировать по типу</span>
          {/* Фильтр по группам кнопками: те же группы, что секции при
              группировке (тип КЕ). Связан с тем же st.type, что и селект
              «Тип КЕ» — выбор синхронен; в сгруппированном виде остаётся
              только выбранная секция. */}
          <span aria-hidden style={{ color: 'var(--cmdb-text-secondary)' }}>|</span>
          {/* P1: типов КЕ может быть много (в живой базе 13) — кнопки едут
              горизонтальным скроллом, а не ломают тулбар */}
          <div style={{ overflowX: 'auto', maxWidth: '100%' }}>
          <Segmented
            aria-label="Фильтр по группам (тип КЕ)"
            value={type ?? ''}
            onChange={(v) => setSt({ type: v || undefined, page: 1 })}
            options={[
              { label: 'Все', value: '' },
              ...types.map((t) => ({ label: t.name, value: t.code })),
            ]}
          />
          </div>
        </Space>
      </div>

      {grouped ? (
        <GroupedTable
          loading={loading}
          columns={visibleColumns
            .filter((c) => c.dataIndex !== 'ci_type_id')
            .map(({ sorter: _s, sortOrder: _o, ...plain }) => plain)}
          rows={rows}
          groupKey={groupKeyCi}
          groupLabel={groupLabelCi}
          groupOrder={groupOrderCi}
          groupTotals={groupTotals}
          onLoadGroup={showAllGroup}
          loadingGroup={loadingGroup}
          onRow={rowClickCi}
          rowSelection={canWrite ? selectionConfig : undefined}
        />
      ) : (
        <DataTable
          rowKey="id"
          columns={visibleColumns}
          dataSource={rows}
          loading={loading}
          onChange={onTableChange}
          pagination={{
            current: page,
            pageSize,
            total,
            showSizeChanger: true,
            pageSizeOptions: PAGE_SIZE_OPTIONS,
          }}
          onRow={rowClickCi}
          rowSelection={canWrite ? selectionConfig : undefined}
        />
      )}

      <BulkAssetModal
        open={bulkAssetOpen}
        cis={selectedCis}
        onClose={() => setBulkAssetOpen(false)}
        onDone={() => {
          setBulkAssetOpen(false);
          selCache.current.clear();
          setSelectedKeys([]);
        }}
      />

      <BulkMoveModal
        open={bulkOpen}
        ciIds={selectedKeys}
        cis={selectedCis}
        onClose={() => setBulkOpen(false)}
        onDone={() => {
          selCache.current.clear();
          setSelectedKeys([]);
          reload();
        }}
      />

      <BulkClearFieldModal
        open={bulkClearOpen}
        ciIds={selectedKeys}
        cis={selectedCis}
        types={types}
        onClose={() => setBulkClearOpen(false)}
        onDone={() => {
          selCache.current.clear();
          setSelectedKeys([]);
          reload();
        }}
      />

      <CIFormModal
        open={formState.open}
        ci={formState.ci}
        duplicate={formState.duplicate}
        types={types}
        onClose={() => setFormState((f) => ({ ...f, open: false }))}
        onSaved={reload}
      />

      {/* Экспорт CSV: выбор колонок; фильтры/сортировка наследуются из реестра */}
      <Modal
        title="Экспорт CSV"
        open={exportOpen}
        onCancel={() => setExportOpen(false)}
        footer={[
          <Button key="cancel" onClick={() => setExportOpen(false)}>
            Отмена
          </Button>,
          <Button
            key="export"
            type="primary"
            loading={exporting}
            disabled={!exportCols.length}
            onClick={exportRows}
          >
            Экспорт CSV
          </Button>,
        ]}
      >
        <Space direction="vertical" size="small" style={{ width: '100%' }}>
          <Typography.Text type="secondary">
            Выгрузка наследует фильтры и сортировку реестра (серверно, весь
            отфильтрованный набор). Отметьте колонки файла. «Все атрибуты»
            разворачивается во все параметры типов КЕ, присутствующие в
            выборке (заголовки — из конструктора атрибутов):
          </Typography.Text>
          <Checkbox.Group
            aria-label="Колонки CSV"
            options={CSV_COLS}
            value={exportCols}
            onChange={setExportCols}
          />
          {!exportCols.length && (
            <Typography.Text type="danger">
              Отметьте хотя бы одну колонку
            </Typography.Text>
          )}
        </Space>
      </Modal>
    </>
  );
}
