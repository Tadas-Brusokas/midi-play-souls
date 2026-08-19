const { spawn } = require('child_process');
const path = require('path');

// Bridge to the persistent PowerShell/C# key-sending helper.
class KeyIO {
  constructor() {
    this.proc = null;
    this.ready = null;
    this.pending = []; // queue of { collect, lines, resolve } for reply-bearing commands
    this.buf = '';
  }

  start() {
    if (this.ready) return this.ready;
    // when packaged, the helper lives in app.asar.unpacked (PowerShell can't read inside asar)
    const script = path
      .join(__dirname, '..', 'helper', 'KeyHelper.ps1')
      .replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    this.proc = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script
    ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

    this.proc.stdout.setEncoding('utf8');
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', d => console.error('[keyhelper]', d));
    this.proc.on('exit', code => {
      console.error('[keyhelper] exited', code);
      this.proc = null;
      this.ready = null;
    });

    this.ready = new Promise((resolve, reject) => {
      const onData = chunk => {
        this.buf += chunk;
        let idx;
        while ((idx = this.buf.indexOf('\n')) >= 0) {
          const line = this.buf.slice(0, idx).replace(/\r$/, '');
          this.buf = this.buf.slice(idx + 1);
          if (line === 'READY') { resolve(); continue; }
          this._handleLine(line);
        }
      };
      this.proc.stdout.on('data', onData);
      this.proc.on('error', reject);
      setTimeout(() => reject(new Error('key helper start timeout')), 20000);
    });
    return this.ready;
  }

  _handleLine(line) {
    const p = this.pending[0];
    if (!p) return;
    if (p.collect) {
      if (line === 'ENDLIST') {
        this.pending.shift();
        p.resolve(p.lines);
      } else {
        p.lines.push(line);
      }
    } else {
      this.pending.shift();
      p.resolve(line);
    }
  }

  _send(line) {
    if (!this.proc) throw new Error('key helper not running');
    this.proc.stdin.write(line + '\n');
  }

  _request(cmd, collect = false) {
    return new Promise(resolve => {
      this.pending.push({ collect, lines: [], resolve });
      this._send(cmd);
    });
  }

  async listWindows() {
    await this.start();
    const lines = await this._request('list', true);
    return lines
      .filter(l => l.startsWith('WIN|'))
      .map(l => {
        const [, hwnd, pid, proc, ...title] = l.split('|');
        return { hwnd, pid, process: proc, title: title.join('|') };
      });
  }

  async setTarget(hwnd) {
    await this.start();
    return this._request('target ' + hwnd);
  }

  async setMode(mode) {
    await this.start();
    return this._request('mode ' + mode);
  }

  keyDown(vk) { this._send('d ' + vk); }
  keyUp(vk) { this._send('u ' + vk); }

  async releaseAll() {
    if (!this.proc) return;
    return this._request('releaseall');
  }

  stop() {
    if (this.proc) {
      try { this._send('quit'); } catch (e) {}
      const p = this.proc;
      setTimeout(() => { try { p.kill(); } catch (e) {} }, 500);
      this.proc = null;
      this.ready = null;
    }
  }
}

module.exports = { KeyIO };
