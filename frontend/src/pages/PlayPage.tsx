import { useEffect, useState } from 'react';
import { useGameStore, type Difficulty, type GameMode, type TeamSize, type WeaponId } from '../stores/useGameStore';
import { detectCapabilities, type DeviceCapabilities } from '../services/capabilities';
import { checkServer, type ServerStatus } from '../services/serverStatus';

function Row({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <div className="flex items-center justify-between border-b border-arena-line py-3 last:border-b-0">
      <span className="text-sm text-arena-muted">{label}</span>
      <span className={`text-sm font-bold ${ok ? 'text-emerald-400' : 'text-arena-warn'}`}>{value}</span>
    </div>
  );
}

const MODES: { mode: GameMode; line: string; title: string; detail: string; accent: string }[] = [
  {
    mode: 'single',
    line: 'CAMERA · STAY IN PLACE',
    title: 'SINGLE MODE',
    detail:
      'Rear camera on. Place virtual cover and entry points in your room, then a tactical squad walks in — taking cover, peeking, flanking, suppressing, with a drone joining later. Reach 1000 points in 3:00 to win.',
    accent: '#22d3ee',
  },
  {
    mode: 'arena',
    line: '3D ARENA · NO CAMERA',
    title: 'ARENA PRACTICE',
    detail:
      'First-person arena against a tactical AI squad that uses cover, peeks, flanks and retreats. Joystick + drag-aim on phones, WASD + mouse on desktop.',
    accent: '#38bdf8',
  },
  {
    mode: 'multiplayer',
    line: 'GUN DUEL · REAL PERSON IN FRONT OF YOU',
    title: 'MULTIPLAYER',
    detail: 'Gun Duel 1v1: stand facing your opponent, phone sideways like a gun, rear camera on — the person in front of you is the enemy. Aim at their actual body, headshots deal double, they hide or dodge and you miss. No robots, no fake walls.',
    accent: '#f97316',
  },
];

