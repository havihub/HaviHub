// Gets build/helper/qoffscreen.dll: Qt's own plugin to work without a screen,
// of the very build of Qt that the game engine brings (src/main/prism/offscreen.js),
// signed by The Qt Company. Prism Launcher's package leaves it out, and Qt's
// installer isn't something to run in a build, so it is read from inside the
// package of Qt that PyQt publishes on PyPI: only that file (some 50 KB of 78 MB),
// checked against its SHA-256.
//   node scripts/fetch-offscreen.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { readRemoteZip } = require('../src/main/util/remotezip.js');
const { QT, PLUGIN } = require('../src/main/prism/offscreen.js');

const URL_ = 'https://files.pythonhosted.org/packages/f6/56/62457dd9b5738f65b9fb4ac6b3120bc0bfa0bc335857fdd456b94b0a6079/pyqt6_qt6-6.11.2-py3-none-win_amd64.whl';
const ENTRY = 'PyQt6/Qt6/plugins/platforms/qoffscreen.dll';
const SHA256 = '95391476bba1d0b50cc822b93d7509341024cc7c18cd615f82e471a3e3a61caa';

const file = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'build', 'helper', PLUGIN);
const sum = (b) => crypto.createHash('sha256').update(b).digest('hex');

if (!URL_.includes(`-${QT}-`)) throw new Error(`The engine's Qt is ${QT}: the address and the SHA-256 here are of another one.`);
if (!fs.existsSync(file) || sum(fs.readFileSync(file)) !== SHA256) {
  const { files } = await readRemoteZip(URL_, [ENTRY]);
  const got = files[ENTRY];
  if (!got || sum(got) !== SHA256) throw new Error(`${ENTRY} is not the expected file`);
  fs.writeFileSync(file, got);
}
console.log('ready', file, fs.statSync(file).size, 'bytes');
