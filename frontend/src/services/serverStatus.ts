export type ServerStatus =
  | { state: 'checking' }
  | { state: 'online'; playersOnline: number }
  | { state: 'offline' }
  | { state: 'not-configured' };

const apiUrl = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '');

export async function checkServer(): Promise<ServerStatus> {
  if (!apiUrl) return { state: 'not-configured' };
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 6000);
    const response = await fetch(`${apiUrl}/health`, { signal: controller.signal });
    window.clearTimeout(timer);
    if (!response.ok) return { state: 'offline' };
    const data = (await response.json()) as { playersOnline?: number };
    return { state: 'online', playersOnline: data.playersOnline ?? 0 };
  } catch {
    return { state: 'offline' };
  }
}
