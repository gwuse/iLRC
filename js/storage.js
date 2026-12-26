/**
 * 本地草稿自动保存与主题偏好存储模块
 * 在无 localStorage 环境（如 Node 测试）下安全降级
 */

const DRAFT_KEY = 'ilrc.draft.v1';
const THEME_KEY = 'ilrc.theme.v1';

function getSafeStorage(storage) {
  if (storage) return storage;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // 隐私模式或禁用存储时忽略
  }
  return null;
}

export function saveDraft(payload, storage) {
  const store = getSafeStorage(storage);
  if (!store) return false;
  try {
    const data = {
      meta: { ...(payload.meta || {}) },
      lyrics: (payload.lyrics || []).map((l) => ({
        time: Number(l.time) || 0,
        text: String(l.text ?? ''),
        ...(l.endTime != null ? { endTime: Number(l.endTime) } : {}),
      })),
      audioFileName: payload.audioFileName || '',
      updatedAt: payload.updatedAt || Date.now(),
    };
    store.setItem(DRAFT_KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function loadDraft(storage) {
  const store = getSafeStorage(storage);
  if (!store) return null;
  try {
    const raw = store.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const lyrics = Array.isArray(parsed.lyrics)
      ? parsed.lyrics
          .filter((l) => l && typeof l.time === 'number' && Number.isFinite(l.time))
          .map((l) => ({
            time: Math.max(0, l.time),
            text: String(l.text ?? ''),
            ...(typeof l.endTime === 'number' && Number.isFinite(l.endTime) ? { endTime: l.endTime } : {}),
          }))
      : [];
    const meta = parsed.meta && typeof parsed.meta === 'object' ? { ...parsed.meta } : {};
    return {
      meta,
      lyrics,
      audioFileName: typeof parsed.audioFileName === 'string' ? parsed.audioFileName : '',
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

export function clearDraft(storage) {
  const store = getSafeStorage(storage);
  if (!store) return false;
  try {
    store.removeItem(DRAFT_KEY);
    return true;
  } catch {
    return false;
  }
}

export function saveThemePreference(theme, storage) {
  const store = getSafeStorage(storage);
  if (!store) return false;
  try {
    store.setItem(THEME_KEY, theme);
    return true;
  } catch {
    return false;
  }
}

export function loadThemePreference(storage) {
  const store = getSafeStorage(storage);
  if (!store) return 'auto';
  try {
    const v = store.getItem(THEME_KEY);
    return v === 'dark' || v === 'light' || v === 'auto' ? v : 'auto';
  } catch {
    return 'auto';
  }
}
