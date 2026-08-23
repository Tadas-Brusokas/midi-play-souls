const $ = id => document.getElementById(id);

let songs = [];
let queue = [];
let current = null;       // song object currently loaded
let playState = 'idle';
let duration = 0;

const midiPlayer = new MidiOutPlayer();
const minigame = new Minigame();
let outputMode = localStorage.getItem('outputMode') || 'midi';

// ---------- helpers ----------
function fmt(t) {
  t = Math.max(0, Math.round(t));
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}

function setNow(text, info) {
  $('nowTitle').textContent = text;
  $('nowInfo').textContent = info || '';
}

// ---------- unified player events ----------
function handleProgress(p) {
  duration = p.duration || duration;
  $('timeCur').textContent = fmt(p.pos);
  $('timeTotal').textContent = fmt(duration);
  $('progressFill').style.width = duration ? (100 * p.pos / duration) + '%' : '0%';
}
function handleState(s) {
  playState = s;
  $('btnPlay').textContent = s === 'playing' ? '⏸' : '▶';
  if (s === 'idle') $('progressFill').style.width = '0%';
}
function handleEnded() { playNext(); }

window.api.onProgress(p => { if (outputMode === 'keys') handleProgress(p); });
window.api.onState(s => { if (outputMode === 'keys') handleState(s); });
window.api.onEnded(() => { if (outputMode === 'keys') handleEnded(); });
midiPlayer.onprogress = p => { if (outputMode === 'midi') handleProgress(p); };
midiPlayer.onstate = s => { if (outputMode === 'midi') handleState(s); };
midiPlayer.onended = () => { if (outputMode === 'midi') handleEnded(); };

// ---------- output mode ----------
function applyOutputMode() {
  $('outputMode').value = outputMode;
  $('midiControls').hidden = outputMode !== 'midi';
  $('keyControls').hidden = outputMode !== 'keys';
}

$('outputMode').onchange = async () => {
  // stop whatever is playing on the old backend
  window.api.stop();
  midiPlayer.stop();
  outputMode = $('outputMode').value;
  localStorage.setItem('outputMode', outputMode);
  applyOutputMode();
  if (outputMode === 'midi') await refreshMidiPorts();
};

// ---------- MIDI ports ----------
async function refreshMidiPorts() {
  const sel = $('midiPortSelect');
  sel.innerHTML = '';
  const ok = await midiPlayer.init();
  if (!ok) {
    const o = document.createElement('option');
    o.textContent = 'Web MIDI unavailable';
    sel.appendChild(o);
    return;
  }
  midiPlayer.onDevicesChanged(() => refreshMidiPorts());
  const outs = midiPlayer.listOutputs();
  if (!outs.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = 'No MIDI ports — install loopMIDI';
    sel.appendChild(o);
    setNow('No virtual MIDI port found', 'Run loopMIDI-installer\\loopMIDISetup.exe, add a port, then ⟳');
    return;
  }
  const prev = localStorage.getItem('midiPortName');
  let picked = null;
  for (const o of outs) {
    const opt = document.createElement('option');
    opt.value = o.id;
    opt.textContent = o.name;
    sel.appendChild(opt);
    if (!picked && prev && o.name === prev) picked = o;
    // prefer loopMIDI ports over e.g. the Microsoft GS synth
    if (!picked && /loop|virtual/i.test(o.name)) picked = o;
  }
  if (!picked) picked = outs[0];
  sel.value = picked.id;
  applyMidiPort();
}

function applyMidiPort() {
  const sel = $('midiPortSelect');
  if (!sel.value) return;
  if (midiPlayer.setOutput(sel.value)) {
    localStorage.setItem('midiPortName', sel.selectedOptions[0].textContent);
  }
}

$('midiPortSelect').onchange = applyMidiPort;
$('refreshMidi').onclick = refreshMidiPorts;
$('fitRange').onchange = () => {
  localStorage.setItem('fitRange', $('fitRange').checked ? '1' : '0');
  if (current && outputMode === 'midi') playSong(current); // reload with new setting
};

// ---------- game windows (keyboard mode) ----------
async function refreshWindows() {
  const sel = $('windowSelect');
  const prev = localStorage.getItem('targetTitle') || '';
  sel.innerHTML = '';
  let wins = [];
  try { wins = await window.api.listWindows(); } catch (e) { console.error(e); }
  const opt0 = document.createElement('option');
  opt0.value = '';
  opt0.textContent = '— select game window —';
  sel.appendChild(opt0);
  let picked = '';
  for (const w of wins) {
    const o = document.createElement('option');
    o.value = w.hwnd;
    o.textContent = `${w.title}  (${w.process})`;
    o.dataset.title = w.title;
    sel.appendChild(o);
    const t = (w.title + ' ' + w.process).toLowerCase();
    if (!picked && prev && w.title === prev) picked = w.hwnd;
    if (!picked && (t.includes('soul') || t.includes('remnant'))) picked = w.hwnd;
  }
  if (picked) {
    sel.value = picked;
    applyTarget();
  }
}

