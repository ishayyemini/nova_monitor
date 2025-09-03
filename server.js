import express from 'express';
import { Client as SSHClient } from 'ssh2';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

dotenv.config();

const PORT = process.env.SERVER_PORT ? Number(process.env.SERVER_PORT) : 3001;
const DEFAULT_MONITOR_CMD = process.env.MONITOR_COMMAND || 'sh ./monitor.sh';

// SSH configuration from environment
function buildSshConfig() {
  const { SSH_HOST, SSH_PORT, SSH_USER, SSH_PASSWORD, SSH_KEY_PATH, SSH_PASSPHRASE } = process.env;
  if (!SSH_HOST || !SSH_USER) {
    return null;
  }
  const cfg = {
    host: SSH_HOST,
    port: SSH_PORT ? Number(SSH_PORT) : 22,
    username: SSH_USER,
    readyTimeout: 20000,
  };
  if (SSH_KEY_PATH) {
    try {
      cfg.privateKey = fs.readFileSync(path.resolve(SSH_KEY_PATH));
      if (SSH_PASSPHRASE) cfg.passphrase = SSH_PASSPHRASE;
    } catch (e) {
      console.error('[SSH] Failed reading key file:', e.message);
    }
  } else if (SSH_PASSWORD) {
    cfg.password = SSH_PASSWORD;
  }
  return cfg;
}

let sshConfig = buildSshConfig();
let conn = null; // current SSH connection
let connecting = false;
let lastConnectAttempt = 0;
let reconnectTimer = null;

// Streaming state
let currentParams = null; // { dir, outfile, errfile }
const streamStates = {
  monitor: null,
  out: null,
  err: null,
};

const MAX_BUFFER_CHARS = 200_000; // per stream cap

function makeEmptyStreamState(name, command) {
  return {
    name,
    command,
    startedAt: new Date().toISOString(),
    buffer: '',
    ended: false,
    error: null,
  };
}

function trimBuffer(str) {
  if (str.length <= MAX_BUFFER_CHARS) return str;
  return str.slice(str.length - MAX_BUFFER_CHARS);
}

function destroyStream(key) {
  const s = streamStates[key];
  if (s && s._stream) {
    try { s._stream.close(); } catch {}
    try { s._stream.end(); } catch {}
  }
  streamStates[key] = null;
}

function destroyAllStreams() {
  ['monitor','out','err'].forEach(destroyStream);
}

function startStream(key, execCommand) {
  if (!conn) return;
  destroyStream(key);
  const state = makeEmptyStreamState(key, execCommand);
  streamStates[key] = state;
  try {
    conn.exec(execCommand, (err, stream) => {
      if (err) {
        state.error = err.message;
        state.ended = true;
        return;
      }
      state._stream = stream;
      stream.on('data', (d) => {
        state.buffer = trimBuffer(state.buffer + d.toString('utf8'));
      });
      stream.stderr.on('data', (d) => {
        // ignoring stderr per requirements
      });
      stream.on('close', () => {
        state.ended = true;
      });
      stream.on('error', (e) => {
        state.error = e.message;
        state.ended = true;
      });
    });
  } catch (e) {
    state.error = e.message;
    state.ended = true;
  }
}

