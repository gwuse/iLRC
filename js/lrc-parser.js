/**
 * LRC 文件解析与序列化模块
 * 支持标准 LRC、[hh:mm:ss.xx]、逗号毫秒、增强型逐字标签 <mm:ss.xx>、多时间标签行、元数据与批量时间平移
 */

const INLINE_WORD_TAG_RE = /<\d{1,3}:\d{2}(?:[.,]\d{1,3})?>/g;
const LINE_TIME_TAG_RE = /\[(?:(\d{1,2}):)?(\d{1,3}):(\d{2})(?:[.,](\d{1,3}))?\]/g;

/**
 * 清理逐字增强 LRC 中的行内时间标签 <mm:ss.xx>
 */
export function stripInlineWordTags(text) {
  if (!text || typeof text !== 'string') return '';
  return text.replace(INLINE_WORD_TAG_RE, '').replace(/\s{2,}/g, ' ').trim();
}

export function hasInlineWordTags(text) {
  if (!text || typeof text !== 'string') return false;
  INLINE_WORD_TAG_RE.lastIndex = 0;
  return INLINE_WORD_TAG_RE.test(text);
}

/**
 * 中英日韩混排自动加空格（轻量盘古之白，自动保护行内 <mm:ss.xx> 与 {...} 特效标签）
 */
export function cjkSpaceText(text) {
  if (!text || typeof text !== 'string') return '';
  const tokens = [];
  const protectedStr = text.replace(/<\d{1,3}:\d{2}(?:[.,]\d{1,3})?>|\{[^}]*\}/g, (m) => {
    const key = `\uE000${tokens.length}\uE001`;
    tokens.push(m);
    return key;
  });

  const cjk = '\\u4E00-\\u9FFF\\u3400-\\u4DBF\\u3040-\\u30FF\\uAC00-\\uD7AF';
  const alnum = 'A-Za-z0-9';
  let spaced = protectedStr
    .replace(new RegExp(`([${cjk}])([${alnum}])`, 'g'), '$1 $2')
    .replace(new RegExp(`([${alnum}])([${cjk}])`, 'g'), '$1 $2');

  if (tokens.length > 0) {
    spaced = spaced.replace(/\uE000(\d+)\uE001/g, (_, idx) => tokens[Number(idx)] ?? '');
  }
  return spaced;
}

export function parseLRC(text) {
  if (!text || typeof text !== 'string') {
    return { meta: {}, lyrics: [] };
  }

  const normalized = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  const lines = normalized.split(/\r?\n/);
  const meta = {};
  const lyrics = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // 匹配 [mm:ss.xx] / [mm:ss,xxx] / [hh:mm:ss.xx] / [mm:ss]
    LINE_TIME_TAG_RE.lastIndex = 0;
    const timeTags = [];
    let match;
    let lastIndex = 0;

    while ((match = LINE_TIME_TAG_RE.exec(trimmed)) !== null) {
      lastIndex = LINE_TIME_TAG_RE.lastIndex;
      const hrs = match[1] ? parseInt(match[1], 10) : 0;
      const min = parseInt(match[2], 10);
      const sec = parseInt(match[3], 10);
      const msStr = match[4] || '0';
      const ms = parseInt(msStr.padEnd(3, '0').slice(0, 3), 10);
      const time = hrs * 3600 + min * 60 + sec + ms / 1000;
      timeTags.push(time);
    }

    const content = trimmed.substring(lastIndex).trim();

    // 无时间标签时，尝试解析元数据标签 [tag: value]
    if (timeTags.length === 0) {
      const metaMatch = trimmed.match(/^\[([a-zA-Z0-9_\-]+)\s*:\s*(.*)\]$/);
      if (metaMatch) {
        const key = metaMatch[1].toLowerCase();
        const value = metaMatch[2].trim();
        meta[key] = value;
      }
      continue;
    }

    // 多时间标签处理（如重复副歌标记 [01:23.45][02:34.56]歌词文本）
    for (const time of timeTags) {
      lyrics.push({ time, text: content });
    }
  }

  // 严格按时间先后排序（ES2019+ 稳定排序保留同时间戳双语行顺序）
  lyrics.sort((a, b) => a.time - b.time);

  return { meta, lyrics };
}

/**
 * 格式化时间为标准 LRC 格式字符串 (mm:ss.xx)
 * 采用总毫秒/厘秒四舍五入并向上进位，避免出现 00:59.1000 或 00:60.00
 * @param {number} seconds
 * @param {boolean} [precise=false] 是否使用 3 位毫秒 (xxx)
 */