async function applyTarget() {
  const sel = $('windowSelect');
  if (!sel.value) return;
  await window.api.setTarget(sel.value);
  const opt = sel.selectedOptions[0];
  if (opt && opt.dataset.title) localStorage.setItem('targetTitle', opt.dataset.title);
}

$('refreshWindows').onclick = refreshWindows;
$('windowSelect').onchange = applyTarget;
$('modeSelect').onchange = async () => {
  await window.api.setMode($('modeSelect').value);
  localStorage.setItem('mode', $('modeSelect').value);
};

// ---------- song list ----------
async function loadSongs() {
  songs = await window.api.listSongs();
  renderSongs();
}

function renderSongs() {
  const q = $('search').value.toLowerCase();
  const list = $('songList');
  list.innerHTML = '';
  for (const s of songs) {
    if (q && !s.name.toLowerCase().includes(q) && !s.folder.toLowerCase().includes(q)) continue;
    const div = document.createElement('div');
    div.className = 'item' + (current && current.path === s.path ? ' active' : '');
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = s.name;
    const sub = document.createElement('span');
    sub.className = 'sub';
    sub.textContent = s.folder === '.' ? '' : s.folder;
    const actions = document.createElement('span');
    actions.className = 'actions';
    const bPlay = document.createElement('button');
    bPlay.textContent = '▶';
    bPlay.title = 'Play now';
    bPlay.onclick = ev => { ev.stopPropagation(); playSong(s); };
    const bQueue = document.createElement('button');
    bQueue.textContent = '+';
    bQueue.title = 'Add to queue';
    bQueue.onclick = ev => { ev.stopPropagation(); queue.push(s); renderQueue(); };
    actions.append(bPlay, bQueue);
    div.append(title, sub, actions);
    div.ondblclick = () => playSong(s);
    list.appendChild(div);
  }
}

$('search').oninput = renderSongs;
$('reload').onclick = loadSongs;
$('chooseFolder').onclick = async () => {
  await window.api.chooseFolder();
  await loadSongs();
};

// ---------- queue ----------
function renderQueue() {
  const list = $('queueList');
  list.innerHTML = '';
  queue.forEach((s, i) => {
    const div = document.createElement('div');
    div.className = 'item';
    const pos = document.createElement('span');
    pos.className = 'queue-pos';
    pos.textContent = (i + 1) + '.';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = s.name;
    const actions = document.createElement('span');
    actions.className = 'actions';
    const bPlay = document.createElement('button');
    bPlay.textContent = '▶';
    bPlay.title = 'Play this now';
    bPlay.onclick = ev => { ev.stopPropagation(); queue.splice(i, 1); renderQueue(); playSong(s); };
    const bUp = document.createElement('button');
    bUp.textContent = '↑';
    bUp.onclick = ev => {
      ev.stopPropagation();
      if (i > 0) { [queue[i - 1], queue[i]] = [queue[i], queue[i - 1]]; renderQueue(); }
    };
    const bDel = document.createElement('button');
    bDel.textContent = '✕';
    bDel.onclick = ev => { ev.stopPropagation(); queue.splice(i, 1); renderQueue(); };
    actions.append(bPlay, bUp, bDel);
    div.append(pos, title, actions);
    list.appendChild(div);
  });
  if (!queue.length) {
    const empty = document.createElement('div');
    empty.className = 'dim';
    empty.style.padding = '10px';
    empty.textContent = 'Queue is empty — hover a song and press +';
    list.appendChild(empty);
  }
}

$('clearQueue').onclick = () => { queue = []; renderQueue(); };

// ---------- guitar minigame ----------
let mgTranspose = 0;

// osu!mania-style home-row layouts per lane count
const GH_DEFAULT_KEYS = {
  4: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
  5: ['KeyD', 'KeyF', 'KeyG', 'KeyJ', 'KeyK'],
  6: ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'],
  7: ['KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyJ', 'KeyK', 'KeyL'],
  8: ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon'],
};

function guitarLanes() {
  const n = parseInt($('mgLanes').value, 10);
  return n >= 4 && n <= 8 ? n : 4;
}

