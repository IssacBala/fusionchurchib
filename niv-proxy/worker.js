// Proxies NIV chapter requests to api.bible, keeping the API key server-side
// (api.bible's own docs say not to put the key in client-side JS) and caching
// each chapter for 30 days in KV — satisfies api.bible's "refresh cached
// content at least every 30 days" rule and keeps us well under the 5,000
// calls/month Starter-plan limit.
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
    const book = (url.searchParams.get('book') || '').toUpperCase();
    const chapter = url.searchParams.get('chapter') || '';
    if (!/^[A-Z1-3]{2,4}$/.test(book) || !/^\d{1,3}$/.test(chapter)) {
      return json({ error: 'invalid book/chapter' }, 400, corsHeaders);
    }

    const chapterId = `${book}.${chapter}`;
    const cacheKey = `niv:${chapterId}`;

    const cached = await env.NIV_CACHE.get(cacheKey, 'json');
    if (cached) return json(cached, 200, corsHeaders);

    const apiRes = await fetch(
      `https://rest.api.bible/v1/bibles/${env.NIV_BIBLE_ID}/chapters/${chapterId}?content-type=text&include-verse-numbers=true`,
      { headers: { 'api-key': env.API_BIBLE_KEY } }
    );
    if (!apiRes.ok) {
      return json({ error: 'upstream error', status: apiRes.status }, apiRes.status, corsHeaders);
    }
    const apiJson = await apiRes.json();
    const out = {
      content: apiJson.data.content,
      copyright: apiJson.data.copyright,
      fumsToken: apiJson.meta?.fumsToken ?? apiJson.meta?.fums ?? null,
    };
    await env.NIV_CACHE.put(cacheKey, JSON.stringify(out), { expirationTtl: 60 * 60 * 24 * 30 });
    return json(out, 200, corsHeaders);
  },
};

function json(obj, status, extraHeaders) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
  });
}
