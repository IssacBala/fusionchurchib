// Proxies chapter requests (NIV, NKJV, NLT) to api.bible, keeping the API key
// server-side (api.bible's own docs say not to put the key in client-side JS)
// and caching each chapter for 30 days in KV — satisfies api.bible's "refresh
// cached content at least every 30 days" rule and keeps us well under the
// 5,000 calls/month Starter-plan limit, shared across all three versions.
//
// These ids aren't secret (they're public identifiers from api.bible's own
// /bibles listing), so they live here rather than as another wrangler.toml var.
const BIBLE_IDS = {
  NIV: '78a9f6124f344018-01',
  NKJV: '63097d2a0a2f7db3-01',
  NLT: 'd6e14a625393b4da-01',
};

// Only the real 66 books/chapter-counts are accepted (not just shape-valid
// input) so the total number of distinct upstream calls this Worker can ever
// make per version is bounded at ~1,189 (the real number of Bible chapters)
// even if someone scripts requests directly against this public URL -
// otherwise anyone who found it could script a request per (book,
// nonsense-chapter) pair and exhaust the account's monthly api.bible quota.
const CHAPTER_COUNTS = {
  GEN:50, EXO:40, LEV:27, NUM:36, DEU:34, JOS:24, JDG:21, RUT:4, '1SA':31, '2SA':24,
  '1KI':22, '2KI':25, '1CH':29, '2CH':36, EZR:10, NEH:13, EST:10, JOB:42, PSA:150, PRO:31,
  ECC:12, SNG:8, ISA:66, JER:52, LAM:5, EZK:48, DAN:12, HOS:14, JOL:3, AMO:9,
  OBA:1, JON:4, MIC:7, NAM:3, HAB:3, ZEP:3, HAG:2, ZEC:14, MAL:4,
  MAT:28, MRK:16, LUK:24, JHN:21, ACT:28, ROM:16, '1CO':16, '2CO':13, GAL:6, EPH:6,
  PHP:4, COL:4, '1TH':5, '2TH':3, '1TI':6, '2TI':4, TIT:3, PHM:1, HEB:13, JAS:5,
  '1PE':5, '2PE':3, '1JN':5, '2JN':1, '3JN':1, JUD:1, REV:22,
};

// Dedupes concurrent requests for the same not-yet-cached chapter landing on
// this isolate (e.g. a room of students all opening the same link at once),
// so they share one upstream call instead of one each.
const inflight = new Map();

export default {
  async fetch(request, env) {
    const corsHeaders = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

    const url = new URL(request.url);
    const version = (url.searchParams.get('version') || '').toUpperCase();
    const bibleId = BIBLE_IDS[version];
    const book = (url.searchParams.get('book') || '').toUpperCase();
    const chapter = parseInt(url.searchParams.get('chapter') || '', 10);
    const maxChapter = CHAPTER_COUNTS[book];
    if (!bibleId || !maxChapter || !Number.isInteger(chapter) || chapter < 1 || chapter > maxChapter) {
      return json({ error: 'invalid version/book/chapter' }, 400, corsHeaders);
    }

    const chapterId = `${book}.${chapter}`;
    const cacheKey = `${version}:${chapterId}`;

    const cached = await env.NIV_CACHE.get(cacheKey, 'json');
    if (cached) return json(cached, 200, corsHeaders);

    if (!inflight.has(cacheKey)) {
      inflight.set(
        cacheKey,
        fetchAndCache(bibleId, chapterId, cacheKey, env).finally(() => inflight.delete(cacheKey))
      );
    }
    try {
      const out = await inflight.get(cacheKey);
      return json(out, 200, corsHeaders);
    } catch (e) {
      return json({ error: 'upstream error', status: e.status || 502 }, e.status || 502, corsHeaders);
    }
  },
};

async function fetchAndCache(bibleId, chapterId, cacheKey, env) {
  const apiRes = await fetch(
    `https://rest.api.bible/v1/bibles/${bibleId}/chapters/${chapterId}?content-type=text&include-verse-numbers=true`,
    { headers: { 'api-key': env.API_BIBLE_KEY } }
  );
  if (!apiRes.ok) {
    const err = new Error('upstream error');
    err.status = apiRes.status;
    throw err;
  }
  const apiJson = await apiRes.json();
  const out = {
    content: apiJson.data.content,
    copyright: apiJson.data.copyright,
    verseCount: apiJson.data.verseCount,
    fumsToken: apiJson.meta?.fumsToken ?? apiJson.meta?.fums ?? null,
  };
  await env.NIV_CACHE.put(cacheKey, JSON.stringify(out), { expirationTtl: 60 * 60 * 24 * 30 });
  return out;
}

function json(obj, status, extraHeaders) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}
