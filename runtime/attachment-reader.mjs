import { createReadStream } from 'node:fs';
import { open, readFile, stat, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { parseArgs } from 'node:util';
import { Readable } from 'node:stream';
import { list as listTar } from 'tar';
import { SaxesParser } from 'saxes';
import yauzl from 'yauzl';

const MiB = 1024 ** 2;
const rowLimit = 2400;
const imageTypes = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'ico', 'avif', 'tif', 'tiff', 'heic', 'heif']);
const openDocument = new Set(['odt', 'ods', 'odp']);
const legacy = new Set(['doc', 'xls', 'ppt', 'msg']);
const office = new Set(['docx', 'docm', 'xlsx', 'xlsm', 'pptx', 'pptm']);
const zipTypes = new Set(['zip', 'epub', 'jar', 'apk', 'cbz', 'kmz', 'nupkg', 'whl']);
const mediaTypes = new Set(['aac', 'aiff', 'alac', 'avi', 'flac', 'm4a', 'm4v', 'mka', 'mkv', 'mov', 'mp3', 'mp4', 'mpg', 'mpeg', 'oga', 'ogg', 'ogv', 'opus', 'wav', 'webm', 'wma', 'wmv']);

function integer(value, fallback, min, max) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= min ? Math.min(number, max) : fallback;
}

function pageRows(source, args, indexName = 'line', start = args.line) {
    const first = integer(start, 1, 1, Number.MAX_SAFE_INTEGER);
    const limit = integer(args.limit, 30, 1, 60);
    const query = String(args.query ?? '').slice(0, 500).toLowerCase();
    let after = null, index = 0, size = 0;
    const rows = [];
    return {
        add(value, position = ++index) {
            if (position < first || (query && !value.toLowerCase().includes(query))) return true;
            // JSON escaping and UTF-8 expansion are included in the response budget.
            const row = { [indexName]: position, text: value.slice(0, rowLimit).toWellFormed() };
            if (row.text.length < value.length) row.truncated = true;
            size += Buffer.byteLength(JSON.stringify(row));
            if (rows.length >= limit || size > 18_000) { after = position; return false; }
            rows.push(row);
            return true;
        },
        result() { return { source, rows, next: after }; }
    };
}

async function signature(path) {
    const file = await open(path);
    try {
        const data = Buffer.alloc(8192);
        const { bytesRead } = await file.read(data, 0, data.length, 0);
        return data.subarray(0, bytesRead);
    } finally { await file.close(); }
}

function textEncoding(head, selected) {
    if (selected) return new TextDecoder(selected, { fatal: true }).encoding;
    if (head[0] === 0xff && head[1] === 0xfe) return 'utf-16le';
    if (head[0] === 0xfe && head[1] === 0xff) return 'utf-16be';
    if (head.includes(0) || head.some(byte => byte < 32 && ![9, 10, 12, 13, 27].includes(byte))) return null;
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
        return 'utf-8';
    } catch { return null; }
}

async function textRows(stream, encoding, args, source) {
    const decoder = new TextDecoder(encoding, { fatal: true });
    const page = pageRows(source, args);
    const output = () => ({ encoding, ...page.result(), ...(args.query ? { searchScope: '前 2400 个字符/行' } : {}) });
    let pending = '', truncated = false;
    function consume(text) {
        for (let cursor = 0; cursor < text.length;) {
            const end = text.indexOf('\n', cursor);
            const stop = end === -1 ? text.length : end;
            const room = rowLimit + 1 - pending.length;
            pending += text.slice(cursor, Math.min(stop, cursor + room));
            truncated ||= stop - cursor > room;
            if (end === -1) break;
            if (!page.add(pending.replace(/\r$/, '') + (truncated ? '…' : ''))) return false;
            pending = '';
            truncated = false;
            cursor = end + 1;
        }
        return true;
    }
    for await (const chunk of stream) {
        if (!consume(decoder.decode(chunk, { stream: true }))) return output();
    }
    if (consume(decoder.decode()) && pending) page.add(pending.replace(/\r$/, '') + (truncated ? '…' : ''));
    return output();
}