export function formatTime(seconds, precise = false) {
  if (seconds == null || isNaN(seconds) || seconds < 0) {
    return precise ? '00:00.000' : '00:00.00';
  }
  if (precise) {
    const totalMs = Math.round(seconds * 1000);
    const min = Math.floor(totalMs / 60000);
    const sec = Math.floor((totalMs % 60000) / 1000);
    const ms = totalMs % 1000;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
  }
  const totalCs = Math.round(seconds * 100);
  const min = Math.floor(totalCs / 6000);
  const sec = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/**
 * 格式化简短时间用于 UI 显示 (00:00.00)
 */
export function formatShortTime(seconds) {
  return formatTime(seconds, false);
}

/**
 * 解析用户输入的时间字符串为秒数
 * 支持格式: 01:23.45, 1:23,45, 01:02:03.450, 83.45, 01:23
 */
export function parseTimeInput(str) {
  if (!str) return null;
  const trimmed = str.trim();

  // 支持 hh:mm:ss.xxx 或 mm:ss.xx（同时支持逗号小数）
  const hmsMatch = trimmed.match(/^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (hmsMatch) {
    const hrs = hmsMatch[1] ? parseInt(hmsMatch[1], 10) : 0;
    const min = parseInt(hmsMatch[2], 10);
    const sec = parseInt(hmsMatch[3], 10);
    const msStr = hmsMatch[4] || '0';
    const ms = parseInt(msStr.padEnd(3, '0').slice(0, 3), 10);
    return hrs * 3600 + min * 60 + sec + ms / 1000;
  }

  // 尝试匹配纯秒数格式 123.45
  const secNum = parseFloat(trimmed);
  if (!isNaN(secNum) && isFinite(secNum) && secNum >= 0) {
    return secNum;
  }

  return null;
}

/**
 * 解析元数据中的 [offset:±ms]（毫秒整数），无效返回 null
 */
export function parseMetaOffsetMs(meta = {}) {
  if (!meta || meta.offset === undefined || meta.offset === '') return null;
  const n = Number(String(meta.offset).trim());
  if (!Number.isFinite(n) || n === 0) return null;
  return n;
}

/**
 * 将元数据中的 [offset:±ms] 实际应用到全部歌词时间戳并移除 offset 字段
 */
export function applyMetaOffset(meta = {}, lyrics = []) {
  const offsetMs = parseMetaOffsetMs(meta);
  const nextMeta = { ...meta };
  delete nextMeta.offset;
  if (offsetMs === null) {
    return { meta: nextMeta, lyrics: lyrics.map((l) => ({ ...l })), appliedMs: 0 };
  }
  const shifted = offsetLyricsTime(lyrics, offsetMs / 1000);
  return { meta: nextMeta, lyrics: shifted, appliedMs: offsetMs };
}

/**
 * 将元数据和歌词数组序列化为完整 LRC 文本
 */
export function serializeLRC(meta = {}, lyrics = [], options = {}) {
  const {
    precise = false,
    stripWordTags = false,
    mergeSameTime = false,
    separator = ' / ',
    bom = false,
  } = options;
  const lines = [];

  // 元数据标准化顺序
  const standardMetaKeys = ['ti', 'ar', 'al', 'by', 'offset'];
  for (const key of standardMetaKeys) {
    if (meta[key] !== undefined && meta[key] !== '') {
      lines.push(`[${key}:${meta[key]}]`);
    }
  }

  // 其他自定义元数据
  for (const [key, val] of Object.entries(meta)) {
    if (!standardMetaKeys.includes(key) && val !== undefined && val !== '') {
      lines.push(`[${key}:${val}]`);
    }
  }

  if (lines.length > 0 && lyrics.length > 0) {
    lines.push(''); // 仅当存在元数据时添加空行分隔
  }

  const ordered = [...lyrics].sort((a, b) => a.time - b.time);
  if (mergeSameTime) {
    for (let i = 0; i < ordered.length; ) {
      const timeStr = formatTime(ordered[i].time, precise);
      const groupTexts = [];
      let j = i;
      while (j < ordered.length && formatTime(ordered[j].time, precise) === timeStr) {
        const rawText = ordered[j].text || '';
        const clean = stripWordTags ? stripInlineWordTags(rawText) : rawText;
        if (clean) groupTexts.push(clean);
        j++;
      }
      lines.push(`[${timeStr}]${groupTexts.join(separator)}`);
      i = j;
    }
  } else {
    for (const item of ordered) {
      const timeStr = formatTime(item.time, precise);
      const rawText = item.text || '';
      const text = stripWordTags ? stripInlineWordTags(rawText) : rawText;
      lines.push(`[${timeStr}]${text}`);
    }
  }

  const body = lines.join('\n') + (lines.length ? '\n' : '');
  return bom ? `\uFEFF${body}` : body;
}

/**
 * 批量时间平移（偏移量为秒，支持正负）
 */
export function offsetLyricsTime(lyrics = [], offsetSeconds = 0) {
  return lyrics.map(item => ({
    ...item,
    time: Math.max(0, Math.round((item.time + offsetSeconds) * 1000) / 1000),
    ...(item.endTime != null
      ? { endTime: Math.max(0, Math.round((item.endTime + offsetSeconds) * 1000) / 1000) }
      : {}),
  })).sort((a, b) => a.time - b.time);
}

/**
 * 将锚点行之后的所有行按相同偏移量同步平移（锁定跟随）
 * 原地修改传入的歌词对象，返回实际被平移的行数
 * @param {Array} lyrics 歌词数组（元素为对象引用）
 * @param {Object} anchor 锚点行对象
 * @param {number} delta 偏移量（秒，正数延后，负数提前）
 * @param {Object} [opts] { minTime, maxTime, oldTime } 平移后的时间钳制范围及锚点原时间
 */
export function shiftFollowingLyrics(lyrics = [], anchor, delta, opts = {}) {
  const { minTime = 0, maxTime = Infinity, oldTime = null } = opts;
  if (!anchor || delta === 0) return 0;

  // 若调用方已提前修改 anchor.time，使用 oldTime 还原原序判定后续行，防止拖拽跨行时漏移/错移
  const sorted = [...lyrics].sort((a, b) => {
    const ta = a === anchor && oldTime !== null ? oldTime : a.time;
    const tb = b === anchor && oldTime !== null ? oldTime : b.time;
    return ta - tb;
  });
  const idx = sorted.indexOf(anchor);
  if (idx < 0) return 0;
  let count = 0;
  for (let i = idx + 1; i < sorted.length; i++) {
    const item = sorted[i];
    const shifted = item.time + delta;
    item.time = Math.round(Math.max(minTime, Math.min(maxTime, shifted)) * 1000) / 1000;
    count++;
  }
  return count;
}
