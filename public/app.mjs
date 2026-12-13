import { assignNames, compact, fields, filename, journalEntry, key, keywordOptions, missingFields } from './paper.mjs';
import { readPaper } from './read-pdf.mjs';
import { checkBibliography } from './lookup.mjs';

const byId = id => document.getElementById(id);
const entries = byId('entries');
const drop = byId('drop');
const fileInput = byId('file-input');
const copyAll = byId('copy-all');
const zipAll = byId('zip-all');
const notice = byId('notice');
const rows = [];
const queue = [];
let serial = 0;
let reading = false;
let zipping = false;
let dragDepth = 0;
let noticeTimer;

const labels = { title: '正式論文題名', keywords: 'キーワード', author: '筆頭著者', surname: '筆頭著者の姓',
  journal: '正式雑誌名', abbreviation: '雑誌略誌名', year: '発表年', identifier: 'DOI / PMID' };

function message(text, error = false) {
  clearTimeout(noticeTimer);
  notice.textContent = text;
  notice.classList.toggle('is-error', error);
  notice.hidden = false;
  if (!error) noticeTimer = setTimeout(() => { notice.hidden = true; }, 5500);
}

function download(content, name) {
  const url = URL.createObjectURL(content);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function rowStatus(row) {
  if (row.progress) return ['waiting', row.progress];
  if (row.error) return ['check', '要確認'];
  if (row.confirmed) return ['confirmed', '確認済み'];
  return Object.values(row.data).some(Boolean) ? ['partial', '一部未確認'] : ['check', '要確認'];
}

function refresh() {
  const names = assignNames(rows);
  let confirmed = 0;
  for (const [index, row] of rows.entries()) {
    row.name = names[index];
    const [status, label] = rowStatus(row);
    row.badge.textContent = label;
    row.badge.dataset.status = status;
    row.candidate.textContent = row.name || (row.progress ? '—' : '書誌情報を入力してください');
    row.candidate.classList.toggle('candidate-empty', !row.name);
    row.rowDownload.hidden = !row.confirmed || !row.name;
    row.nodes.download.disabled = row.rowDownload.hidden;
    row.nodes.confirm.disabled = Boolean(row.confirmed || row.progress || row.error || row.looking);
    row.nodes.confirm.textContent = row.confirmed ? '確認済み' : '確認済みにする';
    row.nodes.lookup.disabled = Boolean(row.progress || row.looking);
    row.nodes.lookup.textContent = row.looking ? '照合中…' : '書誌情報をオンラインで照合';
    const missing = missingFields(row.data);
    const adapted = row.name && filename(row.data) && row.name.split('＠')[0] !== filename(row.data).split('＠')[0];
    row.review.textContent = row.progress ? 'PDFから書誌情報を探しています。' : row.error || row.warning ||
      (missing.length ? `要確認 ${missing.map(field => labels[field]).join('、')}` :
        !row.name ? 'ファイル名が120文字を超えます。姓または略誌名を確認してください。' :
          adapted ? `同名を避けるため、候補名のキーワードは「${row.name.split('＠')[0]}」です。` :
            row.confirmed ? 'この名前で改名コピーを保存できます。' : '論文と照合し、氏名・誌名・発表年などを確認してください。');
    if (row.confirmed && row.name) confirmed++;
  }
  byId('file-count').textContent = `${rows.length}件`;
  byId('empty').hidden = Boolean(rows.length);
  byId('result-footnote').hidden = !rows.length;
  copyAll.disabled = !names.some(Boolean);
  zipAll.disabled = confirmed < 2 || zipping;
  zipAll.title = confirmed < 2 ? '確認済みのPDFが2件以上あると保存できます' : `確認済みの${confirmed}件を保存`;
}

function fill(row) {
  for (const field of fields) row.inputs[field].value = row.data[field] || '';
  const choices = row.detail.querySelector('[data-role="alternatives"]');
  const options = row.alternatives.filter(option => option !== row.data.keywords).slice(0, 3);
  choices.hidden = !options.length;
  choices.textContent = options.length ? '別のキーワード案 ' : '';
  for (const option of options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'keyword-choice';
    button.textContent = option;
    button.addEventListener('click', () => {
      row.data.keywords = option;
      row.keywordsEdited = true;
      row.confirmed = false;
      fill(row);
      refresh();
    });
    choices.append(button);
  }
  const source = row.detail.querySelector('[data-role="source"]');
  source.hidden = !row.source;
  source.textContent = row.source ? `読み取り元 ${row.source}` : '';
  const evidence = row.detail.querySelector('[data-role="evidence"]');
  evidence.hidden = !row.evidence;
  evidence.querySelector('pre').textContent = row.evidence || '';
}

function toggle(row, open) {
  row.detailRow.hidden = !open;
  row.summary.classList.toggle('is-open', open);
  row.expand.setAttribute('aria-expanded', String(open));
  row.expand.textContent = open ? '閉じる' : '書誌情報';
}

function confirm(row) {
  const missing = missingFields(row.data);
  if (missing.length || !row.name) {
    message(missing.length ? `${labels[missing[0]]}を確認してください。` : '姓または雑誌略誌名を短くしてください。', true);
    row.inputs[missing[0] || 'abbreviation'].focus();
    return;
  }
  row.data.keywords = row.name.split('＠')[0];
  row.keywordsEdited = true;
  row.confirmed = true;
  row.warning = '';
  fill(row);
  refresh();
  row.nodes.download.focus();
}

function downloadRow(row) {
  if (row.confirmed && row.name) download(row.file, row.name);
}

function openOriginal(row) {
  const url = URL.createObjectURL(row.file);
  window.open(url, '_blank', 'noopener,noreferrer');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function applyLookup(row, match, overwrite) {
  const conflicts = [];
  for (const [field, value] of Object.entries(match.data)) {
    if (!value) continue;
    if (!row.data[field] || overwrite || key(row.data[field]) === key(value)) row.data[field] = value;
    else conflicts.push(field);
  }
  row.abstract = match.abstract || row.abstract;
  row.alternatives = keywordOptions(row.data.title, row.abstract, row.tagged);
  if (!row.keywordsEdited && (!row.data.keywords || overwrite)) row.data.keywords = row.alternatives[0] || row.data.keywords;
  row.confirmed = false;
  fill(row);
  refresh();
  return conflicts;
}

function lookupResult(row, match, conflicts = []) {
  const area = row.detail.querySelector('[data-role="lookup"]');
  area.hidden = false;
  area.replaceChildren();
  if (!match) {
    area.textContent = '一致する書誌情報が見つかりませんでした。PDF、雑誌公式サイト、医中誌の収載誌検索でご確認ください。';
    return;
  }
  area.append(document.createTextNode('照合先 '));
  for (const [index, source] of match.sources.entries()) {
    if (index) area.append(document.createTextNode('・'));
    const link = document.createElement('a');
    link.href = source.url;
    link.rel = 'noreferrer';
    link.target = '_blank';
    link.textContent = `${source.label} ↗`;
    area.append(link);
  }
  if (!conflicts.length) {
    area.append(document.createTextNode(match.partial ? ' に一致しました。一部の照合先には接続できませんでした。' : ' に一致しました。入力された値をご確認ください。'));
    return;
  }
  const differences = document.createElement('p');
  differences.textContent = `PDFの読み取り結果・入力値と異なる項目 ${conflicts.map(field => `${labels[field]}「${match.data[field]}」`).join('、')}`;
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.className = 'text-button';
  apply.textContent = '照合結果を適用';
  apply.addEventListener('click', () => { applyLookup(row, match, true); lookupResult(row, match); });
  area.append(differences, apply);
}

async function lookup(row) {
  if (row.looking) return;
  const area = row.detail.querySelector('[data-role="lookup"]');
  area.hidden = false;
  area.textContent = '書誌情報を照合しています…';
  row.looking = true;
  for (const input of Object.values(row.inputs)) input.readOnly = true;
  refresh();
  try {
    const match = await checkBibliography(row.data);
    lookupResult(row, match, match ? applyLookup(row, match, false) : []);
  } catch (error) { area.textContent = error.message; }
  finally {
    row.looking = false;
    for (const input of Object.values(row.inputs)) input.readOnly = false;
    refresh();
  }
}

function remove(row) {
  const index = rows.indexOf(row);
  if (index < 0) return;
  rows.splice(index, 1);
  row.removed = true;
  row.summary.remove();
  row.detailRow.remove();
  refresh();
  (rows[index] || rows[index - 1])?.expand.focus();
  if (!rows.length) byId('choose').focus();
}

function createRow(file) {
  const row = { file, data: {}, alternatives: [], progress: '待機中', nodes: {}, inputs: {} };
  const summary = document.createElement('tr');
  summary.className = 'item-row';
  const original = summary.insertCell();
  original.textContent = file.name;
  row.candidate = summary.insertCell();
  row.badge = document.createElement('span');
  row.badge.className = 'badge';
  summary.insertCell().append(row.badge);
  const actions = document.createElement('div');
  actions.className = 'row-actions';
  row.rowDownload = document.createElement('button');
  row.rowDownload.type = 'button';
  row.rowDownload.className = 'row-download';
  row.rowDownload.setAttribute('aria-label', `${file.name}の改名コピーを保存`);
  row.rowDownload.textContent = '↓';
  row.rowDownload.addEventListener('click', () => downloadRow(row));
  row.expand = document.createElement('button');
  row.expand.type = 'button';
  row.expand.className = 'text-button';
  row.expand.addEventListener('click', () => toggle(row, row.detailRow.hidden));
  actions.append(row.rowDownload, row.expand);
  summary.insertCell().append(actions);
  row.summary = summary;

  row.detailRow = document.createElement('tr');
  row.detailRow.className = 'detail-row';
  row.detail = byId('detail-template').content.firstElementChild.cloneNode(true);
  row.detail.id = `paper-${++serial}`;
  row.expand.setAttribute('aria-controls', row.detail.id);
  row.review = row.detail.querySelector('[data-role="review"]');
  const transit = row.detailRow.insertCell();
  transit.colSpan = 4;
  transit.append(row.detail);
  for (const field of fields) {
    const input = row.detail.querySelector(`[data-field="${field}"]`);
    row.inputs[field] = input;
    input.addEventListener('input', () => {
      row.data[field] = input.value;
      row.confirmed = false;
      if (field === 'keywords') row.keywordsEdited = true;
      refresh();
    });
    input.addEventListener('change', () => {
      if (field === 'title') {
        row.alternatives = keywordOptions(row.data.title, row.abstract, row.tagged);
        if (!row.keywordsEdited) row.data.keywords = row.alternatives[0] || '';
      }
      if (field === 'journal' && !row.data.abbreviation) row.data.abbreviation = journalEntry(input.value)?.[1] || '';
      fill(row);
      refresh();
    });
  }
  for (const [action, method] of Object.entries({ 'open-pdf': openOriginal, lookup, confirm, download: downloadRow, remove })) {
    const button = row.detail.querySelector(`[data-action="${action}"]`);
    row.nodes[action] = button;
    button.addEventListener('click', () => method(row));
  }
  toggle(row, false);
  entries.append(summary, row.detailRow);
  return row;
}

async function runQueue() {
  if (reading) return;
  reading = true;
  while (queue.length) {
    const row = queue.shift();
    if (row.removed) continue;
    row.progress = '読み取り中';
    refresh();
    try {
      const result = await readPaper(row.file, progress => { row.progress = progress; refresh(); });
      const entered = { ...row.data };
      Object.assign(row, result);
      row.data = { ...result.data, ...entered };
      if (entered.title) {
        row.alternatives = keywordOptions(entered.title, row.abstract, row.tagged);
        if (!row.keywordsEdited) row.data.keywords = row.alternatives[0] || '';
      }
      fill(row);
    } catch (error) { row.error = error.message || 'PDFを読み取れませんでした。'; }
    row.progress = '';
    refresh();
  }
  reading = false;
}

function addFiles(files) {
  const rejected = [];
  for (const file of files) {
    if (!/\.pdf$/iu.test(file.name) && file.type !== 'application/pdf') { rejected.push(file.name); continue; }
    if (file.size > 150 * 1024 * 1024 || !file.size) { rejected.push(file.name); continue; }
    const row = createRow(file);
    rows.push(row);
    queue.push(row);
  }
  if (rejected.length) message(`開けなかったファイル ${rejected.join('、')}。150 MB以下のPDFを追加してください。`, true);
  refresh();
  void runQueue();
}

byId('choose').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
drop.addEventListener('dragenter', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  dragDepth++;
  drop.classList.add('is-dragging');
});
drop.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
drop.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; drop.classList.remove('is-dragging'); } });
drop.addEventListener('drop', event => {
  event.preventDefault();
  dragDepth = 0;
  drop.classList.remove('is-dragging');
  addFiles(event.dataTransfer.files);
});
window.addEventListener('dragover', event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); });
window.addEventListener('drop', event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); });

