const { EventEmitter } = require('events');

// Game keyboard layout (Soul's Remnant):
//   white keys  A S D F G H J  ->  C D E F G A B
//   sharps       W E   T Y U   ->  C# D#  F# G# A#
//   Z = octave down, X = octave up, octaves -1..2 (start 0)
const NOTE_VK = [
  0x41, // C  -> A
  0x57, // C# -> W
  0x53, // D  -> S
  0x45, // D# -> E
  0x44, // E  -> D
  0x46, // F  -> F
  0x54, // F# -> T
  0x47, // G  -> G
  0x59, // G# -> Y
  0x48, // A  -> H
  0x55, // A# -> U
  0x4A, // B  -> J
];
const VK_Z = 0x5A;
const VK_X = 0x58;

// In-game octave 0 C maps to MIDI 60 (C4). Playable range: octave -1..2.
const RANGE_LOW = 48;  // C3
const RANGE_HIGH = 95; // B6

const OCT_PRESS = 0.020;    // octave key held for 20ms
const OCT_GAP = 0.022;      // gap between octave presses
const MIN_NOTE_HOLD = 0.03; // never hold a note key shorter than this
const RETRIGGER_GAP = 0.012;
const CHORD_WINDOW = 0.012; // notes within 12ms are one chord

function chooseTranspose(notes) {
  let best = 0, bestScore = -1;
  for (let s = -36; s <= 36; s++) {
    let inRange = 0;
    for (const n of notes) {
      const m = n.midi + s;
      if (m >= RANGE_LOW && m <= RANGE_HIGH) inRange++;
    }
    // prefer whole-octave shifts, then small shifts
    const score = inRange * 1000 - (s % 12 === 0 ? 0 : 300) - Math.abs(s);
    if (score > bestScore) { bestScore = score; best = s; }
  }
  return best;
}

// Build a flat, time-ordered action list from parsed MIDI notes.
// Actions: {t, type:'down'|'up', vk, oct} — oct records octave state at that moment
// so pause/seek can restore it.
function buildActions(notes, transpose) {
  const mapped = [];
  for (const n of notes) {
    let m = n.midi + transpose;
    while (m < RANGE_LOW) m += 12;
    while (m > RANGE_HIGH) m -= 12;
    mapped.push({
      t: n.time,
      dur: Math.max(n.duration || 0.1, MIN_NOTE_HOLD),
      oct: Math.floor((m - RANGE_LOW) / 12) - 1,
      vk: NOTE_VK[(m - RANGE_LOW) % 12],
    });
  }
  mapped.sort((a, b) => a.t - b.t);

  // group into chords
  const groups = [];
  for (const n of mapped) {
    const g = groups[groups.length - 1];
    if (g && n.t - g.t <= CHORD_WINDOW) g.notes.push(n);
    else groups.push({ t: n.t, notes: [n] });
  }

  const actions = [];
  const active = new Map(); // key `${oct}:${vk}` -> down action (its .end is mutable)
  let curOct = groups.length ? groups[0].notes[0].oct : 0;
  const startOct = curOct;
  let cursor = 0; // earliest time the next physical action may happen

  const emitOctaveSwitch = (toOct, wantedTime) => {
    const presses = Math.abs(toOct - curOct);
    const vk = toOct > curOct ? VK_X : VK_Z;
    let t = Math.max(wantedTime - presses * (OCT_PRESS + OCT_GAP), cursor);
    // release everything held before changing octave, otherwise pitches shift
    for (const [, act] of active) act.end = Math.min(act.end, t - 0.005);
    active.clear();
    for (let i = 0; i < presses; i++) {
      actions.push({ t, type: 'down', vk, oct: curOct });
      actions.push({ t: t + OCT_PRESS, type: 'up', vk, oct: curOct });
      t += OCT_PRESS + OCT_GAP;
    }
    curOct = toOct;
    cursor = t;
  };

  for (const g of groups) {
    // finalize holds that ended before this chord
    for (const [k, act] of active) {
      if (act.end <= g.t) active.delete(k);
    }
    // play the chord octave-by-octave, nearest octave first
    const byOct = new Map();
    for (const n of g.notes) {
      if (!byOct.has(n.oct)) byOct.set(n.oct, []);
      byOct.get(n.oct).push(n);
    }
    const octs = [...byOct.keys()].sort(
      (a, b) => Math.abs(a - curOct) - Math.abs(b - curOct)
    );
    for (const oct of octs) {
      if (oct !== curOct) emitOctaveSwitch(oct, g.t);
      const t = Math.max(g.t, cursor);
      for (const n of byOct.get(oct)) {
        const key = oct + ':' + n.vk;
        const prev = active.get(key);
        if (prev) prev.end = Math.min(prev.end, t - RETRIGGER_GAP);
        const act = { t, type: 'down', vk: n.vk, oct, end: t + n.dur };
        active.set(key, act);
        actions.push(act);
      }
      cursor = Math.max(cursor, t + 0.001);
    }
  }

  // materialize key-ups from the (possibly truncated) hold ends
  const ups = [];
  for (const a of actions) {
    if (a.type === 'down' && a.end !== undefined) {
      ups.push({ t: Math.max(a.end, a.t + 0.005), type: 'up', vk: a.vk, oct: a.oct });
    }
  }
  actions.push(...ups);
  actions.sort((a, b) => a.t - b.t);
  return { actions, startOct };
}

