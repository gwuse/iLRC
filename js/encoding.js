/**
 * 多编码自动识别与 Windows BOM 处理模块
 * 零外部依赖，同时兼容浏览器与 Node.js (TextDecoder)
 */

const CJK_FALLBACK_ENCODINGS = ['gb18030', 'big5', 'shift_jis', 'euc-kr', 'windows-1252'];

function countMatches(text, regex) {
  const m = text.match(regex);
  return m ? m.length : 0;
}

/**
 * 评估解码文本的自然语言质量，避免 GB18030 / Shift-JIS / EUC-KR 字节重叠导致的误判
 */
function scoreDecodedText(text, encoding) {
  if (!text) return 0;
  const replCount = countMatches(text, /\uFFFD/g);
  const ctrlCount = countMatches(text, /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g);
  const hanCount = countMatches(text, /[\u4E00-\u9FFF]/g);
  const kanaCount = countMatches(text, /[\u3040-\u30FF]/g);
  const hangulCount = countMatches(text, /[\uAC00-\uD7AF\u1100-\u11FF]/g);
  const asciiWordCount = countMatches(text, /[A-Za-z0-9\s.,!?:;\[\]\-_'"()/]/g);
  const lrcTagBonus = countMatches(text, /\[\d{1,3}:\d{2}(?:[.,]\d{1,3})?\]/g) * 15;
  const srtTagBonus = countMatches(text, /\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/g) * 20;

  // 日文常见场景同时含假名与汉字，优先奖励 Shift-JIS 中出现平假名/片假名
  let scriptBonus = hanCount * 3 + kanaCount * 5 + hangulCount * 4 + asciiWordCount * 0.25;
  if (encoding === 'shift_jis' && kanaCount > 0) scriptBonus += kanaCount * 4;
  if (encoding === 'euc-kr' && hangulCount > 0) scriptBonus += hangulCount * 4;
  if ((encoding === 'gb18030' || encoding === 'big5') && hanCount > 0 && kanaCount === 0 && hangulCount === 0) {
    scriptBonus += hanCount * 1.5;
  }
  // 罕见私有区或冷僻半角片假名往往是 GBK 被误解为 Shift-JIS 时的产物
  const halfKanaPenalty = encoding === 'shift_jis' ? countMatches(text, /[\uFF61-\uFF9F]/g) * 4 : 0;
  const rareHangulPenalty = encoding === 'euc-kr' ? 0 : hangulCount * 0.5;

  return scriptBonus + lrcTagBonus + srtTagBonus - replCount * 40 - ctrlCount * 25 - halfKanaPenalty - rareHangulPenalty;
}

function tryDecode(bytes, encoding, fatal = false) {
  try {
    const decoder = new TextDecoder(encoding, { fatal });
    return decoder.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * 将二进制字节自动解码为文本
 * @param {ArrayBuffer|Uint8Array} input
 * @param {string} [preferredEncoding='auto']
 * @returns {{ text: string, encoding: string, bom: boolean }}
 */
export function decodeTextBytes(input, preferredEncoding = 'auto') {
  if (typeof input === 'string') {
    const bom = input.startsWith('\uFEFF');
    return { text: bom ? input.slice(1) : input, encoding: 'utf-8', bom };
  }

  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
  if (bytes.length === 0) {
    return { text: '', encoding: 'utf-8', bom: false };
  }

  // 检测 BOM
  if (bytes.length >= 4 && bytes[0] === 0xFF && bytes[1] === 0xFE && bytes[2] === 0x00 && bytes[3] === 0x00) {
    const text = tryDecode(bytes.subarray(4), 'utf-32le', false) ?? tryDecode(bytes.subarray(2), 'utf-16le', false) ?? '';
    return { text, encoding: 'utf-32le', bom: true };
  }
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xFE && bytes[3] === 0xFF) {
    const text = tryDecode(bytes.subarray(4), 'utf-32be', false) ?? tryDecode(bytes.subarray(2), 'utf-16be', false) ?? '';
    return { text, encoding: 'utf-32be', bom: true };
  }
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    return {
      text: tryDecode(bytes.subarray(3), 'utf-8', false) ?? '',
      encoding: 'utf-8',
      bom: true,
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    return {
      text: tryDecode(bytes.subarray(2), 'utf-16le', false) ?? '',
      encoding: 'utf-16le',
      bom: true,
    };
  }
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    return {
      text: tryDecode(bytes.subarray(2), 'utf-16be', false) ?? '',
      encoding: 'utf-16be',
      bom: true,
    };
  }

  const req = (preferredEncoding || 'auto').toLowerCase();
  if (req !== 'auto') {
    const text = tryDecode(bytes, req, false);
    if (text !== null) {
      const hasBom = text.startsWith('\uFEFF');
      return { text: hasBom ? text.slice(1) : text, encoding: req, bom: hasBom };
    }
  }

  // 严格 UTF-8 优先
  const strictUtf8 = tryDecode(bytes, 'utf-8', true);
  if (strictUtf8 !== null) {
    const hasBom = strictUtf8.startsWith('\uFEFF');
    return { text: hasBom ? strictUtf8.slice(1) : strictUtf8, encoding: 'utf-8', bom: hasBom };
  }

  // 无 BOM 候选编码启发式评分
  let best = null;
  for (const enc of CJK_FALLBACK_ENCODINGS) {
    const decoded = tryDecode(bytes, enc, false);
    if (decoded === null) continue;
    const score = scoreDecodedText(decoded, enc);
    if (!best || score > best.score) {
      best = { text: decoded, encoding: enc, bom: false, score };
    }
  }

  if (best) {
    return { text: best.text, encoding: best.encoding, bom: false };
  }

  return {
    text: tryDecode(bytes, 'utf-8', false) ?? '',
    encoding: 'utf-8',
    bom: false,
  };
}

/**
 * 可选添加 UTF-8 BOM（便于 Windows 记事本、Excel 与老旧播放器正确识别）
 */
export function applyBomIfNeeded(text, bom = false) {
  const clean = text.startsWith('\uFEFF') ? text.slice(1) : text;
  return bom ? `\uFEFF${clean}` : clean;
}
