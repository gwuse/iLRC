#!/usr/bin/env node
/**
 * iLRC 本地工作室启动器与零依赖歌词/字幕批处理 CLI
 * 支持命令：serve | convert | merge | check
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

import { decodeTextBytes, applyBomIfNeeded } from '../js/encoding.js';
import { cjkSpaceText, serializeLRC } from '../js/lrc-parser.js';
import {
  parseAnyLyrics,
  convertLyrics,
  mergeBilingualLyrics,
  analyzeLyrics,
  autoFixLyrics,
  toSRT,
  toVTT,
  toASS,
  toTXT,
} from '../js/subtitles.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.lrc': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.ass': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

export function resolveSafeStaticPath(rootDir, urlPathname) {
  let cleanPath = '/';
  try {
    cleanPath = decodeURIComponent((urlPathname || '/').split('?')[0]);
  } catch {
    return null;
  }
  if (cleanPath === '/' || cleanPath === '') cleanPath = '/index.html';
  const rel = cleanPath.replace(/^\/+/, '');
  const resolved = path.resolve(rootDir, rel);
  const normalizedRoot = path.resolve(rootDir);
  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + path.sep)) {
    return null;
  }
  return resolved;
}

export function createStaticServer(rootDir = ROOT_DIR) {
  return http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const filePath = resolveSafeStaticPath(rootDir, req.url || '/');
    if (!filePath) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': mime,
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(filePath).pipe(res);
    });
  });
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  }
}

function parseFlags(args) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq >= 0) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = args[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (a.startsWith('-') && a.length > 1) {
      const key = a.slice(1);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

function readLyricsInput(filePath, encoding = 'auto') {
  const buf = fs.readFileSync(filePath);
  const decoded = decodeTextBytes(buf, encoding);
  return { ...decoded, filePath };
}

function writeOutput(outputPath, text, bom = false) {
  const finalText = applyBomIfNeeded(text, bom);
  if (outputPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    fs.writeFileSync(outputPath, finalText, 'utf8');
  } else {
    process.stdout.write(finalText);
  }
}

function formatByTarget(meta, lyrics, targetFormat, opts = {}) {
  const fmt = (targetFormat || 'lrc').toLowerCase();
  if (fmt === 'srt') return toSRT(lyrics, opts);
  if (fmt === 'vtt') return toVTT(meta, lyrics, opts);
  if (fmt === 'ass' || fmt === 'ssa') return toASS(meta, lyrics, opts);
  if (fmt === 'txt') return toTXT(lyrics, opts);
  return serializeLRC(meta, lyrics, opts);
}

function printHelp() {
  console.log(`iLRC — 歌词与字幕本地工作台 CLI

用法:
  ilrc serve [--port 8080] [--host 127.0.0.1] [--open]
      启动本地 iLRC 浏览器工作台（纯离线零依赖）

  ilrc convert <input> [-o <output>] [--to lrc|srt|vtt|ass|txt]
      [--encoding auto] [--offset 0] [--apply-offset] [--precise] [--bom] [--timestamps]
      多格式歌词/字幕互转，自动识别 UTF-8/UTF-16/GB18030/Shift-JIS/EUC-KR

  ilrc merge <primary> <secondary> [-o <output>] [--to lrc|srt|vtt|ass|txt]
      [--tolerance 0.35] [--mode newline|slash|dual-line] [--encoding auto] [--bom]
      将主语言歌词与译文歌词按时间戳容差智能对齐合并

  ilrc check <input> [--fix] [-o <output>] [--remove-empty] [--strip-word-tags]
      [--cjk-space] [--json] [--bom]
      体检时间轴问题（乱序/重复/空行/未烘培 offset），可选一键修复
`);
}

export async function runCli(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') {
    printHelp();
    return 0;
  }

  const { positionals, flags } = parseFlags(argv.slice(1));

  if (cmd === 'serve') {
    const port = Number(flags.port || flags.p || 8080);
    const host = String(flags.host || '127.0.0.1');
    const server = createStaticServer(ROOT_DIR);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, resolve);
    });
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : port;
    const url = `http://${host}:${actualPort}/`;
    console.log(`iLRC 本地工作台已启动: ${url}`);
    if (flags.open) openBrowser(url);
    return 0;
  }

  if (cmd === 'convert') {
    const input = positionals[0];
    if (!input) throw new Error('请指定输入文件路径');
    const outPath = flags.o || flags.output || null;
    const inferredTo = outPath ? path.extname(outPath).slice(1).toLowerCase() : '';
    const toFormat = String(flags.to || inferredTo || 'lrc').toLowerCase();
    const encoding = String(flags.encoding || 'auto');
    const decoded = readLyricsInput(input, encoding);

    const out = convertLyrics(decoded.text, {
      toFormat,
      filename: input,
      offsetSeconds: Number(flags.offset || 0),
      applyOffsetTag: Boolean(flags['apply-offset']),
      precise: Boolean(flags.precise),
      bom: Boolean(flags.bom),
      includeTimestamps: Boolean(flags.timestamps),
    });
    writeOutput(outPath, out, Boolean(flags.bom));
    return 0;
  }

  if (cmd === 'merge') {
    const primaryFile = positionals[0];
    const secondaryFile = positionals[1];
    if (!primaryFile || !secondaryFile) {
      throw new Error('请指定主语言文件与译文文件: ilrc merge <primary> <secondary>');
    }
    const outPath = flags.o || flags.output || null;
    const inferredTo = outPath ? path.extname(outPath).slice(1).toLowerCase() : '';
    const toFormat = String(flags.to || inferredTo || 'lrc').toLowerCase();
    const encoding = String(flags.encoding || 'auto');
    const tolerance = Number(flags.tolerance || 0.35);
    const mode = String(flags.mode || 'newline');

    const pDec = readLyricsInput(primaryFile, encoding);
    const sDec = readLyricsInput(secondaryFile, encoding);
    const pParsed = parseAnyLyrics(pDec.text, primaryFile);
    const sParsed = parseAnyLyrics(sDec.text, secondaryFile);

    const merged = mergeBilingualLyrics(pParsed.lyrics, sParsed.lyrics, { tolerance, mode });
    const out = formatByTarget(pParsed.meta, merged.lyrics, toFormat, {
      precise: Boolean(flags.precise),
      bom: Boolean(flags.bom),
    });
    writeOutput(outPath, out, Boolean(flags.bom));
    if (outPath) {
      console.error(`双语对齐完成：成功配对 ${merged.matchedCount} 句 -> ${outPath}`);
    }
    return 0;
  }

  if (cmd === 'check') {
    const input = positionals[0];
    if (!input) throw new Error('请指定待检查的文件路径');
    const encoding = String(flags.encoding || 'auto');
    const decoded = readLyricsInput(input, encoding);
    const parsed = parseAnyLyrics(decoded.text, input);

    if (flags.fix || flags['cjk-space']) {
      const fixed = autoFixLyrics(parsed.meta, parsed.lyrics, {
        removeEmpty: Boolean(flags['remove-empty']),
        stripWordTags: Boolean(flags['strip-word-tags']),
        dedupeSameText: true,
        applyOffset: true,
      });
      if (flags['cjk-space']) {
        for (const item of fixed.lyrics) {
          item.text = cjkSpaceText(item.text);
        }
      }
      const outPath = flags.o || flags.output || null;
      const inferredTo = outPath ? path.extname(outPath).slice(1).toLowerCase() : parsed.format;
      const out = formatByTarget(fixed.meta, fixed.lyrics, String(flags.to || inferredTo || 'lrc'), {
        precise: Boolean(flags.precise),
        bom: Boolean(flags.bom),
      });
      writeOutput(outPath, out, Boolean(flags.bom));
      return 0;
    }

    const report = analyzeLyrics(parsed.lyrics, { meta: parsed.meta });
    if (flags.json) {
      console.log(JSON.stringify({ file: input, encoding: decoded.encoding, format: parsed.format, ...report }, null, 2));
    } else {
      console.log(`文件: ${input} | 格式: ${parsed.format.toUpperCase()} | 编码: ${decoded.encoding} | 总行数: ${report.stats.totalLines}`);
      if (report.issues.length === 0) {
        console.log('✓ 时间轴结构健康，未检测到问题。');
      } else {
        for (const issue of report.issues) {
          console.log(`- [${issue.type}] ${issue.message}`);
        }
      }
    }
    return 0;
  }

  throw new Error(`未知命令: ${cmd}`);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectRun) {
  runCli().catch((err) => {
    console.error(`错误: ${err.message}`);
    process.exitCode = 1;
  });
}
