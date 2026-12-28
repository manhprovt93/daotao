/**
 * Worker "daotao" - MỘT FILE: giao diện + API + video.
 * Dán toàn bộ file này vào Cloudflare (Edit code) rồi bấm Deploy.
 * KHÔNG đăng file này lên nơi công khai vì có chứa mã bí mật.
 */
const CONFIG = {
  GAS_URL: 'https://script.google.com/macros/s/AKfycbxbgPPgWT6e5nXDgkyo_cGgm0y8AEKziVTa6ENatqGE3o2nki8_DcMIrazS2npt87uazQ/exec',
  API_TOKEN: 'ed1e354eb275296aa03cad7bf12f8990b57dd2dc863515137da90980f3ec616b', // phải trùng với API_TOKEN trong Code.gs
};

const ALLOWED = new Set([
  'api_getCentersAndEmployees', 'api_getTrainingStatus', 'api_getQuestionsByContent',
  'api_submitQuiz', 'api_markJoined', 'api_getRegistrationsByEmp',
]);
// Cache ngắn để nhiều người mở cùng lúc không làm Apps Script quá tải
const CACHE_SECONDS = { api_getTrainingStatus: 10, api_getCentersAndEmployees: 60 };
const VIDEO_LINK_HOURS = 4;
const memory = new Map();

