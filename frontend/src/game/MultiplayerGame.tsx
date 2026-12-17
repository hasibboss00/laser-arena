import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import type { Socket } from 'socket.io-client';
import { useGameStore, type TeamSize, type WeaponId } from '../stores/useGameStore';
import { GameAudio } from './audio';
import { WEAPONS, angleDiff, panFor } from './tactical';
import {
  ARENA_HALF, COVERS, EYE, PLAYER_RADIUS,
  buildArena, buildEnemy, buildViewmodel, collidersFromCovers, pushOut,
  type Enemy,
} from './ArenaGame';
import {
  clearSession, connectSocket, inviteLink, loadSession, multiplayerConfigured, saveSession,
  type EliminationEvent, type HitEvent, type JoinAck, type MatchEnd, type RoomState,
  type ShotEvent, type Snapshot, type Team,
} from '../services/multiplayer';

const WIN_SCORE = 1000;
const TEAM_CSS: Record<Team, string> = { A: '#22d3ee', B: '#f97316' };

type Conn = 'connecting' | 'connected' | 'reconnecting' | 'error' | 'not-configured';

interface Hud {
  health: number;
  ammo: number;
  ammoMax: number;
  weapon: string;
  reloading: boolean;
  shield: boolean;
  dead: boolean;
  scoreA: number;
  scoreB: number;
  timeLeft: number;
  indicators: { diff: number }[];
}

interface EngineApi {
  onSnapshot: (s: Snapshot) => void;
  onShot: (s: ShotEvent) => void;
  onHit: (h: HitEvent) => void;
  onRespawn: (playerId: string, x: number, z: number, yaw: number) => void;
  teleport: (x: number, z: number, yaw: number) => void;
  setMove: (x: number, y: number) => void;
  aim: (dx: number, dy: number) => void;
  setFiring: (v: boolean) => void;
  reload: () => void;
  setSprint: (v: boolean) => void;
  switchWeapon: () => void;
  resume: () => void;
  setMenuOpen: (open: boolean) => void;
  stats: () => { shots: number; hits: number };
}

interface Avatar {
  enemy: Enemy;
  team: Team;
  nameSprite: THREE.Sprite;
  nameCanvas: HTMLCanvasElement;
  nameTexture: THREE.CanvasTexture;
  callsign: string;
  lastHealth: number;
  walkPhase: number;
  moving: boolean;
  deathAt: number; // local elapsed when death first observed, -1 alive
  flashUntil: number;
}

function drawNameplate(av: Avatar, health: number, friendly: boolean) {
  const ctx = av.nameCanvas.getContext('2d');
  if (!ctx) return;
  const w = av.nameCanvas.width;
  const h = av.nameCanvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(4,8,12,0.55)';
  ctx.fillRect(28, 6, w - 56, 34);
  ctx.font = 'bold 24px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillStyle = friendly ? '#a5f3fc' : '#fed7aa';
  ctx.fillText(av.callsign.slice(0, 18), w / 2, 32);
  // health bar
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.fillRect(48, 46, w - 96, 9);
  ctx.fillStyle = friendly ? '#22d3ee' : '#f97316';
  ctx.fillRect(48, 46, ((w - 96) * Math.max(0, health)) / 100, 9);
  av.nameTexture.needsUpdate = true;
}

/**
 * Camera-mode cover: the shared logical cover blocks rendered as translucent
 * tactical holograms over the player's real room. Cover that blocks shots on
 * the server is always visible — never an invisible blocker. No virtual
 * floor/walls: only a faint ground grid, boundary fence and the holograms.
 */
function buildHologramCovers(scene: THREE.Scene): THREE.Mesh[] {
  const blockers: THREE.Mesh[] = [];
  const fillMat = new THREE.MeshStandardMaterial({
    color: 0x0b2536, metalness: 0.15, roughness: 0.4,
    transparent: true, opacity: 0.38, emissive: 0x083344, emissiveIntensity: 0.7,
  });
  const edgeMat = new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.95 });
  const topMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.85 });
  for (const c of COVERS) {
    const geo = new THREE.BoxGeometry(c.w, c.h, c.d);
    const mesh = new THREE.Mesh(geo, fillMat);
    mesh.position.set(c.x, c.h / 2, c.z);
    scene.add(mesh);
    blockers.push(mesh);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat);
    edges.position.copy(mesh.position);
    scene.add(edges);
    const top = new THREE.Mesh(new THREE.BoxGeometry(c.w + 0.04, 0.045, c.d + 0.04), topMat);
    top.position.set(c.x, c.h + 0.02, c.z);
    scene.add(top);
  }
  // faint boundary fence so the logical arena edge is visible and fair
  const fenceMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee, transparent: true, opacity: 0.06,
    side: THREE.DoubleSide, depthWrite: false,
  });
  const fenceGeo = new THREE.PlaneGeometry(ARENA_HALF * 2, 2.4);
  const fences: [number, number, number][] = [
    [0, -ARENA_HALF, 0], [0, ARENA_HALF, Math.PI],
    [-ARENA_HALF, 0, Math.PI / 2], [ARENA_HALF, 0, -Math.PI / 2],
  ];
  for (const [x, z, ry] of fences) {
    const fence = new THREE.Mesh(fenceGeo, fenceMat);
    fence.position.set(x, 1.2, z);
    fence.rotation.y = ry;
    scene.add(fence);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(ARENA_HALF * 2, 0.05, 0.05), topMat);
    rail.position.set(x, 2.42, z);
    rail.rotation.y = ry;
    scene.add(rail);
  }
  const grid = new THREE.GridHelper(ARENA_HALF * 2, 28, 0x22d3ee, 0x155e75);
  const gridMat = grid.material as THREE.Material;
  gridMat.transparent = true;
  gridMat.opacity = 0.16;
  grid.position.y = 0.02;
  scene.add(grid);
  return blockers;
}

type ViewMode = 'camera' | 'arena';
type CamState = 'idle' | 'requesting' | 'live' | 'denied';

/** Local match state carried across an engine rebuild (camera <-> normal view). */
interface PersistedMatch {
  x: number; z: number; yaw: number; pitch: number;
  health: number; dead: boolean; shield: boolean;
  weaponId: WeaponId; ammo: Record<WeaponId, number>;
  shots: number; hits: number; scoreA: number; scoreB: number; timeLeft: number;
}

