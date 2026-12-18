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

function pageFrom(title, isbn, docs) {
  const list = docs || [];
  const code = digits(isbn);
  if (code) {
    const exact = list.find((doc) => digits(doc.EA_ISBN) === code && pageLabel(doc.PAGE));
    if (exact) return pageLabel(exact.PAGE);
  }
  const key = fold(title);
  const same = list.filter((doc) => fold(doc.TITLE) === key && pageLabel(doc.PAGE));
  same.sort((a, b) => textSize(b) - textSize(a));
  return same.length ? pageLabel(same[0].PAGE) : '';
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

function docFor(title, isbn, docs) {
  const code = digits(isbn);
  if (code) {
    const exact = (docs || []).find((doc) => digits(doc.EA_ISBN) === code && textSize(doc) >= 80);
    if (exact) return exact;
  }
  const key = fold(title);
  const hits = (docs || []).filter((doc) => fold(doc.TITLE) === key && textSize(doc) >= 80);
  hits.sort((a, b) => textSize(b) - textSize(a));
  return hits[0] || null;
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
  if (!doc) return item;
  const img = httpUrl(doc.TITLE_URL);
  const pages = pageFrom(item.t, item.isbn, docs) || pageLabel(doc.PAGE);
  if (!item.img && img) item.img = img;
  if (pages) item.n = pages;
  const intro = clean(doc.BOOK_SUMMARY || doc.BOOK_INTRODUCTION).replace(/\s+/g, ' ');
  if (intro) item.d = intro.slice(0, 160);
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
        const doc = docFor(title, url.searchParams.get('isbn') || '', docs);
        if (!doc) return json({ pages: [] });
        return json({ img: httpUrl(doc.TITLE_URL), n: pageFrom(title, url.searchParams.get('isbn') || '', docs) || pageLabel(doc.PAGE), pages: toPages(doc) });
      } catch (error) {
        return json({ pages: [], error: 'lookup' }, 502);
      }
    }
    const q = (url.searchParams.get('q') || '').trim().slice(0, 40);
    if (q.length < 2) return json({ books: [] });
    const api = new URL('https://www.nl.go.kr/NL/search/openApi/search.do');
    api.searchParams.set('key', key);
    api.searchParams.set('apiType', 'json');
    api.searchParams.set('srchTarget', 'total');
    api.searchParams.set('kwd', q);
    api.searchParams.set('pageNum', '1');
    api.searchParams.set('pageSize', '20');
    api.searchParams.set('category', '도서');
    try {
      const [response, docs] = await Promise.all([
        fetch(api).then((res) => res.json()),
        seojiDocs(q).catch(() => [])
      ]);
      const list = Array.isArray(response.result) ? response.result : response.result ? [response.result] : [];
      const seen = new Set();
      const books = [];
      for (const item of list) {
        const next = book(item);
        if (!next || seen.has(next.id)) continue;
        const doc = docFor(next.t, next.isbn, docs);
        const pages = doc ? toPages(doc) : [];
        if (!pages.length) continue;
        seen.add(next.id);
        books.push(applyDoc(next, doc, docs));
        if (books.length >= 12) break;
      }
      return json({ books });
    } catch (error) {
      return json({ books: [], error: 'lookup' }, 502);
    }
  }
};
