'use strict';
// The one Gemini call the admin page makes itself ("Ask my memory"). One try per model with a short timeout, because a
// web request cannot wait for the retries the daily scripts use (scripts/gemini.mjs). The key comes from GEMINI_API_KEY (a
// Production-only Vercel variable), is sent in a header, and is never logged. Reply bodies are never logged either.
const BASE = () => process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com';
const TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 12000);
class GeminiFail extends Error { constructor(m, auth) { super(m); this.auth = !!auth; } }

async function once(model, body, method = 'generateContent', ms = TIMEOUT_MS) {
  let r;
  try {
    r = await fetch(`${BASE()}/v1beta/models/${model}:${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, signal: AbortSignal.timeout(ms), body: JSON.stringify(body) });
  } catch (e) { throw new GeminiFail(e.name === 'TimeoutError' ? 'timeout' : 'network error'); }
  if (!r.ok) throw new GeminiFail(`HTTP ${r.status}`, r.status === 401 || r.status === 403);
  try { return await r.json(); } catch { throw new GeminiFail('bad reply'); }
}

// -> the reply parsed as JSON, from the first model that gives a usable one; throws GeminiFail otherwise
async function askJson({ models, prompt, schema, parse }) {
  const body = { contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', responseSchema: schema } };
  let last;
  for (const m of models) {
    try {
      const j = await once(m, body);
      let o; try { o = JSON.parse(j.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || ''); } catch { throw new GeminiFail('reply was not JSON'); }
      return parse(o);
    } catch (e) { if (!(e instanceof GeminiFail)) throw e; last = e; if (e.auth) break; }
  }
  throw last;
}
// -> one vector (array of numbers) per text, from the trained embedding model. One try, short timeout.
async function embed({ model, texts, dims }) {
  const j = await once(model, { requests: texts.map((t) => ({ model: `models/${model}`, content: { parts: [{ text: t }] }, taskType: 'SEMANTIC_SIMILARITY', outputDimensionality: dims })) }, 'batchEmbedContents');
  const v = (j.embeddings || []).map((x) => x && x.values);
  if (v.length !== texts.length || v.some((x) => !Array.isArray(x) || x.length !== dims || x.some((n) => typeof n !== 'number'))) throw new GeminiFail('bad reply');
  return v;
}
// Asks with Google Search switched on, so the answer can use what is on the web today. The search tool cannot be combined with a fixed JSON
// shape, so the model is asked for JSON in plain text and parse() has to validate it. -> parse(o) plus the pages it read: { ...parsed, pages: [{ title, url }] }
async function askSearching({ models, prompt, parse }) {
  const body = { contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] };
  let last;
  for (const m of models.slice(0, 1)) { // one try: a web search is slow, and a second model would run past the 30 seconds a request has
    try {
      const j = await once(m, body, 'generateContent', Number(process.env.GEMINI_SEARCH_TIMEOUT_MS || 24000)), text = j.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      const at = text.indexOf('{'), end = text.lastIndexOf('}'); let o; try { o = JSON.parse(text.slice(at, end + 1)); } catch { throw new GeminiFail('reply was not JSON'); }
      const pages = (j.candidates[0].groundingMetadata?.groundingChunks || []).map((g) => g.web).filter((w) => w && /^https:\/\/\S+$/.test(w.uri || '')).slice(0, 3).map((w) => ({ title: String(w.title || w.uri).slice(0, 80), url: w.uri }));
      return { ...parse(o), pages };
    } catch (e) { if (!(e instanceof GeminiFail)) throw e; last = e; if (e.auth) break; }
  }
  throw last;
}
module.exports = { GeminiFail, askJson, askSearching, embed };
