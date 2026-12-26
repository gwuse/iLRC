/**
 * 核心主应用逻辑 — 事件绑定、数据同步、快捷键调度与弹窗控制
 */

import {
  parseLRC,
  formatShortTime,
  serializeLRC,
  offsetLyricsTime,
  shiftFollowingLyrics,
  cjkSpaceText,
} from './lrc-parser.js';
import {
  parseAnyLyrics,
  mergeBilingualLyrics,
  analyzeLyrics,
  autoFixLyrics,
} from './subtitles.js';
import { decodeTextBytes } from './encoding.js';
import {
  saveDraft,
  loadDraft,
  clearDraft,
  saveThemePreference,
  loadThemePreference,
} from './storage.js';
import { exportByFormat, downloadTextFile, copyToClipboard } from './export.js';
import { parseAudioInfo } from './audio-info.js';
import { HistoryManager } from './history.js';
import { showToast } from './toast.js';
import {
  initWaveSurfer, loadAudioFile, getDuration, getCurrentTime, getAudioInfo,
  seekTo, togglePlayback, onTimeUpdate, onPlayStateChange, skipTime,
  setPlaybackRate, getPlaybackRate, isPlaying, play, pause,
  toggleMute, getMuted, updateWaveformColors,
} from './waveform.js';
import {
  initTracks, renderTracks, updatePlayhead, autoScroll, highlightBlock,
  lockAutoScroll, unlockAutoScroll, filterTracks,
  selectBlock, getSelectedLyricId, selectNextLyric, selectPrevLyric,
  editSelectedLyric, scrollToTime
} from './tracks.js';

// 全局状态
let currentMeta = { ti: '', ar: '', al: '', by: '' };
let lyricsData = [];
let audioFileName = '';
let audioFileMeta = null;
let currentHighlightIdx = -1;
let lockShift = false;
let loopLineEnabled = false;
let tapSyncActive = false;
let tapSyncCursor = 0;
let draftTimer = null;
let currentTheme = 'auto';
let searchMatches = [];
let searchMatchPos = -1;

const history = new HistoryManager(80);

// 工具函数
function fmtSize(bytes) {
  if (bytes == null) return '--';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fmtFormat(name, mime, detected) {
  const known = {
    mp3: 'MP3', wav: 'WAV', wave: 'WAV', ogg: 'OGG', oga: 'OGG',
    m4a: 'M4A', aac: 'AAC', flac: 'FLAC', webm: 'WEBM', opus: 'OPUS', mp4: 'M4A',
  };
  if (detected && known[detected]) return known[detected];
  const ext = (name || '').split('.').pop().toLowerCase();
  if (known[ext]) return known[ext];
  if (mime && mime.startsWith('audio/')) return mime.slice(6).toUpperCase();
  return (ext || 'AUDIO').toUpperCase();
}

function fmtSampleRate(rate) {
  if (!rate) return '';
  return rate >= 1000 ? `${(rate / 1000).toFixed(1)} kHz` : `${rate} Hz`;
}

function fmtBitrate(kbps) {
  if (!kbps || kbps <= 0) return '';
  return `${Math.round(kbps)} kbps`;
}

function fmtChannels(n) {
  if (!n) return '';
  if (n === 1) return '单声道';
  if (n === 2) return '立体声';
  return `${n} 声道`;
}

function scheduleDraftSave() {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    if (lyricsData.length > 0 || currentMeta.ti || currentMeta.ar) {
      saveDraft({ meta: currentMeta, lyrics: lyricsData, audioFileName });
    }
  }, 400);
}

function syncAndRender(recordHistory = false, actionDesc = '') {
  lyricsData.sort((a, b) => a.time - b.time);
  renderTracks(lyricsData, getDuration());
  updateFileInfo();

  if (recordHistory) {
    history.push(lyricsData, currentMeta, actionDesc);
  }
  if (tapSyncActive) {
    updateTapSyncHud();
  }
  scheduleDraftSave();
}

// 调整单行时间戳；锁定开启时，后续行按相同偏移量同步平移
function adjustLyricTime(item, oldTime, newTime, actionDesc) {
  const delta = Math.round((newTime - oldTime) * 100) / 100;
  item.time = newTime;
  if (lockShift && delta !== 0) {
    const dur = getDuration();
    shiftFollowingLyrics(lyricsData, item, delta, {
      minTime: 0,
      maxTime: dur > 0 ? dur : Infinity,
      oldTime,
    });
  }
  syncAndRender(true, actionDesc);
}

// 切换锁定跟随
function toggleLockShift() {
  lockShift = !lockShift;
  const btn = document.getElementById('btn-lock-follow');
  if (btn) {
    btn.classList.toggle('active', lockShift);
    btn.setAttribute('aria-pressed', String(lockShift));
  }
  showToast(
    lockShift ? '已开启锁定：调整时间戳后，后续行同步平移' : '已关闭锁定',
    lockShift ? 'success' : 'info',
    1800
  );
}

function updateFileInfo() {
  updatePlaybackTime(getCurrentTime());
  const audioTagEl = document.getElementById('info-audio');
  if (audioTagEl) {
    audioTagEl.textContent = audioFileName || '未导入音频';
    audioTagEl.classList.toggle('has-audio', !!audioFileName);
  }

  const decoded = getAudioInfo();
  const meta = audioFileMeta;
  const details = [];
  if (meta) {
    details.push(fmtFormat(meta.name, meta.mime, meta.format));
    details.push(fmtSize(meta.size));
    if (meta.sampleRate) details.push(fmtSampleRate(meta.sampleRate));
    const dur = meta.durationSec || (decoded ? decoded.duration : 0);
    const br = meta.bitrateKbps || (meta.size && dur > 0 ? (meta.size * 8) / 1000 / dur : 0);
    if (br) details.push(fmtBitrate(br));
    const ch = meta.channels || (decoded ? decoded.channels : 0);
    if (ch) details.push(fmtChannels(ch));
  }
  const audioDetailsEl = document.getElementById('info-audio-details');
  if (audioDetailsEl) {
    audioDetailsEl.textContent = details.length ? details.join(' · ') : '--';
  }

  const title = currentMeta.ti || '';
  const infoTitleEl = document.getElementById('info-title');
  if (infoTitleEl) {
    infoTitleEl.textContent = title ? `《${title}》` : (audioFileName ? '未导入歌词' : '未导入歌词');
  }

  const infoLinesEl = document.getElementById('info-lines');
  if (infoLinesEl) {
    infoLinesEl.textContent = `${lyricsData.length} 行歌词`;
  }
}

