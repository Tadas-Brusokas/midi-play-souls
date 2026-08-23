# 🎵 PlaySouls — MIDI autoplayer for Soul's Remnant

Play any `.mid` file on your in-game instrument in [Soul's Remnant](https://soulsremnant.wiki.gg/).
Pick a song, press play, and the app performs it for you — with a queue, pause/resume, seeking, and speed control.

![icon](build/icon.png)

## How it works

The game lets you play instruments two ways, and PlaySouls supports both:

| Mode | How | Pros |
|------|-----|------|
| 🎹 **MIDI keyboard** (recommended) | The app acts as a virtual MIDI keyboard via [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html). The game sees it as a real MIDI device. | Full note range (no octave switching), real chords, note velocities, works fully in the background — window focus doesn't matter |
| ⌨ **Keyboard keys** (fallback) | The app simulates the game's piano keys (`A S D F G H J` + `W E T Y U` sharps) and presses `Z`/`X` to switch octaves automatically. | No extra software needed |

## Setup

### 1. Get the app

Either download a release (`PlaySouls-x.x.x-portable.exe` — no install needed, or `PlaySouls-x.x.x-setup.exe`), or run from source:

```
git clone https://github.com/Tadas-Brusokas/midi-play-souls.git
cd midi-play-souls
npm install
npm start
```

### 2. Install loopMIDI (one time, for MIDI mode)

Windows can't create virtual MIDI devices on its own — **loopMIDI** is a tiny free driver by Tobias Erichsen that does exactly that. It creates a "virtual MIDI cable": PlaySouls sends notes into one end, and the game sees the other end as a plugged-in MIDI keyboard.

1. Download it from <https://www.tobias-erichsen.de/software/loopmidi.html> and install
2. Open **loopMIDI** and click the **+** button once — this creates a port called *loopMIDI Port*
3. Leave loopMIDI running (it sits in the tray; you can enable *autostart* in its options)

You only do this once. If you skip it, use ⌨ **Keyboard keys** mode instead.

### 3. Play

1. Start the game **after** loopMIDI is running, so it detects the MIDI device
2. Start PlaySouls — it auto-selects the loopMIDI port (top-right dropdown)
3. In game, open your instrument (Instrument Mode — the "Press keys on your keyboard or MIDI keyboard to play notes!" prompt)
4. Pick a song folder with the 📁 button (any folder with `.mid` files), then double-click a song or press ▶

## Using the app

- **Queue** — hover a song and press **+**. Songs play one after another automatically. Reorder with ↑, remove with ✕.
- **Transport** — ▶ play/pause, ⏹ stop, ⏭ next in queue, ⏮ restart. Click the progress bar to seek.
- **Global hotkeys** (work while the game is focused): **F9** play/pause · **F10** stop · **F11** next
- **Speed** — 0.5× to 1.5× live speed control.
- **fit range** — folds notes into the game's 4 octaves (−1 to 2) and auto-transposes each song to lose as few notes as possible. Untick to send the raw MIDI range.

## 🎸 Guitar mode (optional minigame)

Tick **🎸 Guitar mode** (bottom bar) and playing a song opens a rhythm minigame instead of autoplaying — you perform the song yourself:

- Notes fall down **4–8 lanes** (pick the difficulty in the *keys* dropdown); defaults are home-row layouts (4K = `D F J K`, up to 8K = `A S D F J K L ;`)
- Rebind any lane via the **⚙** button — click a lane, press the key you want; bindings are saved per difficulty
- Two note styles in **⚙**: classic falling **bars**, or osu-style **circles** — align the falling circle onto the target ring for a perfect hit (the ring lights up while the note is hittable)
- Hit the lane keys as notes cross the gold line
- **On time** → the real note or chord sounds in the game (±130 ms window, ±55 ms counts as *perfect*)
- **Stray press** (no note there) → a random wrong note plays in-game, for everyone to hear
- **Miss** → silence, and your combo breaks
- Score with combo multiplier, accuracy, rank (S–D), Esc to pause/restart/quit, and a *Next song* button when a queue is waiting
- Lanes follow the melody: low pitches on the left, high on the right. The **Speed** slider also slows the chart down — practice at 0.5×
- Works with MIDI mode and keyboard *Shadow* mode (keyboard *Focused* mode is blocked in the minigame — it would steal your D F J K presses)

### Keyboard-keys mode notes

- Select the game window in the top-right dropdown (auto-detected if the game is running).
- **Shadow mode** posts key events directly to the game window — you can alt-tab away and keys never leak into other apps.
- **Focused mode** sends real key input, but only while the game window is focused (it never types into your chat or browser).
- If the game runs as administrator, run PlaySouls as administrator too, or shadow mode will be blocked by Windows.

## Building a release exe

```
npm run dist
```

Outputs `PlaySouls-x.x.x-portable.exe` and `PlaySouls-x.x.x-setup.exe` into `dist/`.

## Tech notes

- Electron app; MIDI files parsed with [@tonejs/midi](https://github.com/Tonejs/Midi)
- MIDI mode uses the Web MIDI API with ~200 ms lookahead scheduling for tight timing
- Keyboard mode uses a persistent PowerShell/C# helper (`helper/KeyHelper.ps1`) with `PostMessage` (shadow) or `SendInput` scancodes (focused)

## Disclaimer

This is a fan-made tool for playing music on in-game instruments. Use it considerately — nobody likes a 3 AM bard spamming Megalovania at the town gates. Not affiliated with the developers of Soul's Remnant.
