import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseLRC,
  formatTime,
  parseTimeInput,
  serializeLRC,
  offsetLyricsTime,
  shiftFollowingLyrics,
  stripInlineWordTags,
  applyMetaOffset,
  cjkSpaceText,
} from '../js/lrc-parser.js';
import {
  detectLyricsFormat,
  parseSRT,
  parseVTT,
  parseASS,
  parseAnyLyrics,
  toSRT,
  toVTT,
  toASS,
  toTXT,
  convertLyrics,
  mergeBilingualLyrics,
  analyzeLyrics,
  autoFixLyrics,
} from '../js/subtitles.js';
import { decodeTextBytes, applyBomIfNeeded } from '../js/encoding.js';
import { HistoryManager } from '../js/history.js';
import {
  saveDraft,
  loadDraft,
  clearDraft,
  saveThemePreference,
  loadThemePreference,
} from '../js/storage.js';

test('formatTime fixes carry-over rounding bug (no 00:59.1000 or 00:60.00)', () => {
  assert.equal(formatTime(59.9999, true), '01:00.000');
  assert.equal(formatTime(59.996, false), '01:00.00');
  assert.equal(formatTime(119.999, true), '01:59.999');
  assert.equal(formatTime(-1, false), '00:00.00');
});

test('parseLRC handles BOM, hh:mm:ss, comma ms, multi-tags, and metadata', () => {
  const input = '\uFEFF[ti:夜に駆ける]\r\n[ar:YOASOBI]\r\n[offset:500]\r\n[00:01,50][01:02:03.250]第一句\r\n';
  const { meta, lyrics } = parseLRC(input);
  assert.equal(meta.ti, '夜に駆ける');
  assert.equal(meta.ar, 'YOASOBI');
  assert.equal(meta.offset, '500');
  assert.equal(lyrics.length, 2);
  assert.equal(lyrics[0].time, 1.5);
  assert.equal(lyrics[1].time, 3723.25);

  const baked = applyMetaOffset(meta, lyrics);
  assert.equal(baked.appliedMs, 500);
  assert.equal(baked.meta.offset, undefined);
  assert.equal(baked.lyrics[0].time, 2.0);
});

test('parseTimeInput supports hh:mm:ss, comma decimal, and plain seconds', () => {
  assert.equal(parseTimeInput('01:23,45'), 83.45);
  assert.equal(parseTimeInput('1:02:03.500'), 3723.5);
  assert.equal(parseTimeInput('45.2'), 45.2);
  assert.equal(parseTimeInput('invalid'), null);
});

test('serializeLRC omits empty metadata separator and supports mergeSameTime & BOM', () => {
  const out = serializeLRC({}, [{ time: 1.2, text: 'Hello' }], { bom: true });
  assert.equal(out, '\uFEFF[00:01.20]Hello\n');

  const merged = serializeLRC(
    { ti: 'Song' },
    [
      { time: 2, text: 'Original' },
      { time: 2, text: '译文' },
    ],
    { mergeSameTime: true, separator: ' / ' }
  );
  assert.match(merged, /\[ti:Song\]\n\n\[00:02\.00\]Original \/ 译文\n$/);
});

test('shiftFollowingLyrics respects oldTime when anchor is dragged past another line', () => {
  const l1 = { time: 10, text: 'A' };
  const l2 = { time: 15, text: 'B' };
  const l3 = { time: 20, text: 'C' };
  const lyrics = [l1, l2, l3];
  // Simulate dragging l1 from 10 -> 18 (past l2 at 15)
  l1.time = 18;
  const shifted = shiftFollowingLyrics(lyrics, l1, 8, { oldTime: 10 });
  assert.equal(shifted, 2);
  assert.equal(l2.time, 23);
  assert.equal(l3.time, 28);
});

test('cjkSpaceText spaces CJK and ASCII while protecting word tags and ASS overrides', () => {
  assert.equal(cjkSpaceText('在Windows11上运行iLRC'), '在 Windows11 上运行 iLRC');
  assert.equal(
    cjkSpaceText('<00:01.20>你好World{\\rSecondary}测试123'),
    '<00:01.20>你好 World{\\rSecondary}测试 123'
  );
  assert.equal(stripInlineWordTags('<00:01.00>Hello <00:02.00>世界'), 'Hello 世界');
});

test('SRT / VTT / ASS / TXT multi-format parsing and round-trip conversion', () => {
  const lrc = '[ti:测试歌曲]\n[00:01.00]<00:01.10>Hello\n[00:04.00]世界\n';
  const srt = convertLyrics(lrc, { toFormat: 'srt' });
  assert.match(srt, /1\n00:00:01,000 --> 00:00:03,950\nHello/);

  const parsedSrt = parseSRT(srt);
  assert.equal(parsedSrt.lyrics.length, 2);
  assert.equal(parsedSrt.lyrics[0].time, 1);

  const vtt = toVTT({ ti: 'Demo' }, parsedSrt.lyrics);
  assert.match(vtt, /^WEBVTT - Demo/);
  const parsedVtt = parseVTT('WEBVTT\n\nNOTE skip me\n\n00:05.500 --> 00:08.000\nLine 1\n');
  assert.equal(parsedVtt.lyrics.length, 1);
  assert.equal(parsedVtt.lyrics[0].time, 5.5);

  const ass = toASS({ ti: 'MV' }, [{ time: 2, text: '日本語\n中文翻译' }]);
  assert.match(ass, /Dialogue: 0,0:00:02\.00,0:00:06\.00,Default,,0,0,0,,日本語\\N\{\\rSecondary\}中文翻译/);
  const parsedAss = parseASS(ass);
  assert.equal(parsedAss.lyrics[0].text, '日本語\n中文翻译');

  const txt = toTXT(parsedSrt.lyrics, { includeTimestamps: true });
  assert.equal(txt, '[00:01.00] Hello\n[00:04.00] 世界\n');
  assert.equal(detectLyricsFormat(vtt, 'a.txt'), 'vtt');
  assert.equal(detectLyricsFormat(ass, 'a.txt'), 'ass');
  assert.equal(parseAnyLyrics('第一行\n第二行', 'plain.txt').format, 'txt');
});