function updatePlaybackTime(time) {
  const dur = getDuration();
  const loaded = dur > 0;
  const cur = loaded ? formatShortTime(time) : '00:00.00';
  const total = loaded ? formatShortTime(dur) : '00:00.00';
  const playbackEl = document.getElementById('info-playback');
  if (playbackEl) {
    playbackEl.textContent = `${cur} / ${total}`;
  }
}

function highlightCurrentLyric(time) {
  let idx = -1;
  for (let i = lyricsData.length - 1; i >= 0; i--) {
    if (time >= lyricsData[i].time) {
      idx = i;
      break;
    }
  }
  if (idx === currentHighlightIdx) return;
  currentHighlightIdx = idx;
  highlightBlock(idx);
}

// 主初始化
document.addEventListener('DOMContentLoaded', () => {
  initWaveSurfer(document.getElementById('waveform'));

  initTracks({
    mainScroll: document.getElementById('main-scroll'),
    scrollContent: document.getElementById('scroll-content'),
    tracks: document.getElementById('timeline-tracks'),
    ruler: document.getElementById('timeline-ruler'),
    onAction: handleTrackAction,
  });

  history.clear(lyricsData, currentMeta);

  history.onChange(({ canUndo, canRedo }) => {
    const undoBtn = document.getElementById('btn-undo');
    const redoBtn = document.getElementById('btn-redo');
    if (undoBtn) undoBtn.disabled = !canUndo;
    if (redoBtn) redoBtn.disabled = !canRedo;
  });

  // 音频文件导入处理
  const audioInput = document.getElementById('audio-input');
  audioInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    await processAudioFile(file);
  });

  // LRC 歌词文件导入处理
  const lrcInput = document.getElementById('lrc-input');
  lrcInput.addEventListener('change', (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    processLrcFile(file);
  });

  // 播放/暂停控制
  document.getElementById('btn-play').addEventListener('click', togglePlayback);

  // 快捷控制
  document.getElementById('btn-prev-line').addEventListener('click', () => {
    selectPrevLyric();
    const id = getSelectedLyricId();
    const item = lyricsData.find(l => l.__id === id);
    if (item) {
      seekTo(item.time);
      updatePlayhead(item.time);
      highlightCurrentLyric(item.time);
    }
  });

  document.getElementById('btn-next-line').addEventListener('click', () => {
    selectNextLyric();
    const id = getSelectedLyricId();
    const item = lyricsData.find(l => l.__id === id);
    if (item) {
      seekTo(item.time);
      updatePlayhead(item.time);
      highlightCurrentLyric(item.time);
    }
  });

  document.getElementById('btn-skip-backward').addEventListener('click', () => {
    const t = skipTime(-3);
    updatePlayhead(t);
    highlightCurrentLyric(t);
  });

  document.getElementById('btn-skip-forward').addEventListener('click', () => {
    const t = skipTime(3);
    updatePlayhead(t);
    highlightCurrentLyric(t);
  });

  // 播放倍速控制
  const rateBtn = document.getElementById('btn-playback-rate');
  const rateDropdown = document.getElementById('rate-dropdown');
  rateBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    rateDropdown.classList.toggle('open');
  });

  document.addEventListener('click', () => {
    rateDropdown.classList.remove('open');
  });

  rateDropdown.querySelectorAll('.rate-opt').forEach(opt => {
    opt.addEventListener('click', (e) => {
      e.stopPropagation();
      const rate = parseFloat(opt.dataset.rate);
      setPlaybackRate(rate);
      rateBtn.textContent = `${rate.toFixed( rate === 1 || rate === 2 ? 1 : 2 )}x`;
      rateDropdown.querySelectorAll('.rate-opt').forEach(o => o.classList.remove('active'));
      opt.classList.add('active');
      rateDropdown.classList.remove('open');
      showToast(`播放倍速: ${rate}x`, 'info', 1500);
    });
  });

  // 添加新行
  document.getElementById('btn-add-line').addEventListener('click', addNewLyricLine);

  // 锁定跟随切换
  document.getElementById('btn-lock-follow').addEventListener('click', toggleLockShift);

  // 撤销 / 重做按钮
  document.getElementById('btn-undo').addEventListener('click', () => {
    const prev = history.undo(lyricsData, currentMeta);
    if (prev) {
      lyricsData = prev.lyrics;
      currentMeta = prev.meta;
      syncMetaInputs();
      syncAndRender(false);
      showToast(`已撤销: ${prev.description || '操作'}`, 'info', 1800);
    }
  });

  document.getElementById('btn-redo').addEventListener('click', () => {
    const next = history.redo();
    if (next) {
      lyricsData = next.lyrics;
      currentMeta = next.meta;
      syncMetaInputs();
      syncAndRender(false);
      showToast(`已重做: ${next.description || '操作'}`, 'info', 1800);
    }
  });

  // 快捷键速查弹窗
  const shortcutsModal = document.getElementById('shortcuts-modal');
  document.getElementById('btn-shortcuts').addEventListener('click', () => {
    shortcutsModal.classList.add('open');
  });
  document.getElementById('btn-shortcuts-close').addEventListener('click', () => {
    shortcutsModal.classList.remove('open');
  });
  document.getElementById('btn-shortcuts-ok').addEventListener('click', () => {
    shortcutsModal.classList.remove('open');
  });
  shortcutsModal.addEventListener('click', (e) => {
    if (e.target === shortcutsModal) shortcutsModal.classList.remove('open');
  });

  // 赞助弹窗
  const sponsorModal = document.getElementById('sponsor-modal');
  document.getElementById('btn-sponsor').addEventListener('click', () => {
    sponsorModal.classList.add('open');
  });
  document.getElementById('btn-sponsor-close').addEventListener('click', () => {
    sponsorModal.classList.remove('open');
  });
  sponsorModal.addEventListener('click', (e) => {
    if (e.target === sponsorModal) sponsorModal.classList.remove('open');
  });

  // 新增 Pro 功能模块初始化
  setupThemeControl();
  setupMuteAndLoop();
  setupTapSync();
  setupSearchBar();
  setupBilingualModal();
  setupDiagnosticsModal();
  setupDraftRecovery();

  // 文本模式 (Raw LRC) 弹窗
  setupRawModal();

  // 批量平移弹窗
  setupOffsetModal();

  // 多格式导出弹窗
  setupExportModal();

  // 底部元数据输入绑定
  setupMetaInputs();

  // 播放头和高亮时间同步（含单句循环）
  onTimeUpdate(() => {
    const actual = getCurrentTime();
    if (loopLineEnabled && isPlaying()) {
      const selId = getSelectedLyricId();
      const idx = selId ? lyricsData.findIndex(l => l.__id === selId) : -1;
      if (idx >= 0) {
        const startT = lyricsData[idx].time;
        const nextT = idx + 1 < lyricsData.length ? lyricsData[idx + 1].time : startT + 4.0;
        const loopEnd = Math.max(startT + 0.5, nextT);
        if (actual >= loopEnd) {
          seekTo(startT);
          updatePlayhead(startT);
          highlightCurrentLyric(startT);
          return;
        }
      }
    }
    updatePlayhead(actual);
    updatePlaybackTime(actual);
    autoScroll(actual);
    highlightCurrentLyric(actual);
  });

  onPlayStateChange((playing) => {
    const playIcon = document.querySelector('#btn-play .icon-play');
    const pauseIcon = document.querySelector('#btn-play .icon-pause');
    const label = document.getElementById('btn-play-label');
    if (playIcon) playIcon.style.display = playing ? 'none' : '';
    if (pauseIcon) pauseIcon.style.display = playing ? '' : 'none';
    if (label) label.textContent = playing ? '暂停' : '播放';
  });

  // 窗口全局拖拽放置处理
  setupDragAndDrop();

  // 全局键盘快捷键
  setupKeyboardShortcuts();

  updateFileInfo();
});

