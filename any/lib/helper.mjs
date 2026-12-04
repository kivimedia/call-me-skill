// Node side of lib/cmahelper.cs: compiled once per source version into
// %LOCALAPPDATA%\call-me-any\cmahelper-<hash>.exe, then each call takes milliseconds.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cmahelper.cs');
const CSC = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const CACHE = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'call-me-any');

export function helperPath() {
  const sha = crypto.createHash('sha1').update(fs.readFileSync(SRC)).digest('hex').slice(0, 12);
  return path.join(CACHE, `cmahelper-${sha}.exe`);
}

/** The compiled helper, building it if this source version has not been built. Null if it cannot. */
export function ensureHelper() {
  const exe = helperPath();
  if (fs.existsSync(exe)) return exe;
  if (!fs.existsSync(CSC)) return null;
  fs.mkdirSync(CACHE, { recursive: true });
  const tmp = `${exe}.${process.pid}.tmp.exe`;
  const r = spawnSync(CSC, ['/nologo', '/optimize+', '/target:exe', '/r:System.Management.dll', `/out:${tmp}`, SRC], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
  if (r.status !== 0 || !fs.existsSync(tmp)) { try { fs.unlinkSync(tmp); } catch {} return null; }
  try { fs.renameSync(tmp, exe); } catch { try { fs.unlinkSync(tmp); } catch {} }
  return fs.existsSync(exe) ? exe : null;
}

function run(args, timeout = 20000) {
  const exe = ensureHelper();
  if (!exe) return { ok: false, error: 'helper could not be built' };
  const r = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout });
  try { return JSON.parse((r.stdout || '').trim().split('\n').pop()); } catch { return { ok: false, error: `helper exit ${r.status}: ${(r.stdout || r.stderr || '').slice(0, 200)}` }; }
}

/** The process tree above pid, nearest first: [{pid, ppid, name}]. */
export const helperChain = (pid) => run(['chain', String(pid)]);

/** Start a hidden process that outlives the caller. */
export const helperLaunch = (cwd, cmdline) => run(['launch', cwd, cmdline], 30000);

/** Write the chain above pid to chainFile, then start cmdline hidden: one process start. */
export const helperHandoff = (pid, chainFile, cwd, cmdline) => run(['handoff', String(pid), chainFile, cwd, cmdline], 30000);
