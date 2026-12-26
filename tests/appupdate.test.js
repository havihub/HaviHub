// Havi Hub's own updates (src/main/appupdate.js), against stand-ins for its
// releases on GitHub. The AppImages here are shell scripts that answer like
// the real one does when it is tried.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const http = require('../src/main/util/http');
const { AppUpdater, ownAppImage, sumOf, appImageName, TRY_ARG } = require('../src/main/appupdate');

const linux = process.platform === 'linux';
const REPO = 'https://github.com/havihub/HaviHub';
let tmp;
let n = 0;
test.before(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'havihub-update-test-'));
});
test.after(async () => {
  http.setFetch(null);
  await fsp.rm(tmp, { recursive: true, force: true });
});

// a stand-in AppImage of a version; says: the version it says it is
const image = (version, { says = version, code = 0 } = {}) => Buffer.from(`#!/bin/sh\n# ${version}\n[ "$1" = "${TRY_ARG}" ] && echo "havihub ${says}" && exit ${code}\nexit 9\n${'#'.repeat(4096)}\n`);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// GitHub with these releases, { version: the AppImage's bytes }; the last one is the latest
function github(releases, { sums = {}, cut = false, onDownload } = {}) {
  const asked = [];
  http.setFetch(async (input, init = {}) => {
    const url = String(input);
    asked.push(url);
    const versions = Object.keys(releases);
    const latest = versions[versions.length - 1];
    if (url === `${REPO}/releases/latest`) {
      assert.equal(init.redirect, 'manual');
      return new Response(null, { status: 302, headers: { location: latest ? `${REPO}/releases/tag/v${latest}` : `${REPO}/releases` } });
    }
    const m = /\/releases\/download\/v([^/]+)\/(.+)$/.exec(url);
    const file = m && releases[m[1]];
    if (!file) return new Response('', { status: 404 });
    if (m[2] === 'SHA256SUMS.txt') return new Response(sums[m[1]] === undefined ? `${sha(Buffer.from('x'))}  HaviHub-${m[1]}-Setup.exe\n${sha(file)}  ${appImageName(m[1])}\n` : sums[m[1]]);
    if (m[2] !== appImageName(m[1])) return new Response('', { status: 404 });
    if (onDownload) await onDownload();
    return new Response(cut ? file.subarray(0, 100) : file, { headers: { 'content-length': String(file.length) } });
  });
  return asked;
}

async function setup(opts = {}) {
  const dir = path.join(tmp, `case ${++n}`);
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'HaviHub-1.7.131-linux-x86_64.AppImage');
  await fsp.writeFile(file, image('1.7.131'), { mode: 0o750 });
  const events = [];
  const set = { auto: true, game: false };
  const make = () =>
    new AppUpdater({
      version: '1.7.131',
      channel: 'appimage',
      appImage: file,
      arch: 'x64',
      settle: 20,
      stateFile: path.join(dir, 'state', 'update.json'),
      autoUpdate: () => set.auto,
      gameOpen: () => set.game,
      emit: (channel, payload) => channel !== 'update:status' && events.push([channel, payload.version]),
      ...opts,
    }).load();
  await fsp.mkdir(path.join(dir, 'state'));
  return { dir, file, events, set, make, u: await make(), version: () => /# (.+)/.exec(fs.readFileSync(file, 'utf8'))[1], names: () => fs.readdirSync(dir).filter((x) => x !== 'state') };
}
const text = (st) => (st.error ? st.error.text : '');

test('the files it asks for are the ones the release has', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  // (electron-builder writes x64 as x86_64 in an AppImage's name)
  for (const t of [pkg.build.linux.artifactName, pkg.build.appImage.artifactName]) assert.equal(t.replace('${version}', '1.7.140').replace('${arch}', 'x86_64').replace('${ext}', 'AppImage'), appImageName('1.7.140'));
  const release = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
  assert.match(release, /sha256sum HaviHub-\* > SHA256SUMS\.txt/);
  assert.match(release, /gh release create "v\$VERSION" files\/\*/);
  assert.equal(pkg.repository.url, `${REPO}.git`);
});