// 处理拖拽与文件放置
function setupDragAndDrop() {
  const overlay = document.getElementById('dropzone-overlay');
  let dragCounter = 0;

  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragCounter++;
    if (dragCounter === 1) {
      overlay.classList.add('visible');
    }
  });

  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragCounter--;
    if (dragCounter <= 0) {
      dragCounter = 0;
      overlay.classList.remove('visible');
    }
  });

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragCounter = 0;
    overlay.classList.remove('visible');

    const files = Array.from(e.dataTransfer.files);
    if (!files.length) return;

    let audioFile = null;
    let lrcFile = null;

    for (const file of files) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const AUDIO_EXTS = ['mp3', 'mp4', 'm4a', 'aac', 'wav', 'wave', 'ogg', 'oga', 'flac', 'opus', 'webm', 'm4b', 'aiff', 'aif'];
      const LYRICS_EXTS = ['lrc', 'srt', 'vtt', 'ass', 'ssa', 'txt'];
      if ((file.type || '').startsWith('audio/') || AUDIO_EXTS.includes(ext)) {
        audioFile = file;
      } else if (LYRICS_EXTS.includes(ext) || file.type.includes('text')) {
        lrcFile = file;
      }
    }

    if (audioFile) {
      await processAudioFile(audioFile);
    }
    if (lrcFile) {
      processLrcFile(lrcFile);
    }
  });
}

// 处理音频文件
async function processAudioFile(file) {
  audioFileName = file.name;
  try {
    const headerBuf = await file.slice(0, 8 * 1024 * 1024).arrayBuffer();
    const parsed = parseAudioInfo(headerBuf);
    audioFileMeta = {
      name: file.name,
      size: file.size,
      mime: file.type || '',
      format: parsed?.format || null,
      sampleRate: parsed?.sampleRate || null,
      channels: parsed?.channels || null,
      bitrateKbps: parsed?.bitrateKbps || null,
      durationSec: parsed?.durationSec || null,
    };

    // 如果标题元数据为空，自动从文件名推断
    if (!currentMeta.ti) {
      const cleanName = file.name.replace(/\.[^.]+$/, '');
      const parts = cleanName.split('-');
      if (parts.length >= 2) {
        currentMeta.ar = currentMeta.ar || parts[0].trim();
        currentMeta.ti = parts.slice(1).join('-').trim();
      } else {
        currentMeta.ti = cleanName.trim();
      }
      syncMetaInputs();
    }

    showToast('正在解析音频波形...', 'info', 2000);
    await loadAudioFile(file);
    syncAndRender(false);
    showToast(`音频已载入: ${file.name}`, 'success', 2500);
  } catch (err) {
    console.error('音频加载失败:', err);
    audioFileName = '';
    audioFileMeta = null;
    showToast('无法解析此音频文件，请换一个格式重试', 'error', 3500);
    updateFileInfo();
  }
}

