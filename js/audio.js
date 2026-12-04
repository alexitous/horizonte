// Sonido generativo: un zumbido grave que se vuelve más denso y brillante al acercarte.
export class Drone {
  constructor() { this.on = false; this.ctx = null; }
  start() {
    if (!this.ctx) this.build();
    this.ctx.resume();
    this.on = true;
    this.master.gain.cancelScheduledValues(this.ctx.currentTime);
    this.master.gain.setTargetAtTime(0.55, this.ctx.currentTime, 0.8);
  }
  stop() {
    if (!this.ctx) return;
    this.on = false;
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.3);
  }
  build() {
    const ctx = (this.ctx = new (window.AudioContext || window.webkitAudioContext)());
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);

    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.Q.value = 6;
    this.filter.frequency.value = 200;
    const tone = ctx.createGain();
    tone.gain.value = 0.18;
    this.filter.connect(tone).connect(this.master);

    this.oscs = [
      [ 'sawtooth', 1,    0 ],
      [ 'sawtooth', 1.003, 0 ],
      [ 'sine',     0.5,  0 ],
      [ 'triangle', 1.5,  7 ],
    ].map(([type, mul, det]) => {
      const o = ctx.createOscillator();
      o.type = type; o.detune.value = det;
      o.connect(this.filter); o.start();
      return { o, mul };
    });

    // ruido marrón para el retumbo
    const len = ctx.sampleRate * 4, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5; }
    const noise = ctx.createBufferSource();
    noise.buffer = buf; noise.loop = true;
    this.nf = ctx.createBiquadFilter();
    this.nf.type = 'lowpass'; this.nf.frequency.value = 180;
    this.ng = ctx.createGain(); this.ng.gain.value = 0.2;
    noise.connect(this.nf).connect(this.ng).connect(this.master);
    noise.start();

    // LFO lento sobre el filtro
    const lfo = ctx.createOscillator(), lg = ctx.createGain();
    lfo.frequency.value = 0.07; lg.gain.value = 60;
    lfo.connect(lg).connect(this.filter.frequency); lfo.start();
  }
  update(r, fade) {
    if (!this.ctx || !this.on) return;
    const t = this.ctx.currentTime, c = Math.min(1, 1 / Math.max(r, 1));
    const f = 34 + 26 * c * c;
    this.oscs.forEach(({ o, mul }) => o.frequency.setTargetAtTime(f * mul, t, 0.25));
    this.filter.frequency.setTargetAtTime(110 + 1600 * Math.pow(c, 1.6), t, 0.25);
    this.ng.gain.setTargetAtTime((0.12 + 0.6 * c * c) * fade, t, 0.3);
    this.master.gain.setTargetAtTime(0.55 * (0.15 + 0.85 * fade), t, 0.3);
  }
}
