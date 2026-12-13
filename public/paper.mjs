const englishJournals = [
  ['Journal of the American Academy of Child & Adolescent Psychiatry', 'J Am Acad Child Adolesc Psychiatry'],
  ['Primary Health Care Research & Development', 'Prim Health Care Res Dev'],
  ['Pediatrics International', 'Pediatr Int'],
  ['Brain & Development', 'Brain Dev'],
  ['Psychiatry and Clinical Neurosciences', 'Psychiatry Clin Neurosci'],
  ['Journal of Autism and Developmental Disorders', 'J Autism Dev Disord'],
  ['Journal of Child Psychology and Psychiatry', 'J Child Psychol Psychiatry'],
  ['Child and Adolescent Psychiatry and Mental Health', 'Child Adolesc Psychiatry Ment Health'],
  ['Developmental Medicine & Child Neurology', 'Dev Med Child Neurol'],
  ['JAMA Pediatrics', 'JAMA Pediatr'],
  ['Pediatrics', 'Pediatrics'],
  ['Autism', 'Autism'],
  ['Autism Research', 'Autism Res'],
  ['BMJ Open', 'BMJ Open'],
  ['PLOS ONE', 'PLoS One'],
];

const japaneseJournals = [
  ['日本小児科学会雑誌', '日小児会誌'],
  ['脳と発達', '脳と発達'],
  ['精神神経学雑誌', '精神誌'],
  ['発達心理学研究', '発達心理研'],
  ['教育心理学研究', '教育心理研'],
  ['日本小児循環器学会雑誌', '日小児循環器会誌'],
];

const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const yearPattern = /^(?:18|19|20)\d{2}$/u;
export const fields = ['title', 'keywords', 'author', 'surname', 'journal', 'abbreviation', 'year', 'identifier'];
export const required = ['title', 'keywords', 'surname', 'journal', 'abbreviation', 'year'];
export const compact = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
export const key = value => compact(value).normalize('NFKC').toLowerCase().replace(/&/gu, 'and')
  .replace(/[^\p{L}\p{N}]+/gu, '');
export const isJapanese = value => japanese.test(value);
export const normalizeDoi = value => compact(value).replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, '')
  .replace(/^doi\s*:\s*/iu, '').replace(/[.,;\]〉》]+$/u, '').replace(/\)$/, (end, at, all) =>
    (all.match(/\)/g)?.length ?? 0) > (all.match(/\(/g)?.length ?? 0) ? '' : end);

export function journalEntry(value) {
  const name = key(value);
  return [...japaneseJournals, ...englishJournals].find(([full, short]) =>
    name && (name === key(full) || name === key(short)));
}

const stop = new Set(`a an the of in on by and or for to from with as at is are be was were among after during using based effects effect impact efficacy evaluation results role study research analysis association investigation examining exploring children child patients paper findings new evidence approach related towards trial this these that those here there such can will may its our their we demonstrates example fictional workflow renaming pdf pdfs`.split(' '));