// 处理歌词/字幕文件（支持 LRC/SRT/VTT/ASS/TXT 与 UTF-8/UTF-16/GB18030/Shift-JIS/EUC-KR 自动识别）
async function processLrcFile(file) {
  try {
    const buf = await file.arrayBuffer();
    const { text: content, encoding } = decodeTextBytes(buf, 'auto');
    const { format, meta, lyrics } = parseAnyLyrics(content, file.name);
    if (lyrics.length === 0 && Object.keys(meta).length === 0) {
      showToast('未能从文件中提取出有效歌词，请检查格式', 'warning', 3000);
      return;
    }
    currentMeta = { ...currentMeta, ...meta };
    lyricsData = lyrics.map(l => ({
      time: l.time,
      text: l.text,
      ...(l.endTime != null ? { endTime: l.endTime } : {}),
    }));
    syncMetaInputs();
    syncAndRender(true, `导入 ${format.toUpperCase()}: ${file.name}`);
    const encTag = encoding !== 'utf-8' ? ` · 识别编码 ${encoding.toUpperCase()}` : '';
    showToast(`已导入 ${lyrics.length} 行 (${format.toUpperCase()}${encTag})`, 'success', 2800);
    if (format === 'txt' && lyrics.length > 0) {
      showToast('纯文本已载入，可点击顶部「打轴」进入卡点模式', 'info', 3000);
    }
  } catch (err) {
    console.error('读取歌词文件失败:', err);
    showToast('读取歌词文件失败', 'error', 3000);
  }
}

// 添加歌词行
function addNewLyricLine() {
  const time = Math.round(getCurrentTime() * 100) / 100;
  lyricsData.push({ time, text: '新歌词' });
  syncAndRender(true, '添加歌词行');
  unlockAutoScroll();
  const actual = seekTo(time);
  updatePlayhead(actual);
  autoScroll(actual, true);
  highlightCurrentLyric(actual);
  showToast(`已在 ${formatShortTime(time)} 插入新行`, 'info', 1500);
}

// 轨道事件调度
function handleTrackAction(type, ...args) {
  switch (type) {
    case 'seek': {
      const t = Math.max(0, args[0] ?? 0);
      lockAutoScroll(4000);
      const actual = seekTo(t);
      pause();
      updatePlayhead(actual);
      highlightCurrentLyric(actual);
      break;
    }
    case 'playline': {
      const t = Math.max(0, args[0] ?? 0);
      seekTo(t);
      updatePlayhead(t);
      highlightCurrentLyric(t);
      play();
      break;
    }
    case 'delete': {
      const id = args[0];
      const idx = lyricsData.findIndex(l => l.__id === id);
      if (idx < 0) break;
      lyricsData.splice(idx, 1);
      syncAndRender(true, '删除歌词行');
      showToast('已删除歌词行', 'info', 1200);
      break;
    }
    case 'dragend': {
      const id = args[0];
      const newTime = Math.max(0, args[1] ?? 0);
      const item = lyricsData.find(l => l.__id === id);
      if (!item) break;
      const oldTime = Math.max(0, args[2] ?? item.time);
      adjustLyricTime(item, oldTime, newTime, '调整时间戳');
      const actual = seekTo(newTime);
      updatePlayhead(actual);
      highlightCurrentLyric(actual);
      break;
    }
    case 'timechange': {
      const id = args[0];
      const newTime = Math.max(0, args[1] ?? 0);
      const item = lyricsData.find(l => l.__id === id);
      if (!item) break;
      const oldTime = Math.max(0, args[2] ?? item.time);
      adjustLyricTime(item, oldTime, newTime, '微调时间');
      break;
    }
    case 'textchange': {
      const id = args[0];
      const text = args[1];
      const item = lyricsData.find(l => l.__id === id);
      if (!item) break;
      item.text = text;
      history.push(lyricsData, currentMeta, '修改歌词文本');
      break;
    }
    case 'resumefollow': {
      const cur = getCurrentTime();
      scrollToTime(cur);
      break;
    }
    case 'loaddemo': {
      loadDemoLyrics();
      break;
    }
    case 'getcurrenttime': {
      return getCurrentTime();
    }
  }
}

function loadDemoLyrics() {
  currentMeta = {
    ti: '夜に駆ける (示例双语)',
    ar: 'YOASOBI',
    al: 'THE BOOK',
    by: 'iLRC Studio',
  };
  lyricsData = [
    { time: 1.2, text: '沈むように溶けてゆくように\n仿佛要沉没般 仿佛要融化般' },
    { time: 6.4, text: '二人だけの空が広がる夜に\n在只有两人的天空延展的夜晚' },
    { time: 12.1, text: '「さよなら」だけだった\n仅仅一句「再见」' },
    { time: 15.8, text: 'その一言で全てが分かった\n仅仅这一句话便明白了一切' },
    { time: 20.5, text: '日が沈み出した空と君の姿\n日落的暮空与你的身影' },
    { time: 26.0, text: 'フェンス越しに重なっていた\n隔着围栏重叠在了一起' },
  ];
  syncMetaInputs();
  syncAndRender(true, '加载双语演示歌词');
  showToast('已载入双语演示歌词，可体验编辑、体检、打轴或导出 ASS/SRT/LRC', 'success', 3200);
}

// 底部元数据栏与同步
function setupMetaInputs() {
  const metaKeys = ['ti', 'ar', 'al', 'by'];
  for (const key of metaKeys) {
    const input = document.getElementById(`meta-${key}`);
    if (!input) continue;
    input.addEventListener('input', () => {
      currentMeta[key] = input.value.trim();
      updateFileInfo();
    });
    input.addEventListener('change', () => {
      history.push(lyricsData, currentMeta, `修改元数据 (${key})`);
    });
  }
}

function syncMetaInputs() {
  const metaKeys = ['ti', 'ar', 'al', 'by'];
  for (const key of metaKeys) {
    const input = document.getElementById(`meta-${key}`);
    if (input) {
      input.value = currentMeta[key] || '';
    }
  }
  updateFileInfo();
}

