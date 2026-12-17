import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { useGameStore } from '../stores/useGameStore';
import { GameAudio } from './audio';
import { DIFFICULTY, ROLES, WEAPONS, angleDiff, panFor, type EnemyRole } from './tactical';
import type { WeaponId } from '../stores/useGameStore';

export const ARENA_HALF = 14;
export const PLAYER_RADIUS = 0.42;
export const EYE = 1.62;
const MATCH_SECONDS = 180;
const WIN_SCORE = 1000;
const ENEMY_COUNT = 5;

export interface Collider { minX: number; maxX: number; minZ: number; maxZ: number; top: number }
interface CoverDef { x: number; z: number; w: number; d: number; h: number; color: number }

export const COVERS: CoverDef[] = [
  { x: 0, z: 0, w: 3.2, d: 1.1, h: 1.15, color: 0x1a2431 },
  { x: -5.5, z: 3.5, w: 1.1, d: 3.4, h: 2.2, color: 0x141c26 },
  { x: 5.5, z: 3.5, w: 1.1, d: 3.4, h: 2.2, color: 0x141c26 },
  { x: -5.5, z: -4.5, w: 3.4, d: 1.1, h: 1.15, color: 0x1a2431 },
  { x: 5.5, z: -4.5, w: 3.4, d: 1.1, h: 1.15, color: 0x1a2431 },
  { x: 0, z: -8.5, w: 1.4, d: 1.4, h: 2.6, color: 0x10161f },
  { x: -10, z: -1, w: 1.2, d: 4.2, h: 1.6, color: 0x16202c },
  { x: 10, z: -1, w: 1.2, d: 4.2, h: 1.6, color: 0x16202c },
  { x: -9, z: 8.5, w: 2.6, d: 1.1, h: 1.15, color: 0x1a2431 },
  { x: 9, z: 8.5, w: 2.6, d: 1.1, h: 1.15, color: 0x1a2431 },
  { x: -2.8, z: -11, w: 2.2, d: 1.1, h: 1.15, color: 0x1a2431 },
  { x: 2.8, z: 7.5, w: 2.2, d: 1.1, h: 1.15, color: 0x1a2431 },
  // elevated platform blocks (solid, used as high cover)
  { x: -11, z: -10.5, w: 4, d: 3.4, h: 1.25, color: 0x1c2836 },
  { x: 11, z: -10.5, w: 4, d: 3.4, h: 1.25, color: 0x1c2836 },
  { x: -11, z: 11, w: 3, d: 2.4, h: 0.9, color: 0x1c2836 },
  { x: 11, z: 11, w: 3, d: 2.4, h: 0.9, color: 0x1c2836 },
];

const ENEMY_SPAWNS: [number, number][] = [
  [-8, -9], [8, -9], [0, -11.5], [-11, -4], [11, -4], [-7, 0.5], [7, 0.5], [0, -5.5],
];

type Phase = 'ready' | 'playing' | 'paused' | 'ended';

export interface Enemy {
  id: number;
  group: THREE.Group;
  /** Inner body group: crouch/lean/flinch are applied here, hitbox stays put. */
  body: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  armL: THREE.Mesh;
  hitbox: THREE.Mesh;
  torsoMat: THREE.MeshStandardMaterial;
  coreMat: THREE.MeshStandardMaterial;
  hp: number;
  alive: boolean;
  respawnAt: number;
  deathAt: number;
  shootCd: number;
  strafeDir: number;
  strafeTimer: number;
  flashUntil: number;
  speed: number;
}

type ArenaState = 'seek' | 'cover' | 'peek' | 'burst' | 'return' | 'flank' | 'retreat';
interface ArenaEnemy extends Enemy {
  role: EnemyRole;
  state: ArenaState;
  target: THREE.Vector3;
  waypoint: THREE.Vector3 | null;
  spotKey: string;
  peekSpot: THREE.Vector3;
  stateUntil: number;
  burstLeft: number;
  nextShotAt: number;
  awareAt: number;
  crouch: number;
  walkPhase: number;
  moving: boolean;
  flankAt: number;
  retreated: boolean;
}

interface Hud {
  health: number;
  ammo: number;
  ammoMax: number;
  weapon: string;
  reloading: boolean;
  indicators: { diff: number }[];
  score: number;
  eliminations: number;
  deaths: number;
  timeLeft: number;
  shield: boolean;
}

interface Results {
  win: boolean;
  score: number;
  eliminations: number;
  deaths: number;
  accuracy: number;
  xp: number;
}

export function collidersFromCovers(): Collider[] {
  return COVERS.map((c) => ({
    minX: c.x - c.w / 2, maxX: c.x + c.w / 2,
    minZ: c.z - c.d / 2, maxZ: c.z + c.d / 2, top: c.h,
  }));
}

export function pushOut(pos: THREE.Vector3, radius: number, colliders: Collider[]) {
  for (const c of colliders) {
    const cx = Math.max(c.minX, Math.min(c.maxX, pos.x));
    const cz = Math.max(c.minZ, Math.min(c.maxZ, pos.z));
    const dx = pos.x - cx;
    const dz = pos.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= radius * radius) continue;
    if (d2 > 1e-6) {
      const d = Math.sqrt(d2);
      pos.x = cx + (dx / d) * radius;
      pos.z = cz + (dz / d) * radius;
    } else {
      // center inside the box: push along the smallest exit
      const exits = [
        { v: pos.x - c.minX, x: c.minX - radius, z: pos.z },
        { v: c.maxX - pos.x, x: c.maxX + radius, z: pos.z },
        { v: pos.z - c.minZ, x: pos.x, z: c.minZ - radius },
        { v: c.maxZ - pos.z, x: pos.x, z: c.maxZ + radius },
      ].sort((a, b) => a.v - b.v);
      pos.x = exits[0].x;
      pos.z = exits[0].z;
    }
  }
  const lim = ARENA_HALF - 0.55;
  pos.x = Math.max(-lim, Math.min(lim, pos.x));
  pos.z = Math.max(-lim, Math.min(lim, pos.z));
}

/** 2D segment vs tall colliders — used for enemy line of sight. */
function hasLineOfSight(a: THREE.Vector3, b: THREE.Vector3, colliders: Collider[]): boolean {
  for (const c of colliders) {
    if (c.top < 1.35) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    let tmin = 0;
    let tmax = 1;
    if (Math.abs(dx) < 1e-8) {
      if (a.x < c.minX || a.x > c.maxX) continue;
    } else {
      let t1 = (c.minX - a.x) / dx;
      let t2 = (c.maxX - a.x) / dx;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) continue;
    }
    if (Math.abs(dz) < 1e-8) {
      if (a.z < c.minZ || a.z > c.maxZ) continue;
    } else {
      let t1 = (c.minZ - a.z) / dz;
      let t2 = (c.maxZ - a.z) / dz;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) continue;
    }
    if (tmax > 0.02 && tmin < 0.98) return false;
  }
  return true;
}

