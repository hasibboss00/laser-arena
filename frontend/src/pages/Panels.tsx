import { useEffect, useState } from 'react';
import { playerLevel, useGameStore, type Quality } from '../stores/useGameStore';
import { checkServer, type ServerStatus } from '../services/serverStatus';

function Shell({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 pb-10 sm:px-6">
      <h1 className="mt-8 text-3xl font-black tracking-wide sm:text-4xl">{title}</h1>
      <p className="mt-2 text-sm text-arena-muted">{sub}</p>
      <div className="mt-6">{children}</div>
    </main>
  );
}

export function FriendsPage() {
  const username = useGameStore((s) => s.username);
  const [server, setServer] = useState<ServerStatus>({ state: 'checking' });
  const [copied, setCopied] = useState(false);

  const refresh = () => {
    setServer({ state: 'checking' });
    checkServer().then(setServer);
  };
  useEffect(refresh, []);

  return (
    <Shell title="FRIENDS" sub="Private rooms and invites run through the multiplayer server. No fake players, ever.">
      <section className="border border-arena-line bg-arena-panel p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-[10px] font-bold tracking-mega text-arena-muted">MULTIPLAYER SERVER</p>
            <p className="mt-1 text-lg font-extrabold">
              {server.state === 'checking' && 'Checking…'}
              {server.state === 'online' && `Online · ${server.playersOnline} connected`}
              {server.state === 'offline' && 'Offline right now'}
              {server.state === 'not-configured' && 'Not connected yet'}
            </p>
            <p className="mt-1 text-sm text-arena-muted">
              {server.state === 'online'
                ? 'Room creation opens with the multiplayer phase.'
                : 'Offline practice stays available while the server is unreachable.'}
            </p>
          </div>
          <button type="button" onClick={refresh} className="border border-arena-cyan/60 px-5 py-2.5 text-[12px] font-black tracking-[0.18em] text-arena-cyan">
            CHECK AGAIN
          </button>
        </div>
        <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-arena-line pt-5">
          <p className="text-sm text-arena-muted">
            Your callsign: <span className="font-bold text-arena-text">{username}</span>
          </p>
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(`Join me in LASER ARENA — my callsign is ${username}.`);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
            className="bg-arena-cyan px-5 py-2.5 text-[12px] font-black tracking-[0.18em] text-black"
          >
            {copied ? 'COPIED' : 'COPY INVITE TEXT'}
          </button>
        </div>
      </section>
    </Shell>
  );
}

export function LeaderboardPage() {
  const username = useGameStore((s) => s.username);
  const stats = useGameStore((s) => s.stats);
  return (
    <Shell title="LEADERBOARD" sub="Rankings come from real stored match results only.">
      {stats.matches === 0 ? (
        <section className="border border-arena-line bg-arena-panel p-8 text-center">
          <p className="text-lg font-extrabold tracking-wide">NO RANKED MATCHES YET</p>
          <p className="mx-auto mt-2 max-w-md text-sm text-arena-muted">
            Play your first match and your real record appears here. Empty means empty — no invented
            rankings.
          </p>
        </section>
      ) : (
        <section className="border border-arena-line bg-arena-panel">
          <div className="flex items-center justify-between p-5">
            <p className="font-bold">1 · {username}</p>
            <p className="font-extrabold text-arena-cyan">{stats.xp} XP</p>
          </div>
        </section>
      )}
    </Shell>
  );
}

const avatarColors = ['#22d3ee', '#38bdf8', '#f97316', '#a3e635', '#facc15', '#e879f9'];

export function ProfilePage() {
  const username = useGameStore((s) => s.username);
  const setUsername = useGameStore((s) => s.setUsername);
  const avatarColor = useGameStore((s) => s.avatarColor);
  const setAvatarColor = useGameStore((s) => s.setAvatarColor);
  const stats = useGameStore((s) => s.stats);
  const [draft, setDraft] = useState(username);
  const [saved, setSaved] = useState(false);
  const accuracy = stats.shots > 0 ? Math.round((stats.hits / stats.shots) * 100) : 0;
  const winRate = stats.matches > 0 ? Math.round((stats.wins / stats.matches) * 100) : 0;

  return (
    <Shell title="PROFILE" sub="Guest profile stored on this device. Accounts sync later through the server.">
      <section className="border border-arena-line bg-arena-panel p-5 sm:p-6">
        <div className="flex items-center gap-4">
          <span className="grid h-16 w-16 place-items-center text-2xl font-black text-black" style={{ background: avatarColor }}>
            {username.charAt(0).toUpperCase()}
          </span>
          <div>
            <p className="text-xl font-extrabold">{username}</p>
            <p className="text-sm text-arena-muted">
              Level {playerLevel(stats.xp)} · {stats.xp} XP · Guest
            </p>
          </div>
        </div>

        <label className="mt-6 block text-[11px] font-bold tracking-mega text-arena-muted" htmlFor="callsign">
          CALLSIGN
        </label>
        <div className="mt-2 flex gap-2">
          <input
            id="callsign"
            value={draft}
            maxLength={18}
            onChange={(e) => {
              setDraft(e.target.value.toUpperCase().replace(/[^A-Z0-9 _-]/g, ''));
              setSaved(false);
            }}
            className="min-w-0 flex-1 border border-arena-line bg-arena-bg px-4 py-3 font-bold tracking-wide"
          />
          <button
            type="button"
            onClick={() => {
              setUsername(draft);
              setSaved(true);
            }}
            className="shrink-0 bg-arena-cyan px-5 text-[12px] font-black tracking-[0.18em] text-black"
          >
            {saved ? 'SAVED' : 'SAVE'}
          </button>
        </div>

        <p className="mt-6 text-[11px] font-bold tracking-mega text-arena-muted">AVATAR COLOR</p>
        <div className="mt-2 flex gap-2">
          {avatarColors.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={`Avatar color ${color}`}
              onClick={() => setAvatarColor(color)}
              className={`h-10 w-10 border-2 ${avatarColor === color ? 'border-white' : 'border-transparent'}`}
              style={{ background: color }}
            />
          ))}
        </div>
      </section>

      <section className="mt-4 grid grid-cols-2 border border-arena-line bg-arena-panel sm:grid-cols-3">
        {[
          ['MATCHES', stats.matches],
          ['WINS', stats.wins],
          ['LOSSES', stats.losses],
          ['ELIMINATIONS', stats.eliminations],
          ['ACCURACY', `${accuracy}%`],
          ['WIN RATE', `${winRate}%`],
        ].map(([label, value]) => (
          <div key={label} className="border-arena-line p-4 odd:border-r sm:[&:not(:nth-child(3n))]:border-r">
            <p className="text-[10px] font-bold tracking-mega text-arena-muted">{label}</p>
            <p className="mt-1 text-xl font-extrabold">{value}</p>
          </div>
        ))}
      </section>
    </Shell>
  );
}

