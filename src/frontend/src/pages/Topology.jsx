import {
  FullscreenExitOutlined,
  FullscreenOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import {
  App as AntdApp,
  Alert,
  Button,
  Card,
  Empty,
  Input,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import dagre from '@dagrejs/dagre';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { activatable, prefersReducedMotion } from '../utils/a11y';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useAsyncList from '../hooks/useAsyncList';
import useDebouncedValue from '../hooks/useDebouncedValue';
import useDocumentTitle from '../hooks/useDocumentTitle';
import useQueryState from '../hooks/useQueryState';
import {
  EDGE_TYPE_META,
  GRAPH_TYPE_META,
  STATUS_META,
} from '../status';

const NODE_W = 210;
const NODE_H = 76;

// Собственный узел: узел-карточка с цветом по типу КЕ.
// P2-5: при поиске узел подсвечивается рамкой (ci-node-matched),
// остальные затемняются (ci-node-dim).
function CiNode({ data }) {
  const cls = [
    'ci-node',
    data.matched ? 'ci-node-matched' : '',
    data.dimmed ? 'ci-node-dim' : '',
  ]
    .filter(Boolean)
    .join(' ');
  // R4-1: узел — кнопка: Tab доходит, Enter/Space открывают карточку
  const a11y = activatable(() => data.onOpen?.(), `${data.typeName} ${data.label} — открыть карточку`);
  return (
    <div
      className={cls}
      style={{ borderColor: data.color }}
      role={a11y.role}
      tabIndex={a11y.tabIndex}
      aria-label={a11y['aria-label']}
      onKeyDown={a11y.onKeyDown}
    >
      <Handle type="target" position={Position.Top} />
      <div className="ci-node-type" style={{ color: data.color }}>
        {data.typeName}
      </div>
      <div className="ci-node-label" title={data.label}>
        {data.label}
      </div>
      <div className="ci-node-status">
        <span className="ci-node-dot" style={{ background: data.statusColor }} />
        {data.statusLabel}
      </div>
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
}
const nodeTypes = { ci: CiNode };

// Раскладка слоями (dagre): Бизнес-сервис -> ПО -> Сервер -> Сетевое устройство
function layoutGraph(graph, tMeta, edgeMeta) {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: 'TB', nodesep: 48, ranksep: 100, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));
  graph.nodes.forEach((n) => g.setNode(String(n.id), { width: NODE_W, height: NODE_H }));
  graph.edges.forEach((e) => g.setEdge(String(e.source), String(e.target)));
  dagre.layout(g);

  const positions = {};
  graph.nodes.forEach((n) => {
    const pos = g.node(String(n.id));
    if (pos) {
      positions[n.id] = { x: pos.x - NODE_W / 2, y: pos.y - NODE_H / 2 };
    }
  });

  const nodes = graph.nodes.map((n) => {
    // R4-8: словари приходят с сервера (meta), локальные — фолбак
    const typeMeta = (tMeta && tMeta[n.type_code]) || GRAPH_TYPE_META[n.type_code] || { label: n.type_code, color: '#8c8c8c' };
    const statusMeta = STATUS_META[n.status] || { label: n.status, hex: '#bfbfbf' };
    return {
      id: String(n.id),
      type: 'ci',
      position: positions[n.id] || { x: 0, y: 0 },
      data: {
        label: n.label,
        typeName: typeMeta.label,
        color: typeMeta.color,
        statusLabel: statusMeta.label,
        statusColor: statusMeta.hex,
        ciId: n.id,
        matched: true,
        dimmed: false,
      },
    };
  });

  const edges = graph.edges.map((e) => ({
    id: `e${e.id}`,
    source: String(e.source),
    target: String(e.target),
    label: e.rel_type,
    markerEnd: { type: MarkerType.ArrowClosed },
    // P2-5: цвет ребра по типу связи (легенда)
    style: { stroke: (edgeMeta || EDGE_TYPE_META)[e.rel_type]?.color || EDGE_TYPE_META[e.rel_type]?.color || '#bfbfbf' },
  }));

  return { nodes, edges };
}

// P2-5: подгон вьюпорта при смене фильтров/поиска (первый кадр — fitView пропом)
function AutoFit({ nodes, edges, qNorm }) {
  const { fitView } = useReactFlow();
  const prev = useRef('');
  useEffect(() => {
    const sig = `${nodes.map((n) => n.id).join(',')}|${edges.length}|${qNorm}`;
    if (prev.current && prev.current !== sig) {
      // R4-6: reduced-motion — без анимации подгона
      fitView(prefersReducedMotion() ? { padding: 0.15, duration: 0 } : { padding: 0.15 });
    }
    prev.current = sig;
  }, [nodes, edges, qNorm, fitView]);
  return null;
}

function TopologyInner() {
  const navigate = useNavigate();
  const { message } = AntdApp.useApp(); // R4-6: отказ фуллскрина объясняется
  const [fullscreen, setFullscreen] = useState(false);
  const boxRef = useRef(null);

  useDocumentTitle('Топология');

  // P2-5: фильтры в URL — types/status (CSV) и q (клиентский поиск узла).
  // R1-3: единый useQueryState вместо хенд-ролла updateParams; CSV-массивы
  // (?types=server,software) понимает расширенный хук (§11.1).
    // R2-1: root/depth — подграф вокруг КЕ (BFS на сервере) вместо 5000 узлов
  const [st, setSt] = useQueryState({ types: [], status: [], q: '', root: undefined, depth: undefined });
  const typesCsv = st.types.join(',');
  const statusCsv = st.status.join(',');
  const q = st.q;

  // R4-8: справочники легенды/фильтра — с сервера (GET /api/ci/meta),
  // status.js — фолбак до ответа
  const metaList = useAsyncList((signal) => api('/api/ci/meta', { signal }), [], { initial: null });
  const tMeta = useMemo(() => {
    const gs = metaList.data?.graph_types;
    if (!gs?.length) return GRAPH_TYPE_META;
    return Object.fromEntries(gs.map((t) => [t.code, { label: t.name, color: t.color }]));
  }, [metaList.data]);
  const eMeta = useMemo(() => {
    const es = metaList.data?.edge_types;
    if (!es?.length) return EDGE_TYPE_META;
    return Object.fromEntries(es.map((e) => [e.key, { label: e.label, color: e.color }]));
  }, [metaList.data]);

  const [qInput, setQInput] = useState(q);
  const qDeb = useDebouncedValue(qInput, 250);
  useEffect(() => setQInput(q), [q]);
  useEffect(() => {
    if (qDeb !== q) setSt({ q: qDeb || undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qDeb]);

  // R1-2: abort + seq-guard — смена фильтров отменяет предыдущий запрос графа
  // (раньше поздний ответ мог перезаписать новый).
  const {
    data: graph,
    loading,
    error,
    reload: load,
  } = useAsyncList(
    (signal) => {
      const params = new URLSearchParams();
      if (typesCsv) params.set('types', typesCsv);
      if (statusCsv) params.set('status', statusCsv);
      // R2-1: серверный cap (limit по умолчанию 500) + опциональный подграф
      if (st.root) params.set('root', st.root);
      if (st.depth) params.set('depth', st.depth);
      const qs = params.toString();
      return api(`/api/ci/graph${qs ? `?${qs}` : ''}`, { signal });
    },
    [typesCsv, statusCsv, st.root, st.depth],
    { initial: null },
  );

  // P2-5: полный экран карточки графа (кнопка в шапке)
  useEffect(() => {
    const onFs = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // R4-6: отказ фуллскрина объясняется пользователю (раньше — молча)
  const toggleFullscreen = useCallback(() => {
    const el = boxRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => message.error('Не удалось выйти из полноэкранного режима'));
    } else if (typeof el.requestFullscreen !== 'function') {
      message.error('Полноэкранный режим недоступен в этом браузере');
    } else {
      el.requestFullscreen().catch(() => message.error('Полноэкранный режим недоступен в этом браузере'));
    }
  }, [message]);

  // P2-5: клиентская подсветка узлов по поисковому запросу
  const qNorm = qDeb.trim().toLowerCase();
  const { nodes, edges, matchedCount } = useMemo(() => {
    if (!graph) return { nodes: [], edges: [], matchedCount: 0 };
    const base = layoutGraph(graph, tMeta, eMeta);
    const nodeSet = new Set(
      base.nodes
        .filter((n) => qNorm && n.data.label.toLowerCase().includes(qNorm))
        .map((n) => n.id),
    );
    const nodes = base.nodes.map((n) => {
      const matched = !qNorm || nodeSet.has(n.id);
      return {
        ...n,
        data: {
          ...n.data,
          matched,
          dimmed: !!qNorm && !matched,
          onOpen: () => navigate(`/ci/${n.data.ciId}`),
        },
      };
    });
    const edges = base.edges.map((e) => ({
      ...e,
      style: {
        ...e.style,
        opacity:
          qNorm && !(nodeSet.has(e.source) || nodeSet.has(e.target)) ? 0.2 : 1,
      },
    }));
    return { nodes, edges, matchedCount: qNorm ? nodeSet.size : base.nodes.length };
  }, [graph, qNorm, tMeta, eMeta, navigate]);

  const onNodeClick = useCallback(
    (_event, node) => navigate(`/ci/${node.data.ciId}`),
    [navigate],
  );

  if (error) {
    return <ErrorState title="Не удалось построить граф" error={error} onRetry={load} />;
  }
  if (!graph) return <Spin size="large" />;

  const slow = graph.build_ms > 1500;
  const typesValue = st.types;
  const statusValue = st.status;

  return (
    <>
      <PageHeader
        title="Топология"
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Топология' }]}
      />
      {graph?.truncated && (
        // R2-1: явный баннер, что граф усечён серверным лимитом
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={`Показаны не все узлы: ${graph.nodes.length} из ${graph.total}. Сузьте фильтры или задайте корень: ?root=<id КЕ>&depth=1..6`}
        />
      )}
      <Space wrap style={{ marginBottom: 12 }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          placeholder="Поиск узла…"
          style={{ width: 240 }}
          value={qInput}
          onChange={(e) => setQInput(e.target.value)}
        />
        <Select
          mode="multiple"
          allowClear
          placeholder="Типы (критическая цепочка)"
          style={{ minWidth: 220 }}
          value={typesValue}
          onChange={(v) => setSt({ types: v })}
          options={Object.entries(tMeta).map(([code, meta]) => ({
            value: code,
            label: meta.label,
          }))}
        />
        <Select
          mode="multiple"
          allowClear
          placeholder="Статусы"
          style={{ minWidth: 180 }}
          value={statusValue}
          onChange={(v) => setSt({ status: v })}
          options={Object.entries(STATUS_META).map(([code, meta]) => ({
            value: code,
            label: meta.label,
          }))}
        />
        {qNorm && (
          <Tag color={matchedCount ? 'blue' : 'red'}>
            найдено: {matchedCount}
          </Tag>
        )}
      </Space>
      <Card
        ref={boxRef}
        title="Визуализатор связей — критическая цепочка"
        extra={
          <Space wrap>
            <Tag color={slow ? 'red' : 'green'}>
              построение: {graph.build_ms} мс (норма ≤ 1500 мс)
            </Tag>
            <Tag>КЕ: {nodes.length}</Tag>
            <Tag>связей: {edges.length}</Tag>
            <Button
              size="small"
              icon={fullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
              onClick={toggleFullscreen}
              title="Полный экран"
              aria-pressed={fullscreen}
            >
              {fullscreen ? 'Свернуть' : 'Полный экран'}
            </Button>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              onClick={load}
              loading={loading}
            >
              Обновить
            </Button>
          </Space>
        }
        style={{ height: fullscreen ? '100vh' : 'var(--cmdb-graph-h, calc(100vh - 190px))' }}
        styles={{ body: { height: 'calc(100% - 56px)', padding: 0 } }}
      >
        {nodes.length === 0 ? (
          <div className="center-block">
            <Empty description="Нет КЕ в критической цепочке" />
          </div>
        ) : (
          <div style={{ width: '100%', height: '100%', position: 'relative' }}>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodeClick={onNodeClick}
              fitView
              minZoom={0.2}
              maxZoom={2}
              proOptions={{ hideAttribution: true }}
              nodesDraggable
            >
              <Background />
              <Controls />
              <MiniMap pannable zoomable />
              <AutoFit nodes={nodes} edges={edges} qNorm={qNorm} />
            </ReactFlow>
            <div className="graph-legend">
              {Object.entries(tMeta).map(([code, meta]) => (
                <span key={code} className="legend-item">
                  <span className="legend-dot" style={{ background: meta.color }} />
                  {meta.label}
                </span>
              ))}
              <span className="legend-sep" />
              {/* P2: точки узлов — это статусы КЕ; показываем только встречающиеся */}
              {[...new Map(nodes.map((n) => [n.data.statusLabel, n.data.statusColor])).entries()]
                .filter(([label]) => label)
                .map(([label, hex]) => (
                  <span key={label} className="legend-item" title={`Статус КЕ: ${label}`}>
                    <span className="legend-dot" style={{ background: hex || '#bfbfbf' }} />
                    {label}
                  </span>
                ))}
              <span className="legend-sep" />
              {Object.entries(eMeta).map(([code, meta]) => (
                <span key={code} className="legend-item">
                  <span
                    className="legend-line"
                    style={{ background: meta.color }}
                  />
                  {meta.label}
                </span>
              ))}
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                клик или Enter по узлу — карточка КЕ
              </Typography.Text>
            </div>
          </div>
        )}
      </Card>
    </>
  );
}

export default function Topology() {
  return (
    <ReactFlowProvider>
      <TopologyInner />
    </ReactFlowProvider>
  );
}