export function buildArena(scene: THREE.Scene, shadows: boolean): THREE.Mesh[] {
  const blockers: THREE.Mesh[] = [];
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x0b1017, metalness: 0.45, roughness: 0.65 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(ARENA_HALF * 2, ARENA_HALF * 2), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = shadows;
  scene.add(floor);
  const grid = new THREE.GridHelper(ARENA_HALF * 2, 28, 0x155e75, 0x12222e);
  grid.position.y = 0.02;
  scene.add(grid);

  const wallMat = new THREE.MeshStandardMaterial({ color: 0x121a24, metalness: 0.6, roughness: 0.5 });
  const stripMat = new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x0e7490, emissiveIntensity: 1.6 });
  const wallGeo = new THREE.BoxGeometry(ARENA_HALF * 2 + 1, 4.2, 0.6);
  const stripGeo = new THREE.BoxGeometry(ARENA_HALF * 2, 0.09, 0.06);
  const walls: [number, number, number][] = [
    [0, -ARENA_HALF - 0.3, 0], [0, ARENA_HALF + 0.3, 0],
    [-ARENA_HALF - 0.3, 0, Math.PI / 2], [ARENA_HALF + 0.3, 0, Math.PI / 2],
  ];
  for (const [x, z, ry] of walls) {
    const wall = new THREE.Mesh(wallGeo, wallMat);
    wall.position.set(x, 2.1, z);
    wall.rotation.y = ry;
    wall.receiveShadow = shadows;
    scene.add(wall);
    blockers.push(wall);
    for (const y of [1.1, 3.1]) {
      const strip = new THREE.Mesh(stripGeo, stripMat);
      const inset = 0.34;
      strip.position.set(
        x === 0 ? 0 : x - Math.sign(x) * inset,
        y,
        z === 0 ? 0 : z - Math.sign(z) * inset,
      );
      strip.rotation.y = ry;
      scene.add(strip);
    }
  }
  // corner pillars with cyan tops
  const pillarGeo = new THREE.BoxGeometry(0.7, 4.2, 0.7);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const p = new THREE.Mesh(pillarGeo, wallMat);
    p.position.set(sx * (ARENA_HALF - 0.35), 2.1, sz * (ARENA_HALF - 0.35));
    scene.add(p);
  }

  const edgeMat = new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x155e75, emissiveIntensity: 1.1 });
  for (const c of COVERS) {
    const mat = new THREE.MeshStandardMaterial({ color: c.color, metalness: 0.65, roughness: 0.42 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(c.w, c.h, c.d), mat);
    mesh.position.set(c.x, c.h / 2, c.z);
    mesh.castShadow = shadows;
    mesh.receiveShadow = shadows;
    scene.add(mesh);
    blockers.push(mesh);
    const edge = new THREE.Mesh(new THREE.BoxGeometry(c.w + 0.04, 0.05, c.d + 0.04), edgeMat);
    edge.position.set(c.x, c.h + 0.025, c.z);
    scene.add(edge);
  }
  return blockers;
}

export function buildEnemy(id: number, shadows: boolean): Enemy {
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x232b36, metalness: 0.75, roughness: 0.35, emissive: 0x000000 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x12181f, metalness: 0.7, roughness: 0.45 });
  const coreMat = new THREE.MeshStandardMaterial({ color: 0xff5a1f, emissive: 0xc2410c, emissiveIntensity: 2.2 });
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0xff2222, emissive: 0x991b1b, emissiveIntensity: 2 });

  const legGeo = new THREE.BoxGeometry(0.2, 0.75, 0.24);
  const legs: THREE.Group[] = [];
  for (const sx of [-0.16, 0.16]) {
    const hip = new THREE.Group();
    hip.position.set(sx, 0.76, 0);
    const leg = new THREE.Mesh(legGeo, darkMat);
    leg.position.y = -0.38;
    leg.castShadow = shadows;
    hip.add(leg);
    body.add(hip);
    legs.push(hip);
  }
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.72, 0.36), bodyMat);
  torso.position.y = 1.12;
  torso.castShadow = shadows;
  body.add(torso);
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 12), coreMat);
  core.position.set(0, 1.18, 0.2);
  body.add(core);
  const shoulderGeo = new THREE.BoxGeometry(0.24, 0.24, 0.3);
  for (const sx of [-0.44, 0.44]) {
    const sh = new THREE.Mesh(shoulderGeo, darkMat);
    sh.position.set(sx, 1.38, 0);
    body.add(sh);
  }
  const armGeo = new THREE.BoxGeometry(0.16, 0.55, 0.18);
  const armL = new THREE.Mesh(armGeo, darkMat);
  armL.position.set(-0.44, 1.0, 0.08);
  armL.rotation.x = -0.7;
  body.add(armL);
  const armR = new THREE.Mesh(armGeo, darkMat);
  armR.position.set(0.44, 1.0, 0.12);
  armR.rotation.x = -1.15;
  body.add(armR);
  const gun = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, 0.62), darkMat);
  gun.position.set(0.44, 1.22, 0.42);
  body.add(gun);
  const gunTip = new THREE.Mesh(
    new THREE.CylinderGeometry(0.035, 0.045, 0.12, 10),
    new THREE.MeshStandardMaterial({ color: 0xff5a1f, emissive: 0x9a3412, emissiveIntensity: 1.6 }),
  );
  gunTip.rotation.x = Math.PI / 2;
  gunTip.position.set(0.44, 1.22, 0.76);
  body.add(gunTip);
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.36, 0.36), bodyMat);
  head.position.y = 1.72;
  head.castShadow = shadows;
  body.add(head);
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.07, 0.03), eyeMat);
  visor.position.set(0, 1.76, 0.19);
  body.add(visor);

  const hitbox = new THREE.Mesh(
    new THREE.BoxGeometry(0.95, 1.95, 0.7),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  hitbox.position.y = 0.98;
  hitbox.userData.enemyId = id;
  group.add(hitbox);

  return {
    id, group, body, legL: legs[0], legR: legs[1], armL, hitbox, torsoMat: bodyMat, coreMat,
    hp: 100, alive: true, respawnAt: 0, deathAt: 0,
    shootCd: 1 + Math.random(), strafeDir: Math.random() < 0.5 ? -1 : 1,
    strafeTimer: 1 + Math.random() * 2, flashUntil: 0,
    speed: 2.3 + Math.random() * 0.7,
  };
}

