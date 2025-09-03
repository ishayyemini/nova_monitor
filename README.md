# Nova Monitor

Full‑stack (Vite + React + Express + SSH) web app that periodically runs a monitoring command (`sh ./monitor.sh` by default) on a remote server over SSH and displays the live output in the browser. The frontend auto‑refreshes every second.

## Features
- Express backend maintains a persistent SSH connection with automatic exponential backoff reconnects
- Executes a configurable monitor command on demand (default: `sh ./monitor.sh`)
- Frontend polls `/api/monitor` every 1s and shows stdout, stderr, exit code, timing, and status badge
- Health endpoint exposes connection + last result metadata
- Safe concurrency: rejects overlapping command executions (HTTP 429)
- Configurable via `.env` (see `.env.example`)

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Copy and edit environment variables
cp .env.example .env
$EDITOR .env   # fill in SSH_HOST, SSH_USER and auth

# 3. Run backend + frontend together
npm run dev:full

# 4. Open the app
open http://localhost:5173
```

If you only want the backend:
```bash
npm run server
```

## Environment Variables (`.env`)
| Variable | Required | Description |
|----------|----------|-------------|
| SERVER_PORT | No | Backend port (default 3001) |
| MONITOR_COMMAND | No | Override command (default `sh ./monitor.sh`) |
| SSH_HOST | Yes | Remote host/IP |
| SSH_PORT | No | Remote port (default 22) |
| SSH_USER | Yes | SSH username |
| SSH_PASSWORD | One of password/key | Password auth (avoid if possible) |
| SSH_KEY_PATH | One of password/key | Path to private key file (relative or absolute) |
| SSH_PASSPHRASE | No | Passphrase if key is encrypted |

Only set ONE of `SSH_PASSWORD` or `SSH_KEY_PATH` (key auth recommended).

## Remote Script Requirements
- The remote host must have the `monitor.sh` script in the SSH user's default directory OR use an absolute path in `MONITOR_COMMAND`.
- The script should exit promptly (≤ 1s ideal) since it is invoked every poll. Longer runtimes will serialize requests.

Example remote script (`monitor.sh`):
```bash
#!/usr/bin/env bash
set -euo pipefail
echo "Time: $(date -Iseconds)"
echo "Uptime: $(uptime)"
echo "Disk:"
df -h | head -n 5
echo "Memory:"
free -m || vm_stat 2>/dev/null | head -n 5
```

## API Endpoints
| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/monitor` | Executes monitor command and returns result JSON |
| GET | `/api/monitor?cmd=...` | (Optional) Run a custom safe command (avoid exposing arbitrary input in production) |
| GET | `/api/health` | Connection + last result metadata |

### `/api/monitor` Response (success)
```json
{
  "success": true,
  "code": 0,
  "signal": null,
  "stdout": "...",
  "stderr": "...",
  "durationMs": 42,
  "timestamp": "2025-09-03T12:34:56.789Z",
  "command": "sh ./monitor.sh"
}
```

### Possible Error Responses
| HTTP | Cause | Shape |
|------|-------|-------|
| 503 | SSH not configured or not yet connected | `{ success:false, error:"..." }` |
| 429 | Prior execution still running | `{ success:false, error:"...", lastMonitorResult:{...}}` |
| 500 | Execution/transport error | `{ success:false, error:"..." }` |

## Development Notes
- Frontend dev server (Vite) proxies `/api/*` → `http://localhost:3001`
- Hot reload works independently of backend restarts
- Backend attempts auto reconnect on disconnect (exponential up to 30s)
- Cancel / close with Ctrl+C (graceful SSH end)

## Production Considerations
| Concern | Recommendation |
|---------|---------------|
| Security | Restrict commands; wrap in fixed script; run behind auth / VPN |
| Output Size | Consider truncation or streaming if very large |
| Timing | If command is slow, increase poll interval or implement push (websocket) |
| Resilience | Add logging, metrics, and alerting on repeated SSH failures |

## Extending
- Add WebSocket stream for real-time incremental output
- Add multiple named commands `/api/monitor?name=disk`
- Persist historical results (SQLite / TSDB)
- Add UI controls (manual refresh, interval selector)

## License
Internal / TBD.
