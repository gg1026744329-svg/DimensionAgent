// Turn one static site into a portable HTML document. The catalog is the only
// source of bytes. Never evaluate an artifact, contact a site, or guess a disk path.
import { parse } from './esm-lexer.js';

const LIMIT = 32 * 1024 * 1024;
const MAX_FILES = 256;
const INVALID = '部分资源未交付或无法合并，请保存原工程。';
const EXTERNAL = '这个网页需要网络、动态资源或服务器，请保存原工程。';
const CHANGED = '文件已变化，请刷新交付清单。';
const LARGE = '网页资源过多，请保存原工程。';
const mime = {
  png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', svg:'image/svg+xml',
  avif:'image/avif', webp:'image/webp', ico:'image/x-icon', bmp:'image/bmp',
  woff:'font/woff', woff2:'font/woff2', ttf:'font/ttf', otf:'font/otf',
  mp3:'audio/mpeg', ogg:'audio/ogg', wav:'audio/wav', m4a:'audio/mp4',
  mp4:'video/mp4', webm:'video/webm', vtt:'text/vtt',
};
const site = 'https://artifact.invalid/files/';
const encodePath = path => path.split('/').map(encodeURIComponent).join('/');
function fail(message, status) { throw Object.assign(new Error(message), { status }); }
function local(ref, base) {
  if (typeof ref !== 'string' || !ref.trim() || /^[\s/]*[\\/]{2}|^[a-zA-Z][\w+.-]*:|[\\\x00-\x1f]|%2f|%5c/i.test(ref.trim())) fail(EXTERNAL);
  const url = new URL(ref.startsWith('/') ? '.' + ref : ref, ref.startsWith('/') ? site : site + encodePath(base));
  if (!url.href.startsWith(site)) fail(EXTERNAL);
  return decodeURIComponent(url.pathname.slice('/files/'.length));
}
function dataURL(bytes, type) {
  let raw = '';
  for (let offset = 0; offset < bytes.length; offset += 16384)
    raw += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return 'data:' + type + ';base64,' + btoa(raw);
}
const textURL = (text, type) => dataURL(new TextEncoder().encode(text), type + ';charset=utf-8');

function catalog(runId, files, signal) {
  if (!/^[\w.-]+$/.test(runId) || runId === '.' || runId === '..') fail(INVALID);
  const root = '/api/dimension/work/tasks/' + runId;
  const rows = new Map(), cache = new Map();
  let count = 0;
  for (const f of files) {
    if (f.sourceScope !== 'task' || f.category === 'byproduct' || f.fromChild) continue;
    const key = String(f.relativePath || f.name).replaceAll('\\','/');
    if (key.split('/').some(p => !p || p === '.' || p === '..')) continue;
    rows.set(key, rows.has(key) ? null : f);
  }
  const used = new Set();
  async function get(path) {
    signal?.throwIfAborted();
    if (cache.has(path)) return cache.get(path);
    const f = rows.get(path);
    if (!f || !f.available || !Number.isSafeInteger(f.bytes) || f.bytes < 0) fail(INVALID);
    if (used.size >= MAX_FILES || f.bytes > LIMIT - count) fail(LARGE);
    const url = new URL(f.url, location.origin);
    if (url.origin !== location.origin || url.search || url.hash || !url.pathname.startsWith(root + '/files/')) fail(INVALID);
    const relative = decodeURIComponent(url.pathname.slice((root + '/files/').length));
    if (![path, 'deliverables/' + path, 'deliverable/' + path].includes(relative)) fail(INVALID);
    url.searchParams.set('download','1');
    if (f.contentVersion) url.searchParams.set('version',f.contentVersion);
    const response = await fetch(url, {signal, cache:'no-store', mode:'same-origin', redirect:'error'});
    if (!response.ok) fail(response.status === 409 ? CHANGED : INVALID, response.status);
    if (Number(response.headers.get('content-length')) > f.bytes) fail(CHANGED,409);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== f.bytes) fail(CHANGED,409);
    cache.set(path,bytes);
    count += bytes.length;
    used.add(f);
    return bytes;
  }
  // Older terminal outputs may have only size + mtime. Recheck the complete
  // selection after assembly as well as using versioned reads where available.
  async function check() {
    const response = await fetch(root + '/artifacts', {signal, cache:'no-store', mode:'same-origin', redirect:'error'});
    if (!response.ok) fail(CHANGED,409);
    const now = new Map((await response.json()).files.map(f => [f.url,f]));
    for (const f of used) {
      const v = now.get(f.url);
      if (!v?.available || v.bytes !== f.bytes || v.mtimeMs !== f.mtimeMs || v.contentVersion !== f.contentVersion ||
          v.category !== f.category || v.relativePath !== f.relativePath) fail(CHANGED,409);
    }
  }
  return {get, check};
}