function englishTerms(value) {
  const phrases = compact(value).split(/\s*[,;:!?–—()]\s*/u);
  return phrases.flatMap(phrase => phrase
    .replace(/\brandomi[sz]ed(?:\s+clinical)?\s+controlled trial\b/giu, 'RCT')
    .replace(/\bsystematic review\b/giu, 'systematic-review')
    .replace(/\bmeta[ -]analysis\b/giu, 'meta-analysis')
    .replace(/\blong[ -]term follow[ -]up\b/giu, 'long-term')
    .replace(/\bneurodevelopmental\b/giu, 'neuro-dev')
    .replace(/\bdevelopmental\b/giu, 'dev')
    .replace(/\binterventions?\b/giu, 'interv')
    .replace(/\bdisorders?\b/giu, 'dis')
    .match(/[\p{L}\p{N}]+(?:[-’'][\p{L}\p{N}]+)*/gu) ?? [])
    .filter(term => term.length > 1 && !/^\d+$/u.test(term) && !stop.has(term.toLowerCase()))
    .map(term => /[A-Z]{2}/u.test(term) && !/^[A-Z][a-z]/u.test(term) ? term : term.toLowerCase());
}

const jpStop = new Set(['する', 'した', 'ある', '行う', '及び', 'および', 'ため', 'こと', '検討', '研究', '対象', '結果', '効果', '影響', '比較', 'について', 'における', '関する', 'これ', 'その', '我々']);
const jpSegmenter = new Intl.Segmenter('ja', { granularity: 'word' });
function japaneseTerms(value) {
  const terms = [];
  const eligible = part => part?.isWordLike && Array.from(part.segment).length > 1 &&
    !jpStop.has(part.segment) && !/^\d+$/u.test(part.segment);
  const parts = [...jpSegmenter.segment(value)];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (!eligible(part)) continue;
    const next = parts[index + 1];
    const combined = part.segment + (next?.segment || '');
    if (eligible(next) && /^[\p{Script=Han}]{4,8}$/u.test(combined)) {
      terms.push(combined);
      index++;
    } else terms.push(part.segment);
  }
  return terms;
}

export function keywordOptions(title, abstract = '', tagged = '') {
  if (!title) return [];
  const segment = isJapanese(title) ? japaneseTerms : englishTerms;
  const lead = segment(title.replace(/\b([A-Z]{2,})\b/gu, ' $1 '));
  const acronyms = [...title.matchAll(/\b(?:ASD|ADHD|ID|DCD|ESDM|PCIT|CBT|RCT|ARFID)\b/gu)].map(match => match[0]);
  const ranked = [];
  for (const term of [...acronyms, ...lead, ...segment(tagged), ...segment(abstract.slice(0, 600))]) {
    if (!ranked.some(existing => key(existing) === key(term))) ranked.push(term);
  }
  const format = term => term.replace('systematic-review', 'systematic review').replace('neuro-dev', 'neuro dev');
  const mainCount = new Set([...acronyms, ...lead, ...segment(tagged)].map(key)).size;
  const proposals = [ranked.slice(0, Math.max(2, Math.min(mainCount, 5)))];
  for (let index = 3; index < Math.min(ranked.length, 10); index++) {
    proposals.push([...ranked.slice(0, 3), ...ranked.slice(index, index + 2)]);
  }
  const results = [];
  for (const group of proposals) {
    const selected = [];
    for (const term of group.map(format)) {
      if (Array.from([...selected, term].join(' ')).length <= 45) selected.push(term);
    }
    const label = selected.join(' ');
    if (selected.length >= 2 && key(label) !== key(title) && !results.includes(label)) results.push(label);
  }
  return results;
}

export function firstAuthor(value, structured = false) {
  const text = compact(value).replace(/^(?:by\s+|著者\s*[:：]\s*)/iu, '');
  if (!text) return {};
  if (/\b(?:consortium|investigators|study group|collaborative group)\b/iu.test(text) || /研究班|研究グループ/u.test(text)) {
    if (!/[,;、]/u.test(text)) return { author: text, surname: text };
  }
  const clean = text.replace(/\b(?:M\.?D\.?|Ph\.?D\.?|Psy\.?D\.?|M\.?P\.?H\.?)\b/gu, '')
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹*†‡]+|(?<=[\p{L}])\d+(?=\b)/gu, '').replace(/,+$/, '').trim();
  const comma = clean.match(/^([\p{L}\p{M}'’. -]+),\s*([\p{L}\p{M}'’. -]+)(?=,|;|$)/u);
  if (structured && comma && (isJapanese(comma[1]) ? !/[a-z]/iu.test(comma[1]) :
    /^(?:(?:de|del|di|da|van|von|der|den|la|le)\s+)*[\p{L}\p{M}'’.\-]+$/iu.test(comma[1]))) {
    return { author: `${comma[1]}, ${comma[2]}`, surname: comma[1] };
  }
  const author = compact(clean.split(/\s*(?:;|、|，|,|\s+&\s+|\s+and\s+)\s*/iu)[0]);
  if (isJapanese(author)) {
    const split = author.match(/^([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+)\s+[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+$/u);
    return { author, surname: split?.[1] ?? '' };
  }
  const parts = author.split(' ');
  if (parts.length < 2 || parts.length > 7 || !/^[\p{L}\p{M}'’.\- ]+$/u.test(author)) return { author };
  if (/^[A-Z]{1,4}\.?$/u.test(parts.at(-1)) || /^(?:Jr\.?|Sr\.?|I{2,3})$/u.test(parts.at(-1))) return { author };
  if (parts.length > 2 && parts.slice(1, -1).some(part => /^[A-Z][a-z]{2,}$/u.test(part)) &&
      !/^(?:De|Del|Van|Von|La|Le|Di|Da|Dos)$/u.test(parts.at(-2))) return { author };
  let surname = parts.pop();
  while (parts.length > 1 && /^(?:de|del|della|da|das|dos|do|di|van|den|der|von|la|le|du|bin|al)$/iu.test(parts.at(-1))) {
    surname = `${parts.pop()} ${surname}`;
  }
  return { author, surname };
}

function topTitle(lines) {
  const section = lines.findIndex(line => /^(?:abstract|summary|抄\s*録|要\s*旨)\b|^(?:抄\s*録|要\s*旨)/iu.test(line.text));
  const early = lines.slice(0, Math.min(section >= 0 ? section : 24, 24));
  const good = line => !/^(?:author manuscript|open access|research article|original article|original research|review article|keywords?|著者|原著|総説|特集|doi|issn|www\.|https?:)|(?:copyright|university|publisher|volume\s+\d|et al\.|\b\d{4};)/iu.test(line.text) &&
    !journalEntry(line.text) && !/^(?:[A-Z]+\s*){1,3}$/u.test(line.text) &&
    (line.text.length > (isJapanese(line.text) ? 9 : 24)) && line.text.length < 260;
  const best = early.filter(good).sort((a, b) => b.size - a.size)[0];
  if (!best || best.size < 12) return '';
  const index = early.indexOf(best);
  const related = item => item && good(item) && Math.abs(item.size - best.size) <= 0.8;
  const group = [best];
  for (let prev = index - 1; prev >= 0 && group.length < 4 && related(early[prev]); prev--) group.unshift(early[prev]);
  for (let next = index + 1; next < early.length && group.length < 4 && related(early[next]); next++) group.push(early[next]);
  return compact(group.map(line => line.text).join(isJapanese(best.text) ? '' : ' '));
}

function label(text, expression) {
  return compact(text.match(new RegExp(`^(?:${expression})[ \\t]*[:：][ \\t]*(.+)$`, 'imu'))?.[1]);
}

function publicationYear(text, structured) {
  const from = input => String(input ?? '').match(/\b(?:18|19|20)\d{2}\b/u)?.[0] ?? '';
  const issue = text.split('\n').slice(0, 24).find(line =>
    !/received|accepted|revised|accessed|copyright|©|受付|受理|早期|advance|published online|first published|epub/iu.test(line) &&
    /(?:\b(?:18|19|20)\d{2}\s*;\s*\d|\b(?:volume|vol\.?|issue)\s+\d.*\b(?:18|19|20)\d{2}\b|\((?:18|19|20)\d{2}\)\s*\d|\d+\s*巻.{0,35}(?:18|19|20)\d{2}\s*年|(?:18|19|20)\d{2}\s*年.{0,30}\d+\s*巻|\d+\s*(?:\(\d+\))?\s*[:：]\s*\d+.{0,18}\((?:18|19|20)\d{2}\))/iu.test(line));
  return from(issue) || from(structured) || from(label(text, 'publication year|published|publication date|発表年|出版年|発行年|発行日')) ||
    from(text.match(/^(?:published online|first published|online publication date|早期公開日|公開日)\b.{0,40}\b((?:18|19|20)\d{2})\b/imu)?.[1]) ||
    from(label(text, '早期公開日|公開日'));
}

export function extractPaper({ lines = [], metadata = {}, metadataTitle, info, ocr = false }) {
  const text = lines.map(line => line.text).join('\n');
  const front = text.split(/\n(?:references|bibliography|文献|引用文献)\s*(?:\n|$)/iu)[0];
  const head = front.split(/\n(?:abstract\b|summary\b|抄\s*録|要\s*旨)/iu)[0].slice(0, 5000);
  const metaTitle = compact(metadataTitle || metadata['dc:title'] || info?.Title);
  const goodMeta = metaTitle && metaTitle.length > (isJapanese(metaTitle) ? 5 : 12) &&
    !/\.pdf$|^(?:microsoft|adobe|untitled|full text|\d+_|untitled)/iu.test(metaTitle);
  const visibleTitle = topTitle(lines);
  const title = label(head, 'article title|title|論文題名|題名|標題') || visibleTitle || (goodMeta ? metaTitle : '');
  const firstLabeled = label(head, 'first author|筆頭著者');
  const labeled = firstLabeled || label(head, 'authors?|著者');
  const creators = metadata['dc:creator'];
  const creator = labeled || (Array.isArray(creators) ? creators[0] : creators) || info?.Author;
  const titleAt = head.split('\n').findIndex(line => title && key(title).startsWith(key(line)) && key(line).length > 9);
  const below = titleAt >= 0 ? head.split('\n').slice(titleAt + 1, titleAt + 7) : [];
  const authorLine = below.find(line => /^(?:[\p{Lu}][\p{L}\p{M}'’.\-]+\s+){1,5}[\p{Lu}][\p{L}\p{M}'’.\-]+(?:\d|[⁰¹²³⁴⁵⁶⁷⁸⁹]|[,;*†])/u.test(line) ||
    /^[\p{Script=Han}]{1,5}\s+[\p{Script=Han}]{1,5}(?:[1-9⁰¹²³⁴⁵⁶⁷⁸⁹、，,]|\s{2,})/u.test(line));
  const person = firstAuthor(creator || authorLine, Boolean(firstLabeled || (!labeled && creator)));
  const explicitJournal = label(head, 'journal(?: title)?|publication name|掲載誌(?:名)?|雑誌名|誌名') || compact(metadata['prism:publicationname']);
  const lineJournal = head.split('\n').map(line => compact(line.split(/\s*\((?:18|19|20)\d{2}\)|\s+(?:18|19|20)\d{2}\s*[;:]|\s+Vol\.?\s|\s+\d+\s*巻/iu)[0]))
    .find(line => journalEntry(line) && (key(line) !== key(title)));
  const inferredJournal = head.split('\n').find(line => /^(?:[\p{L}& -]+(?:Journal|Psychiatry|Psychology|Medicine|Pediatrics|Science|Research)|Journal of [\p{L}& -]+)\s+(?:\((?:18|19|20)\d{2}\)|(?:18|19|20)\d{2}\s*[;:])/iu.test(line))
    ?.split(/\s+\(?(?:18|19|20)\d{2}/u)[0];
  const official = explicitJournal || lineJournal || inferredJournal || '';
  const matched = journalEntry(official);
  const year = publicationYear(front, metadata['prism:publicationdate'] || metadata['prism:coverdate']);
  const nearTop = front.split('\n').slice(0, 32).join('\n');
  const doi = normalizeDoi(metadata['prism:doi'] || nearTop.match(/\b(10\.\d{4,9}\/[\p{L}\d._;()/:+%\-]+)/iu)?.[1]);
  const pmid = nearTop.match(/\bPMID\s*:?\s*(\d{1,10})\b/iu)?.[1];
  const abstract = front.match(/\n(?:abstract|summary|抄\s*録|要\s*旨)[\s:：]+([\s\S]{1,2000}?)(?=\n(?:keywords?|introduction|キーワード|緒言|はじめに)\b|$)/iu)?.[1] || '';
  const tagged = label(front, 'key ?words?|キーワード');
  const alternatives = keywordOptions(title, abstract, tagged);
  const data = { title, keywords: alternatives[0] || '', author: person.author || '', surname: person.surname || '',
    journal: matched?.[0] || compact(official), abbreviation: matched?.[1] || '', year, identifier: doi || (pmid ? `PMID:${pmid}` : '') };
  return { data, alternatives, abstract, tagged, evidence: front.slice(0, 5500), ocr,
    source: ocr ? 'PDFのOCR結果' : 'PDFの冒頭ページ・埋め込み書誌情報' };
}

const safe = value => compact(value).replace(/[\\/:*?"<>|@＠\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/gu, ' ')
  .replace(/\s+/gu, ' ').replace(/^[ .]+|[ .]+$/gu, '');

export function missingFields(data) {
  return required.filter(field => field === 'year' ? !yearPattern.test(compact(data.year)) : !safe(data[field]));
}

export function filename(data, suffix = '') {
  const year = compact(data.year);
  if (!yearPattern.test(year)) return '';
  const surname = safe(data.surname);
  const abbreviation = safe(data.abbreviation);
  const keywords = safe(data.keywords);
  if (!surname || !abbreviation || !keywords) return '';
  const ending = `＠${surname} ${abbreviation} ${year}${suffix}.pdf`;
  const limit = Math.min(45, 120 - ending.length);
  if (limit < 1) return '';
  let first = keywords.slice(0, limit);
  if (/[\uD800-\uDBFF]$/u.test(first)) first = first.slice(0, -1);
  let shortened = first;
  if (first.length < keywords.length && keywords[first.length] !== ' ' && first.lastIndexOf(' ') >= 10) {
    shortened = first.slice(0, first.lastIndexOf(' '));
  }
  return `${safe(shortened)}${ending}`;
}

const windowsKey = value => value.normalize('NFKC').toLocaleLowerCase('en');
function suffix(index) {
  return index < 26 ? String.fromCharCode(97 + index) : suffix(Math.floor(index / 26) - 1) + suffix(index % 26);
}

export function assignNames(rows) {
  const base = rows.map(row => filename(row.data));
  const proposed = [...base];
  const taken = new Set(base.filter(Boolean).map(windowsKey));
  const originalGroups = Map.groupBy(rows.map((_, index) => index).filter(index => base[index]), index => windowsKey(base[index]));
  for (const group of originalGroups.values()) {
    if (group.length < 2) continue;
    const firstTitle = key(rows[group[0]].data.title);
    for (const index of group.slice(1)) {
      const row = rows[index];
      if (row.keywordsEdited || !firstTitle || !key(row.data.title) || firstTitle === key(row.data.title)) continue;
      const replacement = row.alternatives.map(keywords => filename({ ...row.data, keywords })).find(name => name && !taken.has(windowsKey(name)));
      if (replacement) {
        proposed[index] = replacement;
        taken.add(windowsKey(replacement));
      }
    }
  }
  const finalGroups = Map.groupBy(rows.map((_, index) => index).filter(index => proposed[index]), index => windowsKey(proposed[index]));
  for (const group of finalGroups.values()) {
    if (group.length < 2) continue;
    let next = 0;
    for (const index of group) {
      let name;
      do { name = filename(rows[index].data, suffix(next++)); } while (name && taken.has(windowsKey(name)));
      proposed[index] = name;
      if (name) taken.add(windowsKey(name));
    }
  }
  return proposed;
}