// 文本模式 (Raw LRC) 弹窗
function setupRawModal() {
  const modal = document.getElementById('raw-modal');
  const textarea = document.getElementById('raw-lrc-textarea');
  const btnOpen = document.getElementById('btn-raw-lrc');
  const btnClose = document.getElementById('btn-raw-close');
  const btnCancel = document.getElementById('btn-raw-cancel');
  const btnApply = document.getElementById('btn-raw-apply');

  btnOpen.addEventListener('click', () => {
    textarea.value = serializeLRC(currentMeta, lyricsData);
    modal.classList.add('open');
    textarea.focus();
  });

  const close = () => modal.classList.remove('open');
  btnClose.addEventListener('click', close);
  btnCancel.addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });

  btnApply.addEventListener('click', () => {
    const text = textarea.value;
    const { format, meta, lyrics } = parseAnyLyrics(text);
    if (!lyrics.length && !Object.keys(meta).length && text.trim()) {
      showToast('未能解析出歌词内容，请检查格式', 'warning', 2500);
      return;
    }
    currentMeta = { ...currentMeta, ...meta };
    lyricsData = lyrics.map(l => ({
      time: l.time,
      text: l.text,
      ...(l.endTime != null ? { endTime: l.endTime } : {}),
    }));
    syncMetaInputs();
    syncAndRender(true, `文本模式更新 (${format.toUpperCase()})`);
    close();
    showToast(`已应用 ${lyrics.length} 行 (${format.toUpperCase()}) 到时间轴`, 'success', 2500);
  });
}

// 批量平移弹窗
function setupOffsetModal() {
  const modal = document.getElementById('offset-modal');
  const input = document.getElementById('offset-input');
  const btnOpen = document.getElementById('btn-batch-offset');
  const btnClose = document.getElementById('btn-offset-close');
  const btnCancel = document.getElementById('btn-offset-cancel');
  const btnApply = document.getElementById('btn-offset-apply');

  btnOpen.addEventListener('click', () => {
    input.value = '0.00';
    modal.classList.add('open');
    input.focus();
  });

  const close = () => modal.classList.remove('open');
  btnClose.addEventListener('click', close);
  btnCancel.addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });

  modal.querySelectorAll('.chip-btn').forEach(chip => {
    chip.addEventListener('click', () => {
      input.value = chip.dataset.offset;
    });
  });

  btnApply.addEventListener('click', () => {
    const offset = parseFloat(input.value);
    if (isNaN(offset) || offset === 0) {
      close();
      return;
    }
    lyricsData = offsetLyricsTime(lyricsData, offset);
    syncAndRender(true, `时间批量平移 ${offset > 0 ? '+' : ''}${offset}s`);
    close();
    showToast(`所有歌词已平移 ${offset > 0 ? '+' : ''}${offset}s`, 'success', 2500);
  });
}

// 多格式导出弹窗
function setupExportModal() {
  const modal = document.getElementById('export-modal');
  const btnOpen = document.getElementById('btn-export');
  const btnClose = document.getElementById('btn-export-close');
  const btnConfirm = document.getElementById('btn-export-confirm');
  const btnCopy = document.getElementById('btn-export-copy');
  const filenameInput = document.getElementById('export-filename');
  const suffixEl = document.getElementById('export-suffix');
  const downloadLabelEl = document.getElementById('btn-export-download-label');
  const preciseCheckbox = document.getElementById('export-precise');
  const bomCheckbox = document.getElementById('export-bom');
  const txtTsCheckbox = document.getElementById('export-txt-timestamps');
  const previewEl = document.getElementById('export-preview');
  const formatTabs = document.querySelectorAll('#export-format-tabs .format-tab');
  const fields = ['ti', 'ar', 'al', 'by'];
  let activeFormat = 'lrc';

  function buildExportText() {
    for (const key of fields) {
      const input = document.getElementById(`export-${key}`);
      if (input) currentMeta[key] = input.value.trim();
    }
    return exportByFormat(currentMeta, lyricsData, activeFormat, {
      precise: preciseCheckbox.checked,
      bom: bomCheckbox.checked,
      includeTimestamps: txtTsCheckbox.checked,
      duration: getDuration(),
    });
  }

  function refreshExportPreview() {
    if (suffixEl) suffixEl.textContent = `.${activeFormat}`;
    if (downloadLabelEl) downloadLabelEl.textContent = `下载 .${activeFormat.toUpperCase()} 文件`;
    if (previewEl) previewEl.value = buildExportText();
  }

  formatTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      activeFormat = tab.dataset.format || 'lrc';
      formatTabs.forEach((t) => t.classList.toggle('active', t === tab));
      refreshExportPreview();
    });
  });

  [preciseCheckbox, bomCheckbox, txtTsCheckbox].forEach((el) => {
    if (el) el.addEventListener('change', refreshExportPreview);
  });
  fields.forEach((key) => {
    const input = document.getElementById(`export-${key}`);
    if (input) input.addEventListener('input', refreshExportPreview);
  });

  btnOpen.addEventListener('click', () => {
    if (lyricsData.length === 0) {
      showToast('当前暂无歌词可供导出，请先添加歌词', 'warning', 2500);
      return;
    }

    const defaultBase = audioFileName
      ? audioFileName.replace(/\.[^.]+$/, '')
      : (currentMeta.ti || 'lyrics');
    filenameInput.value = defaultBase;

    for (const key of fields) {
      const input = document.getElementById(`export-${key}`);
      if (input) input.value = currentMeta[key] || '';
    }

    refreshExportPreview();
    modal.classList.add('open');
    filenameInput.focus();
  });

  const close = () => modal.classList.remove('open');
  btnClose.addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });

  // 复制文本
  btnCopy.addEventListener('click', async () => {
    const text = buildExportText();
    syncMetaInputs();
    const success = await copyToClipboard(text);
    if (success) {
      showToast(`${activeFormat.toUpperCase()} 内容已复制到剪贴板`, 'success', 2500);
      close();
    } else {
      showToast('复制失败，请重试', 'error', 2500);
    }
  });

  // 下载文件
  btnConfirm.addEventListener('click', () => {
    const text = buildExportText();
    syncMetaInputs();
    const base = (filenameInput.value.trim() || 'lyrics').replace(/\.(lrc|srt|vtt|ass|txt)$/i, '');
    const filename = `${base}.${activeFormat}`;
    downloadTextFile(text, filename, activeFormat);
    showToast(`已保存文件: ${filename}`, 'success', 2500);
    close();
  });
}

