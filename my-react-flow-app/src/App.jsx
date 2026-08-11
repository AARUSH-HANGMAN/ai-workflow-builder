import { useState, useCallback, useRef, useMemo } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  applyEdgeChanges,
  addEdge,
  Background,
  Controls,
  MiniMap,
  MarkerType,
  Handle,
  Position,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

const NODE_TYPES_CONFIG = {
  start: { label: 'Start', icon: '▶', color: '#eef2ff', border: '#6366f1', fields: [] },
  llm_code_gen: {
    label: 'LLM Code Gen', icon: '</>', color: '#eff6ff', border: '#3b82f6',
    fields: [{ key: 'prompt', label: 'Prompt', type: 'textarea', required: true, chainable: true }],
  },
  general_query: {
    label: 'General Query', icon: '💬', color: '#eff6ff', border: '#3b82f6',
    fields: [{ key: 'prompt', label: 'Prompt', type: 'textarea', required: true, chainable: true }],
  },
  send_mail: {
    label: 'Send Mail', icon: '✉', color: '#fefce8', border: '#eab308',
    fields: [
      { key: 'to', label: 'To (email)', type: 'text', required: true, validate: (v) => /[^@]+@[^@]+\.[^@]+/.test(v) },
      { key: 'subject', label: 'Subject', type: 'text', required: true },
      { key: 'bodyPrompt', label: 'Describe what to say (optional)', type: 'textarea', required: false },
      { key: 'body', label: 'Body', type: 'textarea', required: true, chainable: true },
    ],
  },
  send_whatsapp: {
    label: 'Send WhatsApp', icon: '📱', color: '#f0fdf4', border: '#22c55e',
    fields: [
      { key: 'to', label: 'To (+countrycode number)', type: 'text', required: true, validate: (v) => /^\+\d{8,15}$/.test(v) },
      { key: 'message', label: 'Message', type: 'textarea', required: true, chainable: true },
    ],
  },
  delay: {
    label: 'Delay', icon: '⏱', color: '#f3e8ff', border: '#a855f7',
    fields: [{ key: 'seconds', label: 'Seconds to wait', type: 'text', required: true, validate: (v) => !isNaN(parseFloat(v)) }],
  },
  webhook: {
    label: 'Webhook', icon: '🌐', color: '#ffe4e6', border: '#f43f5e',
    fields: [
      { key: 'url', label: 'URL', type: 'text', required: true, validate: (v) => /^https?:\/\//.test(v) },
      { key: 'payload', label: 'JSON payload (optional)', type: 'textarea', required: false, chainable: true },
    ],
  },
  condition: {
    label: 'Condition', icon: '❓', color: '#fff7ed', border: '#f97316',
    fields: [{ key: 'condition', label: 'Condition to evaluate (AI decides true/false)', type: 'textarea', required: true, chainable: true }],
  },
  guardrail: {
    label: 'Guardrail', icon: '🛡', color: '#f0fdfa', border: '#0d9488',
    fields: [{ key: 'text', label: 'Text to check (e.g. {{input}})', type: 'textarea', required: true, chainable: true }],
  },
};

const STATUS_STYLE = {
  idle: (border) => ({ border: `2px solid ${border}`, boxShadow: '0 1px 3px rgba(0,0,0,0.06)', opacity: 1 }),
  running: { border: '2px solid #eab308', boxShadow: '0 0 0 4px rgba(234,179,8,0.18)', opacity: 1 },
  done: { border: '2px solid #22c55e', boxShadow: '0 0 0 4px rgba(34,197,94,0.15)', opacity: 1 },
  error: { border: '2px solid #ef4444', boxShadow: '0 0 0 4px rgba(239,68,68,0.18)', opacity: 1 },
  skipped: { border: '2px dashed #d1d5db', boxShadow: 'none', opacity: 0.4 },
};

const STORAGE_KEY = 'n8n_clone_workflow';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let idCounter = 1;
const nextId = () => `node_${idCounter++}`;

function validateNode(node) {
  const cfg = NODE_TYPES_CONFIG[node.data.nodeType];
  if (!cfg) return null;
  for (const field of cfg.fields) {
    const value = (node.data.config?.[field.key] || '').trim();
    if (field.required && !value) return `${cfg.label}: "${field.label}" is required`;
    if (value && field.validate && !field.validate(value)) return `${cfg.label}: "${field.label}" looks invalid`;
  }
  return null;
}

function buildNodeStyle(cfg) {
  return {
    ...STATUS_STYLE.idle(cfg.border),
    background: cfg.color, borderRadius: 12, padding: '12px 16px',
    minWidth: 180, fontSize: 13, fontWeight: 600, color: '#1f2937',
  };
}

function applyStatusStyle(node, status) {
  const cfg = NODE_TYPES_CONFIG[node.data.nodeType];
  const statusStyle = STATUS_STYLE[status];
  return { ...node.style, ...(typeof statusStyle === 'function' ? statusStyle(cfg.border) : statusStyle) };
}

function resolveTemplate(text, nodeId, edges, resultsMap) {
  if (!text || !text.includes('{{input}}')) return text;
  const parentIds = edges.filter((e) => e.target === nodeId).map((e) => e.source);
  const combined = parentIds.map((id) => resultsMap[id]).filter(Boolean).join('\n\n');
  return text.split('{{input}}').join(combined || '');
}

function ConditionNode({ data }) {
  const cfg = NODE_TYPES_CONFIG.condition;
  return (
    <div style={data.renderStyle || buildNodeStyle(cfg)}>
      <Handle type="target" position={Position.Top} />
      <div>{cfg.icon}  {cfg.label}</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, marginTop: 8, color: '#78716c', fontWeight: 700 }}>
        <span>TRUE</span>
        <span>FALSE</span>
      </div>
      <Handle type="source" position={Position.Bottom} id="true" style={{ left: '25%', background: '#22c55e', width: 9, height: 9 }} />
      <Handle type="source" position={Position.Bottom} id="false" style={{ left: '75%', background: '#ef4444', width: 9, height: 9 }} />
    </div>
  );
}

