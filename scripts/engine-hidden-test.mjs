// The real game engine (Prism Launcher, downloaded as Havi Hub does) opening a
// profile with no window at all, on Windows and Linux (src/main/prism/launch.js,
// offscreen.js, winprocs.js): with no internet it stops to ask for a name, Havi
// Hub notices, answers by itself and the game's start goes on; and at no time is
// there a window of it on the screen. Run by scripts/sandbox-game-test.mjs.
//   node scripts/engine-hidden-test.mjs     (Linux: with a display, not as root)
// The engine reaches nobody: its settings name a proxy that isn't there.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { EngineManager, prepareData, HAVIHUB_MSA_CLIENT_ID } = require('../src/main/engine.js');
const { Launcher } = require('../src/main/prism/launch.js');
const enginewatch = require('../src/main/prism/enginewatch.js');
const offscreen = require('../src/main/prism/offscreen.js');
const { winProcs } = require('../src/main/prism/winprocs.js');

const win = process.platform === 'win32';
let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? `  ${extra}` : ''}`);
  if (!ok) failed++;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const helper = (n) => path.join(root, 'build', 'helper', n);
if (win) winProcs.use(() => helper('havihub-windows.exe'));

const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hh-engine Ñandú ')));
const engineDir = path.join(work, 'engine');
const data = path.join(work, 'data');
const engine = new EngineManager({ dir: engineDir });
const st = process.env.HH_ENGINE ? null : await engine.check({ force: true, asked: true });
const exe = process.env.HH_ENGINE || engine.exeFor(st.version);
check('the engine is downloaded', fs.existsSync(exe), st ? `${st.version} ${st.error}` : exe);

await prepareData(data, { language: 'es', msaClientId: HAVIHUB_MSA_CLIENT_ID });
const now = Math.floor(Date.now() / 1000);
const token = () => ({ token: 'none', iat: now - 100, exp: now + 80000, extra: { uhs: '1' } });
fs.writeFileSync(
  path.join(data, 'accounts.json'),
  JSON.stringify({
    formatVersion: 3,
    accounts: [{ type: 'MSA', active: true, 'msa-client-id': HAVIHUB_MSA_CLIENT_ID, msa: { ...token(), refresh_token: 'none' }, utoken: token(), 'xrp-mc': token(), ygg: token(), entitlement: { ownsMinecraft: true, canPlayMinecraft: true }, profile: { id: '0123456789abcdef0123456789abcdef', name: 'Tester', capes: [], skin: { id: 'a', url: '', variant: 'CLASSIC' } } }],
  }),
);
const inst = path.join(data, 'instances', 'Uno');
fs.mkdirSync(path.join(inst, 'minecraft'), { recursive: true });
// what runs before the game is made ready: it says that the start got there, and stays a while
const mark = path.join(work, 'started.txt');
const step = path.join(work, 'step.cjs');
fs.writeFileSync(step, `require('node:fs').writeFileSync(${JSON.stringify(mark)}, 'x'); setTimeout(() => {}, 5000);`);
const quoted = (p) => `"${p.replaceAll('\\', '/')}"`;
fs.writeFileSync(path.join(inst, 'instance.cfg'), `[General]\nConfigVersion=1.3\nInstanceType=OneSix\nname=Uno\niconKey=default\nOverrideCommands=true\nPreLoadCommand="${`${quoted(process.execPath)} ${quoted(step)}`.replaceAll('"', '\\"')}"\n`);
fs.writeFileSync(path.join(inst, 'mmc-pack.json'), JSON.stringify({ components: [{ uid: 'net.minecraft', version: '1.21.1', important: true }], formatVersion: 1 }));
fs.appendFileSync(path.join(data, 'prismlauncher.cfg'), 'ProxyType=HTTP\nProxyAddr=127.0.0.1\nProxyPort=9\nIgnoreJavaCompatibility=true\n');

const events = [];
let asked = 0;
const l = new Launcher(() => ({ dataDir: data }), (_c, p) => events.push(p), {
  engine: { ensure: async () => exe },
  hideEngine: async (e) => (win ? offscreen.ready(e, helper(offscreen.PLUGIN)) : enginewatch.supported()),
  engineDir: () => path.join(engineDir, 'versions'),
  whyWaits: async () => (asked++, { offline: 'Tester' }),
});
const t0 = Date.now();
const r = await l.launch('Uno', { profile: 'Tester' });
check('it opens without windows', r.hidden === true);
let seen = 0;
let looks = 0;
let children = [];
while (Date.now() - t0 < 60000 && l.isRunning('Uno') && !(fs.existsSync(mark) && children.length)) {
  const pid = l.running.get('Uno')?.child.pid;
  const s = pid ? await enginewatch.sample(pid) : null;
  if (s) children = s.children;
  if (win && s) {
    looks++;
    if (!(await winProcs.hiddenEngines(path.join(engineDir, 'versions'))).includes(pid) && l.running.get('Uno')?.child.pid === pid && (await enginewatch.sample(pid))) seen++;
  }
  await wait(150);
}
check('it stopped to ask, and Havi Hub answered once', asked === 1, `${asked}`);
check('the start went on to the game', fs.existsSync(mark), `${Date.now() - t0} ms`);
check('what runs under the engine is known', children.length > 0, JSON.stringify(children));
if (win) check('at no time was there a window of it', seen === 0 && looks > 5, `${seen} of ${looks} looks`);
if (failed) {
  const log = path.join(data, 'logs', 'PrismLauncher-0.log');
  console.log(JSON.stringify(events), fs.existsSync(log) ? fs.readFileSync(log, 'utf8').slice(-3000) : 'no log');
}
l.stop('Uno');
winProcs.close();
await wait(2500);
try {
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
} catch (e) {
  console.log(`note: could not remove ${work}: ${e.code}`);
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