test('the AppImage of another program is never taken for this one', () => {
  const own = { APPIMAGE: '/home/ana/HaviHub.AppImage', APPDIR: '/tmp/.mount_HaviHuAbc' };
  assert.equal(ownAppImage(own, '/tmp/.mount_HaviHuAbc/havihub'), own.APPIMAGE);
  // the .deb opened from a terminal that is itself an AppImage
  assert.equal(ownAppImage({ APPIMAGE: '/home/ana/Terminal.AppImage', APPDIR: '/tmp/.mount_Term1' }, '/opt/havihub/havihub'), '');
  assert.equal(ownAppImage({ ...own, APPDIR: '/tmp/.mount_Havi' }, '/tmp/.mount_HaviHuAbc/havihub'), '');
  assert.equal(ownAppImage({ APPIMAGE: own.APPIMAGE }, '/opt/havihub/havihub'), '');
  const cwd = process.cwd();
  process.chdir(path.parse(cwd).root); // (an empty folder name is not this one)
  assert.equal(ownAppImage({ APPIMAGE: own.APPIMAGE }, '/opt/havihub/havihub'), '');
  process.chdir(cwd);
  assert.equal(ownAppImage({}, '/opt/havihub/havihub'), '');
  // a temporary folder that is a link to another
  if (linux) {
    const real = path.join(tmp, 'real tmp', '.mount_HaviHuAbc');
    fs.mkdirSync(real, { recursive: true });
    fs.symlinkSync(path.join(tmp, 'real tmp'), path.join(tmp, 'link'));
    assert.equal(ownAppImage({ ...own, APPDIR: path.join(tmp, 'link', '.mount_HaviHuAbc') }, path.join(real, 'havihub')), own.APPIMAGE);
  }
});

test('a checksum is only the one of that file', () => {
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);
  assert.equal(sumOf(`${a}  other-x.AppImage\n${b} *x.AppImage\n`, 'x.AppImage'), b);
  assert.equal(sumOf(`${a}  x.AppImage.old\r\n${b}  y\r\n`, 'x.AppImage'), '');
  assert.equal(sumOf(`${'a'.repeat(63)}  x.AppImage`, 'x.AppImage'), '');
});

test('a new version takes the place of the AppImage, under the same name', { skip: !linux }, async () => {
  const c = await setup();
  const asked = github({ '1.7.132': image('1.7.132') });
  const st = await c.u.check();
  assert.equal(st.error, null);
  assert.equal(st.ready, '1.7.132');
  assert.equal(c.version(), '1.7.132');
  assert.deepEqual(c.names(), [path.basename(c.file)], 'nothing is left next to it');
  assert.equal((await fsp.stat(c.file)).mode & 0o777, 0o750, 'who may run it stays');
  assert.deepEqual(c.events, [['update:ready', '1.7.132']]);
  // looked for again: it is already there
  const before = asked.length;
  assert.equal((await c.u.check()).newer, false);
  assert.deepEqual(asked.slice(before), [`${REPO}/releases/latest`]);
});

test('a copy open while two versions come out ends with the last one', { skip: !linux }, async () => {
  const c = await setup();
  github({ '1.7.132': image('1.7.132') });
  await c.u.check();
  github({ '1.7.133': image('1.7.133') });
  assert.equal((await c.u.check()).ready, '1.7.133');
  assert.equal(c.version(), '1.7.133');
});

test('the same version, an older one, or none published: nothing changes', async () => {
  const c = await setup();
  for (const [releases, published] of [[{ '1.7.131': image('1.7.131') }, true], [{ '1.7.9': image('1.7.9') }, true], [{}, false]]) {
    const asked = github(releases);
    const st = await c.u.check();
    assert.deepEqual([st.newer, st.ready, st.error, st.published], [false, '', null, published]);
    assert.equal(asked.length, 1);
  }
  assert.equal(c.version(), '1.7.131');
});

