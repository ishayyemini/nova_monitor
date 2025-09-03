import express from 'express';
import { Client as SSHClient } from 'ssh2';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

dotenv.config();

const PORT = process.env.SERVER_PORT ? Number(process.env.SERVER_PORT) : 3001;
const MONITOR_COMMAND = process.env.MONITOR_COMMAND || 'sh ./monitor.sh';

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
let lastMonitorResult = null; // cache last successful result
let execInProgress = false;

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
  if (conn) return; // already connected
  if (connecting) return;
  connecting = true;
  lastConnectAttempt = Date.now();
  const c = new SSHClient();
  console.log('[SSH] Attempting connection to', sshConfig.host);
  c.on('ready', () => {
    conn = c;
    connecting = false;
    reconnectAttempts = 0;
    console.log('[SSH] Connected');
  });
  c.on('error', (err) => {
    console.error('[SSH] Error:', err.message);
  });
  c.on('close', (hadError) => {
    console.warn('[SSH] Connection closed', hadError ? '(with error)' : '');
    conn = null;
    connecting = false;
    scheduleReconnect('close');
  });
  c.on('end', () => {
    console.warn('[SSH] Connection ended');
    conn = null;
    connecting = false;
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
  // wait briefly for connection
  const start = Date.now();
  while (Date.now() - start < 3000) {
    if (conn) return true;
    await new Promise(r => setTimeout(r, 100));
  }
  return !!conn;
}

function execMonitorCommand(command = MONITOR_COMMAND) {
  return new Promise((resolve, reject) => {
    if (!conn) return reject(new Error('Not connected'));
    const started = Date.now();
    conn.exec(command, (err, stream) => {
      if (err) return reject(err);
      let stdout = '';
      let stderr = '';
      stream.on('close', (code, signal) => {
        const result = {
          success: code === 0,
          code,
            signal,
          stdout,
          stderr,
          durationMs: Date.now() - started,
          timestamp: new Date().toISOString(),
          command,
        };
        lastMonitorResult = result;
        resolve(result);
      });
      stream.on('data', (data) => { stdout += data.toString(); });
      stream.stderr.on('data', (data) => { stderr += data.toString(); });
    });
  });
}

const app = express();
app.use(express.json());

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    ssh: !!conn,
    connecting,
    configured: !!sshConfig,
    lastConnectAttempt,
    lastMonitorResult,
  });
});

app.get('/api/monitor', async (req, res) => {
  const cmd = (req.query.cmd && typeof req.query.cmd === 'string') ? req.query.cmd : MONITOR_COMMAND;
  if (!sshConfig) {
    return res.status(503).json({ success: false, error: 'SSH not configured (set SSH_HOST, SSH_USER, auth).' });
  }
  const connected = await ensureConnection();
  if (!connected) {
    return res.status(503).json({ success: false, error: 'SSH not connected yet.' });
  }
  if (execInProgress) {
    return res.status(429).json({ success: false, error: 'Previous command still running', lastMonitorResult });
  }
  execInProgress = true;
  try {
    const result = await execMonitorCommand(cmd);
    res.json(result);
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  } finally {
    execInProgress = false;
  }
});

// Fallback root message
app.get('/', (_req, res) => {
  res.json({ service: 'nova_monitor backend', endpoints: ['/api/health', '/api/monitor'] });
});

app.listen(PORT, () => {
  console.log(`Backend server listening on :${PORT}`);
  // Attempt initial connection
  connect();
});

process.on('SIGINT', () => {
  console.log('Shutting down...');
  if (conn) conn.end();
  process.exit(0);
});