export function buildViewmodel(): { group: THREE.Group; tip: THREE.Object3D; flash: THREE.Mesh; glowMat: THREE.MeshStandardMaterial } {
  const group = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: 0x161c24, metalness: 0.85, roughness: 0.32 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x0d1117, metalness: 0.8, roughness: 0.4 });
  const glow = new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x0891b2, emissiveIntensity: 2.2 });
  const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.13, 0.52), body);
  group.add(receiver);
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.034, 0.3, 14), body);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.02, -0.38);
  group.add(barrel);
  const tip = new THREE.Object3D();
  tip.position.set(0, 0.02, -0.55);
  group.add(tip);
  const emitter = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.028, 0.06, 12), glow);
  emitter.rotation.x = Math.PI / 2;
  emitter.position.copy(tip.position);
  group.add(emitter);
  const cell = new THREE.Mesh(new THREE.BoxGeometry(0.095, 0.05, 0.24), glow);
  cell.position.set(0, -0.01, -0.05);
  group.add(cell);
  const sight = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.07, 0.12), dark);
  sight.position.set(0, 0.1, -0.08);
  group.add(sight);
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.2, 0.09), dark);
  grip.position.set(0, -0.15, 0.12);
  grip.rotation.x = 0.3;
  group.add(grip);
  const flash = new THREE.Mesh(
    new THREE.SphereGeometry(0.055, 10, 8),
    new THREE.MeshBasicMaterial({ color: 0xa5f3fc, transparent: true, opacity: 0.95 }),
  );
  flash.position.copy(tip.position);
  flash.visible = false;
  group.add(flash);
  group.position.set(0.24, -0.22, -0.5);
  return { group, tip, flash, glowMat: glow };
}

