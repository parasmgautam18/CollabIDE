# CollabIDE — Real-Time Collaborative Code Editor & Sandboxed Execution Engine

A full-stack collaborative coding IDE supporting conflict-free simultaneous editing (Yjs CRDT), live colored cursors and presence (Yjs Awareness), horizontal sync scaling via Redis Pub/Sub, asynchronous job execution via BullMQ, and hardened ephemeral Docker sandboxes for **C++23 (GCC 16)** and **Python 3.11**.

---

## Architecture

```mermaid
flowchart TB
    subgraph Clients["Browser Clients"]
        C1["Tab A<br/>Monaco + Yjs"]
        C2["Tab B<br/>Monaco + Yjs"]
    end

    subgraph SyncAPI["API & Sync Server Tier"]
        S1["Server Instance 1<br/>Express + ws (:3001)"]
        S2["Server Instance 2<br/>Express + ws (:3002)"]
    end

    subgraph RedisLayer["Redis 7 (AOF · noeviction)"]
        PS["Pub/Sub Channels<br/>collab:yjs:room:*"]
        Q["BullMQ Queue<br/>code-execution"]
    end

    subgraph Workers["Sandboxed Execution Tier"]
        W["BullMQ Worker<br/>concurrency: 2"]
        D["Docker Sandbox (--rm)<br/>no network · 128m RAM · 0.5 CPU<br/>64 PIDs · read-only · UID 10001 · 5s"]
    end

    C1 <-->|"WS /ws/:roomId · REST /api/*"| S1
    C2 <-->|"WS /ws/:roomId · REST /api/*"| S2

    S1 <-->|"CRDT + Awareness"| PS
    S2 <-->|"CRDT + Awareness"| PS

    S1 -->|"Enqueue / Poll"| Q
    S2 -->|"Enqueue / Poll"| Q

    Q <-->|"Pop job / Store result"| W
    W <-->|"spawn / stdout, stderr"| D

    classDef client fill:#e0f2fe,stroke:#0284c7,stroke-width:1.5px,color:#0f172a
    classDef server fill:#ede9fe,stroke:#7c3aed,stroke-width:1.5px,color:#0f172a
    classDef redis fill:#fef3c7,stroke:#d97706,stroke-width:1.5px,color:#0f172a
    classDef worker fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#0f172a
    classDef sandbox fill:#fee2e2,stroke:#dc2626,stroke-width:1.5px,color:#0f172a

    class C1,C2 client
    class S1,S2 server
    class PS,Q redis
    class W worker
    class D sandbox

    style Clients fill:transparent,stroke:#64748b,stroke-width:1px,stroke-dasharray:4 4
    style SyncAPI fill:transparent,stroke:#64748b,stroke-width:1px,stroke-dasharray:4 4
    style RedisLayer fill:transparent,stroke:#64748b,stroke-width:1px,stroke-dasharray:4 4
    style Workers fill:transparent,stroke:#64748b,stroke-width:1px,stroke-dasharray:4 4
```

### How Real-Time Scaling Works
- Each server instance generates a unique `instanceId` and opens dedicated `pub` and `sub` Redis connections.
- Local Yjs document and awareness updates broadcast immediately to sockets on that instance and publish binary envelopes (`originInstanceId`, `kind`, `payload`) on `collab:yjs:room:<roomId>`.
- Incoming envelopes matching the local `instanceId` are dropped; remote updates apply with `REDIS_ORIGIN` so they fan out to local WebSockets without re-publishing (zero echo loops).
- When a fresh server instance creates a room for the first time, it publishes a `SYNC_REQUEST` containing its state vector; peer instances reply with the missing CRDT diff (`SYNC_RESPONSE`) and active awareness snapshot so late-joining users on any instance see the full document and live cursors immediately.

---

## Folder Structure