// 主题切换 (Auto / Dark / Light)
function applyTheme(theme) {
  currentTheme = theme;
  if (theme === 'auto') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', theme);
  }
  saveThemePreference(theme);
  updateWaveformColors();
}

function setupThemeControl() {
  const saved = loadThemePreference();
  applyTheme(saved);
  const btn = document.getElementById('btn-theme');
  if (!btn) return;
  const order = ['auto', 'dark', 'light'];
  const labels = { auto: '跟随系统', dark: '深色模式', light: '浅色模式' };
  btn.addEventListener('click', () => {
    const next = order[(order.indexOf(currentTheme) + 1) % order.length];
    applyTheme(next);
    showToast(`主题切换: ${labels[next]}`, 'info', 1500);
  });
}

// 静音与单句循环
function setupMuteAndLoop() {
  const muteBtn = document.getElementById('btn-mute');
  if (muteBtn) {
    muteBtn.addEventListener('click', () => {
      const muted = toggleMute();
      muteBtn.classList.toggle('btn-active-accent', muted);
      showToast(muted ? '已静音' : '已取消静音', 'info', 1200);
    });
  }
  const loopBtn = document.getElementById('btn-loop-line');
  if (loopBtn) {
    loopBtn.addEventListener('click', () => {
      loopLineEnabled = !loopLineEnabled;
      loopBtn.classList.toggle('btn-active-accent', loopLineEnabled);
      loopBtn.setAttribute('aria-pressed', String(loopLineEnabled));
      showToast(loopLineEnabled ? '已开启单句循环精调' : '已关闭单句循环', 'info', 1500);
    });
  }
}

// 卡点打轴工作室 (Tap-to-Sync)
function updateTapSyncHud() {
  const curEl = document.getElementById('tap-current-text');
  const nextEl = document.getElementById('tap-next-text');
  const progEl = document.getElementById('tap-progress');
  const total = lyricsData.length;
  if (tapSyncCursor >= total) tapSyncCursor = Math.max(0, total - 1);
  if (progEl) progEl.textContent = total ? `${tapSyncCursor + 1} / ${total}` : '0 / 0';
  if (curEl) curEl.textContent = total && lyricsData[tapSyncCursor] ? (lyricsData[tapSyncCursor].text || '(空行)') : '请导入或粘贴歌词';
  if (nextEl) nextEl.textContent = total && lyricsData[tapSyncCursor + 1] ? (lyricsData[tapSyncCursor + 1].text || '(空行)') : '--';
  if (total && lyricsData[tapSyncCursor]) {
    selectBlock(lyricsData[tapSyncCursor].__id);
  }
}

function stampTapSyncLine() {
  if (!tapSyncActive || lyricsData.length === 0) return;
  if (tapSyncCursor >= lyricsData.length) {
    showToast('已到达最后一行歌词', 'info', 1500);
    return;
  }
  const t = Math.round(getCurrentTime() * 100) / 100;
  lyricsData[tapSyncCursor].time = t;
  if (tapSyncCursor < lyricsData.length - 1) {
    tapSyncCursor++;
  }
  syncAndRender(true, '打轴标定时间戳');
  if (lyricsData[tapSyncCursor - 1]) {
    scrollToTime(lyricsData[tapSyncCursor - 1].time);
  }
  updateTapSyncHud();
}

function setupTapSync() {
  const hud = document.getElementById('tap-hud');
  const btnToggle = document.getElementById('btn-tap-sync');
  const btnStamp = document.getElementById('btn-tap-stamp');
  const btnPrev = document.getElementById('btn-tap-prev');
  const btnLoad = document.getElementById('btn-tap-load-text');
  const btnExit = document.getElementById('btn-tap-exit');

  const toggle = (forceState) => {
    tapSyncActive = typeof forceState === 'boolean' ? forceState : !tapSyncActive;
    hud.classList.toggle('open', tapSyncActive);
    btnToggle.classList.toggle('btn-active-accent', tapSyncActive);
    if (tapSyncActive) {
      const selId = getSelectedLyricId();
      const idx = selId ? lyricsData.findIndex(l => l.__id === selId) : 0;
      tapSyncCursor = idx >= 0 ? idx : 0;
      updateTapSyncHud();
      showToast('已进入打轴模式：播放音乐并按 T 键实时标定当前句', 'info', 2600);
    }
  };

  btnToggle.addEventListener('click', () => toggle());
  btnExit.addEventListener('click', () => toggle(false));
  btnStamp.addEventListener('click', stampTapSyncLine);
  btnPrev.addEventListener('click', () => {
    if (tapSyncCursor > 0) {
      tapSyncCursor--;
      updateTapSyncHud();
    }
  });
  btnLoad.addEventListener('click', () => {
    document.getElementById('btn-raw-lrc')?.click();
  });
}

// 浮动搜索栏 (Ctrl+F)
function setupSearchBar() {
  const bar = document.getElementById('search-bar');
  const input = document.getElementById('search-input');
  const countEl = document.getElementById('search-count');
  const btnOpen = document.getElementById('btn-search-open');
  const btnPrev = document.getElementById('btn-search-prev');
  const btnNext = document.getElementById('btn-search-next');
  const btnClose = document.getElementById('btn-search-close');

  const jumpToMatch = (pos) => {
    if (!searchMatches.length) {
      countEl.textContent = '0/0';
      return;
    }
    searchMatchPos = (pos + searchMatches.length) % searchMatches.length;
    countEl.textContent = `${searchMatchPos + 1}/${searchMatches.length}`;
    const item = lyricsData[searchMatches[searchMatchPos]];
    if (item) {
      selectBlock(item.__id);
      scrollToTime(item.time);
    }
  };

  const runSearch = () => {
    searchMatches = filterTracks(input.value);
    searchMatchPos = 0;
    if (!input.value.trim()) {
      countEl.textContent = '0/0';
    } else {
      jumpToMatch(0);
    }
  };

  btnOpen.addEventListener('click', () => {
    bar.classList.add('open');
    input.focus();
    input.select();
  });
  btnClose.addEventListener('click', () => {
    bar.classList.remove('open');
    input.value = '';
    filterTracks('');
    countEl.textContent = '0/0';
  });
  input.addEventListener('input', runSearch);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      jumpToMatch(e.shiftKey ? searchMatchPos - 1 : searchMatchPos + 1);
    } else if (e.key === 'Escape') {
      btnClose.click();
    }
  });
  btnPrev.addEventListener('click', () => jumpToMatch(searchMatchPos - 1));
  btnNext.addEventListener('click', () => jumpToMatch(searchMatchPos + 1));
}

