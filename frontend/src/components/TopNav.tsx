import { playerLevel, useGameStore, type Page } from '../stores/useGameStore';

const links: { page: Page; label: string }[] = [
  { page: 'home', label: 'Home' },
  { page: 'play', label: 'Play' },
  { page: 'friends', label: 'Friends' },
  { page: 'leaderboard', label: 'Leaderboard' },
  { page: 'profile', label: 'Profile' },
  { page: 'settings', label: 'Settings' },
];

export default function TopNav() {
  const page = useGameStore((s) => s.page);
  const setPage = useGameStore((s) => s.setPage);
  const username = useGameStore((s) => s.username);
  const avatarColor = useGameStore((s) => s.avatarColor);
  const xp = useGameStore((s) => s.stats.xp);

  return (
    <header className="sticky top-0 z-40 border-b border-arena-line bg-arena-bg/90 backdrop-blur">
      <div
        className="mx-auto flex max-w-7xl items-center gap-3 px-4 sm:px-6"
        style={{ paddingTop: 'max(0.65rem, env(safe-area-inset-top))', paddingBottom: '0.65rem' }}
      >
        <button
          type="button"
          onClick={() => setPage('home')}
          className="flex shrink-0 items-center gap-2 text-left"
          aria-label="LASER ARENA home"
        >
          <span className="grid h-9 w-9 place-items-center border border-arena-cyan/60 text-arena-cyan">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="7" stroke="currentColor" strokeWidth="1.6" />
              <circle cx="12" cy="12" r="1.8" fill="currentColor" />
              <path d="M12 1v5M12 18v5M1 12h5M18 12h5" stroke="currentColor" strokeWidth="1.6" />
            </svg>
          </span>
          <span className="hidden leading-none min-[420px]:block">
            <span className="block text-[15px] font-extrabold tracking-[0.18em]">LASER ARENA</span>
            <span className="mt-1 block text-[9px] font-semibold tracking-mega text-arena-muted">ENTER THE ARENA</span>
          </span>
        </button>

        <nav className="mx-auto hidden items-center gap-1 lg:flex" aria-label="Main">
          {links.map((link) => (
            <button
              key={link.page}
              type="button"
              onClick={() => setPage(link.page)}
              className={`px-3 py-2 text-[13px] font-semibold tracking-wide transition ${
                page === link.page ? 'text-arena-cyan' : 'text-arena-muted hover:text-arena-text'
              }`}
            >
              {link.label.toUpperCase()}
            </button>
          ))}
        </nav>

        <button
          type="button"
          onClick={() => setPage('profile')}
          className="ml-auto flex items-center gap-2.5 border border-arena-line bg-arena-panel px-2.5 py-1.5 lg:ml-0"
        >
          <span
            className="grid h-8 w-8 shrink-0 place-items-center text-sm font-extrabold text-black"
            style={{ background: avatarColor }}
            aria-hidden="true"
          >
            {username.charAt(0).toUpperCase()}
          </span>
          <span className="hidden text-left leading-tight sm:block">
            <span className="block max-w-32 truncate text-[13px] font-bold">{username}</span>
            <span className="block text-[10px] font-semibold tracking-wider text-arena-muted">
              LEVEL {playerLevel(xp)} · {xp} XP
            </span>
          </span>
          <span className="pulse-dot h-2 w-2 rounded-full bg-emerald-400" aria-label="Online" />
        </button>
      </div>

      <nav className="flex justify-between border-t border-arena-line px-1 lg:hidden" aria-label="Main mobile">
        {links.map((link) => (
          <button
            key={link.page}
            type="button"
            onClick={() => setPage(link.page)}
            className={`flex-1 px-0.5 py-2.5 text-[10px] font-bold tracking-wide min-[420px]:text-[11px] ${
              page === link.page ? 'text-arena-cyan' : 'text-arena-muted'
            }`}
          >
            {link.label.toUpperCase()}
          </button>
        ))}
      </nav>
    </header>
  );
}
