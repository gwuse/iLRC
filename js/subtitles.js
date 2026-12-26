/**
 * 多格式字幕与歌词转换、双语对齐合并、时间轴诊断与自动修复引擎
 * 支持格式：LRC / SRT / WebVTT (.vtt) / ASS (.ass/.ssa) / 纯文本 (.txt)
 * 零外部依赖，同时在浏览器与 Node.js 中运行
 */

import {
  parseLRC,
  serializeLRC,
  formatTime,
  stripInlineWordTags,
  hasInlineWordTags,
  parseMetaOffsetMs,
  applyMetaOffset,
  offsetLyricsTime,
} from './lrc-parser.js';

function stripBom(text) {
  return text && text.charCodeAt(0) === 0xFEFF ? text.slice(1) : (text || '');
}

/**
 * 格式化 SRT / VTT 时间戳: HH:MM:SS,mmm 或 HH:MM:SS.mmm
 */
export function formatSubtitleTimestamp(seconds, sep = ',') {
  const safe = seconds == null || isNaN(seconds) || seconds < 0 ? 0 : seconds;
  const totalMs = Math.round(safe * 1000);
  const hrs = Math.floor(totalMs / 3600000);
  const min = Math.floor((totalMs % 3600000) / 60000);
  const sec = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}${sep}${String(ms).padStart(3, '0')}`;
}

/**
 * 格式化 ASS 时间戳: H:MM:SS.cc (两位厘秒)
 */
export function formatAssTimestamp(seconds) {
  const safe = seconds == null || isNaN(seconds) || seconds < 0 ? 0 : seconds;
  const totalCs = Math.round(safe * 100);
  const hrs = Math.floor(totalCs / 360000);
  const min = Math.floor((totalCs % 360000) / 6000);
  const sec = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${hrs}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/**
 * 解析 SRT / VTT 时间戳为秒数，支持 MM:SS.mmm 和 HH:MM:SS,mmm
 */
export function parseSubtitleTimestamp(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const m = raw.trim().match(/^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (!m) return null;
  const hrs = m[1] ? parseInt(m[1], 10) : 0;
  const min = parseInt(m[2], 10);
  const sec = parseInt(m[3], 10);
  const msStr = (m[4] || '0').padEnd(3, '0').slice(0, 3);
  return hrs * 3600 + min * 60 + sec + parseInt(msStr, 10) / 1000;
}

/**
 * 自动识别文本格式：lrc | srt | vtt | ass | txt
 */
export function detectLyricsFormat(text, filename = '') {
  const clean = stripBom(text).trim();
  const ext = (filename.split('.').pop() || '').toLowerCase();

  if (clean.startsWith('WEBVTT')) return 'vtt';
  if (/^\[Script Info\]/im.test(clean) || /^Dialogue:\s*\d+,/im.test(clean)) return 'ass';
  if (/\d{1,2}:\d{2}:\d{2}[,.]\d{2,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{2,3}/.test(clean)) {
    return ext === 'vtt' ? 'vtt' : 'srt';
  }
  if (/\d{1,2}:\d{2}\.\d{3}\s*-->\s*\d{1,2}:\d{2}\.\d{3}/.test(clean)) return 'vtt';
  if (/\[\d{1,3}:\d{2}(?:[.,]\d{1,3})?\]/.test(clean)) return 'lrc';

  if (['lrc', 'srt', 'vtt', 'ass', 'ssa', 'txt'].includes(ext)) {
    return ext === 'ssa' ? 'ass' : ext;
  }
  return 'txt';
}

/**
 * 解析 SRT 文本
 */
export function parseSRT(text) {
  const clean = stripBom(text);
  const blocks = clean.split(/\r?\n\s*\r?\n/);
  const lyrics = [];
  const timeRe = /^(\d{1,3}:\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*(\d{1,3}:\d{2}:\d{2}[,.]\d{1,3})(?:\s+.*)?$/;

  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
    if (!lines.length) continue;
    let idx = 0;
    if (/^\d+$/.test(lines[0].trim())) idx = 1;
    if (idx >= lines.length) continue;
    const m = lines[idx].trim().match(timeRe);
    if (!m) continue;
    const start = parseSubtitleTimestamp(m[1]);
    const end = parseSubtitleTimestamp(m[2]);
    if (start === null) continue;
    const body = lines
      .slice(idx + 1)
      .join('\n')
      .replace(/<\/?(?:b|i|u|font|c)[^>]*>/gi, '')
      .replace(/\{\\[^}]*\}/g, '')
      .trim();
    lyrics.push({
      time: Math.round(start * 1000) / 1000,
      ...(end !== null && end > start ? { endTime: Math.round(end * 1000) / 1000 } : {}),
      text: body,
    });
  }

  lyrics.sort((a, b) => a.time - b.time);
  return { meta: {}, lyrics };
}

/**
 * 解析 WebVTT 文本（支持 NOTE / STYLE / REGION 块跳过及 MM:SS.mmm 短格式）
 */
export function parseVTT(text) {
  const clean = stripBom(text);
  const blocks = clean.split(/\r?\n\s*\r?\n/);
  const lyrics = [];
  const meta = {};
  const timeRe = /^((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3})(?:\s+.*)?$/;

  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((l) => l.trimEnd());
    const nonEmpty = lines.filter((l) => l.trim() !== '');
    if (!nonEmpty.length) continue;

    const first = nonEmpty[0].trim();
    if (first.startsWith('WEBVTT')) {
      const title = first.replace(/^WEBVTT\s*[-:]?\s*/, '').trim();
      if (title) meta.ti = title;
      continue;
    }
    if (/^(?:NOTE|STYLE|REGION)\b/i.test(first)) continue;

    let timeIdx = -1;
    let timeMatch = null;
    for (let i = 0; i < Math.min(2, nonEmpty.length); i++) {
      const m = nonEmpty[i].trim().match(timeRe);
      if (m) {
        timeIdx = i;
        timeMatch = m;
        break;
      }
    }
    if (!timeMatch) continue;

    const start = parseSubtitleTimestamp(timeMatch[1]);
    const end = parseSubtitleTimestamp(timeMatch[2]);
    if (start === null) continue;

    const body = nonEmpty
      .slice(timeIdx + 1)
      .join('\n')
      .replace(/<\/?(?:c(?:\.[^>]*)?|b|i|u|v|lang|ruby|rt)[^>]*>/gi, '')
      .trim();
    lyrics.push({
      time: Math.round(start * 1000) / 1000,
      ...(end !== null && end > start ? { endTime: Math.round(end * 1000) / 1000 } : {}),
      text: body,
    });
  }

  lyrics.sort((a, b) => a.time - b.time);
  return { meta, lyrics };
}

/**
 * 解析 ASS / SSA 文本
 */
export function parseASS(text) {
  const clean = stripBom(text);
  const lines = clean.split(/\r?\n/);
  const meta = {};
  const lyrics = [];
  let inEvents = false;
  let formatFields = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      inEvents = /^\[Events\]$/i.test(line);
      continue;
    }
    if (!inEvents) {
      const titleMatch = line.match(/^Title:\s*(.+)$/i);
      if (titleMatch && !meta.ti) meta.ti = titleMatch[1].trim();
      continue;
    }
    if (/^Format:/i.test(line)) {
      formatFields = line.slice(7).split(',').map((f) => f.trim());
      continue;
    }
    if (/^Dialogue:/i.test(line)) {
      const payload = line.slice(9).trim();
      const parts = [];
      let pos = 0;
      for (let i = 0; i < formatFields.length - 1; i++) {
        const comma = payload.indexOf(',', pos);
        if (comma < 0) break;
        parts.push(payload.slice(pos, comma).trim());
        pos = comma + 1;
      }
      parts.push(payload.slice(pos));

      const startIdx = formatFields.findIndex((f) => f.toLowerCase() === 'start');
      const endIdx = formatFields.findIndex((f) => f.toLowerCase() === 'end');
      const textIdx = formatFields.findIndex((f) => f.toLowerCase() === 'text');
      const start = parseSubtitleTimestamp(parts[startIdx >= 0 ? startIdx : 1]);
      const end = parseSubtitleTimestamp(parts[endIdx >= 0 ? endIdx : 2]);
      if (start === null) continue;

      const rawText = (parts[textIdx >= 0 ? textIdx : parts.length - 1] || '')
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N|\\n/g, '\n')
        .replace(/\\h/g, ' ')
        .trim();

      lyrics.push({
        time: Math.round(start * 1000) / 1000,
        ...(end !== null && end > start ? { endTime: Math.round(end * 1000) / 1000 } : {}),
        text: rawText,
      });
    }
  }

  lyrics.sort((a, b) => a.time - b.time);
  return { meta, lyrics };
}

/**
 * 解析纯文本歌词（为无时间戳歌词生成初始占位时间或等距分布，供打轴模式使用）
 */
export function parsePlainLyrics(text, options = {}) {
  const { startAt = 0, stepSeconds = 3 } = options;
  const clean = stripBom(text);
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const lyrics = lines.map((line, i) => ({
    time: Math.round((startAt + i * stepSeconds) * 100) / 100,
    text: line,
  }));
  return { meta: {}, lyrics };
}

/**
 * 统一解析任意支持格式
 */
export function parseAnyLyrics(text, filename = '', options = {}) {
  const format = options.format || detectLyricsFormat(text, filename);
  if (format === 'srt') return { format, ...parseSRT(text) };
  if (format === 'vtt') return { format, ...parseVTT(text) };
  if (format === 'ass' || format === 'ssa') return { format: 'ass', ...parseASS(text) };
  if (format === 'lrc') return { format, ...parseLRC(text) };
  return { format: 'txt', ...parsePlainLyrics(text, options) };
}

/**
 * 根据时间轴排序并计算每条字幕的起止时间 [start, end]
 */
function buildTimedCues(lyrics = [], options = {}) {
  const {
    defaultLastDuration = 4.0,
    minDuration = 0.6,
    maxDuration = 12.0,
    gap = 0.05,
    duration = 0,
    stripWordTags = true,
  } = options;

  const sorted = [...lyrics].sort((a, b) => a.time - b.time);
  const cues = [];

  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i];
    const start = Math.max(0, item.time);
    let end = item.endTime != null && item.endTime > start ? item.endTime : null;

    if (end === null) {
      let nextDifferentStart = null;
      for (let j = i + 1; j < sorted.length; j++) {
        if (sorted[j].time > start + 0.02) {
          nextDifferentStart = sorted[j].time;
          break;
        }
      }
      if (nextDifferentStart !== null) {
        end = Math.min(start + maxDuration, Math.max(start + minDuration, nextDifferentStart - gap));
      } else {
        end = start + defaultLastDuration;
      }
    }

    if (duration > 0 && end > duration) {
      end = Math.max(start + 0.2, duration);
    }

    const rawText = String(item.text ?? '');
    const text = stripWordTags ? stripInlineWordTags(rawText) : rawText;
    cues.push({ start, end, text });
  }

  return cues;
}

/**
 * 序列化为 SRT 格式
 */
export function toSRT(lyrics = [], options = {}) {
  const { bom = false } = options;
  const cues = buildTimedCues(lyrics, options);
  const blocks = cues.map((cue, idx) => {
    const startStr = formatSubtitleTimestamp(cue.start, ',');
    const endStr = formatSubtitleTimestamp(cue.end, ',');
    return `${idx + 1}\n${startStr} --> ${endStr}\n${cue.text}`;
  });
  const body = blocks.join('\n\n') + (blocks.length ? '\n' : '');
  return bom ? `\uFEFF${body}` : body;
}

/**
 * 序列化为 WebVTT 格式
 */
export function toVTT(meta = {}, lyrics = [], options = {}) {
  const { bom = false } = options;
  const cues = buildTimedCues(lyrics, options);
  const header = meta?.ti ? `WEBVTT - ${meta.ti}` : 'WEBVTT';
  const blocks = cues.map((cue) => {
    const startStr = formatSubtitleTimestamp(cue.start, '.');
    const endStr = formatSubtitleTimestamp(cue.end, '.');
    return `${startStr} --> ${endStr}\n${cue.text}`;
  });
  const body = `${header}\n\n` + (blocks.length ? `${blocks.join('\n\n')}\n` : '');
  return bom ? `\uFEFF${body}` : body;
}

/**
 * 序列化为 ASS 字幕格式（16:9 MV 友好样式，自动将多行双语转成主副行）
 */
export function toASS(meta = {}, lyrics = [], options = {}) {
  const { bom = false, bilingualSecondaryScale = true } = options;
  const cues = buildTimedCues(lyrics, options);
  const title = meta?.ti || 'iLRC Export';
  const header = [
    '[Script Info]',
    `Title: ${title}`,
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'PlayResX: 1920',
    'PlayResY: 1080',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Microsoft YaHei,58,&H00FFFFFF,&H000088EF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2.6,1.2,2,40,40,46,1',
    'Style: Secondary,Microsoft YaHei,42,&H00D8DEE9,&H000088EF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2.0,1.0,2,40,40,46,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events = cues.map((cue) => {
    const startStr = formatAssTimestamp(cue.start);
    const endStr = formatAssTimestamp(cue.end);
    const parts = cue.text.split(/\r?\n/);
    let assText = parts.join('\\N');
    if (bilingualSecondaryScale && parts.length === 2) {
      assText = `${parts[0]}\\N{\\rSecondary}${parts[1]}`;
    }
    return `Dialogue: 0,${startStr},${endStr},Default,,0,0,0,,${assText}`;
  });

  const body = header.concat(events).join('\n') + '\n';
  return bom ? `\uFEFF${body}` : body;
}

/**
 * 导出纯文本歌词（可选附带 [mm:ss.xx] 时间戳）
 */
export function toTXT(lyrics = [], options = {}) {
  const { includeTimestamps = false, precise = false, stripWordTags = true, bom = false } = options;
  const sorted = [...lyrics].sort((a, b) => a.time - b.time);
  const lines = sorted.map((item) => {
    const raw = String(item.text ?? '');
    const text = stripWordTags ? stripInlineWordTags(raw) : raw;
    return includeTimestamps ? `[${formatTime(item.time, precise)}] ${text}` : text;
  });
  const body = lines.join('\n') + (lines.length ? '\n' : '');
  return bom ? `\uFEFF${body}` : body;
}

/**
 * 一站式多格式转换入口
 */
export function convertLyrics(text, options = {}) {
  const {
    fromFormat,
    toFormat = 'lrc',
    filename = '',
    offsetSeconds = 0,
    applyOffsetTag = false,
    precise = false,
    bom = false,
    stripWordTags = true,
    includeTimestamps = false,
    duration = 0,
  } = options;

  const parsed = parseAnyLyrics(text, filename, { format: fromFormat });
  let meta = { ...parsed.meta };
  let lyrics = parsed.lyrics;

  if (applyOffsetTag && parseMetaOffsetMs(meta) !== null) {
    const applied = applyMetaOffset(meta, lyrics);
    meta = applied.meta;
    lyrics = applied.lyrics;
  }

  if (offsetSeconds && Number.isFinite(offsetSeconds)) {
    lyrics = offsetLyricsTime(lyrics, offsetSeconds);
  }

  const target = (toFormat || 'lrc').toLowerCase();
  if (target === 'lrc') {
    return serializeLRC(meta, lyrics, { precise, bom, stripWordTags: false });
  }
  if (target === 'srt') {
    return toSRT(lyrics, { bom, stripWordTags, duration });
  }
  if (target === 'vtt') {
    return toVTT(meta, lyrics, { bom, stripWordTags, duration });
  }
  if (target === 'ass' || target === 'ssa') {
    return toASS(meta, lyrics, { bom, stripWordTags, duration });
  }
  if (target === 'txt') {
    return toTXT(lyrics, { includeTimestamps, precise, stripWordTags, bom });
  }
  throw new Error(`Unsupported target format: ${toFormat}`);
}

/**
 * 双语字幕/歌词时间轴智能对齐合并
 * @param {Array} primaryLyrics 主语言歌词
 * @param {Array} secondaryLyrics 译文歌词
 * @param {Object} options { tolerance, mode: 'newline'|'slash'|'dual-line' }
 */
export function mergeBilingualLyrics(primaryLyrics = [], secondaryLyrics = [], options = {}) {
  const { tolerance = 0.35, mode = 'newline' } = options;
  const primary = [...primaryLyrics].sort((a, b) => a.time - b.time);
  const secondary = [...secondaryLyrics].sort((a, b) => a.time - b.time);
  const usedSec = new Array(secondary.length).fill(false);

  const merged = [];
  let matchedCount = 0;

  let secCursor = 0;
  for (const p of primary) {
    while (secCursor < secondary.length && secondary[secCursor].time < p.time - tolerance) {
      secCursor++;
    }
    let bestIdx = -1;
    let bestDiff = Infinity;
    for (let j = secCursor; j < secondary.length; j++) {
      if (usedSec[j]) continue;
      const diff = Math.abs(secondary[j].time - p.time);
      if (secondary[j].time > p.time + tolerance) break;
      if (diff <= tolerance && diff < bestDiff) {
        bestDiff = diff;
        bestIdx = j;
      }
    }

    if (bestIdx >= 0) {
      usedSec[bestIdx] = true;
      matchedCount++;
      const s = secondary[bestIdx];
      if (mode === 'dual-line') {
        merged.push({ ...p });
        merged.push({ time: p.time, text: s.text, ...(p.endTime != null ? { endTime: p.endTime } : {}) });
      } else {
        const sep = mode === 'slash' ? ' / ' : '\n';
        const combined = s.text && s.text !== p.text ? `${p.text}${sep}${s.text}` : p.text;
        merged.push({ ...p, text: combined });
      }
    } else {
      merged.push({ ...p });
    }
  }

  // 保留未配对的译文行（如纯译文片尾说明）
  let unmatchedSecondary = 0;
  for (let j = 0; j < secondary.length; j++) {
    if (!usedSec[j]) {
      unmatchedSecondary++;
      merged.push({ ...secondary[j] });
    }
  }

  merged.sort((a, b) => a.time - b.time);
  return {
    lyrics: merged,
    matchedCount,
    unmatchedPrimary: primary.length - matchedCount,
    unmatchedSecondary,
  };
}

/**
 * 时间轴体检诊断
 */
export function analyzeLyrics(lyrics = [], options = {}) {
  const { duration = 0, meta = {} } = options;
  const issues = [];
  let wordTagCount = 0;
  let emptyCount = 0;
  let duplicateTimeCount = 0;
  let outOfOrderCount = 0;
  let negativeCount = 0;
  let beyondDurationCount = 0;
  let tooShortGapCount = 0;

  for (let i = 0; i < lyrics.length; i++) {
    const cur = lyrics[i];
    const t = cur.time;
    const text = String(cur.text ?? '');

    if (t < 0) {
      negativeCount++;
      issues.push({ type: 'negative_time', index: i, time: t, message: `第 ${i + 1} 行时间戳为负数 (${t}s)` });
    }
    if (duration > 0 && t > duration) {
      beyondDurationCount++;
      issues.push({ type: 'beyond_duration', index: i, time: t, message: `第 ${i + 1} 行 (${formatTime(t)}) 超出音频总时长` });
    }
    if (!text.trim()) {
      emptyCount++;
      issues.push({ type: 'empty_text', index: i, time: t, message: `第 ${i + 1} 行 (${formatTime(t)}) 为空歌词行` });
    }
    if (hasInlineWordTags(text)) {
      wordTagCount++;
    }
    if (i > 0) {
      const prev = lyrics[i - 1];
      if (t < prev.time - 1e-6) {
        outOfOrderCount++;
        issues.push({ type: 'out_of_order', index: i, time: t, message: `第 ${i + 1} 行 (${formatTime(t)}) 早于上一行 (${formatTime(prev.time)})` });
      } else if (Math.abs(t - prev.time) < 0.005) {
        duplicateTimeCount++;
        const sameText = text.trim() === String(prev.text ?? '').trim();
        issues.push({
          type: 'duplicate_time',
          index: i,
          time: t,
          sameText,
          message: sameText
            ? `第 ${i + 1} 行与上一行时间及内容完全重复 (${formatTime(t)})`
            : `第 ${i + 1} 行与上一行时间相同 (${formatTime(t)})，可能是双语歌词对`,
        });
      } else if (t - prev.time < 0.25 && text.trim() && String(prev.text ?? '').trim()) {
        tooShortGapCount++;
        issues.push({
          type: 'too_short_gap',
          index: i,
          time: t,
          message: `第 ${i + 1} 行距上一行仅 ${(t - prev.time).toFixed(2)}s`,
        });
      }
    }
  }

  const pendingOffsetMs = parseMetaOffsetMs(meta);
  if (pendingOffsetMs !== null) {
    issues.push({
      type: 'pending_offset',
      index: -1,
      time: 0,
      message: `元数据包含未烘培的 [offset:${pendingOffsetMs}] 偏移 (${pendingOffsetMs} ms)`,
    });
  }

  return {
    issues,
    stats: {
      totalLines: lyrics.length,
      emptyCount,
      duplicateTimeCount,
      outOfOrderCount,
      negativeCount,
      beyondDurationCount,
      tooShortGapCount,
      wordTagCount,
      pendingOffsetMs: pendingOffsetMs || 0,
    },
  };
}

/**
 * 一键自动修复时间轴常见问题
 */
export function autoFixLyrics(meta = {}, lyrics = [], options = {}) {
  const {
    duration = 0,
    removeEmpty = false,
    dedupeSameText = true,
    applyOffset = true,
    stripWordTags = false,
  } = options;

  let nextMeta = { ...meta };
  let working = lyrics.map((l) => ({ ...l }));
  const actions = [];

  if (applyOffset && parseMetaOffsetMs(nextMeta) !== null) {
    const applied = applyMetaOffset(nextMeta, working);
    nextMeta = applied.meta;
    working = applied.lyrics;
    actions.push(`已应用 [offset:${applied.appliedMs}]`);
  }

  let fixedClamps = 0;
  for (const item of working) {
    if (item.time < 0) {
      item.time = 0;
      fixedClamps++;
    }
    if (duration > 0 && item.time > duration) {
      item.time = Math.max(0, Math.round((duration - 0.05) * 100) / 100);
      fixedClamps++;
    }
    if (stripWordTags && hasInlineWordTags(item.text)) {
      item.text = stripInlineWordTags(item.text);
    }
  }
  if (fixedClamps > 0) actions.push(`已钳制 ${fixedClamps} 处越界时间戳`);

  if (removeEmpty) {
    const before = working.length;
    working = working.filter((l) => String(l.text ?? '').trim() !== '');
    if (before !== working.length) actions.push(`已移除 ${before - working.length} 个空行`);
  }

  working.sort((a, b) => a.time - b.time);

  if (dedupeSameText) {
    const deduped = [];
    for (const item of working) {
      const prev = deduped[deduped.length - 1];
      if (
        prev &&
        Math.abs(prev.time - item.time) < 0.005 &&
        String(prev.text ?? '').trim() === String(item.text ?? '').trim()
      ) {
        continue;
      }
      deduped.push(item);
    }
    if (deduped.length !== working.length) {
      actions.push(`已合并 ${working.length - deduped.length} 条完全重复行`);
      working = deduped;
    }
  }

  return {
    meta: nextMeta,
    lyrics: working,
    actions,
    fixedCount: actions.length,
  };
}
