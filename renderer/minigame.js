// Guitar-hero style manual play mode. Notes fall down 4 lanes; hitting a lane
// key (D F J K) in time plays the real chord in the game, pressing with no
// note nearby plays a random wrong note, missing plays nothing.
class Minigame {
  constructor() {
    this.LANES = 4;
    this.KEYS = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
    this.KEY_LABELS = ['D', 'F', 'J', 'K'];
    this.COLOR_POOL = ['#4caf50', '#e5533d', '#c9a24b', '#3f8cff',
                       '#9c5fd4', '#2bbfa8', '#e08c3a', '#d44f8e'];
    this.LANE_COLORS = this.COLOR_POOL.slice(0, 4);
    this.HIT_WINDOW = 130;   // ms
    this.PERFECT_WINDOW = 55;
    this.APPROACH = 1400;    // ms from top of highway to hit line
    this.LEAD_IN = 2500;     // ms before the first note

    this.open_ = false;
    this.chart = [];
    this.pitchLo = 60;
    this.pitchHi = 72;
    this.callbacks = {};
    this.popups = [];
    this.laneFlash = [0, 0, 0, 0];
    this.laneHeld = [false, false, false, false];

    this._keydown = e => this._onKeyDown(e);
    this._keyup = e => this._onKeyUp(e);
    this._resize = () => this._fitCanvas();
  }

