import { useGameStore } from '../stores/useGameStore';

/** Synthesized game audio — no external files. Created after a user gesture. */
export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private ambience: OscillatorNode | null = null;
  private ambienceGain: GainNode | null = null;

  init() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this.applyVolume();
    // Low arena hum, tied to the music volume setting.
    this.ambience = this.ctx.createOscillator();
    this.ambience.type = 'sine';
    this.ambience.frequency.value = 58;
    this.ambienceGain = this.ctx.createGain();
    this.ambienceGain.gain.value = 0.012;
    this.ambience.connect(this.ambienceGain).connect(this.master);
    this.ambience.start();
  }

  private applyVolume() {
    if (!this.ctx || !this.master) return;
    const s = useGameStore.getState();
    const v = s.muted ? 0 : (s.masterVolume / 100) * 0.9;
    this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
    if (this.ambienceGain) {
      this.ambienceGain.gain.setTargetAtTime(0.012 * (s.musicVolume / 50), this.ctx.currentTime, 0.1);
    }
  }

  private sfxGain(scale = 1, pan = 0): GainNode | null {
    if (!this.ctx || !this.master) return null;
    this.applyVolume();
    const s = useGameStore.getState();
    const g = this.ctx.createGain();
    g.gain.value = (s.sfxVolume / 100) * scale;
    if (pan !== 0 && typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, pan));
      g.connect(panner).connect(this.master);
    } else {
      g.connect(this.master);
    }
    return g;
  }

  private sweep(from: number, to: number, dur: number, type: OscillatorType, vol: number, pan = 0) {
    if (!this.ctx) return;
    const out = this.sfxGain(vol, pan);
    if (!out) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(30, to), t + dur);
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(1, t);
    env.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(env).connect(out);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  private tone(freq: number, dur: number, type: OscillatorType, vol: number, delay = 0, pan = 0) {
    if (!this.ctx) return;
    const out = this.sfxGain(vol, pan);
    if (!out) return;
    const t = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const env = this.ctx.createGain();
    env.gain.setValueAtTime(1, t);
    env.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(env).connect(out);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  shoot() { this.sweep(920, 210, 0.14, 'square', 0.16); }
  enemyShoot(pan = 0) { this.sweep(540, 170, 0.13, 'sawtooth', 0.07, pan); }
  rapidShoot() { this.sweep(1250, 420, 0.08, 'square', 0.11); }
  /** Short directional cue: an enemy entered / is moving on that side. */
  warning(pan = 0) { this.tone(880, 0.09, 'sine', 0.14, 0, pan); this.tone(880, 0.09, 'sine', 0.1, 0.14, pan); }
  footstep(pan = 0) { this.sweep(140, 70, 0.07, 'sine', 0.1, pan); }
  droneEnter(pan = 0) { this.sweep(300, 720, 0.5, 'sawtooth', 0.06, pan); }
  droneCharge(pan = 0) { this.sweep(500, 1500, 0.8, 'sine', 0.13, pan); }
  droneShoot(pan = 0) { this.sweep(980, 300, 0.11, 'sawtooth', 0.09, pan); }
  place() { this.tone(520, 0.08, 'triangle', 0.16); this.tone(780, 0.12, 'triangle', 0.16, 0.08); }
  hit() { this.tone(1320, 0.07, 'sine', 0.18); }
  elimination() { this.tone(660, 0.12, 'triangle', 0.22); this.tone(990, 0.18, 'triangle', 0.22, 0.09); }
  hurt() { this.sweep(180, 70, 0.16, 'sine', 0.3); }
  reload() { this.tone(340, 0.05, 'square', 0.1); this.tone(520, 0.05, 'square', 0.1, 0.55); this.tone(760, 0.07, 'square', 0.12, 1.05); }
  empty() { this.tone(220, 0.05, 'square', 0.08); }
  start() { this.tone(523, 0.14, 'triangle', 0.2); this.tone(784, 0.2, 'triangle', 0.2, 0.13); }
  end(win: boolean) {
    if (win) { this.tone(659, 0.16, 'triangle', 0.22); this.tone(880, 0.16, 'triangle', 0.22, 0.15); this.tone(1318, 0.3, 'triangle', 0.22, 0.3); }
    else { this.tone(392, 0.2, 'triangle', 0.2); this.tone(262, 0.34, 'triangle', 0.2, 0.18); }
  }

  dispose() {
    try { this.ambience?.stop(); } catch { /* already stopped */ }
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
    this.master = null;
  }
}
