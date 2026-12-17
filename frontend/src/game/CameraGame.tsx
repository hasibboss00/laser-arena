import { useCallback, useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { useGameStore } from '../stores/useGameStore';
import { GameAudio } from './audio';
import { buildEnemy, buildViewmodel, type Enemy } from './ArenaGame';

/**
 * SINGLE MODE — camera-based play. The player stays in place; the rear camera
 * is the background and enemies spawn around the player in view space.
 * This is honest camera play, NOT WebXR surface tracking: no plane detection
 * or world anchors are claimed.
 */

const MATCH_SECONDS = 180;
const WIN_SCORE = 1000;
const MAG = 12;
const MAX_ALIVE = 4;

type Phase = 'ready' | 'starting' | 'playing' | 'paused' | 'ended' | 'denied';

interface Hud {
  health: number;
  ammo: number;
  reloading: boolean;
  score: number;
  eliminations: number;
  deaths: number;
  timeLeft: number;
  shield: boolean;
  enemiesNear: number;
}

interface Results {
  win: boolean;
  score: number;
  eliminations: number;
  deaths: number;
  accuracy: number;
  xp: number;
}

interface CamEnemy extends Enemy {
  angle: number;
  radius: number;
  height: number;
  orbitDir: number;
}

export default function CameraGame() {
  const setPage = useGameStore((s) => s.setPage);
  const recordMatch = useGameStore((s) => s.recordMatch);
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [phase, setPhaseState] = useState<Phase>('ready');
  const [hud, setHud] = useState<Hud>({
    health: 100, ammo: MAG, reloading: false, score: 0,
    eliminations: 0, deaths: 0, timeLeft: MATCH_SECONDS, shield: false, enemiesNear: 0,
  });
  const [results, setResults] = useState<Results | null>(null);
  const [hitMark, setHitMark] = useState(0);
  const [feed, setFeed] = useState('');
  const [damageFlash, setDamageFlash] = useState(0);
  const [cameraError, setCameraError] = useState('');
  const [gyroOn, setGyroOn] = useState(false);

  const engine = useRef<{
    phase: Phase;
    start: () => Promise<void>;
    resume: () => void;
    pause: () => void;
    playAgain: () => void;
    aim: (dx: number, dy: number) => void;
    setFiring: (v: boolean) => void;
    reload: () => void;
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
    const quality = useGameStore.getState().quality;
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
    const camera = new THREE.PerspectiveCamera(72, 1, 0.05, 80);
    camera.rotation.order = 'YXZ';
    camera.position.set(0, 1.55, 0);
    scene.add(camera);
    scene.add(new THREE.AmbientLight(0xbfd9e8, 0.9));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(4, 8, 3);
    scene.add(sun);
    const cyan = new THREE.PointLight(0x0891b2, 30, 25);
    cyan.position.set(0, 3, 0);
    scene.add(cyan);

    const view = buildViewmodel();
    camera.add(view.group);
    const muzzleLight = new THREE.PointLight(0x22d3ee, 0, 6);
    scene.add(muzzleLight);

    // soft blob shadows so enemies sit in the real room visually
    const blobGeo = new THREE.CircleGeometry(0.55, 20);
    const blobMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false });

    const enemies: CamEnemy[] = [];
    for (let i = 0; i < MAX_ALIVE; i++) {
      const base = buildEnemy(i, false);
      const blob = new THREE.Mesh(blobGeo, blobMat);
      blob.rotation.x = -Math.PI / 2;
      blob.position.y = 0.02;
      base.group.add(blob);
      base.group.visible = false;
      scene.add(base.group);
      enemies.push({ ...base, angle: 0, radius: 12, height: 0, orbitDir: 1 });
    }

    const tracerGeo = new THREE.CylinderGeometry(0.016, 0.016, 1, 6, 1, true);
    const tracers: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; until: number }[] = [];
    for (let i = 0; i < 24; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      const mesh = new THREE.Mesh(tracerGeo, mat);
      mesh.visible = false;
      scene.add(mesh);
      tracers.push({ mesh, mat, until: 0 });
    }
    let tracerIdx = 0;
    const impacts: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; until: number }[] = [];
    const impactGeo = new THREE.SphereGeometry(0.09, 10, 8);
    for (let i = 0; i < 14; i++) {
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
    let ammo = MAG;
    let reloadingUntil = 0;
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
    const clock = new THREE.Clock();
    let elapsed = 0;
    let hudTimer = 0;
    let disposed = false;

    function spawnEnemy(e: CamEnemy) {
      // random direction around the player, biased toward the current view
      const spread = (Math.random() - 0.5) * Math.PI * 1.5;
      e.angle = yaw + Math.PI + spread + (Math.random() < 0.25 ? Math.PI : 0);
      e.radius = 10 + Math.random() * 6;
      e.height = Math.random() < 0.2 ? 0.7 : 0;
      e.orbitDir = Math.random() < 0.5 ? -1 : 1;
      e.hp = 100;
      e.alive = true;
      e.shootCd = 1.1 + Math.random() * 1.1;
      e.group.rotation.set(0, 0, 0);
      e.group.visible = true;
      positionEnemy(e);
    }
    function positionEnemy(e: CamEnemy) {
      e.group.position.set(
        Math.sin(e.angle) * e.radius,
        e.height,
        Math.cos(e.angle) * e.radius,
      );
      e.group.rotation.y = Math.atan2(-e.group.position.x, -e.group.position.z);
    }

    function resetMatch() {
      yaw = 0; pitch = 0; dragYaw = 0; dragPitch = 0;
      gyroAlpha0 = null;
      health = 100; ammo = MAG; reloadingUntil = 0;
      score = 0; eliminations = 0; deaths = 0; shots = 0; hits = 0;
      timeLeft = MATCH_SECONDS;
      invulnUntil = elapsed + 1.5;
      deadUntil = 0;
      recorded = false;
      firing = false;
      spawnTimer = 0.4;
      enemies.forEach((e) => { e.alive = false; e.group.visible = false; });
      setResults(null);
      setFeed('');
      pushHud();
    }

    function pushHud() {
      setHud({
        health: Math.max(0, Math.ceil(health)),
        ammo,
        reloading: elapsed < reloadingUntil,
        score, eliminations, deaths,
        timeLeft: Math.max(0, Math.ceil(timeLeft)),
        shield: elapsed < invulnUntil || elapsed < deadUntil,
        enemiesNear: enemies.filter((e) => e.alive).length,
      });
    }
    function showFeed(text: string) {
      setFeed(text);
      window.clearTimeout(feedTimer);
      feedTimer = window.setTimeout(() => setFeed(''), 1600);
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

    function damagePlayer(amount: number) {
      if (elapsed < invulnUntil || elapsed < deadUntil) return;
      health -= amount;
      setDamageFlash(Date.now());
      audio.hurt();
      if (health <= 0) {
        health = 0;
        deaths++;
        deadUntil = elapsed + 2;
        showFeed('ELIMINATED — RECOVERING');
        pushHud();
      }
    }

    function startReload() {
      if (ammo === MAG || elapsed < reloadingUntil || engine.current?.phase !== 'playing') return;
      reloadingUntil = elapsed + 1.2;
      audio.reload();
      pushHud();
    }

    const raycaster = new THREE.Raycaster();
    raycaster.far = 60;
    function shoot() {
      if (elapsed - lastShotAt < 0.2 || elapsed < deadUntil) return;
      if (elapsed < reloadingUntil) return;
      if (ammo <= 0) {
        audio.empty();
        lastShotAt = elapsed;
        startReload();
        return;
      }
      lastShotAt = elapsed;
      ammo--;
      shots++;
      recoil = 1;
      audio.shoot();
      view.flash.visible = true;
      view.tip.getWorldPosition(tmpA);
      muzzleLight.position.copy(tmpA);
      muzzleLight.intensity = 14;
      camera.getWorldDirection(tmpB);
      raycaster.set(camera.position, tmpB);
      const targets = enemies.filter((e) => e.alive).map((e) => e.hitbox);
      const found = raycaster.intersectObjects(targets, false);
      const hitPoint = found.length > 0
        ? found[0].point.clone()
        : camera.position.clone().addScaledVector(tmpB, 30);
      spawnTracer(tmpA.clone(), hitPoint, 0x67e8f9, elapsed);
      spawnImpact(hitPoint, 0xa5f3fc, elapsed);
      if (found.length > 0) {
        const e = enemies[found[0].object.userData.enemyId as number];
        if (e.alive) {
          hits++;
          e.hp -= 34;
          e.flashUntil = elapsed + 0.12;
          // knockback buys the player a little space
          e.radius = Math.min(17, e.radius + 0.7);
          score += 10;
          setHitMark(Date.now());
          audio.hit();
          if (e.hp <= 0) {
            e.alive = false;
            e.deathAt = elapsed;
            e.respawnAt = elapsed + 1.2;
            eliminations++;
            score += 100;
            showFeed('ELIMINATION +100');
            audio.elimination();
            spawnImpact(hitPoint, 0xff8a3d, elapsed);
          }
          if (score >= WIN_SCORE) {
            pushHud();
            endMatch(true);
            return;
          }
        }
      }
      if (ammo === 0) startReload();
      pushHud();
    }

    function enemyShoot(e: CamEnemy) {
      const from = new THREE.Vector3();
      e.group.localToWorld(from.set(0.44, 1.22, 0.8));
      const target = new THREE.Vector3(0, 1.3, 0);
      let chance = 0.52 - e.radius * 0.016;
      chance = Math.max(0.16, Math.min(0.5, chance));
      const willHit = Math.random() < chance;
      if (!willHit) {
        target.x += (Math.random() - 0.5) * 1.8;
        target.y += (Math.random() - 0.5) * 1.2;
        target.z += (Math.random() - 0.5) * 1.8;
      }
      spawnTracer(from, target, 0xff7a2f, elapsed);
      spawnImpact(target, 0xff8a3d, elapsed);
      audio.enemyShoot();
      if (willHit) damagePlayer(6 + Math.floor(Math.random() * 5));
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
      // beta ~90 when the phone is held upright facing forward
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
        resetMatch();
        setPhase('playing');
        audio.start();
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
        if (engine.current?.phase !== 'playing') return;
        const s = useGameStore.getState().sensitivity / 50;
        dragYaw -= dx * 0.0042 * s;
        dragPitch = THREE.MathUtils.clamp(dragPitch - dy * 0.0042 * s, -1.15, 1.15);
      },
      setFiring: (v) => { firing = v; },
      reload: () => startReload(),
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
          ammo = MAG;
          invulnUntil = elapsed + 2;
          pushHud();
        }
        // keep the arena populated
        spawnTimer -= dt;
        const aliveCount = enemies.filter((e) => e.alive).length;
        if (spawnTimer <= 0 && aliveCount < MAX_ALIVE) {
          const slot = enemies.find((e) => !e.alive && elapsed >= e.respawnAt);
          if (slot) spawnEnemy(slot);
          spawnTimer = 0.9;
        }
        if (firing) shoot();
        if (reloadingUntil > 0 && elapsed >= reloadingUntil) {
          reloadingUntil = 0;
          ammo = MAG;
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
              e.group.position.y = e.height - t * 0.25;
              if (t >= 1) e.group.visible = false;
            }
            continue;
          }
          // advance toward the player, then orbit/strafe at firing range
          const approach = e.radius > 5.2 ? e.speed * 0.85 : 0;
          e.radius = Math.max(4.2, e.radius - approach * dt);
          e.angle += (e.orbitDir * dt * (e.radius <= 5.6 ? 0.35 : 0.08));
          e.strafeTimer -= dt;
          if (e.strafeTimer <= 0) {
            e.strafeTimer = 1.4 + Math.random() * 1.8;
            if (Math.random() < 0.55) e.orbitDir *= -1;
          }
          positionEnemy(e);
          e.group.position.y = e.height + Math.abs(Math.sin(elapsed * 7 + e.id * 1.7)) * 0.05;
          const flashing = elapsed < e.flashUntil;
          e.torsoMat.emissive.setHex(flashing ? 0x7f1d1d : 0x000000);
          e.coreMat.emissiveIntensity = flashing ? 4 : 2.2;
          e.shootCd -= dt;
          if (e.radius < 15 && e.shootCd <= 0 && elapsed >= deadUntil) {
            e.shootCd = 1.1 + Math.random() * 0.9;
            enemyShoot(e);
          }
        }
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
      const reloadDip = elapsed < reloadingUntil ? Math.sin(((reloadingUntil - elapsed) / 1.2) * Math.PI) : 0;
      view.group.position.set(0.24 + swayX, -0.22 + swayY - reloadDip * 0.09, -0.5 + recoil * 0.07);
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

      {phase === 'playing' && (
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
                {hud.enemiesNear} ENEMIES NEAR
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
              {hud.reloading ? 'RELOADING…' : 'AMMO'}
            </p>
            <p className={`text-3xl font-black leading-none ${hud.ammo <= 3 ? 'text-arena-warn' : ''}`}>
              {hud.ammo}<span className="text-base text-white/70"> / {MAG}</span>
            </p>
          </div>
        </>
      )}

      {phase === 'playing' && (
        <div
          className="absolute bottom-6 right-5 z-40 flex items-end gap-3"
          style={{ marginBottom: 'env(safe-area-inset-bottom)' }}
        >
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

      {(phase === 'ready' || phase === 'starting') && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-black/70 px-5">
          <div className="w-full max-w-md border border-arena-line bg-arena-panel/95 p-6 text-center">
            <p className="text-[10px] font-bold tracking-mega text-arena-cyan">SINGLE MODE · CAMERA</p>
            <h1 className="mt-2 text-3xl font-black tracking-wide">STAY. AIM. FIRE.</h1>
            <p className="mt-3 text-sm leading-relaxed text-arena-muted">
              Your rear camera turns on and enemies spawn around you from random directions.
              Turn the phone to aim the crosshair, hold FIRE to shoot. Reach{' '}
              <span className="font-bold text-arena-text">{WIN_SCORE} points</span> in 3:00 to win.
              Hit +10 · Elimination +100.
            </p>
            <p className="mt-3 text-xs leading-relaxed text-arena-muted">
              Camera is only a live background — nothing is recorded or uploaded. This is
              camera-based play, not surface-tracking AR.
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
