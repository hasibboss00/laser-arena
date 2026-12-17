# LASER ARENA

Cross-platform browser laser tag. Normal Mode is a first-person 3D arena game;
AR Mode uses WebXR where the device genuinely supports it, with an honest
capability check and a Normal Mode fallback everywhere else.

## Status

- **Phase 1 — Foundation (current):** React + TypeScript + Vite frontend,
  Three.js / React Three Fiber hero scene, Zustand guest profile + settings
  (persisted on-device), device capability detection (WebGL, touch, camera
  API, WebXR immersive-ar), Express + Socket.IO backend with `/health`.
- **Phase 2 — Normal gameplay:** FPS arena, desktop + mobile controls, weapon,
  enemy AI, health, scoring, match flow.
- **Phase 3 — Multiplayer:** rooms, codes, teams, server-authoritative combat.
- **Phase 4 — AR:** WebXR placement on supported Android; camera-based
  fallback where tracked AR is unavailable (iOS Safari has no WebXR
  immersive-ar, so full plane tracking is never claimed there).
- **Phase 5 — Finalization:** audio, leaderboard sync, performance pass,
  GitHub + Render deployment.

No fake players, rankings, or statistics are shown anywhere. Guest stats start
at zero and only change through real matches.

## Stack

- Frontend: React 19, TypeScript, Vite, Three.js, React Three Fiber, Drei,
  Zustand, Tailwind CSS 4
- Backend: Node.js, Express 5, Socket.IO
- Database (later phase): Supabase for accounts and persistent statistics
- Deployment: GitHub → Render Static Site (frontend) + Render Web Service
  (backend), see `render.yaml`

## Run locally

```bash
npm install
cp frontend/.env.example frontend/.env
cp backend/.env.example backend/.env
npm run dev:backend    # http://localhost:4000/health
npm run dev:frontend   # http://localhost:5173
```

## Build

```bash
npm run build          # frontend dist + backend dist
npm run typecheck
```

## Environment variables

Frontend (`frontend/.env`):

- `VITE_API_URL` — backend base URL
- `VITE_SOCKET_URL` — Socket.IO server URL

Backend (`backend/.env`):

- `PORT` — server port (Render sets this automatically)
- `CLIENT_ORIGIN` — comma-separated allowed frontend origins for CORS

Never put service-role keys or private credentials in frontend code.

## Deploy on Render

1. Push this repository to GitHub.
2. In Render, create a Blueprint from the repo (`render.yaml` is included),
   or create the two services manually:
   - **Static Site** `laser-arena`: root `frontend`,
     build `npm install && npm run build`, publish `dist`,
     rewrite `/*` → `/index.html`.
   - **Web Service** `laser-arena-server`: root `backend`,
     build `npm install && npm run build`, start `npm start`,
     health check `/health`.
3. Set `VITE_API_URL` / `VITE_SOCKET_URL` on the static site to the backend
   URL, and `CLIENT_ORIGIN` on the backend to the static site URL.
4. Redeploy the static site after changing `VITE_*` variables (they are baked
   in at build time).

Note: Render's free web service sleeps when idle, so the first multiplayer
connection after a quiet period can take ~30–60 seconds to wake.
