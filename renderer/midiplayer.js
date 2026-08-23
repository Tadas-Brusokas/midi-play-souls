// Plays parsed MIDI notes out of a real/virtual MIDI output device (Web MIDI API).
// The game sees the loopMIDI port as a plugged-in MIDI keyboard, so there are no
// octave switches, chords and full range work, and focus doesn't matter at all.
class MidiOutPlayer {
  constructor() {
    this.access = null;
    this.out = null;
    this.events = [];
    this.duration = 0;
    this.state = 'idle';
    this.speed = 1.0;
    this.pos = 0;
    this.idx = 0;
    this.anchor = 0;
    this.timer = null;
    this.sounding = new Set();
    this.onprogress = null;
    this.onstate = null;
    this.onended = null;
    this._progressCount = 0;
    this.LOOKAHEAD = 200; // ms scheduled ahead into the MIDI stack
  }

  async init() {
    if (this.access) return true;
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      return true;
    } catch (e) {
      console.error('Web MIDI unavailable:', e);
      return false;
    }
  }

  listOutputs() {
    if (!this.access) return [];
    return [...this.access.outputs.values()].map(o => ({ id: o.id, name: o.name }));
  }

  setOutput(id) {
    if (!this.access) return false;
    this.out = this.access.outputs.get(id) || null;
    return !!this.out;
  }

  onDevicesChanged(cb) {
    if (this.access) this.access.onstatechange = cb;
  }

  // Immediate chord for guitar mode: noteOn now, noteOff after durMs.
  // Fast same-pitch retriggers are common in speedy songs: if the pitch is
  // still sounding from a previous tap, cut it first and cancel its pending
  // noteOff, otherwise that stale noteOff would silence the new note.
  tap(midis, durMs, vel, fitRange, transpose) {
    if (!this.out) return;
    const out = this.out;
    if (!this._tapOffs) this._tapOffs = new Map(); // pitch -> pending off timer
    const v = Math.min(127, Math.max(1, Math.round(vel || 100)));
    const played = new Set();
    for (let m of midis) {
      m = m + (fitRange ? transpose : 0);
      if (fitRange) { while (m < 48) m += 12; while (m > 95) m -= 12; }
      if (m < 0 || m > 127 || played.has(m)) continue;
      played.add(m);
      const pending = this._tapOffs.get(m);
      if (pending) {
        clearTimeout(pending);
        this._tapOffs.delete(m);
        try { out.send([0x80, m, 0]); } catch (e) {}
      }
      try { out.send([0x90, m, v]); } catch (e) {}
    }
    const hold = Math.max(60, Math.min(durMs || 150, 1500));
    for (const m of played) {
      this._tapOffs.set(m, setTimeout(() => {
        this._tapOffs.delete(m);
        try { out.send([0x80, m, 0]); } catch (e) {}
      }, hold));
    }
  }

  // fitRange: fold notes into the game's playable octaves (-1..2 => MIDI 48..95)
  load(notes, transpose, fitRange) {
    this.stop();
    const recs = [];
    for (const n of notes) {
      let m = n.midi + (fitRange ? transpose : 0);
      if (fitRange) {
        while (m < 48) m += 12;
        while (m > 95) m -= 12;
      }
      if (m < 0 || m > 127) continue;
      const vel = Math.min(127, Math.max(1, Math.round((n.velocity || 0.8) * 127)));
      const dur = Math.max(n.duration || 0.1, 0.05);
      recs.push({ m, on: n.time, off: n.time + dur - 0.005, vel });
    }
    // same-pitch notes must not overlap (folding can collide pitches too):
    // truncate each note's off to just before the next note-on of that pitch
    recs.sort((a, b) => a.on - b.on);
    const lastOfPitch = new Map();
    for (const r of recs) {
      const prev = lastOfPitch.get(r.m);
      if (prev && prev.off > r.on - 0.01) {
        prev.off = Math.max(prev.on + 0.02, r.on - 0.01);
      }
      lastOfPitch.set(r.m, r);
    }
    const evs = [];
    for (const r of recs) {
      evs.push({ t: r.on, on: 1, m: r.m, vel: r.vel });
      evs.push({ t: Math.max(r.off, r.on + 0.02), on: 0, m: r.m, vel: 0 });
    }
    // note-offs before note-ons at equal times so retriggers work
    evs.sort((a, b) => a.t - b.t || a.on - b.on);
    this.events = evs;
    this.duration = evs.length ? evs[evs.length - 1].t : 0;
    this.pos = 0;
    this.idx = 0;
    return { duration: this.duration, noteCount: notes.length };
  }

  play() {
    if (this.state === 'playing' || !this.events.length || !this.out) return;
    this.state = 'playing';
    this.anchor = performance.now() + 120 - (this.pos / this.speed) * 1000;
    this.timer = setInterval(() => this._tick(), 50);
    this._tick();
    this._emitState();
  }

  _tick() {
    const now = performance.now();
    const horizon = now + this.LOOKAHEAD;
    while (this.idx < this.events.length) {
      const e = this.events[this.idx];
      const wall = this.anchor + (e.t / this.speed) * 1000;
      if (wall > horizon) break;
      const ts = Math.max(wall, now);
      try {
        if (e.on) { this.out.send([0x90, e.m, e.vel], ts); this.sounding.add(e.m); }
        else { this.out.send([0x80, e.m, 0], ts); this.sounding.delete(e.m); }
      } catch (err) { console.error(err); }
      this.idx++;
    }
    this.pos = Math.max(0, ((now - this.anchor) / 1000) * this.speed);
    if (++this._progressCount % 5 === 0) this._emitProgress();
    if (this.idx >= this.events.length && now > this.anchor + (this.duration / this.speed) * 1000 + 300) {
      this._finish();
    }
  }

  _flush() {
    if (!this.out) return;
    const out = this.out;
    try { if (typeof out.clear === 'function') out.clear(); } catch (e) {}
    const offsNow = () => {
      try {
        for (const m of this.sounding) out.send([0x80, m, 0]);
        out.send([0xB0, 123, 0]); // all notes off
      } catch (e) {}
    };
    offsNow();
    this.sounding.clear();
    // anything already handed to the MIDI stack inside the lookahead window will
    // still fire; silence it once it has
    setTimeout(() => {
      try {
        for (let m = 0; m < 128; m++) out.send([0x80, m, 0]);
        out.send([0xB0, 123, 0]);
      } catch (e) {}
    }, this.LOOKAHEAD + 80);
  }

  pause() {
    if (this.state !== 'playing') return;
    this.pos = Math.max(0, ((performance.now() - this.anchor) / 1000) * this.speed);
    this._stopTimer();
    this._flush();
    this.state = 'paused';
    this._emitState();
    this._emitProgress();
  }

  resume() {
    if (this.state !== 'paused') return;
    this.state = 'idle';
    this._seekIdx(this.pos);
    this.play();
  }

  stop() {
    const hadSomething = this.state !== 'idle';
    this._stopTimer();
    if (hadSomething) this._flush();
    this.state = 'idle';
    this.pos = 0;
    this.idx = 0;
    if (hadSomething) { this._emitState(); this._emitProgress(); }
  }

  seek(pos) {
    const wasPlaying = this.state === 'playing';
    this._stopTimer();
    this._flush();
    this.pos = Math.max(0, Math.min(pos, this.duration));
    this._seekIdx(this.pos);
    if (wasPlaying) {
      this.state = 'idle';
      this.play();
    } else {
      this.state = this.events.length ? 'paused' : 'idle';
      this._emitState();
      this._emitProgress();
    }
  }

  _seekIdx(pos) {
    let i = 0;
    // skip everything before pos; also skip note-offs for notes that never went on
    while (i < this.events.length && this.events[i].t < pos) i++;
    while (i < this.events.length && !this.events[i].on && this.events[i].t - pos < 0.5) i++;
    this.idx = i;
  }

  setSpeed(speed) {
    speed = Math.max(0.25, Math.min(3, speed));
    if (this.state === 'playing') {
      this.pos = Math.max(0, ((performance.now() - this.anchor) / 1000) * this.speed);
      this.speed = speed;
      this.anchor = performance.now() - (this.pos / this.speed) * 1000;
    } else {
      this.speed = speed;
    }
  }

  _finish() {
    this._stopTimer();
    this._flush();
    this.state = 'idle';
    this.pos = 0;
    this.idx = 0;
    this._emitState();
    if (this.onended) this.onended();
  }

  _stopTimer() {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  _emitProgress() {
    if (this.onprogress) {
      this.onprogress({ pos: Math.min(this.pos, this.duration), duration: this.duration });
    }
  }

  _emitState() {
    if (this.onstate) this.onstate(this.state);
  }
}
