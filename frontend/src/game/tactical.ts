import type { Difficulty, WeaponId } from '../stores/useGameStore';

export interface DifficultyConfig {
  label: string;
  maxAlive: number;
  /** Seconds an enemy needs to line up a shot after peeking/entering. */
  reaction: number;
  /** Multiplier on enemy hit chance. */
  accuracy: number;
  burst: number;
  /** Seconds between drone visits (first drone arrives ~45s in). */
  droneEvery: number;
  enemyDamage: number;
  enemySpeed: number;
}

export const DIFFICULTY: Record<Difficulty, DifficultyConfig> = {
  easy: { label: 'EASY', maxAlive: 3, reaction: 0.9, accuracy: 0.7, burst: 2, droneEvery: 60, enemyDamage: 5, enemySpeed: 1.9 },
  normal: { label: 'NORMAL', maxAlive: 4, reaction: 0.6, accuracy: 1, burst: 3, droneEvery: 45, enemyDamage: 7, enemySpeed: 2.3 },
  hard: { label: 'HARD', maxAlive: 5, reaction: 0.38, accuracy: 1.22, burst: 4, droneEvery: 34, enemyDamage: 8, enemySpeed: 2.7 },
};

export interface WeaponConfig {
  label: string;
  mag: number;
  damage: number;
  interval: number;
  reload: number;
  color: number;
  tracer: number;
}

export const WEAPONS: Record<WeaponId, WeaponConfig> = {
  pulse: { label: 'PULSE RIFLE', mag: 12, damage: 34, interval: 0.2, reload: 1.2, color: 0x22d3ee, tracer: 0x67e8f9 },
  rapid: { label: 'RAPID BLASTER', mag: 24, damage: 16, interval: 0.09, reload: 1.7, color: 0xc084fc, tracer: 0xd8b4fe },
};

export type EnemyRole = 'suppressor' | 'flanker' | 'defender';
export const ROLES: EnemyRole[] = ['defender', 'suppressor', 'flanker', 'defender', 'flanker'];

/** Smallest signed difference a-b, wrapped to [-PI, PI]. */
export function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Stereo pan (-1 left .. 1 right) for a world direction relative to view yaw. */
export function panFor(worldAngle: number, viewYaw: number): number {
  // Camera forward direction angle is yaw + PI in atan2(x,z) space.
  const diff = angleDiff(worldAngle, viewYaw + Math.PI);
  return Math.max(-1, Math.min(1, -Math.sin(diff)));
}
