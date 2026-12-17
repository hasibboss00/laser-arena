# LASER ARENA

Cross-platform browser laser tag. Normal Mode is a first-person 3D arena game;
AR Mode uses WebXR where the device genuinely supports it, with an honest
capability check and a Normal Mode fallback everywhere else.

## Status

- **Phase 1 — Foundation (done, live):** React + TypeScript + Vite frontend,
  Three.js / React Three Fiber hero scene, Zustand guest profile + settings
  (persisted on-device), device capability detection (WebGL, touch, camera
  API, WebXR immersive-ar), Express + Socket.IO backend with `/health`.
- **Phase 2 — Single + Arena gameplay (done):**
  - **Single Mode (camera):** the player stays in place, the rear camera is
    the live background (never recorded/uploaded), enemies spawn at random
    directions/distances and advance/shoot, aim by turning the phone
    (DeviceOrientation when available) with drag-to-aim always available,
    hold FIRE to shoot. Honest camera-based play — not WebXR surface
    tracking, no plane detection claimed. Camera denied/unavailable offers a
    one-tap Arena Practice fallback.
  - **Arena Practice (no camera):** first-person 28×28 m arena with cover and
    collision, desktop WASD + pointer-lock mouse and mobile joystick /
    drag-aim / FIRE controls, 5 AI opponents that move, strafe and shoot back.
  - Shared combat: laser blaster with tracers, recoil, reload, synthesized
    audio, health/score/timer HUD, 3:00 match — reach 1000 points to win
    (hit +10, elimination +100) — results screen and real stats recorded once
    to the guest profile.
- **Phase 3 — Tactical upgrade (done):** camera-mode battlefield setup
  (player-placed virtual cover + entry points, or AUTO-SETUP), FSM squad AI
  (defender/suppressor/flanker: enter, seek cover, peek-burst, flank, retreat),
  attack drone with charge telegraph, EASY/NORMAL/HARD difficulty, Pulse Rifle
  + Rapid Blaster. Arena Practice uses the same AI.
- **Phase 4 — Multiplayer (done):** real 1 VS 1, 2 VS 2 and 4 VS 4 online
  rooms. Host creates a room and shares a 6-character code or invite link
  (`?room=CODE`); teams auto-balance and the host can start as soon as both
  teams have one player (rooms need not be full; late joiners drop into the
  match). Server-authoritative health/damage/score (hit +10, elimination +100,
  first team to 1000 or highest score at 3:00), cover blocks shots on the
  server, respawn with shield, 30s reconnect grace via session token, host
  promotion. No bots or fake players. Verified by
  `npm run test:multiplayer -w backend` (two real socket clients play a
  scripted 1v1 against the built server).
- **Phase 5 — AR:** WebXR placement on supported Android; camera-based
  fallback where tracked AR is unavailable (iOS Safari has no WebXR
  immersive-ar, so full plane tracking is never claimed there).
- **Phase 6 — Finalization:** audio, leaderboard sync, performance pass,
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