async function withZip(path, handler) {
    const zip = await yauzl.openPromise(path, { lazyEntries: true, autoClose: false, validateEntrySizes: true });
    const entries = new Map();
    const library = {
        total: zip.entryCount,
        async scan(visit) {
            for await (const entry of zip.eachEntry()) {
                if (visit(entry) === false) break;
            }
        },
        async collect(relevant) {
            await this.scan(entry => {
                if (relevant(entry.fileName) && !entries.has(entry.fileName)) entries.set(entry.fileName, entry);
            });
        },
        has(name) { return entries.has(name); },
        async stream(name) {
            const entry = entries.get(name);
            if (!entry) throw new Error('压缩包里找不到指定条目');
            if ((entry.generalPurposeBitFlag & 1) || entry.uncompressedSize > 48 * MiB)
                throw new Error('该条目已加密或超过单次解压读取预算');
            return zip.openReadStreamPromise(entry);
        }
    };
    try { return await handler(library); }
    finally { zip.close(); }
}

async function xml(zip, name, handlers) {
    const local = name => name.replace(/^.*:/, '');
    const parser = new SaxesParser();
    parser.on('doctype', () => { throw new Error('附件 XML 含不受支持的文档类型声明'); });
    parser.on('opentag', tag => handlers.open?.(local(tag.name), tag.attributes));
    parser.on('closetag', tag => handlers.close?.(local(tag.name)));
    parser.on('text', value => handlers.text?.(value));
    parser.on('cdata', value => handlers.text?.(value));
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const stream = await zip.stream(name);
    for await (const chunk of stream) {
        parser.write(decoder.decode(chunk, { stream: true }));
        if (handlers.done?.()) return;
    }
    parser.write(decoder.decode()).close();
}

async function paragraphs(zip, part, args, { paragraph = 'p', textNode = 't', tabs = true } = {}) {
    const page = pageRows(part, args, 'paragraph', args.line);
    let text = '', depth = 0, textDepth = 0, done = false;
    await xml(zip, part, {
        open(tag) {
            if (tag === paragraph && ++depth === 1) text = '';
            if (depth && (!textNode || tag === textNode)) textDepth++;
            if (depth && tabs && tag === 'tab') text += '\t';
            if (depth && (tag === 'br' || tag === 'line-break')) text += '\n';
        },
        text(value) {
            if (depth && textDepth && text.length <= rowLimit) text += value.slice(0, rowLimit + 1 - text.length);
        },
        close(tag) {
            if (depth && (!textNode || tag === textNode)) textDepth--;
            if (tag === paragraph && --depth === 0) done = !page.add(text);
        },
        done: () => done
    });
    return page.result();
}

async function relationships(zip, part, base) {
    const result = new Map();
    if (zip.has(part)) await xml(zip, part, { open(tag, a) {
        if (tag !== 'Relationship' || a.TargetMode === 'External' || !a.Id || !a.Target || /[:\\]/.test(a.Target)) return;
        const target = posix.normalize(a.Target.startsWith('/') ? a.Target.slice(1) : posix.join(base, a.Target));
        if (target.startsWith(base + '/') && zip.has(target)) result.set(a.Id, target);
    } });
    return result;
}

