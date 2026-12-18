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
  return String(value || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
}

function book(item) {
  const raw = String(item.controlNo || item.id || '').replace(/[^\w]/g, '').slice(0, 24);
  if (!raw) return null;
  const id = 'n' + raw;
  const title = clean(item.titleInfo).slice(0, 80);
  if (!title) return null;
  const author = clean(item.authorInfo).slice(0, 80);
  const publisher = clean(item.pubInfo).slice(0, 80);
  const callNo = clean(item.callNo).slice(0, 40);
  const bits = [];
  if (publisher && publisher !== title) bits.push(publisher);
  if (callNo) bits.push(callNo);
  const color = COLORS[[...id].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % COLORS.length];
  return {
    id,
    t: title,
    a: author,
    y: String(item.pubYearInfo || '').replace(/\D/g, '').slice(0, 4),
    g: clean(item.kdcName1s) || '도서',
    n: '',
    d: (bits.join(' · ') || '국립중앙도서관 소장 도서예요.').slice(0, 160),
    c: color
  };
}

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return json(null, 204);
    const q = (new URL(request.url).searchParams.get('q') || '').trim().slice(0, 40);
    if (q.length < 2) return json({ books: [] });
    const key = process.env.NL_KEY;
    if (!key) return json({ books: [], error: 'missing' }, 500);
    const api = new URL('https://www.nl.go.kr/NL/search/openApi/search.do');
    api.searchParams.set('key', key);
    api.searchParams.set('apiType', 'json');
    api.searchParams.set('srchTarget', 'total');
    api.searchParams.set('kwd', q);
    api.searchParams.set('pageNum', '1');
    api.searchParams.set('pageSize', '8');
    api.searchParams.set('category', '도서');
    try {
      const response = await fetch(api);
      const data = await response.json();
      const list = Array.isArray(data.result) ? data.result : data.result ? [data.result] : [];
      const seen = new Set();
      const books = [];
      for (const item of list) {
        const next = book(item);
        if (!next || seen.has(next.id)) continue;
        seen.add(next.id);
        books.push(next);
      }
      return json({ books });
    } catch (error) {
      return json({ books: [], error: 'lookup' }, 502);
    }
  }
};
