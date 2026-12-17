import { randomBytes } from 'node:crypto';
import type { Server, Socket } from 'socket.io';

/**
 * LASER ARENA real multiplayer: in-memory rooms, server-authoritative combat.
 * No bots, no fake players — a room only ever contains real connected sockets
 * (plus a 30s reconnect grace window for a player who just dropped).
 */

// Arena layout duplicated from frontend/src/game/ArenaGame.tsx (COVERS).
// Keep these two lists in sync: cover must block shots identically on both sides.
const ARENA_HALF = 14;
const COVERS: { x: number; z: number; w: number; d: number; h: number }[] = [
  { x: 0, z: 0, w: 3.2, d: 1.1, h: 1.15 },
  { x: -5.5, z: 3.5, w: 1.1, d: 3.4, h: 2.2 },
  { x: 5.5, z: 3.5, w: 1.1, d: 3.4, h: 2.2 },
  { x: -5.5, z: -4.5, w: 3.4, d: 1.1, h: 1.15 },
  { x: 5.5, z: -4.5, w: 3.4, d: 1.1, h: 1.15 },
  { x: 0, z: -8.5, w: 1.4, d: 1.4, h: 2.6 },
  { x: -10, z: -1, w: 1.2, d: 4.2, h: 1.6 },
  { x: 10, z: -1, w: 1.2, d: 4.2, h: 1.6 },
  { x: -9, z: 8.5, w: 2.6, d: 1.1, h: 1.15 },
  { x: 9, z: 8.5, w: 2.6, d: 1.1, h: 1.15 },
  { x: -2.8, z: -11, w: 2.2, d: 1.1, h: 1.15 },
  { x: 2.8, z: 7.5, w: 2.2, d: 1.1, h: 1.15 },
  { x: -11, z: -10.5, w: 4, d: 3.4, h: 1.25 },
  { x: 11, z: -10.5, w: 4, d: 3.4, h: 1.25 },
  { x: -11, z: 11, w: 3, d: 2.4, h: 0.9 },
  { x: 11, z: 11, w: 3, d: 2.4, h: 0.9 },
];

const EYE = 1.62;
const MATCH_SECONDS = Number(process.env.MATCH_SECONDS ?? 180);
const WIN_SCORE = 1000;
const RESPAWN_MS = 2000;
const SHIELD_MS = 2000;
const RECONNECT_GRACE_MS = 30_000;
// Camera-session setup window after host start: match begins when every
// connected player reports ready, or when this deadline passes.
const INIT_MS = Number(process.env.INIT_MS ?? 15_000);
// LIVE DUEL setup: both front cameras + WebRTC video need longer to connect.
const DUEL_INIT_MS = Number(process.env.DUEL_INIT_MS ?? 20_000);
const SNAPSHOT_MS = 66; // ~15 Hz
const MAX_SPEED = 9; // sprint is 7.2 m/s client-side; loose cap, no rubber-banding
const PLAYER_RADIUS = 0.45;
const PLAYER_HEIGHT = 1.95;

// Weapon stats mirror frontend/src/game/tactical.ts WEAPONS.
const WEAPONS = {
  pulse: { damage: 34, intervalMs: 200, mag: 12, reloadMs: 1200 },
  rapid: { damage: 16, intervalMs: 90, mag: 24, reloadMs: 1700 },
} as const;
type WeaponId = keyof typeof WEAPONS;

type Team = 'A' | 'B';
/** team = avatar arena/camera teams; duel = 1v1 live-person duel. */
type RoomMode = 'team' | 'duel';
/**
 * Duel variant: 'gun' = co-located, rear camera, phone is the gun, the real
 * opponent stands in front (no video streaming); 'remote' = front-camera
 * WebRTC video duel for friends in different places. Null for team rooms.
 */
type DuelVariant = 'gun' | 'remote';
/** Body zones claimed by the shooter's on-device pose detection (duel). */
type DuelZone = 'head' | 'torso' | 'limb';
const DUEL_ZONE_MULT: Record<DuelZone, number> = { head: 2, torso: 1, limb: 0.6 };
type Phase = 'lobby' | 'initializing' | 'playing' | 'ended';

