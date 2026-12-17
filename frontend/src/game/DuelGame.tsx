import { useCallback, useEffect, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { useGameStore, type WeaponId } from '../stores/useGameStore';
import { GameAudio } from './audio';
import { WEAPONS } from './tactical';
import {
  clearSession, connectSocket, inviteLink, loadSession, multiplayerConfigured, saveSession,
  type DuelShotEvent, type EliminationEvent, type HitEvent, type JoinAck, type MatchEnd,
  type RoomState, type Snapshot, type Team,
} from '../services/multiplayer';
import { personVisible, screenToVideo, zoneAtPoint, type Landmark } from './duel/hitZones';

/**
 * LIVE DUEL — 1v1 against the real person.
 * Each player's FRONT camera streams peer-to-peer (WebRTC) to the opponent;
 * the opponent's real body fills your screen. No avatar, no fake walls:
 * on-device pose estimation (MediaPipe Pose Landmarker lite) finds the
 * opponent's body parts in their live video, and a shot only damages when
 * the crosshair is on a visible body part. Hide behind something and those
 * landmarks vanish — no damage. Server fixes damage by zone and validates
 * fire rate/ammo; hit claims come from the shooter's device (trust-based,
 * rate-capped server-side).
 */

type Conn = 'connecting' | 'connected' | 'reconnecting' | 'error' | 'not-configured';
type CamState = 'idle' | 'requesting' | 'on' | 'denied';
type RtcState = 'idle' | 'connecting' | 'connected' | 'failed' | 'lost';
type PoseState = 'idle' | 'loading' | 'ready' | 'error';

const POSE_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.4.0/wasm';
const POSE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const STUN: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

interface Hud {
  myHealth: number;
  oppHealth: number;
  myScore: number;
  oppScore: number;
  timeLeft: number;
  ammo: number;
  reloading: boolean;
  weapon: WeaponId;
  dead: boolean;
  shield: boolean;
}

const initialHud: Hud = {
  myHealth: 100, oppHealth: 100, myScore: 0, oppScore: 0, timeLeft: 180,
  ammo: 12, reloading: false, weapon: 'pulse', dead: false, shield: false,
};

function fmtTime(s: number): string {
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export default function DuelGame() {
  const setPage = useGameStore((s) => s.setPage);
  const username = useGameStore((s) => s.username);
  const startWeapon = useGameStore((s) => s.weapon);
  const recordMatch = useGameStore((s) => s.recordMatch);

  const [conn, setConn] = useState<Conn>(multiplayerConfigured ? 'connecting' : 'not-configured');
  const [room, setRoom] = useState<RoomState | null>(null);
  const [myId, setMyId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [copied, setCopied] = useState('');
  const [camState, setCamState] = useState<CamState>('idle');
  const [rtcState, setRtcState] = useState<RtcState>('idle');
  const [poseState, setPoseState] = useState<PoseState>('idle');
  const [hud, setHud] = useState<Hud>({ ...initialHud, weapon: startWeapon, ammo: WEAPONS[startWeapon].mag });
  const [crosshair, setCrosshair] = useState({ x: 0.5, y: 0.45 });
  const [feed, setFeed] = useState('');
  const [hitMark, setHitMark] = useState<{ label: string; at: number } | null>(null);
  const [hurtAt, setHurtAt] = useState(0);
  const [tracer, setTracer] = useState<{ x: number; y: number; at: number; incoming: boolean } | null>(null);
  const [oppHidden, setOppHidden] = useState(false);
  const [results, setResults] = useState<MatchEnd | null>(null);
  const [connectSecs, setConnectSecs] = useState(0);

  const socketRef = useRef<Socket | null>(null);
  const roomRef = useRef<RoomState | null>(null);
  const myIdRef = useRef<string | null>(null);
  const myTeamRef = useRef<Team | null>(null);
  const leavingRef = useRef(false);
  const audioRef = useRef<GameAudio | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteStreamRef = useRef<MediaStream | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const makingOfferRef = useRef(false);
  const ignoreOfferRef = useRef(false);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const landmarkerRef = useRef<{ detectForVideo: (v: HTMLVideoElement, t: number) => { landmarks?: Landmark[][] }; close?: () => void } | null>(null);
  const landmarksRef = useRef<{ lm: Landmark[] | null; at: number }>({ lm: null, at: 0 });
  const lastPersonAtRef = useRef(0);
  const crosshairRef = useRef(crosshair);
  const ammoRef = useRef<Record<WeaponId, number>>({ pulse: WEAPONS.pulse.mag, rapid: WEAPONS.rapid.mag });
  const weaponRef = useRef<WeaponId>(startWeapon);
  const reloadUntilRef = useRef(0);
  const lastShotRef = useRef(0);
  const statsRef = useRef({ shots: 0, hits: 0 });
  const recordedRef = useRef(false);
  const readySentRef = useRef(false);
  const feedTimerRef = useRef(0);
  const hudRef = useRef(hud);
  hudRef.current = hud;
  crosshairRef.current = crosshair;

  const phase = room?.phase ?? 'lobby';
  const inMatch = phase === 'initializing' || phase === 'playing' || phase === 'ended';
  const me = room?.players.find((p) => p.id === myId) ?? null;
  const opponent = room?.players.find((p) => p.id !== myId) ?? null;
  const isHost = Boolean(me?.host);

  const showFeed = useCallback((text: string) => {
    setFeed(text);
    window.clearTimeout(feedTimerRef.current);
    feedTimerRef.current = window.setTimeout(() => setFeed(''), 2600);
  }, []);

  // Connecting timer (Render cold start honesty).
  useEffect(() => {
    if (conn !== 'connecting') return;
    setConnectSecs(0);
    const t = window.setInterval(() => setConnectSecs((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [conn]);

  // ---- camera ----
  const startCamera = useCallback(async () => {
    if (localStreamRef.current) return true;
    setCamState('requesting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, max: 30 },
        },
        audio: false,
      });
      localStreamRef.current = stream;
      setCamState('on');
      socketRef.current?.emit('player:camera', { camera: true });
      const pc = pcRef.current;
      if (pc) {
        for (const track of stream.getTracks()) {
          if (!pc.getSenders().some((s) => s.track === track)) pc.addTrack(track, stream);
        }
        capBitrate(pc);
      }
      return true;
    } catch {
      setCamState('denied');
      socketRef.current?.emit('player:camera', { camera: false });
      return false;
    }
  }, []);

  function capBitrate(pc: RTCPeerConnection) {
    for (const sender of pc.getSenders()) {
      if (sender.track?.kind !== 'video') continue;
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
      params.encodings[0].maxBitrate = 800_000;
      params.encodings[0].maxFramerate = 30;
      void sender.setParameters(params).catch(() => undefined);
    }
  }

  // ---- WebRTC (perfect negotiation; guest is polite) ----
  const ensurePeer = useCallback(() => {
    if (pcRef.current) return pcRef.current;
    const pc = new RTCPeerConnection({ iceServers: STUN });
    pcRef.current = pc;
    setRtcState('connecting');

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        socketRef.current?.emit('duel:signal', { kind: 'ice', data: e.candidate.toJSON() });
      }
    };
    pc.ontrack = (e) => {
      remoteStreamRef.current = e.streams[0] ?? new MediaStream([e.track]);
      bindRemoteVideo();
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === 'connected') setRtcState('connected');
      else if (st === 'failed') setRtcState('failed');
      else if (st === 'disconnected') setRtcState('lost');
      else if (st === 'connecting' || st === 'new') setRtcState('connecting');
    };
    pc.onnegotiationneeded = async () => {
      try {
        makingOfferRef.current = true;
        await pc.setLocalDescription();
        socketRef.current?.emit('duel:signal', {
          kind: 'offer',
          data: pc.localDescription ? { type: pc.localDescription.type, sdp: pc.localDescription.sdp } : null,
        });
      } catch { /* renegotiation will retry on next track/restart */ } finally {
        makingOfferRef.current = false;
      }
    };
    const stream = localStreamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) pc.addTrack(track, stream);
      capBitrate(pc);
    }
    return pc;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSignal = useCallback(async (kind: string, data: unknown) => {
    const pc = ensurePeer();
    const polite = !(roomRef.current?.players.find((p) => p.id === myIdRef.current)?.host);
    try {
      if (kind === 'restart') {
        // Opponent asked us (host) to re-offer with ICE restart.
        makingOfferRef.current = true;
        const offer = await pc.createOffer({ iceRestart: true });
        await pc.setLocalDescription(offer);
        socketRef.current?.emit('duel:signal', {
          kind: 'offer',
          data: { type: offer.type, sdp: offer.sdp },
        });
        makingOfferRef.current = false;
        return;
      }
      if (kind === 'offer' || kind === 'answer') {
        const desc = data as RTCSessionDescriptionInit;
        const collision = desc.type === 'offer'
          && (makingOfferRef.current || pc.signalingState !== 'stable');
        ignoreOfferRef.current = !polite && collision;
        if (ignoreOfferRef.current) return;
        await pc.setRemoteDescription(desc);
        if (desc.type === 'offer') {
          await pc.setLocalDescription();
          socketRef.current?.emit('duel:signal', {
            kind: 'answer',
            data: pc.localDescription ? { type: pc.localDescription.type, sdp: pc.localDescription.sdp } : null,
          });
        }
      } else if (kind === 'ice') {
        try {
          await pc.addIceCandidate(data as RTCIceCandidateInit);
        } catch {
          if (!ignoreOfferRef.current) throw new Error('ice');
        }
      }
    } catch {
      // A failed negotiation surfaces via connectionState / RETRY button.
    }
  }, [ensurePeer]);

  function bindRemoteVideo() {
    const v = remoteVideoRef.current;
    if (v && remoteStreamRef.current && v.srcObject !== remoteStreamRef.current) {
      v.srcObject = remoteStreamRef.current;
      void v.play().catch(() => undefined);
    }
  }

  // Keep video elements bound across lobby/match layout switches.
  useEffect(() => {
    bindRemoteVideo();
    const lv = localVideoRef.current;
    if (lv && localStreamRef.current && lv.srcObject !== localStreamRef.current) {
      lv.srcObject = localStreamRef.current;
      void lv.play().catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, camState, rtcState, room?.players.length]);

  // Start peer connection once both players are in the room.
  useEffect(() => {
    if (room && room.players.length >= 2 && myId) ensurePeer();
  }, [room, myId, ensurePeer]);

  // ---- pose model ----
  const loadPose = useCallback(async () => {
    if (landmarkerRef.current || poseState === 'loading') return;
    setPoseState('loading');
    try {
      const vision = await import('@mediapipe/tasks-vision');
      const fileset = await vision.FilesetResolver.forVisionTasks(POSE_WASM);
      const make = (delegate: 'GPU' | 'CPU') => vision.PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: POSE_MODEL, delegate },
        runningMode: 'VIDEO',
        numPoses: 1,
        minPoseDetectionConfidence: 0.5,
        minPosePresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      let landmarker;
      try {
        landmarker = await make('GPU');
      } catch {
        landmarker = await make('CPU');
      }
      landmarkerRef.current = landmarker as never;
      setPoseState('ready');
    } catch {
      setPoseState('error');
    }
  }, [poseState]);

  // Load pose model early (lobby) so the match does not wait on it.
  useEffect(() => {
    if (room) void loadPose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(room)]);

  // Pose detection loop on the opponent's incoming video (~14 fps).
  useEffect(() => {
    if (poseState !== 'ready') return;
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      if (t - last < 70) return;
      last = t;
      const video = remoteVideoRef.current;
      const lm = landmarkerRef.current;
      if (!video || !lm || video.readyState < 2 || video.videoWidth === 0) return;
      try {
        const result = lm.detectForVideo(video, performance.now());
        const pose = result.landmarks?.[0] ?? null;
        landmarksRef.current = { lm: pose, at: Date.now() };
        if (personVisible(pose)) lastPersonAtRef.current = Date.now();
      } catch { /* transient frame errors are fine */ }
    };
    raf = requestAnimationFrame(loop);
    const hiddenTimer = window.setInterval(() => {
      setOppHidden(Date.now() - lastPersonAtRef.current > 700);
    }, 250);
    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(hiddenTimer);
    };
  }, [poseState]);

  // Ready handshake: camera on + video connected -> ready (pose may still load).
  useEffect(() => {
    if (phase !== 'initializing' || readySentRef.current) return;
    if (camState === 'on' && rtcState === 'connected') {
      readySentRef.current = true;
      socketRef.current?.emit('match:ready', { camera: true });
    }
  }, [phase, camState, rtcState]);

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
        if (ack.room.mode !== 'duel') {
          // This code belongs to a team room — hand over to that screen.
          saveSession({ code: ack.code, token: ack.token });
          setPage('multiplayer');
          return;
        }
        myIdRef.current = ack.playerId;
        myTeamRef.current = ack.team;
        roomRef.current = ack.room;
        setMyId(ack.playerId);
        setRoom(ack.room);
        setError('');
        saveSession({ code: ack.code, token: ack.token });
        if (window.location.search.includes('room=')) {
          window.history.replaceState(null, '', window.location.pathname);
        }
      } else {
        if (wasRejoin) {
          clearSession();
          roomRef.current = null;
          myIdRef.current = null;
          setRoom(null);
          setMyId(null);
          setResults(null);
        }
        setError(ack.error ?? 'COULD NOT JOIN ROOM');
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
      if (state.phase === 'lobby') setResults(null);
      syncHudFromRoom(state);
    });
    socket.on('duel:signal', (msg: { kind: string; data: unknown }) => {
      void handleSignal(msg.kind, msg.data);
    });
    socket.on('match:initializing', () => {
      recordedRef.current = false;
      readySentRef.current = false;
      statsRef.current = { shots: 0, hits: 0 };
      ammoRef.current = { pulse: WEAPONS.pulse.mag, rapid: WEAPONS.rapid.mag };
      reloadUntilRef.current = 0;
      setResults(null);
      setError('');
      setHud((h) => ({ ...initialHud, weapon: h.weapon, ammo: WEAPONS[h.weapon].mag }));
      // Camera must be on for a duel — request it if the player skipped lobby check.
      void startCamera();
    });
    socket.on('match:started', () => {
      setResults(null);
      showFeed('READY FOR COMBAT');
      audioRef.current?.start();
    });
    socket.on('match:cancelled', (c: { reason?: string }) => {
      setError(c.reason ?? 'MATCH CANCELLED');
    });
    socket.on('match:snapshot', (snap: Snapshot) => syncHudFromSnapshot(snap));
    socket.on('duel:shot', (shot: DuelShotEvent) => {
      const mine = shot.shooterId === myIdRef.current;
      if (mine) {
        if (shot.hitId) {
          statsRef.current.hits++;
          const label = shot.shielded
            ? 'SHIELDED'
            : shot.zone === 'head'
              ? `HEADSHOT -${shot.damage}`
              : shot.zone === 'torso'
                ? `BODY HIT -${shot.damage}`
                : `LIMB HIT -${shot.damage}`;
          setHitMark({ label, at: Date.now() });
          audioRef.current?.hit();
        } else if (shot.zone && shot.shielded) {
          setHitMark({ label: 'SHIELDED', at: Date.now() });
        } else {
          setHitMark({ label: 'MISS', at: Date.now() });
        }
        if (shot.targetHealth !== null) {
          setHud((h) => ({ ...h, oppHealth: shot.targetHealth ?? h.oppHealth }));
        }
      } else {
        setTracer({ x: 0.5, y: 0.35, at: Date.now(), incoming: true });
        audioRef.current?.enemyShoot();
        if (!shot.hitId) showFeed('OPPONENT MISSED');
      }
      const myTeam = myTeamRef.current;
      if (myTeam) {
        setHud((h) => ({
          ...h,
          myScore: shot.teamScores[myTeam],
          oppScore: shot.teamScores[myTeam === 'A' ? 'B' : 'A'],
        }));
      }
    });
    socket.on('match:hit', (hit: HitEvent) => {
      setHurtAt(Date.now());
      audioRef.current?.hurt();
      setHud((h) => ({ ...h, myHealth: hit.health, dead: hit.eliminated || h.dead }));
    });
    socket.on('match:respawn', (r: { playerId: string }) => {
      if (r.playerId === myIdRef.current) {
        setHud((h) => ({ ...h, myHealth: 100, dead: false, shield: true }));
        showFeed('BACK IN THE FIGHT');
      } else {
        setHud((h) => ({ ...h, oppHealth: 100 }));
      }
    });
    socket.on('match:elimination', (e: EliminationEvent) => {
      if (e.killerId === myIdRef.current) {
        showFeed('ELIMINATION +100');
        audioRef.current?.elimination();
        setHud((h) => ({ ...h, oppHealth: 0 }));
      } else if (e.victimId === myIdRef.current) {
        showFeed(`ELIMINATED BY ${e.killerName}`);
        setHud((h) => ({ ...h, myHealth: 0, dead: true }));
      }
    });
    socket.on('match:end', (end: MatchEnd) => {
      setResults(end);
      if (!recordedRef.current && myIdRef.current && myTeamRef.current) {
        recordedRef.current = true;
        const mine = end.players.find((p) => p.id === myIdRef.current);
        const won = end.winner === myTeamRef.current;
        audioRef.current?.end(won);
        recordMatch({
          eliminations: mine?.eliminations ?? 0,
          shots: statsRef.current.shots,
          hits: statsRef.current.hits,
          xp: Math.round((mine?.score ?? 0) / 10) + (won ? 50 : 0),
          won,
        });
      }
    });

    return () => {
      leavingRef.current = true;
      localStreamRef.current?.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
      pcRef.current?.close();
      pcRef.current = null;
      landmarkerRef.current?.close?.();
      landmarkerRef.current = null;
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function syncHudFromRoom(state: RoomState) {
    const myTeam = myTeamRef.current;
    if (!myTeam || !myIdRef.current) return;
    const mine = state.players.find((p) => p.id === myIdRef.current);
    const opp = state.players.find((p) => p.id !== myIdRef.current);
    setHud((h) => ({
      ...h,
      myHealth: mine?.health ?? h.myHealth,
      oppHealth: opp?.health ?? h.oppHealth,
      myScore: state.teamScores[myTeam],
      oppScore: state.teamScores[myTeam === 'A' ? 'B' : 'A'],
      dead: mine ? !mine.alive && state.phase === 'playing' : h.dead,
    }));
  }

  function syncHudFromSnapshot(snap: Snapshot) {
    const myTeam = myTeamRef.current;
    if (!myTeam || !myIdRef.current) return;
    const mine = snap.players.find((p) => p.id === myIdRef.current);
    const opp = snap.players.find((p) => p.id !== myIdRef.current);
    setHud((h) => {
      const next: Hud = {
        ...h,
        timeLeft: snap.timeLeft,
        myHealth: mine?.health ?? h.myHealth,
        oppHealth: opp?.health ?? h.oppHealth,
        myScore: snap.teamScores[myTeam],
        oppScore: snap.teamScores[myTeam === 'A' ? 'B' : 'A'],
        dead: mine ? !mine.alive : h.dead,
        shield: mine?.shield ?? h.shield,
        reloading: Date.now() < reloadUntilRef.current,
        ammo: ammoRef.current[weaponRef.current],
      };
      return JSON.stringify(next) === JSON.stringify(h) ? h : next;
    });
  }

  // ---- actions ----
  function audio(): GameAudio {
    if (!audioRef.current) audioRef.current = new GameAudio();
    audioRef.current.init();
    return audioRef.current;
  }

  function createDuel() {
    const socket = socketRef.current;
    if (!socket || busy) return;
    audio();
    setBusy(true);
    setError('');
    socket.emit('room:create', { mode: 'duel', callsign: username }, (ack: JoinAck) => {
      setBusy(false);
      if (ack.ok && ack.code && ack.token && ack.playerId && ack.team && ack.room) {
        myIdRef.current = ack.playerId;
        myTeamRef.current = ack.team;
        roomRef.current = ack.room;
        setMyId(ack.playerId);
        setRoom(ack.room);
        saveSession({ code: ack.code, token: ack.token });
        void startCamera();
      } else {
        setError(ack.error ?? 'COULD NOT CREATE DUEL');
      }
    });
  }

  function joinDuel() {
    const socket = socketRef.current;
    const code = joinCode.trim().toUpperCase();
    if (!socket || busy || code.length < 4) return;
    audio();
    setBusy(true);
    setError('');
    socket.emit('room:join', { code, callsign: username }, (ack: JoinAck) => {
      setBusy(false);
      if (ack.ok && ack.code && ack.token && ack.playerId && ack.team && ack.room) {
        if (ack.room.mode !== 'duel') {
          saveSession({ code: ack.code, token: ack.token });
          setPage('multiplayer');
          return;
        }
        myIdRef.current = ack.playerId;
        myTeamRef.current = ack.team;
        roomRef.current = ack.room;
        setMyId(ack.playerId);
        setRoom(ack.room);
        saveSession({ code: ack.code, token: ack.token });
        void startCamera();
      } else {
        setError(ack.error ?? 'COULD NOT JOIN DUEL');
      }
    });
  }

  function leave(toPage: 'play' | 'home' = 'play') {
    leavingRef.current = true;
    socketRef.current?.emit('room:leave');
    clearSession();
    setPage(toPage);
  }

  function startMatch() {
    const socket = socketRef.current;
    if (!socket || busy) return;
    audio();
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
      else setResults(null);
    });
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
    } catch {
      setCopied('');
      setError('COPY FAILED — LONG-PRESS THE CODE TO COPY');
    }
    window.setTimeout(() => setCopied(''), 2000);
  }

  function retryVideo() {
    const pc = pcRef.current;
    setRtcState('connecting');
    if (!pc) {
      ensurePeer();
      return;
    }
    if (isHost) {
      void (async () => {
        try {
          makingOfferRef.current = true;
          const offer = await pc.createOffer({ iceRestart: true });
          await pc.setLocalDescription(offer);
          socketRef.current?.emit('duel:signal', { kind: 'offer', data: { type: offer.type, sdp: offer.sdp } });
        } catch { setRtcState('failed'); } finally {
          makingOfferRef.current = false;
        }
      })();
    } else {
      socketRef.current?.emit('duel:signal', { kind: 'restart', data: null });
    }
  }

  function switchWeapon() {
    const next: WeaponId = weaponRef.current === 'pulse' ? 'rapid' : 'pulse';
    weaponRef.current = next;
    reloadUntilRef.current = 0;
    socketRef.current?.emit('player:weapon', { weapon: next });
    setHud((h) => ({ ...h, weapon: next, ammo: ammoRef.current[next], reloading: false }));
  }

  function reload() {
    const w = WEAPONS[weaponRef.current];
    if (ammoRef.current[weaponRef.current] >= w.mag || Date.now() < reloadUntilRef.current) return;
    reloadUntilRef.current = Date.now() + w.reload * 1000;
    socketRef.current?.emit('player:reload');
    audio().reload();
    setHud((h) => ({ ...h, reloading: true }));
    window.setTimeout(() => {
      ammoRef.current[weaponRef.current] = WEAPONS[weaponRef.current].mag;
      setHud((h) => ({ ...h, ammo: ammoRef.current[weaponRef.current], reloading: false }));
    }, w.reload * 1000);
  }

  function fire() {
    const socket = socketRef.current;
    if (!socket || phase !== 'playing' || hudRef.current.dead) return;
    const now = Date.now();
    const weapon = weaponRef.current;
    const w = WEAPONS[weapon];
    if (now - lastShotRef.current < w.interval * 1000) return;
    if (now < reloadUntilRef.current) return;
    if (ammoRef.current[weapon] <= 0) {
      audio().empty();
      reload();
      return;
    }
    lastShotRef.current = now;
    ammoRef.current[weapon]--;
    statsRef.current.shots++;
    if (weapon === 'pulse') audio().shoot(); else audio().rapidShoot();

    // Pose-based hit test on the opponent's live video frame.
    let zone: ReturnType<typeof zoneAtPoint> = null;
    const video = remoteVideoRef.current;
    const { lm, at } = landmarksRef.current;
    if (video && lm && now - at < 450 && video.videoWidth > 0) {
      const rect = video.getBoundingClientRect();
      const pt = screenToVideo(
        crosshairRef.current.x * rect.width,
        crosshairRef.current.y * rect.height,
        rect.width,
        rect.height,
        video.videoWidth,
        video.videoHeight,
      );
      zone = zoneAtPoint(lm, pt, video.videoWidth / video.videoHeight);
    }
    setTracer({ x: crosshairRef.current.x, y: crosshairRef.current.y, at: now, incoming: false });
    socket.emit('duel:shoot', { weapon, zone });
    setHud((h) => ({ ...h, ammo: ammoRef.current[weapon] }));
    if (ammoRef.current[weapon] === 0) reload();
  }

  function aimPointer(e: React.PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height));
    setCrosshair({ x, y });
  }

  // ---- render helpers ----
  const healthBar = (label: string, health: number, color: string) => (
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[11px] font-black tracking-[0.14em]">{label}</span>
        <span className="text-sm font-black" style={{ color }}>{Math.max(0, health)}</span>
      </div>
      <div className="mt-1 h-2 bg-white/15">
        <div
          className="h-full transition-all duration-200"
          style={{ width: `${Math.max(0, Math.min(100, health))}%`, background: color }}
        />
      </div>
    </div>
  );

  if (!room) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col px-4 py-6 text-arena-text">
        <button type="button" onClick={() => leave('play')} className="self-start text-[12px] font-bold tracking-[0.2em] text-arena-muted">
          ← BACK
        </button>
        <p className="mt-8 text-[11px] font-bold tracking-mega text-arena-warn">LIVE DUEL · 1 VS 1</p>
        <h1 className="mt-2 text-3xl font-black tracking-wide">REAL OPPONENT.<br />REAL BODY. NO ROBOTS.</h1>
        <p className="mt-3 text-sm leading-relaxed text-arena-muted">
          Your front camera streams live to your opponent, and theirs to you. Aim at their
          real body — head, torso, arms, legs. Hide behind something and you cannot be hit.
          No avatar, no fake walls.
        </p>
        <p className="mt-2 text-xs leading-relaxed text-arena-muted">
          Your opponent will see your live camera. Audio stays off.
        </p>

        <div className="mt-6 border border-arena-line bg-arena-panel p-5">
          {conn === 'not-configured' && <p className="text-sm text-arena-warn">Server not connected in this build.</p>}
          {conn === 'connecting' && (
            <p className="text-sm text-arena-muted">
              CONNECTING TO SERVER… {connectSecs}s
              {connectSecs > 8 && ' — free hosting sleeps when idle, first connection can take up to a minute.'}
            </p>
          )}
          {conn === 'error' && <p className="text-sm text-arena-warn">COULD NOT REACH THE SERVER. CHECK YOUR CONNECTION AND REOPEN.</p>}
          {(conn === 'connected' || conn === 'reconnecting') && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={createDuel}
                className="clip-tag w-full bg-arena-warn py-4 text-sm font-black tracking-[0.25em] text-black disabled:opacity-50"
              >
                CREATE DUEL
              </button>
              <div className="my-4 flex items-center gap-3 text-[11px] font-bold tracking-mega text-arena-muted">
                <span className="h-px flex-1 bg-arena-line" /> OR JOIN WITH CODE <span className="h-px flex-1 bg-arena-line" />
              </div>
              <div className="flex gap-2">
                <input
                  value={joinCode}
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase().slice(0, 6))}
                  placeholder="CODE"
                  className="min-w-0 flex-1 border border-arena-line bg-arena-bg px-4 py-3 text-center text-lg font-black tracking-[0.3em]"
                />
                <button
                  type="button"
                  disabled={busy || joinCode.trim().length < 4}
                  onClick={joinDuel}
                  className="border border-arena-cyan px-6 text-sm font-black tracking-[0.2em] text-arena-cyan disabled:opacity-40"
                >
                  JOIN
                </button>
              </div>
            </>
          )}
          {error && <p className="mt-4 text-sm font-bold text-arena-warn">{error}</p>}
        </div>
      </main>
    );
  }

  const oppName = opponent?.callsign ?? 'WAITING…';
  const showHurt = Date.now() - hurtAt < 350;
  const showHit = hitMark && Date.now() - hitMark.at < 900;
  const showTracer = tracer && Date.now() - tracer.at < 180;

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-black text-white select-none">
      {/* Opponent live video — the whole battlefield */}
      <video
        ref={remoteVideoRef}
        autoPlay
        playsInline
        muted
        className="absolute inset-0 h-full w-full object-cover"
      />
      {rtcState !== 'connected' && (
        <div className="absolute inset-0 grid place-items-center bg-arena-bg/90 px-6 text-center">
          <div>
            <p className="text-[11px] font-bold tracking-mega text-arena-warn">LIVE DUEL</p>
            <p className="mt-3 text-xl font-black">
              {!opponent && 'WAITING FOR OPPONENT…'}
              {opponent && rtcState === 'connecting' && 'CONNECTING LIVE VIDEO…'}
              {opponent && rtcState === 'lost' && 'OPPONENT VIDEO LOST — RECONNECTING…'}
              {opponent && rtcState === 'failed' && 'VIDEO CONNECTION FAILED'}
              {opponent && rtcState === 'idle' && 'PREPARING LIVE VIDEO…'}
            </p>
            {opponent && rtcState === 'failed' && (
              <>
                <p className="mx-auto mt-2 max-w-sm text-sm text-arena-muted">
                  Direct video could not connect between your networks. Same Wi-Fi usually
                  fixes it, or tap retry.
                </p>
                <button type="button" onClick={retryVideo} className="clip-tag mt-4 bg-arena-warn px-8 py-3 text-sm font-black tracking-[0.25em] text-black">
                  RETRY VIDEO
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Aim layer */}
      {phase === 'playing' && (
        <div
          className="absolute inset-0 touch-none"
          onPointerDown={aimPointer}
          onPointerMove={(e) => { if (e.buttons > 0) aimPointer(e); }}
        />
      )}

      {/* Tracer */}
      {showTracer && tracer && (
        <svg className="pointer-events-none absolute inset-0 h-full w-full">
          <line
            x1="50%"
            y1={tracer.incoming ? '0%' : '100%'}
            x2={`${tracer.x * 100}%`}
            y2={`${tracer.y * 100}%`}
            stroke={tracer.incoming ? '#f97316' : '#67e8f9'}
            strokeWidth="3"
            opacity="0.85"
          />
        </svg>
      )}

      {/* Crosshair */}
      {phase === 'playing' && (
        <div
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
          style={{ left: `${crosshair.x * 100}%`, top: `${crosshair.y * 100}%` }}
        >
          <div className={`relative h-12 w-12 rounded-full border-2 ${oppHidden ? 'border-white/40' : 'border-arena-cyan'}`}>
            <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-arena-warn" />
            <span className="absolute left-1/2 top-[-8px] h-3 w-0.5 -translate-x-1/2 bg-arena-cyan" />
            <span className="absolute left-1/2 bottom-[-8px] h-3 w-0.5 -translate-x-1/2 bg-arena-cyan" />
            <span className="absolute top-1/2 left-[-8px] h-0.5 w-3 -translate-y-1/2 bg-arena-cyan" />
            <span className="absolute top-1/2 right-[-8px] h-0.5 w-3 -translate-y-1/2 bg-arena-cyan" />
          </div>
          {showHit && hitMark && (
            <p className={`mt-3 -translate-x-1/4 whitespace-nowrap text-center text-sm font-black tracking-widest ${hitMark.label === 'MISS' ? 'text-white/70' : 'text-arena-warn'}`}>
              {hitMark.label}
            </p>
          )}
        </div>
      )}

      {/* Hurt vignette */}
      {showHurt && <div className="pointer-events-none absolute inset-0 shadow-[inset_0_0_120px_40px_rgba(220,38,38,0.55)]" />}
      {hud.dead && phase === 'playing' && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center bg-red-950/50">
          <p className="text-3xl font-black tracking-[0.2em]">ELIMINATED</p>
        </div>
      )}

      {/* Top HUD */}
      <div className="absolute inset-x-0 top-0 bg-gradient-to-b from-black/70 to-transparent px-4 pb-6 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <div className="flex items-start gap-4">
          {healthBar(`${username} (YOU)`, hud.myHealth, '#22d3ee')}
          <div className="text-center">
            <p className="text-xl font-black tabular-nums">{phase === 'playing' ? fmtTime(hud.timeLeft) : '1 VS 1'}</p>
            <p className="text-[11px] font-black tracking-widest text-white/80">
              {hud.myScore} — {hud.oppScore}
            </p>
          </div>
          {healthBar(oppName, hud.oppHealth, '#f97316')}
        </div>
        {feed && <p className="mt-2 text-center text-sm font-black tracking-[0.2em] text-arena-cyan">{feed}</p>}
        {phase === 'playing' && oppHidden && rtcState === 'connected' && (
          <p className="mt-1 text-center text-[11px] font-black tracking-[0.25em] text-white/70">OPPONENT HIDDEN</p>
        )}
        {poseState === 'loading' && (
          <p className="mt-1 text-center text-[11px] font-black tracking-[0.25em] text-arena-warn">LOADING BODY TRACKING…</p>
        )}
        {poseState === 'error' && (
          <p className="mt-1 text-center text-[11px] font-black tracking-[0.2em] text-arena-warn">
            BODY TRACKING FAILED TO LOAD{' '}
            <button type="button" className="underline" onClick={() => { setPoseState('idle'); void loadPose(); }}>RETRY</button>
          </p>
        )}
        {conn === 'reconnecting' && (
          <p className="mt-1 text-center text-[11px] font-black tracking-[0.25em] text-arena-warn">RECONNECTING…</p>
        )}
      </div>

      {/* Own preview */}
      <div className="absolute bottom-[max(6.5rem,env(safe-area-inset-bottom))] left-3 w-24 overflow-hidden border border-white/40 sm:w-32">
        <video ref={localVideoRef} autoPlay playsInline muted className="aspect-[4/3] w-full -scale-x-100 object-cover" />
        <p className="bg-black/70 px-1 py-0.5 text-center text-[9px] font-black tracking-widest">YOU · LIVE</p>
      </div>

      {/* Bottom controls */}
      {phase === 'playing' && (
        <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-gradient-to-t from-black/70 to-transparent px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-8">
          <div className="flex flex-col gap-2">
            <button type="button" onClick={switchWeapon} className="border border-white/40 bg-black/50 px-3 py-2 text-[11px] font-black tracking-widest">
              {WEAPONS[hud.weapon].label}
            </button>
            <button type="button" onClick={reload} className="border border-white/40 bg-black/50 px-3 py-2 text-[11px] font-black tracking-widest">
              {hud.reloading ? 'RELOADING…' : 'RELOAD'}
            </button>
          </div>
          <div className="text-center">
            <p className="text-2xl font-black tabular-nums">{hud.ammo}<span className="text-sm text-white/60">/{WEAPONS[hud.weapon].mag}</span></p>
            <p className="text-[10px] font-bold tracking-widest text-white/70">DRAG TO AIM</p>
          </div>
          <button
            type="button"
            onPointerDown={(e) => { e.preventDefault(); fire(); }}
            className="clip-tag bg-arena-warn px-8 py-6 text-base font-black tracking-[0.25em] text-black active:bg-orange-300"
          >
            FIRE
          </button>
        </div>
      )}

      {/* Lobby / initializing / results overlays */}
      {!inMatch && (
        <div className="absolute inset-0 overflow-y-auto bg-arena-bg/92 px-4 py-6">
          <div className="mx-auto w-full max-w-xl">
            <div className="flex items-center justify-between">
              <p className="text-[11px] font-bold tracking-mega text-arena-warn">LIVE DUEL LOBBY</p>
              <button type="button" onClick={() => leave('play')} className="text-[12px] font-bold tracking-[0.2em] text-arena-muted">LEAVE</button>
            </div>
            <p className="mt-4 text-center text-[11px] font-bold tracking-mega text-arena-muted">DUEL CODE</p>
            <p className="text-center text-5xl font-black tracking-[0.25em]">{room.code}</p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => void copyText(room.code, 'code')} className="border border-arena-line bg-arena-panel py-3 text-[12px] font-black tracking-widest">
                {copied === 'code' ? 'COPIED' : 'COPY CODE'}
              </button>
              <button type="button" onClick={() => void copyText(inviteLink(room.code, true), 'link')} className="border border-arena-cyan bg-arena-panel py-3 text-[12px] font-black tracking-widest text-arena-cyan">
                {copied === 'link' ? 'COPIED' : 'COPY INVITE LINK'}
              </button>
            </div>

            <div className="mt-5 grid grid-cols-2 gap-3">
              {room.players.map((p) => (
                <div key={p.id} className="border border-arena-line bg-arena-panel p-4">
                  <p className="truncate text-sm font-black">{p.callsign}{p.id === myId ? ' (YOU)' : ''}</p>
                  <p className="mt-1 text-[11px] font-bold tracking-widest text-arena-muted">
                    {p.host ? 'HOST · ' : ''}{p.connected ? 'CONNECTED' : 'OFFLINE'}
                  </p>
                  <p className="mt-1 text-[11px] font-bold tracking-widest">
                    {p.camera === true
                      ? <span className="text-emerald-400">CAMERA ON</span>
                      : p.camera === false
                        ? <span className="text-arena-warn">NO CAMERA</span>
                        : <span className="text-arena-muted">CAMERA NOT SET</span>}
                  </p>
                </div>
              ))}
              {!opponent && (
                <div className="border border-dashed border-arena-line p-4 text-sm text-arena-muted">
                  Waiting for your opponent — send them the invite link.
                </div>
              )}
            </div>

            <div className="mt-5 border border-arena-line bg-arena-panel p-4">
              <p className="text-sm font-bold">Your camera</p>
              <p className="mt-1 text-xs leading-relaxed text-arena-muted">
                Front camera, live to your opponent only. They aim at your real body —
                step behind something to break their aim. Audio stays off.
              </p>
              {camState !== 'on' ? (
                <button type="button" onClick={() => void startCamera()} className="clip-tag mt-3 w-full bg-arena-cyan py-3 text-sm font-black tracking-[0.25em] text-black">
                  {camState === 'requesting' ? 'REQUESTING CAMERA…' : 'ENABLE CAMERA'}
                </button>
              ) : (
                <p className="mt-3 text-sm font-black text-emerald-400">
                  CAMERA ON{rtcState === 'connected' ? ' · OPPONENT VIDEO LIVE' : opponent ? ' · CONNECTING VIDEO…' : ''}
                </p>
              )}
              {camState === 'denied' && (
                <p className="mt-2 text-sm font-bold text-arena-warn">
                  Camera blocked. A live duel needs your camera — allow it in the browser, then tap ENABLE CAMERA.
                </p>
              )}
              {poseState === 'loading' && <p className="mt-2 text-xs font-bold tracking-widest text-arena-muted">LOADING BODY TRACKING…</p>}
              {poseState === 'ready' && <p className="mt-2 text-xs font-bold tracking-widest text-emerald-400">BODY TRACKING READY</p>}
              {poseState === 'error' && (
                <p className="mt-2 text-xs font-bold text-arena-warn">
                  Body tracking failed to load.{' '}
                  <button type="button" className="underline" onClick={() => { setPoseState('idle'); void loadPose(); }}>RETRY</button>
                </p>
              )}
            </div>

            {error && <p className="mt-4 text-center text-sm font-bold text-arena-warn">{error}</p>}

            {isHost ? (
              <button
                type="button"
                disabled={busy || !opponent}
                onClick={startMatch}
                className="clip-tag mt-5 w-full bg-arena-warn py-4 text-sm font-black tracking-[0.25em] text-black disabled:opacity-40"
              >
                {opponent ? 'START DUEL' : 'WAITING FOR OPPONENT'}
              </button>
            ) : (
              <p className="mt-5 text-center text-sm font-bold tracking-widest text-arena-muted">
                {opponent ? 'WAITING FOR HOST TO START…' : 'WAITING FOR OPPONENT…'}
              </p>
            )}
            <p className="mt-3 text-center text-xs text-arena-muted">
              Head hits deal double damage. First to 1000 points or best score in 3:00 wins.
            </p>
          </div>
        </div>
      )}

      {phase === 'initializing' && (
        <div className="absolute inset-0 grid place-items-center bg-black/60 px-6 text-center">
          <div>
            <p className="text-[11px] font-bold tracking-mega text-arena-warn">LIVE DUEL</p>
            <p className="mt-3 text-2xl font-black tracking-wide">INITIALIZING LIVE VIDEO</p>
            <div className="mx-auto mt-4 max-w-xs space-y-1 text-left text-sm">
              {room.players.map((p) => (
                <p key={p.id} className="flex justify-between gap-4">
                  <span className="truncate font-bold">{p.callsign}{p.id === myId ? ' (YOU)' : ''}</span>
                  <span className={p.ready ? 'font-black text-emerald-400' : 'text-white/70'}>
                    {p.ready ? 'READY' : 'SETTING UP…'}
                  </span>
                </p>
              ))}
            </div>
            {camState === 'denied' && (
              <>
                <p className="mx-auto mt-4 max-w-sm text-sm text-arena-warn">
                  Your camera is blocked — a live duel cannot start without it.
                </p>
                <button type="button" onClick={() => void startCamera()} className="clip-tag mt-3 bg-arena-cyan px-8 py-3 text-sm font-black tracking-[0.25em] text-black">
                  ENABLE CAMERA
                </button>
              </>
            )}
            {rtcState === 'failed' && (
              <button type="button" onClick={retryVideo} className="clip-tag mt-4 bg-arena-warn px-8 py-3 text-sm font-black tracking-[0.25em] text-black">
                RETRY VIDEO
              </button>
            )}
            <p className="mt-4 text-xs text-white/70">Match starts when both live videos connect.</p>
          </div>
        </div>
      )}

      {phase === 'ended' && results && (
        <div className="absolute inset-0 grid place-items-center bg-black/70 px-6 text-center">
          <div className="w-full max-w-md">
            <p className="text-[11px] font-bold tracking-mega text-arena-warn">DUEL RESULT</p>
            <p className="mt-3 text-4xl font-black">
              {results.winner === 'draw' ? 'DRAW' : results.winner === myTeamRef.current ? 'VICTORY' : 'DEFEAT'}
            </p>
            <p className="mt-2 text-lg font-black tabular-nums">{hud.myScore} — {hud.oppScore}</p>
            <div className="mt-5 space-y-2 text-left">
              {results.players.map((p) => (
                <div key={p.id} className="flex justify-between border border-white/20 bg-black/50 px-4 py-3 text-sm">
                  <span className="font-black">{p.callsign}{p.id === myId ? ' (YOU)' : ''}</span>
                  <span className="tabular-nums text-white/80">{p.eliminations} ELIM · {p.deaths} DEATHS · {p.score} PTS</span>
                </div>
              ))}
            </div>
            {isHost ? (
              <button type="button" disabled={busy} onClick={playAgain} className="clip-tag mt-6 w-full bg-arena-warn py-4 text-sm font-black tracking-[0.25em] text-black disabled:opacity-50">
                PLAY AGAIN
              </button>
            ) : (
              <p className="mt-6 text-sm font-bold tracking-widest text-white/70">WAITING FOR HOST…</p>
            )}
            <button type="button" onClick={() => leave('play')} className="mt-3 w-full border border-white/40 py-3 text-sm font-black tracking-[0.25em]">
              LEAVE
            </button>
          </div>
        </div>
      )}

      {/* Leave during match */}
      {(phase === 'playing' || phase === 'initializing') && (
        <button
          type="button"
          onClick={() => leave('play')}
          className="absolute right-3 top-[max(5.5rem,env(safe-area-inset-top))] border border-white/40 bg-black/50 px-3 py-1.5 text-[11px] font-black tracking-widest"
        >
          LEAVE
        </button>
      )}
    </main>
  );
}