```text
collab-ide/
├── docker-compose.yml                # Local Redis 7 (AOF, noeviction, localhost-bound)
├── package.json                      # Root convenience scripts (install, build, dev)
├── .gitignore                        # Ignores node_modules, dist, .env, logs
├── README.md
├── client/                           # React 18 + Vite + TypeScript + Tailwind v4 + Monaco
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts                # Proxies /ws and /api to :3001 + Monaco alias
│   ├── index.html
│   └── src/
│       ├── index.css                 # Theme tokens & Yjs remote cursor/label styles
│       ├── main.tsx
│       ├── App.tsx                   # Routing (/ and /room/:roomId) + Run/polling flow
│       ├── components/
│       │   ├── CodeEditor.tsx        # Bundled Monaco 0.58 + y-monaco + live cursors
│       │   ├── TopBar.tsx            # Language toggle, Run button, Share link, ActiveUsers
│       │   ├── OutputPanel.tsx       # stdout, stderr, exit code, timing, job status
│       │   └── ActiveUsers.tsx       # Presence avatars, connection dot, inline rename
│       ├── hooks/
│       │   └── useCollabRoom.ts      # Y.Doc, WebsocketProvider, Awareness, safe seeding
│       └── services/
│           └── api.ts                # POST /api/execute & abortable /api/status polling
├── server/                           # Express API Gateway + Yjs WebSocket Sync Server
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                  # HTTP/WS entrypoint, health checks, graceful shutdown
│       ├── ws/
│       │   └── yjsServer.ts          # Yjs protocol server + Redis Pub/Sub scaling
│       ├── routes/
│       │   └── execute.ts            # Validation, rate limiting, /execute & /status/:jobId
│       └── queue/
│           └── executionQueue.ts     # BullMQ producer & status mapper
├── worker/                           # Isolated Code Execution Worker
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                  # BullMQ worker (+ --local CLI mode)
│       └── sandbox/
│           ├── dockerRunner.ts       # Hardened docker run (--pull=never), timeouts, 64 KB cap
│           └── languageConfig.ts     # Allowlisted C++23 & Python 3.11 configs
└── sandboxes/                        # Minimal non-root execution images
    ├── cpp.Dockerfile                # alpine:edge + g++ 16 + musl-dev (UID 10001)
    └── python.Dockerfile             # python:3.11-alpine (UID 10001)
```

---

## Security Model

Every execution job runs inside a fresh, ephemeral container with layered defense in depth:

| Control | Implementation | Threat Mitigated |
| --- | --- | --- |
| Ephemeral lifecycle | `--rm --pull=never` + unique `--name collab-run-...` | Cross-job leakage; hangs pulling missing images |
| Network isolation | `--network none` | Data exfiltration, SSRF, C2, port scanning |
| Memory cap (no swap) | `--memory 128m --memory-swap 128m` | RAM exhaustion / swap-thrashing DoS |
| CPU cap | `--cpus 0.5` | Host CPU starvation |
| PID cap | `--pids-limit 64` | Fork bombs (`:(){ :|:& };:`, thread bombs) |
| Read-only rootfs | `--read-only` + `-v <dir>:/sandbox:ro` | Filesystem tampering & persistence |
| Scoped `/tmp` | C++: `32m,exec,nosuid,nodev`; Python: `16m,noexec,nosuid,nodev` | Disk fill; native binary drops in Python |
| Non-root execution | `USER 10001:10001` (`runner`) + `--user 10001:10001` | Container root escape / host file access |
| Capabilities dropped | `--cap-drop ALL --security-opt no-new-privileges:true` | Privilege escalation & kernel abuse |
| IPC & ulimits | `--ipc none --ulimit nofile=64:64 --ulimit fsize=10485760:10485760` | Shared-memory leaks, FD & file-size bombs |
| Strict timeout | `15s` C++ compile cap + `5s` execution cap via per-run marker; `docker kill` + `rm -f` + `SIGKILL` | Infinite loops, compile bombs, orphan containers |
| Python isolation | `python3 -I` + `PYTHONDONTWRITEBYTECODE=1` | `sys.path` hijacking & bytecode writes |
| Output & code caps | `128 KB` max code, `64 KB` max `stdout` / `stderr` each | Memory/log-flood DoS |
| No shell injection | `spawn('docker', args, { shell: false })` + allowlisted languages | Host command injection |
| Queue & API hygiene | `attempts: 1`, `30 req/min/IP` (`429`), Redis `noeviction` bound to `127.0.0.1` | Retry amplification, submission spam, key loss |

