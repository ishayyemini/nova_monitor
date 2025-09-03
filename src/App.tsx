import { useEffect, useRef, useState, type ReactNode } from 'react';
import './App.css';

interface StreamSnapshot {
  command: string;
  startedAt: string;
  ended: boolean;
  error: string | null;
  text: string;
}
interface StreamsResponse {
  ok: boolean;
  ssh: boolean;
  connecting: boolean;
  params: { dir: string; outfile: string; errfile: string };
  streams: {
    monitor?: StreamSnapshot | null;
    out?: StreamSnapshot | null;
    err?: StreamSnapshot | null;
  };
}

// Helper to safely pull an error message from unknown JSON
function extractErrorMessage(v: unknown): string | null {
  if (v && typeof v === 'object' && 'error' in v) {
    const maybe = (v as { error?: unknown }).error;
    if (typeof maybe === 'string') return maybe;
  }
  return null;
}

function getQueryParam(name: string): string | null {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const v = url.searchParams.get(name);
  return v === null ? null : v;
}

function setQueryParams(params: Record<string,string>) {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  Object.entries(params).forEach(([k,v]) => {
    if (v) url.searchParams.set(k, v); else url.searchParams.delete(k);
  });
  // Avoid adding history entries repeatedly
  window.history.replaceState({}, '', url.toString());
}

function App() {
  const [dir, setDir] = useState(() => getQueryParam('dir') || '~');
  const [outfile, setOutfile] = useState(() => getQueryParam('outfile') || 'out.log');
  const [errfile, setErrfile] = useState(() => getQueryParam('errfile') || 'err.log');
  const [submitting, setSubmitting] = useState(false);
  const [configApplied, setConfigApplied] = useState(false);
  const [streams, setStreams] = useState<StreamsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const pollRef = useRef<number | null>(null);

  function submitConfig(e?: React.FormEvent) {
    if (e) e.preventDefault();
    setSubmitting(true);
    setError(null);
    fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir, outfile, errfile })
    })
      .then(async r => {
        const j = await r.json();
        if (!r.ok) {
          throw new Error(j.error || 'Failed to set config');
        }
        setConfigApplied(true);
        // Persist parameters to query string
        setQueryParams({ dir, outfile, errfile });
      })
      .catch(err => setError(err.message))
      .finally(() => setSubmitting(false));
  }

  useEffect(() => {
    if (!configApplied) return;
    function poll() {
      fetch('/api/streams')
        .then(async r => {
          const raw = await r.json();
          if (!r.ok) {
            const msg = extractErrorMessage(raw) || 'Fetch failed';
            throw new Error(msg);
          }
          const j = raw as StreamsResponse; // trust backend on success
          setStreams(j);
          setError(null);
          setLastUpdated(Date.now());
        })
        .catch(err => setError(err.message));
    }
    poll();
    pollRef.current = window.setInterval(poll, 1000);
    return () => { if (pollRef.current) window.clearInterval(pollRef.current); };
  }, [configApplied]);

  return (
    <div style={{ padding: '1rem', fontFamily: 'system-ui, sans-serif' }}>
      <h1>Remote Streams</h1>
      <p style={{ marginTop: '-0.35rem', color: '#666' }}>Configure directory & log files, then view 3 live outputs (monitor.sh, tail -f outfile, tail -f errfile).</p>

      <form onSubmit={submitConfig} style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'flex-end', justifyContent: 'center', marginBottom: '1rem' }}>
        <LabeledInput label="Directory" value={dir} onChange={setDir} placeholder="~/app" />
        <LabeledInput label="Out file" value={outfile} onChange={setOutfile} placeholder="out.log" />
        <LabeledInput label="Err file" value={errfile} onChange={setErrfile} placeholder="err.log" />
        <button type="submit" disabled={submitting} style={{ height: 36, padding: '0 1rem' }}>
          {submitting ? 'Applying…' : (configApplied ? 'Reapply' : 'Apply')}
        </button>
      </form>

      <StatusBar loading={submitting || (configApplied && !streams)} error={error} lastUpdated={lastUpdated} connected={!!streams?.ssh} />

      {streams && (
        <div style={{ display: 'grid', gap: '1rem', gridTemplateColumns: 'repeat(auto-fit,minmax(600px,1fr))', marginTop: '1rem' }}>
          <StreamPanel title="monitor.sh" snapshot={streams.streams.monitor} />
          <StreamPanel title="tail -f {outfile}" snapshot={streams.streams.out} />
          <StreamPanel title="tail -f {errfile}" snapshot={streams.streams.err} />
        </div>
      )}

      {!streams && configApplied && !error && (
        <div style={{ marginTop: '1rem', fontSize: '0.85rem', color: '#666' }}>Waiting for first stream data…</div>
      )}

      {error && <div style={{ marginTop: '1rem', color: '#b00', fontWeight: 500 }}>Error: {error}</div>}
    </div>
  );
}

function LabeledInput({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v:string)=>void; placeholder?: string }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', fontSize: 12, fontWeight: 600, color: '#444' }}>
      <span style={{ marginBottom: 2 }}>{label}</span>
      <input
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        style={{ padding: '0.45rem 0.55rem', border: '1px solid #bbb', borderRadius: 4, fontSize: 14, minWidth: 160 }}
      />
    </label>
  );
}

function StreamPanel({ title, snapshot }: { title: string; snapshot?: StreamSnapshot | null }) {
  return (
    <div style={{ border: '1px solid #ddd', borderRadius: 6, padding: '0.5rem 0.75rem', display: 'flex', flexDirection: 'column-reverse', minHeight: 100, maxHeight: 500 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <div style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: 0.5, fontWeight: 600, color: '#555' }}>{title}</div>
        {snapshot && <Badge color={snapshot.error ? '#d9534f' : snapshot.ended ? '#999' : '#28a745'}>{snapshot.error ? 'Error' : snapshot.ended ? 'Ended' : 'Live'}</Badge>}
      </div>
      <div style={{ fontSize: '0.6rem', color: '#777', marginBottom: 4 }}>{snapshot?.command || '—'}</div>
      <pre style={{ display: 'flex', margin: 0, fontSize: '0.7rem', lineHeight: 1.28, whiteSpace: 'pre-wrap', wordBreak: 'break-word', background: '#111', color: '#eee', padding: '0.5rem', borderRadius: 4, flex: 1, overflow: 'auto', textAlign: 'start', flexDirection: 'column-reverse' }}>
        {snapshot?.text?.trim() ? snapshot.text : <span style={{ opacity: 0.4 }}>(no data)</span>}
      </pre>
      {snapshot?.error && <div style={{ color: '#d9534f', fontSize: '0.7rem', marginTop: 4 }}>Err: {snapshot.error}</div>}
    </div>
  );
}

function StatusBar({ loading, error, lastUpdated, connected }: { loading: boolean; error: string | null; lastUpdated: number | null; connected: boolean; }) {
  return (
    <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', fontSize: '0.8rem', marginTop: '0.25rem', justifySelf: 'center' }}>
      <Badge color={loading ? '#f0ad4e' : error ? '#d9534f' : connected ? '#28a745' : '#999'}>
        {loading ? 'Loading' : error ? 'Error' : connected ? 'Connected' : 'Idle'}
      </Badge>
      <span style={{ color: '#666' }}>Last update: {lastUpdated ? new Date(lastUpdated).toLocaleTimeString() : '—'}</span>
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

export default App;