function guitarKeys() {
  const n = guitarLanes();
  try {
    const a = JSON.parse(localStorage.getItem('guitarKeys' + n));
    if (Array.isArray(a) && a.length === n && a.every(x => typeof x === 'string' && x)) return a;
  } catch (e) {}
  return [...GH_DEFAULT_KEYS[n]];
}

function saveGuitarKeys(keys) {
  localStorage.setItem('guitarKeys' + keys.length, JSON.stringify(keys));
}

// key bindings dialog
let bindListen = null; // lane index currently capturing, or null
function renderBindings() {
  const row = $('mgBindRow');
  row.innerHTML = '';
  const keys = guitarKeys();
  keys.forEach((code, i) => {
    const b = document.createElement('button');
    b.textContent = bindListen === i ? '…' : Minigame.keyLabel(code);
    b.style.borderColor = bindListen === i ? '' : minigame.COLOR_POOL[i];
    if (bindListen === i) b.classList.add('listening');
    b.title = code;
    b.onclick = () => { bindListen = i; renderBindings(); };
    row.appendChild(b);
  });
}

function bindCapture(e) {
  if ($('mgSettings').hidden || bindListen === null) return;
  if (e.code === 'Escape') { bindListen = null; renderBindings(); return; }
  e.preventDefault();
  e.stopPropagation();
  const keys = guitarKeys();
  const other = keys.indexOf(e.code);
  if (other >= 0 && other !== bindListen) keys[other] = keys[bindListen]; // swap on duplicate
  keys[bindListen] = e.code;
  saveGuitarKeys(keys);
  bindListen = bindListen + 1 < keys.length ? bindListen + 1 : null; // step to next lane
  renderBindings();
}
window.addEventListener('keydown', bindCapture, true);

$('mgKeysBtn').onclick = () => {
  bindListen = null;
  renderBindings();
  $('mgSettings').hidden = false;
};
$('mgBindClose').onclick = () => { bindListen = null; $('mgSettings').hidden = true; };
$('mgBindReset').onclick = () => {
  localStorage.removeItem('guitarKeys' + guitarLanes());
  bindListen = null;
  renderBindings();
};
$('mgLanes').onchange = () => {
  localStorage.setItem('guitarLanes', $('mgLanes').value);
  if (!$('mgSettings').hidden) { bindListen = null; renderBindings(); }
};
$('mgStyle').onchange = () => {
  localStorage.setItem('guitarStyle', $('mgStyle').value);
  if (minigame.open_) minigame.style = $('mgStyle').value; // takes effect immediately
};

function mgTap(midis, durMs) {
  if (outputMode === 'midi') midiPlayer.tap(midis, durMs, 100, $('fitRange').checked, mgTranspose);
  else window.api.manualTap(midis, durMs);
}

async function startMinigame(s) {
  try {
    // silence both autoplay backends first
    window.api.stop();
    midiPlayer.stop();
    if (outputMode === 'midi') {
      if (!midiPlayer.out) {
        setNow(s.name, '⚠ No MIDI port — run loopMIDI and press ⟳');
        return;
      }
    } else {
      if (!$('windowSelect').value) {
        setNow(s.name, '⚠ Select the game window first (top right)');
        return;
      }
      if ($('modeSelect').value === 'input') {
        setNow(s.name, '⚠ Guitar mode needs Shadow mode (Focused mode would steal your D F J K presses)');
        return;
      }
      await window.api.manualStart();
    }
    const { notes, transpose } = await window.api.getNotes(s.path);
    mgTranspose = transpose;
    current = s;
    renderSongs();
    setNow(s.name, '🎸 guitar mode');
    const speed = parseFloat($('speed').value) || 1;
    minigame.open(s.name, notes, speed, mgCallbacks(), guitarKeys(), $('mgStyle').value);
  } catch (e) {
    setNow(s.name, '⚠ ' + (e.message || e).replace(/^.*Error: /, ''));
  }
}

function mgCallbacks() {
  return {
    tap: mgTap,
    wrong: (midi, durMs) => mgTap([midi], durMs),
    closed: () => { if (outputMode === 'keys') window.api.manualStop(); },
    hasNext: () => queue.length > 0,
    next: () => {
      const n = queue.shift();
      renderQueue();
      startMinigame(n);
    },
  };
}