function checkScript(source) {
  // Do not invoke the application's loader. Reject common runtime-only entry points.
  if (/\b(?:fetch|importScripts)\s*\(\s*['"\x60](?!data:)|\bnew\s+(?:Worker|SharedWorker|WebSocket|EventSource|XMLHttpRequest)\s*\(/.test(source)) fail(EXTERNAL);
}

// Bare module keys also handle cyclic imports and shared dependencies without
// copying entire subtrees into each import. An import map works from file://.
export async function portableWeb(runId, files, entry, signal) {
  const catalogFiles = catalog(runId, files, signal);
  const read = async path => new TextDecoder('utf-8',{fatal:true}).decode(await catalogFiles.get(path));
  const page = String(entry.relativePath || entry.name).replaceAll('\\','/');
  const doc = new DOMParser().parseFromString(await read(page),'text/html');
  const all = selector => [...doc.querySelectorAll(selector)];
  if (doc.querySelector('base, iframe, frame, object, embed, [integrity], [srcset], meta[http-equiv="Content-Security-Policy" i], meta[http-equiv="refresh" i]')) fail(EXTERNAL);
  if (doc.querySelector('template')) {
    for (const t of all('template')) if (t.content.querySelector('[src], [href], script, link, style, [style]')) fail(EXTERNAL);
  }
  let aliases = {};
  const maps = all('script[type="importmap" i]');
  if (maps.length > 1) fail(EXTERNAL);
  if (maps.length) {
    const map = JSON.parse(maps[0].textContent);
    if (map.scopes || map.integrity || maps[0].hasAttribute('src')) fail(EXTERNAL);
    aliases = map.imports || {};
    maps[0].remove();
  }
  const prefixes = Object.keys(aliases).filter(k => k.endsWith('/')).sort((a,b) => b.length - a.length);
  const keys = new Map(), imports = Object.create(null);
  function resolve(ref, base) {
    if (/^\.{1,2}\/|^\//.test(ref)) return local(ref,base);
    const name = Object.hasOwn(aliases,ref) ? ref : prefixes.find(key => ref.startsWith(key));
    if (!name || typeof aliases[name] !== 'string') fail(EXTERNAL);
    const target = aliases[name];
    if (name !== ref && !target.endsWith('/')) fail(EXTERNAL);
    return local(target + ref.slice(name.length),page);
  }
  async function addModule(path) {
    if (keys.has(path)) return keys.get(path);
    const key = 'dimension-local-' + keys.size;
    keys.set(path,key);
    const source = await rewrite(await read(path),path);
    imports[key] = textURL(source, 'text/javascript') + '#' + key;
    return key;
  }
  async function rewrite(source, base) {
    // A literal import is safe to resolve statically. Arbitrary expressions,
    // import.meta.url and import attributes require the original project.
    checkScript(source);
    const [references] = parse(source);
    let start = 0, result = '';
    for (const {n,s,e,d,a} of references) {
      if (typeof n !== 'string' || d === -2 || a >= 0) fail(EXTERNAL);
      const key = await addModule(resolve(n,base));
      result += source.slice(start,s) + (d < 0 ? key : JSON.stringify(key));
      start = e;
    }
    return result + source.slice(start);
  }

  let embedded = 0;
  function reserve(size) {
    embedded += size;
    if (embedded > LIMIT) fail(LARGE);
  }
  async function asset(ref, base) {
    if (/^(?:data:|#)/i.test(ref)) return ref;
    const file = local(ref,base);
    const ext = file.split('.').pop().toLowerCase();
    if (!Object.hasOwn(mime,ext)) fail(INVALID);
    const bytes = await catalogFiles.get(file);
    reserve(bytes.length);
    return dataURL(bytes,mime[ext]) + (ref.includes('#') ? '#' + ref.split('#')[1] : '');
  }
  async function styles(text, base) {
    if (/@import\b|(?:-webkit-)?image-set\s*\(/i.test(text)) fail(EXTERNAL);
    let result = '', start = 0;
    for (const m of text.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/ig)) {
      const ref = (m[1] ?? m[2] ?? m[3]).trim();
      if (!ref || /^(?:data:|#)/i.test(ref)) continue;
      const url = await asset(ref,base);
      result += text.slice(start,m.index) + 'url("' + url.replaceAll('"','%22') + '")';
      start = m.index + m[0].length;
    }
    return result + text.slice(start);
  }
  for (const node of all('link[href]')) {
    if (node.relList.contains('stylesheet')) {
      const ref = node.getAttribute('href');
      if (/^data:/i.test(ref)) continue;
      const path = local(ref,page);
      const css = await read(path);
      reserve(css.length);
      node.setAttribute('href',textURL(await styles(css,path),'text/css'));
      node.removeAttribute('crossorigin');
    } else if (node.relList.contains('icon') || node.relList.contains('apple-touch-icon')) {
      node.setAttribute('href',await asset(node.getAttribute('href'),page));
    } else if (['preload','prefetch','modulepreload','preconnect','dns-prefetch'].includes(node.rel)) {
      node.remove();
    } else if (!node.relList.contains('canonical')) fail(EXTERNAL);
  }
  for (const node of all('style')) node.textContent = await styles(node.textContent,page);
  for (const node of all('[style]')) node.setAttribute('style',await styles(node.getAttribute('style'),page));
  for (const [selector,attr] of [['[src]:not(script)','src'],['[poster]','poster'],['svg image[href],svg use[href]','href'],['svg image,svg use','xlink:href']]) {
    for (const node of all(selector)) {
      const value = node.getAttribute(attr);
      if (value) node.setAttribute(attr,await asset(value,page));
    }
  }
  for (const script of all('script')) {
    const ref = script.getAttribute('src');
    if (script.type.toLowerCase() === 'module') {
      if (ref != null) {
        const key = await addModule(local(ref,page));
        script.removeAttribute('src');
        script.textContent = 'import "' + key + '";';
      } else script.textContent = await rewrite(script.textContent,page);
    } else if (ref != null && !/^data:/i.test(ref)) {
      const source = await read(local(ref,page));
      reserve(source.length);
      checkScript(source);
      if (parse(source)[0].length) fail(EXTERNAL);
      script.setAttribute('src',textURL(source,'text/javascript'));
    } else if (!script.type || /(?:java|ecma)script/i.test(script.type)) checkScript(script.textContent);
  }
  if (keys.size) {
    const map = doc.createElement('script');
    map.type = 'importmap';
    map.textContent = JSON.stringify({imports});
    doc.head.prepend(map);
  }
  // A large import map must not push the encoding declaration past byte 1024.
  all('meta[charset],meta[http-equiv="Content-Type" i]').forEach(n => n.remove());
  const encoding = doc.createElement('meta');
  encoding.setAttribute('charset','utf-8');
  doc.head.prepend(encoding);
  const blob = new Blob(['<!doctype html>\n',doc.documentElement.outerHTML],{type:'text/html;charset=utf-8'});
  if (blob.size > LIMIT * 2) fail(LARGE);
  await catalogFiles.check();
  return blob;
}
