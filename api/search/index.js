const COLORS = ['#3182f6', '#f04452', '#6b7684', '#0fa573', '#8b5cf6', '#e67700'];

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'GET, OPTIONS'
    }
  });
}

function clean(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function fold(value) {
  return clean(value).replace(/\s+/g, '').toLowerCase();
}

function httpUrl(value) {
  const url = String(value || '').trim();
  return /^https?:\/\//i.test(url) ? url : '';
}

function pageLabel(value) {
  const raw = clean(value);
  if (!raw) return '';
  const nums = raw.match(/\d{1,4}/g);
  if (!nums) return '';
  const pages = nums.map(Number).filter((n) => n > 0 && n < 10000);
  if (!pages.length) return '';
  const n = pages[pages.length - 1];
  if (n < 8 && /책|권|\bvol\b/i.test(raw) && !/쪽|페이지|page|\bp\b/i.test(raw)) return '';
  return n + '쪽';
}

function coreTitle(value) {
  const cut = String(value || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/（[^）]*）/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[：:].*/, ' ')
    .replace(/\s+\/\s+.*/, ' ');
  return fold(cut);
}

function scoreDoc(title, isbn, doc) {
  let score = 0;
  const code = digits(isbn);
  if (code && digits(doc.EA_ISBN) === code) score += 100;
  const a = coreTitle(title);
  const b = coreTitle(doc.TITLE);
  if (a && b && a === b) score += 80;
  else if (a && b && a.length >= 2 && b.length >= 2 && (a.startsWith(b) || b.startsWith(a))) score += 50;
  else if (a && b && Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a))) score += 30;
  return score;
}

function bestDoc(title, isbn, docs, minScore, minText) {
  const ranked = (docs || [])
    .map((doc) => ({ doc, score: scoreDoc(title, isbn, doc), text: textSize(doc) }))
    .filter((item) => item.score >= minScore && item.text >= minText);
  ranked.sort((a, b) => b.score - a.score || b.text - a.text);
  return ranked.length ? ranked[0].doc : null;
}

function pageFrom(title, isbn, docs) {
  const ranked = (docs || [])
    .map((doc) => ({ doc, score: scoreDoc(title, isbn, doc), label: pageLabel(doc.PAGE) }))
    .filter((item) => item.label && item.score > 0);
  ranked.sort((a, b) => b.score - a.score || textSize(b.doc) - textSize(a.doc));
  return ranked.length ? ranked[0].label : '';
}

function rankBook(item) {
  let score = 0;
  if (item.img && item.img.includes('cover.nl.go.kr')) score += 4;
  else if (item.img) score += 2;
  if (item.n) score += 2;
  if (item.d && item.d.length > 40) score += 1;
  return score;
}

function queryScore(q, title) {
  const query = fold(q);
  const name = coreTitle(title);
  if (!query || !name) return 0;
  if (name === query) return 100;
  if (name.startsWith(query)) return 80;
  if (query.startsWith(name) && name.length >= 2) return 70;
  if (name.includes(query)) return 60;
  if (query.includes(name) && name.length >= 2) return 50;
  return 10;
}

async function holdings(q, target) {
  const api = new URL('https://www.nl.go.kr/NL/search/openApi/search.do');
  api.searchParams.set('key', process.env.NL_KEY);
  api.searchParams.set('apiType', 'json');
  api.searchParams.set('srchTarget', target || 'total');
  api.searchParams.set('kwd', q);
  api.searchParams.set('pageNum', '1');
  api.searchParams.set('pageSize', '20');
  api.searchParams.set('category', '도서');
  const data = await fetch(api).then((res) => res.json());
  const list = Array.isArray(data.result) ? data.result : data.result ? [data.result] : [];
  return list;
}