function GuardrailNode({ data }) {
  const cfg = NODE_TYPES_CONFIG.guardrail;
  return (
    <div style={data.renderStyle || buildNodeStyle(cfg)}>
      <Handle type="target" position={Position.Top} />
      <div>{cfg.icon}  {cfg.label}</div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, marginTop: 8, color: '#78716c', fontWeight: 700 }}>
        <span>SAFE</span>
        <span>BLOCKED</span>
      </div>
      <Handle type="source" position={Position.Bottom} id="true" style={{ left: '25%', background: '#22c55e', width: 9, height: 9 }} />
      <Handle type="source" position={Position.Bottom} id="false" style={{ left: '75%', background: '#ef4444', width: 9, height: 9 }} />
    </div>
  );
}

const nodeTypes = { condition: ConditionNode, guardrail: GuardrailNode };
const BRANCHING_TYPES = ['condition', 'guardrail'];

function Sidebar() {
  const onDragStart = (event, nodeType) => {
    event.dataTransfer.setData('application/reactflow', nodeType);
    event.dataTransfer.effectAllowed = 'move';
  };

  return (
    <div style={{ width: 220, padding: 18, borderRight: '1px solid #eef0f3', background: '#fcfcfd', overflowY: 'auto' }}>
      <h4 style={{ margin: '0 0 14px', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.8, color: '#9ca3af', fontWeight: 700 }}>
        Nodes
      </h4>
      {Object.entries(NODE_TYPES_CONFIG).map(([type, cfg]) => (
        <div
          key={type}
          draggable
          onDragStart={(e) => onDragStart(e, type)}
          style={{
            display: 'flex', alignItems: 'center', gap: 10, padding: '11px 12px', marginBottom: 9,
            background: '#fff', border: `1px solid #e5e7eb`, borderLeft: `4px solid ${cfg.border}`,
            borderRadius: 8, cursor: 'grab', fontSize: 13, fontWeight: 600, color: '#374151',
            boxShadow: '0 1px 2px rgba(0,0,0,0.03)', transition: 'transform 0.1s, box-shadow 0.1s',
          }}
          onMouseEnter={(e) => { e.currentTarget.style.boxShadow = '0 3px 8px rgba(0,0,0,0.08)'; e.currentTarget.style.transform = 'translateY(-1px)'; }}
          onMouseLeave={(e) => { e.currentTarget.style.boxShadow = '0 1px 2px rgba(0,0,0,0.03)'; e.currentTarget.style.transform = 'none'; }}
        >
          <span style={{ fontSize: 16, width: 22, textAlign: 'center' }}>{cfg.icon}</span>
          {cfg.label}
        </div>
      ))}
      <p style={{ fontSize: 11.5, color: '#9ca3af', marginTop: 18, lineHeight: 1.6 }}>
        Type <code style={{ background: '#f3f4f6', padding: '1px 4px', borderRadius: 3 }}>{'{{input}}'}</code> in a
        field to insert the connected upstream node's output. Condition/Guardrail nodes have two outputs — only the
        matching branch runs.
      </p>
    </div>
  );
}