interface Player {
  id: string;
  token: string;
  socketId: string | null;
  callsign: string;
  team: Team;
  connected: boolean;
  disconnectedAt: number;
  x: number;
  z: number;
  yaw: number;
  pitch: number;
  lastMoveAt: number;
  health: number;
  alive: boolean;
  respawnAt: number;
  shieldUntil: number;
  weapon: WeaponId;
  ammo: Record<WeaponId, number>;
  reloadUntil: number;
  lastShotAt: number;
  score: number;
  eliminations: number;
  deaths: number;
  /** Camera session ready for the pending match (initializing handshake). */
  ready: boolean;
  /** Client-reported view: true = live camera, false = normal view, null = unknown. */
  camera: boolean | null;
}

interface Room {
  code: string;
  mode: RoomMode;
  variant: DuelVariant | null;
  teamSize: 1 | 2 | 4;
  phase: Phase;
  hostId: string;
  players: Map<string, Player>;
  teamScores: Record<Team, number>;
  endsAt: number;
  initEndsAt: number;
  winner: Team | 'draw' | null;
  createdAt: number;
}

const rooms = new Map<string, Room>();
export function roomCount(): number {
  return rooms.size;
}

// Unambiguous alphabet: no 0/O, 1/I/L.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function makeCode(): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    const bytes = randomBytes(6);
    let code = '';
    for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
    if (!rooms.has(code)) return code;
  }
  throw new Error('Could not allocate a room code');
}

function sanitizeCallsign(raw: unknown): string {
  const clean = String(raw ?? '')
    .replace(/[^\p{L}\p{N} _\-]/gu, '')
    .trim()
    .slice(0, 18);
  return clean || `GUEST-${Math.floor(1000 + Math.random() * 9000)}`;
}

const SPAWN_X = [-6.5, -4.8, 4.8, 6.5];
function spawnFor(room: Room, player: Player): { x: number; z: number; yaw: number } {
  const teammates = [...room.players.values()].filter((p) => p.team === player.team);
  const idx = Math.max(0, teammates.findIndex((p) => p.id === player.id));
  const x = SPAWN_X[idx % SPAWN_X.length];
  return player.team === 'A'
    ? { x, z: 11.5, yaw: 0 }
    : { x, z: -11.5, yaw: Math.PI };
}

function publicPlayer(p: Player, room: Room) {
  return {
    id: p.id,
    callsign: p.callsign,
    team: p.team,
    host: p.id === room.hostId,
    connected: p.connected,
    ready: p.ready,
    camera: p.camera,
    health: Math.max(0, Math.ceil(p.health)),
    alive: p.alive,
    score: p.score,
    eliminations: p.eliminations,
    deaths: p.deaths,
  };
}

function roomState(room: Room) {
  return {
    code: room.code,
    mode: room.mode,
    variant: room.variant,
    teamSize: room.teamSize,
    phase: room.phase,
    hostId: room.hostId,
    players: [...room.players.values()].map((p) => publicPlayer(p, room)),
    teamScores: room.teamScores,
    endsAt: room.phase === 'playing' ? room.endsAt : null,
    initEndsAt: room.phase === 'initializing' ? room.initEndsAt : null,
    winner: room.winner,
  };
}

function broadcastState(io: Server, room: Room) {
  io.to(room.code).emit('room:state', roomState(room));
}

