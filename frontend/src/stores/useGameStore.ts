import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Page = 'home' | 'play' | 'friends' | 'leaderboard' | 'profile' | 'settings' | 'game' | 'camera' | 'multiplayer' | 'duel' | 'gunduel';
export type TeamSize = 1 | 2 | 4;

export interface MatchResult {
  eliminations: number;
  shots: number;
  hits: number;
  xp: number;
  won: boolean;
}
export type GameMode = 'single' | 'arena' | 'multiplayer';
export type Quality = 'low' | 'medium' | 'high';
export type Difficulty = 'easy' | 'normal' | 'hard';
export type WeaponId = 'pulse' | 'rapid';

export interface PlayerStats {
  matches: number;
  wins: number;
  losses: number;
  eliminations: number;
  shots: number;
  hits: number;
  xp: number;
}

interface GameState {
  page: Page;
  mode: GameMode;
  username: string;
  avatarColor: string;
  quality: Quality;
  masterVolume: number;
  sfxVolume: number;
  musicVolume: number;
  muted: boolean;
  sensitivity: number;
  difficulty: Difficulty;
  weapon: WeaponId;
  teamSize: TeamSize;
  stats: PlayerStats;
  setPage: (page: Page) => void;
  setMode: (mode: GameMode) => void;
  setUsername: (username: string) => void;
  setAvatarColor: (color: string) => void;
  setQuality: (quality: Quality) => void;
  setVolume: (key: 'masterVolume' | 'sfxVolume' | 'musicVolume', value: number) => void;
  setMuted: (muted: boolean) => void;
  setSensitivity: (value: number) => void;
  setDifficulty: (difficulty: Difficulty) => void;
  setWeapon: (weapon: WeaponId) => void;
  setTeamSize: (teamSize: TeamSize) => void;
  resetProfile: () => void;
  recordMatch: (result: MatchResult) => void;
}

const emptyStats: PlayerStats = {
  matches: 0,
  wins: 0,
  losses: 0,
  eliminations: 0,
  shots: 0,
  hits: 0,
  xp: 0,
};

function guestName(): string {
  return `GUEST-${Math.floor(1000 + Math.random() * 9000)}`;
}

function defaultQuality(): Quality {
  const cores = navigator.hardwareConcurrency ?? 4;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  if (cores <= 4 || memory <= 3) return 'low';
  if (cores >= 8 && memory >= 8) return 'high';
  return 'medium';
}

export const useGameStore = create<GameState>()(
  persist(
    (set) => ({
      page: 'home',
      mode: 'single',
      username: guestName(),
      avatarColor: '#22d3ee',
      quality: defaultQuality(),
      masterVolume: 80,
      sfxVolume: 90,
      musicVolume: 50,
      muted: false,
      sensitivity: 50,
      difficulty: 'normal',
      weapon: 'pulse',
      teamSize: 2,
      stats: emptyStats,
      setPage: (page) => set({ page }),
      setMode: (mode) => set({ mode }),
      setUsername: (username) => set({ username: username.trim().slice(0, 18) || guestName() }),
      setAvatarColor: (avatarColor) => set({ avatarColor }),
      setQuality: (quality) => set({ quality }),
      setVolume: (key, value) => set({ [key]: value } as Partial<GameState>),
      setMuted: (muted) => set({ muted }),
      setSensitivity: (sensitivity) => set({ sensitivity }),
      setDifficulty: (difficulty) => set({ difficulty }),
      setWeapon: (weapon) => set({ weapon }),
      setTeamSize: (teamSize) => set({ teamSize }),
      resetProfile: () => set({ username: guestName(), stats: emptyStats }),
      recordMatch: (result) =>
        set((state) => ({
          stats: {
            matches: state.stats.matches + 1,
            wins: state.stats.wins + (result.won ? 1 : 0),
            losses: state.stats.losses + (result.won ? 0 : 1),
            eliminations: state.stats.eliminations + result.eliminations,
            shots: state.stats.shots + result.shots,
            hits: state.stats.hits + result.hits,
            xp: state.stats.xp + result.xp,
          },
        })),
    }),
    {
      name: 'laser-arena-profile',
      version: 1,
      migrate: (persisted) => {
        const state = persisted as { mode?: string } | undefined;
        if (state && state.mode !== 'single' && state.mode !== 'arena' && state.mode !== 'multiplayer') {
          state.mode = 'single';
        }
        return state as never;
      },
      partialize: (state) => ({
        mode: state.mode,
        username: state.username,
        avatarColor: state.avatarColor,
        quality: state.quality,
        masterVolume: state.masterVolume,
        sfxVolume: state.sfxVolume,
        musicVolume: state.musicVolume,
        muted: state.muted,
        sensitivity: state.sensitivity,
        difficulty: state.difficulty,
        weapon: state.weapon,
        teamSize: state.teamSize,
        stats: state.stats,
      }),
    },
  ),
);

export function playerLevel(xp: number): number {
  return Math.floor(Math.sqrt(xp / 100)) + 1;
}