test('mergeBilingualLyrics aligns primary and secondary cues within tolerance', () => {
  const jp = [
    { time: 1.0, text: '朝が来る' },
    { time: 5.0, text: '光の中' },
  ];
  const zh = [
    { time: 1.15, text: '清晨到来' },
    { time: 4.85, text: '光芒之中' },
    { time: 12.0, text: '译者注' },
  ];
  const merged = mergeBilingualLyrics(jp, zh, { tolerance: 0.3, mode: 'newline' });
  assert.equal(merged.matchedCount, 2);
  assert.equal(merged.unmatchedSecondary, 1);
  assert.equal(merged.lyrics[0].text, '朝が来る\n清晨到来');
  assert.equal(merged.lyrics[1].text, '光の中\n光芒之中');
  assert.equal(merged.lyrics[2].text, '译者注');
});

test('analyzeLyrics & autoFixLyrics detect and repair timeline issues', () => {
  const meta = { ti: 'Test', offset: '200' };
  const lyrics = [
    { time: -1, text: 'Negative' },
    { time: 5, text: 'Same' },
    { time: 5, text: 'Same' },
    { time: 8, text: '   ' },
    { time: 12, text: '<00:12.10>Word' },
  ];
  const diag = analyzeLyrics(lyrics, { duration: 10, meta });
  assert.equal(diag.stats.negativeCount, 1);
  assert.equal(diag.stats.beyondDurationCount, 1);
  assert.equal(diag.stats.emptyCount, 1);
  assert.equal(diag.stats.pendingOffsetMs, 200);
  assert.equal(diag.stats.wordTagCount, 1);

  const fixed = autoFixLyrics(meta, lyrics, {
    duration: 10,
    removeEmpty: true,
    stripWordTags: true,
    dedupeSameText: true,
    applyOffset: true,
  });
  assert.equal(fixed.meta.offset, undefined);
  assert.equal(fixed.lyrics.length, 3);
  assert.ok(fixed.lyrics.every((l) => l.time >= 0 && l.time <= 10));
  assert.equal(fixed.lyrics[2].text, 'Word');
});

test('decodeTextBytes auto-detects UTF-8 BOM, UTF-16LE BOM, and Shift-JIS / GB18030', () => {
  const utf8Bom = new Uint8Array([0xEF, 0xBB, 0xBF, ...Buffer.from('[ti:测试]', 'utf8')]);
  assert.deepEqual(decodeTextBytes(utf8Bom), { text: '[ti:测试]', encoding: 'utf-8', bom: true });

  const utf16le = new Uint8Array([0xFF, 0xFE, ...Buffer.from('你好', 'utf16le')]);
  const dec16 = decodeTextBytes(utf16le);
  assert.equal(dec16.encoding, 'utf-16le');
  assert.equal(dec16.bom, true);
  assert.equal(dec16.text, '你好');

  // Shift-JIS bytes for "[00:01.00]こんにちは世界"
  const sjis = new Uint8Array([
    0x5B, 0x30, 0x30, 0x3A, 0x30, 0x31, 0x2E, 0x30, 0x30, 0x5D,
    0x82, 0xB1, 0x82, 0xF1, 0x82, 0xC9, 0x82, 0xBF, 0x82, 0xCD, 0x90, 0xA2, 0x8A, 0x45,
  ]);
  const decSjis = decodeTextBytes(sjis);
  assert.equal(decSjis.encoding, 'shift_jis');
  assert.equal(decSjis.text, '[00:01.00]こんにちは世界');
  assert.equal(applyBomIfNeeded('abc', true), '\uFEFFabc');
});

test('HistoryManager clones snapshots cleanly and supports undo/redo', () => {
  const h = new HistoryManager(3);
  const lyrics = [{ time: 1, text: 'one' }];
  const meta = { ti: 'A' };
  h.clear(lyrics, meta);
  h.push(lyrics, meta, 'dup'); // deduplicated
  assert.equal(h.canUndo(), false);

  lyrics[0].text = 'two';
  h.push(lyrics, meta, 'edit 1');
  assert.equal(h.canUndo(), true);
  lyrics[0].text = 'three'; // mutate original without push
  const prev = h.undo();
  assert.equal(prev.lyrics[0].text, 'one');
  const next = h.redo();
  assert.equal(next.lyrics[0].text, 'two');
});

test('storage helpers safely persist draft & theme on mock storage', () => {
  const map = new Map();
  const mockStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  assert.equal(saveDraft({ meta: { ti: 'Draft' }, lyrics: [{ time: 3, text: 'Hi' }] }, mockStorage), true);
  const loaded = loadDraft(mockStorage);
  assert.equal(loaded.meta.ti, 'Draft');
  assert.equal(loaded.lyrics[0].text, 'Hi');
  clearDraft(mockStorage);
  assert.equal(loadDraft(mockStorage), null);

  saveThemePreference('light', mockStorage);
  assert.equal(loadThemePreference(mockStorage), 'light');
});