test('damaged, cut or without its checksum: the old file stays as it was', { skip: !linux }, async () => {
  const cases = [
    [{ sums: { '1.7.132': `${'0'.repeat(64)}  ${appImageName('1.7.132')}\n` } }, /SHA-256 no coincide/],
    [{ cut: true }, /SHA-256 no coincide/],
    [{ sums: { '1.7.132': '' } }, /no trae cómo comprobar/],
  ];
  for (const [opts, message] of cases) {
    const c = await setup();
    const before = fs.statSync(c.file).ino;
    github({ '1.7.132': image('1.7.132') }, opts);
    const st = await c.u.check();
    assert.match(text(st), message);
    assert.equal(st.ready, '');
    assert.equal(fs.statSync(c.file).ino, before);
    assert.equal(c.version(), '1.7.131');
    assert.deepEqual(c.names(), [path.basename(c.file)]);
  }
});

test('one that does not start here is not installed, nor downloaded again on its own', { skip: !linux }, async () => {
  for (const bad of [image('1.7.132', { code: 1 }), image('1.7.132', { says: '1.7.100' }), Buffer.from('not a program')]) {
    const c = await setup();
    const asked = github({ '1.7.132': bad });
    assert.match(text(await c.u.check()), /no pudo abrirse en este equipo/);
    assert.equal(c.version(), '1.7.131');
    assert.deepEqual(c.names(), [path.basename(c.file)]);
    // (the next start: it says why, and doesn't offer it)
    const u = await c.make();
    const before = asked.length;
    assert.match(text(await u.check()), /no pudo abrirse en este equipo/);
    assert.equal(asked.length, before + 1, 'only the look');
    assert.deepEqual(c.events, []);
    // the next version is tried
    github({ '1.7.133': image('1.7.133') });
    assert.equal((await u.check()).ready, '1.7.133');
  }
});

test('one that hangs when tried is ended', { skip: !linux }, async () => {
  const { tryStart } = require('../src/main/appupdate');
  const file = path.join(tmp, 'hangs');
  await fsp.writeFile(file, '#!/bin/sh\nsleep 60\n', { mode: 0o755 });
  const t0 = Date.now();
  assert.equal(await tryStart(file, '1.7.132', { timeout: 300 }), 'bad');
  assert.ok(Date.now() - t0 < 10000);
  // and when Havi Hub closes meanwhile, which is not the new version's fault
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), 200);
  assert.equal(await tryStart(file, '1.7.132', { signal: ctrl.signal }), 'ended');
  // ended by the system (a shutdown, no memory left)
  await fsp.writeFile(file, '#!/bin/sh\nkill -9 $$\n');
  assert.equal(await tryStart(file, '1.7.132'), 'ended');
  // a good one that leaves something behind with its output open
  await fsp.writeFile(file, '#!/bin/sh\necho "havihub 1.7.132"\nsetsid sleep 20 &\n');
  assert.equal(await tryStart(file, '1.7.132'), 'ok');
  // something it left behind keeps its output open
  await fsp.writeFile(file, '#!/bin/sh\nsetsid sleep 20 &\nsleep 60\n');
  const t1 = Date.now();
  assert.equal(await tryStart(file, '1.7.132', { timeout: 300 }), 'bad');
  assert.ok(Date.now() - t1 < 5000);
});

test('turned off: nothing is asked; by hand it is offered, and installed when asked to', { skip: !linux }, async () => {
  const c = await setup();
  c.set.auto = false;
  const asked = github({ '1.7.132': image('1.7.132') });
  await c.u.check();
  assert.deepEqual(asked, []);
  const st = await c.u.check({ asked: true });
  assert.deepEqual([st.newer, st.latest, st.ready], [true, '1.7.132', '']);
  assert.equal(c.version(), '1.7.131');
  assert.equal((await c.u.check({ asked: true, install: true })).ready, '1.7.132');
  assert.equal(c.version(), '1.7.132');
});

