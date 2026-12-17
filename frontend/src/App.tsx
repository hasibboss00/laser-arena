import { Suspense, lazy } from 'react';
import TopNav from './components/TopNav';
import HomePage from './pages/HomePage';
import PlayPage from './pages/PlayPage';
import { FriendsPage, LeaderboardPage, ProfilePage, SettingsPage } from './pages/Panels';
import { useGameStore } from './stores/useGameStore';

const ArenaGame = lazy(() => import('./game/ArenaGame'));
const CameraGame = lazy(() => import('./game/CameraGame'));

export default function App() {
  const page = useGameStore((s) => s.page);
  if (page === 'game' || page === 'camera') {
    return (
      <Suspense
        fallback={
          <div className="grid min-h-dvh place-items-center bg-arena-bg text-arena-muted">
            LOADING ARENA…
          </div>
        }
      >
        {page === 'game' ? <ArenaGame /> : <CameraGame />}
      </Suspense>
    );
  }
  return (
    <div className="min-h-dvh bg-arena-bg text-arena-text">
      <TopNav />
      {page === 'home' && <HomePage />}
      {page === 'play' && <PlayPage />}
      {page === 'friends' && <FriendsPage />}
      {page === 'leaderboard' && <LeaderboardPage />}
      {page === 'profile' && <ProfilePage />}
      {page === 'settings' && <SettingsPage />}
      <footer
        className="border-t border-arena-line py-5 text-center text-[10px] font-bold tracking-mega text-arena-muted"
        style={{ paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))' }}
      >
        LASER ARENA · BROWSER LASER TAG
      </footer>
    </div>
  );
}
