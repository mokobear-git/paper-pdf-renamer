import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('./public/', import.meta.url));
const port = Number(process.env.PAPER_RENAMER_PORT || 4378);
const origin = `http://127.0.0.1:${port}`;
const tesseract = process.env.PAPER_RENAMER_TESSERACT ||
  (process.platform === 'win32' && existsSync('C:\\Program Files\\Tesseract-OCR\\tesseract.exe')
    ? 'C:\\Program Files\\Tesseract-OCR\\tesseract.exe' : 'tesseract');
const installed = spawnSync(tesseract, ['--list-langs'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
const languages = ['jpn', 'eng'].filter(language => installed.stdout?.split(/\r?\n/u).includes(language));
const eutils = new URL('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/');
let nextNcbi = 0;
let ocrRunning = false;

const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.wasm': 'application/wasm', '.pdf': 'application/pdf', '.ico': 'image/x-icon' };

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function json(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

async function body(request, limit) {
  if (Number(request.headers['content-length']) > limit) throw new RequestError(413, 'データが大きすぎます。');
  const parts = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new RequestError(413, 'データが大きすぎます。');
    parts.push(chunk);
  }
  return Buffer.concat(parts, size);
}

function recognize(buffer) {
  return new Promise((resolve, reject) => {
    const child = spawn(tesseract, ['stdin', 'stdout', '-l', languages.join('+'), '--psm', '3', 'tsv'],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const output = [];
    const timeout = setTimeout(() => {
      child.kill();
      reject(new RequestError(504, 'OCRが時間内に終了しませんでした。'));
    }, 45_000);
    child.stdout.on('data', chunk => output.push(chunk));
    child.stdin.on('error', () => {});
    child.once('error', () => reject(new RequestError(503, 'Tesseract OCRを起動できませんでした。')));
    child.once('close', code => {
      clearTimeout(timeout);
      if (code !== 0) reject(new RequestError(422, '画像をOCRで読み取れませんでした。'));
      else resolve(Buffer.concat(output).toString('utf8'));
    });
    child.stdin.end(buffer);
  });
}

async function fetchSource(url, type) {
  if (url.origin === eutils.origin) {
    const wait = Math.max(0, nextNcbi - Date.now());
    nextNcbi = Date.now() + wait + 360;
    if (wait) await delay(wait);
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(6500), redirect: 'error',
    headers: { 'User-Agent': 'PaperPdfRenamer/1.0' } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Upstream HTTP ${response.status}`);
  return type === 'json' ? response.json() : response.text();
}

async function catalog(request, response) {
  let payload;
  try { payload = JSON.parse((await body(request, 2048)).toString('utf8')); }
  catch (error) { if (error instanceof RequestError) throw error; throw new RequestError(400, '検索条件を確認してください。'); }
  const { mode, value } = payload ?? {};
  if (typeof value !== 'string' || !value.trim() || value.length > 240) throw new RequestError(400, '検索条件を確認してください。');
  const doi = /^10\.\d{4,9}\/[\p{L}\d._;()/:+%\-]+$/iu.test(value) ? value : '';
  const pmid = value.match(/^(?:PMID\s*:\s*)?(\d{1,10})$/iu)?.[1];
  const ncbi = async (script, params, type = 'json') => {
    const url = new URL(`${script}.fcgi`, eutils);
    url.search = new URLSearchParams({ ...params, retmode: type === 'json' ? 'json' : 'xml', tool: 'paper_pdf_renamer' });
    return fetchSource(url, type);
  };
  let result;
  if ((mode === 'pubmed' && (doi || pmid)) || mode === 'pubmed-title') {
    const title = value.replace(/["\[\]\u0000-\u001F]/gu, ' ').trim();
    const term = mode === 'pubmed-title' ? `"${title}"[Title]` : `${doi}[AID]`;
    const ids = mode === 'pubmed' && pmid ? [pmid] : (await ncbi('esearch', { db: 'pubmed', retmax: '8', term }))?.esearchresult?.idlist ?? [];
    if (ids.length) result = await ncbi('efetch', { db: 'pubmed', id: ids.join(',') }, 'xml');
  } else if (mode === 'crossref' && doi) {
    const url = new URL(`/works/${encodeURIComponent(doi)}`, 'https://api.crossref.org');
    const record = (await fetchSource(url, 'json'))?.message;
    if (record?.DOI?.toLowerCase() === doi.toLowerCase()) {
      result = { title: record.title, originalTitle: record['original-title'], author: record.author?.[0],
        journal: record['container-title'], issn: record.ISSN, language: record.language,
        year: (record['published-print'] || record.published || record.issued || record['published-online'])?.['date-parts']?.[0]?.[0] };
    }
  } else if (mode === 'nlm') {
    const query = value.replace(/["\[\]\u0000-\u001F]/gu, ' ').trim();
    if (!query) throw new RequestError(400, '雑誌名を確認してください。');
    const issn = /^\d{4}-\d{3}[\dX]$/iu.test(query);
    const ids = (await ncbi('esearch', { db: 'nlmcatalog', retmax: '8', term: `"${query}"[${issn ? 'ISSN' : 'Title'}]` }))?.esearchresult?.idlist ?? [];
    if (ids.length) result = await ncbi('efetch', { db: 'nlmcatalog', id: ids.join(',') }, 'xml');
  } else {
    throw new RequestError(400, 'DOIまたはPMIDの形式を確認してください。');
  }
  json(response, { result: result ?? null });
}

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' blob: data:; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  try {
    if (request.headers.host !== `127.0.0.1:${port}`) throw new RequestError(403, 'ローカルアドレスから開いてください。');
    const url = new URL(request.url, origin);
    if (request.method === 'GET' && url.pathname === '/api/health') {
      return json(response, { app: 'paper-pdf-renamer', languages });
    }
    if (request.method === 'POST') {
      if (request.headers.origin !== origin) throw new RequestError(403, 'このページから実行してください。');
      if (url.pathname === '/api/catalog') return await catalog(request, response);
      if (url.pathname === '/api/ocr') {
        if (!languages.length) throw new RequestError(503, '日本語または英語のTesseract OCRが見つかりません。');
        if (ocrRunning) throw new RequestError(429, '別のPDFをOCR処理中です。少し待ってから再試行してください。');
        ocrRunning = true;
        try {
          const image = await body(request, 12 * 1024 * 1024);
          if (image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new RequestError(400, 'OCR用のPNG画像を確認してください。');
          return json(response, { tsv: await recognize(image) });
        } finally { ocrRunning = false; }
      }
      throw new RequestError(404, 'ページが見つかりません。');
    }
    if (!['GET', 'HEAD'].includes(request.method)) throw new RequestError(405, 'この操作には対応していません。');
    const file = resolve(join(root, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
    if (!file.startsWith(resolve(root) + sep)) throw new RequestError(404, 'ページが見つかりません。');
    const details = await stat(file).catch(() => null);
    if (!details?.isFile()) throw new RequestError(404, 'ページが見つかりません。');
    response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Content-Length': details.size });
    if (request.method === 'HEAD') response.end();
    else createReadStream(file).on('error', () => response.destroy()).pipe(response);
  } catch (error) {
    if (!response.headersSent) json(response, { error: error.status ? error.message : '外部サービスに接続できませんでした。時間をおいて再試行してください。' }, error.status || 502);
    else response.end();
  }
});

server.on('error', error => {
  console.error(error.code === 'EADDRINUSE' ? `ポート ${port} は既に使用されています。` : error.message);
  process.exitCode = 1;
});
server.listen(port, '127.0.0.1', () => console.log(`Paper PDF Renamer: ${origin}`));