// 双语对齐合并弹窗
function setupBilingualModal() {
  const modal = document.getElementById('bilingual-modal');
  const btnOpen = document.getElementById('btn-bilingual');
  const btnClose = document.getElementById('btn-bilingual-close');
  const btnCancel = document.getElementById('btn-bilingual-cancel');
  const btnApply = document.getElementById('btn-bilingual-apply');
  const btnFile = document.getElementById('btn-bilingual-file');
  const fileInput = document.getElementById('bilingual-file-input');
  const textarea = document.getElementById('bilingual-textarea');
  const tolInput = document.getElementById('bilingual-tolerance');
  const modeSelect = document.getElementById('bilingual-mode');

  const close = () => modal.classList.remove('open');
  btnOpen.addEventListener('click', () => {
    if (!lyricsData.length) {
      showToast('请先导入主语言歌词，再执行双语合并', 'warning', 2500);
      return;
    }
    modal.classList.add('open');
    textarea.focus();
  });
  btnClose.addEventListener('click', close);
  btnCancel.addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

  btnFile.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const buf = await file.arrayBuffer();
    const { text } = decodeTextBytes(buf, 'auto');
    textarea.value = text;
  });

  btnApply.addEventListener('click', () => {
    const raw = textarea.value.trim();
    if (!raw) {
      showToast('请先粘贴或选择译文歌词', 'warning', 2200);
      return;
    }
    const secParsed = parseAnyLyrics(raw);
    if (!secParsed.lyrics.length) {
      showToast('未能从译文中识别有效歌词行', 'warning', 2500);
      return;
    }
    const tol = Math.max(0.05, parseFloat(tolInput.value) || 0.35);
    const mode = modeSelect.value || 'newline';
    const res = mergeBilingualLyrics(lyricsData, secParsed.lyrics, { tolerance: tol, mode });
    lyricsData = res.lyrics;
    syncAndRender(true, '双语字幕对齐合并');
    close();
    showToast(`双语合并完成：成功配对 ${res.matchedCount} 句`, 'success', 2800);
  });
}

// 时间轴体检与自动修复弹窗
function setupDiagnosticsModal() {
  const modal = document.getElementById('diag-modal');
  const btnOpen = document.getElementById('btn-diagnostics');
  const btnClose = document.getElementById('btn-diag-close');
  const statsEl = document.getElementById('diag-stats');
  const listEl = document.getElementById('diag-list');
  const removeEmptyCb = document.getElementById('diag-remove-empty');
  const stripWordTagsCb = document.getElementById('diag-strip-word-tags');
  const btnAutoFix = document.getElementById('btn-diag-autofix');
  const btnCjkSpace = document.getElementById('btn-diag-cjk-space');
  const btnClearAll = document.getElementById('btn-diag-clear-all');

  function refreshReport() {
    const report = analyzeLyrics(lyricsData, { duration: getDuration(), meta: currentMeta });
    const s = report.stats;
    statsEl.innerHTML = `
      <div class="diag-stat-card"><div class="diag-stat-num">${s.totalLines}</div><div class="diag-stat-label">总歌词行</div></div>
      <div class="diag-stat-card"><div class="diag-stat-num">${report.issues.length}</div><div class="diag-stat-label">检测项</div></div>
      <div class="diag-stat-card"><div class="diag-stat-num">${s.wordTagCount}</div><div class="diag-stat-label">逐字标签行</div></div>
    `;
    listEl.innerHTML = '';
    if (report.issues.length === 0) {
      const ok = document.createElement('div');
      ok.className = 'diag-item ok';
      ok.textContent = '✓ 时间轴结构健康，未发现乱序、越界或重复空洞问题。';
      listEl.appendChild(ok);
    } else {
      for (const issue of report.issues.slice(0, 60)) {
        const div = document.createElement('div');
        div.className = 'diag-item';
        div.textContent = issue.message;
        if (issue.index >= 0 && lyricsData[issue.index]) {
          div.addEventListener('click', () => {
            const item = lyricsData[issue.index];
            modal.classList.remove('open');
            selectBlock(item.__id);
            scrollToTime(item.time);
          });
        }
        listEl.appendChild(div);
      }
    }
  }

  btnOpen.addEventListener('click', () => {
    refreshReport();
    modal.classList.add('open');
  });
  const close = () => modal.classList.remove('open');
  btnClose.addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });

  btnAutoFix.addEventListener('click', () => {
    const fixed = autoFixLyrics(currentMeta, lyricsData, {
      duration: getDuration(),
      removeEmpty: removeEmptyCb.checked,
      stripWordTags: stripWordTagsCb.checked,
      dedupeSameText: true,
      applyOffset: true,
    });
    currentMeta = fixed.meta;
    lyricsData = fixed.lyrics;
    syncMetaInputs();
    syncAndRender(true, '时间轴自动修复');
    refreshReport();
    showToast(fixed.actions.length ? `已修复: ${fixed.actions.join('、')}` : '当前时间轴无需额外修复', 'success', 2800);
  });

  btnCjkSpace.addEventListener('click', () => {
    if (!lyricsData.length) return;
    let changed = 0;
    for (const item of lyricsData) {
      const next = cjkSpaceText(item.text);
      if (next !== item.text) {
        item.text = next;
        changed++;
      }
    }
    syncAndRender(changed > 0, '中英混排自动加空格');
    refreshReport();
    showToast(changed > 0 ? `已为 ${changed} 行歌词添加中英混排空格` : '所有歌词排版已规范', 'success', 2400);
  });

  btnClearAll.addEventListener('click', () => {
    lyricsData = [];
    currentMeta = { ti: '', ar: '', al: '', by: '' };
    clearDraft();
    syncMetaInputs();
    syncAndRender(true, '清空工作区');
    close();
    showToast('已清空当前歌词工作区', 'info', 2000);
  });
}