test('during a game it waits, and goes on when the game closes', { skip: !linux }, async () => {
  const c = await setup();
  c.set.game = true;
  const asked = github({ '1.7.132': image('1.7.132') });
  await c.u.check();
  c.u.afterGame(); // (another game is still open)
  assert.deepEqual(asked, []);
  c.set.game = false;
  c.u.afterGame();
  await c.u.working;
  assert.equal(c.version(), '1.7.132');
});

test('a game opened during the download: not even tried until it closes', { skip: !linux }, async () => {
  const c = await setup();
  const mark = path.join(c.dir, 'state', 'tried');
  const body = Buffer.from(String(image('1.7.132')).replace('#!/bin/sh\n', `#!/bin/sh\ntouch '${mark}'\n`));
  github({ '1.7.132': body }, { onDownload: () => (c.set.game = true) });
  const done = c.u.check();
  while (!c.u.holding) await new Promise((r) => setTimeout(r, 10));
  assert.equal(c.u.status().holding, '1.7.132');
  c.u.afterGame(); // (another one is open)
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(fs.existsSync(mark), false);
  assert.equal(c.version(), '1.7.131');
  c.set.game = false;
  c.u.afterGame();
  assert.equal((await done).ready, '1.7.132');
  // and when Havi Hub closes with the game still open
  const d = await setup();
  github({ '1.7.132': image('1.7.132') }, { onDownload: () => (d.set.game = true) });
  const other = d.u.check();
  while (!d.u.holding) await new Promise((r) => setTimeout(r, 10));
  d.u.stop();
  assert.equal((await other).error, null);
  assert.deepEqual(d.names(), [path.basename(d.file)]);
});

test('turned off and on again, or asked to install, while it is at work', { skip: !linux }, async () => {
  const c = await setup();
  let first = true;
  github({ '1.7.132': image('1.7.132') }, {
    onDownload: () => {
      if (!first) return;
      first = false;
      c.u.stop();
      c.again = c.u.check();
    },
  });
  await c.u.check();
  assert.equal((await c.again).ready, '1.7.132');
  // a look that would only offer it, and the button pressed meanwhile
  const d = await setup();
  d.set.auto = false;
  github({ '1.7.132': image('1.7.132') });
  const look = d.u.check({ asked: true });
  const install = d.u.check({ asked: true, install: true });
  assert.equal((await look).ready, '');
  assert.equal((await install).ready, '1.7.132');
});

test('turned off while another call waits for it: that one does not go on', { skip: !linux }, async () => {
  const c = await setup();
  let joined;
  const asked = github({ '1.7.132': image('1.7.132') }, {
    onDownload: () => {
      joined = c.u.check({ asked: true, install: true });
      c.set.auto = false;
      c.u.stop();
    },
  });
  await c.u.check();
  assert.equal((await joined).ready, '');
  assert.equal(asked.filter((x) => x.endsWith('.AppImage')).length, 1);
  assert.equal(c.version(), '1.7.131');
});

test('a game opened while the new one is tried: it takes its place when it closes', { skip: !linux }, async () => {
  const c = await setup();
  const mark = path.join(c.dir, 'state', 'tried');
  c.u.tryEnv = () => ((c.set.game = true), process.env);
  github({ '1.7.132': Buffer.from(String(image('1.7.132')).replace('#!/bin/sh\n', `#!/bin/sh\ntouch '${mark}'\n`)) });
  const done = c.u.check();
  while (!c.u.holding) await new Promise((r) => setTimeout(r, 10));
  assert.equal(fs.existsSync(mark), true);
  assert.equal(c.version(), '1.7.131');
  c.set.game = false;
  c.u.afterGame();
  assert.equal((await done).ready, '1.7.132');
});

test('ended by the system twice when tried: not downloaded again on its own', { skip: !linux }, async () => {
  const c = await setup();
  const asked = github({ '1.7.132': Buffer.from('#!/bin/sh\nkill -9 $$\n') });
  const downloads = () => asked.filter((x) => x.endsWith('.AppImage')).length;
  for (let i = 0; i < 3; i++) assert.match(text(await (await c.make()).check()), /no pudo abrirse en este equipo/);
  assert.equal(downloads(), 2);
});