function paragraphs(value) {
  const lines = clean(value).split(/\n+/).map((line) => line.replace(/\s+/g, ' ').trim()).filter((line) => line.length > 1);
  const out = [];
  for (const line of lines) {
    if (line.length <= 220) {
      out.push(line);
      continue;
    }
    const bits = line.split(/(?<=다\.|[.!?。])\s+/).map((bit) => bit.trim()).filter(Boolean);
    if (bits.length < 2) out.push(line);
    else out.push(...bits);
  }
  return out;
}

function toPages(doc) {
  const paras = [...paragraphs(doc.BOOK_INTRODUCTION), ...paragraphs(doc.BOOK_SUMMARY)];
  const toc = paragraphs(doc.BOOK_TB_CNT);
  if (toc.length) paras.push('목차', ...toc);
  const pages = [];
  let current = [];
  let size = 0;
  for (const para of paras) {
    if (current.length && (current.length >= 3 || size > 320)) {
      pages.push(current);
      current = [];
      size = 0;
    }
    current.push(para);
    size += para.length;
  }
  if (current.length) pages.push(current);
  return pages;
}

function digits(value) {
  return String(value || '').replace(/[^0-9Xx]/g, '').slice(0, 13);
}

function textSize(doc) {
  if (!doc) return 0;
  return clean(doc.BOOK_INTRODUCTION).length + clean(doc.BOOK_SUMMARY).length + clean(doc.BOOK_TB_CNT).length;
}

function coverUrl(value) {
  const raw = String(value || '').trim();
  if (!raw || raw === '이용불가') return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  return 'https://cover.nl.go.kr/' + raw.replace(/^\/+/, '');
}

async function seojiDocs(title) {
  const api = new URL('https://www.nl.go.kr/seoji/SearchApi.do');
  api.searchParams.set('cert_key', process.env.NL_KEY);
  api.searchParams.set('result_style', 'json');
  api.searchParams.set('page_no', '1');
  api.searchParams.set('page_size', '20');
  api.searchParams.set('title', title);
  const response = await fetch(api);
  const data = await response.json();
  const docs = data.docs || [];
  return Array.isArray(docs) ? docs : docs ? [docs] : [];
}

function book(item) {
  const raw = String(item.controlNo || item.id || '').replace(/[^\w]/g, '').slice(0, 24);
  if (!raw) return null;
  const id = 'n' + raw;
  const title = clean(item.titleInfo).replace(/\s+/g, ' ').slice(0, 80);
  if (!title) return null;
  const author = clean(item.authorInfo).replace(/\s+/g, ' ').slice(0, 80);
  const publisher = clean(item.pubInfo).replace(/\s+/g, ' ').slice(0, 80);
  const callNo = clean(item.callNo).replace(/\s+/g, ' ').slice(0, 40);
  const bits = [];
  if (publisher && publisher !== title) bits.push(publisher);
  if (callNo) bits.push(callNo);
  const color = COLORS[[...id].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % COLORS.length];
  return {
    id,
    t: title,
    a: author,
    y: String(item.pubYearInfo || '').replace(/\D/g, '').slice(0, 4),
    g: clean(item.kdcName1s).replace(/\s+/g, ' ') || '도서',
    n: '',
    d: (bits.join(' · ') || '국립중앙도서관 소장 도서예요.').slice(0, 160),
    c: color,
    img: coverUrl(item.imageUrl),
    isbn: digits(item.isbn)
  };
}

