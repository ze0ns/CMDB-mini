import { SearchOutlined } from '@ant-design/icons';
import { Empty, Input, Modal, Tag, Typography } from 'antd';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import useAsyncList from '../hooks/useAsyncList';
import useDebouncedValue from '../hooks/useDebouncedValue';
import {
  ASSET_CATEGORY_LABELS,
  STATUS_META,
  SW_TYPE_LABELS,
} from '../status';
import { CART_STATUS_META } from '../cartStatuses';
import { highlight } from '../utils/highlight';

// Глобальный поиск (P2-1, U17): единая точка входа в CMDB — по КЕ, ИТ-активам
// и ПО. Открывается по Ctrl/Cmd+K или кнопкой в шапке, Enter ведёт в карточку.
// Три лёгких запроса (по 5 строк) выполняются параллельно — суммарно укладывается
// в норматив ТЗ «поиск/фильтр ≤ 0.5 с» на типовом объёме (~5000 КЕ).

const PAGE_SIZE = 5;
const KIND_ORDER = ['ci', 'asset', 'software', 'cart'];
const KIND_LABELS = {
  ci: 'Конфигурационные единицы',
  asset: 'ИТ-активы',
  software: 'ПО',
  cart: 'Картриджи',
};

function toItem(kind, row) {
  if (kind === 'cart') {
    const st = CART_STATUS_META[row.status] || { label: row.status, color: 'default' };
    return {
      key: `cart-${row.id}`,
      kind,
      title: row.name,
      subtitle: [row.inv_no, row.mfp_name].filter(Boolean).join(' · ') || `#${row.id}`,
      path: `/cartridges?q=${encodeURIComponent(row.name)}`,
      tag: st.label,
      tagColor: st.color,
    };
  }
  if (kind === 'ci') {
    const st = STATUS_META[row.status] || { label: row.status, color: 'default' };
    return {
      key: `ci-${row.id}`,
      kind,
      title: row.name,
      subtitle: `#${row.id}`,
      path: `/ci/${row.id}`,
      tag: st.label,
      tagColor: st.color,
    };
  }
  if (kind === 'asset') {
    const cat = ASSET_CATEGORY_LABELS[row.category] || row.category;
    return {
      key: `asset-${row.id}`,
      kind,
      title: row.name,
      subtitle: row.asset_code || `#${row.id}`,
      path: '/it-assets',
      tag: cat,
    };
  }
  const swType = SW_TYPE_LABELS[row.sw_type] || row.sw_type;
  return {
    key: `software-${row.id}`,
    kind,
    title: row.name,
    subtitle: [row.vendor, row.version].filter(Boolean).join(' · '),
    path: '/licenses?tab=software',
    tag: swType,
  };
}