  static keyLabel(code) {
    if (code.startsWith('Key')) return code.slice(3);
    if (code.startsWith('Digit')) return code.slice(5);
    if (code.startsWith('Numpad')) return 'N' + code.slice(6);
    const map = {
      Semicolon: ';', Comma: ',', Period: '.', Slash: '/', Quote: "'",
      BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`',
      Minus: '-', Equal: '=', Space: '␣',
      ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
      ShiftLeft: 'Sh', ShiftRight: 'Sh', ControlLeft: 'Ctl', AltLeft: 'Alt',
    };
    return map[code] || code.slice(0, 3);
  }

  // callbacks: { tap(midis, durMs), wrong(midi, durMs), closed(), hasNext(), next() }
  // keys: array of KeyboardEvent.code, one per lane (4-8 lanes)
  // style: 'bars' (falling rectangles) or 'circles' (osu-style: align circle onto ring)
  open(songName, notes, speed, callbacks, keys, style) {
    this.callbacks = callbacks;
    this.songName = songName;
    this.rawNotes = notes;
    this.speed = speed || 1;
    this.style = style === 'circles' ? 'circles' : 'bars';
    if (keys && keys.length >= 2) {
      this.KEYS = [...keys];
      this.LANES = keys.length;
      this.KEY_LABELS = keys.map(Minigame.keyLabel);
      this.LANE_COLORS = this.COLOR_POOL.slice(0, this.LANES);
      this.laneFlash = new Array(this.LANES).fill(0);
      this.laneHeld = new Array(this.LANES).fill(false);
    }
    this._buildChart(notes);
    this.open_ = true;

    document.getElementById('minigame').hidden = false;
    document.getElementById('mgTitle').textContent = songName;
    document.getElementById('mgKeysLabel').textContent = this.KEY_LABELS.join(' ');
    this.canvas = document.getElementById('mgCanvas');
    this.ctx = this.canvas.getContext('2d');
    this._fitCanvas();
    window.addEventListener('resize', this._resize);
    window.addEventListener('keydown', this._keydown, true);
    window.addEventListener('keyup', this._keyup, true);

    this._resetRun();
    this._hideMsg();
    this._loop();
  }

  _resetRun() {
    for (const n of this.chart) { n.hit = false; n.missed = false; n.judged = false; }
    this.score = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.hits = 0;
    this.perfects = 0;
    this.wrongs = 0;
    this.finished = false;
    this.paused = false;
    this.pausedTotal = 0;
    this.popups = [];
    this.anchor = performance.now() + this.LEAD_IN;
    this._updateHud();
  }

  _buildChart(notes) {
    // group into chords (40ms window), then merge anything closer than 80ms
    // so the chart stays humanly playable
    const sorted = [...notes].sort((a, b) => a.time - b.time);
    const groups = [];
    for (const n of sorted) {
      const g = groups[groups.length - 1];
      if (g && n.time - g.time <= 0.04) {
        g.midis.push(n.midi);
        g.dur = Math.max(g.dur, n.duration || 0.1);
      } else {
        groups.push({ time: n.time, midis: [n.midi], dur: n.duration || 0.1 });
      }
    }
    const merged = [];
    for (const g of groups) {
      const p = merged[merged.length - 1];
      if (p && g.time - p.time < 0.08) {
        for (const m of g.midis) if (!p.midis.includes(m)) p.midis.push(m);
        p.dur = Math.max(p.dur, g.dur);
      } else merged.push(g);
    }
    // lane by rank of each event's top note among the song's distinct pitches,
    // so every pitch keeps a consistent lane and all lanes get used
    const tops = merged.map(g => Math.max(...g.midis)).sort((a, b) => a - b);
    this.pitchLo = tops[0] || 60;
    this.pitchHi = tops[tops.length - 1] || 72;
    const uniq = [...new Set(tops)];
    const laneOf = new Map();
    uniq.forEach((p, i) => {
      laneOf.set(p, Math.min(this.LANES - 1, Math.floor(i * this.LANES / uniq.length)));
    });
    this.chart = merged.map(g => {
      const lane = laneOf.get(Math.max(...g.midis)) || 0;
      // times stay raw (speed 1); playback speed is applied by the clock in _now()
      return {
        t: g.time * 1000,
        durMs: Math.min(g.dur * 1000, 1500),
        midis: g.midis,
        lane,
        hit: false, missed: false, judged: false,
      };
    });
    this.endTime = this.chart.length ? this.chart[this.chart.length - 1].t + 1200 : 0;
  }

  _fitCanvas() {
    if (!this.canvas) return;
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.cw = Math.min(88 * this.LANES + 30, rect.width - 20);
    this.ch = rect.height - 20;
    this.canvas.style.width = this.cw + 'px';
    this.canvas.style.height = this.ch + 'px';
    this.canvas.width = this.cw * dpr;
    this.canvas.height = this.ch * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.hitY = this.ch - 90;
  }

  // current song time in ms; the wall clock advances it at `speed` rate
  _now() {
    return (performance.now() - this.anchor - this.pausedTotal) * this.speed;
  }

  setSpeed(s) {
    s = Math.max(0.25, Math.min(3, s));
    const ref = this.paused ? this.pauseStart : performance.now();
    const st = (ref - this.anchor - this.pausedTotal) * this.speed;
    this.speed = s;
    this.anchor = ref - this.pausedTotal - st / s;
  }

  _loop() {
    if (!this.open_) return;
    requestAnimationFrame(() => this._loop());
    if (this.paused) return;
    const now = this._now();

    // judge misses
    for (const n of this.chart) {
      if (!n.judged && now > n.t + this.HIT_WINDOW) {
        n.judged = true;
        n.missed = true;
        this.combo = 0;
        this._popup(n.lane, 'miss', '#8a8aa0');
        this._updateHud();
      }
    }
    if (!this.finished && now > this.endTime) {
      this.finished = true;
      this._showResults();
    }
    this._draw(now);
  }

  _draw(now) {
    const ctx = this.ctx, w = this.cw, h = this.ch;
    ctx.clearRect(0, 0, w, h);
    const laneW = w / this.LANES;

    // highway
    ctx.fillStyle = 'rgba(28,28,40,0.85)';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#2e2e40';
    ctx.lineWidth = 1;
    for (let i = 1; i < this.LANES; i++) {
      ctx.beginPath();
      ctx.moveTo(laneW * i, 0);
      ctx.lineTo(laneW * i, h);
      ctx.stroke();
    }

    // lane press glow
    for (let i = 0; i < this.LANES; i++) {
      const flash = Math.max(0, 1 - (performance.now() - this.laneFlash[i]) / 200);
      if (this.laneHeld[i] || flash > 0) {
        const a = this.laneHeld[i] ? 0.10 : 0.10 * flash;
        ctx.fillStyle = this._rgba(this.LANE_COLORS[i], a);
        ctx.fillRect(laneW * i, 0, laneW, h);
      }
    }

    const circles = this.style === 'circles';
    const R = Math.min(laneW * 0.34, 24); // circle-style note radius

    // hit line (subtle in circle style, where the rings mark the target)
    if (circles) {
      ctx.fillStyle = 'rgba(224,190,110,0.25)';
      ctx.fillRect(0, this.hitY - 1, w, 2);
    } else {
      ctx.fillStyle = '#e0be6e';
      ctx.fillRect(0, this.hitY - 2, w, 4);
    }

    // target rings: align the falling circle onto the ring for a perfect hit
    if (circles) {
      for (let i = 0; i < this.LANES; i++) {
        const cx = laneW * i + laneW / 2;
        // ring lights up while a hittable note is inside the timing window
        let active = false;
        for (const n of this.chart) {
          if (n.judged || n.lane !== i) continue;
          if (Math.abs(n.t - now) <= this.HIT_WINDOW) { active = true; break; }
          if (n.t - now > this.HIT_WINDOW) break;
        }
        ctx.beginPath();
        ctx.arc(cx, this.hitY, R + 4, 0, Math.PI * 2);
        ctx.strokeStyle = active ? this.LANE_COLORS[i] : this._rgba(this.LANE_COLORS[i], 0.45);
        ctx.lineWidth = active ? 4 : 2.5;
        ctx.stroke();
      }
    }

    // notes
    const v = this.hitY / this.APPROACH; // px per ms
    const noteH = 24;
    const cullPad = circles ? R + 6 : noteH;
    for (const n of this.chart) {
      if (n.hit) continue;
      const y = this.hitY - (n.t - now) * v;
      if (y < -cullPad || y > h + cullPad) continue;
      const color = n.missed ? '#55555f' : this.LANE_COLORS[n.lane];
      let labelX, labelY;
      if (circles) {
        const cx = laneW * n.lane + laneW / 2;
        ctx.beginPath();
        ctx.arc(cx, y, R, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, y, R, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        labelX = cx;
        labelY = y + 4;
      } else {
        const x = laneW * n.lane + laneW * 0.14;
        const nw = laneW * 0.72;
        ctx.fillStyle = color;
        this._roundRect(ctx, x, y - noteH / 2, nw, noteH, 6);
        ctx.fill();
        labelX = x + nw / 2;
        labelY = y + 4;
      }
      if (n.midis.length > 1 && !n.missed) {
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.font = 'bold 11px "Segoe UI"';
        ctx.textAlign = 'center';
        ctx.fillText('♪' + n.midis.length, labelX, labelY);
      }
    }

    // key caps
    const capR = Math.min(22, laneW * 0.36);
    for (let i = 0; i < this.LANES; i++) {
      const cx = laneW * i + laneW / 2;
      const cy = this.hitY + (circles ? 58 : 45);
      ctx.beginPath();
      ctx.arc(cx, cy, capR, 0, Math.PI * 2);
      ctx.fillStyle = this.laneHeld[i] ? this.LANE_COLORS[i] : 'rgba(34,34,47,0.9)';
      ctx.fill();
      ctx.strokeStyle = this.LANE_COLORS[i];
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = this.laneHeld[i] ? '#14141c' : '#e6e6f0';
      ctx.font = 'bold ' + Math.round(capR * 0.72) + 'px "Segoe UI"';
      ctx.textAlign = 'center';
      ctx.fillText(this.KEY_LABELS[i], cx, cy + capR * 0.28);
    }

    // popups
    const pnow = performance.now();
    this.popups = this.popups.filter(p => pnow - p.t0 < 700);
    for (const p of this.popups) {
      const age = (pnow - p.t0) / 700;
      ctx.globalAlpha = 1 - age;
      ctx.fillStyle = p.color;
      ctx.font = 'bold 15px "Segoe UI"';
      ctx.textAlign = 'center';
      ctx.fillText(p.text, laneW * p.lane + laneW / 2, this.hitY - 30 - age * 40);
      ctx.globalAlpha = 1;
    }

    // countdown before the song
    if (now < 0) {
      ctx.fillStyle = '#e0be6e';
      ctx.font = 'bold 42px "Segoe UI"';
      ctx.textAlign = 'center';
      ctx.fillText(Math.ceil(-now / this.speed / 1000), w / 2, h / 3);
    }
  }

  _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  _rgba(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  _onKeyDown(e) {
    if (!this.open_) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!this.finished) this._togglePause();
      return;
    }
    const lane = this.KEYS.indexOf(e.code);
    if (lane < 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat || this.paused || this.finished) return;
    this.laneHeld[lane] = true;
    this.laneFlash[lane] = performance.now();

    const now = this._now();
    let best = null, bestDt = Infinity;
    for (const n of this.chart) {
      if (n.judged || n.lane !== lane) continue;
      const dt = Math.abs(n.t - now);
      if (dt <= this.HIT_WINDOW && dt < bestDt) { best = n; bestDt = dt; }
      if (n.t - now > this.HIT_WINDOW) break;
    }
    if (best) {
      best.judged = true;
      best.hit = true;
      this.hits++;
      const perfect = bestDt <= this.PERFECT_WINDOW;
      if (perfect) this.perfects++;
      this.combo++;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      this.score += (perfect ? 150 : 100) * (1 + Math.min(this.combo, 50) / 50);
      this._popup(lane, perfect ? 'perfect!' : 'good', perfect ? '#e0be6e' : '#4caf50');
      if (this.callbacks.tap) this.callbacks.tap(best.midis, best.durMs / this.speed);
    } else {
      // no note there: butcher the song with a random wrong note
      this.wrongs++;
      this.combo = 0;
      this.score = Math.max(0, this.score - 20);
      this._popup(lane, 'wrong!', '#e5533d');
      const span = Math.max(1, this.pitchHi - this.pitchLo);
      const wrongNote = this.pitchLo + Math.floor(Math.random() * (span + 1));
      if (this.callbacks.wrong) this.callbacks.wrong(wrongNote, 160);
    }
    this._updateHud();
  }

  _onKeyUp(e) {
    const lane = this.KEYS.indexOf(e.code);
    if (lane >= 0) this.laneHeld[lane] = false;
  }

  _updateHud() {
    document.getElementById('mgScore').textContent = Math.round(this.score).toLocaleString();
    document.getElementById('mgCombo').textContent = this.combo > 1 ? this.combo + '× combo' : '';
    const judged = this.hits + this.chart.filter(n => n.missed).length;
    const acc = judged ? Math.round(100 * this.hits / judged) : 100;
    document.getElementById('mgAcc').textContent = acc + '%';
  }

  _popup(lane, text, color) {
    this.popups.push({ lane, text, color, t0: performance.now() });
  }

  _togglePause() {
    if (this.paused) {
      this.pausedTotal += performance.now() - this.pauseStart;
      this.paused = false;
      this._hideMsg();
    } else {
      this.paused = true;
      this.pauseStart = performance.now();
      this._showMsg('Paused', [
        ['Resume (Esc)', () => this._togglePause()],
        ['Restart', () => { this._resetRun(); this._hideMsg(); }],
        ['Quit', () => this.close()],
      ]);
    }
  }

  _showResults() {
    const total = this.chart.length;
    const acc = total ? Math.round(100 * this.hits / total) : 0;
    const lines = [
      `Score: ${Math.round(this.score).toLocaleString()}`,
      `Notes hit: ${this.hits} / ${total} (${acc}%)`,
      `Perfect: ${this.perfects} · Wrong presses: ${this.wrongs}`,
      `Max combo: ${this.maxCombo}×`,
    ];
    const rank = acc >= 95 ? 'S' : acc >= 85 ? 'A' : acc >= 70 ? 'B' : acc >= 50 ? 'C' : 'D';
    const buttons = [['Play again', () => { this._resetRun(); this._hideMsg(); }]];
    if (this.callbacks.hasNext && this.callbacks.hasNext()) {
      buttons.push(['Next song ▶', () => { this.close(); this.callbacks.next(); }]);
    }
    buttons.push(['Close', () => this.close()]);
    this._showMsg('Rank ' + rank, buttons, lines);
  }

  _showMsg(title, buttons, lines) {
    const box = document.getElementById('mgMsg');
    box.innerHTML = '';
    const h = document.createElement('div');
    h.className = 'mg-msg-title';
    h.textContent = title;
    box.appendChild(h);
    for (const l of lines || []) {
      const d = document.createElement('div');
      d.className = 'mg-msg-line';
      d.textContent = l;
      box.appendChild(d);
    }
    const row = document.createElement('div');
    row.className = 'mg-msg-buttons';
    for (const [label, fn] of buttons) {
      const b = document.createElement('button');
      b.textContent = label;
      b.onclick = fn;
      row.appendChild(b);
    }
    box.appendChild(row);
    box.hidden = false;
  }

  _hideMsg() {
    document.getElementById('mgMsg').hidden = true;
  }

  close() {
    if (!this.open_) return;
    this.open_ = false;
    this._hideMsg();
    document.getElementById('minigame').hidden = true;
    window.removeEventListener('resize', this._resize);
    window.removeEventListener('keydown', this._keydown, true);
    window.removeEventListener('keyup', this._keyup, true);
    if (this.callbacks.closed) this.callbacks.closed();
  }
}
