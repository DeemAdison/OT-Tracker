#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const otaDir = path.join(distDir, 'ota');

if (!fs.existsSync(path.join(distDir, 'index.html'))) {
  console.error('[OTA] dist/index.html not found. Run `npm run build` first.');
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
let releaseNotes = {};
const notesPath = path.join(rootDir, 'release-notes.json');
if (fs.existsSync(notesPath)) {
  releaseNotes = JSON.parse(fs.readFileSync(notesPath, 'utf8'));
}

const webVersion = String(releaseNotes.version || pkg.version || '2.0.0').trim();
const minShellVersion = Number(releaseNotes.minShellVersion || 2);
const forceUpdate = Boolean(releaseNotes.forceUpdate);
const baseUrl = (process.env.OTA_BASE_URL || 'https://deemadison.github.io/OT-Tracker').replace(/\/+$/, '');

// CRC-32 table for standard ZIP archive generation (zero external deps, cross-platform)
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const EXCLUDED_EXTS = new Set(['.exe', '.pkg', '.zip', '.dmg', '.apk']);

function collectFiles(dir, prefix = '') {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store' || entry.name === '.nojekyll') continue;
    if (prefix === '' && entry.name === 'ota') continue;
    const fullPath = path.join(dir, entry.name);
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath, relPath));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (prefix === '' && EXCLUDED_EXTS.has(ext)) continue;
      results.push({ relPath, fullPath });
    }
  }
  return results;
}

function buildZipBuffer(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { relPath, fullPath } of files) {
    const raw = fs.readFileSync(fullPath);
    const nameBuf = Buffer.from(relPath, 'utf8');
    const crc = crc32(raw);
    const compressed = zlib.deflateRawSync(raw, { level: 9 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;

    // Local file header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(0, 10);
    lfh.writeUInt16LE(0, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(raw.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);

    localParts.push(lfh, nameBuf, payload);

    // Central directory header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(raw.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(0, 38);
    cdh.writeUInt32LE(offset, 42);

    centralParts.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

fs.mkdirSync(otaDir, { recursive: true });
const files = collectFiles(distDir);
const zipBuffer = buildZipBuffer(files);
const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');

const bundlePath = path.join(otaDir, 'web-bundle.zip');
fs.writeFileSync(bundlePath, zipBuffer);

const manifest = {
  webVersion,
  minShellVersion,
  forceUpdate,
  bundleUrl: `${baseUrl}/ota/web-bundle.zip`,
  size: zipBuffer.length,
  sha256,
  builtAt: new Date().toISOString(),
  notes: String(releaseNotes.notes || ''),
  changes: Array.isArray(releaseNotes.changes) ? releaseNotes.changes.map(String) : [],
  history: Array.isArray(releaseNotes.history) ? releaseNotes.history : [],
  releasesPageUrl: 'https://github.com/deemadison/OT-Tracker/releases',
};

const manifestPath = path.join(otaDir, 'manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log(`[OTA] Built web-bundle.zip v${webVersion} (${files.length} files, ${(zipBuffer.length / 1024).toFixed(1)} KB)`);
console.log(`[OTA] SHA-256: ${sha256}`);
console.log(`[OTA] Manifest: ${manifestPath}`);
