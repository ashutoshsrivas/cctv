/**
 * A siren-style buzzer built on the Web Audio API — no audio file needed.
 *
 * The AudioContext must be created from a user gesture (browser autoplay
 * policy), so `prime()` is called from the "Start monitoring" click and the
 * context is kept alive for the session.
 */

const HIGH_HZ = 1040;
const LOW_HZ = 740;
const SWEEP_SECONDS = 0.35;
const PEAK_GAIN = 0.22;

export class Buzzer {
  private ctx: AudioContext | null = null;
  private osc: OscillatorNode | null = null;
  private gain: GainNode | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private high = true;

  /** Create/resume the AudioContext. Call this from a click handler. */
  async prime(): Promise<void> {
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!Ctor) throw new Error("Web Audio is not supported in this browser");
      this.ctx = new Ctor();
    }
    if (this.ctx.state === "suspended") await this.ctx.resume();
  }

  get isPlaying(): boolean {
    return this.osc !== null;
  }

  start(): void {
    if (!this.ctx || this.osc) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(PEAK_GAIN, now + 0.04);
    gain.connect(ctx.destination);

    const osc = ctx.createOscillator();
    osc.type = "square";
    osc.frequency.setValueAtTime(HIGH_HZ, now);
    osc.connect(gain);
    osc.start();

    this.gain = gain;
    this.osc = osc;
    this.high = true;

    // Alternate between two pitches for the classic two-tone alarm.
    this.timer = setInterval(() => {
      if (!this.ctx || !this.osc) return;
      this.high = !this.high;
      const target = this.high ? HIGH_HZ : LOW_HZ;
      this.osc.frequency.linearRampToValueAtTime(
        target,
        this.ctx.currentTime + 0.05,
      );
    }, SWEEP_SECONDS * 1000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!this.ctx || !this.osc || !this.gain) return;

    const now = this.ctx.currentTime;
    const osc = this.osc;
    const gain = this.gain;
    this.osc = null;
    this.gain = null;

    // Fade out to avoid an audible click, then tear the nodes down.
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + 0.08);
    osc.stop(now + 0.1);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
  }

  /** Release audio hardware entirely (component unmount). */
  async dispose(): Promise<void> {
    this.stop();
    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      await ctx.close().catch(() => undefined);
    }
  }
}
