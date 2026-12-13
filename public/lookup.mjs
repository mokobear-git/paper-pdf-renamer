import { compact, isJapanese, journalEntry, key, normalizeDoi } from './paper.mjs';
import { api } from './read-pdf.mjs';

const xml = value => new DOMParser().parseFromString(value, 'application/xml');
const read = (node, selector) => compact(node?.querySelector(selector)?.textContent);
const yearOf = value => String(value ?? '').match(/\b(?:18|19|20)\d{2}\b/u)?.[0] || '';
const displayed = value => compact(value ? xml(`<text>${value}</text>`).querySelector('text')?.textContent ||
  value.replace(/<[^>]+>/gu, '') : '');

export function parsePubmed(value, identifier, title) {
  if (!value) return null;
  const doi = /^10\./u.test(identifier) ? identifier.toLowerCase() : '';
  const pmid = identifier.match(/^(?:PMID\s*:\s*)?(\d{1,10})$/iu)?.[1];
  const matches = [...xml(value).querySelectorAll('PubmedArticle')].filter(article => {
    if (pmid) return read(article, 'MedlineCitation > PMID') === pmid;
    if (doi) return [...article.querySelectorAll('PubmedData > ArticleIdList > ArticleId[IdType="doi"], Article > ELocationID[EIdType="doi"]')]
      .some(id => normalizeDoi(id.textContent).toLowerCase() === doi);
    return [read(article, 'Article > ArticleTitle'), read(article, 'Article > VernacularTitle')].some(value => value && key(value) === key(title));
  });
  if (matches.length !== 1) return null;
  const article = matches[0];
  const pmidFound = read(article, 'MedlineCitation > PMID');
  const vernacular = read(article, 'Article > VernacularTitle');
  const japanese = read(article, 'Article > Language') === 'jpn' || isJapanese(title);
  const exactTitle = japanese && isJapanese(vernacular) ? vernacular : read(article, 'Article > ArticleTitle').replace(/^\[|\]\.?$/gu, '');
  const first = article.querySelector('Article > AuthorList > Author');
  const surname = read(first, 'LastName') || read(first, 'CollectiveName');
  const author = compact(`${read(first, 'ForeName')} ${surname}`);
  const journal = read(article, 'Article > Journal > Title');
  const year = yearOf(read(article, 'JournalIssue > PubDate > Year') || read(article, 'JournalIssue > PubDate > MedlineDate')) ||
    yearOf(read(article, 'Article > ArticleDate > Year'));
  return { data: { title: exactTitle, author, surname, journal,
    abbreviation: isJapanese(journal) ? journalEntry(journal)?.[1] : read(article, 'MedlineJournalInfo > MedlineTA'), year },
  abstract: [...article.querySelectorAll('Article > Abstract > AbstractText')].map(node => node.textContent).join(' '),
  label: 'PubMed', url: `https://pubmed.ncbi.nlm.nih.gov/${pmidFound}/`,
  issn: read(article, 'Article > Journal > ISSN') };
}

export function parseNlm(value, search) {
  if (!value) return null;
  const query = key(search);
  const result = [...xml(value).querySelectorAll('NLMCatalogRecord, NlmCatalogRecord')].flatMap(record => {
    const title = read(record, 'TitleMain > Title, TitleMain > TitleName') || read(record, 'TitleMain');
    const mainTitle = title.split(/\s+:\s+/u)[0];
    const abbreviation = read(record, 'MedlineTA, TitleAbbreviation');
    const id = read(record, 'NlmUniqueID, NlmUniqueId');
    const issns = [...record.children].filter(node => /^(?:ISSN|ISSNLinking)$/u.test(node.localName)).map(node => key(node.textContent));
    const matchedMain = key(mainTitle) === query;
    if (!abbreviation || !(matchedMain || key(title) === query || key(abbreviation) === query || issns.includes(query))) return [];
    return [{ data: { journal: (matchedMain ? mainTitle : title) || search, abbreviation }, label: 'NLM Catalog',
      url: `https://www.ncbi.nlm.nih.gov/nlmcatalog/${encodeURIComponent(id)}` }];
  });
  return result.length === 1 ? result[0] : null;
}

async function catalog(mode, value) {
  if (!value) return null;
  const response = await api('catalog', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode, value }) });
  return response.result;
}

export async function checkBibliography(data) {
  const identifier = normalizeDoi(data.identifier);
  const doi = /^10\.\d{4,9}\/\S+$/u.test(identifier) ? identifier : '';
  const pmid = /^(?:PMID\s*:\s*)?\d{1,10}$/iu.test(identifier);
  if (identifier && !doi && !pmid) throw new Error('DOIまたはPMIDの形式を確認してください。');
  const title = compact(data.title).slice(0, 240);
  const journal = compact(data.journal).slice(0, 240);
  if (!identifier && !journal && !title) throw new Error('DOI、PMID、論文題名、雑誌名のいずれかを入力してください。');

  const issues = [];
  async function tryCatalog(mode, value) {
    try { return await catalog(mode, value); } catch (error) { issues.push(error.message); return null; }
  }

  let article;
  if (identifier || title) {
    article = parsePubmed(await tryCatalog(identifier ? 'pubmed' : 'pubmed-title', identifier || title), identifier, title);
  }
  if (!article && doi) {
    const record = await tryCatalog('crossref', doi);
    if (record) {
      const original = record.originalTitle?.find(isJapanese);
      const surname = compact(record.author?.family || record.author?.name);
      const fullJournal = displayed(record.journal?.[0]);
      const match = journalEntry(journal) || journalEntry(fullJournal);
      article = { data: { title: displayed(original || record.title?.[0]),
        author: compact(`${record.author?.given || ''} ${surname}`), surname,
        journal: match?.[0] || fullJournal, abbreviation: match?.[1] || '', year: yearOf(record.year) },
      label: 'Crossref', url: `https://doi.org/${encodeURI(doi)}`, issn: record.issn?.[0] };
    }
  }

  const journalName = article?.data.journal || journal;
  const known = journalEntry(journalName);
  const japaneseJournal = isJapanese(journalName) || isJapanese(journal);
  if (article && japaneseJournal) article.data.abbreviation = known && isJapanese(known[0]) ? known[1] : '';
  let nlm;
  if (journalName && !japaneseJournal && !article?.data.abbreviation) {
    const search = article?.issn || journalName;
    nlm = parseNlm(await tryCatalog('nlm', search), search);
  }
  if (!article && !nlm && issues.length) throw new Error(issues[0]);
  if (!article && !nlm) return null;
  return { data: { ...article?.data, ...nlm?.data }, abstract: article?.abstract || '',
    sources: [article, nlm].filter(Boolean), partial: Boolean(issues.length) };
}
