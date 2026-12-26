# iLRC 中文快速上手指南（Windows / CJK / MV 字幕工作台增强版）

**iLRC** 是一个**零第三方依赖、纯本地离线运行**的现代化歌词与字幕工作台，包含：
1. **浏览器端波形与时间轴工作室**（`index.html`，本地加载 `WaveSurfer.js`，音频与歌词数据绝不上传服务器）
2. **零依赖 Node.js 命令行工具**（`bin/ilrc.mjs`，用于一键启动本地服务或批量转换/合并/体检字幕）

---

## 一、一键启动浏览器工作台

### Windows 用户最简方式
双击仓库根目录的 `start-ilrc.bat`，自动在 `http://127.0.0.1:8080/` 启动服务并打开默认浏览器。

### 命令行方式（Node.js ≥ 18 或 Python ≥ 3）
```powershell
# 方式 1：使用内置 Node CLI（自动打开浏览器）
node bin/ilrc.mjs serve --port 8080 --open

# 方式 2：Python 内置静态服务器
python -m http.server 8080
```

---

## 二、核心实用功能与日常工作流

### 1. 卡点打轴模式（Tap-to-Sync）— 制作 MV/歌词最快方式
1. 导入音频文件（支持拖入 `MP3 / WAV / FLAC / M4A / OGG / AAC`）。
2. 在「文本模式」或通过拖入 `.txt` 载入纯文本歌词（每行一句）。
3. 点击顶部工具栏 **「打轴」** 进入工作室 HUD，播放音乐并在每句唱起时按 **`T`** 键实时标定时间戳；标错按 **`Backspace`** 回退重打。

### 2. 多格式字幕/歌词互转与自动识别 CJK 编码
- 支持直接导入与导出 **`.lrc` / `.srt` / `.vtt` / `.ass` (16:9 MV 双语样式) / `.txt`**。
- 导入自动识别 `UTF-8`、`UTF-8 BOM`、`UTF-16 LE/BE`、`GB18030 / GBK`、`Big5`、`Shift-JIS`、`EUC-KR`；导出可选附加 **UTF-8 BOM** 与 **3 位高精度毫秒**，并带实时导出预览。

### 3. 双语字幕对齐合并
- 点击顶部 **「双语」**，导入或粘贴第二语言译文（LRC / SRT / VTT / ASS），按时间容差（默认 `0.35s`）自动配对为：
  - **双行合并**（`原文\n译文`，导出 `.ass` 时自动用主副字号区分）
  - **单行斜杠**（`原文 / 译文`）
  - **同时间戳双行**（时间轴卡片自动错层堆叠显示，互不遮挡）

### 4. 时间轴体检、中英加空格与防丢失草稿
- 点击 **「体检」** 检测乱序、越界、空行、重复时间戳与未烘培的 `[offset:]` 元数据，支持一键自动修复、移除 `<mm:ss.xx>` 逐字标签、以及**中英日韩混排自动加空格**。
- 编辑状态自动保存到浏览器本地 `localStorage` 草稿，误关网页可一键恢复。
- 支持无需先导入音频即可直接打开、编辑、诊断并导出已有歌词文件。

---

## 三、常用键盘快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Space` | 播放 / 暂停 |
| `T` / `Backspace`（打轴模式） | 实时标定当前句时间戳 / 回退上一句 |
| `A` / `N` | 在当前播放时间插入新行 |
| `↑` / `↓` 或 `J` / `K` | 选中上一句 / 下一句 |
| `[` / `]` 或 `-` / `+` | 微调选中行时间 (`±0.1s`) |
| `L` | 锁定跟随（调整一行时后续行同步平移） |
| `R` | 单句循环精调开关 |
| `M` | 静音 / 取消静音 |
| `←` / `→` | 后退 / 快进 3 秒 |
| `Enter` / `F2` | 编辑选中行文本；双击时间标签可直接输入时间戳 |
| `Ctrl+F` | 搜索定位歌词（支持中/日/韩/英） |
| `Ctrl+Z` / `Ctrl+Y` | 撤销 / 重做 |
| `Ctrl+S` | 打开多格式导出面板 |

---

## 四、命令行批量工具 (`bin/ilrc.mjs`)

```powershell
# 1. 将 Shift-JIS 或 GBK 的 LRC 转为 UTF-8 BOM 的 16:9 MV ASS 字幕（并应用 [offset:]）
node bin/ilrc.mjs convert song.lrc -o song.ass --apply-offset --bom

# 2. LRC 转 SRT，同时整体提前 0.3 秒
node bin/ilrc.mjs convert song.lrc -o song.srt --offset -0.3

# 3. 双语合并（日文主歌词 + 中文翻译）直接生成 ASS 字幕
node bin/ilrc.mjs merge jp.lrc zh.srt -o bilingual.ass --tolerance 0.4 --mode newline

# 4. 时间轴体检与自动修复（含中英混排加空格）
node bin/ilrc.mjs check song.lrc --json
node bin/ilrc.mjs check song.lrc --fix --cjk-space --remove-empty -o song_fixed.lrc
```

---

## 五、运行自动化测试

```powershell
node --test tests/*.test.mjs
```