export default function ArenaGame() {
  const setPage = useGameStore((s) => s.setPage);
  const recordMatch = useGameStore((s) => s.recordMatch);
  const containerRef = useRef<HTMLDivElement>(null);
  const [phase, setPhaseState] = useState<Phase>('ready');
  const [hud, setHud] = useState<Hud>({
    health: 100, ammo: 12, ammoMax: 12, weapon: 'PULSE RIFLE', reloading: false, indicators: [],
    score: 0, eliminations: 0, deaths: 0, timeLeft: MATCH_SECONDS, shield: false,
  });
  const [results, setResults] = useState<Results | null>(null);
  const [hitMark, setHitMark] = useState(0);
  const [feed, setFeed] = useState('');
  const [damageFlash, setDamageFlash] = useState(0);
  const [damageDir, setDamageDir] = useState<{ diff: number; at: number } | null>(null);
  const [isTouch] = useState(
    () => typeof window !== 'undefined' && (window.matchMedia?.('(pointer: coarse)').matches || 'ontouchstart' in window),
  );
  const [portrait, setPortrait] = useState(() => typeof window !== 'undefined' && window.innerHeight > window.innerWidth);
  const [joyKnob, setJoyKnob] = useState({ x: 0, y: 0 });
  const [sprintOn, setSprintOn] = useState(false);

  // Mutable engine state shared with DOM handlers.
  const engine = useRef<{
    phase: Phase;
    start: () => void;
    resume: () => void;
    pause: () => void;
    playAgain: () => void;
    setMove: (x: number, y: number) => void;
    aim: (dx: number, dy: number) => void;
    setFiring: (v: boolean) => void;
    reload: () => void;
    setSprint: (v: boolean) => void;
    switchWeapon: () => void;
  } | null>(null);

  const setPhase = useCallback((p: Phase) => {
    setPhaseState(p);
    if (engine.current) engine.current.phase = p;
  }, []);

  useEffect(() => {
    const onResize = () => setPortrait(window.innerHeight > window.innerWidth);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const store = useGameStore.getState();
    const quality = store.quality;
    const diff = DIFFICULTY[store.difficulty];
    const shadows = quality !== 'low';
    const audio = new GameAudio();
    const colliders = collidersFromCovers();

    const renderer = new THREE.WebGLRenderer({ antialias: quality !== 'low', powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality === 'low' ? 1.25 : quality === 'high' ? 2 : 1.6));
    renderer.shadowMap.enabled = shadows;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    container.appendChild(renderer.domElement);
    renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;';

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x07090c);
    scene.fog = new THREE.Fog(0x07090c, 16, 38);
    const camera = new THREE.PerspectiveCamera(75, 1, 0.05, 80);
    camera.rotation.order = 'YXZ';
    scene.add(camera);

    scene.add(new THREE.AmbientLight(0x8fb8cc, 0.55));
    const sun = new THREE.DirectionalLight(0xdbeafe, 1.5);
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

    const blockers = buildArena(scene, shadows);
    const enemies: ArenaEnemy[] = [];
    for (let i = 0; i < ENEMY_COUNT; i++) {
      const base = buildEnemy(i, shadows);
      scene.add(base.group);
      enemies.push({
        ...base, role: ROLES[i], state: 'seek',
        target: new THREE.Vector3(), waypoint: null, spotKey: '',
        peekSpot: new THREE.Vector3(), stateUntil: 0, burstLeft: 0,
        nextShotAt: 0, awareAt: 0, crouch: 0, walkPhase: Math.random() * 6,
        moving: false, flankAt: 0, retreated: false,
      });
    }
    const view = buildViewmodel();
    camera.add(view.group);
    function applyWeaponVisual() {
      view.glowMat.color.setHex(WEAPONS[weaponId].color);
      view.glowMat.emissive.setHex(WEAPONS[weaponId].color);
    }
    const muzzleLight = new THREE.PointLight(0x22d3ee, 0, 6);
    scene.add(muzzleLight);

    // Tracer + impact pools
    const tracerGeo = new THREE.CylinderGeometry(0.016, 0.016, 1, 6, 1, true);
    const tracers: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; until: number }[] = [];
    for (let i = 0; i < 28; i++) {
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
    const impacts: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; until: number }[] = [];
    const impactGeo = new THREE.SphereGeometry(0.09, 10, 8);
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

    // ---- match state ----
    const playerPos = new THREE.Vector3(0, 0, 11.5);
    let yaw = 0;
    let pitch = 0;
    let health = 100;
    let weaponId: WeaponId = store.weapon;
    const ammoByWeapon: Record<WeaponId, number> = { pulse: WEAPONS.pulse.mag, rapid: WEAPONS.rapid.mag };
    const weapon = () => WEAPONS[weaponId];
    const ammo = () => ammoByWeapon[weaponId];
    let reloadingUntil = 0;
    let reloadDur = WEAPONS.pulse.reload;
    applyWeaponVisual();
    let lastShotAt = -1;
    let firing = false;
    let sprintHeld = false;
    let score = 0;
    let eliminations = 0;
    let deaths = 0;
    let shots = 0;
    let hits = 0;
    let timeLeft = MATCH_SECONDS;
    let invulnUntil = 0;
    let deadUntil = 0;
    let recoil = 0;
    let bobPhase = 0;
    let recorded = false;
    let feedTimer = 0;
    const keys = new Set<string>();
    const joy = { x: 0, y: 0 };
    const clock = new THREE.Clock();
    let elapsed = 0;
    let hudTimer = 0;
    let disposed = false;

    const takenSpots = new Map<string, number>();
    function releaseSpot(e: ArenaEnemy) {
      if (e.spotKey && takenSpots.get(e.spotKey) === e.id) takenSpots.delete(e.spotKey);
      e.spotKey = '';
    }
    /** Claim a shielded spot beside a cover block (player cannot see it). */
    function claimSpot(e: ArenaEnemy, preferFarAngle = false): boolean {
      let best: { key: string; spot: THREE.Vector3; peek: THREE.Vector3; cost: number } | null = null;
      COVERS.forEach((c, ci) => {
        const sides: { spot: THREE.Vector3; peek: THREE.Vector3 }[] = [
          { spot: new THREE.Vector3(c.x - c.w / 2 - 0.8, 0, c.z), peek: new THREE.Vector3(c.x - c.w / 2 - 0.8, 0, c.z + c.d / 2 + 0.9) },
          { spot: new THREE.Vector3(c.x + c.w / 2 + 0.8, 0, c.z), peek: new THREE.Vector3(c.x + c.w / 2 + 0.8, 0, c.z - c.d / 2 - 0.9) },
          { spot: new THREE.Vector3(c.x, 0, c.z - c.d / 2 - 0.8), peek: new THREE.Vector3(c.x + c.w / 2 + 0.9, 0, c.z - c.d / 2 - 0.8) },
          { spot: new THREE.Vector3(c.x, 0, c.z + c.d / 2 + 0.8), peek: new THREE.Vector3(c.x - c.w / 2 - 0.9, 0, c.z + c.d / 2 + 0.8) },
        ];
        sides.forEach((sd, si) => {
          const key = `${ci}:${si}`;
          if (takenSpots.has(key) && takenSpots.get(key) !== e.id) return;
          if (Math.abs(sd.spot.x) > ARENA_HALF - 0.8 || Math.abs(sd.spot.z) > ARENA_HALF - 0.8) return;
          // spot must actually be shielded from the player by this block
          if (hasLineOfSight(sd.spot, playerPos, [colliders[ci]])) return;
          let cost = sd.spot.distanceTo(e.group.position) + Math.random() * 0.8;
          if (preferFarAngle) {
            const a1 = Math.atan2(e.group.position.x - playerPos.x, e.group.position.z - playerPos.z);
            const a2 = Math.atan2(sd.spot.x - playerPos.x, sd.spot.z - playerPos.z);
            cost -= Math.abs(angleDiff(a2, a1)) * 4;
          }
          if (!best || cost < best.cost) best = { key, spot: sd.spot, peek: sd.peek, cost };
        });
      });
      if (!best) return false;
      const chosen = best as { key: string; spot: THREE.Vector3; peek: THREE.Vector3 };
      releaseSpot(e);
      e.spotKey = chosen.key;
      takenSpots.set(chosen.key, e.id);
      e.target.copy(chosen.spot);
      e.peekSpot.copy(chosen.peek);
      return true;
    }

    function placeEnemy(e: ArenaEnemy, initial = false) {
      const sorted = [...ENEMY_SPAWNS].sort((a, b) => {
        const da = (a[0] - playerPos.x) ** 2 + (a[1] - playerPos.z) ** 2;
        const db = (b[0] - playerPos.x) ** 2 + (b[1] - playerPos.z) ** 2;
        return db - da;
      });
      const pick = initial
        ? ENEMY_SPAWNS[e.id % ENEMY_SPAWNS.length]
        : sorted[Math.floor(Math.random() * Math.min(4, sorted.length))];
      e.group.position.set(pick[0], 0, pick[1]);
      e.group.rotation.set(0, Math.atan2(playerPos.x - pick[0], playerPos.z - pick[1]), 0);
      e.body.rotation.set(0, 0, 0);
      e.body.position.y = 0;
      e.body.scale.set(1, 1, 1);
      e.hp = 100;
      e.alive = true;
      e.retreated = false;
      e.crouch = 0;
      e.state = 'seek';
      e.waypoint = null;
      e.awareAt = elapsed + diff.reaction + 0.7;
      e.flankAt = elapsed + 8 + Math.random() * 6;
      e.group.visible = true;
      releaseSpot(e);
      if (!claimSpot(e)) {
        e.target.set(pick[0] * 0.6, 0, pick[1] * 0.6);
        e.peekSpot.copy(e.target);
      }
      if (!initial) {
        const a = Math.atan2(pick[0] - playerPos.x, pick[1] - playerPos.z);
        audio.warning(panFor(a, yaw));
      }
    }

    function resetMatch() {
      playerPos.set(0, 0, 11.5);
      yaw = 0; pitch = 0;
      health = 100; ammoByWeapon.pulse = WEAPONS.pulse.mag; ammoByWeapon.rapid = WEAPONS.rapid.mag; reloadingUntil = 0;
      takenSpots.clear();
      score = 0; eliminations = 0; deaths = 0; shots = 0; hits = 0;
      timeLeft = MATCH_SECONDS;
      invulnUntil = elapsed + 1.5;
      deadUntil = 0;
      recorded = false;
      firing = false;
      keys.clear();
      joy.x = 0; joy.y = 0;
      enemies.forEach((e) => placeEnemy(e, true));
      setResults(null);
      setFeed('');
      pushHud(true);
    }

    function pushHud(force = false) {
      void force;
      const indicators: { diff: number }[] = [];
      for (const e of enemies) {
        if (!e.alive) continue;
        const a = Math.atan2(e.group.position.x - playerPos.x, e.group.position.z - playerPos.z);
        const d = angleDiff(a, yaw + Math.PI);
        if (Math.abs(d) > 0.65) indicators.push({ diff: d });
      }
      setHud({
        health: Math.max(0, Math.ceil(health)),
        ammo: ammo(),
        ammoMax: weapon().mag,
        weapon: weapon().label,
        indicators,
        reloading: elapsed < reloadingUntil,
        score, eliminations, deaths,
        timeLeft: Math.max(0, Math.ceil(timeLeft)),
        shield: elapsed < invulnUntil || elapsed < deadUntil,
      });
    }

    function showFeed(text: string) {
      setFeed(text);
      window.clearTimeout(feedTimer);
      feedTimer = window.setTimeout(() => setFeed(''), 1600);
    }

    function endMatch(win: boolean) {
      if (engine.current?.phase === 'ended') return;
      setPhase('ended');
      firing = false;
      if (document.pointerLockElement) document.exitPointerLock();
      const xp = Math.round(score / 10) + (win ? 50 : 0);
      const accuracy = shots > 0 ? Math.round((hits / shots) * 100) : 0;
      setResults({ win, score, eliminations, deaths, accuracy, xp });
      if (!recorded) {
        recorded = true;
        recordMatch({ eliminations, shots, hits, xp, won: win });
      }
      audio.end(win);
      pushHud(true);
    }

    function damagePlayer(amount: number, fromAngle = yaw + Math.PI) {
      if (elapsed < invulnUntil || elapsed < deadUntil) return;
      health -= amount;
      setDamageFlash(Date.now());
      setDamageDir({ diff: angleDiff(fromAngle, yaw + Math.PI), at: Date.now() });
      audio.hurt();
      if (health <= 0) {
        health = 0;
        deaths++;
        deadUntil = elapsed + 2;
        showFeed('ELIMINATED — RESPAWNING');
        pushHud(true);
      }
    }

    function startReload() {
      if (ammo() === weapon().mag || elapsed < reloadingUntil || engine.current?.phase !== 'playing') return;
      reloadDur = weapon().reload;
      reloadingUntil = elapsed + reloadDur;
      audio.reload();
      pushHud(true);
    }

    const raycaster = new THREE.Raycaster();
    raycaster.far = 60;

    function shoot() {
      const w = weapon();
      if (elapsed - lastShotAt < w.interval || elapsed < deadUntil) return;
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
      raycaster.set(camera.position, tmpB);
      const targets: THREE.Object3D[] = [...blockers];
      for (const e of enemies) if (e.alive) targets.push(e.hitbox);
      const found = raycaster.intersectObjects(targets, false);
      const hitPoint = found.length > 0
        ? found[0].point.clone()
        : camera.position.clone().addScaledVector(tmpB, 40);
      spawnTracer(tmpA.clone(), hitPoint, w.tracer, elapsed);
      spawnImpact(hitPoint, w.tracer, elapsed);

      if (found.length > 0 && found[0].object.userData.enemyId !== undefined) {
        const e = enemies[found[0].object.userData.enemyId as number];
        if (e.alive) {
          hits++;
          e.hp -= w.damage;
          e.flashUntil = elapsed + 0.12;
          score += 10;
          setHitMark(Date.now());
          audio.hit();
          if (e.hp <= 0) {
            e.alive = false;
            e.deathAt = elapsed;
            e.respawnAt = elapsed + 3.5;
            releaseSpot(e);
            eliminations++;
            score += 100;
            showFeed('ELIMINATION +100');
            audio.elimination();
            spawnImpact(hitPoint, 0xff8a3d, elapsed);
          }
          if (e.alive && e.hp <= 30 && !e.retreated) {
            e.retreated = true;
            e.state = 'retreat';
            e.waypoint = null;
            releaseSpot(e);
            const far = [...ENEMY_SPAWNS].sort((a, b) =>
              ((b[0] - playerPos.x) ** 2 + (b[1] - playerPos.z) ** 2) -
              ((a[0] - playerPos.x) ** 2 + (a[1] - playerPos.z) ** 2))[0];
            e.target.set(far[0], 0, far[1]);
            showFeed('ENEMY RETREATING');
          }
          if (score >= WIN_SCORE) {
            pushHud(true);
            endMatch(true);
            return;
          }
        }
      }
      if (ammo() === 0) startReload();
      pushHud(true);
    }

    function enemyShoot(e: ArenaEnemy, dist: number, playerMoving: boolean) {
      const from = new THREE.Vector3();
      e.group.localToWorld(from.set(0.44, 1.22, 0.8));
      const target = new THREE.Vector3(playerPos.x, EYE - 0.25, playerPos.z);
      let chance = (0.5 - dist * 0.012 - (playerMoving ? 0.14 : 0) - (sprintHeld ? 0.06 : 0)) * diff.accuracy;
      if (e.role === 'suppressor') chance *= 0.55;
      chance = Math.max(0.1, Math.min(0.55, chance));
      const willHit = Math.random() < chance;
      if (!willHit) {
        const spread = e.role === 'suppressor' ? 2.3 : 1.6;
        target.x += (Math.random() - 0.5) * spread;
        target.y += (Math.random() - 0.5) * 1.1;
        target.z += (Math.random() - 0.5) * spread;
      }
      spawnTracer(from, target, 0xff7a2f, elapsed);
      spawnImpact(target, 0xff8a3d, elapsed);
      const fromAngle = Math.atan2(e.group.position.x - playerPos.x, e.group.position.z - playerPos.z);
      audio.enemyShoot(panFor(fromAngle, yaw));
      if (willHit) damagePlayer(diff.enemyDamage + Math.floor(Math.random() * 3), fromAngle);
    }

    // ---- input ----
    const sensitivityScale = () => useGameStore.getState().sensitivity / 50;

    function onKeyDown(ev: KeyboardEvent) {
      keys.add(ev.code);
      if (ev.code === 'KeyR') startReload();
      if (ev.code === 'KeyQ') engine.current?.switchWeapon();
      if (ev.code === 'Space') { firing = true; ev.preventDefault(); }
    }
    function onKeyUp(ev: KeyboardEvent) {
      keys.delete(ev.code);
      if (ev.code === 'Space') firing = false;
    }
    function onMouseMove(ev: MouseEvent) {
      if (document.pointerLockElement !== renderer.domElement) return;
      if (engine.current?.phase !== 'playing') return;
      yaw -= ev.movementX * 0.0021 * sensitivityScale();
      pitch -= ev.movementY * 0.0021 * sensitivityScale();
      pitch = Math.max(-1.35, Math.min(1.35, pitch));
    }
    function onMouseDown(ev: MouseEvent) {
      if (ev.button !== 0) return;
      if (document.pointerLockElement === renderer.domElement) {
        firing = true;
      } else if (!isTouch && engine.current?.phase === 'playing') {
        // Pointer lock can fail right after Esc/end; a click re-locks.
        renderer.domElement.requestPointerLock();
      }
    }
    function onMouseUp(ev: MouseEvent) {
      if (ev.button === 0) firing = false;
    }
    function onPointerLockChange() {
      if (!document.pointerLockElement && engine.current?.phase === 'playing' && !isTouch) {
        setPhase('paused');
        firing = false;
        keys.clear();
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
    container.addEventListener('contextmenu', onContextMenu);
    onResize();

    function lockPointer() {
      if (!isTouch && document.pointerLockElement !== renderer.domElement) {
        renderer.domElement.requestPointerLock();
      }
    }

    engine.current = {
      phase: 'ready',
      start: () => {
        audio.init();
        resetMatch();
        setPhase('playing');
        lockPointer();
        audio.start();
      },
      resume: () => {
        audio.init();
        setPhase('playing');
        lockPointer();
      },
      pause: () => {
        if (engine.current?.phase === 'playing') {
          setPhase('paused');
          firing = false;
          if (document.pointerLockElement) document.exitPointerLock();
        }
      },
      playAgain: () => {
        audio.init();
        resetMatch();
        setPhase('playing');
        lockPointer();
        audio.start();
      },
      setMove: (x, y) => { joy.x = x; joy.y = y; },
      aim: (dx, dy) => {
        if (engine.current?.phase !== 'playing') return;
        yaw -= dx * 0.0042 * sensitivityScale();
        pitch -= dy * 0.0042 * sensitivityScale();
        pitch = Math.max(-1.35, Math.min(1.35, pitch));
      },
      setFiring: (v) => { firing = v; },
      reload: () => startReload(),
      setSprint: (v) => { sprintHeld = v; },
      switchWeapon: () => {
        if (engine.current?.phase !== 'playing') return;
        weaponId = weaponId === 'pulse' ? 'rapid' : 'pulse';
        useGameStore.getState().setWeapon(weaponId);
        reloadingUntil = 0;
        applyWeaponVisual();
        showFeed(weapon().label);
        audio.place();
        pushHud(true);
      },
    };
    resetMatch();
    setPhase('ready');

    // ---- main loop ----
    let raf = 0;
    const moveDir = new THREE.Vector3();
    function frame() {
      if (disposed) return;
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, clock.getDelta());
      const phaseNow = engine.current?.phase ?? 'ready';
      if (phaseNow === 'playing') {
        elapsed += dt;
        timeLeft -= dt;
        if (timeLeft <= 0) {
          timeLeft = 0;
          pushHud(true);
          endMatch(score >= WIN_SCORE);
        }

        // respawn player
        if (deadUntil > 0 && elapsed >= deadUntil) {
          deadUntil = 0;
          health = 100;
          ammoByWeapon[weaponId] = weapon().mag;
          playerPos.set(0, 0, 11.5);
          yaw = 0; pitch = 0;
          invulnUntil = elapsed + 2;
          pushHud(true);
        }

        // movement
        let ix = joy.x;
        let iz = joy.y;
        if (keys.has('KeyA') || keys.has('ArrowLeft')) ix -= 1;
        if (keys.has('KeyD') || keys.has('ArrowRight')) ix += 1;
        if (keys.has('KeyW') || keys.has('ArrowUp')) iz -= 1;
        if (keys.has('KeyS') || keys.has('ArrowDown')) iz += 1;
        const sprint = sprintHeld || keys.has('ShiftLeft') || keys.has('ShiftRight');
        const speed = sprint ? 7.2 : 4.8;
        const len = Math.hypot(ix, iz);
        const moving = len > 0.08 && elapsed >= deadUntil;
        if (moving) {
          const nx = ix / Math.max(1, len);
          const nz = iz / Math.max(1, len);
          // explicit camera basis: input iz=-1 means forward
          const fwdX = -Math.sin(yaw);
          const fwdZ = -Math.cos(yaw);
          const rightX = Math.cos(yaw);
          const rightZ = -Math.sin(yaw);
          moveDir.set(
            rightX * nx + fwdX * -nz,
            0,
            rightZ * nx + fwdZ * -nz,
          );
          playerPos.addScaledVector(moveDir, speed * dt);
          pushOut(playerPos, PLAYER_RADIUS, colliders);
          bobPhase += dt * (sprint ? 11 : 8);
        }

        if (firing) shoot();
        if (reloadingUntil > 0 && elapsed >= reloadingUntil) {
          reloadingUntil = 0;
          ammoByWeapon[weaponId] = weapon().mag;
          pushHud(true);
        }
        if (elapsed - lastShotAt > 0.06) view.flash.visible = false;
        muzzleLight.intensity = Math.max(0, muzzleLight.intensity - dt * 220);
        recoil = Math.max(0, recoil - dt * 7);

        // enemies — tactical FSM: seek cover, peek, burst, flank, retreat
        for (const e of enemies) {
          if (!e.alive) {
            const t = Math.min(1, (elapsed - e.deathAt) / 0.55);
            e.group.rotation.x = -t * (Math.PI / 2) * 0.92;
            e.group.position.y = -t * 0.25;
            if (elapsed >= e.respawnAt) {
              e.group.rotation.x = 0;
              e.group.position.y = 0;
              placeEnemy(e);
            }
            continue;
          }
          const ep = e.group.position;
          const dx = playerPos.x - ep.x;
          const dz = playerPos.z - ep.z;
          const dist = Math.hypot(dx, dz);
          const los = hasLineOfSight(ep, playerPos, colliders);
          const speed = diff.enemySpeed * (e.state === 'flank' ? 1.25 : e.state === 'retreat' ? 1.15 : 1);
          let crouchTarget = 0;

          const moveTo = (target: THREE.Vector3, sp: number): boolean => {
            tmpA.set(target.x - ep.x, 0, target.z - ep.z);
            const d = tmpA.length();
            if (d < 0.25) { e.moving = false; return true; }
            tmpA.normalize();
            for (const other of enemies) {
              if (other === e || !other.alive) continue;
              tmpB.set(ep.x - other.group.position.x, 0, ep.z - other.group.position.z);
              const sd = tmpB.length();
              if (sd > 0.01 && sd < 1.5) tmpA.addScaledVector(tmpB.normalize(), 0.7);
            }
            tmpA.normalize();
            ep.x += tmpA.x * Math.min(d, sp * dt);
            ep.z += tmpA.z * Math.min(d, sp * dt);
            pushOut(ep, 0.45, colliders);
            e.moving = true;
            e.walkPhase += dt * sp * 3.4;
            return d < 0.4;
          };
          const enterCover = () => {
            e.state = 'cover';
            const base = e.role === 'defender' ? 1.7 : 1.25;
            e.stateUntil = elapsed + (base + Math.random() * 1.3) * (diff.reaction / 0.6) + (e.retreated ? 1.2 : 0);
          };

          switch (e.state) {
            case 'seek': {
              if (moveTo(e.target, speed)) enterCover();
              break;
            }
            case 'flank': {
              const dest = e.waypoint ?? e.target;
              if (moveTo(dest, speed)) {
                if (e.waypoint) e.waypoint = null;
                else enterCover();
              }
              break;
            }
            case 'retreat': {
              if (moveTo(e.target, speed)) {
                if (claimSpot(e)) e.state = 'seek';
                else enterCover();
              }
              break;
            }
            case 'cover': {
              crouchTarget = e.spotKey ? 1 : 0.35;
              e.moving = false;
              if (e.role === 'flanker' && elapsed >= e.flankAt) {
                e.flankAt = elapsed + 9 + Math.random() * 6;
                const oldA = Math.atan2(ep.x - playerPos.x, ep.z - playerPos.z);
                if (claimSpot(e, true)) {
                  const newA = Math.atan2(e.target.x - playerPos.x, e.target.z - playerPos.z);
                  if (Math.abs(angleDiff(newA, oldA)) > 0.45) {
                    const mid = oldA + angleDiff(newA, oldA) / 2;
                    e.waypoint = new THREE.Vector3(
                      playerPos.x + Math.sin(mid) * 11, 0,
                      playerPos.z + Math.cos(mid) * 11,
                    );
                    e.state = 'flank';
                    showFeed('ENEMY FLANKING');
                    audio.warning(panFor(oldA, yaw));
                    const sup = enemies.find((o) => o.alive && o.role === 'suppressor' && o.state === 'cover');
                    if (sup) {
                      sup.state = 'peek';
                      sup.stateUntil = elapsed + diff.reaction * 0.7;
                      sup.burstLeft = diff.burst + 3;
                    }
                    break;
                  }
                }
              }
              if (elapsed >= e.stateUntil && elapsed >= e.awareAt && elapsed >= deadUntil) {
                e.state = 'peek';
                e.stateUntil = elapsed + diff.reaction;
                e.burstLeft = diff.burst + (e.role === 'suppressor' ? 3 : 0);
              }
              break;
            }
            case 'peek': {
              crouchTarget = 0.25;
              moveTo(e.peekSpot, speed * 1.5);
              if (elapsed >= e.stateUntil) {
                e.state = 'burst';
                e.nextShotAt = elapsed;
              }
              break;
            }
            case 'burst': {
              crouchTarget = 0.25;
              e.moving = false;
              if (elapsed >= e.nextShotAt && e.burstLeft > 0) {
                if (los && dist < 24 && elapsed >= deadUntil) enemyShoot(e, dist, moving);
                e.burstLeft--;
                e.nextShotAt = elapsed + (e.role === 'suppressor' ? 0.17 : 0.24);
              }
              if (e.burstLeft <= 0) e.state = 'return';
              break;
            }
            case 'return': {
              crouchTarget = 0.7;
              if (moveTo(e.target, speed * 1.4)) enterCover();
              break;
            }
          }

          // pose: crouch, walk swing, flinch
          e.crouch += (crouchTarget - e.crouch) * Math.min(1, dt * 6);
          e.body.position.y = -0.34 * e.crouch + (e.moving ? Math.abs(Math.sin(e.walkPhase)) * 0.045 : 0);
          e.body.scale.y = 1 - 0.15 * e.crouch;
          e.hitbox.position.y = 0.98 - 0.3 * e.crouch;
          e.hitbox.scale.y = 1 - 0.24 * e.crouch;
          const flinch = elapsed < e.flashUntil ? -0.13 : 0;
          e.body.rotation.x += (flinch - e.body.rotation.x) * Math.min(1, dt * 14);
          const swing = e.moving ? Math.sin(e.walkPhase) * 0.62 : 0;
          e.legL.rotation.x += (swing - e.legL.rotation.x) * Math.min(1, dt * 12);
          e.legR.rotation.x += (-swing - e.legR.rotation.x) * Math.min(1, dt * 12);
          e.armL.rotation.x = -0.7 + (e.moving ? Math.sin(e.walkPhase) * 0.4 : 0);
          const fighting = e.state === 'cover' || e.state === 'peek' || e.state === 'burst';
          const targetYaw = fighting
            ? Math.atan2(dx, dz)
            : Math.atan2(e.target.x - ep.x, e.target.z - ep.z);
          e.group.rotation.y += angleDiff(targetYaw, e.group.rotation.y) * Math.min(1, dt * 6);
          const flashing = elapsed < e.flashUntil;
          e.torsoMat.emissive.setHex(flashing ? 0x7f1d1d : 0x000000);
          e.coreMat.emissiveIntensity = flashing ? 4 : 2.2;
        }

        hudTimer -= dt;
        if (hudTimer <= 0) {
          hudTimer = 0.12;
          pushHud();
        }
      }

      // camera + viewmodel (also in ready/paused for a live backdrop)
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
      view.group.position.set(
        0.24 + swayX,
        -0.22 + swayY - reloadDip * 0.09,
        -0.5 + recoil * 0.07,
      );
      view.group.rotation.set(recoil * 0.16 - reloadDip * 0.7, 0, 0);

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
      cancelAnimationFrame(raf);
      window.clearTimeout(feedTimer);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      container.removeEventListener('contextmenu', onContextMenu);
      if (document.pointerLockElement) document.exitPointerLock();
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
      engine.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    engine.current?.setMove(dx, dy);
  }

  const timeText = `${Math.floor(hud.timeLeft / 60)}:${String(hud.timeLeft % 60).padStart(2, '0')}`;
  const lowHealth = hud.health <= 30 && phase === 'playing';

  return (
    <div className="fixed inset-0 overflow-hidden bg-arena-bg text-arena-text select-none" style={{ touchAction: 'none' }}>
      <div ref={containerRef} className="absolute inset-0" />

      {/* touch aim layer */}
      {isTouch && phase === 'playing' && (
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
            engine.current?.aim(ev.clientX - a.x, ev.clientY - a.y);
            a.x = ev.clientX;
            a.y = ev.clientY;
          }}
          onPointerUp={(ev) => {
            if (aimPointer.current?.id === ev.pointerId) aimPointer.current = null;
          }}
          onPointerCancel={() => { aimPointer.current = null; }}
        />
      )}

      {/* damage vignette */}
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
      {damageDir && phase === 'playing' && (
        <div key={damageDir.at} className="pointer-events-none absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2">
          <svg
            width="190" height="190" viewBox="0 0 100 100" aria-hidden="true"
            style={{
              transform: `rotate(${(-damageDir.diff * 180) / Math.PI}deg)`,
              animation: 'damagefade 0.8s ease-out both',
            }}
          >
            <path d="M 28 12 A 42 42 0 0 1 72 12" fill="none" stroke="#ef4444" strokeWidth="5" strokeLinecap="round" />
          </svg>
        </div>
      )}
      {phase === 'playing' && hud.indicators.map((ind, i) => (
        <div
          key={i}
          className="pointer-events-none absolute top-1/2 z-20 -translate-y-1/2"
          style={ind.diff < 0 ? { right: 6 } : { left: 6 }}
          aria-hidden="true"
        >
          <span
            className="block text-2xl font-black text-arena-warn"
            style={{ transform: ind.diff < 0 ? 'none' : 'scaleX(-1)' }}
          >
            ▶
          </span>
        </div>
      ))}

      {/* HUD */}
      {(phase === 'playing' || phase === 'paused') && (
        <>
          <div
            className="pointer-events-none absolute inset-x-0 top-0 z-30 flex items-start justify-between px-4"
            style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
          >
            <div className="border border-arena-line bg-black/55 px-3 py-2">
              <p className="text-[9px] font-bold tracking-mega text-arena-muted">SCORE / {WIN_SCORE}</p>
              <p className="text-xl font-black leading-none text-arena-cyan">{hud.score}</p>
              <p className="mt-1 text-[10px] font-semibold text-arena-muted">
                ELIMS {hud.eliminations} · DEATHS {hud.deaths}
              </p>
            </div>
            <div className="border border-arena-line bg-black/55 px-4 py-2 text-center">
              <p className={`text-2xl font-black leading-none ${hud.timeLeft <= 30 ? 'text-arena-warn' : ''}`}>{timeText}</p>
              <p className="mt-1 text-[9px] font-bold tracking-mega text-arena-muted">REACH {WIN_SCORE} TO WIN</p>
            </div>
            <button
              type="button"
              aria-label="Pause"
              onClick={() => engine.current?.pause()}
              className="pointer-events-auto grid h-11 w-11 place-items-center border border-arena-line bg-black/55 text-lg font-black"
            >
              ❚❚
            </button>
          </div>

          {portrait && isTouch && phase === 'playing' && (
            <p className="pointer-events-none absolute inset-x-0 top-24 z-30 text-center text-[10px] font-bold tracking-mega text-arena-cyan">
              ROTATE PHONE FOR BEST VIEW
            </p>
          )}

          {/* crosshair */}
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
          {feed && (
            <p className="pointer-events-none absolute inset-x-0 top-[58%] z-30 text-center text-sm font-black tracking-[0.25em] text-arena-warn">
              {feed}
            </p>
          )}
          {hud.shield && (
            <p className="pointer-events-none absolute inset-x-0 top-[64%] z-30 text-center text-[10px] font-bold tracking-mega text-arena-cyan">
              SHIELD ACTIVE
            </p>
          )}

          {/* health + ammo */}
          <div
            className="pointer-events-none absolute bottom-0 left-0 z-30 px-4"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))', marginBottom: isTouch ? '7.5rem' : 0 }}
          >
            <p className="text-[9px] font-bold tracking-mega text-arena-muted">
              HEALTH {lowHealth ? '— LOW' : ''}
            </p>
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
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))', marginBottom: isTouch ? '7.5rem' : 0 }}
          >
            <p className="text-[9px] font-bold tracking-mega text-arena-muted">
              {hud.reloading ? 'RELOADING…' : hud.weapon}
            </p>
            <p className={`text-3xl font-black leading-none ${hud.ammo <= 3 ? 'text-arena-warn' : ''}`}>
              {hud.ammo}<span className="text-base text-arena-muted"> / {hud.ammoMax}</span>
            </p>
          </div>
        </>
      )}

      {/* mobile controls */}
      {isTouch && phase === 'playing' && (
        <>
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
              engine.current?.setMove(0, 0);
            }}
            onPointerCancel={() => {
              joyPointer.current = null;
              setJoyKnob({ x: 0, y: 0 });
              engine.current?.setMove(0, 0);
            }}
          >
            <div
              className="absolute left-1/2 top-1/2 h-14 w-14 rounded-full border border-arena-cyan/70 bg-arena-cyan/20"
              style={{ transform: `translate(calc(-50% + ${joyKnob.x}px), calc(-50% + ${joyKnob.y}px))` }}
            />
          </div>
          <div
            className="absolute bottom-6 right-5 z-40 flex items-end gap-3"
            style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
          >
            <div className="flex flex-col gap-3">
              <button
                type="button"
                aria-label="Switch weapon"
                className="grid h-14 w-14 place-items-center rounded-full border border-arena-line bg-black/55 text-[9px] font-black tracking-wider"
                onPointerDown={(ev) => { ev.preventDefault(); engine.current?.switchWeapon(); }}
              >
                WEAPON
              </button>
              <button
                type="button"
                aria-label="Reload"
                className="grid h-14 w-14 place-items-center rounded-full border border-arena-line bg-black/55 text-[10px] font-black tracking-wider"
                onPointerDown={(ev) => { ev.preventDefault(); engine.current?.reload(); }}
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
                  engine.current?.setSprint(next);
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
                engine.current?.setFiring(true);
              }}
              onPointerUp={() => engine.current?.setFiring(false)}
              onPointerCancel={() => engine.current?.setFiring(false)}
              onContextMenu={(ev) => ev.preventDefault()}
            >
              FIRE
            </button>
          </div>
        </>
      )}

      {/* overlays */}
      {phase === 'ready' && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-black/60 px-5">
          <div className="w-full max-w-md border border-arena-line bg-arena-panel/95 p-6 text-center">
            <p className="text-[10px] font-bold tracking-mega text-arena-cyan">NORMAL MODE · AI ARENA</p>
            <h1 className="mt-2 text-3xl font-black tracking-wide">LASER ARENA</h1>
            <p className="mt-3 text-sm leading-relaxed text-arena-muted">
              Reach <span className="font-bold text-arena-text">{WIN_SCORE} points</span> in 3:00 to win.
              Hit +10 · Elimination +100. Five AI opponents are hunting you.
            </p>
            <p className="mt-3 text-xs leading-relaxed text-arena-muted">
              {isTouch
                ? 'Left joystick to move · drag right side to aim · hold FIRE to shoot.'
                : 'WASD to move · mouse to aim · click to shoot · Shift sprint · R reload · Q weapon · Esc pause.'}
            </p>
            {portrait && isTouch && (
              <p className="mt-2 text-[11px] font-bold tracking-wider text-arena-cyan">
                ROTATE YOUR PHONE SIDEWAYS FOR THE BEST VIEW
              </p>
            )}
            <button
              type="button"
              onClick={() => engine.current?.start()}
              className="clip-tag mt-6 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black"
            >
              {isTouch ? 'TAP TO START' : 'CLICK TO START'}
            </button>
            <button
              type="button"
              onClick={() => setPage('play')}
              className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
            >
              BACK
            </button>
          </div>
        </div>
      )}

      {phase === 'paused' && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-black/65 px-5">
          <div className="w-full max-w-sm border border-arena-line bg-arena-panel/95 p-6 text-center">
            <h2 className="text-2xl font-black tracking-wide">PAUSED</h2>
            <p className="mt-2 text-sm text-arena-muted">
              Score {hud.score} · {timeText} left
            </p>
            <button
              type="button"
              onClick={() => engine.current?.resume()}
              className="clip-tag mt-6 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black"
            >
              RESUME
            </button>
            <button
              type="button"
              onClick={() => setPage('home')}
              className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
            >
              QUIT TO LOBBY
            </button>
          </div>
        </div>
      )}

      {phase === 'ended' && results && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-black/65 px-5">
          <div className="w-full max-w-md border border-arena-line bg-arena-panel/95 p-6 text-center">
            <p className={`text-[10px] font-bold tracking-mega ${results.win ? 'text-arena-cyan' : 'text-arena-warn'}`}>
              {results.win ? `TARGET REACHED — ${WIN_SCORE} POINTS` : `TIME UP — ${WIN_SCORE} NOT REACHED`}
            </p>
            <h2 className="mt-2 text-4xl font-black tracking-wide">{results.win ? 'VICTORY' : 'DEFEAT'}</h2>
            <div className="mt-5 grid grid-cols-2 gap-px border border-arena-line bg-arena-line text-left">
              {[
                ['SCORE', String(results.score)],
                ['ELIMINATIONS', String(results.eliminations)],
                ['DEATHS', String(results.deaths)],
                ['ACCURACY', `${results.accuracy}%`],
                ['XP EARNED', `+${results.xp}`],
                ['RESULT', results.win ? 'WIN' : 'LOSS'],
              ].map(([label, value]) => (
                <div key={label} className="bg-arena-panel p-3">
                  <p className="text-[9px] font-bold tracking-mega text-arena-muted">{label}</p>
                  <p className="mt-0.5 text-lg font-extrabold">{value}</p>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => engine.current?.playAgain()}
              className="clip-tag mt-6 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black"
            >
              PLAY AGAIN
            </button>
            <button
              type="button"
              onClick={() => setPage('home')}
              className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
            >
              LOBBY
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
