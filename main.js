const { app, BrowserWindow, ipcMain, dialog, globalShortcut, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { Midi } = require('@tonejs/midi');
const { KeyIO } = require('./src/keyio');
const { Player, chooseTranspose } = require('./src/player');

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
