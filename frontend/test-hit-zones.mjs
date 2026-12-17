/**
 * Unit tests for LIVE DUEL hit-zone geometry + object-fit:cover mapping.
 * Run: npx tsx frontend/test-hit-zones.mjs   (from repo root)
 */
import {
  zoneAtPoint,
  personVisible,
  personBox,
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

// --- GUN DUEL: fixed centre crosshair, landscape phone, 1280x720 rear feed ---
// Person standing centred 2-4m away, full body in a 16:9 frame.
function makeGunPerson(overrides = {}) {
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: 0.99 }));
  const set = (i, x, y, v = 0.99) => { lm[i] = { x, y, visibility: v }; };
  set(LM.nose, 0.5, 0.14);
  set(LM.leftEye, 0.485, 0.125);
  set(LM.rightEye, 0.515, 0.125);
  set(LM.leftEar, 0.47, 0.13);
  set(LM.rightEar, 0.53, 0.13);
  set(LM.leftShoulder, 0.43, 0.28);
  set(LM.rightShoulder, 0.57, 0.28);
  set(LM.leftElbow, 0.4, 0.45);
  set(LM.rightElbow, 0.6, 0.45);
  set(LM.leftWrist, 0.39, 0.6);
  set(LM.rightWrist, 0.61, 0.6);
  set(LM.leftHip, 0.455, 0.55);
  set(LM.rightHip, 0.545, 0.55);
  set(LM.leftKnee, 0.45, 0.75);
  set(LM.rightKnee, 0.55, 0.75);
  set(LM.leftAnkle, 0.445, 0.95);
  set(LM.rightAnkle, 0.555, 0.95);
  for (const [idx, v] of Object.entries(overrides)) lm[Number(idx)] = { ...lm[Number(idx)], ...v };
  return lm;
}
const GUN_ASPECT = 1280 / 720;
{
  // Landscape phone box 915x412, video 1280x720: centre crosshair is the
  // exact video centre regardless of cover cropping.
  const c = screenToVideo(915 / 2, 412 / 2, 915, 412, 1280, 720);
  check('gun: centre crosshair -> video centre (landscape crop)',
    Math.abs(c.x - 0.5) < 1e-9 && Math.abs(c.y - 0.5) < 1e-9, JSON.stringify(c));
  // Wider-than-16:9 landscape box (e.g. 2400x1080): still centre.
  const c2 = screenToVideo(1200, 540, 2400, 1080, 1280, 720);
  check('gun: centre crosshair -> video centre (wide crop)',
    Math.abs(c2.x - 0.5) < 1e-9 && Math.abs(c2.y - 0.5) < 1e-9, JSON.stringify(c2));

  const gunPerson = makeGunPerson();
  check('gun: centred person, centre crosshair -> torso',
    zoneAtPoint(gunPerson, c, GUN_ASPECT) === 'torso');
  // Aiming the phone up: person shifts down in frame, head at centre.
  const headCentred = makeGunPerson();
  headCentred.forEach((p) => { p.y += 0.36; });
  check('gun: head at centre crosshair -> head',
    zoneAtPoint(headCentred, c, GUN_ASPECT) === 'head');
  // Enemy dodged sideways out of the crosshair: centre is empty room.
  const dodged = makeGunPerson();
  dodged.forEach((p) => { p.x -= 0.35; });
  check('gun: enemy dodged aside, centre crosshair misses',
    zoneAtPoint(dodged, c, GUN_ASPECT) === null);
  // Enemy ducked behind furniture: torso/legs occluded, centre no damage.
  const ducked = makeGunPerson({
    [LM.leftShoulder]: { visibility: 0.1 }, [LM.rightShoulder]: { visibility: 0.1 },
    [LM.leftHip]: { visibility: 0.1 }, [LM.rightHip]: { visibility: 0.1 },
    [LM.leftElbow]: { visibility: 0.1 }, [LM.rightElbow]: { visibility: 0.1 },
    [LM.leftKnee]: { visibility: 0.1 }, [LM.rightKnee]: { visibility: 0.1 },
  });
  check('gun: hidden torso at centre crosshair -> no damage',
    zoneAtPoint(ducked, c, GUN_ASPECT) === null);

  // Target brackets box wraps the visible body, padded, inside frame.
  const box = personBox(gunPerson, GUN_ASPECT);
  check('gun: personBox wraps body',
    box && box.x0 < 0.39 && box.x1 > 0.61 && box.y0 < 0.125 && box.y1 > 0.95
      && box.x0 >= 0 && box.y1 <= 1,
    JSON.stringify(box));
  check('gun: personBox null when fully hidden', personBox(ghost, GUN_ASPECT) === null);
  check('gun: personBox null with no landmarks', personBox(null, GUN_ASPECT) === null);
  // Brackets survive the cover-crop screen mapping (corners ordered).
  const tl = videoToScreen(box.x0, box.y0, 915, 412, 1280, 720);
  const br = videoToScreen(box.x1, box.y1, 915, 412, 1280, 720);
  check('gun: bracket corners map ordered on landscape screen',
    tl.x < br.x && tl.y < br.y && tl.x > 0 && br.x < 915,
    JSON.stringify({ tl, br }));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
