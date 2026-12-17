import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { useGameStore, type WeaponId } from '../stores/useGameStore';
import { GameAudio } from './audio';
import { buildEnemy, buildViewmodel, type Enemy } from './ArenaGame';
import { DIFFICULTY, ROLES, WEAPONS, angleDiff, panFor, type EnemyRole } from './tactical';

/**
 * SINGLE MODE — camera-based tactical play. The player stays in place; the
 * rear camera is the background. This is honest camera play, NOT WebXR
 * surface tracking: the phone cannot scan the room, so the player confirms
 * VIRTUAL cover barriers and entry points during setup, and enemies use
 * those. No plane detection, depth occlusion or anchors are claimed.
 */

const MATCH_SECONDS = 180;
const WIN_SCORE = 1000;
const MAX_COVERS = 3;
const MAX_ENTRIES = 2;
const POOL = 5;

type Phase = 'ready' | 'starting' | 'setup' | 'playing' | 'paused' | 'ended' | 'denied';
type EnemyState = 'enter' | 'seek' | 'cover' | 'peek' | 'burst' | 'return' | 'flank' | 'retreat';

interface Hud {
  health: number;
  ammo: number;
  ammoMax: number;
  weapon: string;
  reloading: boolean;
  score: number;
  eliminations: number;
  deaths: number;
  timeLeft: number;
  shield: boolean;
  enemiesNear: number;
  droneWarn: boolean;
  indicators: { diff: number; drone: boolean }[];
}

interface Results {
  win: boolean;
  score: number;
  eliminations: number;
  deaths: number;
  accuracy: number;
  xp: number;
}

interface Cover {
  mesh: THREE.Mesh;
  angle: number;
  radius: number;
  center: THREE.Vector3;
  /** Behind-cover spots (left/right) and peek spots, world XZ. */
  spots: [THREE.Vector3, THREE.Vector3];
  peeks: [THREE.Vector3, THREE.Vector3];
  taken: [number, number]; // enemy id or -1
}

interface CamEnemy extends Enemy {
  role: EnemyRole;
  state: EnemyState;
  target: THREE.Vector3;
  waypoint: THREE.Vector3 | null;
  coverIdx: number;
  side: 0 | 1;
  stateUntil: number;
  burstLeft: number;
  nextShotAt: number;
  awareAt: number;
  crouch: number;
  walkPhase: number;
  moving: boolean;
  flankAt: number;
  retreated: boolean;
  stepAt: number;
}

interface Drone {
  group: THREE.Group;
  hitbox: THREE.Mesh;
  eyeMat: THREE.MeshStandardMaterial;
  chargeGlow: THREE.Mesh;
  rotors: THREE.Mesh[];
  active: boolean;
  hp: number;
  state: 'enter' | 'hover' | 'charge' | 'burst' | 'reposition' | 'exit';
  angle: number;
  radius: number;
  height: number;
  targetAngle: number;
  targetRadius: number;
  stateUntil: number;
  burstLeft: number;
  nextShotAt: number;
  cycles: number;
  flashUntil: number;
}