// 本地草稿自动恢复
function setupDraftRecovery() {
  const draft = loadDraft();
  if (!draft || (!draft.lyrics.length && !draft.meta?.ti)) return;
  const banner = document.getElementById('draft-banner');
  const textEl = document.getElementById('draft-banner-text');
  const btnRestore = document.getElementById('btn-draft-restore');
  const btnDiscard = document.getElementById('btn-draft-discard');
  if (!banner) return;

  const title = draft.meta?.ti ? `《${draft.meta.ti}》` : '未命名草稿';
  textEl.textContent = `检测到本地自动保存草稿：${title}（共 ${draft.lyrics.length} 行）`;
  banner.classList.add('visible');

  btnRestore.addEventListener('click', () => {
    currentMeta = { ti: '', ar: '', al: '', by: '', ...draft.meta };
    lyricsData = draft.lyrics.map(l => ({ ...l }));
    syncMetaInputs();
    syncAndRender(true, '恢复本地草稿');
    banner.classList.remove('visible');
    showToast(`已恢复草稿：${draft.lyrics.length} 行歌词`, 'success', 2400);
  });
  btnDiscard.addEventListener('click', () => {
    clearDraft();
    banner.classList.remove('visible');
  });
}

// 键盘快捷键系统
function setupKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    // 忽略在输入框内的按键
    const activeEl = document.activeElement;
    const isInput = activeEl && (
      activeEl.tagName === 'INPUT' ||
      activeEl.tagName === 'TEXTAREA' ||
      activeEl.getAttribute('contenteditable') === 'true'
    );

    // 弹窗处于打开状态时，处理 Escape 键
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal-overlay.open').forEach(m => m.classList.remove('open'));
      return;
    }

    // Ctrl+Z / Cmd+Z (撤销)
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      if (isInput) return;
      e.preventDefault();
      document.getElementById('btn-undo').click();
      return;
    }

    // Ctrl+Y / Cmd+Shift+Z (重做)
    if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z')) {
      if (isInput) return;
      e.preventDefault();
      document.getElementById('btn-redo').click();
      return;
    }

    // Ctrl+S / Cmd+S (导出)
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      document.getElementById('btn-export').click();
      return;
    }

    // Ctrl+F / Cmd+F (搜索定位歌词)
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      document.getElementById('btn-search-open')?.click();
      return;
    }

    if (isInput) return;

    // T (打轴模式：标定当前句时间戳)
    if (tapSyncActive && e.key.toLowerCase() === 't') {
      e.preventDefault();
      stampTapSyncLine();
      return;
    }

    // R (单句循环开关) / M (静音)
    if (e.key.toLowerCase() === 'r') {
      e.preventDefault();
      document.getElementById('btn-loop-line')?.click();
      return;
    }
    if (e.key.toLowerCase() === 'm') {
      e.preventDefault();
      document.getElementById('btn-mute')?.click();
      return;
    }

    // Space (播放 / 暂停)
    if (e.code === 'Space') {
      e.preventDefault();
      togglePlayback();
      return;
    }

    // A 或 N (新建行)
    if (e.key.toLowerCase() === 'a' || e.key.toLowerCase() === 'n') {
      e.preventDefault();
      addNewLyricLine();
      return;
    }

    // 方向键 ↑ / ↓ 或 J / K 切换选中行
    if (e.key === 'ArrowUp' || e.key.toLowerCase() === 'j') {
      e.preventDefault();
      selectPrevLyric();
      return;
    }
    if (e.key === 'ArrowDown' || e.key.toLowerCase() === 'k') {
      e.preventDefault();
      selectNextLyric();
      return;
    }

    // 方向键 ← / → 快退 / 快进
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      document.getElementById('btn-skip-backward').click();
      return;
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      document.getElementById('btn-skip-forward').click();
      return;
    }

    // [ 或 - (微调 -0.1s)
    if (e.key === '[' || e.key === '-') {
      e.preventDefault();
      const id = getSelectedLyricId();
      if (!id) return;
      const item = lyricsData.find(l => l.__id === id);
      if (item) {
        const newTime = Math.max(0, Math.round((item.time - 0.1) * 100) / 100);
        adjustLyricTime(item, item.time, newTime, '微调时间 -0.1s');
      }
      return;
    }

    // ] 或 + / = (微调 +0.1s)
    if (e.key === ']' || e.key === '+' || e.key === '=') {
      e.preventDefault();
      const id = getSelectedLyricId();
      if (!id) return;
      const item = lyricsData.find(l => l.__id === id);
      if (item) {
        const newTime = Math.max(0, Math.min(getDuration(), Math.round((item.time + 0.1) * 100) / 100));
        adjustLyricTime(item, item.time, newTime, '微调时间 +0.1s');
      }
      return;
    }

    // L (锁定 / 解锁)
    if (e.key.toLowerCase() === 'l') {
      e.preventDefault();
      toggleLockShift();
      return;
    }

    // Delete 或 Backspace (打轴模式回退上一句 / 普通模式删除选中行)
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (tapSyncActive && e.key === 'Backspace') {
        e.preventDefault();
        document.getElementById('btn-tap-prev')?.click();
        return;
      }
      const id = getSelectedLyricId();
      if (id) {
        e.preventDefault();
        handleTrackAction('delete', id);
      }
      return;
    }

    // Enter 或 F2 (编辑选中行)
    if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      editSelectedLyric();
      return;
    }

    // ? (帮助)
    if (e.key === '?' || (e.shiftKey && e.key === '/')) {
      e.preventDefault();
      document.getElementById('btn-shortcuts').click();
      return;
    }
  });
}
