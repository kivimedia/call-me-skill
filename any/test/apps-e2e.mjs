// End-to-end run of the REAL hook.mjs + app-worker.mjs for Cursor and ChatGPT (Codex) payloads,
// in dry mode (moves nothing, plays nothing, the mode stays off). The process walk starts at real
// Cursor / codex.exe processes (CALL_ME_ANY_TEST_PID), so scope is checked against live trees.
// Usage: node test/apps-e2e.mjs        Prints PASS/FAIL per case.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOG } from '../lib/state.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(here, '..', 'hook.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cma-apps-e2e-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Live process trees: a Cursor child process, codex.exe under the ChatGPT app, codex.exe under VS Code.
const ps = spawnSync('powershell.exe', ['-NoProfile', '-Command', `$a=@{}; Get-CimInstance Win32_Process | % { $a[[int]$_.ProcessId]=$_ }
$c = ($a.Values | ? { $_.Name -eq 'Cursor.exe' -and $_.CommandLine -match 'node.mojom.NodeService' } | Select -First 1).ProcessId
$g = ($a.Values | ? { $_.Name -eq 'codex.exe' -and $a[[int]$_.ParentProcessId].Name -eq 'ChatGPT.exe' } | Select -First 1).ProcessId
$v = ($a.Values | ? { $_.Name -eq 'codex.exe' -and $a[[int]$_.ParentProcessId].Name -eq 'Code.exe' } | Select -First 1).ProcessId
"$c,$g,$v"`], { encoding: 'utf8', windowsHide: true });
const [CURSOR_PID, CHATGPT_CODEX_PID, VSCODE_CODEX_PID] = ps.stdout.trim().split(',').map((x) => Number(x) || 0);
console.log(`live trees: Cursor child ${CURSOR_PID || 'none'}, codex under ChatGPT ${CHATGPT_CODEX_PID || 'none'}, codex under VS Code ${VSCODE_CODEX_PID || 'none'}`);

const uuid = () => crypto.randomUUID();
const tag = () => crypto.randomBytes(3).toString('hex');
const logText = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '');

/** Run the hook, then wait for this session's final log line (the hook's or the worker's). */
async function run({ input, argv = [], env = {}, during, waitMs = 45000 }) {
  const before = logText().length;
  const child = spawn(process.execPath, [HOOK, ...argv], {
    env: { ...process.env, CALL_ME_ANY_FORCE_ON: '1', CALL_ME_ANY_DRY: '1', CALL_ME_ANY_SETTLE_MS: '500', ...env },
    stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true,
  });
  child.stdin.end(JSON.stringify(input));
  await new Promise((r) => child.on('exit', r));
  if (during) await during();
  const sid = input.conversation_id || input.session_id;
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < waitMs) {
    const lines = logText().slice(before).trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((x) => x && x.session === sid);
    last = lines.pop() || null;
    if (last && last.result !== 'handed to the worker') return last;
    if (!last && Date.now() - t0 > 8000) return { result: '(no log line)' };
    await sleep(700);
  }
  return last || { result: '(no log line)' };
}

const cursorTranscript = (text) => {
  const f = path.join(TMP, `cursor-${tag()}.jsonl`);
  fs.writeFileSync(f, [
    { role: 'user', message: { content: [{ type: 'text', text: '<user_query>go</user_query>' }] } },
    { role: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'turn_ended', status: 'success' },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
  return f;
};
const cursorStop = (text, extra = {}) => {
  const id = uuid();
  return { conversation_id: id, generation_id: 'g', model: 'm', status: 'completed', loop_count: 0, session_id: id, hook_event_name: 'stop', cursor_version: '3.22.12', workspace_roots: ['/c:/projects/my-app'], user_email: null, transcript_path: cursorTranscript(text), ...extra };
};
const rollout = () => {
  const f = path.join(TMP, `rollout-${tag()}.jsonl`);
  const ts = new Date(Date.now() - 60000).toISOString();
  fs.writeFileSync(f, JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'task_complete' } }) + '\n');
  return f;
};
const codex = (ev, extra = {}) => ({ session_id: uuid(), turn_id: `t-${tag()}`, transcript_path: rollout(), cwd: 'C:\\projects\\my-app', hook_event_name: ev, model: 'x', permission_mode: 'default', ...extra });
const appendLine = (file, obj) => () => fs.appendFileSync(file, JSON.stringify(obj) + '\n');