export default function MultiplayerGame() {
  const setPage = useGameStore((s) => s.setPage);
  const recordMatch = useGameStore((s) => s.recordMatch);
  const username = useGameStore((s) => s.username);
  const teamSize = useGameStore((s) => s.teamSize);
  const setTeamSize = useGameStore((s) => s.setTeamSize);

  const [conn, setConn] = useState<Conn>(multiplayerConfigured ? 'connecting' : 'not-configured');
  const [connectSecs, setConnectSecs] = useState(0);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [joinCode, setJoinCode] = useState(() => {
    const param = new URLSearchParams(window.location.search).get('room');
    return param ? param.toUpperCase().slice(0, 6) : '';
  });
  const [copied, setCopied] = useState('');
  const [results, setResults] = useState<MatchEnd | null>(null);
  const [killFeed, setKillFeed] = useState<{ id: number; text: string; mine: boolean }[]>([]);
  const [hud, setHud] = useState<Hud>({
    health: 100, ammo: 12, ammoMax: 12, weapon: 'PULSE RIFLE', reloading: false,
    shield: false, dead: false, scoreA: 0, scoreB: 0, timeLeft: 180, indicators: [],
  });
  const [hitMark, setHitMark] = useState(0);
  const [damageFlash, setDamageFlash] = useState(0);
  const [damageDir, setDamageDir] = useState<{ diff: number; at: number } | null>(null);
  const [feed, setFeed] = useState('');
  const [paused, setPaused] = useState(false);
  const [isTouch] = useState(
    () => typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window),
  );
  const [portrait, setPortrait] = useState(() => window.innerHeight > window.innerWidth);
  const [joyKnob, setJoyKnob] = useState({ x: 0, y: 0 });
  const [sprintOn, setSprintOn] = useState(false);
  // Live-camera multiplayer is the default view; the virtual arena is the
  // honest fallback when a camera is denied/unavailable (same match either way).
  const [viewMode, setViewMode] = useState<ViewMode>('camera');
  const [camState, setCamState] = useState<CamState>('idle');
  const [camError, setCamError] = useState('');
  const [initSecs, setInitSecs] = useState(0);
  const [gyroOn, setGyroOn] = useState(false);

  const socketRef = useRef<Socket | null>(null);
  const engineRef = useRef<EngineApi | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const myIdRef = useRef<string | null>(null);
  const myTeamRef = useRef<Team | null>(null);
  const roomRef = useRef<RoomState | null>(null);
  const spawnRef = useRef<{ x: number; z: number; yaw: number } | null>(null);
  const recordedRef = useRef(false);
  const viewModeRef = useRef<ViewMode>('camera');
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const readySentRef = useRef<number | null>(null);
  const persistRef = useRef<PersistedMatch | null>(null);
  const leavingRef = useRef(false);
  const feedTimer = useRef(0);
  const [myId, setMyId] = useState<string | null>(null);
  const [myTeam, setMyTeam] = useState<Team | null>(null);

  const inMatch = room?.phase === 'initializing' || room?.phase === 'playing' || room?.phase === 'ended';
  const connectedCount = room?.players.filter((p) => p.connected).length ?? 0;
  const readyCount = room?.players.filter((p) => p.connected && p.ready).length ?? 0;
  const isHost = Boolean(room && myId && room.hostId === myId);

  const showFeed = useCallback((text: string) => {
    setFeed(text);
    window.clearTimeout(feedTimer.current);
    feedTimer.current = window.setTimeout(() => setFeed(''), 1800);
  }, []);

  const chooseView = useCallback((v: ViewMode) => {
    viewModeRef.current = v;
    setViewMode(v);
  }, []);

  const attachVideo = useCallback((el: HTMLVideoElement | null) => {
    videoRef.current = el;
    if (el && streamRef.current && el.srcObject !== streamRef.current) {
      el.srcObject = streamRef.current;
      void el.play().catch(() => undefined);
    }
  }, []);

  const startCamera = useCallback(async (): Promise<boolean> => {
    if (streamRef.current) {
      setCamState('live');
      return true;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCamState('denied');
      setCamError('This browser does not expose a camera here.');
      socketRef.current?.emit('player:camera', { camera: false });
      return false;
    }
    setCamState('requesting');
    setCamError('');
    try {
      // iOS gyro permission needs a user gesture; piggyback on this call.
      const doe = DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<string>;
      };
      if (typeof doe.requestPermission === 'function') {
        try { await doe.requestPermission(); } catch { /* drag aim still works */ }
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      setCamState('live');
      socketRef.current?.emit('player:camera', { camera: true });
      return true;
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      setCamState('denied');
      setCamError(
        name === 'NotAllowedError'
          ? 'Camera permission was denied.'
          : 'No camera could be started on this device.',
      );
      socketRef.current?.emit('player:camera', { camera: false });
      return false;
    }
  }, []);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCamState('idle');
    socketRef.current?.emit('player:camera', { camera: false });
  }, []);

  // Auto-start the camera when a match initializes (or on late join into play).
  // If the browser blocks it without a tap, the overlay offers ENABLE CAMERA.
  useEffect(() => {
    if (
      (room?.phase === 'initializing' || room?.phase === 'playing')
      && viewMode === 'camera' && camState === 'idle'
    ) {
      void startCamera();
    }
  }, [room?.phase, viewMode, camState, startCamera]);

  // Ready handshake: camera live (or normal-view fallback chosen) -> ready.
  useEffect(() => {
    if (room?.phase !== 'initializing' || !room.initEndsAt) return;
    if (readySentRef.current === room.initEndsAt) return;
    const cameraReady = viewMode === 'camera' && camState === 'live';
    if (cameraReady || viewMode === 'arena') {
      readySentRef.current = room.initEndsAt;
      socketRef.current?.emit('match:ready', { camera: cameraReady });
    }
  }, [room?.phase, room?.initEndsAt, camState, viewMode]);

  // Initializing auto-start countdown.
  useEffect(() => {
    if (room?.phase !== 'initializing' || !room.initEndsAt) return;
    const deadline = room.initEndsAt;
    const tick = () => setInitSecs(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const t = window.setInterval(tick, 250);
    return () => window.clearInterval(t);
  }, [room?.phase, room?.initEndsAt]);

  // connecting elapsed timer (honest cold-start feedback)
  useEffect(() => {
    if (conn !== 'connecting' && conn !== 'reconnecting') return;
    setConnectSecs(0);
    const t = window.setInterval(() => setConnectSecs((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [conn]);

  useEffect(() => {
    const onResize = () => setPortrait(window.innerHeight > window.innerWidth);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  // ---- socket lifecycle ----
  useEffect(() => {
    if (!multiplayerConfigured) return;
    const socket = connectSocket();
    socketRef.current = socket;
    let everConnected = false;
    let autoJoinTried = false;

    const handleJoinAck = (ack: JoinAck, wasRejoin: boolean) => {
      setBusy(false);
      if (ack.ok && ack.code && ack.token && ack.playerId && ack.team && ack.room) {
        if (ack.room.mode === 'duel') {
          saveSession({ code: ack.code, token: ack.token });
          setPage(ack.room.variant === 'gun' ? 'gunduel' : 'duel');
          return;
        }
        myIdRef.current = ack.playerId;
        myTeamRef.current = ack.team;
        roomRef.current = ack.room;
        setMyId(ack.playerId);
        setMyTeam(ack.team);
        setRoom(ack.room);
        setError('');
        saveSession({ code: ack.code, token: ack.token });
        if (ack.you) spawnRef.current = { x: ack.you.x, z: ack.you.z, yaw: ack.you.yaw };
        // clean the invite param so a reload rejoins via session, not a fresh join
        if (window.location.search.includes('room=')) {
          window.history.replaceState(null, '', window.location.pathname);
        }
      } else {
        if (wasRejoin) {
          clearSession();
          roomRef.current = null;
          myIdRef.current = null;
          myTeamRef.current = null;
          setRoom(null);
          setMyId(null);
          setMyTeam(null);
          setResults(null);
          setPaused(false);
        }
        setError(ack.error ?? 'COULD NOT JOIN ROOM');
        // fall back to a deep-link code if the stored session was stale
        const param = new URLSearchParams(window.location.search).get('room');
        if (wasRejoin && param && !autoJoinTried) {
          autoJoinTried = true;
          setBusy(true);
          socket.emit('room:join',
            { code: param.toUpperCase(), callsign: useGameStore.getState().username },
            (a: JoinAck) => handleJoinAck(a, false));
        }
      }
    };

    socket.on('connect', () => {
      everConnected = true;
      setConn('connected');
      const session = loadSession();
      if (session) {
        setBusy(true);
        socket.emit('room:rejoin', session, (ack: JoinAck) => handleJoinAck(ack, true));
      } else {
        const param = new URLSearchParams(window.location.search).get('room');
        if (param && !autoJoinTried) {
          autoJoinTried = true;
          setBusy(true);
          socket.emit('room:join',
            { code: param.toUpperCase(), callsign: useGameStore.getState().username },
            (ack: JoinAck) => handleJoinAck(ack, false));
        }
      }
    });
    socket.on('disconnect', () => {
      if (!leavingRef.current && everConnected) setConn('reconnecting');
    });
    socket.io.on('reconnect_failed', () => {
      if (!leavingRef.current) setConn('error');
    });

    socket.on('room:state', (state: RoomState) => {
      roomRef.current = state;
      setRoom(state);
      if (state.phase === 'lobby') {
        setResults(null);
        persistRef.current = null;
      }
    });
    socket.on('match:initializing', () => {
      recordedRef.current = false;
      readySentRef.current = null;
      persistRef.current = null;
      setResults(null);
      setKillFeed([]);
      setPaused(false);
      setError('');
    });
    socket.on('match:started', () => {
      setResults(null);
      setPaused(false);
      showFeed('READY FOR COMBAT');
    });
    socket.on('match:cancelled', (c: { reason?: string }) => {
      setError(c.reason ?? 'MATCH CANCELLED');
      setPaused(false);
    });
    socket.on('match:you', (you: { x: number; z: number; yaw: number }) => {
      spawnRef.current = you;
      engineRef.current?.teleport(you.x, you.z, you.yaw);
    });
    socket.on('match:snapshot', (snap: Snapshot) => engineRef.current?.onSnapshot(snap));
    socket.on('match:shot', (shot: ShotEvent) => engineRef.current?.onShot(shot));
    socket.on('match:hit', (hit: HitEvent) => engineRef.current?.onHit(hit));
    socket.on('match:respawn', (r: { playerId: string; x: number; z: number; yaw: number }) => {
      if (r.playerId === myIdRef.current) spawnRef.current = { x: r.x, z: r.z, yaw: r.yaw };
      engineRef.current?.onRespawn(r.playerId, r.x, r.z, r.yaw);
    });
    socket.on('match:elimination', (e: EliminationEvent) => {
      const id = Date.now() + Math.random();
      const mine = e.killerId === myIdRef.current;
      setKillFeed((prev) => [...prev.slice(-3), {
        id, text: `${e.killerName} ▸ ${e.victimName}`, mine,
      }]);
      window.setTimeout(() => setKillFeed((prev) => prev.filter((k) => k.id !== id)), 4200);
      if (mine) showFeed('ELIMINATION +100');
      if (e.victimId === myIdRef.current) showFeed(`ELIMINATED BY ${e.killerName}`);
    });
    socket.on('match:end', (end: MatchEnd) => {
      setResults(end);
      setPaused(false);
      if (document.pointerLockElement) document.exitPointerLock();
      if (!recordedRef.current && myIdRef.current && myTeamRef.current) {
        recordedRef.current = true;
        const mine = end.players.find((p) => p.id === myIdRef.current);
        const stats = engineRef.current?.stats() ?? { shots: 0, hits: 0 };
        const won = end.winner === myTeamRef.current;
        recordMatch({
          eliminations: mine?.eliminations ?? 0,
          shots: stats.shots,
          hits: stats.hits,
          xp: Math.round((mine?.score ?? 0) / 10) + (won ? 50 : 0),
          won,
        });
      }
    });

    return () => {
      leavingRef.current = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function createRoom() {
    const socket = socketRef.current;
    if (!socket || busy) return;
    setBusy(true);
    setError('');
    socket.emit('room:create', { size: teamSize, callsign: username }, (ack: JoinAck) => {
      setBusy(false);
      if (ack.ok && ack.code && ack.token && ack.playerId && ack.team && ack.room) {
        myIdRef.current = ack.playerId;
        myTeamRef.current = ack.team;
        roomRef.current = ack.room;
        setMyId(ack.playerId);
        setMyTeam(ack.team);
        setRoom(ack.room);
        saveSession({ code: ack.code, token: ack.token });
        if (ack.you) spawnRef.current = { x: ack.you.x, z: ack.you.z, yaw: ack.you.yaw };
      } else {
        setError(ack.error ?? 'COULD NOT CREATE ROOM');
      }
    });
  }

  function joinRoom() {
    const socket = socketRef.current;
    const code = joinCode.trim().toUpperCase();
    if (!socket || busy || code.length < 4) return;
    setBusy(true);
    setError('');
    socket.emit('room:join', { code, callsign: username }, (ack: JoinAck) => {
      setBusy(false);
      if (ack.ok && ack.code && ack.token && ack.playerId && ack.team && ack.room) {
        myIdRef.current = ack.playerId;
        myTeamRef.current = ack.team;
        roomRef.current = ack.room;
        setMyId(ack.playerId);
        setMyTeam(ack.team);
        setRoom(ack.room);
        saveSession({ code: ack.code, token: ack.token });
        if (ack.you) spawnRef.current = { x: ack.you.x, z: ack.you.z, yaw: ack.you.yaw };
      } else {
        setError(ack.error ?? 'COULD NOT JOIN ROOM');
      }
    });
  }

  function leaveRoom(toPage: 'play' | 'home' = 'play') {
    leavingRef.current = true;
    stopCamera();
    socketRef.current?.emit('room:leave');
    clearSession();
    if (document.pointerLockElement) document.exitPointerLock();
    setPage(toPage);
  }

  function startMatch() {
    const socket = socketRef.current;
    if (!socket || busy) return;
    setBusy(true);
    setError('');
    socket.emit('match:start', {}, (ack: { ok: boolean; error?: string }) => {
      setBusy(false);
      if (!ack.ok) setError(ack.error ?? 'COULD NOT START');
    });
  }

  function playAgain() {
    const socket = socketRef.current;
    if (!socket || busy) return;
    setBusy(true);
    socket.emit('room:again', {}, (ack: { ok: boolean; error?: string }) => {
      setBusy(false);
      if (!ack.ok) setError(ack.error ?? 'COULD NOT RESTART');
    });
  }

  function retryConnect() {
    setConn('connecting');
    setError('');
    socketRef.current?.connect();
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        setCopied(label);
      } catch {
        setCopied('');
        setError(`COPY FAILED — CODE IS ${room?.code ?? ''}`);
      }
      ta.remove();
    }
    window.setTimeout(() => setCopied(''), 2000);
  }

  // ---- match engine (Three.js) ----
  useEffect(() => {
    if (!inMatch) return;
    const container = containerRef.current;
    const socketOrNull = socketRef.current;
    if (!container || !socketOrNull) return;
    const socket: Socket = socketOrNull;
    const store = useGameStore.getState();
    const quality = store.quality;
    const cameraMode = viewModeRef.current === 'camera';
    const shadows = quality !== 'low' && !cameraMode;
    const audio = new GameAudio();
    audio.init();
    const colliders = collidersFromCovers();

    const renderer = new THREE.WebGLRenderer({
      antialias: quality !== 'low',
      alpha: cameraMode,
      powerPreference: 'high-performance',
    });
    if (cameraMode) renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality === 'low' ? 1.25 : quality === 'high' ? 2 : 1.6));
    renderer.shadowMap.enabled = shadows;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(renderer.domElement);
    renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;';

    const scene = new THREE.Scene();
    if (!cameraMode) {
      scene.background = new THREE.Color(0x07090c);
      scene.fog = new THREE.Fog(0x07090c, 16, 38);
    }
    // Camera mode: world = shared logical space, scene camera sits at the
    // local player's logical position; the background is their real room.
    const camera = new THREE.PerspectiveCamera(cameraMode ? 72 : 75, 1, 0.05, 80);
    camera.rotation.order = 'YXZ';
    scene.add(camera);
    scene.add(new THREE.AmbientLight(cameraMode ? 0xbfd9e8 : 0x8fb8cc, cameraMode ? 0.95 : 0.55));
    const sun = new THREE.DirectionalLight(cameraMode ? 0xffffff : 0xdbeafe, cameraMode ? 1.6 : 1.5);
    sun.position.set(8, 14, 6);
    if (shadows) {
      sun.castShadow = true;
      sun.shadow.mapSize.set(1024, 1024);
      sun.shadow.camera.left = -16; sun.shadow.camera.right = 16;
      sun.shadow.camera.top = 16; sun.shadow.camera.bottom = -16;
      sun.shadow.camera.far = 40;
    }
    scene.add(sun);
    const cyanLight = new THREE.PointLight(0x0891b2, 60, 30);
    cyanLight.position.set(0, 5, 0);
    scene.add(cyanLight);
    const blockers = cameraMode ? buildHologramCovers(scene) : buildArena(scene, shadows);
    const view = buildViewmodel();
    camera.add(view.group);
    const muzzleLight = new THREE.PointLight(0x22d3ee, 0, 6);
    scene.add(muzzleLight);

    // tracer + impact pools (same pattern as Arena Practice)
    const tracerGeo = new THREE.CylinderGeometry(0.016, 0.016, 1, 6, 1, true);
    const tracers: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; until: number }[] = [];
    for (let i = 0; i < 32; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x67e8f9, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const mesh = new THREE.Mesh(tracerGeo, mat);
      mesh.visible = false;
      scene.add(mesh);
      tracers.push({ mesh, mat, until: 0 });
    }
    let tracerIdx = 0;
    const impactGeo = new THREE.SphereGeometry(0.09, 10, 8);
    const impacts: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; until: number }[] = [];
    for (let i = 0; i < 16; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xa5f3fc, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const mesh = new THREE.Mesh(impactGeo, mat);
      mesh.visible = false;
      scene.add(mesh);
      impacts.push({ mesh, mat, until: 0 });
    }
    let impactIdx = 0;
    const tmpA = new THREE.Vector3();
    const tmpB = new THREE.Vector3();
    const tmpC = new THREE.Vector3();
    const upAxis = new THREE.Vector3(0, 1, 0);

    function spawnTracer(from: THREE.Vector3, to: THREE.Vector3, color: number, now: number) {
      const t = tracers[tracerIdx++ % tracers.length];
      tmpC.subVectors(to, from);
      const len = Math.max(0.1, tmpC.length());
      t.mesh.position.copy(from).addScaledVector(tmpC, 0.5);
      t.mesh.scale.set(1, len, 1);
      t.mesh.quaternion.setFromUnitVectors(upAxis, tmpC.normalize());
      t.mat.color.setHex(color);
      t.mat.opacity = 0.95;
      t.mesh.visible = true;
      t.until = now + 0.09;
    }
    function spawnImpact(at: THREE.Vector3, color: number, now: number) {
      const im = impacts[impactIdx++ % impacts.length];
      im.mesh.position.copy(at);
      im.mesh.scale.setScalar(1);
      im.mat.color.setHex(color);
      im.mat.opacity = 0.9;
      im.mesh.visible = true;
      im.until = now + 0.18;
    }

    // ---- local player state ----
    const spawn = spawnRef.current ?? { x: 0, z: myTeamRef.current === 'B' ? -11.5 : 11.5, yaw: myTeamRef.current === 'B' ? Math.PI : 0 };
    const persist = persistRef.current;
    const playerPos = new THREE.Vector3(persist?.x ?? spawn.x, 0, persist?.z ?? spawn.z);
    let yaw = persist?.yaw ?? spawn.yaw;
    let pitch = persist?.pitch ?? 0;
    // Camera-mode aim: yaw = baseYaw (spawn facing) + gyro + drag offset.
    let baseYaw = yaw;
    let dragYaw = 0;
    let dragPitch = 0;
    let gyroYaw = 0;
    let gyroPitch = 0;
    let gyroAlpha0: number | null = null;
    let health = persist?.health ?? 100;
    let dead = persist?.dead ?? false;
    let shield = persist?.shield ?? true;
    let weaponId: WeaponId = persist?.weaponId ?? store.weapon;
    const ammoByWeapon: Record<WeaponId, number> = persist
      ? { ...persist.ammo }
      : { pulse: WEAPONS.pulse.mag, rapid: WEAPONS.rapid.mag };
    const weapon = () => WEAPONS[weaponId];
    const ammo = () => ammoByWeapon[weaponId];
    let reloadingUntil = 0;
    let reloadDur = WEAPONS.pulse.reload;
    let lastShotAt = -1;
    let firing = false;
    let sprintHeld = false;
    let recoil = 0;
    let bobPhase = 0;
    let shots = persist?.shots ?? 0;
    let hits = persist?.hits ?? 0;
    let scoreA = persist?.scoreA ?? roomRef.current?.teamScores.A ?? 0;
    let scoreB = persist?.scoreB ?? roomRef.current?.teamScores.B ?? 0;
    let timeLeft = persist?.timeLeft ?? 180;
    const keys = new Set<string>();
    const joy = { x: 0, y: 0 };
    const clock = new THREE.Clock();
    let elapsed = 0;
    let hudTimer = 0;
    let moveTimer = 0;
    let disposed = false;
    let pausedLocal = false;

    function applyWeaponVisual() {
      view.glowMat.color.setHex(WEAPONS[weaponId].color);
      view.glowMat.emissive.setHex(WEAPONS[weaponId].color);
    }
    applyWeaponVisual();

    // ---- remote avatars + snapshot interpolation ----
    const avatars = new Map<string, Avatar>();
    interface SnapBuf { at: number; players: Map<string, Snapshot['players'][number]> }
    const snapBuf: SnapBuf[] = [];

    const blobGeo = new THREE.CircleGeometry(0.55, 20);
    const blobMat = new THREE.MeshBasicMaterial({
      color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false,
    });
    function ensureAvatar(id: string, team: Team): Avatar {
      let av = avatars.get(id);
      if (av) return av;
      const enemy = buildEnemy(avatars.size + 1, shadows);
      if (cameraMode) {
        const blob = new THREE.Mesh(blobGeo, blobMat);
        blob.rotation.x = -Math.PI / 2;
        blob.position.y = 0.02;
        enemy.group.add(blob);
      }
      const friendly = team === myTeamRef.current;
      const color = friendly ? 0x22d3ee : 0xff5a1f;
      enemy.coreMat.color.setHex(color);
      enemy.coreMat.emissive.setHex(color);
      enemy.torsoMat.emissive.setHex(friendly ? 0x083344 : 0x431407);
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 64;
      const texture = new THREE.CanvasTexture(canvas);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: texture, transparent: true, depthWrite: false,
      }));
      sprite.scale.set(1.9, 0.475, 1);
      sprite.position.y = 2.3;
      enemy.group.add(sprite);
      scene.add(enemy.group);
      const callsign = roomRef.current?.players.find((p) => p.id === id)?.callsign ?? 'PLAYER';
      av = {
        enemy, team, nameSprite: sprite, nameCanvas: canvas, nameTexture: texture,
        callsign, lastHealth: -1, walkPhase: Math.random() * 6, moving: false,
        deathAt: -1, flashUntil: 0,
      };
      drawNameplate(av, 100, friendly);
      avatars.set(id, av);
      return av;
    }

    function removeAvatar(id: string) {
      const av = avatars.get(id);
      if (!av) return;
      scene.remove(av.enemy.group);
      av.enemy.group.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
      av.nameTexture.dispose();
      avatars.delete(id);
    }

    function pushHud() {
      const indicators: { diff: number }[] = [];
      for (const av of avatars.values()) {
        if (av.team === myTeamRef.current || av.deathAt >= 0) continue;
        const p = av.enemy.group.position;
        const a = Math.atan2(p.x - playerPos.x, p.z - playerPos.z);
        const d = angleDiff(a, yaw + Math.PI);
        if (Math.abs(d) > 0.65) indicators.push({ diff: d });
      }
      setHud({
        health: Math.max(0, Math.ceil(health)),
        ammo: ammo(),
        ammoMax: weapon().mag,
        weapon: weapon().label,
        reloading: elapsed < reloadingUntil,
        shield,
        dead,
        scoreA, scoreB,
        timeLeft: Math.max(0, Math.ceil(timeLeft)),
        indicators,
      });
    }

    function startReload() {
      if (ammo() === weapon().mag || elapsed < reloadingUntil || dead) return;
      reloadDur = weapon().reload;
      reloadingUntil = elapsed + reloadDur;
      socket.emit('player:reload');
      audio.reload();
      pushHud();
    }

    const raycaster = new THREE.Raycaster();
    raycaster.far = 60;

    function shoot() {
      const w = weapon();
      if (elapsed - lastShotAt < w.interval || dead || pausedLocal) return;
      if (roomRef.current?.phase !== 'playing') return;
      if (elapsed < reloadingUntil) return;
      if (ammo() <= 0) {
        audio.empty();
        lastShotAt = elapsed;
        startReload();
        return;
      }
      lastShotAt = elapsed;
      ammoByWeapon[weaponId]--;
      shots++;
      recoil = weaponId === 'rapid' ? 0.55 : 1;
      if (weaponId === 'rapid') audio.rapidShoot();
      else audio.shoot();
      view.flash.visible = true;
      view.tip.getWorldPosition(tmpA);
      muzzleLight.position.copy(tmpA);
      muzzleLight.intensity = 14;

      camera.getWorldDirection(tmpB);
      // local visual tracer only — the server decides the real hit
      raycaster.set(camera.position, tmpB);
      const targets: THREE.Object3D[] = [...blockers];
      for (const av of avatars.values()) {
        if (av.deathAt < 0) targets.push(av.enemy.hitbox);
      }
      const found = raycaster.intersectObjects(targets, false);
      const hitPoint = found.length > 0
        ? found[0].point.clone()
        : camera.position.clone().addScaledVector(tmpB, 40);
      spawnTracer(tmpA.clone(), hitPoint, w.tracer, elapsed);
      spawnImpact(hitPoint, w.tracer, elapsed);

      socket.emit('player:shoot', {
        weapon: weaponId,
        origin: [camera.position.x, camera.position.y, camera.position.z],
        dir: [tmpB.x, tmpB.y, tmpB.z],
      });
      if (ammo() === 0) startReload();
      pushHud();
    }

    // ---- input ----
    const sensitivityScale = () => useGameStore.getState().sensitivity / 50;
    function onKeyDown(ev: KeyboardEvent) {
      keys.add(ev.code);
      if (ev.code === 'KeyR') startReload();
      if (ev.code === 'KeyQ') engineRef.current?.switchWeapon();
      if (ev.code === 'Space') { firing = true; ev.preventDefault(); }
    }
    function onKeyUp(ev: KeyboardEvent) {
      keys.delete(ev.code);
      if (ev.code === 'Space') firing = false;
    }
    let mouseAim: { x: number; y: number } | null = null;
    function onMouseMove(ev: MouseEvent) {
      if (pausedLocal) return;
      if (cameraMode) {
        // Desktop camera mode: drag to aim (FIRE button / Space to shoot).
        if (!mouseAim) return;
        engineRef.current?.aim(ev.clientX - mouseAim.x, ev.clientY - mouseAim.y);
        mouseAim = { x: ev.clientX, y: ev.clientY };
        return;
      }
      if (document.pointerLockElement !== renderer.domElement) return;
      yaw -= ev.movementX * 0.0021 * sensitivityScale();
      pitch -= ev.movementY * 0.0021 * sensitivityScale();
      pitch = Math.max(-1.35, Math.min(1.35, pitch));
    }
    function onMouseDown(ev: MouseEvent) {
      if (ev.button !== 0) return;
      if (cameraMode) {
        if ((ev.target as HTMLElement).closest('button')) return;
        mouseAim = { x: ev.clientX, y: ev.clientY };
        return;
      }
      if (document.pointerLockElement === renderer.domElement) firing = true;
      else if (!isTouch && !pausedLocal && roomRef.current?.phase === 'playing') lockPointer();
    }
    function onMouseUp(ev: MouseEvent) {
      if (ev.button === 0) {
        firing = false;
        mouseAim = null;
      }
    }
    function onOrientation(ev: DeviceOrientationEvent) {
      if (ev.alpha === null || ev.beta === null) return;
      if (gyroAlpha0 === null) gyroAlpha0 = ev.alpha;
      setGyroOn(true);
      let dAlpha = ev.alpha - gyroAlpha0;
      if (dAlpha > 180) dAlpha -= 360;
      if (dAlpha < -180) dAlpha += 360;
      gyroYaw = (-dAlpha * Math.PI) / 180;
      gyroPitch = THREE.MathUtils.clamp(((ev.beta - 90) * Math.PI) / 180, -0.9, 0.9);
    }
    function onPointerLockChange() {
      if (!document.pointerLockElement && !isTouch && roomRef.current?.phase === 'playing' && !leavingRef.current) {
        pausedLocal = true;
        firing = false;
        keys.clear();
        setPaused(true);
      }
    }
    function onResize() {
      const w = container!.clientWidth || window.innerWidth;
      const h = container!.clientHeight || window.innerHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    function onContextMenu(ev: Event) { ev.preventDefault(); }

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('resize', onResize);
    document.addEventListener('pointerlockchange', onPointerLockChange);
    if (cameraMode) window.addEventListener('deviceorientation', onOrientation);
    container.addEventListener('contextmenu', onContextMenu);
    onResize();
    function lockPointer() {
      if (cameraMode || isTouch || document.pointerLockElement === renderer.domElement) return;
      const p = renderer.domElement.requestPointerLock() as unknown as Promise<void> | undefined;
      p?.catch(() => undefined);
    }
    lockPointer();
    audio.start();
    pushHud();

    engineRef.current = {
      onSnapshot: (snap) => {
        scoreA = snap.teamScores.A;
        scoreB = snap.teamScores.B;
        timeLeft = snap.timeLeft;
        snapBuf.push({ at: performance.now(), players: new Map(snap.players.map((p) => [p.id, p])) });
        while (snapBuf.length > 12) snapBuf.shift();
        const seen = new Set<string>();
        for (const p of snap.players) {
          if (p.id === myIdRef.current) {
            health = p.health;
            shield = p.shield;
            if (!p.alive && !dead) dead = true;
            if (p.alive && dead) {
              // respawn event may have been missed (reconnect) — trust snapshot
              dead = false;
              playerPos.set(p.x, 0, p.z);
              yaw = p.yaw;
              pitch = 0;
              ammoByWeapon[weaponId] = weapon().mag;
            }
            continue;
          }
          seen.add(p.id);
          const av = ensureAvatar(p.id, p.team);
          if (p.health !== av.lastHealth) {
            av.lastHealth = p.health;
            drawNameplate(av, p.health, p.team === myTeamRef.current);
          }
          if (!p.alive && av.deathAt < 0) av.deathAt = elapsed;
          if (p.alive && av.deathAt >= 0) {
            av.deathAt = -1;
            av.enemy.group.rotation.x = 0;
            av.enemy.group.position.y = 0;
            av.enemy.group.visible = true;
          }
        }
        for (const id of [...avatars.keys()]) {
          if (!seen.has(id)) removeAvatar(id);
        }
      },
      onShot: (shot) => {
        if (shot.shooterId === myIdRef.current) {
          if (shot.hitId) {
            hits++;
            setHitMark(Date.now());
            audio.hit();
            if (shot.eliminated) audio.elimination();
            const av = avatars.get(shot.hitId);
            if (av) av.flashUntil = elapsed + 0.12;
          }
          return;
        }
        const from = new THREE.Vector3(...shot.from);
        const to = new THREE.Vector3(...shot.to);
        const color = WEAPONS[shot.weapon].tracer;
        spawnTracer(from, to, color, elapsed);
        spawnImpact(to, color, elapsed);
        const a = Math.atan2(from.x - playerPos.x, from.z - playerPos.z);
        const dist = from.distanceTo(playerPos);
        if (dist < 26) audio.enemyShoot(panFor(a, yaw));
      },
      onHit: (hit) => {
        health = hit.health;
        setDamageFlash(Date.now());
        setDamageDir({ diff: angleDiff(hit.fromAngle, yaw + Math.PI), at: Date.now() });
        audio.hurt();
        if (hit.eliminated) dead = true;
        pushHud();
      },
      onRespawn: (playerId, x, z, ryaw) => {
        if (playerId === myIdRef.current) {
          dead = false;
          health = 100;
          shield = true;
          playerPos.set(x, 0, z);
          yaw = ryaw;
          pitch = 0;
          baseYaw = ryaw;
          dragYaw = 0;
          dragPitch = 0;
          gyroAlpha0 = null;
          gyroYaw = 0;
          gyroPitch = 0;
          ammoByWeapon[weaponId] = weapon().mag;
          reloadingUntil = 0;
          showFeed('RESPAWNED');
          pushHud();
        } else {
          const av = avatars.get(playerId);
          if (av) {
            av.deathAt = -1;
            av.enemy.group.rotation.x = 0;
            av.enemy.group.position.set(x, 0, z);
            av.enemy.group.visible = true;
          }
        }
      },
      teleport: (x, z, tyaw) => {
        playerPos.set(x, 0, z);
        yaw = tyaw;
        pitch = 0;
        baseYaw = tyaw;
        dragYaw = 0;
        dragPitch = 0;
        gyroAlpha0 = null;
        gyroYaw = 0;
        gyroPitch = 0;
        dead = false;
        health = 100;
        pushHud();
      },
      setMove: (x, y) => { joy.x = x; joy.y = y; },
      aim: (dx, dy) => {
        if (pausedLocal) return;
        if (cameraMode) {
          dragYaw -= dx * 0.0042 * sensitivityScale();
          dragPitch = THREE.MathUtils.clamp(
            dragPitch - dy * 0.0042 * sensitivityScale(), -1.15, 1.15,
          );
          return;
        }
        yaw -= dx * 0.0042 * sensitivityScale();
        pitch -= dy * 0.0042 * sensitivityScale();
        pitch = Math.max(-1.35, Math.min(1.35, pitch));
      },
      setFiring: (v) => { firing = v; },
      reload: () => startReload(),
      setSprint: (v) => { sprintHeld = v; },
      switchWeapon: () => {
        if (dead) return;
        weaponId = weaponId === 'pulse' ? 'rapid' : 'pulse';
        useGameStore.getState().setWeapon(weaponId);
        reloadingUntil = 0;
        applyWeaponVisual();
        socket.emit('player:weapon', { weapon: weaponId });
        showFeed(weapon().label);
        audio.place();
        pushHud();
      },
      setMenuOpen: (open) => {
        pausedLocal = open;
        if (open) {
          firing = false;
          keys.clear();
          joy.x = 0;
          joy.y = 0;
        }
      },
      resume: () => {
        pausedLocal = false;
        setPaused(false);
        audio.init();
        lockPointer();
      },
      stats: () => ({ shots, hits }),
    };

    // ---- main loop ----
    let raf = 0;
    const moveDir = new THREE.Vector3();
    function frame() {
      if (disposed) return;
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, clock.getDelta());
      elapsed += dt;
      const playing = roomRef.current?.phase === 'playing';
      if (cameraMode) {
        yaw = baseYaw + gyroYaw + dragYaw;
        pitch = THREE.MathUtils.clamp(gyroPitch + dragPitch, -1.2, 1.2);
      }

      if (playing && !pausedLocal && !dead) {
        let ix = joy.x;
        let iz = joy.y;
        if (keys.has('KeyA') || keys.has('ArrowLeft')) ix -= 1;
        if (keys.has('KeyD') || keys.has('ArrowRight')) ix += 1;
        if (keys.has('KeyW') || keys.has('ArrowUp')) iz -= 1;
        if (keys.has('KeyS') || keys.has('ArrowDown')) iz += 1;
        const sprint = sprintHeld || keys.has('ShiftLeft') || keys.has('ShiftRight');
        const speed = sprint ? 7.2 : 4.8;
        const len = Math.hypot(ix, iz);
        if (len > 0.08) {
          const nx = ix / Math.max(1, len);
          const nz = iz / Math.max(1, len);
          const fwdX = -Math.sin(yaw);
          const fwdZ = -Math.cos(yaw);
          const rightX = Math.cos(yaw);
          const rightZ = -Math.sin(yaw);
          moveDir.set(rightX * nx + fwdX * -nz, 0, rightZ * nx + fwdZ * -nz);
          playerPos.addScaledVector(moveDir, speed * dt);
          pushOut(playerPos, PLAYER_RADIUS, colliders);
          bobPhase += dt * (sprint ? 11 : 8);
        }
        if (firing) shoot();
      }
      if (reloadingUntil > 0 && elapsed >= reloadingUntil) {
        reloadingUntil = 0;
        ammoByWeapon[weaponId] = weapon().mag;
        pushHud();
      }
      if (elapsed - lastShotAt > 0.06) view.flash.visible = false;
      muzzleLight.intensity = Math.max(0, muzzleLight.intensity - dt * 220);
      recoil = Math.max(0, recoil - dt * 7);

      // movement sync ~18 Hz
      moveTimer -= dt;
      if (playing && moveTimer <= 0) {
        moveTimer = 1 / 18;
        socket.emit('player:move', { x: playerPos.x, z: playerPos.z, yaw, pitch });
      }

      // remote avatars: interpolate snapshots at render-time minus 110 ms
      const renderAt = performance.now() - 110;
      let older: SnapBuf | null = null;
      let newer: SnapBuf | null = null;
      for (const s of snapBuf) {
        if (s.at <= renderAt) older = s;
        else { newer = s; break; }
      }
      for (const [id, av] of avatars) {
        const g = av.enemy.group;
        if (av.deathAt >= 0) {
          const t = Math.min(1, (elapsed - av.deathAt) / 0.55);
          g.rotation.x = -t * (Math.PI / 2) * 0.92;
          g.position.y = -t * 0.25;
          if (elapsed - av.deathAt > 1.4) g.visible = false;
          continue;
        }
        g.visible = true;
        const pOld = older?.players.get(id);
        const pNew = newer?.players.get(id) ?? pOld;
        const p = pNew ?? pOld;
        if (!p) continue;
        let tx = p.x;
        let tz = p.z;
        let tyaw = p.yaw;
        if (older && newer && pOld && pNew && newer.at > older.at) {
          const f = Math.max(0, Math.min(1, (renderAt - older.at) / (newer.at - older.at)));
          tx = pOld.x + (pNew.x - pOld.x) * f;
          tz = pOld.z + (pNew.z - pOld.z) * f;
          tyaw = pOld.yaw + angleDiff(pNew.yaw, pOld.yaw) * f;
        }
        const dx = tx - g.position.x;
        const dz = tz - g.position.z;
        const dist = Math.hypot(dx, dz);
        av.moving = dist > 0.012;
        if (av.moving) av.walkPhase += dt * 9;
        g.position.x = tx;
        g.position.z = tz;
        g.position.y = av.moving ? Math.abs(Math.sin(av.walkPhase)) * 0.045 : 0;
        g.rotation.y = tyaw + Math.PI; // model front is +Z, player forward is yaw-based
        const swing = av.moving ? Math.sin(av.walkPhase) * 0.62 : 0;
        av.enemy.legL.rotation.x += (swing - av.enemy.legL.rotation.x) * Math.min(1, dt * 12);
        av.enemy.legR.rotation.x += (-swing - av.enemy.legR.rotation.x) * Math.min(1, dt * 12);
        av.enemy.armL.rotation.x = -0.7 + (av.moving ? Math.sin(av.walkPhase) * 0.4 : 0);
        const flashing = elapsed < av.flashUntil;
        av.enemy.torsoMat.emissive.setHex(
          flashing ? 0x7f1d1d : av.team === myTeamRef.current ? 0x083344 : 0x431407,
        );
        av.enemy.coreMat.emissiveIntensity = flashing ? 4 : 2.2;
        av.nameSprite.visible = dist < 30;
      }

      hudTimer -= dt;
      if (hudTimer <= 0) {
        hudTimer = 0.12;
        // local timer between snapshots
        const endsAt = roomRef.current?.endsAt;
        if (playing && endsAt) timeLeft = Math.max(0, (endsAt - Date.now()) / 1000);
        pushHud();
      }

      const bobY = Math.sin(bobPhase) * 0.035;
      camera.position.set(playerPos.x, EYE + bobY, playerPos.z);
      camera.rotation.set(pitch, yaw, 0);
      const targetFov = sprintHeld || keys.has('ShiftLeft') ? 80 : 75;
      if (Math.abs(camera.fov - targetFov) > 0.1) {
        camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 6);
        camera.updateProjectionMatrix();
      }
      const swayX = Math.sin(elapsed * 1.6) * 0.004;
      const swayY = Math.cos(elapsed * 2.1) * 0.004 + Math.abs(Math.sin(bobPhase)) * 0.012;
      const reloadDip = elapsed < reloadingUntil ? Math.sin(((reloadingUntil - elapsed) / reloadDur) * Math.PI) : 0;
      view.group.position.set(0.24 + swayX, -0.22 + swayY - reloadDip * 0.09, -0.5 + recoil * 0.07);
      view.group.rotation.set(recoil * 0.16 - reloadDip * 0.7, 0, 0);
      view.group.visible = !dead;

      for (const t of tracers) {
        if (!t.mesh.visible) continue;
        if (elapsed > t.until) { t.mesh.visible = false; t.mat.opacity = 0; }
        else t.mat.opacity = Math.max(0, (t.until - elapsed) / 0.09) * 0.95;
      }
      for (const im of impacts) {
        if (!im.mesh.visible) continue;
        if (elapsed > im.until) { im.mesh.visible = false; im.mat.opacity = 0; }
        else {
          im.mesh.scale.setScalar(1 + (0.18 - (im.until - elapsed)) * 6);
          im.mat.opacity = Math.max(0, (im.until - elapsed) / 0.18) * 0.9;
        }
      }

      renderer.render(scene, camera);
    }
    frame();

    return () => {
      disposed = true;
      persistRef.current = {
        x: playerPos.x, z: playerPos.z, yaw, pitch,
        health, dead, shield, weaponId, ammo: { ...ammoByWeapon },
        shots, hits, scoreA, scoreB, timeLeft,
      };
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      window.removeEventListener('deviceorientation', onOrientation);
      container.removeEventListener('contextmenu', onContextMenu);
      audio.dispose();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else if (mat) mat.dispose();
      });
      renderer.dispose();
      renderer.domElement.remove();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inMatch, viewMode]);

  // ---- touch controls ----
  const joyRef = useRef<HTMLDivElement>(null);
  const joyPointer = useRef<number | null>(null);
  const aimPointer = useRef<{ id: number; x: number; y: number } | null>(null);

  function joyHandle(ev: React.PointerEvent) {
    const el = joyRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = (ev.clientX - cx) / (rect.width / 2);
    let dy = (ev.clientY - cy) / (rect.height / 2);
    const l = Math.hypot(dx, dy);
    if (l > 1) { dx /= l; dy /= l; }
    setJoyKnob({ x: dx * 34, y: dy * 34 });
    engineRef.current?.setMove(dx, dy);
  }

  const timeText = `${Math.floor(hud.timeLeft / 60)}:${String(hud.timeLeft % 60).padStart(2, '0')}`;
  const lowHealth = hud.health <= 30 && !hud.dead;
  const myScore = myTeam === 'A' ? hud.scoreA : hud.scoreB;
  const enemyScore = myTeam === 'A' ? hud.scoreB : hud.scoreA;
  const enemyTeam: Team = myTeam === 'A' ? 'B' : 'A';

  // ---------- screens ----------
  if (!inMatch) {
    const teamList = (team: Team) => (room?.players ?? []).filter((p) => p.team === team);
    const canStart = Boolean(room)
      && teamList('A').some((p) => p.connected)
      && teamList('B').some((p) => p.connected);
    return (
      <div className="min-h-dvh bg-arena-bg text-arena-text">
        <main className="mx-auto w-full max-w-3xl px-4 pb-10 sm:px-6">
          <button
            type="button"
            onClick={() => (room ? leaveRoom('play') : setPage('play'))}
            className="mt-6 text-[12px] font-black tracking-[0.2em] text-arena-muted"
          >
            ← BACK
          </button>
          <h1 className="mt-4 text-3xl font-black tracking-wide sm:text-4xl">MULTIPLAYER</h1>
          <p className="mt-2 text-sm text-arena-muted">
            Real online rooms with real players — no bots, no fake matches. You are{' '}
            <span className="font-bold text-arena-text">{username}</span>.
          </p>

          <section className="mt-6 border border-arena-cyan/40 bg-arena-panel p-5 sm:p-6" aria-label="Camera mode">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 max-w-md">
                <h2 className="text-[11px] font-black tracking-mega text-arena-cyan">
                  CAMERA MODE {viewMode === 'arena' ? '· NORMAL VIEW SELECTED' : ''}
                </h2>
                <p className="mt-2 text-sm leading-relaxed text-arena-muted">
                  Your camera is your battlefield. Opponents appear around you in your
                  own room; you appear in theirs — from anywhere. Your camera video is
                  never sent to other players. No camera? You can still play the same
                  match in normal view.
                </p>
                {camState === 'live' && (
                  <p className="mt-2 text-xs font-bold tracking-wider text-emerald-400" role="status">
                    CAMERA ACTIVE — READY
                  </p>
                )}
                {camState === 'requesting' && (
                  <p className="mt-2 text-xs font-bold tracking-wider text-arena-cyan" role="status">
                    REQUESTING CAMERA…
                  </p>
                )}
                {camState === 'denied' && (
                  <p className="mt-2 text-xs font-bold tracking-wider text-arena-warn" role="alert">
                    {camError} You can retry, or play in normal view.
                  </p>
                )}
              </div>
              {camState === 'live' ? (
                <div className="shrink-0">
                  <video
                    ref={attachVideo}
                    className="h-24 w-32 border border-arena-line object-cover"
                    playsInline
                    muted
                    autoPlay
                  />
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="mt-2 w-full border border-arena-line py-2 text-[11px] font-black tracking-[0.2em] text-arena-muted"
                  >
                    STOP CAMERA
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={camState === 'requesting'}
                  onClick={() => { chooseView('camera'); void startCamera(); }}
                  className="clip-tag shrink-0 bg-arena-cyan px-6 py-3.5 text-sm font-black tracking-[0.2em] text-black disabled:opacity-50"
                >
                  {camState === 'requesting' ? 'OPENING…' : 'ENABLE CAMERA'}
                </button>
              )}
            </div>
            {viewMode === 'arena' && camState !== 'live' && (
              <button
                type="button"
                onClick={() => chooseView('camera')}
                className="mt-4 border border-arena-line px-5 py-2.5 text-[11px] font-black tracking-[0.2em]"
              >
                USE CAMERA MODE INSTEAD
              </button>
            )}
          </section>

          {conn === 'not-configured' && (
            <p className="mt-6 border border-arena-line bg-arena-panel p-5 text-sm text-arena-muted" role="status">
              The multiplayer server is not connected in this build.
            </p>
          )}

          {(conn === 'connecting' || conn === 'reconnecting') && !room && (
            <section className="mt-6 border border-arena-line bg-arena-panel p-6 text-center" aria-live="polite">
              <p className="text-sm font-black tracking-[0.25em] text-arena-cyan">
                CONNECTING TO SERVER… {connectSecs > 0 ? `${connectSecs}s` : ''}
              </p>
              <p className="mt-3 text-sm leading-relaxed text-arena-muted">
                The free server sleeps when nobody is playing, so the first connection can
                take up to a minute to wake up. Stay on this screen.
              </p>
            </section>
          )}

          {conn === 'error' && (
            <section className="mt-6 border border-arena-line bg-arena-panel p-6 text-center" role="alert">
              <p className="text-sm font-black tracking-[0.25em] text-arena-warn">COULD NOT REACH THE SERVER</p>
              <p className="mt-3 text-sm text-arena-muted">
                It may still be waking up, or your connection dropped.
              </p>
              <button
                type="button"
                onClick={retryConnect}
                className="clip-tag mt-5 bg-arena-cyan px-10 py-3.5 text-sm font-black tracking-[0.25em] text-black"
              >
                RETRY
              </button>
            </section>
          )}

          {error && (
            <p className="mt-4 border border-arena-warn/50 bg-arena-panel p-4 text-sm font-bold text-arena-warn" role="alert">
              {error}
            </p>
          )}

          {conn === 'connected' && !room && (
            <>
              <section className="mt-6 border border-arena-line bg-arena-panel p-5 sm:p-6" aria-label="Create room">
                <h2 className="text-[11px] font-bold tracking-mega text-arena-muted">TEAM SIZE</h2>
                <div className="mt-3 grid grid-cols-3 gap-2">
                  {([1, 2, 4] as TeamSize[]).map((size) => (
                    <button
                      key={size}
                      type="button"
                      onClick={() => setTeamSize(size)}
                      className={`py-4 text-sm font-black tracking-[0.18em] ${
                        teamSize === size ? 'bg-arena-warn text-black' : 'border border-arena-line text-arena-muted'
                      }`}
                    >
                      {size} VS {size}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={createRoom}
                  className="clip-tag mt-5 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black disabled:opacity-50"
                >
                  {busy ? 'WORKING…' : `CREATE ${teamSize} VS ${teamSize} ROOM`}
                </button>
                <p className="mt-3 text-xs leading-relaxed text-arena-muted">
                  You get a short room code to share. The match can start as soon as both
                  teams have at least one player — the room does not need to be full.
                </p>
              </section>

              <section className="mt-4 border border-arena-line bg-arena-panel p-5 sm:p-6" aria-label="Join room">
                <h2 className="text-[11px] font-bold tracking-mega text-arena-muted">JOIN WITH CODE</h2>
                <div className="mt-3 flex gap-2">
                  <input
                    value={joinCode}
                    onChange={(ev) => setJoinCode(ev.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
                    placeholder="ROOM CODE"
                    aria-label="Room code"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    className="min-w-0 flex-1 border border-arena-line bg-black/40 px-4 py-3.5 text-center text-lg font-black tracking-[0.35em] text-arena-text placeholder:text-sm placeholder:tracking-[0.2em] placeholder:text-arena-muted"
                  />
                  <button
                    type="button"
                    disabled={busy || joinCode.trim().length < 4}
                    onClick={joinRoom}
                    className="clip-tag shrink-0 bg-arena-warn px-8 py-3.5 text-sm font-black tracking-[0.25em] text-black disabled:opacity-50"
                  >
                    JOIN
                  </button>
                </div>
              </section>
            </>
          )}

          {room && room.phase === 'lobby' && (
            <section className="mt-6 border border-arena-line bg-arena-panel p-5 sm:p-6" aria-label="Room lobby">
              <p className="text-center text-[10px] font-bold tracking-mega text-arena-muted">
                ROOM CODE · {room.teamSize} VS {room.teamSize}
              </p>
              <p className="mt-1 text-center text-5xl font-black tracking-[0.3em] text-arena-cyan">{room.code}</p>
              <div className="mt-4 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void copyText(room.code, 'code')}
                  className="border border-arena-line py-3 text-[12px] font-black tracking-[0.2em]"
                >
                  {copied === 'code' ? 'COPIED ✓' : 'COPY CODE'}
                </button>
                <button
                  type="button"
                  onClick={() => void copyText(inviteLink(room.code), 'link')}
                  className="border border-arena-line py-3 text-[12px] font-black tracking-[0.2em]"
                >
                  {copied === 'link' ? 'COPIED ✓' : 'COPY INVITE LINK'}
                </button>
              </div>
              <p className="mt-3 text-center text-xs text-arena-muted">
                Send the code or link to your friends. They open it, pick nothing, and land in this room.
              </p>

              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                {(['A', 'B'] as Team[]).map((team) => (
                  <div key={team} className="border border-arena-line bg-black/25 p-4">
                    <p className="text-[11px] font-black tracking-mega" style={{ color: TEAM_CSS[team] }}>
                      TEAM {team}{myTeam === team ? ' · YOU' : ''} ({teamList(team).length}/{room.teamSize})
                    </p>
                    <ul className="mt-3 space-y-2">
                      {teamList(team).map((p) => (
                        <li key={p.id} className="flex items-center justify-between text-sm">
                          <span className={`font-bold ${p.connected ? '' : 'text-arena-muted line-through'}`}>
                            {p.callsign}{p.id === myId ? ' (YOU)' : ''}
                          </span>
                          <span className="text-[10px] font-black tracking-widest text-arena-muted">
                            {p.host ? 'HOST' : p.connected ? 'READY' : 'OFFLINE'}
                            {p.camera === true ? ' · CAMERA' : p.camera === false ? ' · NO CAMERA' : ''}
                          </span>
                        </li>
                      ))}
                      {teamList(team).length === 0 && (
                        <li className="text-sm text-arena-muted">Waiting for a player…</li>
                      )}
                    </ul>
                  </div>
                ))}
              </div>

              {conn === 'reconnecting' && (
                <p className="mt-4 text-center text-xs font-bold tracking-wider text-arena-warn" role="status">
                  CONNECTION LOST — RECONNECTING… {connectSecs}s
                </p>
              )}

              {isHost ? (
                <>
                  <button
                    type="button"
                    disabled={busy || !canStart}
                    onClick={startMatch}
                    className="clip-tag mt-6 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black disabled:opacity-40"
                  >
                    START MATCH
                  </button>
                  {!canStart && (
                    <p className="mt-2 text-center text-xs text-arena-muted">
                      Waiting for at least one player on each team.
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-6 border border-arena-line bg-black/25 py-4 text-center text-sm font-bold tracking-wider text-arena-muted" role="status">
                  WAITING FOR THE HOST TO START…
                </p>
              )}
              <button
                type="button"
                onClick={() => leaveRoom('play')}
                className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
              >
                LEAVE ROOM
              </button>
            </section>
          )}
        </main>
      </div>
    );
  }

  // ---------- match screen ----------
  const won = results ? results.winner === myTeam : false;
  const draw = results?.winner === 'draw';
  return (
    <div className="fixed inset-0 overflow-hidden bg-black text-arena-text select-none" style={{ touchAction: 'none' }}>
      {viewMode === 'camera' && (
        <video
          ref={attachVideo}
          className="absolute inset-0 h-full w-full object-cover"
          playsInline
          muted
          autoPlay
        />
      )}
      <div ref={containerRef} className="absolute inset-0" />

      {isTouch && room?.phase === 'playing' && !paused && (
        <div
          className="absolute inset-0 z-10"
          style={{ touchAction: 'none' }}
          onPointerDown={(ev) => {
            if (aimPointer.current) return;
            aimPointer.current = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
          }}
          onPointerMove={(ev) => {
            const a = aimPointer.current;
            if (!a || a.id !== ev.pointerId) return;
            engineRef.current?.aim(ev.clientX - a.x, ev.clientY - a.y);
            a.x = ev.clientX;
            a.y = ev.clientY;
          }}
          onPointerUp={(ev) => {
            if (aimPointer.current?.id === ev.pointerId) aimPointer.current = null;
          }}
          onPointerCancel={() => { aimPointer.current = null; }}
        />
      )}

      {damageFlash > 0 && (
        <div
          key={damageFlash}
          className="pointer-events-none absolute inset-0 z-20"
          style={{
            background: 'radial-gradient(ellipse at center, transparent 45%, rgba(220,38,38,0.55) 100%)',
            animation: 'damagefade 0.45s ease-out both',
          }}
        />
      )}
      {lowHealth && (
        <div
          className="pointer-events-none absolute inset-0 z-20"
          style={{ background: 'radial-gradient(ellipse at center, transparent 55%, rgba(220,38,38,0.4) 100%)' }}
        />
      )}
      {damageDir && room?.phase === 'playing' && (
        <div key={damageDir.at} className="pointer-events-none absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2">
          <svg
            width="190" height="190" viewBox="0 0 100 100" aria-hidden="true"
            style={{ transform: `rotate(${(-damageDir.diff * 180) / Math.PI}deg)`, animation: 'damagefade 0.8s ease-out both' }}
          >
            <path d="M 28 12 A 42 42 0 0 1 72 12" fill="none" stroke="#ef4444" strokeWidth="5" strokeLinecap="round" />
          </svg>
        </div>
      )}
      {room?.phase === 'playing' && hud.indicators.map((ind, i) => (
        <div
          key={i}
          className="pointer-events-none absolute top-1/2 z-20 -translate-y-1/2"
          style={ind.diff < 0 ? { right: 6 } : { left: 6 }}
          aria-hidden="true"
        >
          <span className="block text-2xl font-black text-arena-warn" style={{ transform: ind.diff < 0 ? 'none' : 'scaleX(-1)' }}>
            ▶
          </span>
        </div>
      ))}

      {/* HUD */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start justify-between px-4"
        style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
      >
        <div className="border border-arena-line bg-black/55 px-3 py-2">
          <p className="text-[9px] font-bold tracking-mega" style={{ color: myTeam ? TEAM_CSS[myTeam] : undefined }}>
            YOUR TEAM {myTeam}
          </p>
          <p className="text-xl font-black leading-none" style={{ color: myTeam ? TEAM_CSS[myTeam] : undefined }}>{myScore}</p>
          <p className="mt-1 text-[10px] font-semibold text-arena-muted">FIRST TO {WIN_SCORE}</p>
        </div>
        <div className="border border-arena-line bg-black/55 px-4 py-2 text-center">
          <p className={`text-2xl font-black leading-none ${hud.timeLeft <= 30 ? 'text-arena-warn' : ''}`}>{timeText}</p>
          <p className="mt-1 text-[9px] font-bold tracking-mega text-arena-muted">
            {room?.teamSize} VS {room?.teamSize} · {connectedCount} CONNECTED ·{' '}
            {viewMode === 'camera' ? 'CAMERA MODE' : 'NORMAL VIEW'}
          </p>
        </div>
        <div className="flex items-start gap-2">
          <div className="border border-arena-line bg-black/55 px-3 py-2 text-right">
            <p className="text-[9px] font-bold tracking-mega" style={{ color: TEAM_CSS[enemyTeam] }}>
              TEAM {enemyTeam}
            </p>
            <p className="text-xl font-black leading-none" style={{ color: TEAM_CSS[enemyTeam] }}>{enemyScore}</p>
            <p className="mt-1 text-[10px] font-semibold text-arena-muted">ENEMY</p>
          </div>
          <button
            type="button"
            aria-label="Menu"
            onClick={() => { setPaused(true); engineRef.current?.setMenuOpen(true); }}
            className="pointer-events-auto grid h-11 w-11 place-items-center border border-arena-line bg-black/55 text-lg font-black"
          >
            ❚❚
          </button>
        </div>
      </div>

      {conn === 'reconnecting' && (
        <p className="absolute inset-x-0 top-24 z-40 text-center text-xs font-black tracking-[0.25em] text-arena-warn" role="status">
          CONNECTION LOST — RECONNECTING… {connectSecs}s
        </p>
      )}
      {portrait && isTouch && viewMode === 'arena' && room?.phase === 'playing' && (
        <p className="pointer-events-none absolute inset-x-0 top-24 z-30 text-center text-[10px] font-bold tracking-mega text-arena-cyan">
          ROTATE PHONE FOR BEST VIEW
        </p>
      )}
      {viewMode === 'camera' && room?.phase === 'playing' && (
        <p className="pointer-events-none absolute inset-x-0 top-24 z-30 text-center text-[10px] font-bold tracking-mega text-arena-cyan">
          {isTouch
            ? gyroOn ? 'TURN PHONE TO AIM · DRAG TO FINE-TUNE · JOYSTICK TO MOVE' : 'DRAG TO AIM · JOYSTICK TO MOVE'
            : 'DRAG MOUSE TO AIM · WASD TO MOVE · HOLD SPACE OR FIRE TO SHOOT'}
        </p>
      )}

      {/* kill feed */}
      <div className="pointer-events-none absolute left-4 top-28 z-30 space-y-1">
        {killFeed.map((k) => (
          <p
            key={k.id}
            className={`border border-arena-line bg-black/55 px-2.5 py-1 text-[11px] font-bold tracking-wider ${k.mine ? 'text-arena-cyan' : 'text-arena-muted'}`}
          >
            {k.text}
          </p>
        ))}
      </div>

      {/* crosshair */}
      {!hud.dead && room?.phase === 'playing' && (
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2">
          <svg width="34" height="34" viewBox="0 0 34 34" aria-hidden="true">
            <circle cx="17" cy="17" r="1.6" fill="#22d3ee" />
            <path d="M17 2v8M17 24v8M2 17h8M24 17h8" stroke="#22d3ee" strokeWidth="1.6" />
          </svg>
          {hitMark > 0 && (
            <svg
              key={hitMark}
              className="absolute inset-0"
              width="34" height="34" viewBox="0 0 34 34" aria-hidden="true"
              style={{ animation: 'damagefade 0.25s ease-out both' }}
            >
              <path d="M8 8l6 6M26 8l-6 6M8 26l6-6M26 26l-6-6" stroke="#f97316" strokeWidth="2.4" />
            </svg>
          )}
        </div>
      )}
      {feed && (
        <p className="pointer-events-none absolute inset-x-0 top-[58%] z-30 text-center text-sm font-black tracking-[0.25em] text-arena-warn">
          {feed}
        </p>
      )}
      {hud.shield && !hud.dead && room?.phase === 'playing' && (
        <p className="pointer-events-none absolute inset-x-0 top-[64%] z-30 text-center text-[10px] font-bold tracking-mega text-arena-cyan">
          SHIELD ACTIVE
        </p>
      )}
      {hud.dead && room?.phase === 'playing' && (
        <div className="pointer-events-none absolute inset-0 z-30 grid place-items-center bg-red-950/35">
          <p className="text-2xl font-black tracking-[0.25em] text-red-400">ELIMINATED</p>
          <p className="mt-2 text-xs font-bold tracking-mega text-arena-muted">RESPAWNING…</p>
        </div>
      )}

      {/* health + ammo */}
      <div
        className="pointer-events-none absolute bottom-0 left-0 z-30 px-4"
        style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))', marginBottom: isTouch ? '7.5rem' : 0 }}
      >
        <p className="text-[9px] font-bold tracking-mega text-arena-muted">HEALTH {lowHealth ? '— LOW' : ''}</p>
        <div className="mt-1 h-3 w-44 border border-arena-line bg-black/60 sm:w-56">
          <div
            className={`h-full transition-all duration-150 ${lowHealth ? 'bg-red-500' : 'bg-arena-cyan'}`}
            style={{ width: `${hud.health}%` }}
          />
        </div>
        <p className="mt-1 text-lg font-black leading-none">{hud.health}</p>
      </div>
      <div
        className="pointer-events-none absolute bottom-0 right-0 z-30 px-4 text-right"
        style={{
          paddingBottom: 'max(1rem, env(safe-area-inset-bottom))',
          marginBottom: isTouch || viewMode === 'camera' ? '7.5rem' : 0,
        }}
      >
        <p className="text-[9px] font-bold tracking-mega text-arena-muted">
          {hud.reloading ? 'RELOADING…' : hud.weapon}
        </p>
        <p className={`text-3xl font-black leading-none ${hud.ammo <= 3 ? 'text-arena-warn' : ''}`}>
          {hud.ammo}<span className="text-base text-arena-muted"> / {hud.ammoMax}</span>
        </p>
      </div>

      {/* mobile controls */}
      {(isTouch || viewMode === 'camera') && room?.phase === 'playing' && !paused && (
        <>
          {isTouch && (
          <div
            ref={joyRef}
            className="absolute bottom-6 left-5 z-40 h-32 w-32 rounded-full border border-arena-line bg-black/40"
            style={{ touchAction: 'none', marginBottom: 'env(safe-area-inset-bottom)' }}
            onPointerDown={(ev) => {
              joyPointer.current = ev.pointerId;
              (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
              joyHandle(ev);
            }}
            onPointerMove={(ev) => {
              if (joyPointer.current === ev.pointerId) joyHandle(ev);
            }}
            onPointerUp={() => {
              joyPointer.current = null;
              setJoyKnob({ x: 0, y: 0 });
              engineRef.current?.setMove(0, 0);
            }}
            onPointerCancel={() => {
              joyPointer.current = null;
              setJoyKnob({ x: 0, y: 0 });
              engineRef.current?.setMove(0, 0);
            }}
          >
            <div
              className="absolute left-1/2 top-1/2 h-14 w-14 rounded-full border border-arena-cyan/70 bg-arena-cyan/20"
              style={{ transform: `translate(calc(-50% + ${joyKnob.x}px), calc(-50% + ${joyKnob.y}px))` }}
            />
          </div>
          )}
          <div className="absolute bottom-6 right-5 z-40 flex items-end gap-3" style={{ marginBottom: 'env(safe-area-inset-bottom)' }}>
            <div className="flex flex-col gap-3">
              <button
                type="button"
                aria-label="Switch weapon"
                className="grid h-14 w-14 place-items-center rounded-full border border-arena-line bg-black/55 text-[9px] font-black tracking-wider"
                onPointerDown={(ev) => { ev.preventDefault(); engineRef.current?.switchWeapon(); }}
              >
                WEAPON
              </button>
              <button
                type="button"
                aria-label="Reload"
                className="grid h-14 w-14 place-items-center rounded-full border border-arena-line bg-black/55 text-[10px] font-black tracking-wider"
                onPointerDown={(ev) => { ev.preventDefault(); engineRef.current?.reload(); }}
              >
                RELOAD
              </button>
              <button
                type="button"
                aria-label="Sprint toggle"
                className={`grid h-14 w-14 place-items-center rounded-full border text-[10px] font-black tracking-wider ${
                  sprintOn ? 'border-arena-cyan bg-arena-cyan/30' : 'border-arena-line bg-black/55'
                }`}
                onPointerDown={(ev) => {
                  ev.preventDefault();
                  const next = !sprintOn;
                  setSprintOn(next);
                  engineRef.current?.setSprint(next);
                }}
              >
                SPRINT
              </button>
            </div>
            <button
              type="button"
              aria-label="Fire"
              className="grid h-24 w-24 place-items-center rounded-full border-2 border-arena-warn bg-arena-warn/25 text-sm font-black tracking-widest active:bg-arena-warn/50"
              style={{ touchAction: 'none' }}
              onPointerDown={(ev) => {
                ev.preventDefault();
                (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
                engineRef.current?.setFiring(true);
              }}
              onPointerUp={() => engineRef.current?.setFiring(false)}
              onPointerCancel={() => engineRef.current?.setFiring(false)}
              onContextMenu={(ev) => ev.preventDefault()}
            >
              FIRE
            </button>
          </div>
        </>
      )}

      {/* camera-session setup: honest states, no fake scanning claims */}
      {room?.phase === 'initializing' && (
        <div className="pointer-events-none absolute inset-0 z-50 grid place-items-center bg-black/45 px-5">
          <div className="pointer-events-auto w-full max-w-sm border border-arena-line bg-arena-panel/95 p-6 text-center">
            <h2 className="text-2xl font-black tracking-wide">INITIALIZING CAMERA</h2>
            <p className="mt-2 text-sm leading-relaxed text-arena-muted">
              {viewMode === 'arena'
                ? 'Normal view selected — no camera needed.'
                : camState === 'live'
                  ? 'Camera active. Opponents will appear around you in your own room.'
                  : camState === 'denied'
                    ? camError
                    : 'Requesting your rear camera…'}
            </p>
            <div className="mt-4 space-y-1.5 text-left">
              {room.players.map((p) => (
                <p key={p.id} className="flex items-center justify-between border border-arena-line bg-black/25 px-3 py-2 text-xs font-bold tracking-wider">
                  <span>
                    <span style={{ color: TEAM_CSS[p.team] }}>●</span> {p.callsign}
                    {p.id === myId ? ' (YOU)' : ''}
                  </span>
                  <span className={p.ready ? 'text-emerald-400' : 'text-arena-muted'}>
                    {!p.connected ? 'OFFLINE' : p.ready ? (p.camera ? 'READY · CAMERA' : 'READY · NORMAL VIEW') : 'SETTING UP…'}
                  </span>
                </p>
              ))}
            </div>
            <p className="mt-4 text-xs font-bold tracking-wider text-arena-cyan" role="status">
              {room.players.find((p) => p.id === myId)?.ready
                ? `READY FOR COMBAT — WAITING FOR PLAYERS (${readyCount}/${connectedCount})`
                : `MATCH STARTS WHEN EVERYONE IS READY — AUTO-START IN ${initSecs}s`}
            </p>
            {viewMode === 'camera' && camState === 'denied' && (
              <>
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="clip-tag mt-5 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black"
                >
                  ENABLE CAMERA
                </button>
                <button
                  type="button"
                  onClick={() => chooseView('arena')}
                  className="mt-3 w-full bg-arena-warn py-3.5 text-sm font-black tracking-[0.25em] text-black"
                >
                  PLAY WITHOUT CAMERA
                </button>
              </>
            )}
            {viewMode === 'camera' && camState !== 'denied' && (
              <button
                type="button"
                onClick={() => chooseView('arena')}
                className="mt-5 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
              >
                USE NORMAL VIEW INSTEAD
              </button>
            )}
            <button
              type="button"
              onClick={() => leaveRoom('play')}
              className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
            >
              LEAVE ROOM
            </button>
          </div>
        </div>
      )}

      {/* camera denied mid-match (e.g. late join): same match, normal view */}
      {room?.phase === 'playing' && viewMode === 'camera' && camState === 'denied' && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-black/55 px-5">
          <div className="w-full max-w-sm border border-arena-line bg-arena-panel/95 p-6 text-center">
            <h2 className="text-2xl font-black tracking-wide">CAMERA UNAVAILABLE</h2>
            <p className="mt-2 text-sm leading-relaxed text-arena-muted">
              {camError} The match is running — jump in with the normal view, or
              enable the camera to fight in your own room.
            </p>
            <button
              type="button"
              onClick={() => void startCamera()}
              className="clip-tag mt-5 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black"
            >
              ENABLE CAMERA
            </button>
            <button
              type="button"
              onClick={() => chooseView('arena')}
              className="mt-3 w-full bg-arena-warn py-3.5 text-sm font-black tracking-[0.25em] text-black"
            >
              PLAY WITHOUT CAMERA
            </button>
            <button
              type="button"
              onClick={() => leaveRoom('home')}
              className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
            >
              LEAVE MATCH
            </button>
          </div>
        </div>
      )}

      {/* pause / menu overlay — the match keeps running online */}
      {paused && room?.phase === 'playing' && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-black/65 px-5">
          <div className="w-full max-w-sm border border-arena-line bg-arena-panel/95 p-6 text-center">
            <h2 className="text-2xl font-black tracking-wide">MENU</h2>
            <p className="mt-2 text-sm text-arena-muted">
              The match keeps running while this is open.
            </p>
            <button
              type="button"
              onClick={() => engineRef.current?.resume()}
              className="clip-tag mt-6 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black"
            >
              {isTouch ? 'BACK TO MATCH' : 'CLICK TO AIM AGAIN'}
            </button>
            <button
              type="button"
              onClick={() => {
                const next: ViewMode = viewMode === 'camera' ? 'arena' : 'camera';
                chooseView(next);
                if (next === 'camera') void startCamera();
                setPaused(false);
              }}
              className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em]"
            >
              {viewMode === 'camera' ? 'SWITCH TO NORMAL VIEW' : 'SWITCH TO CAMERA VIEW'}
            </button>
            <button
              type="button"
              onClick={() => leaveRoom('home')}
              className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
            >
              LEAVE MATCH
            </button>
          </div>
        </div>
      )}

      {/* results */}
      {room?.phase === 'ended' && results && (
        <div className="absolute inset-0 z-50 grid place-items-center overflow-y-auto bg-black/65 px-5 py-6">
          <div className="w-full max-w-md border border-arena-line bg-arena-panel/95 p-6 text-center">
            <p className={`text-[10px] font-bold tracking-mega ${draw ? 'text-arena-muted' : won ? 'text-arena-cyan' : 'text-arena-warn'}`}>
              {draw ? 'SCORES LEVEL AT TIME UP' : won ? 'YOUR TEAM WINS' : 'ENEMY TEAM WINS'}
            </p>
            <h2 className="mt-2 text-4xl font-black tracking-wide">{draw ? 'DRAW' : won ? 'VICTORY' : 'DEFEAT'}</h2>
            <p className="mt-3 text-lg font-extrabold">
              <span style={{ color: TEAM_CSS.A }}>TEAM A {results.teamScores.A}</span>
              <span className="mx-2 text-arena-muted">—</span>
              <span style={{ color: TEAM_CSS.B }}>{results.teamScores.B} TEAM B</span>
            </p>
            <div className="mt-5 space-y-px border border-arena-line bg-arena-line text-left">
              {[...results.players]
                .sort((x, y) => y.score - x.score)
                .map((p) => (
                  <div key={p.id} className="flex items-center justify-between bg-arena-panel px-3 py-2.5">
                    <span className="text-sm font-bold">
                      <span style={{ color: TEAM_CSS[p.team] }}>●</span> {p.callsign}
                      {p.id === myId ? ' (YOU)' : ''}
                    </span>
                    <span className="text-xs font-semibold text-arena-muted">
                      {p.eliminations} ELIMS · {p.deaths} DEATHS · {p.score} PTS
                    </span>
                  </div>
                ))}
            </div>
            {error && <p className="mt-3 text-xs font-bold text-arena-warn" role="alert">{error}</p>}
            {isHost ? (
              <button
                type="button"
                disabled={busy}
                onClick={playAgain}
                className="clip-tag mt-6 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black disabled:opacity-50"
              >
                PLAY AGAIN — BACK TO ROOM
              </button>
            ) : (
              <p className="mt-6 border border-arena-line bg-black/25 py-4 text-sm font-bold tracking-wider text-arena-muted" role="status">
                WAITING FOR THE HOST TO PLAY AGAIN…
              </p>
            )}
            <button
              type="button"
              onClick={() => leaveRoom('home')}
              className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
            >
              LEAVE
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
