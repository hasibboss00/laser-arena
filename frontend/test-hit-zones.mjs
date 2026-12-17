/**
 * Unit tests for LIVE DUEL hit-zone geometry + object-fit:cover mapping.
 * Run: npx tsx frontend/test-hit-zones.mjs   (from repo root)
 */
import {
  zoneAtPoint,
  personVisible,
  screenToVideo,
  videoToScreen,
  LM,
} from './src/game/duel/hitZones.ts';

let passed = 0;
let failed = 0;
function check(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name} ${extra}`);
  }
}

// Synthetic standing person, 640x480 video (aspect 4/3), facing camera.
// Shoulders y=0.35 x=0.38/0.62 (width 0.24 -> corrected 0.32), hips y=0.62.
function makePerson(overrides = {}) {
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.99 }));
  const set = (i, x, y, v = 0.99) => { lm[i] = { x, y, visibility: v }; };
  set(LM.nose, 0.5, 0.18);
  set(LM.leftEye, 0.47, 0.16);
  set(LM.rightEye, 0.53, 0.16);
  set(LM.leftEar, 0.44, 0.17);
  set(LM.rightEar, 0.56, 0.17);
  set(LM.leftShoulder, 0.38, 0.35);
  set(LM.rightShoulder, 0.62, 0.35);
  set(LM.leftElbow, 0.3, 0.52);
  set(LM.rightElbow, 0.7, 0.52);
  set(LM.leftWrist, 0.28, 0.68);
  set(LM.rightWrist, 0.72, 0.68);
  set(LM.leftHip, 0.42, 0.62);
  set(LM.rightHip, 0.58, 0.62);
  set(LM.leftKnee, 0.41, 0.8);
  set(LM.rightKnee, 0.59, 0.8);
  set(LM.leftAnkle, 0.4, 0.97);
  set(LM.rightAnkle, 0.6, 0.97);
  for (const [idx, v] of Object.entries(overrides)) lm[Number(idx)] = { ...lm[Number(idx)], ...v };
  return lm;
}
const ASPECT = 640 / 480;

const person = makePerson();
check('person visible', personVisible(person) === true);
check('head center -> head', zoneAtPoint(person, { x: 0.5, y: 0.17 }, ASPECT) === 'head');
check('chest center -> torso', zoneAtPoint(person, { x: 0.5, y: 0.48 }, ASPECT) === 'torso');
check('belly -> torso', zoneAtPoint(person, { x: 0.5, y: 0.6 }, ASPECT) === 'torso');
check('left forearm midpoint -> limb', zoneAtPoint(person, { x: 0.29, y: 0.6 }, ASPECT) === 'limb');
check('right thigh midpoint -> limb', zoneAtPoint(person, { x: 0.585, y: 0.71 }, ASPECT) === 'limb');
check('far left of body -> miss', zoneAtPoint(person, { x: 0.05, y: 0.5 }, ASPECT) === null);
check('above head -> miss', zoneAtPoint(person, { x: 0.5, y: 0.02 }, ASPECT) === null);
check('between legs below hips -> miss', zoneAtPoint(person, { x: 0.5, y: 0.85 }, ASPECT) === null);
check('no landmarks -> miss', zoneAtPoint(null, { x: 0.5, y: 0.5 }, ASPECT) === null);
check('empty landmarks -> not visible', personVisible([]) === false);

// Hiding: torso+hips occluded (behind a table), head still visible.
const hiddenTorso = makePerson({
  [LM.leftShoulder]: { visibility: 0.1 },
  [LM.rightShoulder]: { visibility: 0.1 },
  [LM.leftHip]: { visibility: 0.1 },
  [LM.rightHip]: { visibility: 0.1 },
  [LM.leftElbow]: { visibility: 0.1 },
  [LM.rightElbow]: { visibility: 0.1 },
});
check('occluded torso takes no damage', zoneAtPoint(hiddenTorso, { x: 0.5, y: 0.48 }, ASPECT) === null);
check('visible head still hittable while torso hidden',
  zoneAtPoint(hiddenTorso, { x: 0.5, y: 0.17 }, ASPECT) === 'head');

// Hiding: one arm behind something — that arm not hittable, other arm is.
const hiddenArm = makePerson({
  [LM.leftElbow]: { visibility: 0.05 },
  [LM.leftWrist]: { visibility: 0.05 },
});
check('occluded arm not hittable', zoneAtPoint(hiddenArm, { x: 0.29, y: 0.6 }, ASPECT) === null);
check('visible arm still hittable', zoneAtPoint(hiddenArm, { x: 0.71, y: 0.6 }, ASPECT) === 'limb');

// Fully hidden person (all low visibility).
const ghost = makePerson();
ghost.forEach((p) => { p.visibility = 0.05; });
check('fully occluded person not visible', personVisible(ghost) === false);
check('fully occluded person cannot be hit', zoneAtPoint(ghost, { x: 0.5, y: 0.48 }, ASPECT) === null);

// Distance scaling: person far away (half size) — head radius shrinks too.
const far = makePerson();
far.forEach((p) => { p.x = 0.5 + (p.x - 0.5) / 2; p.y = 0.5 + (p.y - 0.5) / 2; });
check('far person head still hittable at center',
  zoneAtPoint(far, { x: 0.5, y: 0.335 }, ASPECT) === 'head');
check('far person: point beside small head misses',
  zoneAtPoint(far, { x: 0.62, y: 0.335 }, ASPECT) === null);

// --- object-fit: cover mapping ---
// Portrait phone box 390x844, landscape video 640x480: sides cropped.
{
  const v = screenToVideo(195, 422, 390, 844, 640, 480);
  check('cover: screen center -> video center', Math.abs(v.x - 0.5) < 1e-9 && Math.abs(v.y - 0.5) < 1e-9, JSON.stringify(v));
  const tl = screenToVideo(0, 0, 390, 844, 640, 480);
  // scale = 844/480 = 1.7583, dispW = 1125.3, offX = -367.7 -> x = 367.7/1125.3 = 0.3267
  check('cover: top-left maps inside cropped video', Math.abs(tl.x - 0.3267) < 0.001 && Math.abs(tl.y) < 1e-9, JSON.stringify(tl));
  const br = screenToVideo(390, 844, 390, 844, 640, 480);
  check('cover: bottom-right symmetric', Math.abs(br.x - (1 - 0.3267)) < 0.001 && Math.abs(br.y - 1) < 1e-9, JSON.stringify(br));
  const back = videoToScreen(v.x, v.y, 390, 844, 640, 480);
  check('cover: round-trip center', Math.abs(back.x - 195) < 1e-9 && Math.abs(back.y - 422) < 1e-9);
  const p = screenToVideo(100, 700, 390, 844, 640, 480);
  const rt = videoToScreen(p.x, p.y, 390, 844, 640, 480);
  check('cover: round-trip arbitrary point', Math.abs(rt.x - 100) < 1e-9 && Math.abs(rt.y - 700) < 1e-9);
}
// Landscape box wider than video: top/bottom cropped.
{
  const v = screenToVideo(0, 0, 1280, 600, 640, 480);
  // scale = 2, dispH = 960, offY = -180 -> y = 180/960 = 0.1875
  check('cover landscape: top-left y cropped', Math.abs(v.x) < 1e-9 && Math.abs(v.y - 0.1875) < 1e-9, JSON.stringify(v));
}
// Exact fit.
{
  const v = screenToVideo(160, 120, 640, 480, 640, 480);
  check('exact fit mapping', v.x === 0.25 && v.y === 0.25, JSON.stringify(v));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
