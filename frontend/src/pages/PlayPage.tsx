import { useEffect, useState } from 'react';
import { useGameStore } from '../stores/useGameStore';
import { detectCapabilities, type DeviceCapabilities } from '../services/capabilities';

function Row({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <div className="flex items-center justify-between border-b border-arena-line py-3 last:border-b-0">
      <span className="text-sm text-arena-muted">{label}</span>
      <span className={`text-sm font-bold ${ok ? 'text-emerald-400' : 'text-arena-warn'}`}>{value}</span>
    </div>
  );
}

export default function PlayPage() {
  const mode = useGameStore((s) => s.mode);
  const setMode = useGameStore((s) => s.setMode);
  const setPage = useGameStore((s) => s.setPage);
  const [caps, setCaps] = useState<DeviceCapabilities | null>(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let alive = true;
    detectCapabilities().then((result) => {
      if (alive) setCaps(result);
    });
    return () => {
      alive = false;
    };
  }, []);

  const arReady = Boolean(caps?.webxrAr && caps?.cameraApi);

  return (
    <main className="mx-auto w-full max-w-5xl px-4 pb-10 sm:px-6">
      <h1 className="mt-8 text-3xl font-black tracking-wide sm:text-4xl">SELECT MODE</h1>
      <p className="mt-2 text-sm text-arena-muted">
        Your device is checked first. Nothing is promised that this browser cannot actually do.
      </p>

      <div className="mt-6 grid gap-4 md:grid-cols-2">
        <button
          type="button"
          onClick={() => {
            setMode('normal');
            setNotice('');
          }}
          className={`clip-tag border bg-arena-panel p-6 text-left transition ${
            mode === 'normal' ? 'border-arena-cyan' : 'border-arena-line hover:border-arena-muted'
          }`}
        >
          <p className="text-[10px] font-bold tracking-mega text-arena-cyan">3D ARENA · AI OPPONENTS</p>
          <p className="mt-2 text-2xl font-extrabold">NORMAL MODE</p>
          <p className="mt-2 text-sm leading-relaxed text-arena-muted">
            WASD + mouse on desktop. Joystick, aim area and fire button on touch screens.
          </p>
          <p className="mt-4 text-[12px] font-bold tracking-[0.2em]">
            {caps ? (caps.webgl ? 'READY ON THIS DEVICE' : 'WEBGL NOT AVAILABLE') : 'CHECKING DEVICE…'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setMode('ar');
            setNotice('');
          }}
          className={`clip-tag border bg-arena-panel p-6 text-left transition ${
            mode === 'ar' ? 'border-arena-warn' : 'border-arena-line hover:border-arena-muted'
          }`}
        >
          <p className="text-[10px] font-bold tracking-mega text-arena-warn">CAMERA · REAL WORLD</p>
          <p className="mt-2 text-2xl font-extrabold">AR MODE</p>
          <p className="mt-2 text-sm leading-relaxed text-arena-muted">
            WebXR surface tracking on supported Android devices. Camera-based fallback where true
            AR tracking is unavailable.
          </p>
          <p className="mt-4 text-[12px] font-bold tracking-[0.2em]">
            {caps ? (arReady ? 'AR SUPPORTED ON THIS DEVICE' : 'AR IS NOT AVAILABLE ON THIS DEVICE') : 'CHECKING DEVICE…'}
          </p>
        </button>
      </div>

      <section className="mt-4 border border-arena-line bg-arena-panel p-5 sm:p-6" aria-label="Device check">
        <h2 className="text-[11px] font-bold tracking-mega text-arena-muted">DEVICE CHECK</h2>
        {caps ? (
          <div className="mt-2">
            <Row label="Platform" value={caps.platform} ok />
            <Row label="3D rendering (WebGL)" value={caps.webgl ? 'Available' : 'Unavailable'} ok={caps.webgl} />
            <Row label="Touch controls" value={caps.touch ? 'Available' : 'Keyboard + mouse'} ok />
            <Row label="Camera access (API)" value={caps.cameraApi ? 'Available' : 'Unavailable'} ok={caps.cameraApi} />
            <Row label="WebXR immersive AR" value={caps.webxrAr ? 'Supported' : 'Not supported'} ok={Boolean(caps.webxrAr)} />
          </div>
        ) : (
          <p className="mt-3 text-sm text-arena-muted">Checking this device…</p>
        )}
      </section>

      {mode === 'ar' && caps && !arReady && (
        <div className="mt-4 border border-arena-warn/60 bg-arena-panel p-5">
          <p className="font-extrabold tracking-wide text-arena-warn">AR IS NOT AVAILABLE ON THIS DEVICE</p>
          <p className="mt-1 text-sm text-arena-muted">
            This browser cannot run tracked AR here. Normal Mode runs fully without a camera.
          </p>
          <button
            type="button"
            onClick={() => setMode('normal')}
            className="clip-tag mt-4 bg-arena-cyan px-6 py-3 text-[12px] font-black tracking-[0.2em] text-black"
          >
            SWITCH TO NORMAL MODE
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={() =>
          setNotice(
            mode === 'normal'
              ? 'Arena combat is the next build phase. Your mode and device check are saved.'
              : arReady
                ? 'AR placement is a later build phase. Your device passed the AR check.'
                : 'AR IS NOT AVAILABLE ON THIS DEVICE',
          )
        }
        className="clip-tag mt-6 w-full bg-arena-cyan py-4 text-sm font-black tracking-[0.25em] text-black transition hover:bg-cyan-300 sm:w-auto sm:px-12"
      >
        {mode === 'normal' ? 'ENTER NORMAL MODE' : 'ENTER AR MODE'}
      </button>
      {notice && (
        <p className="mt-4 border border-arena-line bg-arena-panel p-4 text-sm text-arena-muted" role="status">
          {notice}{' '}
          <button type="button" className="font-bold text-arena-cyan" onClick={() => setPage('settings')}>
            Adjust graphics in Settings
          </button>
        </p>
      )}
    </main>
  );
}
