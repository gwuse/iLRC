/**
 * 历史记录管理器 — 撤销 / 重做 (Undo / Redo)
 */

function cloneLyrics(lyrics) {
  const out = new Array(lyrics.length);
  for (let i = 0; i < lyrics.length; i++) {
    const item = lyrics[i];
    out[i] = item.endTime != null
      ? { time: item.time, text: item.text, endTime: item.endTime }
      : { time: item.time, text: item.text };
  }
  return out;
}

function isMetaEqual(a, b) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (a[k] !== b[k]) return false;
  }
  return true;
}

export class HistoryManager {
  constructor(maxSize = 60) {
    this.maxSize = maxSize;
    this.undoStack = [];
    this.redoStack = [];
    this.listeners = [];
  }

  /**
   * 记录一次新的操作快照
   */
  push(lyrics, meta, description = '') {
    const snapshot = {
      lyrics: cloneLyrics(lyrics),
      meta: { ...meta },
      description,
      timestamp: Date.now()
    };

    // 如果和上一个快照完全相同则忽略
    if (this.undoStack.length > 0) {
      const last = this.undoStack[this.undoStack.length - 1];
      if (this.isEqual(last, snapshot)) {
        return;
      }
    }

    this.undoStack.push(snapshot);
    if (this.undoStack.length > this.maxSize) {
      this.undoStack.shift();
    }

    // 新操作发生时清空重做栈
    this.redoStack = [];
    this.notify();
  }

  canUndo() {
    return this.undoStack.length > 1;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  undo(currentLyrics, currentMeta) {
    if (!this.canUndo()) return null;

    // 当前状态压入重做栈
    const current = this.undoStack.pop();
    this.redoStack.push(current);

    const prev = this.undoStack[this.undoStack.length - 1];
    this.notify();
    return {
      lyrics: cloneLyrics(prev.lyrics),
      meta: { ...prev.meta },
      description: prev.description
    };
  }

  redo() {
    if (!this.canRedo()) return null;

    const next = this.redoStack.pop();
    this.undoStack.push(next);
    this.notify();
    return {
      lyrics: cloneLyrics(next.lyrics),
      meta: { ...next.meta },
      description: next.description
    };
  }

  clear(initialLyrics = [], initialMeta = {}) {
    this.undoStack = [{
      lyrics: cloneLyrics(initialLyrics),
      meta: { ...initialMeta },
      description: '初始状态',
      timestamp: Date.now()
    }];
    this.redoStack = [];
    this.notify();
  }

  onChange(callback) {
    this.listeners.push(callback);
    callback({ canUndo: this.canUndo(), canRedo: this.canRedo() });
    return () => {
      this.listeners = this.listeners.filter(cb => cb !== callback);
    };
  }

  notify() {
    const state = { canUndo: this.canUndo(), canRedo: this.canRedo() };
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch (e) {
        console.error('History listener error:', e);
      }
    }
  }

  isEqual(a, b) {
    if (!isMetaEqual(a.meta, b.meta)) return false;
    if (a.lyrics.length !== b.lyrics.length) return false;
    for (let i = 0; i < a.lyrics.length; i++) {
      if (
        a.lyrics[i].time !== b.lyrics[i].time ||
        a.lyrics[i].text !== b.lyrics[i].text ||
        a.lyrics[i].endTime !== b.lyrics[i].endTime
      ) {
        return false;
      }
    }
    return true;
  }
}