async function readSheet(zip, sheet, args) {
    const shared = [];
    if (zip.has('xl/sharedStrings.xml')) {
        let text = '', inside = false, take = false;
        await xml(zip, 'xl/sharedStrings.xml', {
            open(tag) {
                if (tag === 'si') { text = ''; inside = true; }
                if (inside && tag === 't') take = true;
            },
            text(value) { if (take) text += value.slice(0, Math.max(0, rowLimit + 1 - text.length)); },
            close(tag) {
                if (tag === 't') take = false;
                if (tag === 'si') { inside = false; shared.push(text); }
            }
        });
    }
    const page = pageRows(sheet.name, args, 'row', args.line);
    const firstColumn = integer(args.column, 1, 1, 16384);
    const columns = integer(args.columns, 20, 1, 100);
    let row = 0, column = 0, cell, cells = '', field, done = false, extraColumns = false;
    await xml(zip, sheet.part, {
        open(tag, a) {
            if (tag === 'row') { row = integer(a.r, row + 1, 1, 1048576); cells = ''; column = 0; }
            if (tag === 'c') {
                const letters = a.r?.match(/^[A-Z]+/)?.[0] ?? '';
                column = letters ? [...letters].reduce((n, ch) => 26 * n + ch.charCodeAt(0) - 64, 0) : column + 1;
                if (column >= firstColumn + columns) extraColumns = true;
                cell = column >= firstColumn && column < firstColumn + columns ? { ref: a.r ?? String(column), type: a.t, value: '', formula: '' } : null;
            }
            if (cell && (tag === 'v' || tag === 't' || tag === 'f')) field = tag === 'f' ? 'formula' : 'value';
        },
        text(value) { if (cell && field) cell[field] += value.slice(0, Math.max(0, rowLimit - cell[field].length)); },
        close(tag) {
            if (tag === 'v' || tag === 't' || tag === 'f') field = null;
            if (tag === 'c' && cell) {
                const value = cell.type === 's' ? (shared[Number(cell.value)] ?? '') : cell.value;
                if (cells.length <= rowLimit) cells += (cells ? '\t' : '') + cell.ref + '=' + (cell.formula ? '=' + cell.formula + ' → ' : '') + value;
                cell = null;
            }
            if (tag === 'row') done = !page.add(cells, row);
        },
        done: () => done
    });
    return { ...page.result(), firstColumn, ...(extraColumns ? { nextColumn: firstColumn + columns } : {}) };
}