test('a file that can not be replaced after all: by hand from then on', { skip: !linux }, async (t) => {
  const c = await setup();
  const asked = github({ '1.7.132': image('1.7.132') });
  const rename = fsp.rename;
  t.mock.method(fsp, 'rename', (from, to) => (to === c.file ? Promise.reject(Object.assign(new Error('no'), { code: 'EPERM' })) : rename(from, to)));
  const st = await c.u.check();
  assert.deepEqual([st.mode, st.locked, st.ready], ['manual', true, '']);
  const u = await c.make(); // the next start
  assert.equal((await u.check()).mode, 'manual');
  assert.equal(asked.filter((x) => x.endsWith('.AppImage')).length, 1);
  // put somewhere else, it updates again
  t.mock.restoreAll();
  await fsp.copyFile(c.file, `${c.file}.copy`);
  await fsp.rename(`${c.file}.copy`, c.file);
  assert.equal((await (await c.make()).check()).ready, '1.7.132');
});

test("someone else's file in a folder like /tmp: only told", { skip: !linux || process.getuid() === 0 }, async (t) => {
  const c = await setup();
  const stat = fsp.stat;
  t.mock.method(fsp, 'stat', async (p) => {
    const st = await stat(p);
    if (p === c.dir) Object.assign(st, { mode: st.mode | 0o1000, uid: 0 });
    if (p === c.file) st.uid = 0;
    return st;
  });
  assert.equal((await c.make()).mode, 'manual');
});

test('changed on the disk after the download: not even tried', { skip: !linux }, async () => {
  const c = await setup();
  github({ '1.7.132': image('1.7.132') }, { onDownload: () => (c.set.game = true) });
  const done = c.u.check();
  while (!c.u.holding) await new Promise((r) => setTimeout(r, 10));
  const part = c.names().find((x) => x.startsWith('.havihub-update-'));
  fs.appendFileSync(path.join(c.dir, part), '\n# more\n');
  c.set.game = false;
  c.u.afterGame();
  assert.match(text(await done), /SHA-256 no coincide/);
  assert.equal(c.version(), '1.7.131');
});

test('a repository that changed its name is followed; any other address is an error', async () => {
  const c = await setup();
  let to = 'https://github.com/other/Name/releases/latest';
  http.setFetch(async (input) => new Response(null, { status: 301, headers: { location: String(input).includes('/other/') ? 'https://github.com/other/Name/releases/tag/v1.7.100' : to } }));
  const st = await c.u.check();
  assert.deepEqual([st.latest, st.published, st.error], ['1.7.100', true, null]);
  for (to of ['https://github.com/login', `${REPO}/releases/latest`]) assert.match(text(await c.u.check()), /GitHub no respondió bien/);
});

test('stopped half way (turned off, or Havi Hub closing): no trace, and no error', { skip: !linux }, async () => {
  const c = await setup();
  github({ '1.7.132': image('1.7.132') }, { onDownload: () => c.u.stop() });
  const st = await c.u.check();
  assert.deepEqual([st.error, st.ready], [null, '']);
  assert.equal(c.version(), '1.7.131');
  assert.deepEqual(c.names(), [path.basename(c.file)]);
});

test('what an update cut by a crash left is removed at the next start, and nothing else', { skip: !linux }, async () => {
  const c = await setup();
  const gone = 4194304 + 7; // (no such process: above the highest number Linux gives)
  const other = `.havihub-update-1.7.132-${process.ppid}-ab12.AppImage.part`; // another copy, at work
  for (const name of [`.havihub-update-1.7.132-${gone}-ab12.AppImage`, `.havihub-update-1.7.132-${gone}-ab12.AppImage.part`, `.havihub-update-1.7.132-${gone}-ab12.AppImage.2.part`, other, '.havihub-update-notes', 'world.zip']) await fsp.writeFile(path.join(c.dir, name), 'x');
  await c.make();
  assert.deepEqual(c.names().sort(), [other, '.havihub-update-notes', path.basename(c.file), 'world.zip'].sort());
  fs.utimesSync(path.join(c.dir, other), 1, 1);
  await c.make();
  assert.ok(!c.names().includes(other), 'nor one from days ago');
});

