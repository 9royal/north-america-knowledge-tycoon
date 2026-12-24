#!/usr/bin/env node
/**
 * Pack the existing game into one HTML file for visual/audio review.
 * Usage: node scripts/build-offline-review.mjs /workspace/.../outputs/review.html
 *
 * This does not change the game flow or simulate its server. Choose the existing
 * free-play modes when opening the artifact. Connected classrooms, cloud points
 * and teacher records still require the server. No browser is launched here.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gameRoot = path.join(projectRoot, 'public/game');
const output = process.argv[2];
if (process.argv.length !== 3 || !output || !path.isAbsolute(output) || path.extname(output).toLowerCase() !== '.html') {
  throw new Error('Pass one absolute output .html path under /workspace.');
}
const outputPath = path.normalize(output);
if (!outputPath.startsWith('/workspace/') || outputPath === projectRoot || outputPath.startsWith(projectRoot + path.sep)) {
  throw new Error('Write review artifacts outside the Site checkout, under /workspace.');
}

const mime = new Map(Object.entries({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml',
  '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.otf': 'font/otf'
}));
const files = new Map();
const assetUris = new Map();
const styleFiles = new Set();
const scriptFiles = new Set();
let assetReferences = 0;

function readSource(filename) {
  if (!files.has(filename)) {
    const bytes = fs.readFileSync(filename);
    files.set(filename, { bytes, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  }
  return files.get(filename).bytes;
}

function isExternal(value) {
  return /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(value);
}

function localPath(value, baseFile) {
  if (isExternal(value)) return null;
  const clean = decodeURIComponent(value.split(/[?#]/, 1)[0]);
  let filename;
  if (clean.startsWith('/game/')) filename = path.join(gameRoot, clean.slice(6));
  else if (clean.startsWith('/')) throw new Error(`Unsupported root-relative local resource: ${value}`);
  else filename = path.resolve(path.dirname(baseFile), clean);
  if (!filename.startsWith(gameRoot + path.sep)) throw new Error(`Resource leaves game folder: ${value}`);
  if (!fs.statSync(filename, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing local resource in ${path.relative(gameRoot, baseFile)}: ${value}`);
  }
  return filename;
}

function assetUri(value, baseFile) {
  const filename = localPath(value, baseFile);
  if (!filename) return value;
  const contentType = mime.get(path.extname(filename).toLowerCase());
  if (!contentType) throw new Error(`Unsupported media type: ${path.relative(gameRoot, filename)}`);
  assetReferences++;
  if (!assetUris.has(filename)) {
    assetUris.set(filename, `data:${contentType};base64,${readSource(filename).toString('base64')}`);
  }
  return assetUris.get(filename);
}

function isGameAsset(value) {
  return /^(?:\.\/|\/game\/)?assets\//.test(value);
}

function inlineScript(filename) {
  const source = readSource(filename).toString('utf8');
  const syntax = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  if (syntax.parseDiagnostics.length) throw new Error(`Cannot parse ${path.basename(filename)}.`);
  const replacements = [];
  function visit(node) {
    if (ts.isStringLiteralLike(node) && isGameAsset(node.text)) {
      replacements.push({ start: node.getStart(syntax), end: node.end, value: JSON.stringify(assetUri(node.text, filename)) });
    } else if (ts.isTemplateExpression(node) && isGameAsset(node.head.text)) {
      throw new Error(`Interpolated media path needs explicit support in ${path.basename(filename)}.`);
    }
    ts.forEachChild(node, visit);
  }
  visit(syntax);
  let result = source;
  for (const replacement of replacements.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, replacement.start) + replacement.value + result.slice(replacement.end);
  }
  // Parse only; do not run application code or manufacture any game state.
  new vm.Script(result, { filename: path.basename(filename) });
  scriptFiles.add(filename);
  return result.replace(/<\/script/gi, '<\\/script');
}

function inlineCss(filename) {
  let css = readSource(filename).toString('utf8');
  if (/@import\s/i.test(css)) throw new Error(`CSS @import requires explicit support: ${path.basename(filename)}`);
  css = css.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)/gi, (match, double, single, bare) => {
    const value = double ?? single ?? bare;
    if (isExternal(value)) return match;
    return `url("${assetUri(value, filename)}")`;
  });
  styleFiles.add(filename);
  return css.replace(/<\/style/gi, '<\\/style');
}

function attribute(tag, name) {
  return tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))?.[2] ?? null;
}

const entry = path.join(gameRoot, 'index.html');
let html = readSource(entry).toString('utf8');
// Process entry media before inserting JavaScript, whose template strings may
// themselves contain <img> markup with runtime expressions in their src.
html = html.replace(/<(?:img|audio|video|source)\b[^>]*>/gi, tag => tag.replace(/\b(src|poster)\s*=\s*(["'])(.*?)\2/gi,
  (match, name, quote, value) => isExternal(value) ? match : `${name}=${quote}${assetUri(value, entry)}${quote}`));
html = html.replace(/<link\b[^>]*>/gi, tag => {
  if (attribute(tag, 'rel')?.toLowerCase() !== 'stylesheet') return tag;
  const href = attribute(tag, 'href');
  if (!href || isExternal(href)) throw new Error(`Review needs a local stylesheet: ${href}`);
  const filename = localPath(href, entry);
  return `<style data-review-source="${path.basename(filename)}">\n${inlineCss(filename)}\n</style>`;
});
html = html.replace(/<script\b([^>]*)>\s*<\/script\s*>/gi, (tag, attributes) => {
  const src = attribute(attributes, 'src');
  if (!src) return tag;
  if (isExternal(src)) throw new Error(`Review needs a local script: ${src}`);
  if (attribute(attributes, 'type') === 'module' || /\b(?:async|defer)\b/i.test(attributes)) {
    throw new Error(`Script scheduling requires explicit support: ${src}`);
  }
  const filename = localPath(src, entry);
  return `<script data-review-source="${path.basename(filename)}">\n${inlineScript(filename)}\n</script>`;
});
if (/<script\b[^>]*\bsrc\s*=/i.test(html) || /<link\b[^>]*\brel\s*=\s*["']stylesheet["']/i.test(html)) {
  throw new Error('Unresolved external script or stylesheet remains in review output.');
}
const version = JSON.parse(readSource(path.join(projectRoot, 'package.json')).toString('utf8')).version;
// Detect source edits that happened midway through packing, so a review never
// silently mixes two versions of a concurrently edited game.
for (const [filename, before] of files) {
  const after = crypto.createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
  if (after !== before.sha256) throw new Error(`Source changed during packing: ${path.relative(projectRoot, filename)}. Run again after edits finish.`);
}

const metadata = { kind: 'offline-visual-audio-review', version, scripts: scriptFiles.size,
  stylesheets: styleFiles.size, uniqueEmbeddedAssets: assetUris.size, embeddedAssetReferences: assetReferences,
  connectedServicesIncluded: false, browserVerified: false };
html = html.replace(/<head>/i, `<head>\n<!-- ${JSON.stringify(metadata)} -->`);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, html);
console.log(JSON.stringify({ output: outputPath, bytes: Buffer.byteLength(html), ...metadata }, null, 2));