async function readOffice(zip, ext, args) {
    await zip.collect(name => /^(word|xl|ppt)\//.test(name));
    if (ext.startsWith('doc')) {
        if (!zip.has('word/document.xml')) throw new Error('没有找到 Word 正文，文件内容与扩展名不符');
        const part = args.entry || 'word/document.xml';
        if (!/^word\/(document|footnotes|endnotes|comments|header\d+|footer\d+)\.xml$/.test(part)) throw new Error('指定的 Word 文档部分不可读');
        if (args.action === 'info') return { layout: '按段落读取（含表格段落）；版式页码取决于排版软件' };
        return paragraphs(zip, part, args);
    }
    const excel = ext.startsWith('xls');
    const base = excel ? 'xl' : 'ppt';
    const main = excel ? 'workbook.xml' : 'presentation.xml';
    const rels = await relationships(zip, base + '/_rels/' + main + '.rels', base);
    const parts = [];
    await xml(zip, base + '/' + main, { open(tag, a) {
        const part = rels.get(a['r:id']);
        if (part && (excel ? tag === 'sheet' : tag === 'sldId')) parts.push({ name: a.name ?? String(parts.length + 1), part });
    } });
    const section = integer(args.page, 1, 1, Number.MAX_SAFE_INTEGER);
    if (args.action === 'info') {
        const limit = integer(args.limit, 30, 1, 60);
        const names = parts.slice(section - 1, section - 1 + limit).map((item, i) => ({ page: section + i, name: item.name.slice(0, 120) }));
        return { count: parts.length, [excel ? 'sheets' : 'slides']: names, next: section + limit <= parts.length ? section + limit : null };
    }
    const selected = excel && args.sheet ? parts.find(sheet => sheet.name === args.sheet) : parts[section - 1];
    if (!selected) throw new Error(excel ? '工作表不存在，请先查看目录' : '幻灯片不存在');
    if (excel) return readSheet(zip, selected, args);
    return { slide: section, ...await paragraphs(zip, selected.part, args) };
}

async function readOdf(zip, args) {
    await zip.collect(name => name === 'content.xml');
    return paragraphs(zip, 'content.xml', args, { textNode: null });
}

async function readArchive(zip, args) {
    if (args.entry) {
        await zip.collect(name => name === args.entry);
        const head = [];
        const stream = await zip.stream(args.entry);
        for await (const chunk of stream) {
            head.push(chunk.subarray(0, 8192));
            break;
        }
        const encoding = textEncoding(Buffer.concat(head), args.encoding);
        if (!encoding) throw new Error('此压缩包条目无法按文本读取');
        return textRows(await zip.stream(args.entry), encoding, args, args.entry);
    }
    const page = pageRows('压缩包目录', args, 'entryNumber');
    await zip.scan(entry => page.add(entry.fileName + '\t' + entry.uncompressedSize + ' 字节'));
    return { count: zip.total, ...page.result() };
}

async function readTar(path, args) {
    const page = pageRows('TAR 目录', args, 'entryNumber');
    let selected, count = 0, full = false;
    await listTar({
        file: path, strict: true,
        onReadEntry(entry) {
            count++;
            if (!args.entry) {
                if (!full) full = !page.add(entry.path + '\t' + entry.size + ' 字节');
                return;
            }
            if (entry.path !== args.entry || entry.type !== 'File' || selected) return;
            // The archive is streamed and never extracted into the filesystem.
            selected = { size: entry.size, data: [] };
            if (entry.size <= 4 * MiB) entry.on('data', chunk => selected.data.push(chunk));
        }
    });
    if (!args.entry) return { count, ...page.result() };
    if (!selected || selected.size > 4 * MiB) throw new Error('该条目不可读或超过单次读取预算');
    const data = Buffer.concat(selected.data);
    const encoding = textEncoding(data.subarray(0, 8192), args.encoding);
    if (!encoding) throw new Error('此压缩包条目无法按文本读取');
    return textRows(Readable.from([data]), encoding, args, args.entry);
}

async function readMedia(path, ext) {
    const { parseFile } = await import('music-metadata');
    const { format, common } = await parseFile(path, { skipCovers: true, duration: false });
    const { container, codec, duration, sampleRate, numberOfChannels, bitrate } = format;
    return { container, codec, durationSeconds: duration, sampleRate, channels: numberOfChannels, bitrate,
        title: common.title?.slice(0, 500), artist: common.artist?.slice(0, 500),
        hint: ['mp4', 'mov', 'mkv', 'avi', 'webm', 'wmv', 'm4v', 'ogv', 'mpg', 'mpeg'].includes(ext)
            ? '可查看媒体元数据；逐帧查看需使用支持视频的工具。' : '可查看音频元数据；语音内容需要转录。' };
}

async function canvasImage(image) {
    const { createCanvas } = await import('@napi-rs/canvas');
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = createCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return encodeCanvas(canvas);
}

async function encodeCanvas(canvas) {
    const { createCanvas } = await import('@napi-rs/canvas');
    for (;;) {
        const bytes = canvas.toBuffer('image/png');
        if (bytes.length <= 2.5 * MiB)
            return { image: bytes.toString('base64'), imageWidth: canvas.width, imageHeight: canvas.height };
        const scaled = createCanvas(Math.max(1, Math.floor(canvas.width * 0.75)), Math.max(1, Math.floor(canvas.height * 0.75)));
        scaled.getContext('2d').drawImage(canvas, 0, 0, scaled.width, scaled.height);
        canvas = scaled;
    }
}

async function readPdf(path, args) {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const { fileURLToPath } = await import('node:url');
    const resources = name => fileURLToPath(new URL('./node_modules/pdfjs-dist/' + name + '/', import.meta.url)).replaceAll('\\', '/');
    if ((await stat(path)).size > 192 * MiB) throw new Error('PDF 超出本机解析器的单次内存预算，原件已保留');
    const load = pdfjs.getDocument({
        data: new Uint8Array(await readFile(path)), isEvalSupported: false, maxImageSize: 32_000_000,
        cMapUrl: resources('cmaps'), cMapPacked: true, standardFontDataUrl: resources('standard_fonts'),
        wasmUrl: resources('wasm'), iccUrl: resources('iccs'), useSystemFonts: true
    });
    try {
        const pdf = await load.promise;
        if (args.action === 'info') return { pages: pdf.numPages };
        const pageNumber = integer(args.page, 1, 1, Number.MAX_SAFE_INTEGER);
        const page = await pdf.getPage(pageNumber);
        if (args.action === 'image') {
            const view = page.getViewport({ scale: 1 });
            const viewport = page.getViewport({ scale: Math.min(3, 1500 / Math.max(view.width, view.height)) });
            const { createCanvas } = await import('@napi-rs/canvas');
            const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
            await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
            return { page: pageNumber, pages: pdf.numPages, ...await encodeCanvas(canvas) };
        }
        const pageText = pageRows('PDF', args);
        const content = await page.getTextContent();
        let line = '', foundText = false, done = false;
        for (const item of content.items) {
            if (!('str' in item)) continue;
            line += item.str.slice(0, Math.max(0, rowLimit + 1 - line.length));
            foundText ||= !!item.str.trim();
            if (item.hasEOL) { done = !pageText.add(line); line = ''; }
            if (done) break;
        }
        if (line && !done) pageText.add(line);
        return { page: pageNumber, pages: pdf.numPages, ...pageText.result(),
            ...(!foundText ? { hint: '此页无可提取文字，可用 action=image 查看页面。' } : {}) };
    } finally { await load.destroy(); }
}

async function inspect(args) {
    const { path, name } = args;
    const size = (await stat(path)).size;
    const ext = name.split('.').pop().toLowerCase();
    const head = await signature(path);
    const zip = head[0] === 0x50 && head[1] === 0x4b && [3, 5, 7].includes(head[2]);
    const pdf = head.subarray(0, 1024).includes(Buffer.from('%PDF-'));
    const format = pdf ? 'pdf' : ext;
    const meta = { name, format, bytes: size };
    let contents;
    if (pdf) contents = await readPdf(path, args);
    else if (zip && office.has(ext)) contents = await withZip(path, file => readOffice(file, ext, args));
    else if (zip && openDocument.has(ext)) contents = await withZip(path, file => readOdf(file, args));
    else if (zip || zipTypes.has(ext)) contents = await withZip(path, file => readArchive(file, args));
    else if (ext === 'tar' || ext === 'tgz' || /\.tar\.gz$/i.test(name)) contents = await readTar(path, args);
    else if (mediaTypes.has(ext)) contents = await readMedia(path, ext);
    else if (legacy.has(ext) && head.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1') {
        contents = { unsupported: true, hint: '可保留旧版 Office 原件。转换为 DOCX、XLSX 或 PPTX 后可逐段、逐表或逐页读取。' };
    } else if (imageTypes.has(ext)) {
        if (size > 32 * MiB) throw new Error('原图超出本机解码预算，可用上传时生成的视觉预览');
        const { loadImage } = await import('@napi-rs/canvas');
        const image = await loadImage(await readFile(path));
        contents = { width: image.width, height: image.height, ...(args.action !== 'info' ? await canvasImage(image) : {}) };
    } else {
        const encoding = textEncoding(head, args.encoding);
        contents = encoding
            ? args.action === 'info' ? { encoding, hint: '可按行读取或按关键词查找。' } : await textRows(createReadStream(path), encoding, args, name)
            : { unsupported: true, hint: '已保留原件。此二进制格式暂未配置内容解析器；若是文本，可指定 encoding。' };
    }
    return { ...meta, ...contents };
}

try {
    const { values } = parseArgs({ options: Object.fromEntries(
        ['path', 'name', 'action', 'page', 'sheet', 'line', 'limit', 'entry', 'encoding', 'query', 'column', 'columns', 'image-output'].map(key => [key, { type: 'string' }])
    ) });
    const input = [];
    if (!values.path) for await (const chunk of process.stdin) input.push(chunk);
    const args = values.path ? values : JSON.parse(Buffer.concat(input));
    if (typeof args.path !== 'string' || typeof args.name !== 'string') throw new Error('缺少有效的附件原件和文件名');
    const log = console.warn;
    console.warn = (...args) => process.stderr.isTTY && log(...args);
    console.log = console.warn; // PDF.js reports unsupported resources on the console.
    const result = await inspect(args);
    if (values['image-output'] && result.image) {
        await writeFile(values['image-output'], Buffer.from(result.image, 'base64'), { flag: 'wx' });
        delete result.image;
        result.imagePath = values['image-output'];
    }
    process.stdout.write(JSON.stringify({ ok: true, ...result }) + '\n');
} catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(error?.message ?? error).slice(0, 500) }) + '\n');
}