function startAllStreams() {
  if (!conn) return;
  if (!currentParams) return;
  const { dir, outfile, errfile } = currentParams;
  const safeDir = dir.replace(/"/g,''); // naive quote strip
  const baseCd = `cd "${safeDir}" || cd ${safeDir}`; // attempt quoted then unquoted
  // Commands (monitor executed once; if script itself terminates we mark ended)
  const monitorCmd = `${baseCd} && ${DEFAULT_MONITOR_CMD}`;
  const outTailCmd = `${baseCd} && tail -f ${outfile}`;
  const errTailCmd = `${baseCd} && tail -f ${errfile}`;
  startStream('monitor', monitorCmd);
  startStream('out', outTailCmd);
  startStream('err', errTailCmd);
}

const RECONNECT_BASE_DELAY = 3000;
const RECONNECT_MAX_DELAY = 30000;
let reconnectAttempts = 0;

function scheduleReconnect(reason) {
  if (!sshConfig) return; // missing config
  if (connecting) return;
  const delay = Math.min(RECONNECT_BASE_DELAY * Math.pow(1.5, reconnectAttempts), RECONNECT_MAX_DELAY);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectAttempts++;
  console.log(`[SSH] Scheduling reconnect in ${Math.round(delay)}ms (${reason || 'unknown'})`);
  reconnectTimer = setTimeout(() => {
    connect();
  }, delay);
}

function connect() {
  if (!sshConfig) {
    console.warn('[SSH] Missing SSH env vars (SSH_HOST, SSH_USER). Server will operate in degraded mode.');
    return;
  }
  if (conn || connecting) return;
  connecting = true;
  lastConnectAttempt = Date.now();
  const c = new SSHClient();
  console.log('[SSH] Attempting connection to', sshConfig.host);
  c.on('ready', () => {
    conn = c;
    connecting = false;
    reconnectAttempts = 0;
    console.log('[SSH] Connected');
    // Restart streams on reconnect
    startAllStreams();
  });
  c.on('error', (err) => {
    console.error('[SSH] Error:', err.message);
  });
  c.on('close', (hadError) => {
    console.warn('[SSH] Connection closed', hadError ? '(with error)' : '');
    conn = null;
    connecting = false;
    destroyAllStreams();
    scheduleReconnect('close');
  });
  c.on('end', () => {
    console.warn('[SSH] Connection ended');
    conn = null;
    connecting = false;
    destroyAllStreams();
    scheduleReconnect('end');
  });
  try {
    c.connect(sshConfig);
  } catch (e) {
    connecting = false;
    console.error('[SSH] Immediate connection failure:', e.message);
    scheduleReconnect('immediate failure');
  }
}

async function ensureConnection() {
  if (conn) return true;
  if (!sshConfig) return false;
  if (!connecting) connect();
  const start = Date.now();
  while (Date.now() - start < 3000) {
    if (conn) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  return !!conn;
}

const app = express();
app.use(express.json());

app.post('/api/config', async (req, res) => {
  const { dir, outfile, errfile } = req.body || {};
  if (!dir || !outfile || !errfile) {
    return res.status(400).json({ ok: false, error: 'dir, outfile, errfile are required' });
  }
  currentParams = { dir, outfile, errfile };
  if (!(await ensureConnection())) {
    return res.status(202).json({ ok: true, warning: 'SSH not connected yet; streams will start once connected', params: currentParams });
  }
  startAllStreams();
  res.json({ ok: true, params: currentParams });
});

app.get('/api/streams', (_req, res) => {
  if (!currentParams) {
    return res.status(404).json({ ok: false, error: 'No configuration set yet (POST /api/config)' });
  }
  res.json({
    ok: true,
    ssh: !!conn,
    connecting,
    params: currentParams,
    streams: {
      monitor: streamStates.monitor && {
        command: streamStates.monitor.command,
        startedAt: streamStates.monitor.startedAt,
        ended: streamStates.monitor.ended,
        error: streamStates.monitor.error,
        text: streamStates.monitor.buffer,
      },
      out: streamStates.out && {
        command: streamStates.out.command,
        startedAt: streamStates.out.startedAt,
        ended: streamStates.out.ended,
        error: streamStates.out.error,
        text: streamStates.out.buffer,
      },
      err: streamStates.err && {
        command: streamStates.err.command,
        startedAt: streamStates.err.startedAt,
        ended: streamStates.err.ended,
        error: streamStates.err.error,
        text: streamStates.err.buffer,
      },
    }
  });
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    ssh: !!conn,
    connecting,
    configured: !!sshConfig,
    lastConnectAttempt,
    activeParams: currentParams,
    activeStreams: Object.fromEntries(Object.entries(streamStates).map(([k,v]) => [k, !!(v && !v.ended)])),
  });
});

// Legacy endpoint kept for backward compatibility (returns monitor stream snapshot if present)
app.get('/api/monitor', (req, res) => {
  if (streamStates.monitor) {
    return res.json({ success: true, stdout: streamStates.monitor.buffer, command: streamStates.monitor.command });
  }
  res.status(404).json({ success: false, error: 'Monitor stream not started. POST /api/config first.' });
});

app.get('/', (_req, res) => {
  res.json({ service: 'nova_monitor backend', endpoints: ['/api/config (POST)', '/api/streams', '/api/health'] });
});

app.listen(PORT, () => {
  console.log(`Backend server listening on :${PORT}`);
  connect();
});

process.on('SIGINT', () => {
  console.log('Shutting down...');
  destroyAllStreams();
  if (conn) conn.end();
  process.exit(0);
});
