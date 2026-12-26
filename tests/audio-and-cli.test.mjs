import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { parseAudioInfo } from '../js/audio-info.js';
import { createStaticServer, resolveSafeStaticPath, runCli } from '../bin/ilrc.mjs';

function makeWavBuffer({ sampleRate = 48000, channels = 2, bitsPerSample = 16, dataBytes = 192000 } = {}) {
  const buf = Buffer.alloc(44);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(channels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

function makeAtom(type, payload) {
  const out = Buffer.alloc(8 + payload.length);
  out.writeUInt32BE(out.length, 0);
  out.write(type, 4, 4, 'ascii');
  payload.copy(out, 8);
  return out;
}

function makeMultiTrackM4aBuffer() {
  // First trak is a non-audio cover/video track ('vide'), second trak is audio ('soun')
  const videHdlrPayload = Buffer.alloc(24);
  videHdlrPayload.write('vide', 8, 4, 'ascii');
  const videTrak = makeAtom('trak', makeAtom('mdia', makeAtom('hdlr', videHdlrPayload)));

  const sounHdlrPayload = Buffer.alloc(24);
  sounHdlrPayload.write('soun', 8, 4, 'ascii');
  const mdhdPayload = Buffer.alloc(24);
  mdhdPayload.writeUInt32BE(44100, 12); // timescale
  mdhdPayload.writeUInt32BE(44100 * 10, 16); // 10s

  const mp4aPayload = Buffer.alloc(28);
  mp4aPayload.writeUInt16BE(2, 16); // 2 channels
  const stsdPayload = Buffer.alloc(8);
  stsdPayload.writeUInt32BE(1, 4); // entryCount = 1
  const stsd = makeAtom('stsd', Buffer.concat([stsdPayload, makeAtom('mp4a', mp4aPayload)]));
  const stbl = makeAtom('stbl', stsd);
  const minf = makeAtom('minf', stbl);
  const sounTrak = makeAtom('trak', makeAtom('mdia', Buffer.concat([
    makeAtom('hdlr', sounHdlrPayload),
    makeAtom('mdhd', mdhdPayload),
    minf,
  ])));

  const ftyp = makeAtom('ftyp', Buffer.from('M4A \x00\x00\x00\x00M4A ', 'latin1'));
  const moov = makeAtom('moov', Buffer.concat([videTrak, sounTrak]));
  const full = Buffer.concat([ftyp, moov]);
  return full.buffer.slice(full.byteOffset, full.byteOffset + full.byteLength);
}

test('parseAudioInfo extracts WAV duration and skips non-audio trak in M4A', () => {
  const wav = parseAudioInfo(makeWavBuffer({ sampleRate: 48000, channels: 2, dataBytes: 192000 }));
  assert.equal(wav.format, 'wav');
  assert.equal(wav.sampleRate, 48000);
  assert.equal(wav.channels, 2);
  assert.equal(wav.durationSec, 1);

  const m4a = parseAudioInfo(makeMultiTrackM4aBuffer());
  assert.equal(m4a.format, 'm4a');
  assert.equal(m4a.sampleRate, 44100);
  assert.equal(m4a.channels, 2);
  assert.equal(m4a.durationSec, 10);
});

test('all frontend JS modules pass syntax check', () => {
  const jsFiles = fs.readdirSync(path.resolve('js')).filter((f) => f.endsWith('.js'));
  for (const f of jsFiles) {
    execFileSync(process.execPath, ['--check', path.resolve('js', f)]);
  }
  assert.ok(jsFiles.length >= 10);
});

test('CLI static server serves index.html with UTF-8 and blocks directory traversal', async () => {
  assert.equal(resolveSafeStaticPath(process.cwd(), '/../../etc/passwd'), null);
  const server = createStaticServer(process.cwd());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /text\/html; charset=utf-8/i);
    const html = await res.text();
    assert.match(html, /iLRC/);
    assert.match(html, /btn-tap-sync/);

    // Raw http.request preserves unnormalized traversal segment (fetch normalizes URLs client-side)
    const travStatus = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/%2e%2e/package.json', method: 'GET' }, (r) => {
        r.resume();
        resolve(r.statusCode);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(travStatus, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('CLI convert, merge, and check commands work end-to-end on Chinese/Japanese files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilrc-cli-'));
  try {
    const jpPath = path.join(tmpDir, 'jp.lrc');
    const zhPath = path.join(tmpDir, 'zh.srt');
    const outAss = path.join(tmpDir, 'out.ass');
    const outFixed = path.join(tmpDir, 'fixed.lrc');

    fs.writeFileSync(jpPath, '[ti:テスト]\n[offset:500]\n[00:01.00]こんにちはWorld\n[00:01.00]こんにちはWorld\n', 'utf8');
    fs.writeFileSync(zhPath, '1\n00:00:01,100 --> 00:00:04,000\n你好世界\n', 'utf8');

    await runCli(['merge', jpPath, zhPath, '-o', outAss, '--bom']);
    const assRaw = fs.readFileSync(outAss, 'utf8');
    assert.ok(assRaw.startsWith('\uFEFF'));
    assert.match(assRaw, /こんにちはWorld\\N\{\\rSecondary\}你好世界/);

    await runCli(['check', jpPath, '--fix', '--cjk-space', '-o', outFixed]);
    const fixedRaw = fs.readFileSync(outFixed, 'utf8');
    assert.match(fixedRaw, /\[00:01\.50\]こんにちは World/);
    assert.equal((fixedRaw.match(/こんにちは World/g) || []).length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