export default function GlobalSearch({ open, onOpen, onClose }) {
  const navigate = useNavigate();
  const [qInput, setQInput] = useState('');
  const qDeb = useDebouncedValue(qInput, 250);
  const [active, setActive] = useState(0);
  const inputRef = useRef(null);

  // Ctrl/Cmd+K — открыть/закрыть, «/» — открыть (запасной вариант для Chrome,
  // где Ctrl+K перехватывает адресная строка).
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (open) onClose();
        else onOpen();
      } else if (e.key === '/' && !open && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = e.target?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !e.target?.isContentEditable) {
          e.preventDefault();
          onOpen();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpen, onClose]);

  // Сброс при каждом открытии
  useEffect(() => {
    if (open) {
      setQInput('');
      setActive(0);
      // фокус после появления модалки (портaл монтируется в конце кадра)
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  // R1-2: abort + seq-guard из useAsyncList — раньше был только debounce, и
  // ответы, пришедшие не по порядку, могли перезаписать более новый поиск.
  const { data: results, loading } = useAsyncList(
    async (signal) => {
      const empty = { ci: [], asset: [], software: [], cart: [] };
      if (!open || !qDeb) return empty;
      const params = (entity) =>
        `/api/${entity}?${new URLSearchParams({ q: qDeb, page_size: String(PAGE_SIZE) })}`;
      const [ciPage, assetPage, swPage, cartPage] = await Promise.allSettled([
        api(params('ci'), { signal }),
        api(params('it-assets'), { signal }),
        api(params('assets/software'), { signal }),
        api(params('cartridges'), { signal }),
      ]);
      return {
        ci: ciPage.status === 'fulfilled' ? ciPage.value.items : [],
        asset: assetPage.status === 'fulfilled' ? assetPage.value.items : [],
        software: swPage.status === 'fulfilled' ? swPage.value.items : [],
        cart: cartPage.status === 'fulfilled' ? cartPage.value.items : [],
      };
    },
    [qDeb, open],
    { initial: { ci: [], asset: [], software: [], cart: [] } },
  );

  useEffect(() => {
    setActive(0);
  }, [results]);

  const flat = useMemo(() => {
    const items = [];
    KIND_ORDER.forEach((kind) => {
      results[kind].forEach((row) => items.push(toItem(kind, row)));
    });
    return items;
  }, [results]);

  const openItem = useCallback(
    (item) => {
      if (!item) return;
      onClose();
      navigate(item.path);
    },
    [navigate, onClose],
  );

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, flat.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      openItem(flat[active]);
    }
  };

  const total = flat.length;
  const empty = !qDeb || (!loading && total === 0);

  return (
    <Modal
      open={open}
      title="Глобальный поиск"
      footer={null}
      closable
      onCancel={onClose}
      width={600}
      // без анимации (transitionName='') — мгновенное открытие/закрытие:
      // стабильно для клавиатурного паттерна Cmd+K и для smoke-харнесса
      // (rc-motion ждёт transitionend, которого нет в jsdom)
      transitionName=""
      maskTransitionName=""
    >
      <Input
        ref={inputRef}
        className="global-search-input"
        classNames={{ input: 'global-search-input' }}
        size="large"
        allowClear
        prefix={<SearchOutlined />}
        placeholder="КЕ, ИТ-активы, ПО, картриджи… (Enter — переход)"
        value={qInput}
        onChange={(e) => setQInput(e.target.value)}
        onKeyDown={onKeyDown}
        // R4-1: комбобокс с aria-активным вариантом (скринридер читает фокус)
        aria-label="Глобальный поиск"
        role="combobox"
        aria-expanded={total > 0}
        aria-controls="global-search-listbox"
        aria-activedescendant={total ? `gs-opt-${active}` : undefined}
        autoComplete="off"
      />
      {qDeb && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }} role="status" aria-live="polite">
          {loading
            ? 'Поиск…'
            : total
              ? `Найдено: ${total}. ↑↓ — выбор, Enter — переход.`
              : 'Ничего не найдено.'}
        </Typography.Text>
      )}
      <div
        id="global-search-listbox"
        role="listbox"
        aria-label="Результаты поиска"
        style={{ marginTop: qDeb ? 8 : 0, minHeight: 120, maxHeight: 420, overflow: 'auto' }}
      >
        {empty ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={qDeb ? 'Ничего не найдено' : 'Введите запрос — ищите по КЕ, ИТ-активам, ПО и картриджам'}
          />
        ) : (
          (() => {
            const sections = [];
            let flatIdx = 0;
            KIND_ORDER.forEach((kind) => {
              const rows = results[kind] || [];
              if (!rows.length) return;
              sections.push(
                <div key={`h-${kind}`}>
                  <Typography.Title level={5} style={{ margin: '8px 0 4px', fontSize: 13 }}>
                    {KIND_LABELS[kind]} ({rows.length})
                  </Typography.Title>
                </div>,
              );
              rows.forEach((row) => {
                const item = toItem(kind, row);
                const isActive = flatIdx === active;
                sections.push(
                  <div
                    key={item.key}
                    data-search-kind={kind}
                    id={`gs-opt-${flatIdx}`}
                    role="option"
                    aria-selected={isActive}
                    className={`global-search-item${isActive ? ' is-active' : ''}`}
                    onClick={() => openItem(item)}
                    onMouseEnter={() => setActive(flatIdx)}
                  >
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <Typography.Text strong>
                        {highlight(item.title, qDeb)}
                      </Typography.Text>
                      <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>
                        {item.subtitle}
                      </Typography.Text>
                    </div>
                    <Tag color={item.tagColor || 'default'} style={{ marginInlineEnd: 0 }}>
                      {item.tag}
                    </Tag>
                  </div>,
                );
                flatIdx += 1;
              });
            });
            return sections;
          })()
        )}
      </div>
    </Modal>
  );
}