// Node side of lib/win.ps1: one PowerShell process per call, JSON lines in and out.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import readline from 'node:readline';

const PS1 = path.join(path.dirname(fileURLToPath(import.meta.url)), 'win.ps1');

export class Win {
  constructor() {
    this.proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS1], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.waiting = [];
    this.stderr = '';
    this.proc.stderr.on('data', (d) => { this.stderr += d; });
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on('line', (line) => {
      const w = this.waiting.shift();
      if (!w) return;
      try { w.resolve(JSON.parse(line.replace(/^﻿/, ''))); } catch (e) { w.resolve({ ok: false, error: `bad json: ${line.slice(0, 200)}` }); }
    });
    this.proc.on('exit', () => {
      for (const w of this.waiting.splice(0)) w.resolve({ ok: false, error: `helper exited: ${this.stderr.slice(0, 300)}` });
    });
    this.ready = this.next(60000);
  }

  next(timeoutMs) {
    return new Promise((resolve) => {
      const entry = { resolve: (v) => { clearTimeout(t); resolve(v); } };
      const t = setTimeout(() => {
        const i = this.waiting.indexOf(entry);
        if (i >= 0) this.waiting.splice(i, 1);
        resolve({ ok: false, error: 'timeout' });
      }, timeoutMs);
      this.waiting.push(entry);
    });
  }

  async cmd(c, timeoutMs = 30000) {
    await this.ready;
    const p = this.next(timeoutMs);
    this.proc.stdin.write(JSON.stringify(c) + '\n');
    return p;
  }

  close() {
    try { this.proc.stdin.write('{"op":"quit"}\n'); this.proc.stdin.end(); } catch {}
    setTimeout(() => { try { this.proc.kill(); } catch {} }, 1500).unref();
  }
}
