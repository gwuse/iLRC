/**
 * 多格式歌词/字幕导出与复制模块
 */

import { serializeLRC } from './lrc-parser.js';
import { toSRT, toVTT, toASS, toTXT } from './subtitles.js';

export function exportLRC(meta, lyrics, options = {}) {
  return serializeLRC(meta, lyrics, options);
}

export function exportByFormat(meta, lyrics, format = 'lrc', options = {}) {
  const fmt = (format || 'lrc').toLowerCase();
  if (fmt === 'srt') return toSRT(lyrics, options);
  if (fmt === 'vtt') return toVTT(meta, lyrics, options);
  if (fmt === 'ass' || fmt === 'ssa') return toASS(meta, lyrics, options);
  if (fmt === 'txt') return toTXT(lyrics, options);
  return serializeLRC(meta, lyrics, options);
}

export function downloadTextFile(content, filename = 'lyrics.lrc', ext = 'lrc') {
  const normalizedExt = ext.startsWith('.') ? ext : `.${ext}`;
  const lower = filename.toLowerCase();
  const finalName = lower.endsWith(normalizedExt) ? filename : `${filename}${normalizedExt}`;
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = finalName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function downloadLRC(content, filename = 'lyrics.lrc') {
  downloadTextFile(content, filename, 'lrc');
}

export async function copyToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      // Fallback
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  let success = false;
  try {
    success = document.execCommand('copy');
  } catch (err) {
    success = false;
  }
  document.body.removeChild(textarea);
  return success;
}