class Player extends EventEmitter {
  constructor(keyio) {
    super();
    this.keyio = keyio;
    this.state = 'idle';
    this.actions = [];
    this.startOct = 0;
    this.duration = 0;
    this.speed = 1.0;
    this.pos = 0;       // song time in seconds
    this.idx = 0;       // next action index
    this.anchor = 0;    // wall clock ms corresponding to pos=idx dispatch origin
    this.timer = null;
    this.progressTimer = null;
  }

  load(notes) {
    this.stopInternal();
    const transpose = chooseTranspose(notes);
    const { actions, startOct } = buildActions(notes, transpose);
    this.actions = actions;
    this.startOct = startOct;
    this.duration = actions.length ? actions[actions.length - 1].t : 0;
    this.pos = 0;
    this.idx = 0;
    return { transpose, duration: this.duration, noteCount: notes.length };
  }

  // Bring the game to a known octave: hammer Z to the floor (-1), then X up.
  _octaveResetActions(oct) {
    const seq = [];
    let t = 0;
    for (let i = 0; i < 4; i++) {
      seq.push({ t, vk: VK_Z, down: true });
      seq.push({ t: t + OCT_PRESS, vk: VK_Z, down: false });
      t += OCT_PRESS + OCT_GAP;
    }
    for (let i = 0; i < oct + 1; i++) {
      seq.push({ t, vk: VK_X, down: true });
      seq.push({ t: t + OCT_PRESS, vk: VK_X, down: false });
      t += OCT_PRESS + OCT_GAP;
    }
    return { seq, len: t + 0.05 };
  }

  _octaveAt(idx) {
    if (idx <= 0 || this.actions.length === 0) return this.startOct;
    return this.actions[Math.min(idx, this.actions.length) - 1].oct;
  }

  play() {
    if (this.state === 'playing' || !this.actions.length) return;
    const targetOct = this._octaveAt(this.idx);
    const { seq, len } = this._octaveResetActions(targetOct);
    const token = (this._playToken = (this._playToken || 0) + 1);
    for (const s of seq) {
      setTimeout(() => {
        if (this._playToken !== token || this.state !== 'playing') return;
        if (s.down) this.keyio.keyDown(s.vk); else this.keyio.keyUp(s.vk);
      }, s.t * 1000);
    }
    this.state = 'playing';
    this.anchor = Date.now() + len * 1000 - (this.pos / this.speed) * 1000;
    this._scheduleNext();
    this.progressTimer = setInterval(() => {
      if (this.state === 'playing') {
        this.pos = Math.max(0, (Date.now() - this.anchor) / 1000 * this.speed);
        this.emit('progress', { pos: Math.min(this.pos, this.duration), duration: this.duration });
      }
    }, 250);
    this.emit('state', this.state);
  }

