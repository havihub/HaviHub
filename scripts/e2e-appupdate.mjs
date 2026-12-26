// Havi Hub's own updates in Ajustes → Launcher, with stand-ins for its
// releases and for the AppImage: installed by itself at start, looked for by
// hand with that turned off, a version that doesn't start, and an AppImage in
// a folder that can't be written to.
//   xvfb-run -a -s "-screen 0 1920x1080x24" node scripts/e2e-appupdate.mjs [outDir]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'havihub-appupdate'));
fs.mkdirSync(out, { recursive: true });
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'havihub-appupdate-'));
const data = path.join(work, 'PrismLauncher');
execFileSync(process.execPath, [path.join(root, 'scripts/make-fixtures.mjs'), data]);

let failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? '  ' + extra : ''}`);
  if (!ok) failed++;
};
if (process.platform !== 'linux' || process.arch !== 'x64') {
  console.log('Linux x64 only (the AppImage)');
  process.exit(0);
}

const releases = path.join(work, 'releases');
const home = path.join(work, 'apps');
const file = path.join(home, 'HaviHub.AppImage');
fs.mkdirSync(releases);
fs.mkdirSync(home);
const image = (v, code = 0) => `#!/bin/sh\necho "havihub ${v}"\nexit ${code}\n${'#'.repeat(2048)}\n`;
const publish = (v, code) => fs.writeFileSync(path.join(releases, `HaviHub-${v}-linux-x86_64.AppImage`), image(v, code));
const installed = () => /havihub ([^"]+)/.exec(fs.readFileSync(file, 'utf8'))[1];
fs.writeFileSync(file, image('old'), { mode: 0o755 });

const userData = path.join(work, 'userdata');
fs.mkdirSync(userData);
fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ closeToTray: false, importPromptDone: true, welcomeDone: true, tourDone: true, layout: 'curseforge', themePreset: 'forge', seasonNotices: Object.fromEntries(['halloween', 'christmas', 'newyear'].flatMap((s) => [-1, 0, 1].map((d) => [`${s}-${new Date().getFullYear() + d}`, true]))) }));
const configOf = () => JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
const until = async (fn, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    try {
      if (await fn()) return true;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};

let app;
let page;
async function open() {
  const env = { ...process.env, HAVIHUB_USER_DATA: userData, HAVIHUB_PRISM_DIR: data, HAVIHUB_ENGINE_DIR: path.join(work, 'engine'), HAVIHUB_MOCK_NET: path.join(root, 'scripts/mock-net.cjs'), HAVIHUB_MOCK_UPDATES: releases, HAVIHUB_MOCK_APPIMAGE: file, HAVIHUB_IMPORT_DIRS: '' };
  app = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(root, 'dist/main.js'), '--no-sandbox', '--lang=es-CL', '--force-device-scale-factor=1.25', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    env,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1536, 864));
  await page.locator('[aria-label="Ajustes"]').first().click();
  await card().waitFor();
}
const shot = (name) => page.screenshot({ path: path.join(out, `${name}.png`) });
const card = () => page.locator('.app-update');
const line = () => card().locator('.engine-main > span').textContent();
const toggle = () => page.locator('.field', { hasText: /Havi Hub automáticamente|versión nueva de Havi Hub/ }).locator('[role="switch"]');

try {
  await open();
  await card().getByText('Buscar actualización').click();
  check('nothing published yet: it says so', await until(async () => (await page.locator('.toast', { hasText: 'Todavía no hay versiones publicadas' }).count()) === 1));
  await shot('1-none');
  await app.close();

  publish('9.0.0');
  await open();
  check('at start, on its own: the new version takes its place', await until(() => installed() === '9.0.0'));
  check('…and the page says so, with a way to restart', await until(async () => (await line()).includes('La versión 9.0.0 está lista')) && (await card().getByText('Reiniciar ahora').isEnabled()));
  check('…and a notice', await until(async () => (await page.locator('.toast', { hasText: 'Havi Hub 9.0.0 está lista' }).count()) === 1));
  await shot('2-ready');

  await toggle().click();
  check('turned off, and saved', await until(() => configOf().appAutoUpdate === false));
  publish('9.0.1');
  const update = () => card().getByText('Actualizar a 9.0.1');
  await app.close();
  await open();
  await page.waitForTimeout(9500); // the look at start would come 8 s after it
  check('off: it does not look at start', installed() === '9.0.0' && (await update().count()) === 0);
  await card().getByText('Buscar actualización').click();
  await update().waitFor();
  check('looked for by hand: offered, not installed', installed() === '9.0.0');
  await shot('3-offered');
  await update().click();
  check('…and installed when asked to', await until(() => installed() === '9.0.1'));

  publish('9.0.2', 1);
  await app.close();
  await open();
  await card().getByText('Buscar actualización').click();
  await card().getByText('Actualizar a 9.0.2').click();
  check('one that does not start is not installed, and it says why', (await until(async () => (await card().textContent()).includes('no pudo abrirse en este equipo'))) && installed() === '9.0.1');
  await shot('4-refused');
  await app.close();

  if (process.getuid() !== 0) {
    fs.chmodSync(home, 0o555);
    await open();
    check('in a folder it cannot write to: it says what to do', await page.getByText('Muévelo a una carpeta tuya').isVisible());
    await card().getByText('Buscar actualización').click();
    check('…and leads to the download', await until(() => card().getByText('Ver la descarga').isVisible()));
    await shot('5-locked');
  }
} catch (e) {
  check(e.message.split('\n')[0], false);
  await shot('failure').catch(() => {});
} finally {
  fs.chmodSync(home, 0o755);
  await app.close().catch(() => {});
}
console.log(failed ? `\n${failed} FAILED` : '\nall ok');
process.exit(failed ? 1 : 0);