byId('sample').addEventListener('click', async event => {
  const button = event.currentTarget;
  const name = '操作サンプル.pdf';
  if (rows.some(row => row.sample)) return;
  button.disabled = true;
  try {
    const response = await fetch('/sample.pdf');
    if (!response.ok) throw new Error();
    const sample = new File([await response.blob()], name, { type: 'application/pdf' });
    addFiles([sample]);
    const row = rows.find(row => row.file === sample);
    if (row) row.sample = true;
  } catch { message('サンプルPDFを開けませんでした。', true); }
  finally { button.disabled = false; }
});

copyAll.addEventListener('click', async () => {
  const names = rows.map(row => row.name).filter(Boolean);
  try {
    await navigator.clipboard.writeText(names.join('\n'));
    message(`${names.length}件の候補ファイル名をコピーしました。`);
  } catch { message('クリップボードに書き込めませんでした。ブラウザのクリップボード権限をご確認ください。', true); }
});

zipAll.addEventListener('click', async () => {
  const selected = rows.filter(row => row.confirmed && row.name).map(row => ({ file: row.file, name: row.name }));
  if (selected.length < 2 || zipping) return;
  zipping = true;
  zipAll.textContent = 'ZIPを作成中…';
  refresh();
  try {
    const zip = new window.JSZip();
    for (const { name, file } of selected) zip.file(name, file, { binary: true });
    const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE', streamFiles: true });
    download(blob, '改名済み論文.zip');
    message(`${selected.length}件の改名コピーをZIPにまとめました。`);
  } catch { message('ZIPを作成できませんでした。個別保存、または少ない件数で再試行してください。', true); }
  finally { zipping = false; zipAll.textContent = '↓ ZIPで保存'; refresh(); }
});

refresh();