export default function PlayPage() {
  const mode = useGameStore((s) => s.mode);
  const setMode = useGameStore((s) => s.setMode);
  const difficulty = useGameStore((s) => s.difficulty);
  const setDifficulty = useGameStore((s) => s.setDifficulty);
  const weapon = useGameStore((s) => s.weapon);
  const setWeapon = useGameStore((s) => s.setWeapon);
  const setPage = useGameStore((s) => s.setPage);
  const [caps, setCaps] = useState<DeviceCapabilities | null>(null);
  const teamSize = useGameStore((s) => s.teamSize);
  const setTeamSize = useGameStore((s) => s.setTeamSize);
  const [server, setServer] = useState<ServerStatus>({ state: 'checking' });

  useEffect(() => {
    let alive = true;
    detectCapabilities().then((result) => {
      if (alive) setCaps(result);
    });
    checkServer().then((status) => {
      if (alive) setServer(status);
    });
    return () => {
      alive = false;
    };
  }, []);

  function enter() {
    if (mode === 'single') {
      setPage('camera');
    } else if (mode === 'arena') {
      setPage('game');
    } else {
      setPage('multiplayer');
    }
  }

  return (
    <main className="mx-auto w-full max-w-5xl px-4 pb-10 sm:px-6">
      <h1 className="mt-8 text-3xl font-black tracking-wide sm:text-4xl">SELECT MODE</h1>
      <p className="mt-2 text-sm text-arena-muted">
        Single Mode keeps you in one place with the camera on. Nothing is promised that this
        browser cannot actually do.
      </p>

      <div className="mt-6 grid gap-4 md:grid-cols-3">
        {MODES.map((m) => (
          <button
            key={m.mode}
            type="button"
            onClick={() => setMode(m.mode)}
            className={`clip-tag border bg-arena-panel p-5 text-left transition ${
              mode === m.mode ? 'border-arena-cyan' : 'border-arena-line hover:border-arena-muted'
            }`}
          >
            <p className="text-[10px] font-bold tracking-mega" style={{ color: m.accent }}>{m.line}</p>
            <p className="mt-2 text-xl font-extrabold">{m.title}</p>
            <p className="mt-2 text-sm leading-relaxed text-arena-muted">{m.detail}</p>
            <p className="mt-4 text-[12px] font-bold tracking-[0.2em]">
              {m.mode === 'single' && (caps ? (caps.cameraApi ? 'CAMERA AVAILABLE' : 'NO CAMERA — ARENA FALLBACK') : 'CHECKING DEVICE…')}
              {m.mode === 'arena' && (caps ? (caps.webgl ? 'READY ON THIS DEVICE' : 'WEBGL NOT AVAILABLE') : 'CHECKING DEVICE…')}
              {m.mode === 'multiplayer' && (server.state === 'online' ? `SERVER ONLINE · ${server.playersOnline} CONNECTED` : 'CREATE OR JOIN A ROOM')}
            </p>
          </button>
        ))}
      </div>

      <section className="mt-4 border border-arena-line bg-arena-panel p-5 sm:p-6" aria-label="Difficulty and weapon">
        {mode !== 'multiplayer' && (
          <>
          <h2 className="text-[11px] font-bold tracking-mega text-arena-muted">DIFFICULTY</h2>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {(['easy', 'normal', 'hard'] as Difficulty[]).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDifficulty(d)}
                className={`py-3 text-[12px] font-black tracking-[0.18em] ${
                  difficulty === d
                    ? 'bg-arena-cyan text-black'
                    : 'border border-arena-line text-arena-muted'
                }`}
              >
                {d.toUpperCase()}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-arena-muted">
            {difficulty === 'easy' && 'Slower enemy reactions, fewer attackers, gentler drone.'}
            {difficulty === 'normal' && 'Balanced squad tactics with flanking and suppression.'}
            {difficulty === 'hard' && 'Fast reactions, sharper bursts, more attackers, frequent drone.'}
          </p>
          </>
        )}
          <h2 className={`${mode !== 'multiplayer' ? 'mt-6' : ''} text-[11px] font-bold tracking-mega text-arena-muted`}>WEAPON</h2>
          <div className="mt-3 grid grid-cols-2 gap-2">
            {([
              { id: 'pulse' as WeaponId, name: 'PULSE RIFLE', detail: '12 rounds · heavy hits · balanced' },
              { id: 'rapid' as WeaponId, name: 'RAPID BLASTER', detail: '24 rounds · fast fire · lighter hits' },
            ]).map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => setWeapon(w.id)}
                className={`p-4 text-left ${
                  weapon === w.id
                    ? 'border border-arena-cyan bg-arena-panel-2'
                    : 'border border-arena-line'
                }`}
              >
                <span className="block text-sm font-extrabold tracking-wide">{w.name}</span>
                <span className="mt-1 block text-xs text-arena-muted">{w.detail}</span>
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-arena-muted">Switch weapons mid-match with the WEAPON button (or Q on desktop).</p>
      </section>

      {mode === 'multiplayer' && (
        <>
        <section className="mt-4 border border-arena-warn bg-arena-panel p-5 sm:p-6" aria-label="Gun duel">
          <p className="text-[10px] font-bold tracking-mega text-arena-warn">PRIMARY MODE · 1 VS 1 · SAME PLACE</p>
          <h2 className="mt-2 text-2xl font-black tracking-wide">GUN DUEL</h2>
          <p className="mt-2 text-sm leading-relaxed text-arena-muted">
            Your phone is the gun. The person in front of you is the enemy. Stand
            facing your opponent, hold your phone sideways — rear camera on,
            crosshair in the centre, move the phone to aim at their real body.
            Head, torso, arms, legs all count. They hide or dodge, you miss.
            No robots, no fake walls, nothing is streamed.
          </p>
          <button
            type="button"
            onClick={() => setPage('gunduel')}
            className="clip-tag mt-4 w-full bg-arena-warn py-4 text-sm font-black tracking-[0.25em] text-black transition hover:bg-orange-300 sm:w-auto sm:px-12"
          >
            ENTER GUN DUEL
          </button>
          <p className="mt-3 flex items-center gap-2 text-sm text-arena-muted">
            <span className={`h-2 w-2 rounded-full ${server.state === 'online' ? 'pulse-dot bg-emerald-400' : 'bg-arena-warn'}`} />
            {server.state === 'checking' && 'Checking multiplayer server…'}
            {server.state === 'online' && `Server online · ${server.playersOnline} connected`}
            {server.state === 'offline' && 'Server waking up — free hosting sleeps when idle, first connection can take up to a minute'}
            {server.state === 'not-configured' && 'Server not connected in this build'}
          </p>
        </section>

        <section className="mt-4 border border-arena-line bg-arena-panel p-5 sm:p-6" aria-label="Remote duel">
          <h2 className="text-[11px] font-bold tracking-mega text-arena-muted">REMOTE DUEL · FRIEND IN ANOTHER PLACE</h2>
          <p className="mt-2 text-sm text-arena-muted">
            Front-camera live video duel for a friend who is not with you — their real
            body fills your screen, aim at head, torso, arms or legs.
          </p>
          <button
            type="button"
            onClick={() => setPage('duel')}
            className="mt-4 w-full border border-arena-warn py-3 text-sm font-black tracking-[0.25em] text-arena-warn sm:w-auto sm:px-10"
          >
            ENTER REMOTE DUEL
          </button>
        </section>

        <section className="mt-4 border border-arena-line bg-arena-panel p-5 sm:p-6" aria-label="Team arena">
          <h2 className="text-[11px] font-bold tracking-mega text-arena-muted">TEAM ARENA · AVATAR TEAMS</h2>
          <p className="mt-2 text-sm text-arena-muted">
            Virtual team battles in the arena / your camera view. The duels above are
            the real-person modes.
          </p>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {([1, 2, 4] as TeamSize[]).map((size) => (
              <button
                key={size}
                type="button"
                onClick={() => setTeamSize(size)}
                className={`py-4 text-sm font-black tracking-[0.18em] ${
                  teamSize === size
                    ? 'bg-arena-cyan text-black'
                    : 'border border-arena-line text-arena-muted'
                }`}
              >
                {size} VS {size}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setPage('multiplayer')}
            className="mt-4 w-full border border-arena-cyan py-3 text-sm font-black tracking-[0.25em] text-arena-cyan sm:w-auto sm:px-10"
          >
            PLAY TEAM {teamSize} VS {teamSize}
          </button>
        </section>
        </>
      )}

      <section className="mt-4 border border-arena-line bg-arena-panel p-5 sm:p-6" aria-label="Device check">
        <h2 className="text-[11px] font-bold tracking-mega text-arena-muted">DEVICE CHECK</h2>
        {caps ? (
          <div className="mt-2">
            <Row label="Platform" value={caps.platform} ok />
            <Row label="3D rendering (WebGL)" value={caps.webgl ? 'Available' : 'Unavailable'} ok={caps.webgl} />
            <Row label="Touch controls" value={caps.touch ? 'Available' : 'Keyboard + mouse'} ok />
            <Row label="Camera access (API)" value={caps.cameraApi ? 'Available' : 'Unavailable'} ok={caps.cameraApi} />
            <Row
              label="Tracked AR (WebXR)"
              value={caps.webxrAr ? 'Supported' : 'Not on this device — camera mode used'}
              ok={Boolean(caps.webxrAr)}
            />
          </div>
        ) : (
          <p className="mt-3 text-sm text-arena-muted">Checking this device…</p>
        )}
      </section>

      {mode !== 'multiplayer' && (
        <button
          type="button"
          onClick={enter}
          className="clip-tag mt-6 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black transition hover:bg-cyan-300 sm:w-auto sm:px-12"
        >
          {mode === 'single' && 'ENTER SINGLE MODE'}
          {mode === 'arena' && 'ENTER ARENA PRACTICE'}
        </button>
      )}
    </main>
  );
}
