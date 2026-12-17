import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type Page = 'home' | 'play' | 'friends' | 'leaderboard' | 'profile' | 'settings';
export type GameMode = 'normal' | 'ar';
export type Quality = 'low' | 'medium' | 'high';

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
  stats: PlayerStats;
  setPage: (page: Page) => void;
  setMode: (mode: GameMode) => void;
  setUsername: (username: string) => void;
  setAvatarColor: (color: string) => void;
  setQuality: (quality: Quality) => void;
  setVolume: (key: 'masterVolume' | 'sfxVolume' | 'musicVolume', value: number) => void;
  setMuted: (muted: boolean) => void;
  setSensitivity: (value: number) => void;
  resetProfile: () => void;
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
      mode: 'normal',
      username: guestName(),
      avatarColor: '#22d3ee',
      quality: defaultQuality(),
      masterVolume: 80,
      sfxVolume: 90,
      musicVolume: 50,
      muted: false,
      sensitivity: 50,
      stats: emptyStats,
      setPage: (page) => set({ page }),
      setMode: (mode) => set({ mode }),
      setUsername: (username) => set({ username: username.trim().slice(0, 18) || guestName() }),
      setAvatarColor: (avatarColor) => set({ avatarColor }),
      setQuality: (quality) => set({ quality }),
      setVolume: (key, value) => set({ [key]: value } as Partial<GameState>),
      setMuted: (muted) => set({ muted }),
      setSensitivity: (sensitivity) => set({ sensitivity }),
      resetProfile: () => set({ username: guestName(), stats: emptyStats }),
    }),
    {
      name: 'laser-arena-profile',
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
        stats: state.stats,
      }),
    },
  ),
);

export function playerLevel(xp: number): number {
  return Math.floor(Math.sqrt(xp / 100)) + 1;
}