const C = ['--app', 'codex'];
const cases = [];
const add = (name, want, spec) => cases.push({ name, want, spec });

add('Cursor, hook from a plain shell: not inside Cursor', /not inside Cursor/, () => ({ input: cursorStop(`Say **all** to ship (${tag()}).`) }));
if (CURSOR_PID) {
  add('Cursor chat ending on an ask: would call + cursor:// link', /^dry run: would call$/, () => ({ input: cursorStop(`Say **all** to ship both (${tag()}).`), env: { CALL_ME_ANY_TEST_PID: String(CURSOR_PID) } }));
  add('Cursor chat, you replied during the settle wait: skipped', /you already replied/, () => {
    const input = cursorStop(`Say **all** to ship both (${tag()}).`);
    return { input, env: { CALL_ME_ANY_TEST_PID: String(CURSOR_PID), CALL_ME_ANY_SETTLE_MS: '9000' }, during: appendLine(input.transcript_path, { role: 'user', message: { content: [{ type: 'text', text: '<user_query>all</user_query>' }] } }) };
  });
  add('Cursor chat with no ask: no call', /^no ask$/, () => ({ input: cursorStop('Deployed. The page answers 200.'), env: { CALL_ME_ANY_TEST_PID: String(CURSOR_PID) } }));
}
add('Cursor turn you stopped (aborted): nothing at all', /^\(no log line\)$/, () => ({ input: cursorStop(`Say **all** (${tag()}).`, { status: 'aborted' }), waitMs: 9000 }));
if (CHATGPT_CODEX_PID) {
  const again = codex('Stop', { last_assistant_message: `Reply **yes** to push the fix (${tag()}).` });
  add('ChatGPT chat ending on an ask: would call + codex:// link', /^dry run: would call$/, () => ({ input: again, argv: C, env: { CALL_ME_ANY_TEST_PID: String(CHATGPT_CODEX_PID) } }));
  add('same ChatGPT ask again: de-duped', /already called/, () => ({ input: again, argv: C, env: { CALL_ME_ANY_TEST_PID: String(CHATGPT_CODEX_PID) } }));
  add('ChatGPT command waiting for approval: would call', /^dry run: would call$/, () => ({ input: codex('PermissionRequest', { tool_name: 'Bash', tool_input: { command: `echo ${tag()}` } }), argv: C, env: { CALL_ME_ANY_TEST_PID: String(CHATGPT_CODEX_PID) } }));
  add('ChatGPT approval answered during the settle wait: skipped', /already answered/, () => {
    const input = codex('PermissionRequest', { tool_name: 'Bash', tool_input: { command: `echo ${tag()}` } });
    return { input, argv: C, env: { CALL_ME_ANY_TEST_PID: String(CHATGPT_CODEX_PID), CALL_ME_ANY_SETTLE_MS: '9000' }, during: () => appendLine(input.transcript_path, { timestamp: new Date().toISOString(), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c', output: 'ok' } })() };
  });
  add('ChatGPT chat that says work is running: skipped', /still working/, () => ({ input: codex('Stop', { last_assistant_message: `The deploy is still running. Then say **all** (${tag()}).` }), argv: C, env: { CALL_ME_ANY_TEST_PID: String(CHATGPT_CODEX_PID) } }));
}
if (VSCODE_CODEX_PID) add('Codex chat inside VS Code: not inside ChatGPT', /not inside ChatGPT/, () => ({ input: codex('Stop', { last_assistant_message: `Say **all** (${tag()}).` }), argv: C, env: { CALL_ME_ANY_TEST_PID: String(VSCODE_CODEX_PID) } }));

let fail = 0;
for (const c of cases) {
  const rec = await run(c.spec());
  const ok = c.want.test(rec.result || '');
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name} -> ${rec.result}${rec.message ? ` | "${rec.message}"` : ''}${rec.wouldOpen ? ` | ${rec.wouldOpen}` : ''}${rec.wouldFront ? ` | front: ${rec.wouldFront.title}` : ''}`);
}
fs.rmSync(TMP, { recursive: true, force: true });
console.log(fail ? `${fail} of ${cases.length} FAILED` : `all ${cases.length} passed`);
process.exit(fail ? 1 : 0);