export default function CameraGame() {
  const setPage = useGameStore((s) => s.setPage);
  const recordMatch = useGameStore((s) => s.recordMatch);
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [phase, setPhaseState] = useState<Phase>('ready');
  const [hud, setHud] = useState<Hud>({
    health: 100, ammo: 12, ammoMax: 12, weapon: 'PULSE RIFLE', reloading: false,
    score: 0, eliminations: 0, deaths: 0, timeLeft: MATCH_SECONDS,
    shield: false, enemiesNear: 0, droneWarn: false, indicators: [],
  });
  const [setupInfo, setSetupInfo] = useState({ covers: 0, entries: 0 });
  const [results, setResults] = useState<Results | null>(null);
  const [hitMark, setHitMark] = useState(0);
  const [feed, setFeed] = useState('');
  const [damageFlash, setDamageFlash] = useState(0);
  const [damageDir, setDamageDir] = useState<{ diff: number; at: number } | null>(null);
  const [cameraError, setCameraError] = useState('');
  const [gyroOn, setGyroOn] = useState(false);

  const engine = useRef<{
    phase: Phase;
    start: () => Promise<void>;
    placeCover: () => void;
    placeEntry: () => void;
    autoSetup: () => void;
    startCombat: () => void;
    resume: () => void;
    pause: () => void;
    playAgain: () => void;
    aim: (dx: number, dy: number) => void;
    setFiring: (v: boolean) => void;
    reload: () => void;
    switchWeapon: () => void;
    quit: () => void;
  } | null>(null);

  const setPhase = useCallback((p: Phase) => {
    setPhaseState(p);
    if (engine.current) engine.current.phase = p;
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    const video = videoRef.current;
    if (!container || !video) return;
    const videoEl: HTMLVideoElement = video;
    const store = useGameStore.getState();
    const quality = store.quality;
    const diff = DIFFICULTY[store.difficulty];
    const audio = new GameAudio();

    const renderer = new THREE.WebGLRenderer({
      antialias: quality !== 'low',
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality === 'low' ? 1.25 : quality === 'high' ? 2 : 1.6));
    renderer.setClearColor(0x000000, 0);
    container.appendChild(renderer.domElement);
    renderer.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;';

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(72, 1, 0.05, 90);
    camera.rotation.order = 'YXZ';
    camera.position.set(0, 1.55, 0);
    scene.add(camera);
    scene.add(new THREE.AmbientLight(0xbfd9e8, 0.95));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(4, 8, 3);
    scene.add(sun);
    const cyan = new THREE.PointLight(0x0891b2, 30, 28);
    cyan.position.set(0, 3, 0);
    scene.add(cyan);

    const view = buildViewmodel();
    camera.add(view.group);
    const muzzleLight = new THREE.PointLight(0x22d3ee, 0, 6);
    scene.add(muzzleLight);

    const blobGeo = new THREE.CircleGeometry(0.55, 20);
    const blobMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false });

    const enemies: CamEnemy[] = [];
    for (let i = 0; i < POOL; i++) {
      const base = buildEnemy(i, false);
      const blob = new THREE.Mesh(blobGeo, blobMat);
      blob.rotation.x = -Math.PI / 2;
      blob.position.y = 0.02;
      base.group.add(blob);
      base.group.visible = false;
      scene.add(base.group);
      enemies.push({
        ...base, role: ROLES[i], state: 'enter',
        target: new THREE.Vector3(), waypoint: null,
        coverIdx: -1, side: 0, stateUntil: 0, burstLeft: 0,
        nextShotAt: 0, awareAt: 0, crouch: 0, walkPhase: Math.random() * 6,
        moving: false, flankAt: 0, retreated: false, stepAt: 0,
      });
    }

    // ---- virtual covers + entry markers (player-confirmed) ----
    const covers: Cover[] = [];
    const entries: { group: THREE.Group; angle: number; radius: number }[] = [];
    const coverMat = new THREE.MeshStandardMaterial({ color: 0x141c26, metalness: 0.65, roughness: 0.42 });
    const coverEdgeMat = new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x155e75, emissiveIntensity: 1.4 });
    const coverGeo = new THREE.BoxGeometry(2.3, 1.3, 0.35);
    const coverEdgeGeo = new THREE.BoxGeometry(2.34, 0.06, 0.39);

    function addCover(angle: number, radius: number) {
      if (covers.length >= MAX_COVERS) return;
      const center = new THREE.Vector3(Math.sin(angle) * radius, 0, Math.cos(angle) * radius);
      const mesh = new THREE.Mesh(coverGeo, coverMat);
      mesh.position.set(center.x, 0.65, center.z);
      mesh.rotation.y = Math.atan2(-center.x, -center.z);
      scene.add(mesh);
      const edge = new THREE.Mesh(coverEdgeGeo, coverEdgeMat);
      edge.position.set(center.x, 1.33, center.z);
      edge.rotation.y = mesh.rotation.y;
      scene.add(edge);
      const out = new THREE.Vector3(Math.sin(angle), 0, Math.cos(angle));
      const tan = new THREE.Vector3(Math.cos(angle), 0, -Math.sin(angle));
      const spots: [THREE.Vector3, THREE.Vector3] = [
        center.clone().addScaledVector(out, 0.85).addScaledVector(tan, -0.8),
        center.clone().addScaledVector(out, 0.85).addScaledVector(tan, 0.8),
      ];
      const peeks: [THREE.Vector3, THREE.Vector3] = [
        center.clone().addScaledVector(out, 0.3).addScaledVector(tan, -1.55),
        center.clone().addScaledVector(out, 0.3).addScaledVector(tan, 1.55),
      ];
      covers.push({ mesh, angle, radius, center, spots, peeks, taken: [-1, -1] });
      setSetupInfo({ covers: covers.length, entries: entries.length });
      audio.place();
    }

    const entryMat = new THREE.MeshStandardMaterial({ color: 0x2a1c10, metalness: 0.6, roughness: 0.5 });
    const entryGlowMat = new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
    function addEntry(angle: number, radius: number) {
      if (entries.length >= MAX_ENTRIES) return;
      const group = new THREE.Group();
      const cx = Math.sin(angle) * radius;
      const cz = Math.cos(angle) * radius;
      group.position.set(cx, 0, cz);
      group.rotation.y = Math.atan2(-cx, -cz);
      const postGeo = new THREE.BoxGeometry(0.14, 2.3, 0.14);
      for (const sx of [-0.85, 0.85]) {
        const post = new THREE.Mesh(postGeo, entryMat);
        post.position.set(sx, 1.15, 0);
        group.add(post);
        const tip = new THREE.Mesh(
          new THREE.SphereGeometry(0.07, 10, 8),
          new THREE.MeshStandardMaterial({ color: 0xf97316, emissive: 0x9a3412, emissiveIntensity: 2 }),
        );
        tip.position.set(sx, 2.36, 0);
        group.add(tip);
      }
      const top = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.14, 0.14), entryMat);
      top.position.y = 2.3;
      group.add(top);
      const veil = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 2.25), entryGlowMat);
      veil.position.y = 1.13;
      group.add(veil);
      scene.add(group);
      entries.push({ group, angle, radius });
      setSetupInfo({ covers: covers.length, entries: entries.length });
      audio.place();
    }

    // ---- attack drone ----
    function buildDrone(): Drone {
      const group = new THREE.Group();
      const shell = new THREE.MeshStandardMaterial({ color: 0x1b2430, metalness: 0.85, roughness: 0.3 });
      const dark = new THREE.MeshStandardMaterial({ color: 0x0e1319, metalness: 0.7, roughness: 0.45 });
      const bodyMesh = new THREE.Mesh(new THREE.SphereGeometry(0.34, 18, 12), shell);
      bodyMesh.scale.set(1.25, 0.72, 1.45);
      group.add(bodyMesh);
      const eyeMat = new THREE.MeshStandardMaterial({ color: 0xff2222, emissive: 0x991b1b, emissiveIntensity: 2 });
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), eyeMat);
      eye.position.set(0, -0.05, 0.42);
      group.add(eye);
      const chargeGlow = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 12, 10),
        new THREE.MeshBasicMaterial({ color: 0xff6a2f, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      chargeGlow.position.copy(eye.position);
      group.add(chargeGlow);
      const rotors: THREE.Mesh[] = [];
      const armGeo = new THREE.BoxGeometry(0.62, 0.05, 0.08);
      const rotorGeo = new THREE.CylinderGeometry(0.3, 0.3, 0.02, 18);
      const rotorMat = new THREE.MeshBasicMaterial({ color: 0x9fb6c4, transparent: true, opacity: 0.35 });
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
        const arm = new THREE.Mesh(armGeo, dark);
        arm.position.set(sx * 0.42, 0.14, sz * 0.34);
        arm.rotation.y = sx * sz * 0.6;
        group.add(arm);
        const rotor = new THREE.Mesh(rotorGeo, rotorMat);
        rotor.position.set(sx * 0.68, 0.2, sz * 0.52);
        group.add(rotor);
        rotors.push(rotor);
      }
      const gun = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.12, 0.4), dark);
      gun.position.set(0, -0.24, 0.3);
      group.add(gun);
      const hitbox = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 0.8, 1.5),
        new THREE.MeshBasicMaterial({ visible: false }),
      );
      hitbox.userData.drone = true;
      group.add(hitbox);
      group.visible = false;
      scene.add(group);
      return {
        group, hitbox, eyeMat, chargeGlow, rotors,
        active: false, hp: 50, state: 'enter',
        angle: 0, radius: 14, height: 3.2,
        targetAngle: 0, targetRadius: 8.5,
        stateUntil: 0, burstLeft: 0, nextShotAt: 0, cycles: 0, flashUntil: 0,
      };
    }
    const drone = buildDrone();

    // ---- tracer / impact pools ----
    const tracerGeo = new THREE.CylinderGeometry(0.016, 0.016, 1, 6, 1, true);
    const tracers: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; until: number }[] = [];
    for (let i = 0; i < 28; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      const mesh = new THREE.Mesh(tracerGeo, mat);
      mesh.visible = false;
      scene.add(mesh);
      tracers.push({ mesh, mat, until: 0 });
    }
    let tracerIdx = 0;
    const impacts: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; until: number }[] = [];
    const impactGeo = new THREE.SphereGeometry(0.09, 10, 8);
    for (let i = 0; i < 16; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xa5f3fc, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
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

    // ---- state ----
    let stream: MediaStream | null = null;
    let yaw = 0;
    let pitch = 0;
    let dragYaw = 0;
    let dragPitch = 0;
    let gyroYaw = 0;
    let gyroPitch = 0;
    let gyroAlpha0: number | null = null;
    let gyroSeen = false;
    let health = 100;
    let weaponId: WeaponId = store.weapon;
    const ammoByWeapon: Record<WeaponId, number> = {
      pulse: WEAPONS.pulse.mag,
      rapid: WEAPONS.rapid.mag,
    };
    let reloadingUntil = 0;
    let reloadDur = WEAPONS.pulse.reload;
    let lastShotAt = -1;
    let firing = false;
    let score = 0;
    let eliminations = 0;
    let deaths = 0;
    let shots = 0;
    let hits = 0;
    let timeLeft = MATCH_SECONDS;
    let invulnUntil = 0;
    let deadUntil = 0;
    let recoil = 0;
    let recorded = false;
    let feedTimer = 0;
    let spawnTimer = 0;
    let droneAt = 45;
    const clock = new THREE.Clock();
    let elapsed = 0;
    let hudTimer = 0;
    let disposed = false;

    const weapon = () => WEAPONS[weaponId];
    const ammo = () => ammoByWeapon[weaponId];

    function applyWeaponVisual() {
      view.glowMat.color.setHex(weapon().color);
      view.glowMat.emissive.setHex(weapon().color);
      muzzleLight.color.setHex(weapon().color);
    }
    applyWeaponVisual();

    function worldAngleOf(pos: THREE.Vector3) {
      return Math.atan2(pos.x, pos.z);
    }

    function pushHud() {
      const indicators: { diff: number; drone: boolean }[] = [];
      for (const e of enemies) {
        if (!e.alive) continue;
        const d = angleDiff(worldAngleOf(e.group.position), yaw + Math.PI);
        if (Math.abs(d) > 0.62) indicators.push({ diff: d, drone: false });
      }
      if (drone.active) {
        const d = angleDiff(drone.angle, yaw + Math.PI);
        if (Math.abs(d) > 0.62) indicators.push({ diff: d, drone: true });
      }
      setHud({
        health: Math.max(0, Math.ceil(health)),
        ammo: ammo(),
        ammoMax: weapon().mag,
        weapon: weapon().label,
        reloading: elapsed < reloadingUntil,
        score, eliminations, deaths,
        timeLeft: Math.max(0, Math.ceil(timeLeft)),
        shield: elapsed < invulnUntil || elapsed < deadUntil,
        enemiesNear: enemies.filter((e) => e.alive).length,
        droneWarn: drone.active && drone.state === 'charge',
        indicators,
      });
    }
    function showFeed(text: string) {
      setFeed(text);
      window.clearTimeout(feedTimer);
      feedTimer = window.setTimeout(() => setFeed(''), 1700);
    }

    function stopCamera() {
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      videoEl.srcObject = null;
    }

    function endMatch(win: boolean) {
      if (engine.current?.phase === 'ended') return;
      setPhase('ended');
      firing = false;
      const xp = Math.round(score / 10) + (win ? 50 : 0);
      const accuracy = shots > 0 ? Math.round((hits / shots) * 100) : 0;
      setResults({ win, score, eliminations, deaths, accuracy, xp });
      if (!recorded) {
        recorded = true;
        recordMatch({ eliminations, shots, hits, xp, won: win });
      }
      audio.end(win);
      pushHud();
    }

    function damagePlayer(amount: number, fromAngle: number) {
      if (elapsed < invulnUntil || elapsed < deadUntil) return;
      health -= amount;
      setDamageFlash(Date.now());
      setDamageDir({ diff: angleDiff(fromAngle, yaw + Math.PI), at: Date.now() });
      audio.hurt();
      if (health <= 0) {
        health = 0;
        deaths++;
        deadUntil = elapsed + 2;
        showFeed('ELIMINATED — RECOVERING');
        pushHud();
      }
    }

    // ---- cover spot management ----
    function releaseSpot(e: CamEnemy) {
      if (e.coverIdx >= 0 && covers[e.coverIdx]) {
        if (covers[e.coverIdx].taken[e.side] === e.id) covers[e.coverIdx].taken[e.side] = -1;
      }
      e.coverIdx = -1;
    }
    function claimSpot(e: CamEnemy, preferAngleDiff = 0): boolean {
      let best: { ci: number; side: 0 | 1; cost: number } | null = null;
      covers.forEach((c, ci) => {
        ([0, 1] as const).forEach((side) => {
          if (c.taken[side] !== -1 && c.taken[side] !== e.id) return;
          const spot = c.spots[side];
          const dist = spot.distanceTo(e.group.position);
          const angleBonus = preferAngleDiff > 0
            ? Math.abs(angleDiff(worldAngleOf(spot), worldAngleOf(e.group.position))) * -preferAngleDiff
            : 0;
          const cost = dist + angleBonus + Math.random() * 0.6;
          if (!best || cost < best.cost) best = { ci, side, cost };
        });
      });
      if (!best) return false;
      const chosen = best as { ci: number; side: 0 | 1 };
      releaseSpot(e);
      e.coverIdx = chosen.ci;
      e.side = chosen.side;
      covers[chosen.ci].taken[chosen.side] = e.id;
      e.target.copy(covers[chosen.ci].spots[chosen.side]);
      return true;
    }

    function spawnEnemy(e: CamEnemy) {
      // Enter through a doorway marker (or from behind a cover) — never in
      // front of the player, never inside personal space.
      let angle: number;
      let radius: number;
      if (entries.length > 0) {
        const entry = entries[Math.floor(Math.random() * entries.length)];
        angle = entry.angle + (Math.random() - 0.5) * 0.12;
        radius = entry.radius + 0.6;
      } else if (covers.length > 0) {
        const c = covers[Math.floor(Math.random() * covers.length)];
        angle = c.angle;
        radius = c.radius + 2.4;
      } else {
        angle = yaw + (Math.random() - 0.5) * 1.6;
        radius = 12;
      }
      e.group.position.set(Math.sin(angle) * radius, 0, Math.cos(angle) * radius);
      e.group.rotation.set(0, Math.atan2(-e.group.position.x, -e.group.position.z), 0);
      e.body.rotation.set(0, 0, 0);
      e.body.position.y = 0;
      e.body.scale.set(1, 1, 1);
      e.hp = 100;
      e.alive = true;
      e.retreated = false;
      e.crouch = 0;
      e.awareAt = elapsed + diff.reaction + 0.7;
      e.flankAt = elapsed + 8 + Math.random() * 6;
      e.stepAt = elapsed + 0.3;
      e.group.visible = true;
      e.state = 'enter';
      e.waypoint = null;
      if (!claimSpot(e)) {
        // No free cover spot: hold an open firing position at range.
        const holdAngle = angle + (Math.random() - 0.5) * 0.9;
        e.target.set(Math.sin(holdAngle) * 6.8, 0, Math.cos(holdAngle) * 6.8);
      }
      audio.warning(panFor(angle, yaw));
      showFeed('ENEMY ENTERING');
    }

    function resetMatch() {
      health = 100;
      ammoByWeapon.pulse = WEAPONS.pulse.mag;
      ammoByWeapon.rapid = WEAPONS.rapid.mag;
      reloadingUntil = 0;
      score = 0; eliminations = 0; deaths = 0; shots = 0; hits = 0;
      timeLeft = MATCH_SECONDS;
      invulnUntil = elapsed + 1.5;
      deadUntil = 0;
      recorded = false;
      firing = false;
      spawnTimer = 0.8;
      droneAt = elapsed + 45;
      drone.active = false;
      drone.group.visible = false;
      covers.forEach((c) => { c.taken = [-1, -1]; });
      enemies.forEach((e) => {
        e.alive = false;
        e.coverIdx = -1;
        e.group.visible = false;
        e.respawnAt = 0;
      });
      setResults(null);
      setFeed('');
      pushHud();
    }

    function startReload() {
      if (ammo() === weapon().mag || elapsed < reloadingUntil || engine.current?.phase !== 'playing') return;
      reloadDur = weapon().reload;
      reloadingUntil = elapsed + reloadDur;
      audio.reload();
      pushHud();
    }

    const raycaster = new THREE.Raycaster();
    raycaster.far = 70;
    const losRay = new THREE.Raycaster();
    losRay.far = 70;

    /** True if virtual cover blocks the line from `from` to the player. */
    function coverBlocks(from: THREE.Vector3): boolean {
      if (covers.length === 0) return false;
      tmpA.set(0, 1.35, 0).sub(from);
      const dist = tmpA.length();
      losRay.set(from, tmpA.normalize());
      const found = losRay.intersectObjects(covers.map((c) => c.mesh), false);
      return found.length > 0 && found[0].distance < dist - 0.35;
    }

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
      const targets: THREE.Object3D[] = covers.map((c) => c.mesh);
      for (const e of enemies) if (e.alive) targets.push(e.hitbox);
      if (drone.active) targets.push(drone.hitbox);
      const found = raycaster.intersectObjects(targets, false);
      const hitPoint = found.length > 0
        ? found[0].point.clone()
        : camera.position.clone().addScaledVector(tmpB, 32);
      spawnTracer(tmpA.clone(), hitPoint, w.tracer, elapsed);
      spawnImpact(hitPoint, w.tracer, elapsed);
      if (found.length > 0) {
        const obj = found[0].object;
        if (obj.userData.drone) {
          hits++;
          drone.hp -= w.damage;
          drone.flashUntil = elapsed + 0.12;
          score += 10;
          setHitMark(Date.now());
          audio.hit();
          if (drone.hp <= 0) {
            drone.active = false;
            drone.group.visible = false;
            droneAt = elapsed + diff.droneEvery;
            eliminations++;
            score += 150;
            showFeed('DRONE DOWN +150');
            audio.elimination();
            spawnImpact(hitPoint, 0xff8a3d, elapsed);
          }
        } else if (obj.userData.enemyId !== undefined) {
          const e = enemies[obj.userData.enemyId as number];
          if (e.alive) {
            hits++;
            e.hp -= w.damage;
            e.flashUntil = elapsed + 0.14;
            score += 10;
            setHitMark(Date.now());
            audio.hit();
            if (e.hp <= 0) {
              e.alive = false;
              e.deathAt = elapsed;
              e.respawnAt = elapsed + 2.2;
              releaseSpot(e);
              eliminations++;
              score += 100;
              showFeed('ELIMINATION +100');
              audio.elimination();
              spawnImpact(hitPoint, 0xff8a3d, elapsed);
            } else if (e.hp <= 30 && !e.retreated) {
              e.retreated = true;
              e.state = 'retreat';
              e.waypoint = null;
              releaseSpot(e);
              const far = entries.length > 0
                ? entries.reduce((a, b) => (a.radius > b.radius ? a : b))
                : null;
              if (far) e.target.set(Math.sin(far.angle) * (far.radius - 1), 0, Math.cos(far.angle) * (far.radius - 1));
              else {
                const a = worldAngleOf(e.group.position);
                e.target.set(Math.sin(a) * 13, 0, Math.cos(a) * 13);
              }
              showFeed('ENEMY RETREATING');
            }
          }
        }
        // else: shot stopped by virtual cover — impact already shown.
      }
      if (score >= WIN_SCORE) {
        pushHud();
        endMatch(true);
        return;
      }
      if (ammo() === 0) startReload();
      pushHud();
    }

    function enemyShoot(e: CamEnemy) {
      const from = new THREE.Vector3();
      e.group.localToWorld(from.set(0.44, 1.22 - e.crouch * 0.3, 0.8));
      if (coverBlocks(from)) return; // no shooting through cover
      const radius = Math.hypot(e.group.position.x, e.group.position.z);
      const target = new THREE.Vector3(0, 1.3, 0);
      let chance = (0.52 - radius * 0.016) * diff.accuracy;
      if (e.role === 'suppressor') chance *= 0.55;
      chance = Math.max(0.1, Math.min(0.55, chance));
      const willHit = Math.random() < chance;
      if (!willHit) {
        const spread = e.role === 'suppressor' ? 2.4 : 1.7;
        target.x += (Math.random() - 0.5) * spread;
        target.y += (Math.random() - 0.5) * 1.2;
        target.z += (Math.random() - 0.5) * spread;
      }
      spawnTracer(from, target, 0xff7a2f, elapsed);
      spawnImpact(target, 0xff8a3d, elapsed);
      audio.enemyShoot(panFor(worldAngleOf(e.group.position), yaw));
      if (willHit) damagePlayer(diff.enemyDamage + Math.floor(Math.random() * 3), worldAngleOf(e.group.position));
    }

    function droneShoot() {
      const from = drone.group.position.clone();
      from.y -= 0.2;
      if (coverBlocks(from)) return;
      const target = new THREE.Vector3(0, 1.3, 0);
      const willHit = Math.random() < 0.42 * diff.accuracy;
      if (!willHit) {
        target.x += (Math.random() - 0.5) * 2;
        target.y += (Math.random() - 0.5) * 1.3;
        target.z += (Math.random() - 0.5) * 2;
      }
      spawnTracer(from, target, 0xff4d2f, elapsed);
      spawnImpact(target, 0xff8a3d, elapsed);
      audio.droneShoot(panFor(drone.angle, yaw));
      if (willHit) damagePlayer(Math.max(4, diff.enemyDamage - 1), drone.angle);
    }

    // ---- enemy movement helpers ----
    function moveToward(e: CamEnemy, target: THREE.Vector3, speed: number, dt: number): boolean {
      const pos = e.group.position;
      tmpA.set(target.x - pos.x, 0, target.z - pos.z);
      const dist = tmpA.length();
      if (dist < 0.22) {
        e.moving = false;
        return true;
      }
      tmpA.normalize();
      // steer around cover blocks instead of walking through them
      for (const c of covers) {
        tmpB.set(pos.x - c.center.x, 0, pos.z - c.center.z);
        const d = tmpB.length();
        const targetNearCover = target.distanceTo(c.center) < 1.9;
        if (d > 0.01 && d < 1.75 && !targetNearCover) {
          tmpA.addScaledVector(tmpB.normalize(), (1.75 - d) * 1.5);
        }
      }
      // separation from teammates
      for (const other of enemies) {
        if (other === e || !other.alive) continue;
        tmpB.set(pos.x - other.group.position.x, 0, pos.z - other.group.position.z);
        const d = tmpB.length();
        if (d > 0.01 && d < 1.5) tmpA.addScaledVector(tmpB.normalize(), 0.7);
      }
      tmpA.normalize();
      pos.addScaledVector(tmpA, Math.min(dist, speed * dt));
      e.moving = true;
      e.walkPhase += dt * speed * 3.4;
      if (elapsed >= e.stepAt) {
        e.stepAt = elapsed + 0.42;
        const r = Math.hypot(pos.x, pos.z);
        if (r < 13) audio.footstep(panFor(worldAngleOf(pos), yaw));
      }
      return dist < 0.35;
    }

    function enterCover(e: CamEnemy) {
      e.state = 'cover';
      const base = e.role === 'defender' ? 1.7 : 1.25;
      e.stateUntil = elapsed + (base + Math.random() * 1.3) * (diff.reaction / 0.6);
      if (e.retreated) e.stateUntil += 1.2;
    }

    function updateEnemy(e: CamEnemy, dt: number) {
      const pos = e.group.position;
      const speed = diff.enemySpeed * (e.state === 'flank' ? 1.25 : e.state === 'retreat' ? 1.15 : 1);
      let crouchTarget = 0;
      let leanTarget = 0;

      switch (e.state) {
        case 'enter':
        case 'seek': {
          if (moveToward(e, e.target, speed, dt)) enterCover(e);
          break;
        }
        case 'flank': {
          const dest = e.waypoint ?? e.target;
          if (moveToward(e, dest, speed, dt)) {
            if (e.waypoint) e.waypoint = null;
            else enterCover(e);
          }
          break;
        }
        case 'retreat': {
          if (moveToward(e, e.target, speed, dt)) {
            if (claimSpot(e)) e.state = 'seek';
            else enterCover(e);
          }
          break;
        }
        case 'cover': {
          crouchTarget = e.coverIdx >= 0 ? 1 : 0.35;
          e.moving = false;
          // flanker repositions cover-to-cover; suppressor covers the move
          if (e.role === 'flanker' && elapsed >= e.flankAt && covers.length > 1) {
            e.flankAt = elapsed + 9 + Math.random() * 6;
            const oldAngle = worldAngleOf(pos);
            if (claimSpot(e, 2.2)) {
              const newAngle = worldAngleOf(e.target);
              if (Math.abs(angleDiff(newAngle, oldAngle)) > 0.45) {
                const mid = oldAngle + angleDiff(newAngle, oldAngle) / 2;
                const r = Math.max(Math.hypot(pos.x, pos.z), Math.hypot(e.target.x, e.target.z)) + 2.2;
                e.waypoint = new THREE.Vector3(Math.sin(mid) * r, 0, Math.cos(mid) * r);
                e.state = 'flank';
                showFeed('ENEMY FLANKING');
                audio.warning(panFor(oldAngle, yaw));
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
          leanTarget = e.coverIdx >= 0 ? (e.side === 0 ? 0.2 : -0.2) : 0;
          if (e.coverIdx >= 0) moveToward(e, covers[e.coverIdx].peeks[e.side], speed * 1.5, dt);
          else e.moving = false;
          if (elapsed >= e.stateUntil) {
            e.state = 'burst';
            e.nextShotAt = elapsed;
          }
          break;
        }
        case 'burst': {
          crouchTarget = 0.25;
          leanTarget = e.coverIdx >= 0 ? (e.side === 0 ? 0.2 : -0.2) : 0;
          e.moving = false;
          if (elapsed >= e.nextShotAt && e.burstLeft > 0) {
            enemyShoot(e);
            e.burstLeft--;
            e.nextShotAt = elapsed + (e.role === 'suppressor' ? 0.17 : 0.24);
          }
          if (e.burstLeft <= 0) e.state = 'return';
          break;
        }
        case 'return': {
          crouchTarget = 0.7;
          if (e.coverIdx >= 0) {
            if (moveToward(e, covers[e.coverIdx].spots[e.side], speed * 1.4, dt)) enterCover(e);
          } else enterCover(e);
          break;
        }
      }

      // pose: crouch, lean, walk swing, flinch
      e.crouch += (crouchTarget - e.crouch) * Math.min(1, dt * 6);
      e.body.position.y = -0.34 * e.crouch + (e.moving ? Math.abs(Math.sin(e.walkPhase)) * 0.045 : 0);
      e.body.scale.y = 1 - 0.15 * e.crouch;
      e.hitbox.position.y = 0.98 - 0.3 * e.crouch;
      e.hitbox.scale.y = 1 - 0.24 * e.crouch;
      const flinch = elapsed < e.flashUntil ? -0.13 : 0;
      e.body.rotation.x += (flinch - e.body.rotation.x) * Math.min(1, dt * 14);
      e.body.rotation.z += (leanTarget - e.body.rotation.z) * Math.min(1, dt * 7);
      const swing = e.moving ? Math.sin(e.walkPhase) * 0.62 : 0;
      e.legL.rotation.x += (swing - e.legL.rotation.x) * Math.min(1, dt * 12);
      e.legR.rotation.x += (-swing - e.legR.rotation.x) * Math.min(1, dt * 12);
      e.armL.rotation.x = -0.7 + (e.moving ? Math.sin(e.walkPhase) * 0.4 : 0);
      // face movement while travelling, face player when fighting
      const fighting = e.state === 'cover' || e.state === 'peek' || e.state === 'burst';
      const targetYaw = fighting
        ? Math.atan2(-pos.x, -pos.z)
        : Math.atan2(e.target.x - pos.x, e.target.z - pos.z);
      e.group.rotation.y += angleDiff(targetYaw, e.group.rotation.y) * Math.min(1, dt * 6);
      const flashing = elapsed < e.flashUntil;
      e.torsoMat.emissive.setHex(flashing ? 0x7f1d1d : 0x000000);
      e.coreMat.emissiveIntensity = flashing ? 4 : 2.2;
    }

    function updateDrone(dt: number) {
      if (!drone.active) {
        if (elapsed >= droneAt && engine.current?.phase === 'playing') {
          const entry = entries.length > 0
            ? entries[Math.floor(Math.random() * entries.length)]
            : null;
          drone.angle = entry ? entry.angle : yaw + 1.2;
          drone.radius = 15;
          drone.height = 3.4;
          drone.hp = 50;
          drone.cycles = 0;
          drone.targetAngle = drone.angle + (Math.random() - 0.5) * 0.8;
          drone.targetRadius = 8.5;
          drone.state = 'enter';
          drone.active = true;
          drone.group.visible = true;
          showFeed('DRONE INBOUND');
          audio.droneEnter(panFor(drone.angle, yaw));
          audio.warning(panFor(drone.angle, yaw));
        }
        return;
      }
      const pos = drone.group.position;
      const movePolar = (aT: number, rT: number, hT: number, rate: number) => {
        drone.angle += angleDiff(aT, drone.angle) * Math.min(1, dt * rate);
        drone.radius += (rT - drone.radius) * Math.min(1, dt * rate);
        drone.height += (hT - drone.height) * Math.min(1, dt * rate);
      };
      switch (drone.state) {
        case 'enter': {
          movePolar(drone.targetAngle, drone.targetRadius, 3.1, 0.85);
          if (Math.abs(drone.radius - drone.targetRadius) < 0.5) {
            drone.state = 'hover';
            drone.stateUntil = elapsed + 1.8;
          }
          break;
        }
        case 'hover': {
          movePolar(drone.targetAngle + Math.sin(elapsed * 0.7) * 0.06, drone.targetRadius, 3.1 + Math.sin(elapsed * 2.2) * 0.12, 1.4);
          if (elapsed >= drone.stateUntil) {
            drone.state = 'charge';
            drone.stateUntil = elapsed + 0.85;
            audio.droneCharge(panFor(drone.angle, yaw));
            showFeed('DRONE CHARGING');
          }
          break;
        }
        case 'charge': {
          const t = 1 - Math.max(0, drone.stateUntil - elapsed) / 0.85;
          drone.eyeMat.emissiveIntensity = 2 + t * 7;
          const glow = drone.chargeGlow.material as THREE.MeshBasicMaterial;
          glow.opacity = t * 0.85;
          drone.chargeGlow.scale.setScalar(0.6 + t * 1.5);
          if (elapsed >= drone.stateUntil) {
            drone.state = 'burst';
            drone.burstLeft = 3;
            drone.nextShotAt = elapsed;
            drone.eyeMat.emissiveIntensity = 2;
            glow.opacity = 0;
          }
          break;
        }
        case 'burst': {
          if (elapsed >= drone.nextShotAt && drone.burstLeft > 0) {
            droneShoot();
            drone.burstLeft--;
            drone.nextShotAt = elapsed + 0.19;
          }
          if (drone.burstLeft <= 0) {
            drone.cycles++;
            if (drone.cycles >= 3 || drone.hp <= 15) {
              drone.state = 'exit';
              showFeed('DRONE RETREATING');
            } else {
              drone.state = 'reposition';
              drone.targetAngle = drone.angle + (Math.random() < 0.5 ? -1 : 1) * (0.55 + Math.random() * 0.5);
              drone.targetRadius = 7 + Math.random() * 3;
              drone.stateUntil = elapsed + 2.4;
            }
          }
          break;
        }
        case 'reposition': {
          movePolar(drone.targetAngle, drone.targetRadius, 3.3, 1.1);
          if (elapsed >= drone.stateUntil) {
            drone.state = 'hover';
            drone.stateUntil = elapsed + 1.2;
          }
          break;
        }
        case 'exit': {
          movePolar(drone.angle, 17, 4.2, 0.9);
          if (drone.radius > 16) {
            drone.active = false;
            drone.group.visible = false;
            droneAt = elapsed + diff.droneEvery;
          }
          break;
        }
      }
      pos.set(
        Math.sin(drone.angle) * drone.radius,
        drone.height + Math.sin(elapsed * 2.4) * 0.07,
        Math.cos(drone.angle) * drone.radius,
      );
      drone.group.rotation.y = Math.atan2(-pos.x, -pos.z);
      drone.group.rotation.z = Math.sin(elapsed * 1.8) * 0.06;
      for (const r of drone.rotors) r.rotation.y += dt * 42;
      if (elapsed < drone.flashUntil) drone.eyeMat.emissiveIntensity = 6;
    }

    // ---- orientation (gyro aim) with drag fallback ----
    function onOrientation(ev: DeviceOrientationEvent) {
      if (ev.alpha === null || ev.beta === null) return;
      if (gyroAlpha0 === null) gyroAlpha0 = ev.alpha;
      if (!gyroSeen) {
        gyroSeen = true;
        setGyroOn(true);
      }
      let dAlpha = ev.alpha - gyroAlpha0;
      if (dAlpha > 180) dAlpha -= 360;
      if (dAlpha < -180) dAlpha += 360;
      gyroYaw = (-dAlpha * Math.PI) / 180;
      gyroPitch = THREE.MathUtils.clamp(((ev.beta - 90) * Math.PI) / 180, -0.9, 0.9);
    }
    window.addEventListener('deviceorientation', onOrientation);

    function onResize() {
      const w = container!.clientWidth || window.innerWidth;
      const h = container!.clientHeight || window.innerHeight;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.code === 'KeyR') startReload();
      if (ev.code === 'KeyQ') engine.current?.switchWeapon();
      if (ev.code === 'Space') { firing = true; ev.preventDefault(); }
      if (ev.code === 'Escape' && engine.current?.phase === 'playing') engine.current.pause();
      const step = 0.12;
      if (ev.code === 'ArrowLeft' || ev.code === 'KeyA') dragYaw += step;
      if (ev.code === 'ArrowRight' || ev.code === 'KeyD') dragYaw -= step;
      if (ev.code === 'ArrowUp' || ev.code === 'KeyW') dragPitch = Math.min(1.1, dragPitch + step);
      if (ev.code === 'ArrowDown' || ev.code === 'KeyS') dragPitch = Math.max(-1.1, dragPitch - step);
    }
    function onKeyUp(ev: KeyboardEvent) {
      if (ev.code === 'Space') firing = false;
    }
    function onContextMenu(ev: Event) { ev.preventDefault(); }
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    container.addEventListener('contextmenu', onContextMenu);
    onResize();

    async function startCamera(): Promise<boolean> {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        videoEl.srcObject = stream;
        await videoEl.play();
        return true;
      } catch (err) {
        const name = err instanceof DOMException ? err.name : '';
        setCameraError(
          name === 'NotAllowedError'
            ? 'Camera permission was denied. Single Mode needs the camera — or play Arena Practice without it.'
            : 'No camera could be started on this device. Arena Practice works without a camera.',
        );
        return false;
      }
    }

    async function requestGyroPermission() {
      const doe = DeviceOrientationEvent as unknown as {
        requestPermission?: () => Promise<string>;
      };
      if (typeof doe.requestPermission === 'function') {
        try { await doe.requestPermission(); } catch { /* drag aim still works */ }
      }
    }

    function autoSetup() {
      const base = yaw + Math.PI;
      const coverAngles = [base, base - 0.85, base + 0.85];
      for (const a of coverAngles) {
        if (covers.length >= MAX_COVERS) break;
        if (covers.some((c) => Math.abs(angleDiff(c.angle, a)) < 0.4)) continue;
        addCover(a, 7);
      }
      const entryAngles = [base - 1.35, base + 1.35];
      for (const a of entryAngles) {
        if (entries.length >= MAX_ENTRIES) break;
        if (entries.some((e) => Math.abs(angleDiff(e.angle, a)) < 0.4)) continue;
        addEntry(a, 11.5);
      }
    }

    engine.current = {
      phase: 'ready',
      start: async () => {
        audio.init();
        setPhase('starting');
        await requestGyroPermission();
        const ok = await startCamera();
        if (!ok) {
          setPhase('denied');
          return;
        }
        setPhase('setup');
      },
      placeCover: () => {
        if (engine.current?.phase !== 'setup' || covers.length >= MAX_COVERS) return;
        addCover(yaw + Math.PI, 7);
      },
      placeEntry: () => {
        if (engine.current?.phase !== 'setup' || entries.length >= MAX_ENTRIES) return;
        addEntry(yaw + Math.PI, 11.5);
      },
      autoSetup: () => {
        if (engine.current?.phase !== 'setup') return;
        autoSetup();
      },
      startCombat: () => {
        if (engine.current?.phase !== 'setup') return;
        autoSetup(); // fill any gaps so the encounter always works
        audio.init();
        resetMatch();
        setPhase('playing');
        audio.start();
        showFeed('CONTACT INBOUND');
      },
      resume: () => {
        audio.init();
        setPhase('playing');
      },
      pause: () => {
        if (engine.current?.phase === 'playing') {
          setPhase('paused');
          firing = false;
        }
      },
      playAgain: () => {
        audio.init();
        resetMatch();
        setPhase('playing');
        audio.start();
      },
      aim: (dx, dy) => {
        const p = engine.current?.phase;
        if (p !== 'playing' && p !== 'setup') return;
        const s = useGameStore.getState().sensitivity / 50;
        dragYaw -= dx * 0.0042 * s;
        dragPitch = THREE.MathUtils.clamp(dragPitch - dy * 0.0042 * s, -1.15, 1.15);
      },
      setFiring: (v) => { firing = v; },
      reload: () => startReload(),
      switchWeapon: () => {
        if (engine.current?.phase !== 'playing') return;
        weaponId = weaponId === 'pulse' ? 'rapid' : 'pulse';
        useGameStore.getState().setWeapon(weaponId);
        reloadingUntil = 0;
        applyWeaponVisual();
        showFeed(weapon().label);
        audio.place();
        pushHud();
      },
      quit: () => stopCamera(),
    };
    resetMatch();
    setPhase('ready');

    let raf = 0;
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
          pushHud();
          endMatch(score >= WIN_SCORE);
        }
        if (deadUntil > 0 && elapsed >= deadUntil) {
          deadUntil = 0;
          health = 100;
          ammoByWeapon[weaponId] = weapon().mag;
          invulnUntil = elapsed + 2;
          pushHud();
        }
        spawnTimer -= dt;
        const aliveCount = enemies.filter((e) => e.alive).length;
        if (spawnTimer <= 0 && aliveCount < diff.maxAlive) {
          const slot = enemies.find((e) => !e.alive && elapsed >= e.respawnAt);
          if (slot) spawnEnemy(slot);
          spawnTimer = 1.1;
        }
        if (firing) shoot();
        if (reloadingUntil > 0 && elapsed >= reloadingUntil) {
          reloadingUntil = 0;
          ammoByWeapon[weaponId] = weapon().mag;
          pushHud();
        }
        if (elapsed - lastShotAt > 0.06) view.flash.visible = false;
        muzzleLight.intensity = Math.max(0, muzzleLight.intensity - dt * 220);
        recoil = Math.max(0, recoil - dt * 7);

        for (const e of enemies) {
          if (!e.alive) {
            if (e.group.visible) {
              const t = Math.min(1, (elapsed - e.deathAt) / 0.55);
              e.group.rotation.x = -t * (Math.PI / 2) * 0.92;
              e.group.position.y = -t * 0.25;
              if (t >= 1) e.group.visible = false;
            }
            continue;
          }
          updateEnemy(e, dt);
        }
        updateDrone(dt);
        hudTimer -= dt;
        if (hudTimer <= 0) {
          hudTimer = 0.12;
          pushHud();
        }
      }

      yaw = gyroYaw + dragYaw;
      pitch = THREE.MathUtils.clamp(gyroPitch + dragPitch, -1.2, 1.2);
      camera.rotation.set(pitch, yaw, 0);
      const swayX = Math.sin(elapsed * 1.6) * 0.004;
      const swayY = Math.cos(elapsed * 2.1) * 0.004;
      const reloadDip = elapsed < reloadingUntil
        ? Math.sin(((reloadingUntil - elapsed) / reloadDur) * Math.PI)
        : 0;
      view.group.position.set(0.24 + swayX, -0.22 + swayY - reloadDip * 0.09, -0.5 + recoil * 0.07);
      view.group.rotation.set(recoil * 0.16 - reloadDip * 0.7, 0, 0);
      view.group.visible = phaseNow === 'playing' || phaseNow === 'paused';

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
      window.removeEventListener('deviceorientation', onOrientation);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      container.removeEventListener('contextmenu', onContextMenu);
      stopCamera();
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

  const aimPointer = useRef<{ id: number; x: number; y: number } | null>(null);
  const timeText = `${Math.floor(hud.timeLeft / 60)}:${String(hud.timeLeft % 60).padStart(2, '0')}`;
  const lowHealth = hud.health <= 30 && phase === 'playing';

  function quit(to: 'home' | 'game' | 'play') {
    engine.current?.quit();
    setPage(to);
  }

  return (
    <div className="fixed inset-0 overflow-hidden bg-black text-arena-text select-none" style={{ touchAction: 'none' }}>
      <video
        ref={videoRef}
        className="absolute inset-0 h-full w-full object-cover"
        playsInline
        muted
        autoPlay
      />
      <div ref={containerRef} className="absolute inset-0" />

      {(phase === 'playing' || phase === 'setup') && (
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
      {/* directional damage arc */}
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
      {/* off-screen enemy indicators */}
      {phase === 'playing' && hud.indicators.map((ind, i) => (
        <div
          key={i}
          className="pointer-events-none absolute top-1/2 z-20 -translate-y-1/2"
          style={ind.diff < 0 ? { right: 6 } : { left: 6 }}
          aria-hidden="true"
        >
          <span
            className={`block text-2xl font-black ${ind.drone ? 'text-red-500' : 'text-arena-warn'}`}
            style={{ transform: ind.diff < 0 ? 'none' : 'scaleX(-1)' }}
          >
            ▶
          </span>
        </div>
      ))}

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
              <p className="mt-1 text-[9px] font-bold tracking-mega text-arena-muted">
                {hud.droneWarn ? '⚠ DRONE CHARGING' : `${hud.enemiesNear} ENEMIES NEAR`}
              </p>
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

          <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2">
            <svg width="38" height="38" viewBox="0 0 34 34" aria-hidden="true">
              <circle cx="17" cy="17" r="1.6" fill="#22d3ee" />
              <path d="M17 2v8M17 24v8M2 17h8M24 17h8" stroke="#22d3ee" strokeWidth="1.6" />
            </svg>
            {hitMark > 0 && (
              <svg
                key={hitMark}
                className="absolute inset-0"
                width="38" height="38" viewBox="0 0 34 34" aria-hidden="true"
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
          <p className="pointer-events-none absolute inset-x-0 top-[70%] z-30 text-center text-[10px] font-bold tracking-mega text-white/80">
            {gyroOn ? 'TURN PHONE TO AIM · DRAG TO FINE-TUNE' : 'DRAG TO AIM'}
          </p>

          <div
            className="pointer-events-none absolute bottom-0 left-0 z-30 px-4"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))', marginBottom: '6.5rem' }}
          >
            <p className="text-[9px] font-bold tracking-mega text-white/80">
              HEALTH {lowHealth ? '— LOW' : ''}
            </p>
            <div className="mt-1 h-3 w-40 border border-arena-line bg-black/60">
              <div
                className={`h-full transition-all duration-150 ${lowHealth ? 'bg-red-500' : 'bg-arena-cyan'}`}
                style={{ width: `${hud.health}%` }}
              />
            </div>
            <p className="mt-1 text-lg font-black leading-none">{hud.health}</p>
          </div>
          <div
            className="pointer-events-none absolute bottom-0 right-0 z-30 px-4 text-right"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))', marginBottom: '6.5rem' }}
          >
            <p className="text-[9px] font-bold tracking-mega text-white/80">
              {hud.reloading ? 'RELOADING…' : hud.weapon}
            </p>
            <p className={`text-3xl font-black leading-none ${hud.ammo <= 3 ? 'text-arena-warn' : ''}`}>
              {hud.ammo}<span className="text-base text-white/70"> / {hud.ammoMax}</span>
            </p>
          </div>
        </>
      )}

      {phase === 'playing' && (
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
      )}

      {phase === 'setup' && (
        <>
          <div
            className="pointer-events-none absolute inset-x-0 top-0 z-30 px-4 text-center"
            style={{ paddingTop: 'max(0.9rem, env(safe-area-inset-top))' }}
          >
            <p className="text-[10px] font-bold tracking-mega text-arena-cyan">BATTLEFIELD SETUP</p>
            <p className="mx-auto mt-2 max-w-md border border-arena-line bg-black/60 px-4 py-3 text-sm leading-relaxed">
              {setupInfo.covers < MAX_COVERS
                ? 'Aim at a spot in your room and tap PLACE COVER. Enemies will hide and peek from behind these barriers.'
                : setupInfo.entries < MAX_ENTRIES
                  ? 'Now aim at a doorway or corner and tap PLACE ENTRY. Enemies walk in from there — never pop in front of you.'
                  : 'Battlefield ready. Tap START COMBAT.'}
            </p>
            <p className="mt-2 text-[10px] font-bold tracking-mega text-white/80">
              COVER {setupInfo.covers}/{MAX_COVERS} · ENTRY {setupInfo.entries}/{MAX_ENTRIES} ·{' '}
              {gyroOn ? 'TURN PHONE OR DRAG TO AIM' : 'DRAG TO AIM'}
            </p>
          </div>
          <div className="pointer-events-none absolute left-1/2 top-1/2 z-30 -translate-x-1/2 -translate-y-1/2">
            <svg width="44" height="44" viewBox="0 0 34 34" aria-hidden="true">
              <circle cx="17" cy="17" r="7" fill="none" stroke="#22d3ee" strokeWidth="1.4" strokeDasharray="3 3" />
              <circle cx="17" cy="17" r="1.6" fill="#22d3ee" />
            </svg>
          </div>
          <div
            className="absolute inset-x-0 bottom-0 z-40 px-4"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
          >
            <div className="mx-auto grid max-w-lg grid-cols-2 gap-2">
              <button
                type="button"
                disabled={setupInfo.covers >= MAX_COVERS}
                onClick={() => engine.current?.placeCover()}
                className="border border-arena-cyan/70 bg-black/65 py-3.5 text-[12px] font-black tracking-[0.16em] text-arena-cyan disabled:opacity-40"
              >
                PLACE COVER {setupInfo.covers}/{MAX_COVERS}
              </button>
              <button
                type="button"
                disabled={setupInfo.entries >= MAX_ENTRIES}
                onClick={() => engine.current?.placeEntry()}
                className="border border-arena-warn/70 bg-black/65 py-3.5 text-[12px] font-black tracking-[0.16em] text-arena-warn disabled:opacity-40"
              >
                PLACE ENTRY {setupInfo.entries}/{MAX_ENTRIES}
              </button>
              <button
                type="button"
                onClick={() => engine.current?.autoSetup()}
                className="border border-arena-line bg-black/65 py-3.5 text-[12px] font-black tracking-[0.16em] text-arena-muted"
              >
                AUTO-SETUP
              </button>
              <button
                type="button"
                onClick={() => engine.current?.startCombat()}
                className="clip-tag bg-arena-cyan py-3.5 text-[12px] font-black tracking-[0.2em] text-black"
              >
                START COMBAT
              </button>
            </div>
            <p className="mt-2 text-center text-[10px] font-semibold tracking-wider text-white/70">
              Virtual cover only — your phone cannot scan the room, so you place the battlefield.
            </p>
          </div>
        </>
      )}

      {(phase === 'ready' || phase === 'starting') && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-black/70 px-5">
          <div className="w-full max-w-md border border-arena-line bg-arena-panel/95 p-6 text-center">
            <p className="text-[10px] font-bold tracking-mega text-arena-cyan">SINGLE MODE · CAMERA</p>
            <h1 className="mt-2 text-3xl font-black tracking-wide">STAY. AIM. FIRE.</h1>
            <p className="mt-3 text-sm leading-relaxed text-arena-muted">
              Your rear camera turns on. First you place virtual cover and entry points in your
              room, then a tactical squad walks in, takes cover, peeks, flanks and suppresses —
              and a drone joins the fight. Reach{' '}
              <span className="font-bold text-arena-text">{WIN_SCORE} points</span> in 3:00 to win.
            </p>
            <p className="mt-3 text-xs leading-relaxed text-arena-muted">
              Camera is only a live background — nothing is recorded or uploaded. This is
              camera-based play with player-placed virtual cover, not surface-tracking AR.
            </p>
            <button
              type="button"
              disabled={phase === 'starting'}
              onClick={() => void engine.current?.start()}
              className="clip-tag mt-6 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black disabled:opacity-60"
            >
              {phase === 'starting' ? 'STARTING CAMERA…' : 'TAP TO START'}
            </button>
            <button
              type="button"
              onClick={() => quit('play')}
              className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
            >
              BACK
            </button>
          </div>
        </div>
      )}

      {phase === 'denied' && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-black/75 px-5">
          <div className="w-full max-w-md border border-arena-warn/60 bg-arena-panel/95 p-6 text-center">
            <p className="text-[10px] font-bold tracking-mega text-arena-warn">CAMERA UNAVAILABLE</p>
            <h2 className="mt-2 text-2xl font-black tracking-wide">NO CAMERA, NO PROBLEM</h2>
            <p className="mt-3 text-sm leading-relaxed text-arena-muted">{cameraError}</p>
            <button
              type="button"
              onClick={() => quit('game')}
              className="clip-tag mt-6 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black"
            >
              PLAY ARENA PRACTICE
            </button>
            <button
              type="button"
              onClick={() => setPhase('ready')}
              className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
            >
              TRY CAMERA AGAIN
            </button>
            <button
              type="button"
              onClick={() => quit('home')}
              className="mt-3 w-full border border-arena-line py-3 text-[12px] font-black tracking-[0.2em] text-arena-muted"
            >
              LOBBY
            </button>
          </div>
        </div>
      )}

      {phase === 'paused' && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-black/65 px-5">
          <div className="w-full max-w-sm border border-arena-line bg-arena-panel/95 p-6 text-center">
            <h2 className="text-2xl font-black tracking-wide">PAUSED</h2>
            <p className="mt-2 text-sm text-arena-muted">Score {hud.score} · {timeText} left</p>
            <button
              type="button"
              onClick={() => engine.current?.resume()}
              className="clip-tag mt-6 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black"
            >
              RESUME
            </button>
            <button
              type="button"
              onClick={() => quit('home')}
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
              onClick={() => quit('home')}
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
