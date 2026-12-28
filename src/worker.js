/**
 * Worker "daotao": phục vụ giao diện + chuyển tiếp API sang Apps Script.
 * Secrets cần có: GAS_URL (link /exec), API_TOKEN (trùng với Script Property API_TOKEN).
 */
const ALLOWED = new Set([
  'api_getCentersAndEmployees', 'api_getTrainingStatus', 'api_getQuestionsByContent',
  'api_submitQuiz', 'api_markJoined', 'api_getRegistrationsByEmp',
]);
// Cache ngắn để nhiều người mở cùng lúc không làm Apps Script quá tải
const CACHE_SECONDS = { api_getTrainingStatus: 10, api_getCentersAndEmployees: 60 };
const VIDEO_LINK_HOURS = 4;
const memory = new Map();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api') return handleApi(request, env);
    if (url.pathname === '/video') return handleVideo(request, url, env);
    return env.ASSETS.fetch(request);
  },
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function handleApi(request, env) {
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  if (!env.GAS_URL || !env.API_TOKEN) {
    return json({ ok: false, error: 'Chưa cấu hình GAS_URL / API_TOKEN' }, 500);
  }
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'JSON không hợp lệ' }, 400); }
  const fn = body?.fn;
  const args = Array.isArray(body?.args) ? body.args : [];
  if (!ALLOWED.has(fn)) return json({ ok: false, error: 'Hàm không hợp lệ' }, 400);

  const ttl = CACHE_SECONDS[fn];
  const key = fn + JSON.stringify(args);
  let result = ttl && memory.get(key)?.expires > Date.now() ? memory.get(key).result : null;

  if (!result) {
    try {
      const res = await fetch(env.GAS_URL, {
        method: 'POST',
        headers: { 'content-type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ token: env.API_TOKEN, fn, args }),
      });
      result = await res.json();
    } catch (e) {
      console.error('GAS_ERROR', fn, e.message);
      return json({ ok: false, error: 'Không kết nối được Apps Script, vui lòng thử lại.' }, 502);
    }
    if (ttl && result.ok) {
      if (memory.size > 100) memory.clear();
      memory.set(key, { result, expires: Date.now() + ttl * 1000 });
    }
  }

  if (fn === 'api_getTrainingStatus' && result.ok) {
    const data = structuredClone(result.data);
    data.now = new Date().toISOString(); // giờ thật, kể cả khi dữ liệu lấy từ cache
    if (data.active?.videoUrl) data.active.videoUrl = await toProxyUrl(data.active.videoUrl, env);
    return json({ ok: true, data });
  }
  return json(result);
}

/* ---------- Video Google Drive: phát qua Worker, link có chữ ký và hạn dùng ---------- */
async function sign(text, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(text));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function toProxyUrl(videoUrl, env) {
  const u = new URL(videoUrl);
  const id = u.searchParams.get('id');
  if (u.hostname !== 'drive.google.com' || !id) return videoUrl; // link ngoài Drive giữ nguyên
  const exp = Math.floor(Date.now() / 1000) + VIDEO_LINK_HOURS * 3600;
  return `/video?id=${id}&exp=${exp}&sig=${await sign(`${id}.${exp}`, env.API_TOKEN)}`;
}

async function handleVideo(request, url, env) {
  const id = url.searchParams.get('id') || '';
  const exp = Number(url.searchParams.get('exp'));
  const sig = url.searchParams.get('sig') || '';
  if (!env.API_TOKEN || !/^[\w-]+$/.test(id) || !(exp > Date.now() / 1000) ||
      sig !== (await sign(`${id}.${exp}`, env.API_TOKEN))) {
    return new Response('Link video không hợp lệ hoặc đã hết hạn', { status: 403 });
  }
  const headers = {};
  const range = request.headers.get('range');
  if (range) headers.range = range;

  const upstream = await fetch(
    `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`,
    { method: request.method === 'HEAD' ? 'HEAD' : 'GET', headers },
  );
  const type = upstream.headers.get('content-type') || '';
  if (!upstream.ok || type.includes('text/html')) {
    console.error('DRIVE_ERROR', id, upstream.status, type);
    return new Response('Drive không trả về video (kiểm tra quyền chia sẻ hoặc hạn mức tải)', { status: 502 });
  }
  const out = new Headers();
  for (const h of ['content-length', 'content-range', 'accept-ranges']) {
    const v = upstream.headers.get(h);
    if (v) out.set(h, v);
  }
  out.set('content-type', type.startsWith('video/') ? type : 'video/mp4');
  out.set('cache-control', 'private, no-store');
  return new Response(upstream.body, { status: upstream.status, headers: out });
}