export default {
  async fetch(request) {
    const env = CONFIG;
    const url = new URL(request.url);
    if (url.pathname === '/api') return handleApi(request, env);
    if (url.pathname === '/video') return handleVideo(request, url, env);
    return new Response(HTML, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
    });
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

/* ---------- GIAO DIỆN ---------- */
const HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Đào tạo Online</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    :root{
      --bg:#f6fffb;
      --card:#ffffff;
      --text:#083b2b;
      --muted:#4a6b60;
      --primary:#2fbf86;
      --border:#e5f2ec;
      --shadow: 0 10px 30px rgba(10,60,40,.10);
      --radius: 18px;
      --warn:#b42318;
    }
    *{box-sizing:border-box}
    body{
      margin:0;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial;
      background: radial-gradient(1200px 600px at 10% 0%, #d9fbe9, transparent 55%),
                  radial-gradient(900px 500px at 100% 10%, #c8f7e2, transparent 50%),
                  var(--bg);
      color: var(--text);
      min-height:100vh;
    }
    header{padding: 20px 18px 0;max-width: 1100px;margin: 0 auto;}
    .topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;}
    .brand{display:flex;gap:12px;align-items:center;}
    .logoBox{
      width:44px;height:44px;border-radius:14px;background:#fff;border:1px solid var(--border);
      box-shadow: var(--shadow);display:flex;align-items:center;justify-content:center;overflow:hidden;
    }
    .logoBox img{width:36px;height:36px;object-fit:contain;}
    h1{font-size: 20px;margin:0;letter-spacing:.2px;}
    .sub{font-size:13px;color: var(--muted);margin-top:2px;}

    main{max-width:1100px;margin: 16px auto 60px;padding: 0 18px;display:grid;grid-template-columns:1fr;gap: 16px;}
    .card{background: var(--card);border: 1px solid var(--border);border-radius: var(--radius);box-shadow: var(--shadow);padding: 16px;}
    .card h2{margin:0 0 10px;font-size: 16px;}
    .muted{color:var(--muted); font-size: 13px}

    button, select{
      border-radius: 14px;border: 1px solid var(--border);
      padding: 12px 12px;font-size: 14px;outline:none;background:#fff;
    }
    button{
      cursor:pointer;border:none;background: linear-gradient(135deg, var(--primary), #1f9d73);
      color:white;font-weight:900;letter-spacing:.2px;box-shadow: 0 10px 24px rgba(47,191,134,.25);
      transition: transform .08s ease;
    }
    button:active{transform: translateY(1px)}
    button.secondary{
      background: #ecfff7;color: #167152;border: 1px solid #c9f4df;box-shadow:none;font-weight:900;
    }

    .pill{display:inline-flex;align-items:center;gap:8px;padding:8px 10px;border-radius: 999px;background: #eafff5;border:1px solid #c9f4df;color:#147a55;font-size: 12px;}
    .dot{width:8px;height:8px;border-radius:50%;background: var(--primary);box-shadow: 0 0 0 4px rgba(47,191,134,.18);}
    .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;justify-content:space-between;}
    .statusLine{font-weight:1000;font-size:16px;}
    .warn{color:var(--warn);font-weight:900;}

    .overlay{position:fixed;inset:0;background: rgba(3,20,14,.72);display:none;z-index: 1000;}
    .overlay.show{display:block;}
    .playerWrap{position:absolute;inset: 12px;border-radius: 18px;overflow:hidden;background:#000;border: 1px solid rgba(255,255,255,.12);}
    .playerTop{position:absolute;top:10px;left:10px;right:10px;display:flex;justify-content:space-between;align-items:center;gap:10px;z-index: 3;}
    .playerBadge{
      padding:8px 10px;border-radius: 999px;background: rgba(255,255,255,.14);
      border: 1px solid rgba(255,255,255,.18);color: #fff;font-size:12px;backdrop-filter: blur(10px);
      max-width: 65%;overflow:hidden;text-overflow: ellipsis;white-space: nowrap;
    }
    .playerActions{display:flex;gap:10px;align-items:center;}
    .playerActions button{width:auto;padding:10px 12px;border-radius: 12px;box-shadow:none;font-size: 13px;}
    #videoEl{width:100%;height:100%;object-fit:contain;background:#000;}

    .centerStart{
      position:absolute;inset:0;display:flex;align-items:center;justify-content:center;
      z-index:2;
    }
    .startBtn{
      width: min(420px, 92vw);
      padding: 16px 18px;
      border-radius: 18px;
      background: rgba(255,255,255,.14);
      border: 1px solid rgba(255,255,255,.20);
      backdrop-filter: blur(10px);
      color:#fff;
      display:flex;
      gap:14px;
      align-items:center;
      justify-content:center;
      cursor:pointer;
      user-select:none;
      box-shadow: 0 18px 40px rgba(0,0,0,.25);
      font-weight:1000;
      letter-spacing:.2px;
    }
    .startIcon{
      width:42px;height:42px;border-radius:14px;
      background: rgba(47,191,134,.95);
      display:flex;align-items:center;justify-content:center;
      box-shadow: 0 14px 28px rgba(47,191,134,.22);
      flex: 0 0 auto;
    }
    .startIcon svg{width:18px;height:18px;fill:#fff}
    .startText{display:flex;flex-direction:column;gap:2px;align-items:flex-start}
    .startText .t1{font-size:15px;}
    .startText .t2{font-size:12px;opacity:.85;font-weight:800}

    .endGate{
      position:absolute;inset:0;
      display:none;
      align-items:center;justify-content:center;
      z-index:4;
      background: rgba(0,0,0,.35);
      backdrop-filter: blur(2px);
    }
    .endBtn{
      width: min(520px, 92vw);
      padding: 18px 18px;
      border-radius: 20px;
      background: rgba(255,255,255,.15);
      border: 1px solid rgba(255,255,255,.22);
      color:#fff;
      font-weight:1000;
      box-shadow: 0 18px 50px rgba(0,0,0,.35);
      text-align:center;
      cursor:pointer;
      user-select:none;
      display:flex;
      flex-direction:column;
      gap:6px;
      align-items:center;
      justify-content:center;
    }
    .endBtn .t1{font-size:18px;}
    .endBtn .t2{font-size:13px;opacity:.9;font-weight:800;}
    .endBtn .chip{
      margin-top:6px;
      display:inline-flex;
      gap:8px;
      align-items:center;
      padding:8px 10px;
      border-radius:999px;
      background: rgba(47,191,134,.25);
      border: 1px solid rgba(47,191,134,.45);
      font-size:12px;
      font-weight:900;
    }

    .timer{font-size: 14px;font-weight: 1000;color: #0b5f43;}
    .danger{color:var(--warn)}
    .qItem{border:1px solid var(--border);border-radius: 16px;padding: 12px;margin-top: 10px;background: #fbfffd;}
    .qTitle{font-weight: 1000;margin-bottom: 10px;font-size: 14px;}
    .opts{display:grid;gap:8px;}
    .opt{display:flex;align-items:flex-start;gap:10px;padding: 10px 10px;border-radius: 14px;border:1px solid #e8f3ee;background:#fff;cursor:pointer;}
    .opt input{margin-top: 2px}
    .opt:hover{border-color:#c8f0de}
    .opt span{font-size: 14px;line-height: 1.25rem;}

    .resultBox{padding: 14px;border-radius: 16px;border: 1px solid var(--border);background: #f3fff9;margin-top: 10px;}
    .big{font-size: 28px;font-weight: 1000;margin: 2px 0 6px;}

    .modal{position:fixed;inset:0;background: rgba(3,20,14,.55);display:none;z-index:2000;}
    .modal.show{display:block;}
    .modalBox{max-width:560px;margin:10vh auto 0;background:#fff;border:1px solid var(--border);border-radius:18px;box-shadow: var(--shadow);padding:16px;}
    label{font-size:12px;color:var(--muted);display:block;margin:10px 0 6px;}
    .grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
    @media (max-width:520px){ .grid2{grid-template-columns:1fr;} }

    .toast{position: fixed;left: 50%;transform: translateX(-50%);bottom: 18px;background: rgba(8,59,43,.92);color:#fff;padding: 10px 12px;border-radius: 999px;font-size: 13px;display:none;z-index: 3000;}
    .toast.show{display:block}

    .upcomingBox{margin-top:10px;border:1px dashed #cfe8dd;border-radius:14px;padding:10px;background:#fbfffd}
    .upcomingItem{font-size:13px;color:#1f5f48;margin-top:6px}

    .regBox{margin-top:10px;border:1px dashed #cfe8dd;border-radius:14px;padding:10px;background:#fbfffd}
    .regItem{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px dashed #e6f2ec}
    .regItem:last-child{border-bottom:none}
    .regLeft{display:flex;flex-direction:column;gap:2px}
    .regTitle{font-weight:1000;color:#0c5a41;font-size:13px}
    .regSub{font-size:12px;color:var(--muted)}
  </style>
</head>
<body>
<header>
  <div class="topbar">
    <div class="brand">
      <div class="logoBox">
        <img src="https://i.ibb.co/C5BcT5K9/logo-nho.png" alt="Logo" loading="lazy">
      </div>
      <div>
        <h1>Đào tạo Online</h1>
        <div class="sub">Tới giờ sẽ hiển thị nút vào khóa đào tạo • Vào muộn quá 5 phút: Không được tham gia</div>
      </div>
    </div>

    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;justify-content:flex-end">
      <div class="pill"><span class="dot"></span><span id="liveText">Đang kết nối…</span></div>
      <button class="secondary" id="btnEnterFullscreen" style="width:auto">Vào Toàn màn hình</button>
      <button class="secondary" id="btnCheck" style="width:auto">Kiểm tra ngay</button>
    </div>
  </div>
</header>

<main>
  <section class="card">
    <h2>Trạng thái</h2>
    <div class="row">
      <div>
        <div class="muted">Giờ hệ thống</div>
        <div class="statusLine" id="serverNow">—</div>

        <div class="muted" style="margin-top:8px">Buổi gần nhất</div>
        <div class="statusLine" id="nextInfo">—</div>

        <div class="upcomingBox" id="upcomingBox" style="display:none">
          <div class="muted" style="font-weight:900">Sắp diễn ra</div>
          <div id="upcomingList"></div>
        </div>

        <div class="regBox" id="regBox" style="display:none">
          <div class="muted" style="font-weight:900">Khóa học đã đăng ký</div>
          <div id="regList"></div>
        </div>
      </div>

      <div style="min-width:260px">
        <div class="muted">Phiên hiện tại</div>
        <div class="statusLine" id="sessionStatus">—</div>
        <div class="muted" id="sessionHint" style="margin-top:6px">—</div>

        <div id="activeEntry" style="margin-top:10px;display:none">
          <button id="btnEnterActive" style="width:100%">▶ Vào khóa học đang diễn ra</button>
        </div>

        <div class="statusLine" id="countdown" style="margin-top:8px;color:#0b5f43"></div>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>Bài kiểm tra</h2>
    <div class="row" style="align-items:flex-end">
      <div>
        <div class="muted">Nội dung đào tạo</div>
        <div class="statusLine" id="quizContent">—</div>
      </div>
      <div class="timer" id="timer">—</div>
    </div>

    <div id="quizArea" class="muted" style="margin-top:10px">
      Chưa có bài kiểm tra.
    </div>

    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px">
      <button id="btnSubmit" style="display:none;max-width:240px">Nộp bài</button>
      <button id="btnReset" class="secondary" style="display:none;max-width:240px">Làm lại</button>
    </div>

    <div id="resultArea"></div>
  </section>
</main>

<div class="overlay" id="overlay">
  <div class="playerWrap" id="playerWrap">
    <div class="playerTop">
      <div class="playerBadge" id="playerBadge">Đang phát…</div>
      <div class="playerActions">
        <button class="secondary" id="btnUnmute" style="display:none">🔊 Bật tiếng</button>
        <button class="secondary" id="btnCloseOverlay" disabled style="opacity:.7;cursor:not-allowed;display:none">
          Xem hết đào tạo để tiếp tục
        </button>
      </div>
    </div>

    <div class="centerStart" id="centerStart">
      <div class="startBtn" id="btnStartVideo">
        <div class="startIcon">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M8 5v14l11-7z"></path>
          </svg>
        </div>
        <div class="startText">
          <div class="t1">Bắt đầu bài học</div>
          <div class="t2">Chạm để phát • Không thể tua</div>
        </div>
      </div>
    </div>

    <div class="endGate" id="endGate">
      <div class="endBtn" id="btnContinueQuiz">
        <div class="t1">✅ Tiếp tục làm bài</div>
        <div class="t2">Bạn đã xem xong đào tạo</div>
        <div class="chip">Bấm để mở bài kiểm tra</div>
      </div>
    </div>

    <video id="videoEl" playsinline></video>
  </div>
</div>

<div class="modal" id="modal">
  <div class="modalBox">
    <h2 style="margin:0 0 6px">Chọn Trung tâm & Nhân viên</h2>
    <div class="muted" id="modalHint">Vui lòng chọn trước khi tham gia đào tạo.</div>

    <div class="grid2" style="margin-top:10px">
      <div>
        <label>Trung Tâm</label>
        <select id="centerSelect">
          <option value="">— Chọn Trung Tâm —</option>
        </select>
      </div>
      <div>
        <label>Nhân viên</label>
        <select id="empSelect" disabled>
          <option value="">— Chọn Nhân viên —</option>
        </select>
      </div>
    </div>

    <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:14px;flex-wrap:wrap">
      <button id="btnSaveSelection" style="width:auto">Lưu lựa chọn</button>
    </div>
  </div>
</div>

<div class="toast" id="toast"></div>

<script>
let employeesByCenter = {};
let sessionActive = null;

let quiz = null;
let quizDeadline = null;
let timerTick = null;
let quizStarted = false;
let loadingQuiz = false;

let selected = { center:'', empId:'', empName:'', empEmail:'' };

let maxPlayed = 0;
let minAllowed = 0;
let allowClose = false;

let lastServerNowIso = null;
let employeeListDateKey = '';
let lastSessionKeyLocal = '';
let countdownTick = null;

let completedSessionKey = '';

let registrations = [];

const $ = (id) => document.getElementById(id);

function toast(msg){
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(()=>t.classList.remove('show'), 2400);
}

async function gsCall(fn, args){
  const r = await fetch('/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fn, args })
  });
  const d = await r.json().catch(() => null);
  if(!d || !d.ok) throw new Error((d && d.error) || 'Lỗi kết nối máy chủ.');
  return d.data;
}

function escapeHtml(s){
  return String(s||'')
    .replaceAll('&','&amp;')
    .replaceAll('<','&lt;')
    .replaceAll('>','&gt;')
    .replaceAll('"','&quot;')
    .replaceAll("'","&#039;");
}

function requestFullscreen(){
  const el = document.documentElement;
  const fn = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen;
  if (fn) { try { return fn.call(el); } catch(e){} }
}
function isFullscreen(){
  return !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement);
}

async function lockLandscape(){
  try{
    if(screen && screen.orientation && screen.orientation.lock){
      await screen.orientation.lock('landscape');
    }
  }catch(e){}
}

function isOverlayOpen(){
  return $('overlay').classList.contains('show');
}

function isDoingQuiz(){
  if(!quizStarted) return false;
  if(!quizDeadline) return false;
  if(Date.now() >= quizDeadline) return false;
  return $('btnSubmit').style.display !== 'none';
}

function mustHaveSelection(){
  return !!(selected.center && selected.empId && selected.empName);
}

function saveSelectionToLocal(){
  localStorage.setItem('TRAINING_SELECTED', JSON.stringify(selected));
}
function loadSelectionFromLocal(){
  try{
    const raw = localStorage.getItem('TRAINING_SELECTED');
    if(!raw) return;
    const obj = JSON.parse(raw);
    if(obj && obj.center && obj.empId && obj.empName){
      selected = { ...selected, ...obj };
    }
  }catch(e){}
}

function setLastSessionKey(key){
  lastSessionKeyLocal = String(key||'');
  localStorage.setItem('LAST_SESSION_KEY', lastSessionKeyLocal);
}
function getLastSessionKey(){
  return localStorage.getItem('LAST_SESSION_KEY') || '';
}

function setCompletedSessionKey(key){
  completedSessionKey = String(key||'');
  localStorage.setItem('COMPLETED_SESSION_KEY', completedSessionKey);
}
function getCompletedSessionKey(){
  return localStorage.getItem('COMPLETED_SESSION_KEY') || '';
}

function resetSelectionForNewSession(reasonText){
  selected = { center:'', empId:'', empName:'', empEmail:'' };
  saveSelectionToLocal();
  toast(reasonText || 'Tới buổi đào tạo mới, vui lòng chọn lại nhân viên.');
  openSelectionModal(true);
}

function hardLockTooLate(message){
  if (isOverlayOpen()) closeOverlay(true);
  sessionActive = null;

  $('activeEntry').style.display = 'none';

  $('sessionStatus').innerHTML = \`<span class="warn">Đã quá giờ</span>\`;
  $('sessionHint').textContent = message || 'Bạn vào quá muộn nên không thể tham gia / làm bài.';
  $('countdown').textContent = '';

  quiz = null;
  quizDeadline = null;
  quizStarted = false;
  if (timerTick) clearInterval(timerTick);
  timerTick = null;

  $('quizContent').textContent = '—';
  $('timer').textContent = '—';
  $('quizArea').classList.add('muted');
  $('quizArea').innerHTML = \`<div class="warn" style="font-weight:900">Bạn vào quá muộn nên không được làm bài.</div>\`;
  $('btnSubmit').style.display = 'none';
  $('btnReset').style.display = 'none';
  $('resultArea').innerHTML = '';
}

async function loadEmployeesForDate(dateKey){
  const key = String(dateKey||'').trim();
  if(!key) return;

  if(key === employeeListDateKey && Object.keys(employeesByCenter).length) return;

  try{
    const data = await gsCall('api_getCentersAndEmployees', [key]);
    employeeListDateKey = data.dateKey || key;
    employeesByCenter = data.employeesByCenter || {};

    const centers = data.centers || [];
    const centerSel = $('centerSelect');
    centerSel.innerHTML = '<option value="">— Chọn Trung Tâm —</option>';
    centers.forEach(c=>{
      const opt=document.createElement('option');
      opt.value=c; opt.textContent=c;
      centerSel.appendChild(opt);
    });

    $('modalHint').textContent = \`Danh sách nhân viên theo Ngày đào tạo: \${employeeListDateKey}\`;
    $('liveText').textContent = 'Sẵn sàng';
  }catch(e){
    console.error(e);
    $('liveText').textContent = 'Lỗi';
    toast('Không tải được danh sách Training theo ngày.');
  }
}

function startCountdown(targetIso){
  stopCountdown();
  const target = new Date(targetIso);
  const tick = ()=>{
    const now = lastServerNowIso ? new Date(lastServerNowIso) : new Date();
    const ms = target.getTime() - now.getTime();
    if(ms <= 0){
      $('countdown').textContent = '';
      return;
    }
    const totalSec = Math.floor(ms/1000);
    const h = Math.floor(totalSec/3600);
    const m = Math.floor((totalSec%3600)/60);
    const s = totalSec%60;
    const text = h>0
      ? \`⏳ Còn \${String(h).padStart(2,'0')}:\${String(m).padStart(2,'0')}:\${String(s).padStart(2,'0')} để vào đào tạo\`
      : \`⏳ Còn \${String(m).padStart(2,'0')}:\${String(s).padStart(2,'0')} để vào đào tạo\`;
    $('countdown').textContent = 'Hiện bạn vui lòng chờ thời gian chạy ngược • ' + text;
  };
  tick();
  countdownTick = setInterval(tick, 1000);
}
function stopCountdown(){
  if(countdownTick) clearInterval(countdownTick);
  countdownTick = null;
}

function showWaitingUI(res){
  sessionActive = null;
  $('activeEntry').style.display = 'none';

  $('sessionStatus').textContent = 'Chưa tới giờ';
  $('sessionHint').textContent = 'Đang chờ buổi đào tạo tiếp theo.';
  $('quizContent').textContent = '—';
  $('quizArea').classList.add('muted');
  $('quizArea').innerHTML = 'Chưa có bài kiểm tra.';
  $('btnSubmit').style.display = 'none';
  $('btnReset').style.display = 'none';
  $('timer').textContent = '—';
  quiz = null; quizDeadline = null; quizStarted=false;
  if(timerTick) clearInterval(timerTick);
  timerTick = null;

  if(res && res.next && res.next.scheduledAt) startCountdown(res.next.scheduledAt);
  else { $('countdown').textContent = ''; stopCountdown(); }
}

/******** Registrations ********/
async function loadRegistrations(){
  try{
    if(!mustHaveSelection()){
      registrations = [];
      renderRegistrations();
      return;
    }
    const data = await gsCall('api_getRegistrationsByEmp', [selected.empId]);
    registrations = data?.registrations || [];
    renderRegistrations();
  }catch(e){
    console.error(e);
    registrations = [];
    renderRegistrations();
  }
}

function renderRegistrations(){
  const box = $('regBox');
  const listEl = $('regList');

  if(!mustHaveSelection()){
    box.style.display = 'none';
    listEl.innerHTML = '';
    return;
  }

  if(!registrations || !registrations.length){
    box.style.display = 'block';
    listEl.innerHTML = \`<div class="upcomingItem">• Không có khóa học đăng ký (hoặc chưa cập nhật).</div>\`;
    return;
  }

  box.style.display = 'block';
  listEl.innerHTML = registrations.slice(0, 10).map(r=>{
    return \`
      <div class="regItem">
        <div class="regLeft">
          <div class="regTitle">\${escapeHtml(r.course)}</div>
          <div class="regSub">Ngày đào tạo: \${escapeHtml(r.trainingDate)}</div>
        </div>
      </div>
    \`;
  }).join('');
}

async function init(){
  $('btnEnterFullscreen').addEventListener('click', async ()=>{
    const p = requestFullscreen();
    if (p && p.catch) p.catch(()=>{});
    await lockLandscape();
  });

  document.addEventListener('fullscreenchange', ()=>{
    if(isFullscreen()) lockLandscape();
  });

  $('btnCheck').addEventListener('click', refreshStatus);

  $('btnStartVideo').addEventListener('click', startPlaybackNow);
  $('btnContinueQuiz').addEventListener('click', () => closeOverlay(false));

  $('btnUnmute').addEventListener('click', forceUnmute);

  $('btnSubmit').addEventListener('click', submitQuiz);
  $('btnReset').addEventListener('click', resetQuiz);

  $('centerSelect').addEventListener('change', onCenterChange);
  $('btnSaveSelection').addEventListener('click', saveSelectionFromModal);

  $('btnEnterActive').addEventListener('click', ()=>{
    if(!sessionActive) return;
    if(!mustHaveSelection()){
      toast('Vui lòng chọn nhân viên trước khi vào đào tạo.');
      openSelectionModal(true);
      return;
    }
    openVideoGate(sessionActive);
  });

  loadSelectionFromLocal();
  lastSessionKeyLocal = getLastSessionKey();
  completedSessionKey = getCompletedSessionKey();

  $('liveText').textContent = 'Sẵn sàng';

  if(!mustHaveSelection()) openSelectionModal(true);
  else await loadRegistrations();

  await refreshStatus();
  setInterval(refreshStatus, 20000);
}

async function refreshStatus(){
  try{
    const res = await gsCall('api_getTrainingStatus', []);
    lastServerNowIso = res.now;

    const now = new Date(res.now);
    $('serverNow').textContent = now.toLocaleString('vi-VN');

    if(res.upcoming && res.upcoming.length){
      $('upcomingBox').style.display = 'block';
      $('upcomingList').innerHTML = res.upcoming.map(x=>{
        return \`<div class="upcomingItem">• \${escapeHtml(x.time)} \${escapeHtml(x.date)} — \${escapeHtml(x.content)}</div>\`;
      }).join('');
    }else{
      $('upcomingBox').style.display = 'none';
      $('upcomingList').innerHTML = '';
    }

    $('nextInfo').textContent = res.next ? \`\${res.next.time} \${res.next.date} — \${res.next.content}\` : '—';

    const targetDateKey = res.active?.date || res.next?.date || '';
    if(targetDateKey) await loadEmployeesForDate(targetDateKey);

    // Đang xem video / làm bài thì không được reset giao diện
    if(isOverlayOpen() || quizStarted || loadingQuiz) return;
    // Đã nộp bài thì giữ nguyên kết quả trên màn hình
    if(res.expired && $('resultArea').innerHTML) return;

    if(res.expired){
      stopCountdown();
      hardLockTooLate(\`Muộn quá \${res.expired.lateMaxMinutes} phút nên không cho tham gia.\`);
      return;
    }

    if(res.active){
      stopCountdown();
      sessionActive = res.active;

      const activeKey = res.active.sessionKey || '';

      if(activeKey && completedSessionKey && activeKey === completedSessionKey){
        $('activeEntry').style.display = 'none';
        $('sessionStatus').textContent = 'Đã hoàn tất';
        $('sessionHint').textContent = 'Bạn đã làm xong bài kiểm tra. Đang chờ buổi đào tạo tiếp theo.';
        showWaitingUI(res);
        return;
      }

      if(activeKey && activeKey !== lastSessionKeyLocal){
        setLastSessionKey(activeKey);
        lastSessionKeyLocal = activeKey;

        setCompletedSessionKey('');
        completedSessionKey = '';

        resetSelectionForNewSession('Tới giờ đào tạo mới. Vui lòng chọn lại Trung tâm & Nhân viên.');
        return;
      }

      $('sessionStatus').textContent = 'Đang diễn ra';
      $('sessionHint').textContent = \`Bạn có thể vào (muộn tối đa \${res.lateJoinMaxMinutes} phút).\`;

      if(!mustHaveSelection()){
        $('activeEntry').style.display = 'none';
        openSelectionModal(true);
        return;
      }

      $('activeEntry').style.display = 'block';

      if(mustHaveSelection()) await loadRegistrations();
      return;
    }

    showWaitingUI(res);

  }catch(e){
    console.error(e);
    toast('Lỗi kiểm tra lịch.');
  }
}

/******** MODAL SELECT ********/
function onCenterChange(){
  const center = $('centerSelect').value;
  const empSel = $('empSelect');
  empSel.innerHTML = '<option value="">— Chọn Nhân viên —</option>';
  if(!center){
    empSel.disabled = true;
    return;
  }
  const list = employeesByCenter[center] || [];
  list.forEach(emp=>{
    const opt=document.createElement('option');
    opt.value = emp.id;
    opt.textContent = \`\${emp.name} (\${emp.id})\`;
    opt.dataset.name = emp.name;
    opt.dataset.email = '';
    empSel.appendChild(opt);
  });
  empSel.disabled = false;
}

function openSelectionModal(){
  $('modal').classList.add('show');
}

async function saveSelectionFromModal(){
  const center = $('centerSelect').value;
  const empId = $('empSelect').value;
  const empOpt = $('empSelect').selectedOptions[0];
  const empName = empOpt ? (empOpt.dataset.name || '') : '';
  const empEmail = empOpt ? (empOpt.dataset.email || '') : '';

  if(!center || !empId || !empName){
    toast('Vui lòng chọn đủ Trung Tâm và Nhân viên.');
    return;
  }

  selected = { center, empId, empName, empEmail };
  saveSelectionToLocal();
  $('modal').classList.remove('show');
  toast(\`Đã chọn: \${empName} - \${center}\`);

  await loadRegistrations();
}

/******** VIDEO ********/
function updateUnmuteButton(){
  const v = $('videoEl');
  const btn = $('btnUnmute');
  const need = !!(v.muted || (typeof v.volume === 'number' && v.volume === 0));
  btn.style.display = need ? 'inline-block' : 'none';
}

function forceUnmute(){
  const v = $('videoEl');
  v.muted = false;
  v.volume = 1;
  updateUnmuteButton();
  v.play().catch(()=>{});
  toast('Đã bật tiếng.');
}

function hideEndGate(){ $('endGate').style.display = 'none'; }
function showEndGate(){ $('endGate').style.display = 'flex'; }

function openVideoGate(slot){
  if(!slot || !slot.videoUrl){
    toast('Không hợp lệ.');
    return;
  }
  if(isDoingQuiz()) return;

  allowClose = false;
  hideEndGate();

  minAllowed = 0;
  maxPlayed = 0;

  $('quizContent').textContent = slot.content;
  $('playerBadge').textContent = \`Sẵn sàng phát: \${slot.content}\`;

  const v = $('videoEl');
  v.pause();

  v.src = slot.videoUrl;
  v.load();

  v.controls = false;
  v.preload = 'auto';
  v.playsInline = true;

  v.muted = true;
  v.volume = 1;

  $('centerStart').style.display = 'flex';
  updateUnmuteButton();

  v.onerror = () => {
    console.error('VIDEO_ERROR', v.error, 'SRC=', v.src);
    toast('Không thể phát video. Kiểm tra quyền/đường dẫn.');
    $('centerStart').style.display = 'flex';
    updateUnmuteButton();
  };

  v.onvolumechange = updateUnmuteButton;

  v.onseeking = () => {
    if (v.currentTime < minAllowed - 0.25) v.currentTime = minAllowed;
    if (v.currentTime > maxPlayed + 0.5) v.currentTime = maxPlayed;
  };
  v.ontimeupdate = () => {
    if (v.currentTime < minAllowed - 0.25) v.currentTime = minAllowed;
    if (v.currentTime > maxPlayed) maxPlayed = v.currentTime;
  };

  v.onended = () => {
    allowClose = true;
    showEndGate();
    toast('Đã xem xong đào tạo. Bấm “Tiếp tục làm bài”.');
  };

  v.onloadedmetadata = () => {
    try { v.currentTime = 0; } catch(e){}
  };

  $('overlay').classList.add('show');
}

async function startPlaybackNow(){
  if(!sessionActive || !sessionActive.videoUrl) return;

  if(!mustHaveSelection()){
    toast('Vui lòng chọn nhân viên trước khi vào đào tạo.');
    openSelectionModal(true);
    return;
  }

  if(!isFullscreen()){
    const p = requestFullscreen();
    if (p && p.catch) p.catch(()=>{});
  }
  await lockLandscape();

  try{
    await gsCall('api_markJoined', [selected.empId, sessionActive.content]);
  }catch(e){
    hardLockTooLate(e.message || 'Bạn vào quá muộn nên không được tham gia.');
    return;
  }

  hideEndGate();

  const v = $('videoEl');
  v.muted = false;
  v.volume = 1;

  try { v.currentTime = 0; } catch(e){}

  $('centerStart').style.display = 'none';
  $('playerBadge').textContent = \`Đang phát: \${sessionActive.content}\`;
  updateUnmuteButton();

  v.play().then(()=> updateUnmuteButton()).catch(()=> {
    toast('Không thể phát. Vui lòng bấm lại “Bắt đầu”.');
    $('centerStart').style.display = 'flex';
    updateUnmuteButton();
  });
}

function closeOverlay(isForce=false){
  if(!isForce && !allowClose){
    toast('Bạn phải xem hết Đào tạo mới được làm bài.');
    return;
  }

  $('overlay').classList.remove('show');
  hideEndGate();

  const v = $('videoEl');
  v.pause();
  v.src = '';
  v.load();

  $('centerStart').style.display = 'flex';
  $('btnUnmute').style.display = 'none';

  if(!isForce && sessionActive && sessionActive.content){
    openQuiz(sessionActive.content);
  }
}

/******** QUIZ ********/
async function openQuiz(content){
  $('quizContent').textContent = content;
  loadingQuiz = true;

  try{
    const data = await gsCall('api_getQuestionsByContent', [content, selected.empId]);
    quiz = data;

    if(!data.questions || data.questions.length === 0){
      $('quizArea').innerHTML = \`<div class="muted">Không tìm thấy câu hỏi cho nội dung này.</div>\`;
      $('btnSubmit').style.display = 'none';
      $('btnReset').style.display = 'none';
      quizStarted = false;
      return;
    }

    const questions = shuffleArray([...data.questions]);
    quiz.questions = questions;

    const limitMin = Number(data.limitMinutes || 30);
    quizDeadline = Date.now() + limitMin*60*1000;

    renderQuiz(questions);
    startTimer();

    quizStarted = true;

    $('btnSubmit').style.display = 'inline-block';
    $('btnReset').style.display = 'inline-block';
    $('btnSubmit').disabled = false;
    $('btnSubmit').dataset.submitted = '0';
    $('resultArea').innerHTML = '';
  }catch(e){
    console.error(e);
    hardLockTooLate(e.message || 'Bạn vào quá muộn nên không được làm bài.');
    toast(e.message || 'Không được làm bài.');
  }finally{
    loadingQuiz = false;
  }
}

function shuffleArray(arr){
  for(let i=arr.length-1;i>0;i--){
    const j = Math.floor(Math.random()*(i+1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function renderQuiz(questions){
  const area = $('quizArea');
  area.classList.remove('muted');
  area.innerHTML = '';

  questions.forEach((q, idx)=>{
    const box = document.createElement('div');
    box.className = 'qItem';
    box.innerHTML = \`
      <div class="qTitle">Câu \${idx+1}. \${escapeHtml(q.question)}</div>
      <div class="opts">
        \${renderOpt(q, 'A')}
        \${renderOpt(q, 'B')}
        \${renderOpt(q, 'C')}
        \${renderOpt(q, 'D')}
      </div>
    \`;
    area.appendChild(box);
  });
}

function renderOpt(q, key){
  const text = (q.options && q.options[key]) ? q.options[key] : '';
  const name = \`q_\${q.id}\`;
  return \`
    <label class="opt">
      <input type="radio" name="\${name}" value="\${key}">
      <span><b>\${key}.</b> \${escapeHtml(text)}</span>
    </label>
  \`;
}

function startTimer(){
  if(timerTick) clearInterval(timerTick);
  tickTimer();
  timerTick = setInterval(tickTimer, 1000);
}

function tickTimer(){
  if(!quizDeadline){
    $('timer').textContent = '—';
    return;
  }
  const ms = quizDeadline - Date.now();
  if(ms <= 0){
    $('timer').textContent = 'Hết giờ';
    $('timer').classList.add('danger');
    lockQuiz();
    autoSubmitOnTimeout();
    return;
  }
  $('timer').classList.remove('danger');
  const totalSec = Math.floor(ms/1000);
  const m = Math.floor(totalSec/60);
  const s = totalSec%60;
  $('timer').textContent = \`⏳ \${String(m).padStart(2,'0')}:\${String(s).padStart(2,'0')}\`;
}

function lockQuiz(){
  document.querySelectorAll('#quizArea input[type="radio"]').forEach(i=> i.disabled = true);
  $('btnSubmit').disabled = true;
}

async function autoSubmitOnTimeout(){
  if($('btnSubmit').dataset.submitted === '1') return;
  $('btnSubmit').dataset.submitted = '1';
  await submitQuiz(true);
}

function collectAnswers(){
  const answers = {};
  if(!quiz || !quiz.questions) return answers;

  quiz.questions.forEach(q=>{
    const name = \`q_\${q.id}\`;
    const sel = document.querySelector(\`input[name="\${name}"]:checked\`);
    answers[String(q.id)] = sel ? sel.value : '';
  });
  return answers;
}

async function submitQuiz(){
  if(!quiz) return;

  if(!mustHaveSelection()){
    toast('Chưa chọn nhân viên. Vui lòng chọn lại.');
    openSelectionModal(true);
    return;
  }

  const content = quiz.content;
  const answers = collectAnswers();
  $('btnSubmit').disabled = true;

  try{
    const payload = {
      center: selected.center,
      empId: selected.empId,
      empName: selected.empName,
      content,
      answers
    };
    const res = await gsCall('api_submitQuiz', [JSON.stringify(payload)]);

    const passed = !!res.passed;
    const score = Number(res.score || 0);
    const msg = passed
      ? 'Bạn đã đạt.'
      : 'Bạn không đạt. Vui lòng liên hệ Quản lý trung tâm đăng ký tham gia training lại.';

    $('resultArea').innerHTML = \`
      <div class="resultBox">
        <div class="muted">Kết quả</div>
        <div class="big">\${score} điểm</div>
        <div style="font-weight:1000;font-size:16px;margin-top:2px">\${passed ? '✅ Đạt' : '❌ Không đạt'}</div>
        <div class="muted" style="margin-top:6px">Số câu đúng: <b>\${res.correctCount}</b> / <b>\${res.total}</b></div>
        <div style="margin-top:10px;font-weight:1000">\${escapeHtml(msg)}</div>
        <div class="muted" style="margin-top:8px">\${res.emailSent ? '📧 Đã gửi email thông báo kết quả.' : '📧 Không gửi được email (chưa có Email trong sheet Nhân sự).'}</div>
      </div>
    \`;

    document.querySelectorAll('#quizArea input[type="radio"]').forEach(i=> i.disabled = true);
    $('btnSubmit').style.display = 'none';
    $('btnReset').style.display = 'none';
    quizStarted = false;

    const key = sessionActive?.sessionKey || '';
    if(key){
      setCompletedSessionKey(key);
      completedSessionKey = key;
    }

    await refreshStatus();

  }catch(e){
    console.error(e);
    hardLockTooLate(e.message || 'Bạn vào quá muộn nên không được làm bài.');
    toast('Lỗi nộp bài: ' + (e.message || e));
  }
}

function resetQuiz(){
  quiz = null;
  quizDeadline = null;
  quizStarted = false;
  if(timerTick) clearInterval(timerTick);
  timerTick = null;

  $('quizContent').textContent = '—';
  $('timer').textContent = '—';
  $('quizArea').classList.add('muted');
  $('quizArea').innerHTML = 'Chưa có bài kiểm tra.';
  $('btnSubmit').style.display = 'none';
  $('btnReset').style.display = 'none';
  $('resultArea').innerHTML = '';
}

init();
</script>
</body>
</html>
`;