> **Production hardening note:** For hostile multi-tenant internet workloads, pair these Docker flags with a stronger isolation runtime (such as gVisor `runsc` or Firecracker microVMs) so untrusted code does not share the host Linux kernel.

---

## Run Locally

Follow these steps after cloning the repository on a fresh machine.

### 1. Prerequisites

Make sure you have:
- **Node.js `20.6+`** (required for native `--env-file-if-exists` support) and **npm**
- **Docker Engine** + **Docker Compose** (running, and accessible without `sudo` on Linux)

Verify everything in your terminal:

```bash
node -v
npm -v
docker --version
docker compose version
docker ps
```

If `docker` isn't installed yet:
- **Arch Linux:** `sudo pacman -S docker docker-compose && sudo systemctl enable --now docker`
- **Ubuntu / Debian:** Install [Docker Engine](https://docs.docker.com/engine/install/) with the Compose plugin, then `sudo systemctl enable --now docker`
- **macOS / Windows:** Install and launch **Docker Desktop** (Windows users should run commands inside **WSL 2**)

If `docker ps` prints **`permission denied`** on Linux, add your user to the `docker` group and refresh your shell (log out & back in afterwards so all new terminals pick it up permanently):

```bash
sudo groupadd -f docker
sudo usermod -aG docker "$USER"
newgrp docker
docker ps
```

### 2. Clone the Repository

```bash
git clone https://github.com/<your-username>/<your-repo>.git
cd <your-repo>/collab-ide
```

*(If `docker-compose.yml` is directly at your repository root, skip `/collab-ide`.)*

### 3. Install All Dependencies

```bash
npm run install:all
```

*(Runs `npm install` in `server/`, `worker/`, and `client/`.)*

### 4. Environment Variables (Optional)

All services ship with working local defaults (`localhost:3001`, `localhost:5173`, `redis://127.0.0.1:6379`) and use Node's `--env-file-if-exists=.env`, so `.env` files are **optional** for a default run. If you want to customize ports, URLs, or worker concurrency, create them now (`.env` files are git-ignored):

```bash
cat <<'EOF' > server/.env
PORT=3001
HOST=0.0.0.0
CLIENT_ORIGIN=http://localhost:5173
REDIS_URL=redis://127.0.0.1:6379
EXECUTION_QUEUE_NAME=code-execution
EOF

cat <<'EOF' > worker/.env
REDIS_URL=redis://127.0.0.1:6379
EXECUTION_QUEUE_NAME=code-execution
WORKER_CONCURRENCY=2
CPP_SANDBOX_IMAGE=collab-ide-sandbox-cpp:latest
PYTHON_SANDBOX_IMAGE=collab-ide-sandbox-python:latest
EOF

cat <<'EOF' > client/.env
VITE_API_URL=
VITE_WS_URL=
EOF
```

### 5. Start Redis

```bash
docker compose up -d
docker exec collab-ide-redis redis-cli ping
# Expected: PONG
```

### 6. Build the Sandbox Docker Images

Required once (and whenever you edit `sandboxes/*.Dockerfile`). Containers run with `--pull=never`, so missing images fail fast instead of pulling from Docker Hub:

```bash
npm run docker:build

# Confirm both images exist and run as non-root runner (UID 10001)
docker images collab-ide-sandbox-*
docker run --rm collab-ide-sandbox-cpp:latest id
docker run --rm collab-ide-sandbox-python:latest id
# Expected: uid=10001(runner) gid=10001(runner)
```

### 7. Start the Application

**Option A — Single command:**

```bash
npm run dev
```

*(Starts `server`, `worker`, and `client` together. Press `Ctrl+C` to stop all three.)*

**Option B — 3 separate terminal tabs (cleaner logs):**

```bash
# Terminal 1 — API & Yjs WebSocket Server (http://localhost:3001)
npm run dev:server

# Terminal 2 — BullMQ Execution Worker
npm run dev:worker

# Terminal 3 — React + Vite Frontend (http://localhost:5173)
npm run dev:client
```

### 8. Verify Everything Works

1. **API & Redis health check:**
   ```bash
   curl http://localhost:3001/api/health
   # Expected: "status":"ok","redis":"connected","redisPubSub":"connected"
   ```
2. **Real-time collaboration:** Open `http://localhost:5173/room/test` in **two browser tabs** side by side. Confirm `2 online`, two distinct colored avatars, live colored cursors with names, and conflict-free simultaneous typing.
3. **Sandboxed execution:** Click **Run** (or press `Ctrl/⌘ + Enter`) on both **C++** (`main.cpp`) and **Python** (`main.py`). Confirm status moves `Queued → Running → Completed` with `stdout`, `exit 0`, and runtime in `ms`.
4. **Timeout enforcement:** Run `while True: pass` (Python) or `int main() { while (true) {} }` (C++). Confirm it stops after ~`5000 ms` with **Timed Out** and `exit 124 (timeout)`.

### 9. Stop & Clean Up

- Press `Ctrl+C` in the terminal(s) running `npm run dev`.
- Stop Redis (keeps data): `docker compose down`
- Stop Redis and wipe persisted data: `docker compose down -v`

### Troubleshooting Common First-Time Issues

| Symptom | Cause | Fix |
| --- | --- | --- |
| `permission denied ... unix:///var/run/docker.sock` | Worker terminal lacks `docker` group | Run `sudo usermod -aG docker "$USER"`, open a fresh shell / run `newgrp docker`, and restart `worker` in that shell |
| `Unable to find image 'collab-ide-sandbox-*:latest' locally` | Sandbox images were not built yet | Run `npm run docker:build` from `collab-ide/` |
| `503` / `Redis is not connected` on **Run** | Redis container is stopped | Run `docker compose up -d` and verify `redis-cli ping` returns `PONG` |
| `EADDRINUSE` on `3001`, `5173`, or `6379` | Another process is already using the port | Stop the conflicting process (`ss -tlnp`) or change `PORT` in `server/.env` |
| `Timed out waiting for execution worker` | Worker process isn't running | Start `npm run dev:worker` (or check logs in `npm run dev`) |
| Red underlines in VS Code after cloning | `node_modules` not installed yet | Run `npm run install:all`, then run **TypeScript: Restart TS Server** |

---

## Horizontal Scaling (Multiple Sync Server Instances)

Start two independent server instances pointing at the same Redis instance:

```bash
# Terminal A
cd collab-ide/server
PORT=3001 npm run dev

# Terminal B
cd collab-ide/server
PORT=3002 npm run dev
```

Verify both instances report distinct `instanceId` values and `"redisPubSub": "connected"`:

```bash
curl http://localhost:3001/api/health
curl http://localhost:3002/api/health
```

Open two client tabs pointed at different instances (via your reverse proxy or `VITE_WS_URL`):

```bash
# Tab A connects to :3001
VITE_WS_URL=ws://localhost:3001/ws npm --prefix collab-ide/client run dev

# Or test directly via two Yjs clients connecting to ws://127.0.0.1:3001/ws/demo and ws://127.0.0.1:3002/ws/demo
```

Edits, late-joiner catch-up, and cursor awareness stay synced seamlessly across `:3001` and `:3002`.

---

## Security Limit Tests

Run these checks locally once Docker images are built to confirm every constraint holds (uses the worker's `--local` CLI mode):

```bash
cd collab-ide/worker
npm run build

# 1. Infinite loop timeout (expected: status="timeout", exitCode=124, ~5000ms)
node -e 'require("fs").writeFileSync("/tmp/t_loop.py", "while True:\n    pass\n")'
node dist/index.js --local python /tmp/t_loop.py

# 2. Fork bomb — shell style inside C++ (expected: blocked by --pids-limit 64, host unaffected)
cat <<'EOF' > /tmp/t_fork.cpp
#include <cstdlib>
#include <iostream>
int main() {
  int rc = std::system(":(){ :|:& };:");
  std::cout << "exit=" << rc << "\n";
  return 0;
}
EOF
node dist/index.js --local cpp /tmp/t_fork.cpp

# 3. Fork bomb — Python os.fork loop (expected: BlockingIOError / OSError, host unaffected)
cat <<'EOF' > /tmp/t_fork.py
import os
count = 0
try:
    while True:
        pid = os.fork()
        if pid == 0:
            __import__("time").sleep(10)
            os._exit(0)
        count += 1
except OSError as e:
    print(f"blocked after {count} forks: {e}")
EOF
node dist/index.js --local python /tmp/t_fork.py

# 4. Network egress blocked (expected: connection error under --network none)
cat <<'EOF' > /tmp/t_net.py
import urllib.request
try:
    urllib.request.urlopen("https://example.com", timeout=2)
    print("FAIL: network reachable")
except Exception as e:
    print("PASS: network blocked:", e)
EOF
node dist/index.js --local python /tmp/t_net.py

# 5. Read-only rootfs + non-root UID check (expected: uid=10001 and OSError on /sandbox & /etc)
cat <<'EOF' > /tmp/t_fs.py
import os
print("uid:", os.getuid(), "gid:", os.getgid())
for path in ["/etc/pwn", "/sandbox/pwn"]:
    try:
        open(path, "w").write("nope")
        print("FAIL: wrote", path)
    except OSError as e:
        print("PASS: blocked", path, e.strerror)
EOF
node dist/index.js --local python /tmp/t_fs.py

# 6. Memory limit (expected: exitCode=137, 128m memory hint)
node -e 'require("fs").writeFileSync("/tmp/t_oom.py", "x = bytearray(200 * 1024 * 1024)\n")'
node dist/index.js --local python /tmp/t_oom.py

# 7. Output flood truncation (expected: truncated=true, 64 KB notice)
node -e 'require("fs").writeFileSync("/tmp/t_flood.py", "print(\"A\" * 200000)\n")'
node dist/index.js --local python /tmp/t_flood.py

rm -f /tmp/t_loop.py /tmp/t_fork.cpp /tmp/t_fork.py /tmp/t_net.py /tmp/t_fs.py /tmp/t_oom.py /tmp/t_flood.py
```

---

## Environment Variables

| Variable | Service | Default | Description |
| --- | --- | --- | --- |
| `PORT` | `server` | `3001` | HTTP & WebSocket listen port |
| `HOST` | `server` | `0.0.0.0` | Bind interface |
| `CLIENT_ORIGIN` | `server` | `http://localhost:5173` | Comma-separated CORS allowed origins |
| `REDIS_URL` | `server`, `worker` | `redis://127.0.0.1:6379` | Redis URL for BullMQ and Yjs Pub/Sub |
| `EXECUTION_QUEUE_NAME` | `server`, `worker` | `code-execution` | Shared BullMQ queue name |
| `WORKER_CONCURRENCY` | `worker` | `2` | Max concurrent sandbox containers per worker |
| `CPP_SANDBOX_IMAGE` | `worker` | `collab-ide-sandbox-cpp:latest` | Docker image for C++ jobs |
| `PYTHON_SANDBOX_IMAGE` | `worker` | `collab-ide-sandbox-python:latest` | Docker image for Python jobs |
| `VITE_WS_URL` | `client` | `ws(s)://<host>/ws` | Optional WebSocket base URL override |
| `VITE_API_URL` | `client` | `""` (same-origin proxy) | Optional API base URL override |
