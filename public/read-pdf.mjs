import { extractPaper } from './paper.mjs';

export async function api(path, options) {
  const response = await fetch(`/api/${path}`, options);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || '処理を完了できませんでした。');
  return value;
}

function organize(items) {
  const lines = [];
  let line;
  let end;
  for (const item of items) {
    if (!item.transform || (!item.str && !item.hasEOL)) continue;
    const [, , , scale, x, y] = item.transform;
    const size = Math.abs(scale) || Math.abs(item.height) || 10;
    if (!line || Math.abs(line.y - y) > Math.max(3, size * .4) || x - end > Math.max(50, size * 5)) {
      line = { text: '', size, y };
      lines.push(line);
    }
    if (item.str && line.text && x - end > size * .24 && !/\s$/u.test(line.text)) line.text += ' ';
    line.text += item.str;
    end = x + item.width;
    if (item.hasEOL) line = null;
  }
  return lines.map(item => ({ ...item, text: item.text.trim() })).filter(item => item.text);
}

async function recognizePage(page) {
  const original = page.getViewport({ scale: 1 });
  const scale = Math.min(2.65, 2200 / Math.max(original.width, original.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  try {
    await page.render({ canvas, viewport }).promise;
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('OCR用の画像を作成できませんでした。');
    const response = await api('ocr', { method: 'POST', body: blob, headers: { 'Content-Type': 'image/png' } });
    const lines = new Map();
    for (const entry of response.tsv.split(/\r?\n/u)) {
      const [level, , block, paragraph, line, , , , , height, confidence, text] = entry.split('\t');
      if (level !== '5' || !text?.trim() || Number(confidence) < 25) continue;
      const id = `${block}:${paragraph}:${line}`;
      const group = lines.get(id) ?? { words: [], heights: [] };
      group.words.push(text.trim());
      if (text.length > 1) group.heights.push(Number(height) / scale);
      lines.set(id, group);
    }
    return [...lines.values()].map(({ words, heights }) => ({
      text: words.join(' '), size: (heights.sort((a, b) => a - b)[Math.floor(heights.length / 2)] || 0) * 1.15,
    }));
  } finally { canvas.width = canvas.height = 0; }
}

export async function readPaper(file, progress) {
  const { getDocument, GlobalWorkerOptions } = await import('./vendor/pdf.min.mjs');
  GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
  const instance = getDocument({ data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: '/vendor/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/standard_fonts/',
    wasmUrl: '/vendor/wasm/', isEvalSupported: false, enableXfa: false });
  try {
    const pdf = await instance.promise;
    const pageCount = Math.min(pdf.numPages, 3);
    const pageLines = [];
    for (let index = 1; index <= pageCount; index++) {
      const page = await pdf.getPage(index);
      pageLines.push(organize((await page.getTextContent()).items));
    }
    const info = await pdf.getMetadata().catch(() => ({}));
    const metadata = info.metadata?.getAll() || {};
    const title = info.metadata?.get('dc:title');
    const context = { info: info.info, metadata, metadataTitle: Array.isArray(title) ? title[0] : title };
    const count = lines => (lines.map(line => line.text).join(' ').match(/[\p{L}\p{N}]/gu) ?? []).length;
    const ocrPages = pageLines.slice(0, 2).flatMap((lines, index) =>
      (index === 0 ? count(lines) < 70 : count(lines) < 50 && count(pageLines[0]) < 100) ? [index] : []);
    let ocr = false;
    let warning = '';
    if (ocrPages.length) {
      progress('OCR中');
      try {
        for (const index of ocrPages) {
          const recovered = await recognizePage(await pdf.getPage(index + 1));
          if (count(recovered) > count(pageLines[index])) {
            pageLines[index] = recovered;
            ocr = true;
          }
        }
      } catch (error) { warning = error.message; }
    }
    const lines = pageLines.flat();
    if (!warning && count(lines) < 35) warning = 'PDFの文字を十分に読み取れませんでした。原本を見て、確認できる項目を入力してください。';
    return { ...extractPaper({ ...context, lines, ocr }), warning };
  } catch (error) {
    if (error.name === 'PasswordException') throw new Error('パスワード保護されたPDFです。開けるPDFを追加してください。');
    if (error.name === 'InvalidPDFException') throw new Error('PDFの形式を読み取れませんでした。ファイルを開いて確認してください。');
    throw error;
  } finally { await instance.destroy().catch(() => {}); }
}
