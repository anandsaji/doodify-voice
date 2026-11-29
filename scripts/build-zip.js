// Builds the production zip for the Babysitter panel / plain Docker.
//   npm run zip                -> release/doodify-voice-prod-<date>.zip           (no secrets)
//   npm run zip -- --with-env  -> release/doodify-voice-prod-with-env-<date>.zip  (.env at root, DATA_DIR=/data)
// Files sit at the zip root (no wrapping folder), text files are written with LF line endings.
// Uses only Node built-ins (zlib.deflateRawSync + zlib.crc32, Node >= 22).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const NAME = 'doodify-voice';
const WITH_ENV = process.argv.includes('--with-env');
const REQUIRED = ['DISCORD_TOKEN', 'MONGODB_URI'];
const MAX_BYTES = 100 * 1024 * 1024;

const INCLUDE = [
  'package.json', 'package-lock.json', 'src', 'assets',
  'Dockerfile', 'docker-compose.yml', '.dockerignore', '.env.example',
  'README.md', 'PRIVACY.md', 'TERMS.md',
];
const TEXT = /\.(js|cjs|mjs|json|md|yml|yaml|txt|example)$|^(Dockerfile|\.dockerignore|\.env)$/;

function fail(msg) { console.error(`zip: ${msg}`); process.exit(1); }

function collect(rel, out) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) fail(`missing ${rel}`);
  if (fs.statSync(abs).isDirectory()) {
    for (const entry of fs.readdirSync(abs).sort()) collect(path.posix.join(rel, entry), out);
  } else {
    out.push({ name: rel, data: fs.readFileSync(abs) });
  }
}

function toLF(file) {
  if (!TEXT.test(path.posix.basename(file.name))) return file;
  return { ...file, data: Buffer.from(file.data.toString('utf8').replace(/\r\n/g, '\n'), 'utf8') };
}

function parseEnv(text) {
  const out = {};
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function buildZip(files) {
  const { time, date } = dosTime(new Date());
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const crc = zlib.crc32(f.data) >>> 0;
    const comp = zlib.deflateRawSync(f.data, { level: 9 });
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8); local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    locals.push(local, name, comp);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE((3 << 8) | 20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8); central.writeUInt16LE(8, 10); central.writeUInt16LE(time, 12); central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(f.data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt16LE(0, 30); central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34); central.writeUInt16LE(0, 36); central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const files = [];
for (const rel of INCLUDE) collect(rel, files);

if (WITH_ENV) {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) fail('--with-env needs a .env file next to package.json');
  const env = parseEnv(fs.readFileSync(envPath, 'utf8'));
  for (const key of REQUIRED) if (!env[key] || !env[key].trim()) fail(`${key} is empty in .env`);
  env.DATA_DIR = '/data';
  const body = Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  files.push({ name: '.env', data: Buffer.from(body, 'utf8') });
  console.log('.env keys in zip (values masked):');
  for (const [k, v] of Object.entries(env)) console.log(`  ${k}=${k === 'DATA_DIR' ? v : v ? '***' : '(empty)'}`);
}

const zip = buildZip(files.map(toLF));
if (zip.length > MAX_BYTES) fail(`zip is ${(zip.length / 1048576).toFixed(1)} MB, over the 100 MB limit`);

const day = new Date().toISOString().slice(0, 10);
const outDir = path.join(ROOT, 'release');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `${NAME}-prod${WITH_ENV ? '-with-env' : ''}-${day}.zip`);
fs.writeFileSync(out, zip);
console.log(`Wrote ${path.relative(ROOT, out)}: ${(zip.length / 1048576).toFixed(2)} MB, ${files.length} files`);
