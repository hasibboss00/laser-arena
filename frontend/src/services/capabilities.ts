export interface DeviceCapabilities {
  webgl: boolean;
  touch: boolean;
  cameraApi: boolean;
  webxrAr: boolean | null;
  platform: string;
}

function hasWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') ?? canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

function platformName(): string {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Android/i.test(ua)) return 'Android';
  return 'Desktop';
}

export async function detectCapabilities(): Promise<DeviceCapabilities> {
  let webxrAr: boolean | null = null;
  const xr = (navigator as Navigator & {
    xr?: { isSessionSupported: (mode: string) => Promise<boolean> };
  }).xr;
  if (xr?.isSessionSupported) {
    try {
      webxrAr = await xr.isSessionSupported('immersive-ar');
    } catch {
      webxrAr = false;
    }
  } else {
    webxrAr = false;
  }
  return {
    webgl: hasWebGL(),
    touch: 'ontouchstart' in window || navigator.maxTouchPoints > 0,
    cameraApi: Boolean(navigator.mediaDevices?.getUserMedia),
    webxrAr,
    platform: platformName(),
  };
}
