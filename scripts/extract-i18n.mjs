#!/usr/bin/env node
/**
 * Offline AST extractor & dictionary diff tool for Antigravity frontend bundles.
 *
 * Usage:
 *   node scripts/extract-i18n.mjs [--input <path/to/main.js>] [--dict <path/to/zh-CN.json>]
 *                                 [--report <out.json>] [--write-missing <missing.json>]
 *                                 [--include-aux]
 *
 * When --input is omitted, connects to the running Antigravity CDP port to discover
 * the local renderer origin and fetches /main.js over loopback HTTPS (read-only).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_DICT_PATH = path.join(ROOT_DIR, 'src', 'i18n', 'zh-CN.json');

const require = createRequire(path.join(ROOT_DIR, 'package.json'));
const ts = require('typescript');

const IGNORED_PROP_NAMES = new Set([
  'className', 'class', 'id', 'key', 'ref', 'style', 'd', 'viewBox', 'fill', 'stroke',
  'strokeWidth', 'strokeLinecap', 'strokeLinejoin', 'xmlns', 'href', 'src', 'rel', 'target',
  'type', 'role', 'name', 'htmlFor', 'for', 'autoComplete', 'inputMode', 'method', 'action',
  'data-testid', 'data-state', 'data-side', 'data-align', 'data-orientation', 'data-slot',
  'color', 'size', 'variant', 'align', 'side', 'orientation', 'position', 'dir', 'lang',
  'width', 'height', 'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2',
  'points', 'transform', 'clipPath', 'clipRule', 'fillRule', 'opacity', 'preserveAspectRatio',
  'fontFamily', 'fontSize', 'fontWeight', 'textAnchor', 'dominantBaseline',
  'accept', 'encType', 'formAction', 'pattern', 'spellCheck', 'tabIndex',
  'aria-controls', 'aria-labelledby', 'aria-describedby', 'aria-haspopup', 'aria-expanded',
  'aria-selected', 'aria-checked', 'aria-pressed', 'aria-hidden', 'aria-live', 'aria-atomic',
  'aria-current', 'aria-orientation', 'aria-modal', 'aria-autocomplete', 'aria-roledescription',
  'testId', 'testid', 'icon', 'iconName', 'commandId', 'eventName', 'metricName',
  'url', 'uri', 'path', 'filePath', 'endpoint', 'route', 'slug', 'token', 'hash', 'sha256',
]);

const UI_PROP_NAMES = new Set([
  'children', 'label', 'title', 'placeholder', 'description', 'subtitle', 'subTitle',
  'heading', 'header', 'tooltip', 'tooltipText', 'aria-label', 'ariaLabel', 'text',
  'message', 'emptyText', 'emptyMessage', 'confirmText', 'confirmLabel', 'cancelText',
  'cancelLabel', 'actionLabel', 'buttonText', 'buttonLabel', 'hint', 'helpText', 'helperText',
  'summary', 'caption', 'badge', 'badgeText', 'statusText', 'alt', 'errorMessage', 'errorText',
  'warningMessage', 'infoMessage', 'successMessage', 'prompt', 'detail', 'details',
  'shortLabel', 'longLabel', 'displayName', 'sectionTitle', 'groupLabel', 'footer',
  'cta', 'ctaLabel', 'linkText', 'copyText', 'loadingText', 'disabledReason', 'reason',
]);

const RE_HAS_ALPHA = /[A-Za-z]/;
const RE_URL_OR_SCHEME = /^(?:https?:|wss?:|file:|vscode-file:|plugin:|data:|mailto:|javascript:|about:|chrome:)/i;
const RE_CSS_UTILITY = /^(?:[a-z0-9:/[\]().%_-]+\s+){1,}[a-z0-9:/[\]().%_-]+$/;
const RE_SINGLE_CODE_IDENT =
  /^(?:[a-z][a-z0-9]*(?:[-_./:][a-z0-9]+)+|[a-z]+[A-Z][a-zA-Z0-9]*|[A-Z0-9_]{3,}|--[a-z0-9-]+|\.?[a-z0-9_-]+\.[a-z0-9_-]+)$/;
const RE_PATH_LIKE = /^(?:\.{0,2}\/|~\/|[a-zA-Z]:\\|\/[a-zA-Z0-9._-]+(?:\/|$))/;
const RE_SVG_PATH = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/;
const RE_HTML_TAG = /^<\/?[a-z][a-z0-9-]*[\s>]/i;
const RE_MIME = /^[a-z]+\/[a-z0-9.+-]+$/i;
const RE_CSS_VALUE =
  /^(?:calc\(|var\(|rgb\(|rgba\(|hsl\(|hsla\(|linear-gradient\(|cubic-bezier\(|minmax\(|repeat\(|clamp\(|#[0-9a-f]{3,8}$|\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|ms|s|deg|fr)$)/i;
const RE_TAILWIND_TOKEN =
  /^(?:(?:sm|md|lg|xl|2xl|hover|focus|focus-visible|active|disabled|dark|group-hover|peer-checked|data-\[[^\]]+\]|aria-\[[^\]]+\]):)?-?(?:flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|inset|top|right|bottom|left|z|w|h|min-w|max-w|min-h|max-h|size|p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|gap|space|text|font|leading|tracking|bg|border|rounded|shadow|opacity|transition|duration|ease|cursor|select|pointer-events|overflow|truncate|whitespace|break|items|justify|self|content|place|shrink|grow|basis|order|col|row|ring|outline|fill|stroke|animate|scale|rotate|translate|origin|backdrop|blur|sr-only)(?:-[a-z0-9/[\].%_-]+)?$/;

function getArgValue(argv, flag) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === flag && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return null;
}

function hasFlag(argv, flag) {
  return argv.includes(flag);
}

function looksLikeTailwindClasses(s) {
  const tokens = s.trim().split(/\s+/);
  if (tokens.length < 2) return false;
  let hits = 0;
  for (const tok of tokens) {
    if (RE_TAILWIND_TOKEN.test(tok)) hits += 1;
  }
  return hits / tokens.length >= 0.5;
}

export function isLikelyUiText(raw, mode = 'slot') {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (s.length < 2 || s.length > 320) return false;
  if (!RE_HAS_ALPHA.test(s)) return false;
  if (/[\r\n\t]/.test(s) && s.split('\n').length > 3) return false;
  if (RE_URL_OR_SCHEME.test(s)) return false;
  if (RE_PATH_LIKE.test(s)) return false;
  if (RE_MIME.test(s)) return false;
  if (RE_CSS_VALUE.test(s)) return false;
  if (RE_HTML_TAG.test(s)) return false;
  if (s.length > 10 && RE_SVG_PATH.test(s)) return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return false;
  if (/^[{}[\]();:=<>|&^~`\\]+/.test(s)) return false;
  if (s.includes('=>') || s.includes('function(') || s.includes('return ') || s.includes('__')) {
    return false;
  }
  if (looksLikeTailwindClasses(s)) return false;

  const hasSpace = /\s/.test(s);
  if (!hasSpace) {
    if (mode === 'aux') return false;
    if (RE_SINGLE_CODE_IDENT.test(s)) return false;
    if (!/^[A-Z][a-zA-Z]{1,28}[.…?:!]?$/.test(s)) return false;
    if (/[a-z][A-Z].*[a-z][A-Z]/.test(s)) return false;
    return true;
  }

  if (RE_CSS_UTILITY.test(s) && !/[A-Z]/.test(s)) return false;
  if (
    /^[a-z0-9.#[\]="':*\s>~+,()-]+$/.test(s) &&
    (s.includes('[') || s.includes('::') || s.includes(' > ') || /^[.#]/.test(s))
  ) {
    return false;
  }
  if (!/\b[A-Za-z]{2,}\b/.test(s)) return false;

  if (mode === 'aux') {
    if (!/^[A-Z0-9"“'+]/.test(s)) return false;
    if (s.split(/\s+/).length < 2) return false;
    // Reject obvious error/log stack formats
    if (/^(?:Error|TypeError|RangeError|SyntaxError|ReferenceError|Warning|DEBUG|INFO|WARN|FATAL):/.test(s)) {
      return false;
    }
  }
  return true;
}

function getPropName(prop) {
  if (!prop || !prop.name) return null;
  if (ts.isIdentifier(prop.name)) return prop.name.text;
  if (ts.isStringLiteral(prop.name) || ts.isNoSubstitutionTemplateLiteral(prop.name)) {
    return prop.name.text;
  }
  return null;
}

function getJsxCallKind(node) {
  if (!ts.isCallExpression(node)) return null;
  const expr = node.expression;
  let calleeName = '';
  if (ts.isIdentifier(expr)) calleeName = expr.text;
  else if (ts.isPropertyAccessExpression(expr)) calleeName = expr.name.text;

  if (calleeName === 'jsx' || calleeName === 'jsxs' || calleeName === 'jsxDEV') {
    if (node.arguments.length >= 2 && ts.isObjectLiteralExpression(node.arguments[1])) {
      return 'jsx-runtime';
    }
  }
  if (calleeName === 'createElement' && node.arguments.length >= 2) {
    return 'createElement';
  }
  return null;
}

function formatTemplate(node) {
  let out = node.head.text;
  let idx = 0;
  for (const span of node.templateSpans) {
    out += `{${idx++}}${span.literal.text}`;
  }
  return out.trim();
}

export function extractUiStringsFromSource(code, options = {}) {
  const fileName = options.fileName || 'bundle.js';
  const includeAux = Boolean(options.includeAux);

  const startedAt = performance.now();
  const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const parseMs = Math.round(performance.now() - startedAt);

  const strings = new Map();
  const auxStrings = new Map();
  const templates = new Map();

  const record = (map, text, sourceTag) => {
    const prev = map.get(text);
    if (prev) {
      prev.count += 1;
      if (prev.sources.size < 4) prev.sources.add(sourceTag);
    } else {
      map.set(text, { count: 1, sources: new Set([sourceTag]) });
    }
  };

  const collectExpr = (expr, sourceTag, mode = 'slot', depth = 0) => {
    if (!expr || depth > 8) return;
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
      const s = expr.text.trim();
      if (isLikelyUiText(s, mode)) {
        record(mode === 'slot' ? strings : auxStrings, s, sourceTag);
      }
      return;
    }
    if (ts.isTemplateExpression(expr) && mode === 'slot') {
      const tpl = formatTemplate(expr);
      if (
        tpl.length >= 4 &&
        tpl.length <= 240 &&
        RE_HAS_ALPHA.test(tpl) &&
        !RE_URL_OR_SCHEME.test(tpl) &&
        !looksLikeTailwindClasses(tpl) &&
        !RE_PATH_LIKE.test(tpl)
      ) {
        const staticOnly = tpl.replace(/\{\d+\}/g, '').trim();
        if (/[A-Za-z]{2,}/.test(staticOnly) && !/^[a-z0-9_.:/-]+$/.test(staticOnly)) {
          record(templates, tpl, sourceTag);
        }
      }
      return;
    }
    if (ts.isParenthesizedExpression(expr)) {
      collectExpr(expr.expression, sourceTag, mode, depth + 1);
    } else if (ts.isConditionalExpression(expr)) {
      collectExpr(expr.whenTrue, sourceTag, mode, depth + 1);
      collectExpr(expr.whenFalse, sourceTag, mode, depth + 1);
    } else if (ts.isBinaryExpression(expr)) {
      const op = expr.operatorToken.kind;
      if (
        op === ts.SyntaxKind.BarBarToken ||
        op === ts.SyntaxKind.AmpersandAmpersandToken ||
        op === ts.SyntaxKind.QuestionQuestionToken
      ) {
        collectExpr(expr.right, sourceTag, mode, depth + 1);
        if (op !== ts.SyntaxKind.AmpersandAmpersandToken) {
          collectExpr(expr.left, sourceTag, mode, depth + 1);
        }
      }
    } else if (ts.isArrayLiteralExpression(expr)) {
      for (const el of expr.elements) {
        collectExpr(el, sourceTag, mode, depth + 1);
      }
    }
  };

  function visit(node) {
    const jsxKind = getJsxCallKind(node);
    if (jsxKind === 'jsx-runtime') {
      const propsObj = node.arguments[1];
      for (const prop of propsObj.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const pname = getPropName(prop);
        if (!pname || IGNORED_PROP_NAMES.has(pname)) continue;
        if (UI_PROP_NAMES.has(pname)) {
          collectExpr(prop.initializer, `jsx:${pname}`, 'slot');
        }
      }
    } else if (jsxKind === 'createElement') {
      if (node.arguments[1] && ts.isObjectLiteralExpression(node.arguments[1])) {
        for (const prop of node.arguments[1].properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          const pname = getPropName(prop);
          if (!pname || IGNORED_PROP_NAMES.has(pname)) continue;
          if (UI_PROP_NAMES.has(pname)) {
            collectExpr(prop.initializer, `ce:${pname}`, 'slot');
          }
        }
      }
      for (let i = 2; i < node.arguments.length; i += 1) {
        collectExpr(node.arguments[i], 'ce:children', 'slot');
      }
    } else if (ts.isPropertyAssignment(node)) {
      const pname = getPropName(node);
      if (pname && UI_PROP_NAMES.has(pname) && pname !== 'children') {
        collectExpr(node.initializer, `obj:${pname}`, 'slot');
      }
    } else if (ts.isBindingElement(node) && node.initializer) {
      const bname = ts.isIdentifier(node.propertyName || node.name)
        ? (node.propertyName || node.name).text
        : '';
      if (bname && UI_PROP_NAMES.has(bname)) {
        collectExpr(node.initializer, `param:${bname}`, 'slot');
      }
    } else if (includeAux && ts.isReturnStatement(node) && node.expression) {
      collectExpr(node.expression, 'return', 'aux');
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
  const totalMs = Math.round(performance.now() - startedAt);

  if (includeAux) {
    for (const [k, v] of auxStrings) {
      if (!strings.has(k)) strings.set(k, v);
    }
  }

  return {
    parseMs,
    totalMs,
    strings: [...strings.entries()]
      .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
      .map(([text, v]) => ({ text, count: v.count, sources: [...v.sources] })),
    templates: [...templates.entries()]
      .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
      .map(([template, v]) => ({ template, count: v.count, sources: [...v.sources] })),
  };
}

export function diffAgainstDictionary(extractedStrings, dictObj) {
  const dictKeys = Object.keys(dictObj || {}).filter((k) => !k.startsWith('_'));
  const dictSet = new Set(dictKeys);
  const dictMultiWordLower = new Set(
    dictKeys.filter((k) => /\s/.test(k)).map((k) => k.toLowerCase())
  );
  const extractedMap = new Map(extractedStrings.map((item) => [item.text, item]));
  const extractedLowerSet = new Set(
    extractedStrings.filter((item) => /\s/.test(item.text)).map((item) => item.text.toLowerCase())
  );

  const covered = [];
  const missing = [];
  for (const item of extractedStrings) {
    const exactHit = dictSet.has(item.text);
    const lowerHit = !exactHit && /\s/.test(item.text) && dictMultiWordLower.has(item.text.toLowerCase());
    if (exactHit || lowerHit) covered.push(item);
    else missing.push(item);
  }

  const stale = [];
  for (const k of dictKeys) {
    if (!extractedMap.has(k) && !(/\s/.test(k) && extractedLowerSet.has(k.toLowerCase()))) {
      stale.push(k);
    }
  }

  return {
    dictTotal: dictKeys.length,
    extractedTotal: extractedStrings.length,
    coveredCount: covered.length,
    missingCount: missing.length,
    staleCount: stale.length,
    missing,
    stale,
  };
}

async function fetchMainJsFromRunningAntigravity() {
  const candidates =
    process.platform === 'darwin'
      ? [
          path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'),
          path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity - Insiders', 'DevToolsActivePort'),
        ]
      : process.platform === 'win32'
        ? [path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort')]
        : [path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Antigravity', 'DevToolsActivePort')];

  let port = null;
  for (const pf of candidates) {
    if (!fs.existsSync(pf)) continue;
    const first = fs.readFileSync(pf, 'utf8').split(/\r?\n/)[0]?.trim();
    const n = Number(first);
    if (Number.isInteger(n) && n > 0 && n <= 65535) {
      port = n;
      break;
    }
  }
  if (!port) {
    throw new Error('Could not find running Antigravity DevToolsActivePort. Pass --input <path/to/main.js> instead.');
  }

  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
  if (!res.ok) throw new Error(`CDP /json/list returned HTTP ${res.status}`);
  const targets = await res.json();
  const host = targets.find(
    (t) =>
      t &&
      t.type === 'page' &&
      t.url &&
      /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(t.url) &&
      /(?:^|\s[-–—]\s)Antigravity$/i.test(String(t.title || ''))
  );
  if (!host) {
    throw new Error('No eligible Antigravity host page target found on CDP port ' + port);
  }

  const mainUrl = new URL('/main.js', host.url).href;
  const prevReject = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  try {
    const bundleRes = await fetch(mainUrl, { signal: AbortSignal.timeout(20000) });
    if (!bundleRes.ok) {
      throw new Error(`GET ${mainUrl} returned HTTP ${bundleRes.status}`);
    }
    const code = await bundleRes.text();
    return { sourceLabel: mainUrl, code };
  } finally {
    if (prevReject === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevReject;
  }
}

async function runCli() {
  const argv = process.argv.slice(2);
  if (hasFlag(argv, '-h') || hasFlag(argv, '--help')) {
    console.log(`Usage: node scripts/extract-i18n.mjs [options]
Options:
  --input <file>          Path to local main.js bundle (defaults to fetching from running Antigravity)
  --dict <file>           Existing dictionary JSON for diff (default: src/i18n/zh-CN.json)
  --report <file>         Write full JSON diff report to file
  --write-missing <file>  Write untranslated candidate keys as { "English": "" } template JSON
  --include-aux           Also include ReturnStatement multi-word candidates`);
    return;
  }

  const inputPath = getArgValue(argv, '--input');
  const dictPath = getArgValue(argv, '--dict') || DEFAULT_DICT_PATH;
  const reportPath = getArgValue(argv, '--report');
  const missingOutPath = getArgValue(argv, '--write-missing');
  const includeAux = hasFlag(argv, '--include-aux');

  const { sourceLabel, code } = inputPath
    ? { sourceLabel: path.resolve(inputPath), code: fs.readFileSync(path.resolve(inputPath), 'utf8') }
    : await fetchMainJsFromRunningAntigravity();

  const existingDict = fs.existsSync(dictPath) ? JSON.parse(fs.readFileSync(dictPath, 'utf8')) : {};
  const extracted = extractUiStringsFromSource(code, { fileName: path.basename(sourceLabel), includeAux });
  const diff = diffAgainstDictionary(extracted.strings, existingDict);

  console.log(`Source:     ${sourceLabel} (${(Buffer.byteLength(code, 'utf8') / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`AST parse:  ${extracted.parseMs} ms (total ${extracted.totalMs} ms)`);
  console.log(`Extracted:  ${extracted.strings.length} static UI strings, ${extracted.templates.length} templates`);
  console.log(
    `Dict diff:  dict=${diff.dictTotal}, covered=${diff.coveredCount}, missing=${diff.missingCount}, stale=${diff.staleCount}`
  );

  if (diff.missing.length > 0) {
    console.log('\nTop 20 untranslated candidates:');
    for (const item of diff.missing.slice(0, 20)) {
      console.log(`  [x${item.count}] (${item.sources.join(',')}) ${item.text}`);
    }
  }

  if (reportPath) {
    const absReport = path.resolve(reportPath);
    fs.mkdirSync(path.dirname(absReport), { recursive: true });
    fs.writeFileSync(
      absReport,
      `${JSON.stringify({ source: sourceLabel, ...extracted, diff }, null, 2)}\n`,
      'utf8'
    );
    console.log(`\nReport written -> ${absReport}`);
  }

  if (missingOutPath) {
    const absMissing = path.resolve(missingOutPath);
    fs.mkdirSync(path.dirname(absMissing), { recursive: true });
    const templateObj = {};
    for (const item of diff.missing) {
      templateObj[item.text] = '';
    }
    fs.writeFileSync(absMissing, `${JSON.stringify(templateObj, null, 2)}\n`, 'utf8');
    console.log(`Missing template written (${diff.missing.length} keys) -> ${absMissing}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((err) => {
    console.error(`[extract-i18n] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