// ---------- playback ----------
async function playSong(s) {
  if ($('guitarMode').checked) return startMinigame(s);
  try {
    if (outputMode === 'midi') {
      if (!midiPlayer.out) {
        setNow(s.name, '⚠ No MIDI port — run loopMIDI-installer\\loopMIDISetup.exe and press ⟳');
        return;
      }
      window.api.stop();
      const { notes, transpose } = await window.api.getNotes(s.path);
      const fit = $('fitRange').checked;
      const info = midiPlayer.load(notes, transpose, fit);
      current = s;
      duration = info.duration;
      const trText = fit && transpose ? ` · transpose ${transpose > 0 ? '+' + transpose : transpose}` : '';
      setNow(s.name, `${info.noteCount} notes · ${fmt(info.duration)} · MIDI${trText}`);
      $('timeTotal').textContent = fmt(duration);
      renderSongs();
      midiPlayer.play();
    } else {
      if (!$('windowSelect').value) {
        setNow(s.name, '⚠ Select the game window first (top right)');
        return;
      }
      midiPlayer.stop();
      await window.api.stop();
      const info = await window.api.load(s.path);
      current = s;
      duration = info.duration;
      const tr = info.transpose;
      setNow(s.name, `${info.noteCount} notes · ${fmt(info.duration)} · keys · transpose ${tr > 0 ? '+' + tr : tr}`);
      $('timeTotal').textContent = fmt(duration);
      renderSongs();
      await window.api.play();
    }
  } catch (e) {
    setNow(s.name, '⚠ ' + (e.message || e).replace(/^.*Error: /, ''));
  }
}

function playNext() {
  if (queue.length) {
    const s = queue.shift();
    renderQueue();
    playSong(s);
  }
}

const ctl = {
  pause: () => outputMode === 'midi' ? midiPlayer.pause() : window.api.pause(),
  resume: () => outputMode === 'midi' ? midiPlayer.resume() : window.api.resume(),
  stop: () => outputMode === 'midi' ? midiPlayer.stop() : window.api.stop(),
  seek: p => outputMode === 'midi' ? midiPlayer.seek(p) : window.api.seek(p),
  setSpeed: v => { midiPlayer.setSpeed(v); window.api.setSpeed(v); },
};

$('btnPlay').onclick = () => {
  if (playState === 'playing') ctl.pause();
  else if (playState === 'paused') ctl.resume();
  else if (current) playSong(current);
  else playNext();
};
$('btnStop').onclick = () => ctl.stop();
$('btnNext').onclick = () => { ctl.stop(); playNext(); };
$('btnPrev').onclick = () => {
  if (!current) return;
  ctl.seek(0);
  if (playState !== 'playing') ctl.resume();
};

$('progressBar').onclick = ev => {
  if (!duration) return;
  const r = $('progressBar').getBoundingClientRect();
  ctl.seek(((ev.clientX - r.left) / r.width) * duration);
};

function applySpeed(v) {
  v = Math.max(0.5, Math.min(1.5, v || 1));
  $('speed').value = v;
  $('speedVal').textContent = v.toFixed(2) + '×';
  $('mgSpeed').value = v;
  $('mgSpeedVal').textContent = v.toFixed(2) + '×';
  ctl.setSpeed(v);
  if (minigame.open_) minigame.setSpeed(v);
  localStorage.setItem('speed', String(v));
}
$('speed').oninput = () => applySpeed(parseFloat($('speed').value));
$('mgSpeed').oninput = () => applySpeed(parseFloat($('mgSpeed').value));
$('mgSpeed').onchange = () => $('mgSpeed').blur(); // give the keyboard back to the lanes

window.api.onHotkey(k => {
  if (minigame.open_) {
    if (k === 'stop') minigame.close();
    return;
  }
  if (k === 'playpause') $('btnPlay').onclick();
  else if (k === 'stop') $('btnStop').onclick();
  else if (k === 'next') $('btnNext').onclick();
});

$('mgQuit').onclick = () => minigame.close();
$('guitarMode').onchange = () => {
  localStorage.setItem('guitarMode', $('guitarMode').checked ? '1' : '0');
};

// ---------- init ----------
(async () => {
  applyOutputMode();
  const mode = localStorage.getItem('mode');
  if (mode) $('modeSelect').value = mode;
  window.api.setMode($('modeSelect').value);
  if (localStorage.getItem('fitRange') === '0') $('fitRange').checked = false;
  if (localStorage.getItem('guitarMode') === '1') $('guitarMode').checked = true;
  const gl = localStorage.getItem('guitarLanes');
  if (gl && GH_DEFAULT_KEYS[gl]) $('mgLanes').value = gl;
  if (localStorage.getItem('guitarStyle') === 'circles') $('mgStyle').value = 'circles';
  const speed = localStorage.getItem('speed');
  if (speed) applySpeed(parseFloat(speed));
  renderQueue();
  await loadSongs();
  await refreshMidiPorts();
  await refreshWindows();
})();