function Slider({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label className="block py-3">
      <span className="flex justify-between text-sm">
        <span className="text-arena-muted">{label}</span>
        <span className="font-bold">{value}%</span>
      </span>
      <input
        type="range"
        min={0}
        max={100}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-2 w-full accent-cyan-400"
      />
    </label>
  );
}

export function SettingsPage() {
  const quality = useGameStore((s) => s.quality);
  const setQuality = useGameStore((s) => s.setQuality);
  const masterVolume = useGameStore((s) => s.masterVolume);
  const sfxVolume = useGameStore((s) => s.sfxVolume);
  const musicVolume = useGameStore((s) => s.musicVolume);
  const setVolume = useGameStore((s) => s.setVolume);
  const muted = useGameStore((s) => s.muted);
  const setMuted = useGameStore((s) => s.setMuted);
  const sensitivity = useGameStore((s) => s.sensitivity);
  const setSensitivity = useGameStore((s) => s.setSensitivity);
  const resetProfile = useGameStore((s) => s.resetProfile);
  const [confirmReset, setConfirmReset] = useState(false);

  return (
    <Shell title="SETTINGS" sub="Saved on this device and applied immediately.">
      <section className="border border-arena-line bg-arena-panel p-5 sm:p-6">
        <h2 className="text-[11px] font-bold tracking-mega text-arena-muted">GRAPHICS QUALITY</h2>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {(['low', 'medium', 'high'] as Quality[]).map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => setQuality(q)}
              className={`py-3 text-[12px] font-black tracking-[0.18em] ${
                quality === q ? 'bg-arena-cyan text-black' : 'border border-arena-line text-arena-muted'
              }`}
            >
              {q.toUpperCase()}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-arena-muted">Low keeps weaker phones smooth. High sharpens rendering on stronger hardware.</p>

        <h2 className="mt-7 text-[11px] font-bold tracking-mega text-arena-muted">AUDIO</h2>
        <div className="divide-y divide-arena-line">
          <Slider label="Master volume" value={masterVolume} onChange={(v) => setVolume('masterVolume', v)} />
          <Slider label="Sound effects" value={sfxVolume} onChange={(v) => setVolume('sfxVolume', v)} />
          <Slider label="Music" value={musicVolume} onChange={(v) => setVolume('musicVolume', v)} />
        </div>
        <button
          type="button"
          onClick={() => setMuted(!muted)}
          className={`mt-2 px-5 py-2.5 text-[12px] font-black tracking-[0.18em] ${
            muted ? 'bg-arena-warn text-black' : 'border border-arena-line text-arena-muted'
          }`}
        >
          {muted ? 'MUTED — TAP TO UNMUTE' : 'MUTE ALL'}
        </button>

        <h2 className="mt-7 text-[11px] font-bold tracking-mega text-arena-muted">CONTROLS</h2>
        <Slider label="Aim sensitivity" value={sensitivity} onChange={setSensitivity} />

        <h2 className="mt-7 text-[11px] font-bold tracking-mega text-arena-warn">PROFILE</h2>
        {confirmReset ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                resetProfile();
                setConfirmReset(false);
              }}
              className="bg-arena-warn px-5 py-2.5 text-[12px] font-black tracking-[0.18em] text-black"
            >
              YES, RESET EVERYTHING
            </button>
            <button type="button" onClick={() => setConfirmReset(false)} className="border border-arena-line px-5 py-2.5 text-[12px] font-black tracking-[0.18em]">
              CANCEL
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmReset(true)}
            className="mt-3 border border-arena-warn/60 px-5 py-2.5 text-[12px] font-black tracking-[0.18em] text-arena-warn"
          >
            RESET GUEST PROFILE
          </button>
        )}
      </section>
    </Shell>
  );
}