function applyDoc(item, doc, docs) {
  const img = doc ? httpUrl(doc.TITLE_URL) : '';
  const pages = pageFrom(item.t, item.isbn, docs) || (doc ? pageLabel(doc.PAGE) : '');
  if (!item.img && img) item.img = img;
  if (pages) item.n = pages;
  if (doc) {
    const intro = clean(doc.BOOK_SUMMARY || doc.BOOK_INTRODUCTION).replace(/\s+/g, ' ');
    if (intro) item.d = intro.slice(0, 160);
  }
  return item;
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return json(null, 204);
    const url = new URL(request.url);
    const key = process.env.NL_KEY;
    if (!key) return json({ books: [], error: 'missing' }, 500);
    const title = (url.searchParams.get('t') || '').trim().slice(0, 80);
    if (url.searchParams.get('body') === '1') {
      if (title.length < 1) return json({ pages: [] });
      try {
        const docs = await seojiDocs(title);
        const isbn = url.searchParams.get('isbn') || '';
        const doc = bestDoc(title, isbn, docs, 50, 40);
        if (!doc) return json({ pages: [], intro: false });
        const pages = toPages(doc);
        if (!pages.length) return json({ pages: [], intro: false });
        return json({ img: httpUrl(doc.TITLE_URL), n: pageFrom(title, isbn, docs) || pageLabel(doc.PAGE), intro: true, pages });
      } catch (error) {
        return json({ pages: [], error: 'lookup' }, 502);
      }
    }
    const q = (url.searchParams.get('q') || '').trim().slice(0, 40);
    if (q.length < 2) return json({ books: [] });
    try {
      const [titleHits, wideHits, docs] = await Promise.all([
        holdings(q, 'title').catch(() => []),
        holdings(q, 'total').catch(() => []),
        seojiDocs(q).catch(() => [])
      ]);
      const list = [...titleHits, ...wideHits];
      const seen = new Set();
      const groups = [];
      const index = new Map();
      for (const item of list) {
        const next = book(item);
        if (!next || seen.has(next.id)) continue;
        seen.add(next.id);
        const doc = bestDoc(next.t, next.isbn, docs, 80, 0);
        applyDoc(next, doc, docs);
        const key = coreTitle(next.t) || next.id;
        let group = index.get(key);
        if (!group) {
          group = [];
          group.order = groups.length;
          index.set(key, group);
          groups.push(group);
        }
        group.push(next);
        group.score = Math.max(group.score || 0, queryScore(q, next.t));
      }
      for (const doc of docs) {
        const title = clean(doc.TITLE).replace(/\s+/g, ' ').slice(0, 80);
        if (!title || queryScore(q, title) < 60) continue;
        const isbn = digits(doc.EA_ISBN);
        if (!isbn) continue;
        const key = coreTitle(title) || title;
        const id = ('i' + isbn).slice(0, 25);
        if (seen.has(id)) continue;
        seen.add(id);
        const item = {
          id,
          t: title,
          a: clean(doc.AUTHOR).replace(/\s+/g, ' ').slice(0, 80),
          y: String(doc.PUBLISH_PREDATE || '').replace(/\D/g, '').slice(0, 4),
          g: '도서',
          n: pageLabel(doc.PAGE),
          d: (clean(doc.BOOK_SUMMARY || doc.BOOK_INTRODUCTION).replace(/\s+/g, ' ') || '국립중앙도서관 서지 정보예요.').slice(0, 160),
          c: COLORS[[...id].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % COLORS.length],
          img: httpUrl(doc.TITLE_URL),
          isbn
        };
        let group = index.get(key);
        if (!group) {
          group = [];
          group.order = groups.length;
          index.set(key, group);
          groups.push(group);
        }
        group.push(item);
        group.score = Math.max(group.score || 0, queryScore(q, title));
      }
      const strong = groups.some((group) => group.score >= 60);
      const ranked = (strong ? groups.filter((group) => group.score >= 60) : groups);
      ranked.sort((a, b) => b.score - a.score || a.order - b.order);
      const books = [];
      for (const group of ranked) {
        group.sort((a, b) => rankBook(b) - rankBook(a) || String(b.y).localeCompare(String(a.y)));
        const picked = [];
        for (const item of group) {
          if (picked.length >= 2) break;
          if (picked.some((prev) => prev.y && prev.y === item.y)) continue;
          picked.push(item);
        }
        books.push(...picked);
        if (books.length >= 12) break;
      }
      return json({ books: books.slice(0, 12) });
    } catch (error) {
      return json({ books: [], error: 'lookup' }, 502);
    }
  }
};
