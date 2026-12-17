import { Suspense, lazy, useEffect, useState } from 'react';
import { useGameStore, type GameMode } from '../stores/useGameStore';
import { checkServer, type ServerStatus } from '../services/serverStatus';

const HeroScene = lazy(() => import('../components/HeroScene'));

function ModeCard({
  mode,
  title,
  line,
  detail,
  accent,
}: {
  mode: GameMode;
  title: string;
  line: string;
  detail: string;
  accent: string;
}) {
  const selected = useGameStore((s) => s.mode === mode);
  const setMode = useGameStore((s) => s.setMode);
  const setPage = useGameStore((s) => s.setPage);
  return (
    <button
      type="button"
      onClick={() => {
        setMode(mode);
        setPage('play');
      }}
      className={`clip-tag group w-full border bg-arena-panel p-5 text-left transition hover:bg-arena-panel-2 ${
        selected ? 'border-arena-cyan/70' : 'border-arena-line'
      }`}
    >
      <span className="text-[10px] font-bold tracking-mega" style={{ color: accent }}>
        {line}
      </span>
      <span className="mt-2 block text-2xl font-extrabold tracking-wide">{title}</span>
      <span className="mt-2 block text-sm leading-relaxed text-arena-muted">{detail}</span>
      <span className="mt-4 block text-[12px] font-bold tracking-[0.2em] text-arena-cyan">
        SELECT MODE →
      </span>
    </button>
  );
}

export default function HomePage() {
  const setPage = useGameStore((s) => s.setPage);
  const stats = useGameStore((s) => s.stats);
  const [server, setServer] = useState<ServerStatus>({ state: 'checking' });

  useEffect(() => {
    let alive = true;
    checkServer().then((status) => {
      if (alive) setServer(status);
    });
    return () => {
      alive = false;
    };
  }, []);

  const accuracy = stats.shots > 0 ? Math.round((stats.hits / stats.shots) * 100) : 0;

  return (
    <main className="mx-auto w-full max-w-7xl px-4 pb-10 sm:px-6">
      <section className="relative mt-4 min-h-[430px] overflow-hidden border border-arena-line bg-arena-bg sm:min-h-[500px]">
        <Suspense fallback={<div className="absolute inset-0 grid place-items-center text-arena-muted">LOADING ARENA…</div>}>
          <HeroScene />
        </Suspense>
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-arena-bg via-transparent to-transparent" />
        <div className="relative z-10 flex min-h-[430px] flex-col justify-end p-5 sm:min-h-[500px] sm:p-9">
          <p className="rise text-[11px] font-bold tracking-mega text-arena-cyan">ENTER THE ARENA</p>
          <h1 className="rise mt-2 text-5xl font-black leading-[0.95] tracking-tight sm:text-7xl">
            LASER
            <br />
            ARENA
          </h1>
          <p className="rise mt-3 max-w-md text-sm leading-relaxed text-arena-muted sm:text-base">
            Laser tag in your browser. Stay where you are, turn your camera on, and shoot the
            enemies coming at you — or train in the 3D arena.
          </p>
          <div className="rise mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setPage('play')}
              className="clip-tag bg-arena-cyan px-8 py-3.5 text-sm font-black tracking-[0.22em] text-black transition hover:bg-cyan-300"
            >
              PLAY NOW
            </button>
            <span className="flex items-center gap-2 border border-arena-line bg-black/50 px-3 py-2 text-[11px] font-bold tracking-wider text-arena-muted">
              <span
                className={`h-2 w-2 rounded-full ${
                  server.state === 'online' ? 'pulse-dot bg-emerald-400' : 'bg-arena-warn'
                }`}
              />
              {server.state === 'checking' && 'CHECKING SERVER…'}
              {server.state === 'online' && `SERVER ONLINE · ${server.playersOnline} CONNECTED`}
              {server.state === 'offline' && 'SERVER OFFLINE · PRACTICE AVAILABLE'}
              {server.state === 'not-configured' && 'OFFLINE PRACTICE AVAILABLE'}
            </span>
          </div>
        </div>
      </section>

      <section className="mt-4 grid gap-4 md:grid-cols-3" aria-label="Game modes">
        <ModeCard
          mode="single"
          title="SINGLE MODE"
          line="CAMERA · STAY IN PLACE"
          detail="Your rear camera turns on and enemies spawn around you from random directions. Turn the phone to aim, tap FIRE to eliminate them. No walking needed."
          accent="#22d3ee"
        />
        <ModeCard
          mode="arena"
          title="ARENA PRACTICE"
          line="3D ARENA · NO CAMERA"
          detail="Full first-person arena combat against AI opponents. Joystick and drag-aim on phones, WASD and mouse on desktop."
          accent="#38bdf8"
        />
        <ModeCard
          mode="multiplayer"
          title="MULTIPLAYER"
          line="1 VS 1 · 2 VS 2 · 4 VS 4"
          detail="Team matches with real players through online rooms. Rooms are opening next — no fake players, ever."
          accent="#f97316"
        />
      </section>

      <section className="mt-4 grid grid-cols-2 border border-arena-line bg-arena-panel sm:grid-cols-4" aria-label="Your statistics">
        {[
          ['MATCHES', String(stats.matches)],
          ['ELIMINATIONS', String(stats.eliminations)],
          ['ACCURACY', `${accuracy}%`],
          ['TOTAL XP', String(stats.xp)],
        ].map(([label, value], i) => (
          <div key={label} className={`p-4 sm:p-5 ${i > 0 ? 'border-l border-arena-line' : ''} ${i >= 2 ? 'max-sm:border-t max-sm:border-arena-line' : ''} ${i === 2 ? 'max-sm:border-l-0' : ''}`}>
            <p className="text-[10px] font-bold tracking-mega text-arena-muted">{label}</p>
            <p className="mt-1 text-2xl font-extrabold">{value}</p>
          </div>
        ))}
      </section>

      <p className="mt-4 text-center text-[11px] font-semibold tracking-wider text-arena-muted">
        {stats.matches === 0 ? 'NO MATCHES PLAYED YET — YOUR RECORD STARTS IN THE ARENA.' : 'KEEP THE STREAK GOING, OPERATOR.'}
      </p>
    </main>
  );
}