test('a file moved or replaced by hand meanwhile is left alone', { skip: !linux }, async () => {
  const c = await setup();
  github({ '1.7.132': image('1.7.132') }, {
    onDownload: async () => {
      await fsp.writeFile(`${c.file}.new`, image('1.7.140'), { mode: 0o755 });
      await fsp.rename(`${c.file}.new`, c.file);
    },
  });
  assert.match(text(await c.u.check()), /cambió de lugar o de versión/);
  assert.equal(c.version(), '1.7.140');
  // (and not downloaded again for nothing)
  const asked = github({ '1.7.140': image('1.7.140'), '1.7.141': image('1.7.141') });
  await c.u.check();
  assert.equal(asked.length, 1);
  const d = await setup();
  github({ '1.7.132': image('1.7.132') }, { onDownload: () => fsp.rename(d.file, `${d.file}.moved`) });
  assert.match(text(await d.u.check()), /cambió de lugar o de versión/);
  assert.deepEqual(d.names(), [`${path.basename(d.file)}.moved`]);
});

test('opened through a link: the file changes and the link stays', { skip: !linux }, async () => {
  const c = await setup();
  const link = path.join(c.dir, 'state', 'havihub');
  await fsp.symlink(c.file, link);
  const u = await new AppUpdater({ version: '1.7.131', channel: 'appimage', appImage: link, arch: 'x64', stateFile: path.join(c.dir, 'state', 'b.json') }).load();
  github({ '1.7.132': image('1.7.132') });
  assert.equal((await u.check()).ready, '1.7.132');
  assert.equal(fs.readlinkSync(link), c.file);
  assert.equal(c.version(), '1.7.132');
});

test('in a folder it cannot write to: told once, not downloaded', { skip: !linux || process.getuid() === 0 }, async () => {
  const c = await setup();
  await fsp.chmod(c.dir, 0o555);
  try {
    const asked = github({ '1.7.132': image('1.7.132') });
    for (let i = 0; i < 2; i++) {
      const u = await c.make();
      const st = await u.check();
      assert.deepEqual([st.mode, st.locked, st.newer, st.ready], ['manual', true, true, '']);
    }
    assert.deepEqual(c.events, [['update:available', '1.7.132']]);
    assert.ok(asked.every((x) => x.endsWith('/latest')));
  } finally {
    await fsp.chmod(c.dir, 0o755);
  }
});

test('the other builds are told, never changed; the source code does nothing', async () => {
  for (const [channel, mode, asks] of [['deb', 'manual', 1], ['setup', 'manual', 1], ['portable', 'manual', 1], ['source', 'none', 0], ['', 'none', 0]]) {
    const c = await setup({ channel, appImage: '' });
    const asked = github({ '1.7.132': image('1.7.132') });
    const st = await c.u.check({ asked: true, install: true });
    assert.deepEqual([st.mode, st.locked, st.newer, asked.length], [mode, false, Boolean(asks), asks], channel);
  }
});

test('an answer that is not from GitHub, or no answer', async () => {
  const c = await setup();
  http.setFetch(async () => new Response(null, { status: 302, headers: { location: 'https://example.com/releases/tag/v9.9.9' } }));
  assert.match(text(await c.u.check()), /GitHub no respondió bien/);
  http.setFetch(async () => {
    throw new TypeError('fetch failed');
  });
  assert.match(text(await c.u.check()), /No hay conexión con GitHub/);
  http.setFetch(async () => new Response(null, { status: 302, headers: { location: `${REPO}/releases/tag/nightly` } }));
  assert.deepEqual([(await c.u.check()).newer, c.u.error], [false, null]);
  assert.equal(c.version(), '1.7.131');
});
