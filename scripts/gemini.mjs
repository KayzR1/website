// Gemini over plain fetch, shared by the projects sync and the memory scripts.
// Models are tried in order. Each gets one try plus at most 2 retries on 429/500/503 or a timeout
// (waits 2s, 5s), each try capped at 45 s. A key error (401/403) stops at once, since every model would fail.
// The key comes from GEMINI_API_KEY and is never logged, and neither are reply bodies.
const GEMINI = process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com';
const RETRY_WAITS = [2000, 5000].map((ms) => ms * Number(process.env.GEMINI_RETRY_SCALE ?? 1));
const TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS ?? 45000);
const RETRYABLE = new Set([429, 500, 503]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class GeminiError extends Error { constructor(msg, { retryable = false, auth = false } = {}) { super(msg); this.retryable = retryable; this.auth = auth; } }

async function callOnce(model, body) {
  let r;
  try {
    r = await fetch(`${GEMINI}/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new GeminiError(e.name === 'TimeoutError' ? 'timeout' : 'network error', { retryable: true }); // never log e itself
  }
  if (!r.ok) throw new GeminiError(`HTTP ${r.status}`, { retryable: RETRYABLE.has(r.status), auth: r.status === 401 || r.status === 403 }); // body deliberately not logged
  try { return await r.json(); } catch { throw new GeminiError('timeout', { retryable: true }); }
}

// the reply's text as parsed JSON
export function replyJson(json) {
  try { return JSON.parse(json.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '{}'); } catch { throw new GeminiError('reply was not valid JSON'); }
}

// one model: up to 2 retries with growing waits
async function withRetries(model, body, parse) {
  for (let attempt = 0; ; attempt++) {
    try {
      return parse(await callOnce(model, body));
    } catch (e) {
      if (!(e instanceof GeminiError)) throw e;
      if (!e.retryable || attempt >= RETRY_WAITS.length) throw e;
      console.log(`  ${model}: ${e.message}, retry ${attempt + 1} of ${RETRY_WAITS.length} in ${RETRY_WAITS[attempt] / 1000}s`);
      await sleep(RETRY_WAITS[attempt]);
    }
  }
}

// Asks for JSON in the shape of `schema`; `parse(reply)` checks it and throws GeminiError to reject it.
// Returns { value, model }. Throws an Error with .gemini = true when no model gave a usable answer.
export async function generateJson({ models, prompt, schema, parse, what = 'an answer' }) {
  const body = { contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: 'application/json', responseSchema: schema } };
  const failures = [];
  for (const model of models) {
    try {
      const value = await withRetries(model, body, parse);
      if (failures.length) console.log(`  used fallback model ${model}`);
      return { value, model };
    } catch (e) {
      if (!(e instanceof GeminiError)) throw e;
      console.log(`  ${model} failed: ${e.message}`);
      failures.push(`${model}: ${e.message}`);
      if (e.auth) break; // a bad key fails on every model
    }
  }
  const err = new Error(`Gemini gave no ${what} (${failures.join('; ')})`);
  err.gemini = true;
  throw err;
}

// Embeddings: a trained model turns each text into a list of numbers so that texts with similar meaning get similar numbers.
// One batch per call (at most 100 texts), one retry round like the other calls. Returns an array of arrays, in order.
export async function embedBatch({ model, texts, dims }) {
  const body = { requests: texts.map((t) => ({ model: `models/${model}`, content: { parts: [{ text: t }] }, taskType: 'SEMANTIC_SIMILARITY', outputDimensionality: dims })) };
  for (let attempt = 0; ; attempt++) {
    try {
      let r;
      try {
        r = await fetch(`${GEMINI}/v1beta/models/${model}:batchEmbedContents`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, signal: AbortSignal.timeout(TIMEOUT_MS), body: JSON.stringify(body) });
      } catch (e) { throw new GeminiError(e.name === 'TimeoutError' ? 'timeout' : 'network error', { retryable: true }); }
      if (!r.ok) throw new GeminiError(`HTTP ${r.status}`, { retryable: RETRYABLE.has(r.status), auth: r.status === 401 || r.status === 403 });
      let j; try { j = await r.json(); } catch { throw new GeminiError('timeout', { retryable: true }); }
      const out = (j.embeddings || []).map((e) => e.values);
      if (out.length !== texts.length || out.some((v) => !Array.isArray(v) || v.length !== dims || v.some((x) => typeof x !== 'number' || !Number.isFinite(x)))) throw new GeminiError('the embeddings had the wrong shape');
      return out;
    } catch (e) {
      if (!(e instanceof GeminiError) || !e.retryable || attempt >= RETRY_WAITS.length) throw e;
      console.log(`  embeddings: ${e.message}, retry ${attempt + 1} of ${RETRY_WAITS.length} in ${RETRY_WAITS[attempt] / 1000}s`);
      await sleep(RETRY_WAITS[attempt]);
    }
  }
}