  _scheduleNext() {
    if (this.timer) clearTimeout(this.timer);
    if (this.idx >= this.actions.length) {
      this._finish();
      return;
    }
    const next = this.actions[this.idx];
    const wall = this.anchor + (next.t / this.speed) * 1000;
    this.timer = setTimeout(() => this._dispatch(), Math.max(0, wall - Date.now()));
  }

  _dispatch() {
    const now = Date.now();
    while (this.idx < this.actions.length) {
      const a = this.actions[this.idx];
      const wall = this.anchor + (a.t / this.speed) * 1000;
      if (wall > now + 2) break;
      if (a.type === 'down') this.keyio.keyDown(a.vk);
      else this.keyio.keyUp(a.vk);
      this.idx++;
    }
    this._scheduleNext();
  }

  _finish() {
    if (this.state === 'idle') return;
    this.state = 'idle';
    this._clearTimers();
    this.keyio.releaseAll();
    this.pos = 0;
    this.idx = 0;
    this.emit('state', this.state);
    this.emit('ended');
  }

  pause() {
    if (this.state !== 'playing') return;
    this.pos = Math.max(0, (Date.now() - this.anchor) / 1000 * this.speed);
    this.state = 'paused';
    this._clearTimers();
    this.keyio.releaseAll();
    this.emit('state', this.state);
    this.emit('progress', { pos: this.pos, duration: this.duration });
  }

  resume() {
    if (this.state !== 'paused') return;
    this.state = 'idle'; // let play() take over
    this._seekIdx(this.pos);
    this.play();
  }

  seek(pos) {
    const wasPlaying = this.state === 'playing';
    this._clearTimers();
    this.keyio.releaseAll();
    this.pos = Math.max(0, Math.min(pos, this.duration));
    this._seekIdx(this.pos);
    if (wasPlaying) {
      this.state = 'idle';
      this.play();
    } else {
      this.state = this.actions.length ? 'paused' : 'idle';
      this.emit('state', this.state);
      this.emit('progress', { pos: this.pos, duration: this.duration });
    }
  }

  _seekIdx(pos) {
    let i = 0;
    while (i < this.actions.length && this.actions[i].t < pos) i++;
    // skip orphaned key-ups right at the boundary; everything is already released
    while (i < this.actions.length && this.actions[i].type === 'up' && this.actions[i].t - pos < 0.5) i++;
    this.idx = i;
  }

  setSpeed(speed) {
    speed = Math.max(0.25, Math.min(3, speed));
    if (this.state === 'playing') {
      this.pos = Math.max(0, (Date.now() - this.anchor) / 1000 * this.speed);
      this.speed = speed;
      this.anchor = Date.now() - (this.pos / this.speed) * 1000;
      this._scheduleNext();
    } else {
      this.speed = speed;
    }
  }

  stop() {
    this.stopInternal();
    this.emit('state', this.state);
    this.emit('progress', { pos: 0, duration: this.duration });
  }

  stopInternal() {
    this._clearTimers();
    if (this.keyio) this.keyio.releaseAll();
    this.state = 'idle';
    this.pos = 0;
    this.idx = 0;
  }

  _clearTimers() {
    this._playToken = (this._playToken || 0) + 1;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.progressTimer) { clearInterval(this.progressTimer); this.progressTimer = null; }
  }
}

module.exports = { Player, chooseTranspose, RANGE_LOW, RANGE_HIGH, NOTE_VK, VK_Z, VK_X };
