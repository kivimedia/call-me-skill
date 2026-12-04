// call-me-skill any install [--codex] [--no-skills] [--dry]
//
// 1. Skills: /call-me, /call-me-any and /call-me-off into ~/.claude/skills/ (an existing copy
//    that differs is kept as SKILL.md.bak-<date>).
// 2. Claude Code hooks in ~/.claude/settings.json: Stop + PreToolUse(AskUserQuestion), both async,
//    pointing at THIS copy's hook.mjs (an older call-me-any hook is replaced, nothing else touched;
//    the file is backed up first). They do nothing until `call-me-skill any on`.
// 3. VS Code: lets the Claude Code extension open its session links without an "Allow?" dialog
//    (extensions.confirmedUriHandlerExtensionIds). Skipped with a note when settings.json has
//    comments or trailing commas we cannot rewrite safely.
// 4. --codex: the two ChatGPT app (Codex) hooks, installed and trusted (install-codex-hooks.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const HOOK = path.join(HERE, 'hook.mjs').replace(/\\/g, '/');
export const HOOK_COMMAND = `node "${HOOK}"`;
// Any earlier call-me-any hook, wherever it was installed from.
const OURS = /(?:call-me-any|call-me-skill[\\/]any|[\\/]any)[\\/]hook\.mjs/;
const stamp = () => new Date().toISOString().slice(0, 10);

function backup(file, tag) {
  const b = `${file}.bak-${stamp()}-${tag}`;
  if (fs.existsSync(file) && !fs.existsSync(b)) fs.copyFileSync(file, b);
}

function installSkills(dry) {
  const skills = [
    ['call-me', path.join(ROOT, 'SKILL.md')],
    ['call-me-any', path.join(ROOT, 'skills', 'call-me-any', 'SKILL.md')],
    ['call-me-off', path.join(ROOT, 'skills', 'call-me-off', 'SKILL.md')],
  ];
  for (const [name, src] of skills) {
    const dir = path.join(os.homedir(), '.claude', 'skills', name);
    const dest = path.join(dir, 'SKILL.md');
    const body = fs.readFileSync(src, 'utf8');
    const old = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
    if (old === body) { console.log(`skill /${name}: already up to date`); continue; }
    if (dry) { console.log(`[dry] skill /${name}: would write ${dest}`); continue; }
    fs.mkdirSync(dir, { recursive: true });
    if (old !== null) backup(dest, 'before-call-me-skill');
    fs.writeFileSync(dest, body);
    console.log(`skill /${name}: ${old === null ? 'installed' : 'updated'} at ${dest}`);
  }
}

/** Pure: settings object in, settings object out, with exactly our two hooks. */
export function withOurHooks(settings) {
  const s = structuredClone(settings || {});
  s.hooks ??= {};
  const strip = (groups) => (groups || [])
    .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !OURS.test(String(h.command || ''))) }))
    .filter((g) => g.hooks.length);
  const ours = { type: 'command', command: HOOK_COMMAND, timeout: 7800, async: true };
  s.hooks.PreToolUse = [...strip(s.hooks.PreToolUse), { matcher: 'AskUserQuestion', hooks: [ours] }];
  s.hooks.Stop = [...strip(s.hooks.Stop), { hooks: [ours] }];
  return s;
}

function installHooks(dry) {
  const file = path.join(os.homedir(), '.claude', 'settings.json');
  let settings = {};
  if (fs.existsSync(file)) {
    try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
      console.error(`could not read ${file} as JSON (${e.message}). Add these two hooks by hand:\n${JSON.stringify(withOurHooks({}).hooks, null, 2)}`);
      return false;
    }
  }
  const next = withOurHooks(settings);
  if (JSON.stringify(next) === JSON.stringify(settings)) { console.log(`hooks: already in ${file}`); return true; }
  if (dry) { console.log(`[dry] hooks: would add Stop + PreToolUse(AskUserQuestion) to ${file}:\n  ${HOOK_COMMAND}`); return true; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  backup(file, 'before-call-me-any');
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`hooks: Stop + PreToolUse(AskUserQuestion) in ${file}`);
  return true;
}

function trustVSCodeLinks(dry) {
  const file = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Code', 'User', 'settings.json');
  const KEY = 'extensions.confirmedUriHandlerExtensionIds';
  const ID = 'anthropic.claude-code';
  if (!fs.existsSync(file)) { console.log('VS Code: no user settings.json found, skipped'); return; }
  const raw = fs.readFileSync(file, 'utf8');
  if (new RegExp(`${KEY.replace(/\./g, '\\.')}[^\\]]*${ID.replace(/\./g, '\\.')}`).test(raw)) { console.log('VS Code: already trusts Claude Code links'); return; }
  let j;
  try { j = JSON.parse(raw); } catch {
    console.log(`VS Code: settings.json has comments, so it was left alone. Add this line to it yourself:\n  "${KEY}": ["${ID}"]`);
    return;
  }
  j[KEY] = [...new Set([...(Array.isArray(j[KEY]) ? j[KEY] : []), ID])];
  if (dry) { console.log(`[dry] VS Code: would add ${ID} to ${KEY} in ${file}`); return; }
  backup(file, 'before-call-me-any');
  fs.writeFileSync(file, `${JSON.stringify(j, null, 4)}\n`);
  console.log(`VS Code: Claude Code links open without an "Allow?" dialog (${file})`);
}

export async function install(argv = []) {
  const dry = argv.includes('--dry');
  if (process.platform !== 'win32') { console.error('call-me-any runs on Windows only.'); return 1; }
  if (!argv.includes('--no-skills')) installSkills(dry);
  const ok = installHooks(dry);
  trustVSCodeLinks(dry);
  if (argv.includes('--codex')) {
    const { installCodex } = await import('./install-codex-hooks.mjs');
    try { await installCodex({ dry }); } catch (e) { console.error(`ChatGPT app hooks: ${e.message}`); return 1; }
  }
  console.log(ok ? '\nInstalled. Turn it on with /call-me-any (or: call-me-skill any on).' : '\nInstalled with a step left for you (above).');
  return ok ? 0 : 1;
}
