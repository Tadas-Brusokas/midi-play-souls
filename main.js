const { app, BrowserWindow, ipcMain, dialog, globalShortcut, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { Midi } = require('@tonejs/midi');
const { KeyIO } = require('./src/keyio');
const { Player, chooseTranspose, RANGE_LOW, NOTE_VK, VK_Z, VK_X } = require('./src/player');

let win;
const keyio = new KeyIO();
const player = new Player(keyio);

// ---- settings (persisted song folder) ----
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (e) { return {}; }
}
function saveSettings(s) {
  try { fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); } catch (e) {}
}

let songFolder = path.join(__dirname, 'instruments');

function resolveSongFolder() {
  const saved = loadSettings().songFolder;
  const candidates = [
    saved,
    path.join(path.dirname(process.execPath), 'instruments'), // next to the packaged exe
    path.join(__dirname, 'instruments'),                      // dev checkout
    path.join(app.getPath('music'), 'PlaySouls'),
    app.getPath('music'),
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return app.getPath('music');
}

function createWindow() {
  win = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: '#14141c',
    title: "PlaySouls — Soul's Remnant MIDI autoplayer",
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function scanSongs(dir, base) {
  base = base || dir;
  let out = [];
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(scanSongs(full, base));
    else if (/\.midi?$/i.test(e.name)) {
      out.push({
        path: full,
        name: e.name.replace(/\.midi?$/i, ''),
        folder: path.relative(base, dir) || '.',
      });
    }
  }
  return out;
}

function extractNotes(filePath) {
  const midi = new Midi(fs.readFileSync(filePath));
  const notes = [];
  for (const track of midi.tracks) {
    if (track.instrument && track.instrument.percussion) continue; // skip drums
    for (const n of track.notes) {
      notes.push({ midi: n.midi, time: n.time, duration: n.duration, velocity: n.velocity });
    }
  }
  notes.sort((a, b) => a.time - b.time);
  return notes;
}

// ---- IPC ----
ipcMain.handle('windows:list', () => keyio.listWindows());
ipcMain.handle('windows:target', (e, hwnd) => keyio.setTarget(hwnd));
ipcMain.handle('windows:mode', (e, mode) => keyio.setMode(mode));

ipcMain.handle('songs:list', () => scanSongs(songFolder));
ipcMain.handle('songs:folder', () => songFolder);
ipcMain.handle('songs:chooseFolder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: songFolder });
  if (!r.canceled && r.filePaths.length) {
    songFolder = r.filePaths[0];
    const s = loadSettings();
    s.songFolder = songFolder;
    saveSettings(s);
  }
  return songFolder;
});

ipcMain.handle('player:load', (e, filePath) => {
  const notes = extractNotes(filePath);
  if (!notes.length) throw new Error('No playable notes in this MIDI file');
  return player.load(notes);
});
// Raw notes + suggested transpose, for the renderer-side MIDI-device player
ipcMain.handle('songs:notes', (e, filePath) => {
  const notes = extractNotes(filePath);
  if (!notes.length) throw new Error('No playable notes in this MIDI file');
  return { notes, transpose: chooseTranspose(notes) };
});
ipcMain.handle('player:play', () => player.play());

// ---- manual (guitar-mode) taps for the keyboard backend ----
// The minigame needs notes played the instant the user hits a lane key.
let manualOct = 0;
let manualTimers = [];
const manualHeld = new Map(); // vk -> pending keyUp timer for a note key
const manualPress = (vk, at, holdMs) => {
  manualTimers.push(setTimeout(() => keyio.keyDown(vk), at));
  manualTimers.push(setTimeout(() => keyio.keyUp(vk), at + holdMs));
};
ipcMain.handle('manual:start', () => {
  player.stopInternal();
  manualTimers.forEach(clearTimeout);
  manualTimers = [];
  manualHeld.clear();
  // normalize game octave to 0: hammer Z to the floor, one X up
  manualOct = 0;
  let t = 0;
  for (let i = 0; i < 4; i++) { manualPress(VK_Z, t, 15); t += 35; }
  manualPress(VK_X, t, 15);
  return t + 60; // ms until the game is in a known octave
});
ipcMain.handle('manual:tap', (e, midis, durMs) => {
  if (!midis || !midis.length) return;
  const fold = m => { while (m < 48) m += 12; while (m > 95) m -= 12; return m; };
  // switch to the octave of the first note; fold the rest into that layer
  const oct = Math.floor((fold(midis[0]) - RANGE_LOW) / 12) - 1;
  let delay = 0;
  if (oct !== manualOct) {
    const vk = oct > manualOct ? VK_X : VK_Z;
    for (let i = 0; i < Math.abs(oct - manualOct); i++) { manualPress(vk, delay, 15); delay += 35; }
    manualOct = oct;
  }
  const hold = Math.max(60, Math.min(durMs || 150, 800));
  const vks = new Set(midis.map(m => NOTE_VK[(fold(m) - RANGE_LOW) % 12]));
  for (const vk of vks) {
    // fast retrigger: the key may still be held from a previous tap — the game
    // ignores a keydown on an already-held key, silently losing the note.
    // Release it now, cancel its stale keyUp, and re-press after a short gap.
    let at = delay;
    const pending = manualHeld.get(vk);
    if (pending) {
      clearTimeout(pending);
      manualHeld.delete(vk);
      keyio.keyUp(vk);
      at = delay + 12;
    }
    manualTimers.push(setTimeout(() => keyio.keyDown(vk), at));
    const upTimer = setTimeout(() => {
      if (manualHeld.get(vk) === upTimer) manualHeld.delete(vk);
      keyio.keyUp(vk);
    }, at + hold);
    manualTimers.push(upTimer);
    manualHeld.set(vk, upTimer);
  }
  if (manualTimers.length > 400) manualTimers = manualTimers.slice(-100);
});
ipcMain.handle('manual:stop', () => {
  manualTimers.forEach(clearTimeout);
  manualTimers = [];
  manualHeld.clear();
  return keyio.releaseAll();
});
ipcMain.handle('player:pause', () => player.pause());
ipcMain.handle('player:resume', () => player.resume());
ipcMain.handle('player:stop', () => player.stop());
ipcMain.handle('player:seek', (e, pos) => player.seek(pos));
ipcMain.handle('player:speed', (e, s) => player.setSpeed(s));

player.on('progress', p => win && !win.isDestroyed() && win.webContents.send('player:progress', p));
player.on('state', s => win && !win.isDestroyed() && win.webContents.send('player:state', s));
player.on('ended', () => win && !win.isDestroyed() && win.webContents.send('player:ended'));

app.whenReady().then(async () => {
  songFolder = resolveSongFolder();
  // Allow the renderer to use the Web MIDI API (virtual MIDI keyboard output)
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
    cb(permission === 'midi' || permission === 'midiSysex');
  });
  session.defaultSession.setPermissionCheckHandler((wc, permission) => {
    return permission === 'midi' || permission === 'midiSysex';
  });
  createWindow();
  keyio.start().catch(err => {
    dialog.showErrorBox('Key helper failed', String(err));
  });
  // Global hotkeys so you can control playback while the game is focused
  globalShortcut.register('F9', () => win && win.webContents.send('hotkey', 'playpause'));
  globalShortcut.register('F10', () => win && win.webContents.send('hotkey', 'stop'));
  globalShortcut.register('F11', () => win && win.webContents.send('hotkey', 'next'));
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  player.stopInternal();
  keyio.stop();
});

app.on('window-all-closed', () => app.quit());
