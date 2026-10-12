import { ReloadOutlined } from '@ant-design/icons';
import {
  Button,
  Card,
  Empty,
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
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import ErrorState from '../components/ErrorState';
import PageHeader from '../components/PageHeader';
import useDocumentTitle from '../hooks/useDocumentTitle';
import {
  GRAPH_TYPE_META,
  STATUS_META,
} from '../status';

const NODE_W = 210;
const NODE_H = 76;

// Собственный узел: узел-карточка с цветом по типу КЕ
function CiNode({ data }) {
  return (
    <div className="ci-node" style={{ borderColor: data.color }}>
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
function layoutGraph(graph) {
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
    const typeMeta = GRAPH_TYPE_META[n.type_code] || { label: n.type_code, color: '#8c8c8c' };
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
      },
    };
  });

  const edges = graph.edges.map((e) => ({
    id: `e${e.id}`,
    source: String(e.source),
    target: String(e.target),
    label: e.rel_type,
    markerEnd: { type: MarkerType.ArrowClosed },
  }));

  return { nodes, edges };
}

export default function Topology() {
  const navigate = useNavigate();
  const [graph, setGraph] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  useDocumentTitle('Топология');

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    api('/api/ci/graph')
      .then(setGraph)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const { nodes, edges } = useMemo(
    () => (graph ? layoutGraph(graph) : { nodes: [], edges: [] }),
    [graph],
  );

  const onNodeClick = useCallback(
    (_event, node) => navigate(`/ci/${node.data.ciId}`),
    [navigate],
  );

  if (error) {
    return <ErrorState title="Не удалось построить граф" error={error} onRetry={load} />;
  }
  if (!graph) return <Spin size="large" />;

  const slow = graph.build_ms > 1500;

  return (
    <>
      <PageHeader
        breadcrumbs={[{ title: 'Главная', to: '/' }, { title: 'Топология' }]}
      />
      <Card
        title="Визуализатор связей — критическая цепочка"
      extra={
        <Space>
          <Tag color={slow ? 'red' : 'green'}>
            построение: {graph.build_ms} мс (норма ≤ 1500 мс)
          </Tag>
          <Tag>КЕ: {graph.nodes.length}</Tag>
          <Tag>связей: {graph.edges.length}</Tag>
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
      style={{ height: 'calc(100vh - 140px)' }}
      styles={{ body: { height: 'calc(100% - 56px)', padding: 0 } }}
    >
      {graph.nodes.length === 0 ? (
        <div className="center-block">
          <Empty description="Нет КЕ в критической цепочке" />
        </div>
      ) : (
        <div style={{ width: '100%', height: '100%' }}>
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
          </ReactFlow>
          <div className="graph-legend">
            {Object.entries(GRAPH_TYPE_META).map(([code, meta]) => (
              <span key={code} className="legend-item">
                <span className="legend-dot" style={{ background: meta.color }} />
                {meta.label}
              </span>
            ))}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              клик по узлу — карточка КЕ
            </Typography.Text>
          </div>
        </div>
      )}
      </Card>
    </>
  );
}