function snapshot(room: Room) {
  return {
    t: Date.now(),
    timeLeft: Math.max(0, Math.ceil((room.endsAt - Date.now()) / 1000)),
    teamScores: room.teamScores,
    players: [...room.players.values()].map((p) => ({
      id: p.id,
      team: p.team,
      x: round3(p.x),
      z: round3(p.z),
      yaw: round3(p.yaw),
      pitch: round3(p.pitch),
      health: Math.max(0, Math.ceil(p.health)),
      alive: p.alive,
      shield: Date.now() < p.shieldUntil,
      connected: p.connected,
    })),
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function resetCombatant(room: Room, p: Player, now: number) {
  const spawn = spawnFor(room, p);
  p.x = spawn.x;
  p.z = spawn.z;
  p.yaw = spawn.yaw;
  p.pitch = 0;
  p.lastMoveAt = now;
  p.health = 100;
  p.alive = true;
  p.respawnAt = 0;
  p.shieldUntil = now + SHIELD_MS;
  p.ammo = { pulse: WEAPONS.pulse.mag, rapid: WEAPONS.rapid.mag };
  p.reloadUntil = 0;
  p.lastShotAt = 0;
}

/**
 * Host pressed START: enter the camera-session setup window. Combat state is
 * reset and spawns assigned so clients can render opponents around them while
 * cameras start, but the timer and shooting only begin in beginMatch().
 */
function startInitializing(io: Server, room: Room) {
  const now = Date.now();
  room.phase = 'initializing';
  room.winner = null;
  room.teamScores = { A: 0, B: 0 };
  room.initEndsAt = now + (room.mode === 'duel' ? DUEL_INIT_MS : INIT_MS);
  for (const p of room.players.values()) {
    p.score = 0;
    p.eliminations = 0;
    p.deaths = 0;
    p.ready = false;
    resetCombatant(room, p, now);
    if (p.socketId) {
      io.to(p.socketId).emit('match:you', { x: p.x, z: p.z, yaw: p.yaw, health: 100 });
    }
  }
  io.to(room.code).emit('match:initializing', { initEndsAt: room.initEndsAt });
  broadcastState(io, room);
  io.to(room.code).emit('match:snapshot', snapshot(room));
}

function allConnectedReady(room: Room): boolean {
  const connected = [...room.players.values()].filter((p) => p.connected);
  return connected.length > 0 && connected.every((p) => p.ready);
}

function beginMatch(io: Server, room: Room) {
  if (room.phase !== 'initializing') return;
  const hasA = [...room.players.values()].some((p) => p.team === 'A');
  const hasB = [...room.players.values()].some((p) => p.team === 'B');
  if (!hasA || !hasB) {
    // A whole team left during setup — back to lobby instead of a solo match.
    room.phase = 'lobby';
    io.to(room.code).emit('match:cancelled', { reason: 'A TEAM LEFT DURING SETUP' });
    broadcastState(io, room);
    return;
  }
  const now = Date.now();
  room.phase = 'playing';
  room.endsAt = now + MATCH_SECONDS * 1000;
  for (const p of room.players.values()) {
    resetCombatant(room, p, now); // fresh shield/ammo at the real start
    if (p.socketId) {
      io.to(p.socketId).emit('match:you', { x: p.x, z: p.z, yaw: p.yaw, health: 100 });
    }
  }
  io.to(room.code).emit('match:started', { endsAt: room.endsAt });
  broadcastState(io, room);
  io.to(room.code).emit('match:snapshot', snapshot(room));
}

function endMatch(io: Server, room: Room, winner: Team | 'draw') {
  if (room.phase !== 'playing') return;
  room.phase = 'ended';
  room.winner = winner;
  io.to(room.code).emit('match:end', {
    winner,
    teamScores: room.teamScores,
    players: [...room.players.values()].map((p) => publicPlayer(p, room)),
  });
  broadcastState(io, room);
}

function removePlayer(io: Server, room: Room, player: Player) {
  room.players.delete(player.id);
  if (room.players.size === 0) {
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === player.id) {
    const next = [...room.players.values()].find((p) => p.connected) ?? [...room.players.values()][0];
    room.hostId = next.id;
  }
  broadcastState(io, room);
}

interface Vec { x: number; y: number; z: number }

/** Ray vs cover AABB (slab test). Returns distance or null. */
function rayCover(origin: Vec, dir: Vec): number | null {
  let best: number | null = null;
  for (const c of COVERS) {
    const min = { x: c.x - c.w / 2, y: 0, z: c.z - c.d / 2 };
    const max = { x: c.x + c.w / 2, y: c.h, z: c.z + c.d / 2 };
    let tmin = 0;
    let tmax = Infinity;
    let ok = true;
    for (const axis of ['x', 'y', 'z'] as const) {
      const o = origin[axis];
      const d = dir[axis];
      if (Math.abs(d) < 1e-9) {
        if (o < min[axis] || o > max[axis]) { ok = false; break; }
      } else {
        let t1 = (min[axis] - o) / d;
        let t2 = (max[axis] - o) / d;
        if (t1 > t2) [t1, t2] = [t2, t1];
        tmin = Math.max(tmin, t1);
        tmax = Math.min(tmax, t2);
        if (tmin > tmax) { ok = false; break; }
      }
    }
    if (ok && tmax > 0 && (best === null || tmin < best)) best = Math.max(tmin, 0);
  }
  // arena walls
  for (const axis of ['x', 'z'] as const) {
    const d = dir[axis];
    if (Math.abs(d) < 1e-9) continue;
    const t = ((d > 0 ? ARENA_HALF : -ARENA_HALF) - origin[axis]) / d;
    if (t > 0 && (best === null || t < best)) best = t;
  }
  return best;
}

/** Ray vs player capsule approximated as a vertical cylinder. */
function rayPlayer(origin: Vec, dir: Vec, p: Player): number | null {
  const ox = origin.x - p.x;
  const oz = origin.z - p.z;
  const a = dir.x * dir.x + dir.z * dir.z;
  if (a < 1e-9) return null;
  const b = 2 * (ox * dir.x + oz * dir.z);
  const c = ox * ox + oz * oz - PLAYER_RADIUS * PLAYER_RADIUS;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sqrt = Math.sqrt(disc);
  for (const t of [(-b - sqrt) / (2 * a), (-b + sqrt) / (2 * a)]) {
    if (t <= 0.1) continue;
    const y = origin.y + dir.y * t;
    if (y >= 0 && y <= PLAYER_HEIGHT) return t;
  }
  return null;
}

type Ack = (response: Record<string, unknown>) => void;

export function attachMultiplayer(io: Server) {
  // Global tick: snapshots, respawns, match timer, reconnect-grace cleanup.
  let lastSnapshot = 0;
  let lastInitSnapshot = 0;
  setInterval(() => {
    const now = Date.now();
    const doSnapshot = now - lastSnapshot >= SNAPSHOT_MS;
    if (doSnapshot) lastSnapshot = now;
    for (const room of [...rooms.values()]) {
      // drop players whose reconnect grace expired
      for (const p of [...room.players.values()]) {
        if (!p.connected && now - p.disconnectedAt > RECONNECT_GRACE_MS) {
          removePlayer(io, room, p);
        }
      }
      if (!rooms.has(room.code)) continue;
      if (room.phase === 'initializing') {
        if (allConnectedReady(room) || now >= room.initEndsAt) {
          beginMatch(io, room);
        } else if (doSnapshot && now - lastInitSnapshot >= 500) {
          lastInitSnapshot = now;
          io.to(room.code).emit('match:snapshot', snapshot(room));
        }
        continue;
      }
      if (room.phase !== 'playing') continue;
      for (const p of room.players.values()) {
        if (!p.alive && p.respawnAt > 0 && now >= p.respawnAt) {
          resetCombatant(room, p, now);
          io.to(room.code).emit('match:respawn', {
            playerId: p.id, x: p.x, z: p.z, yaw: p.yaw,
          });
        }
      }
      if (now >= room.endsAt) {
        const { A, B } = room.teamScores;
        endMatch(io, room, A === B ? 'draw' : A > B ? 'A' : 'B');
        continue;
      }
      if (doSnapshot) io.to(room.code).emit('match:snapshot', snapshot(room));
    }
  }, 50);

  io.on('connection', (socket: Socket) => {
    let myRoom: Room | null = null;
    let me: Player | null = null;

    const joinAck = (room: Room, player: Player) => ({
      ok: true,
      code: room.code,
      token: player.token,
      playerId: player.id,
      team: player.team,
      room: roomState(room),
      you: { x: player.x, z: player.z, yaw: player.yaw, health: Math.max(0, Math.ceil(player.health)) },
    });

    function attach(room: Room, player: Player) {
      myRoom = room;
      me = player;
      player.socketId = socket.id;
      player.connected = true;
      void socket.join(room.code);
    }

    function newPlayer(room: Room, callsign: unknown): Player {
      const countA = [...room.players.values()].filter((p) => p.team === 'A').length;
      const countB = [...room.players.values()].filter((p) => p.team === 'B').length;
      const player: Player = {
        id: randomBytes(6).toString('hex'),
        token: randomBytes(16).toString('hex'),
        socketId: null,
        callsign: sanitizeCallsign(callsign),
        team: countA <= countB ? 'A' : 'B',
        connected: true,
        disconnectedAt: 0,
        x: 0, z: 0, yaw: 0, pitch: 0,
        lastMoveAt: Date.now(),
        health: 100,
        alive: true,
        respawnAt: 0,
        shieldUntil: 0,
        weapon: 'pulse',
        ammo: { pulse: WEAPONS.pulse.mag, rapid: WEAPONS.rapid.mag },
        reloadUntil: 0,
        lastShotAt: 0,
        score: 0,
        eliminations: 0,
        deaths: 0,
        ready: false,
        camera: null,
      };
      room.players.set(player.id, player);
      const spawn = spawnFor(room, player);
      player.x = spawn.x;
      player.z = spawn.z;
      player.yaw = spawn.yaw;
      if (room.phase === 'playing') {
        // Late joiner drops straight into the match on the smaller team.
        player.shieldUntil = Date.now() + SHIELD_MS;
      }
      return player;
    }

    socket.on('room:create', (payload: { size?: number; callsign?: string; mode?: string; variant?: string }, ack?: Ack) => {
      const mode: RoomMode = payload?.mode === 'duel' ? 'duel' : 'team';
      // Duel rooms default to the remote video variant for older clients;
      // gun rooms must ask for it explicitly.
      const variant: DuelVariant | null =
        mode === 'duel' ? (payload?.variant === 'gun' ? 'gun' : 'remote') : null;
      const size = mode === 'duel' ? 1 : payload?.size === 1 || payload?.size === 4 ? payload.size : 2;
      const room: Room = {
        code: makeCode(),
        mode,
        variant,
        teamSize: size,
        phase: 'lobby',
        hostId: '',
        players: new Map(),
        teamScores: { A: 0, B: 0 },
        endsAt: 0,
        initEndsAt: 0,
        winner: null,
        createdAt: Date.now(),
      };
      rooms.set(room.code, room);
      const player = newPlayer(room, payload?.callsign);
      room.hostId = player.id;
      attach(room, player);
      ack?.(joinAck(room, player));
      broadcastState(io, room);
    });

    socket.on('room:join', (payload: { code?: string; callsign?: string }, ack?: Ack) => {
      const code = String(payload?.code ?? '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        ack?.({ ok: false, error: 'ROOM NOT FOUND — CHECK THE CODE' });
        return;
      }
      if (room.players.size >= room.teamSize * 2) {
        ack?.({ ok: false, error: 'ROOM IS FULL' });
        return;
      }
      const player = newPlayer(room, payload?.callsign);
      attach(room, player);
      ack?.(joinAck(room, player));
      broadcastState(io, room);
      if (room.phase === 'playing' || room.phase === 'initializing') {
        socket.emit('match:snapshot', snapshot(room));
      }
    });

    socket.on('room:rejoin', (payload: { code?: string; token?: string }, ack?: Ack) => {
      const code = String(payload?.code ?? '').trim().toUpperCase();
      const room = rooms.get(code);
      const player = room
        ? [...room.players.values()].find((p) => p.token === payload?.token)
        : undefined;
      if (!room || !player) {
        ack?.({ ok: false, error: 'SESSION EXPIRED — JOIN AGAIN' });
        return;
      }
      attach(room, player);
      player.lastMoveAt = Date.now();
      ack?.(joinAck(room, player));
      broadcastState(io, room);
      if (room.phase === 'playing' || room.phase === 'initializing') socket.emit('match:snapshot', snapshot(room));
    });

    socket.on('room:leave', () => {
      if (myRoom && me) {
        void socket.leave(myRoom.code);
        removePlayer(io, myRoom, me);
      }
      myRoom = null;
      me = null;
    });

    socket.on('match:start', (_payload: unknown, ack?: Ack) => {
      if (!myRoom || !me) { ack?.({ ok: false, error: 'NOT IN A ROOM' }); return; }
      if (myRoom.hostId !== me.id) { ack?.({ ok: false, error: 'ONLY THE HOST CAN START' }); return; }
      if (myRoom.phase === 'playing' || myRoom.phase === 'initializing') { ack?.({ ok: false, error: 'MATCH ALREADY RUNNING' }); return; }
      const hasA = [...myRoom.players.values()].some((p) => p.team === 'A' && p.connected);
      const hasB = [...myRoom.players.values()].some((p) => p.team === 'B' && p.connected);
      if (!hasA || !hasB) {
        ack?.({ ok: false, error: 'NEED AT LEAST ONE PLAYER ON EACH TEAM' });
        return;
      }
      ack?.({ ok: true });
      startInitializing(io, myRoom);
    });

    socket.on('match:ready', (payload: { camera?: boolean }) => {
      if (!myRoom || !me) return;
      me.camera = payload?.camera === true;
      if (myRoom.phase !== 'initializing') return;
      me.ready = true;
      broadcastState(io, myRoom);
      if (allConnectedReady(myRoom)) beginMatch(io, myRoom);
    });

    // Lobby camera pre-check status (also used for the ready handshake).
    socket.on('player:camera', (payload: { camera?: boolean }) => {
      if (!myRoom || !me) return;
      me.camera = payload?.camera === true;
      broadcastState(io, myRoom);
    });

    socket.on('room:again', (_payload: unknown, ack?: Ack) => {
      if (!myRoom || !me) { ack?.({ ok: false, error: 'NOT IN A ROOM' }); return; }
      if (myRoom.hostId !== me.id) { ack?.({ ok: false, error: 'ONLY THE HOST CAN RESTART' }); return; }
      if (myRoom.phase !== 'ended') { ack?.({ ok: false, error: 'MATCH NOT FINISHED' }); return; }
      myRoom.phase = 'lobby';
      myRoom.winner = null;
      myRoom.teamScores = { A: 0, B: 0 };
      for (const p of myRoom.players.values()) {
        p.score = 0;
        p.eliminations = 0;
        p.deaths = 0;
        p.health = 100;
        p.alive = true;
        p.ready = false;
      }
      ack?.({ ok: true });
      broadcastState(io, myRoom);
    });

    socket.on('player:move', (payload: { x?: number; z?: number; yaw?: number; pitch?: number }) => {
      if (!myRoom || !me || myRoom.phase !== 'playing' || !me.alive) return;
      const x = Number(payload?.x);
      const z = Number(payload?.z);
      if (!Number.isFinite(x) || !Number.isFinite(z)) return;
      const now = Date.now();
      const dt = Math.max(0.016, Math.min(1, (now - me.lastMoveAt) / 1000));
      me.lastMoveAt = now;
      const lim = ARENA_HALF - 0.55;
      let nx = Math.max(-lim, Math.min(lim, x));
      let nz = Math.max(-lim, Math.min(lim, z));
      const dx = nx - me.x;
      const dz = nz - me.z;
      const dist = Math.hypot(dx, dz);
      const maxDist = MAX_SPEED * dt + 0.35; // slack for jitter
      if (dist > maxDist && dist > 0) {
        nx = me.x + (dx / dist) * maxDist;
        nz = me.z + (dz / dist) * maxDist;
      }
      me.x = nx;
      me.z = nz;
      if (Number.isFinite(payload?.yaw)) me.yaw = Number(payload.yaw);
      if (Number.isFinite(payload?.pitch)) {
        me.pitch = Math.max(-1.35, Math.min(1.35, Number(payload.pitch)));
      }
    });

    socket.on('player:weapon', (payload: { weapon?: string }) => {
      if (!me) return;
      if (payload?.weapon === 'pulse' || payload?.weapon === 'rapid') {
        me.weapon = payload.weapon;
        me.reloadUntil = 0;
      }
    });

    socket.on('player:reload', () => {
      if (!myRoom || !me || myRoom.phase !== 'playing' || !me.alive) return;
      const w = WEAPONS[me.weapon];
      if (me.ammo[me.weapon] >= w.mag || Date.now() < me.reloadUntil) return;
      me.reloadUntil = Date.now() + w.reloadMs;
    });

    socket.on('player:shoot', (payload: {
      weapon?: string;
      origin?: number[];
      dir?: number[];
    }) => {
      if (!myRoom || !me || myRoom.phase !== 'playing' || !me.alive) return;
      const now = Date.now();
      const weaponId: WeaponId = payload?.weapon === 'rapid' ? 'rapid' : 'pulse';
      me.weapon = weaponId;
      const w = WEAPONS[weaponId];

      // finish a pending reload
      if (me.reloadUntil > 0 && now >= me.reloadUntil) {
        me.ammo[weaponId] = w.mag;
        me.reloadUntil = 0;
      }
      if (now - me.lastShotAt < w.intervalMs * 0.8) return; // fire-rate validation
      if (now < me.reloadUntil) return;
      if (me.ammo[weaponId] <= 0) {
        me.reloadUntil = now + w.reloadMs; // auto-reload, shot does not fire
        return;
      }
      const dirRaw = payload?.dir;
      if (!Array.isArray(dirRaw) || dirRaw.length !== 3) return;
      let dir: Vec = { x: Number(dirRaw[0]), y: Number(dirRaw[1]), z: Number(dirRaw[2]) };
      const len = Math.hypot(dir.x, dir.y, dir.z);
      if (!Number.isFinite(len) || len < 1e-6) return;
      dir = { x: dir.x / len, y: dir.y / len, z: dir.z / len };

      // Origin sanity: trust the client eye only near the server-known position.
      let origin: Vec = { x: me.x, y: EYE, z: me.z };
      const o = payload?.origin;
      if (Array.isArray(o) && o.length === 3 && o.every((n) => Number.isFinite(Number(n)))) {
        const cand = { x: Number(o[0]), y: Number(o[1]), z: Number(o[2]) };
        if (Math.hypot(cand.x - me.x, cand.z - me.z) <= 2.5 && cand.y > 0.4 && cand.y < 2.6) {
          origin = cand;
        }
      }

      me.lastShotAt = now;
      me.ammo[weaponId]--;
      if (me.ammo[weaponId] === 0) me.reloadUntil = now + w.reloadMs;

      const coverDist = rayCover(origin, dir) ?? 60;
      let hit: Player | null = null;
      let hitDist = Infinity;
      for (const p of myRoom.players.values()) {
        if (p.id === me.id || p.team === me.team || !p.alive || !p.connected) continue;
        const t = rayPlayer(origin, dir, p);
        if (t !== null && t < hitDist && t < coverDist) {
          hit = p;
          hitDist = t;
        }
      }
      const endDist = hit ? hitDist : Math.min(coverDist, 60);
      const end: Vec = {
        x: origin.x + dir.x * endDist,
        y: Math.max(0.02, origin.y + dir.y * endDist),
        z: origin.z + dir.z * endDist,
      };

      let eliminated = false;
      let shielded = false;
      if (hit) {
        if (now < hit.shieldUntil) {
          shielded = true;
        } else {
          hit.health -= w.damage;
          me.score += 10;
          myRoom.teamScores[me.team] += 10;
          if (hit.health <= 0) {
            eliminated = true;
            hit.health = 0;
            hit.alive = false;
            hit.deaths++;
            hit.respawnAt = now + RESPAWN_MS;
            me.eliminations++;
            me.score += 100;
            myRoom.teamScores[me.team] += 100;
          }
          if (hit.socketId) {
            io.to(hit.socketId).emit('match:hit', {
              fromId: me.id,
              damage: w.damage,
              health: Math.max(0, Math.ceil(hit.health)),
              fromAngle: Math.atan2(me.x - hit.x, me.z - hit.z),
              eliminated,
            });
          }
        }
      }

      io.to(myRoom.code).emit('match:shot', {
        shooterId: me.id,
        weapon: weaponId,
        from: [round3(origin.x), round3(origin.y), round3(origin.z)],
        to: [round3(end.x), round3(end.y), round3(end.z)],
        hitId: hit && !shielded ? hit.id : null,
        shielded,
        eliminated,
      });

      if (eliminated && hit) {
        io.to(myRoom.code).emit('match:elimination', {
          killerId: me.id,
          killerName: me.callsign,
          victimId: hit.id,
          victimName: hit.callsign,
          teamScores: myRoom.teamScores,
        });
        broadcastState(io, myRoom);
      }
      if (myRoom.teamScores[me.team] >= WIN_SCORE) {
        endMatch(io, myRoom, me.team);
      }
    });


    // REMOTE DUEL WebRTC signaling relay: only between the two players of a
    // remote-variant duel room (gun duels stream nothing — the opponent is
    // physically in front of you). The server never sees the video itself.
    socket.on('duel:signal', (payload: { kind?: string; data?: unknown }, ack?: Ack) => {
      if (!myRoom || !me) { ack?.({ ok: false, error: 'NOT IN A ROOM' }); return; }
      if (myRoom.mode !== 'duel' || myRoom.variant !== 'remote') {
        ack?.({ ok: false, error: 'NOT A REMOTE DUEL ROOM' });
        return;
      }
      const kind = payload?.kind;
      if (kind !== 'offer' && kind !== 'answer' && kind !== 'ice' && kind !== 'restart') {
        ack?.({ ok: false, error: 'BAD SIGNAL' });
        return;
      }
      let size = 0;
      try { size = JSON.stringify(payload?.data ?? null).length; } catch { size = Infinity; }
      if (size > 65_536) { ack?.({ ok: false, error: 'SIGNAL TOO LARGE' }); return; }
      const peer = [...myRoom.players.values()].find((p) => p.id !== me!.id);
      if (!peer || !peer.socketId) { ack?.({ ok: false, error: 'OPPONENT NOT CONNECTED' }); return; }
      io.to(peer.socketId).emit('duel:signal', { fromId: me.id, kind, data: payload?.data ?? null });
      ack?.({ ok: true });
    });

    // LIVE DUEL shot: the shooter's device ran pose detection on the
    // opponent's live video and claims a body zone (or null = miss).
    // The server fixes damage by zone and validates rate/ammo/alive;
    // hit claims are inherently trust-based (see README) but damage rate
    // is hard-capped here.
    socket.on('duel:shoot', (payload: { weapon?: string; zone?: string | null }) => {
      if (!myRoom || !me || myRoom.mode !== 'duel' || myRoom.phase !== 'playing' || !me.alive) return;
      const now = Date.now();
      const weaponId: WeaponId = payload?.weapon === 'rapid' ? 'rapid' : 'pulse';
      me.weapon = weaponId;
      const w = WEAPONS[weaponId];
      if (me.reloadUntil > 0 && now >= me.reloadUntil) {
        me.ammo[weaponId] = w.mag;
        me.reloadUntil = 0;
      }
      if (now - me.lastShotAt < w.intervalMs * 0.8) return;
      if (now < me.reloadUntil) return;
      if (me.ammo[weaponId] <= 0) {
        me.reloadUntil = now + w.reloadMs;
        return;
      }
      const zone: DuelZone | null =
        payload?.zone === 'head' || payload?.zone === 'torso' || payload?.zone === 'limb'
          ? payload.zone
          : null;
      const target = [...myRoom.players.values()].find((p) => p.id !== me!.id) ?? null;

      me.lastShotAt = now;
      me.ammo[weaponId]--;
      if (me.ammo[weaponId] === 0) me.reloadUntil = now + w.reloadMs;

      let damage = 0;
      let eliminated = false;
      let shielded = false;
      const hit = zone !== null && target !== null && target.alive && target.connected ? target : null;
      if (hit && zone) {
        if (now < hit.shieldUntil) {
          shielded = true;
        } else {
          damage = Math.round(w.damage * DUEL_ZONE_MULT[zone]);
          hit.health -= damage;
          me.score += 10;
          myRoom.teamScores[me.team] += 10;
          if (hit.health <= 0) {
            eliminated = true;
            hit.health = 0;
            hit.alive = false;
            hit.deaths++;
            hit.respawnAt = now + RESPAWN_MS;
            me.eliminations++;
            me.score += 100;
            myRoom.teamScores[me.team] += 100;
          }
          if (hit.socketId) {
            io.to(hit.socketId).emit('match:hit', {
              fromId: me.id,
              damage,
              zone,
              health: Math.max(0, Math.ceil(hit.health)),
              fromAngle: 0,
              eliminated,
            });
          }
        }
      }

      io.to(myRoom.code).emit('duel:shot', {
        shooterId: me.id,
        weapon: weaponId,
        zone,
        damage,
        hitId: hit && !shielded ? hit.id : null,
        shielded,
        eliminated,
        targetHealth: target ? Math.max(0, Math.ceil(target.health)) : null,
        teamScores: myRoom.teamScores,
      });

      if (eliminated && hit) {
        io.to(myRoom.code).emit('match:elimination', {
          killerId: me.id,
          killerName: me.callsign,
          victimId: hit.id,
          victimName: hit.callsign,
          teamScores: myRoom.teamScores,
        });
        broadcastState(io, myRoom);
      }
      if (myRoom.teamScores[me.team] >= WIN_SCORE) {
        endMatch(io, myRoom, me.team);
      }
    });

    socket.on('disconnect', () => {
      if (myRoom && me && me.socketId === socket.id) {
        me.connected = false;
        me.socketId = null;
        me.disconnectedAt = Date.now();
        broadcastState(io, myRoom);
        if (myRoom.phase === 'initializing' && allConnectedReady(myRoom)) {
          beginMatch(io, myRoom);
        }
      }
    });
  });
}
