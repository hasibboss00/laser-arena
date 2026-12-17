/**
 * LIVE DUEL body hit detection from MediaPipe Pose landmarks.
 *
 * Pure geometry, no DOM/React imports, so it can be unit-tested in Node
 * (frontend/test-hit-zones.mjs). Coordinates are normalized video coords
 * (0..1 across the opponent's camera frame). Landmarks whose visibility is
 * below threshold are treated as hidden behind something and are NOT
 * hittable — hiding behind an object genuinely protects that body part,
 * and a person out of frame produces no landmarks at all.
 */

export type DuelZone = 'head' | 'torso' | 'limb';

export interface Landmark {
  x: number;
  y: number;
  visibility?: number;
}

// MediaPipe Pose 33-landmark indices.
export const LM = {
  nose: 0,
  leftEye: 2,
  rightEye: 5,
  leftEar: 7,
  rightEar: 8,
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftHip: 23,
  rightHip: 24,
  leftKnee: 25,
  rightKnee: 26,
  leftAnkle: 27,
  rightAnkle: 28,
} as const;

export const VISIBILITY_MIN = 0.5;

interface Pt {
  x: number;
  y: number;
}

/** Aspect-correct: x scaled by video aspect (w/h) so distances are isotropic. */
function corr(p: Pt, aspect: number): Pt {
  return { x: p.x * aspect, y: p.y };
}

function visible(lm: Landmark[] | null | undefined, idx: number): Landmark | null {
  const p = lm?.[idx];
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  if ((p.visibility ?? 1) < VISIBILITY_MIN) return null;
  return p;
}

function dist(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Distance from point to segment a-b. */
function segDist(p: Pt, a: Pt, b: Pt): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  if (len2 < 1e-12) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2));
  return dist(p, { x: a.x + abx * t, y: a.y + aby * t });
}

function pointInPolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Shoulder width in aspect-corrected units — the scale reference for all
 * zone radii, so zones shrink/grow with the opponent's distance. Falls back
 * to ear spacing, then a nominal value when the torso is hidden.
 */
export function shoulderWidth(lm: Landmark[], aspect: number): number {
  const ls = visible(lm, LM.leftShoulder);
  const rs = visible(lm, LM.rightShoulder);
  if (ls && rs) {
    const w = dist(corr(ls, aspect), corr(rs, aspect));
    if (w > 0.02) return w;
  }
  const le = visible(lm, LM.leftEar);
  const re = visible(lm, LM.rightEar);
  if (le && re) {
    const w = dist(corr(le, aspect), corr(re, aspect)) * 2.4;
    if (w > 0.02) return w;
  }
  return 0.22;
}

/** True when at least a head or torso landmark is visible (person in frame). */
export function personVisible(lm: Landmark[] | null | undefined): boolean {
  if (!lm || lm.length < 29) return false;
  return Boolean(
    visible(lm, LM.nose) ||
      visible(lm, LM.leftShoulder) ||
      visible(lm, LM.rightShoulder),
  );
}

/**
 * Bounding box (normalized video coords) of the visible body landmarks,
 * for drawing target brackets around the detected person. Null when no
 * core landmark is visible. Pad by a fraction of shoulder width so the
 * brackets sit just outside the body.
 */
export function personBox(
  lm: Landmark[] | null | undefined,
  aspect: number,
): { x0: number; y0: number; x1: number; y1: number } | null {
  if (!lm || lm.length < 29 || !personVisible(lm)) return null;
  const idx = [
    LM.nose, LM.leftEar, LM.rightEar,
    LM.leftShoulder, LM.rightShoulder, LM.leftElbow, LM.rightElbow,
    LM.leftWrist, LM.rightWrist, LM.leftHip, LM.rightHip,
    LM.leftKnee, LM.rightKnee, LM.leftAnkle, LM.rightAnkle,
  ];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const i of idx) {
    const p = visible(lm, i);
    if (!p) continue;
    x0 = Math.min(x0, p.x);
    x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y);
    y1 = Math.max(y1, p.y);
  }
  if (!Number.isFinite(x0)) return null;
  const padX = (0.18 * shoulderWidth(lm, aspect)) / Math.max(aspect, 0.01);
  const padY = 0.18 * shoulderWidth(lm, aspect);
  return {
    x0: Math.max(0, x0 - padX),
    y0: Math.max(0, y0 - padY),
    x1: Math.min(1, x1 + padX),
    y1: Math.min(1, y1 + padY),
  };
}

