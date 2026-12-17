import { io, type Socket } from 'socket.io-client';
import type { TeamSize, WeaponId } from '../stores/useGameStore';

/** Wire types for the LASER ARENA multiplayer protocol (backend/src/server/multiplayer.ts). */

export type Team = 'A' | 'B';
/** team = avatar team modes; duel = 1v1 live-person duel. */
export type RoomMode = 'team' | 'duel';
/**
 * gun = co-located rear-camera duel, phone is the gun, real opponent in
 * front, nothing streamed. remote = front-camera WebRTC video duel.
 */
export type DuelVariant = 'gun' | 'remote';
export type DuelZone = 'head' | 'torso' | 'limb';
export type RoomPhase = 'lobby' | 'initializing' | 'playing' | 'ended';

export interface RoomPlayer {
  id: string;
  callsign: string;
  team: Team;
  host: boolean;
  connected: boolean;
  /** Camera-session ready during the initializing handshake. */
  ready: boolean;
  /** true = live camera view, false = normal view, null = not reported yet. */
  camera: boolean | null;
  score: number;
  eliminations: number;
  deaths: number;
  health: number;
  alive: boolean;
}

export interface RoomState {
  code: string;
  mode: RoomMode;
  variant: DuelVariant | null;
  teamSize: TeamSize;
  phase: RoomPhase;
  hostId: string;
  players: RoomPlayer[];
  teamScores: Record<Team, number>;
  endsAt: number | null;
  initEndsAt: number | null;
  winner: Team | 'draw' | null;
}

export interface JoinAck {
  ok: boolean;
  error?: string;
  code?: string;
  token?: string;
  playerId?: string;
  team?: Team;
  room?: RoomState;
  you?: { x: number; z: number; yaw: number; health: number };
}

export interface SnapshotPlayer {
  id: string;
  team: Team;
  x: number;
  z: number;
  yaw: number;
  pitch: number;
  health: number;
  alive: boolean;
  shield: boolean;
  connected: boolean;
}

export interface Snapshot {
  t: number;
  timeLeft: number;
  teamScores: Record<Team, number>;
  players: SnapshotPlayer[];
}

export interface ShotEvent {
  shooterId: string;
  weapon: WeaponId;
  from: [number, number, number];
  to: [number, number, number];
  hitId: string | null;
  shielded: boolean;
  eliminated: boolean;
}

export interface HitEvent {
  fromId: string;
  damage: number;
  health: number;
  fromAngle: number;
  eliminated: boolean;
  /** LIVE DUEL body zone that was hit. */
  zone?: DuelZone;
}

export interface DuelShotEvent {
  shooterId: string;
  weapon: WeaponId;
  zone: DuelZone | null;
  damage: number;
  hitId: string | null;
  shielded: boolean;
  eliminated: boolean;
  targetHealth: number | null;
  teamScores: Record<Team, number>;
}

export interface EliminationEvent {
  killerId: string;
  killerName: string;
  victimId: string;
  victimName: string;
  teamScores: Record<Team, number>;
}

export interface MatchEnd {
  winner: Team | 'draw';
  teamScores: Record<Team, number>;
  players: RoomPlayer[];
}

const socketUrl = (import.meta.env.VITE_SOCKET_URL as string | undefined)?.replace(/\/$/, '')
  || (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '');

export const multiplayerConfigured = Boolean(socketUrl);

export function connectSocket(): Socket {
  return io(socketUrl ?? '', {
    transports: ['websocket', 'polling'],
    // Render free tier cold start can take 30–60s; give the first connect room.
    timeout: 60_000,
    reconnectionAttempts: 8,
    reconnectionDelay: 1500,
    reconnectionDelayMax: 6000,
  });
}

const SESSION_KEY = 'laser-arena-mp-session';

export interface MpSession {
  code: string;
  token: string;
}

export function loadSession(): MpSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as MpSession;
    return parsed.code && parsed.token ? parsed : null;
  } catch {
    return null;
  }
}

export function saveSession(session: MpSession) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch { /* private mode */ }
}

export function clearSession() {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch { /* private mode */ }
}

export function inviteLink(code: string, duel: boolean | DuelVariant = false): string {
  const variant = duel === true ? 'remote' : duel;
  const suffix = variant ? `&duel=1${variant === 'gun' ? '&gun=1' : ''}` : '';
  return `${window.location.origin}${window.location.pathname}?room=${code}${suffix}`;
}
