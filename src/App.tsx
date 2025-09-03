import { useEffect, useRef, useState, type ReactNode } from 'react';
import './App.css';

interface MonitorResult {
  success: boolean;
  code?: number;
  signal?: string;
  stdout?: string;
  stderr?: string;
  durationMs?: number;
  timestamp?: string;
  command?: string;
  error?: string;
}

function App() {
  const [data, setData] = useState<MonitorResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const intervalRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    function fetchMonitor() {
      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      fetch('/api/monitor', { signal: controller.signal })
        .then(async (res) => {
          const json = await res.json();
          if (!res.ok) {
            setError(json.error || `HTTP ${res.status}`);
            setData(json);
          } else {
            setError(null);
            setData(json);
          }
          setLastUpdated(Date.now());
        })
        .catch((e) => {
          if (e.name === 'AbortError') return; // ignore
          setError(e.message);
        })
        .finally(() => setLoading(false));
    }

    fetchMonitor();
    intervalRef.current = window.setInterval(fetchMonitor, 1000);
    return () => {
      if (intervalRef.current) window.clearInterval(intervalRef.current);
      if (abortRef.current) abortRef.current.abort();
    };
  }, []);

  return (
    <div style={{ padding: '1rem', fontFamily: 'system-ui, sans-serif' }}>
      <h1>Remote Monitor</h1>
      <p style={{ marginTop: '-0.5rem', color: '#666' }}>Polling <code>/api/monitor</code> every second.</p>
      <StatusBar loading={loading} error={error} lastUpdated={lastUpdated} connected={!!data && data.success} />
      <div style={{ display: 'grid', gap: '1rem', marginTop: '1rem' }}>
        <Panel title="Command">
          <pre style={{ margin: 0 }}>{data?.command || 'N/A'}</pre>
        </Panel>
        <Panel title="Stdout" grow>
          <CodeArea text={data?.stdout} placeholder="(no stdout)" />
        </Panel>
        <Panel title="Stderr">
          <CodeArea text={data?.stderr} placeholder="(no stderr)" />
        </Panel>
        <Panel title="Meta">
          <ul style={{ margin: 0, paddingLeft: '1.2rem', fontSize: '0.9rem' }}>
            <li>Success: {String(!!data?.success)}</li>
            <li>Exit code: {data?.code ?? '—'}</li>
            <li>Signal: {data?.signal ?? '—'}</li>
            <li>Duration: {data?.durationMs != null ? data?.durationMs + ' ms' : '—'}</li>
            <li>Timestamp: {data?.timestamp || '—'}</li>
          </ul>
        </Panel>
      </div>
      {error && (
        <div style={{ marginTop: '1rem', color: '#b00', fontWeight: 500 }}>Error: {error}</div>
      )}
    </div>
  );
}

function StatusBar({ loading, error, lastUpdated, connected }: { loading: boolean; error: string | null; lastUpdated: number | null; connected: boolean; }) {
  return (
    <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', fontSize: '0.85rem', marginTop: '0.5rem' }}>
      <Badge color={loading ? '#f0ad4e' : error ? '#d9534f' : connected ? '#28a745' : '#999'}>
        {loading ? 'Loading' : error ? 'Error' : connected ? 'OK' : 'Idle'}
      </Badge>
      <span style={{ color: '#666' }}>Last updated: {lastUpdated ? new Date(lastUpdated).toLocaleTimeString() : '—'}</span>
      {error && <span style={{ color: '#d9534f' }}>{error}</span>}
    </div>
  );
}

function Badge({ children, color }: { children: ReactNode; color: string }) {
  return (
    <span style={{ background: color, color: '#fff', padding: '0.25rem 0.55rem', borderRadius: '0.5rem', fontWeight: 600 }}>
      {children}
    </span>
  );
}

function Panel({ title, children, grow }: { title: string; children: ReactNode; grow?: boolean }) {
  return (
    <div style={{ border: '1px solid #ddd', borderRadius: 6, padding: '0.5rem 0.75rem', display: 'flex', flexDirection: 'column', minHeight: grow ? 240 : undefined }}>
      <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: 0.5, fontWeight: 600, color: '#555', marginBottom: 4 }}>{title}</div>
      <div style={{ flex: grow ? 1 : undefined, overflow: 'auto' }}>{children}</div>
    </div>
  );
}

function CodeArea({ text, placeholder }: { text?: string; placeholder?: string }) {
  return (
    <pre style={{ margin: 0, fontSize: '0.75rem', lineHeight: 1.3, whiteSpace: 'pre-wrap', wordBreak: 'break-word', background: '#111', color: '#eee', padding: '0.5rem', borderRadius: 4, minHeight: 120 }}>
      {text?.trim() ? text : <span style={{ opacity: 0.4 }}>{placeholder}</span>}
    </pre>
  );
}

export default App;