/**
 * Which body zone (if any) contains `point` (normalized video coords).
 * Priority head > torso > limb where zones overlap. Occluded landmarks
 * (visibility < VISIBILITY_MIN) never produce a hit.
 */
export function zoneAtPoint(
  lm: Landmark[] | null | undefined,
  point: Pt,
  aspect: number,
): DuelZone | null {
  if (!lm || lm.length < 29) return null;
  const p = corr(point, aspect);
  const sw = shoulderWidth(lm, aspect);

  // Head: circle around the average of visible face landmarks.
  const faceIdx = [LM.nose, LM.leftEye, LM.rightEye, LM.leftEar, LM.rightEar];
  const face = faceIdx
    .map((i) => visible(lm, i))
    .filter((v): v is Landmark => v !== null)
    .map((v) => corr(v, aspect));
  if (face.length > 0) {
    const center = {
      x: face.reduce((s, f) => s + f.x, 0) / face.length,
      y: face.reduce((s, f) => s + f.y, 0) / face.length,
    };
    if (dist(p, center) <= 0.4 * sw) return 'head';
  }

  // Torso: shoulder/hip quad (needs at least 3 of 4 corners visible).
  const ls = visible(lm, LM.leftShoulder);
  const rs = visible(lm, LM.rightShoulder);
  const lh = visible(lm, LM.leftHip);
  const rh = visible(lm, LM.rightHip);
  if (ls && rs && (lh || rh)) {
    const hipL = lh ?? rh!;
    const hipR = rh ?? lh!;
    const quad = [corr(ls, aspect), corr(rs, aspect), corr(hipR, aspect), corr(hipL, aspect)];
    if (pointInPolygon(p, quad)) return 'torso';
    // Small margin so edge-of-torso shots still count.
    for (let i = 0; i < quad.length; i++) {
      if (segDist(p, quad[i], quad[(i + 1) % quad.length]) <= 0.1 * sw) return 'torso';
    }
  }

  // Limbs: capsule segments, both endpoints must be visible.
  const segments: { a: number; b: number; r: number }[] = [
    { a: LM.leftShoulder, b: LM.leftElbow, r: 0.18 },
    { a: LM.rightShoulder, b: LM.rightElbow, r: 0.18 },
    { a: LM.leftElbow, b: LM.leftWrist, r: 0.15 },
    { a: LM.rightElbow, b: LM.rightWrist, r: 0.15 },
    { a: LM.leftHip, b: LM.leftKnee, r: 0.2 },
    { a: LM.rightHip, b: LM.rightKnee, r: 0.2 },
    { a: LM.leftKnee, b: LM.leftAnkle, r: 0.16 },
    { a: LM.rightKnee, b: LM.rightAnkle, r: 0.16 },
  ];
  for (const seg of segments) {
    const a = visible(lm, seg.a);
    const b = visible(lm, seg.b);
    if (!a || !b) continue;
    if (segDist(p, corr(a, aspect), corr(b, aspect)) <= seg.r * sw) return 'limb';
  }

  return null;
}

/**
 * object-fit: cover mapping. The video (videoW x videoH) fills the screen
 * box (boxW x boxH), cropping the overflow. Convert a screen point (CSS px
 * inside the box) to normalized video coords; points in the cropped-away
 * area cannot occur on screen, and every screen point maps inside 0..1.
 */
export function screenToVideo(
  sx: number,
  sy: number,
  boxW: number,
  boxH: number,
  videoW: number,
  videoH: number,
): Pt {
  const scale = Math.max(boxW / videoW, boxH / videoH);
  const dispW = videoW * scale;
  const dispH = videoH * scale;
  const offX = (boxW - dispW) / 2;
  const offY = (boxH - dispH) / 2;
  return { x: (sx - offX) / dispW, y: (sy - offY) / dispH };
}

/** Inverse of screenToVideo: normalized video coords -> screen CSS px. */
export function videoToScreen(
  vx: number,
  vy: number,
  boxW: number,
  boxH: number,
  videoW: number,
  videoH: number,
): Pt {
  const scale = Math.max(boxW / videoW, boxH / videoH);
  const dispW = videoW * scale;
  const dispH = videoH * scale;
  const offX = (boxW - dispW) / 2;
  const offY = (boxH - dispH) / 2;
  return { x: vx * dispW + offX, y: vy * dispH + offY };
}