function ConfigPanel({ selectedNode, onChange, onClose, onGenerateBody, generating }) {
  if (!selectedNode) return null;
  const cfg = NODE_TYPES_CONFIG[selectedNode.data.nodeType];

  return (
    <div style={{ width: 310, padding: 20, borderLeft: '1px solid #eef0f3', background: '#fcfcfd', overflowY: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h4 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8, fontSize: 15 }}>
          <span style={{ width: 28, height: 28, borderRadius: 8, background: cfg.color, border: `1.5px solid ${cfg.border}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14 }}>{cfg.icon}</span>
          {cfg.label}
        </h4>
        <button onClick={onClose} style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 17, color: '#9ca3af' }}>✕</button>
      </div>

      {cfg.fields.length === 0 && <p style={{ fontSize: 12, color: '#9ca3af', marginTop: 12 }}>No configuration needed.</p>}

      {cfg.fields.map((field) => {
        const value = selectedNode.data.config?.[field.key] || '';
        const fieldError = field.required && !value.trim() ? 'Required' : value && field.validate && !field.validate(value) ? 'Looks invalid' : null;

        return (
          <div key={field.key} style={{ marginTop: 16 }}>
            <label style={{ fontSize: 12, fontWeight: 700, display: 'block', marginBottom: 5, color: '#4b5563' }}>
              {field.label} {field.required && <span style={{ color: '#ef4444' }}>*</span>}
            </label>
            {field.type === 'textarea' ? (
              <textarea rows={4} value={value} onChange={(e) => onChange(selectedNode.id, field.key, e.target.value)}
                style={{ width: '100%', fontSize: 13, padding: 9, boxSizing: 'border-box', borderRadius: 7, border: `1.5px solid ${fieldError ? '#ef4444' : '#e5e7eb'}`, fontFamily: 'inherit', resize: 'vertical', outline: 'none' }} />
            ) : (
              <input type="text" value={value} onChange={(e) => onChange(selectedNode.id, field.key, e.target.value)}
                style={{ width: '100%', fontSize: 13, padding: 9, boxSizing: 'border-box', borderRadius: 7, border: `1.5px solid ${fieldError ? '#ef4444' : '#e5e7eb'}`, outline: 'none' }} />
            )}
            {fieldError && <div style={{ fontSize: 11, color: '#ef4444', marginTop: 4 }}>{fieldError}</div>}

            {field.chainable && (
              <button
                onClick={() => onChange(selectedNode.id, field.key, (value ? value + ' ' : '') + '{{input}}')}
                style={{ marginTop: 6, fontSize: 11, padding: '4px 9px', borderRadius: 5, border: '1px solid #a5b4fc', background: '#eef2ff', color: '#4f46e5', cursor: 'pointer', fontWeight: 600, marginRight: 6 }}
              >
                ⛓ Insert previous node's output
              </button>
            )}

            {field.key === 'bodyPrompt' && (
              <button onClick={() => value.trim() && onGenerateBody(selectedNode.id, value)} disabled={generating || !value.trim()}
                style={{ marginTop: 7, fontSize: 12, padding: '6px 12px', borderRadius: 6, border: '1px solid #6366f1', background: generating ? '#e0e7ff' : '#eef2ff', color: '#4f46e5', cursor: generating || !value.trim() ? 'default' : 'pointer', fontWeight: 700 }}>
                {generating ? 'Generating…' : '✨ Generate with AI'}
              </button>
            )}
          </div>
        );
      })}

      {selectedNode.data.result && (
        <div style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid #eef0f3' }}>
          <label style={{ fontSize: 12, fontWeight: 700, color: '#4b5563' }}>Last result</label>
          <pre style={{ fontSize: 11, whiteSpace: 'pre-wrap', background: '#fff', padding: 9, borderRadius: 7, border: '1px solid #eef0f3', marginTop: 7 }}>{selectedNode.data.result}</pre>
        </div>
      )}
    </div>
  );
}

function propagateSkip(nodeId, skipSet, edges, visited = new Set()) {
  if (visited.has(nodeId)) return;
  visited.add(nodeId);
  skipSet.add(nodeId);
  edges.filter((e) => e.source === nodeId).forEach((e) => propagateSkip(e.target, skipSet, edges, visited));
}

function Canvas() {
  const reactFlowWrapper = useRef(null);
  const { screenToFlowPosition } = useReactFlow();

  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [selectedNodeId, setSelectedNodeId] = useState(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState(null);
  const [generating, setGenerating] = useState(false);
  const [saveMsg, setSaveMsg] = useState(null);

  const selectedNode = useMemo(() => nodes.find((n) => n.id === selectedNodeId) || null, [nodes, selectedNodeId]);

  const onNodesChange = useCallback((changes) => setNodes((nds) => applyNodeChanges(changes, nds)), []);
  const onEdgesChange = useCallback((changes) => setEdges((eds) => applyEdgeChanges(changes, eds)), []);
  const onConnect = useCallback(
    (params) => setEdges((eds) => addEdge({ ...params, type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed, color: '#9ca3af' }, style: { stroke: '#9ca3af', strokeWidth: 1.8 } }, eds)),
    []
  );

  const onDragOver = useCallback((event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }, []);

  const onDrop = useCallback(
    (event) => {
      event.preventDefault();
      const nodeType = event.dataTransfer.getData('application/reactflow');
      if (!nodeType || !NODE_TYPES_CONFIG[nodeType]) return;

      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const cfg = NODE_TYPES_CONFIG[nodeType];
      const id = nextId();
      const isBranching = BRANCHING_TYPES.includes(nodeType);

      const newNode = {
        id,
        position,
        type: isBranching ? nodeType : undefined,
        data: { label: `${cfg.icon}  ${cfg.label}`, nodeType, config: {}, status: 'idle', renderStyle: buildNodeStyle(cfg) },
        style: isBranching ? undefined : buildNodeStyle(cfg),
      };
      setNodes((nds) => nds.concat(newNode));
    },
    [screenToFlowPosition]
  );

  const handleConfigChange = (nodeId, key, value) => {
    setNodes((nds) => nds.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, config: { ...n.data.config, [key]: value } } } : n)));
  };

  const handleGenerateBody = async (nodeId, prompt) => {
    setGenerating(true);
    try {
      const response = await fetch('http://localhost:8000/generate-mail-body', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }),
      });
      const data = await response.json();
      handleConfigChange(nodeId, 'body', data.body);
    } catch (err) {
      handleConfigChange(nodeId, 'body', `Error generating body: ${err.message}`);
    } finally {
      setGenerating(false);
    }
  };

  const setNodeStatus = (nodeId, status) => {
    setNodes((nds) =>
      nds.map((n) => {
        if (n.id !== nodeId) return n;
        const newStyle = applyStatusStyle(n, status);
        const isBranching = BRANCHING_TYPES.includes(n.type);
        return { ...n, data: { ...n.data, status, renderStyle: newStyle }, style: isBranching ? n.style : newStyle };
      })
    );
  };

  const getExecutionOrder = () => {
    const startNode = nodes.find((n) => n.data.nodeType === 'start');
    if (!startNode) return [];
    const order = [];
    const visited = new Set([startNode.id]);
    const queue = [startNode.id];
    while (queue.length > 0) {
      const currentId = queue.shift();
      edges.filter((e) => e.source === currentId).forEach((edge) => {
        if (!visited.has(edge.target)) {
          visited.add(edge.target);
          const targetNode = nodes.find((n) => n.id === edge.target);
          if (targetNode) { order.push(targetNode); queue.push(edge.target); }
        }
      });
    }
    return order;
  };

  const handleRun = async () => {
    setRunError(null);
    const order = getExecutionOrder();
    if (order.length === 0) { setRunError('Connect a Start node to at least one action node first.'); return; }
    for (const node of order) {
      const error = validateNode(node);
      if (error) { setRunError(`Fix before running — ${error}`); setSelectedNodeId(node.id); return; }
    }

    setRunning(true);
    nodes.forEach((n) => setNodeStatus(n.id, 'idle'));

    const startNode = nodes.find((n) => n.data.nodeType === 'start');
    const depthMap = { [startNode.id]: 0 };
    const bfsQueue = [startNode.id];
    while (bfsQueue.length > 0) {
      const currentId = bfsQueue.shift();
      edges.filter((e) => e.source === currentId).forEach((edge) => {
        if (!(edge.target in depthMap)) { depthMap[edge.target] = depthMap[currentId] + 1; bfsQueue.push(edge.target); }
      });
    }

    const maxDepth = Math.max(...order.map((n) => depthMap[n.id] ?? 0));
    const skipSet = new Set();
    const resultsMap = {};

    for (let depth = 1; depth <= maxDepth; depth++) {
      const nodesAtThisDepth = order.filter((n) => depthMap[n.id] === depth);
      if (nodesAtThisDepth.length === 0) continue;

      const activeNodes = nodesAtThisDepth.filter((n) => !skipSet.has(n.id));
      const skippedNodes = nodesAtThisDepth.filter((n) => skipSet.has(n.id));
      skippedNodes.forEach((n) => setNodeStatus(n.id, 'skipped'));
      if (activeNodes.length === 0) continue;

      activeNodes.forEach((n) => setNodeStatus(n.id, 'running'));

      await Promise.all(
        activeNodes.map(async (node) => {
          if (node.data.nodeType === 'delay') {
            const secs = parseFloat(node.data.config?.seconds || '1');
            await sleep(secs * 1000);
            const resultText = `Delayed ${secs}s`;
            resultsMap[node.id] = resultText;
            setNodes((nds) => nds.map((n) => (n.id === node.id ? { ...n, data: { ...n.data, result: resultText } } : n)));
            setNodeStatus(node.id, 'done');
            return;
          }

          const resolvedConfig = {};
          Object.entries(node.data.config || {}).forEach(([key, val]) => {
            resolvedConfig[key] = typeof val === 'string' ? resolveTemplate(val, node.id, edges, resultsMap) : val;
          });

          try {
            const response = await fetch('http://localhost:8000/execute-node', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ node_type: node.data.nodeType, config: resolvedConfig }),
            });
            const data = await response.json();
            const isError = !!data.error;
            const resultText = data.result || data.error;
            resultsMap[node.id] = resultText;
            setNodes((nds) => nds.map((n) => (n.id === node.id ? { ...n, data: { ...n.data, result: resultText } } : n)));
            setNodeStatus(node.id, isError ? 'error' : 'done');

            if (BRANCHING_TYPES.includes(node.data.nodeType) && !isError) {
              const takenBranch = data.passed ? 'true' : 'false';
              edges.filter((e) => e.source === node.id).forEach((e) => {
                if (e.sourceHandle !== takenBranch) propagateSkip(e.target, skipSet, edges);
              });
            }
          } catch (err) {
            const resultText = `Error: ${err.message}`;
            resultsMap[node.id] = resultText;
            setNodes((nds) => nds.map((n) => (n.id === node.id ? { ...n, data: { ...n.data, result: resultText } } : n)));
            setNodeStatus(node.id, 'error');
          }
        })
      );
      await sleep(300);
    }
    setRunning(false);
  };

  const handleSave = () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ nodes, edges, savedAt: new Date().toISOString() }));
    setSaveMsg('Workflow saved ✓');
    setTimeout(() => setSaveMsg(null), 2000);
  };

  const handleLoad = () => {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) { setSaveMsg('No saved workflow found'); setTimeout(() => setSaveMsg(null), 2000); return; }
    try {
      const payload = JSON.parse(raw);
      setNodes(payload.nodes || []);
      setEdges(payload.edges || []);
      const maxId = (payload.nodes || []).reduce((max, n) => {
        const num = parseInt(n.id.replace('node_', ''), 10);
        return isNaN(num) ? max : Math.max(max, num);
      }, 0);
      idCounter = maxId + 1;
      setSaveMsg('Workflow loaded ✓');
      setTimeout(() => setSaveMsg(null), 2000);
    } catch {
      setSaveMsg('Failed to load workflow');
      setTimeout(() => setSaveMsg(null), 2000);
    }
  };

  const handleClear = () => {
    if (!confirm('Clear the current canvas? This does not delete your saved workflow.')) return;
    setNodes([]); setEdges([]); setSelectedNodeId(null);
  };

  const btnBase = { padding: '8px 14px', borderRadius: 7, border: '1px solid #e5e7eb', cursor: 'pointer', background: '#fff', color: '#374151', fontWeight: 600, fontSize: 12.5 };

  return (
    <div style={{ display: 'flex', flex: 1, height: '100%', fontFamily: 'Inter, system-ui, -apple-system, sans-serif' }}>
      <Sidebar />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid #eef0f3', display: 'flex', gap: 10, alignItems: 'center', background: 'linear-gradient(180deg, #ffffff, #fbfbfc)', flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 16, color: '#111827', marginRight: 6 }}>⚡ Workflow Builder</strong>
          <button onClick={handleRun} disabled={running} style={{ padding: '8px 18px', borderRadius: 7, border: 'none', cursor: running ? 'default' : 'pointer', background: running ? '#a5b4fc' : 'linear-gradient(180deg,#6366f1,#4f46e5)', color: '#fff', fontWeight: 700, fontSize: 13, boxShadow: running ? 'none' : '0 2px 6px rgba(79,70,229,0.3)' }}>
            {running ? 'Running…' : '▶  Run Workflow'}
          </button>
          <div style={{ width: 1, height: 22, background: '#e5e7eb', margin: '0 4px' }} />
          <button onClick={handleSave} style={btnBase}>💾 Save</button>
          <button onClick={handleLoad} style={btnBase}>📂 Load</button>
          <button onClick={handleClear} style={{ ...btnBase, color: '#ef4444', borderColor: '#fecaca' }}>🗑 Clear</button>
          {saveMsg && <span style={{ fontSize: 12, color: '#22c55e', fontWeight: 600 }}>{saveMsg}</span>}
          {runError && <span style={{ fontSize: 12, color: '#ef4444', fontWeight: 600 }}>{runError}</span>}
        </div>

        <div ref={reactFlowWrapper} style={{ flex: 1, background: '#fafbfc' }} onDrop={onDrop} onDragOver={onDragOver}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_, node) => setSelectedNodeId(node.id)}
            onPaneClick={() => setSelectedNodeId(null)}
            deleteKeyCode={['Backspace', 'Delete']}
            defaultEdgeOptions={{ type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed, color: '#9ca3af' }, style: { stroke: '#9ca3af', strokeWidth: 1.8 } }}
            fitView
          >
            <Background gap={18} size={1.4} color="#e5e7eb" />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable nodeColor={(n) => NODE_TYPES_CONFIG[n.data?.nodeType]?.border || '#ccc'} maskColor="rgba(240,240,245,0.6)" style={{ border: '1px solid #eef0f3', borderRadius: 8 }} />
          </ReactFlow>
        </div>
      </div>
      <ConfigPanel selectedNode={selectedNode} onChange={handleConfigChange} onClose={() => setSelectedNodeId(null)} onGenerateBody={handleGenerateBody} generating={generating} />
    </div>
  );
}

export default function App() {
  return (
    <div style={{ width: '100vw', height: '100vh' }}>
      <ReactFlowProvider>
        <Canvas />
      </ReactFlowProvider>
    </div>
  );
}