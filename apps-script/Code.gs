/*************************
 * CONFIG
 *************************/
const SHEET_HR = 'Nhân sự';
const SHEET_TRAINING = 'Training';
const SHEET_ONLINE = 'Online';
const SHEET_QA = 'Câu hỏi';
const SHEET_RESULT = 'Kết quả';

// ✅ BẬT EMAIL XÁC NHẬN ĐIỂM
const ENABLE_EMAIL = true;

const EARLY_START_MINUTES = 1;
// ✅ VÀO MUỘN TỐI ĐA 5 PHÚT
const LATE_JOIN_MAX_MINUTES = 5;

const QUIZ_LIMIT_MINUTES = 30;

const UPCOMING_WINDOW_MINUTES = 180; // "sắp tới" trong 3 giờ
const UPCOMING_MAX = 6;

/******** ✅ Cổng API cho Cloudflare Worker ********/
function doGet() {
  return ContentService.createTextOutput('API đào tạo đang chạy. Vào https://daotao.manhnt-vh.workers.dev');
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const token = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
    if (!token || body.token !== token) throw new Error('Không có quyền truy cập.');

    const routes = {
      api_getCentersAndEmployees: api_getCentersAndEmployees,
      api_getTrainingStatus: api_getTrainingStatus,
      api_getQuestionsByContent: api_getQuestionsByContent,
      api_submitQuiz: api_submitQuiz,
      api_markJoined: api_markJoined,
      api_getRegistrationsByEmp: api_getRegistrationsByEmp
    };
    if (!Object.prototype.hasOwnProperty.call(routes, body.fn)) throw new Error('Hàm không hợp lệ.');

    const data = routes[body.fn].apply(null, body.args || []);

    // Không gửi đáp án đúng về trình duyệt
    if (body.fn === 'api_getQuestionsByContent') {
      data.questions.forEach(q => delete q.correct);
    }
    // Chỉ gửi mã và tên nhân viên
    if (body.fn === 'api_getCentersAndEmployees') {
      Object.keys(data.employeesByCenter).forEach(c => {
        data.employeesByCenter[c] = data.employeesByCenter[c].map(x => ({ id: x.id, name: x.name }));
      });
    }
    return _json_({ ok: true, data });
  } catch (err) {
    return _json_({ ok: false, error: String((err && err.message) || err) });
  }
}

function _json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function _ss() { return SpreadsheetApp.getActiveSpreadsheet(); }

function _getSheet(name) {
  const sh = _ss().getSheetByName(name);
  if (!sh) throw new Error(`Không tìm thấy sheet: ${name}`);
  return sh;
}

function _getValues(sh) {
  const range = sh.getDataRange().getValues();
  if (!range || range.length < 2) return { headers: [], rows: [] };
  const headers = range[0].map(h => String(h || '').trim());
  const rows = range.slice(1);
  return { headers, rows };
}

function _colIndex(headers, colName) {
  const idx = headers.indexOf(colName);
  if (idx === -1) throw new Error(`Thiếu cột "${colName}" (hiện có: ${headers.join(' | ')})`);
  return idx;
}

function _isDateObj(x) {
  return Object.prototype.toString.call(x) === '[object Date]' && !isNaN(x.getTime());
}
function _pad2(n) { return String(n).padStart(2, '0'); }

/******** URL helpers ********/
function _extractDriveId(url) {
  if (!url) return '';
  const s = String(url).trim();
  let id = '';

  const m1 = s.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (m1 && m1[1]) id = m1[1];

  const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (!id && m2 && m2[1]) id = m2[1];

  const m3 = s.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (!id && m3 && m3[1]) id = m3[1];

  return id;
}

function driveToDirectVideoUrl(url) {
  const id = _extractDriveId(url);
  if (!id) return '';
  return `https://drive.google.com/uc?export=download&confirm=t&id=${id}`;
}

function normalizeVideoUrl(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  const id = _extractDriveId(s);
  if (id) return driveToDirectVideoUrl(s);
  return s;
}

/******** Parse date/time ********/
function _parseDateCellToDMY(dateCell) {
  if (dateCell === null || dateCell === '') return null;

  if (_isDateObj(dateCell)) {
    return { dd: dateCell.getDate(), MM: dateCell.getMonth() + 1, yyyy: dateCell.getFullYear() };
  }

  if (typeof dateCell === 'number' && isFinite(dateCell)) {
    const d = new Date(1899, 11, 30);
    d.setDate(d.getDate() + Math.floor(dateCell));
    if (_isDateObj(d)) return { dd: d.getDate(), MM: d.getMonth() + 1, yyyy: d.getFullYear() };
  }

  const s = String(dateCell).trim();
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return { dd: Number(m[1]), MM: Number(m[2]), yyyy: Number(m[3]) };

  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return { dd: Number(m[3]), MM: Number(m[2]), yyyy: Number(m[1]) };

  return null;
}

function _parseTimeCellToHM(timeCell) {
  if (timeCell === null || timeCell === '') return null;

  if (_isDateObj(timeCell)) {
    return { hh: timeCell.getHours(), mm: timeCell.getMinutes() };
  }

  if (typeof timeCell === 'number' && isFinite(timeCell)) {
    const totalMinutes = Math.round(timeCell * 24 * 60);
    const hh = Math.floor(totalMinutes / 60) % 24;
    const mm = totalMinutes % 60;
    return { hh, mm };
  }

  const s = String(timeCell).trim();
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m) return { hh: Number(m[1]), mm: Number(m[2]) };

  return null;
}

function _dmyToKey(dmy) {
  if (!dmy) return '';
  return `${_pad2(dmy.dd)}/${_pad2(dmy.MM)}/${dmy.yyyy}`;
}

function _sameDateKey(aKey, bKey) {
  return String(aKey || '').trim() === String(bKey || '').trim();
}

function _sessionKey(it){
  if(!it) return '';
  return `${it.date} ${it.time} — ${it.content}`;
}

/******** Result sheet ********/
function _ensureResultSheet() {
  const ss = _ss();
  let sh = ss.getSheetByName(SHEET_RESULT);
  if (!sh) {
    sh = ss.insertSheet(SHEET_RESULT);
    sh.appendRow([
      'Timestamp',
      'Trung Tâm',
      'Mã NV',
      'Họ tên',
      'Email',
      'Nội dung đào tạo',
      'Điểm',
      'Kết quả',
      'Số câu đúng',
      'Tổng số câu',
      'Chi tiết'
    ]);
  }
  return sh;
}

/******** Build training items ********/
function _getTrainingItems_() {
  const sh = _getSheet(SHEET_ONLINE);
  const { headers, rows } = _getValues(sh);

  const iContent = _colIndex(headers, 'Nội dung đào tạo');
  const iVideo = _colIndex(headers, 'Video');
  const iTime = _colIndex(headers, 'Thời gian');
  const iDate = _colIndex(headers, 'Ngày');

  const items = [];
  rows.forEach((r) => {
    const content = String(r[iContent] || '').trim();
    const video = String(r[iVideo] || '').trim();
    const hm = _parseTimeCellToHM(r[iTime]);
    const dmy = _parseDateCellToDMY(r[iDate]);
    if (!content || !video || !hm || !dmy) return;

    const scheduled = new Date(dmy.yyyy, dmy.MM - 1, dmy.dd, hm.hh, hm.mm, 0, 0);
    if (!_isDateObj(scheduled)) return;

    const normalized = normalizeVideoUrl(video);
    if (!normalized) return;

    items.push({
      content,
      rawVideo: video,
      videoUrl: normalized,
      scheduledAt: scheduled,
      date: `${_pad2(dmy.dd)}/${_pad2(dmy.MM)}/${dmy.yyyy}`,
      time: `${_pad2(hm.hh)}:${_pad2(hm.mm)}`
    });
  });

  items.sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
  return items;
}

function _getNextSession_(items, now){
  for(const it of items){
    if(it.scheduledAt.getTime() >= now.getTime()) return it;
  }
  return items.length ? items[items.length - 1] : null;
}

function _getActiveSession_(items, now){
  for(let i = items.length - 1; i >= 0; i--){
    const it = items[i];
    const startMs = it.scheduledAt.getTime();
    const earlyMs = startMs - EARLY_START_MINUTES * 60 * 1000;
    const lateMs  = startMs + LATE_JOIN_MAX_MINUTES * 60 * 1000;
    if(now.getTime() >= earlyMs && now.getTime() <= lateMs) return it;
  }
  return null;
}

function _getExpiredSession_(items, now){
  for(let i = items.length - 1; i >= 0; i--){
    const it = items[i];
    const startMs = it.scheduledAt.getTime();
    const lateMs  = startMs + LATE_JOIN_MAX_MINUTES * 60 * 1000;
    if(now.getTime() > lateMs){
      return it;
    }
    if(now.getTime() >= startMs - EARLY_START_MINUTES*60*1000) break;
  }
  return null;
}

/******** HR helpers ********/
function _getEmployeeById_(empId) {
  const sh = _getSheet(SHEET_HR);
  const { headers, rows } = _getValues(sh);

  // Theo yêu cầu: Trung Tâm, Mã NV, Họ tên, ..., Email
  const iCenter = _colIndex(headers, 'Trung Tâm');
  const iId = _colIndex(headers, 'Mã NV');
  const iName = _colIndex(headers, 'Họ tên');
  const iEmail = _colIndex(headers, 'Email'); // ✅ bắt buộc

  const target = String(empId || '').trim();
  if (!target) return null;

  for (const r of rows) {
    const id = String(r[iId] || '').trim();
    if (id === target) {
      const email = String(r[iEmail] || '').trim();
      return {
        center: String(r[iCenter] || '').trim(),
        id,
        name: String(r[iName] || '').trim(),
        email
      };
    }
  }
  return null;
}

/******** ✅ Email result ********/
function _safe(s){ return String(s ?? '').trim(); }

function _sendResultEmail_(params){
  // params: {to, name, empId, center, content, passedText, score, correctCount, total, timeText}
  if(!ENABLE_EMAIL) return { ok:false, reason:'DISABLED' };

  const to = _safe(params.to);
  if(!to) return { ok:false, reason:'NO_EMAIL' };

  const passedText = _safe(params.passedText); // "Đạt" / "Không đạt"
  const content = _safe(params.content);

  const subject = `MDC - Xác nhận đào tạo “${content}” –“${passedText}”`;

  const name = _safe(params.name);
  const empId = _safe(params.empId);
  const center = _safe(params.center);
  const timeText = _safe(params.timeText);

  const correctCount = Number(params.correctCount || 0);
  const total = Number(params.total || 0);
  const score = Number(params.score || 0);

  const lineAction = (passedText === 'Đạt')
    ? 'Bạn đã đạt.'
    : 'Bạn vui lòng đăng ký đào tạo lại với Quản lý trung tâm.';

  const htmlBody = `
    <div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.6;color:#0b2b20">
      <p>Xin chúc mừng bạn <b>${name}</b> (<b>${empId}</b>) thuộc trung tâm <b>${center}</b></p>
      <p>Đã hoàn thành buổi đào tạo <b>${content}</b></p>
      <p><b>Thời gian:</b> ${timeText || '—'}</p>

      <p><b>Bạn đạt:</b> ${correctCount} / ${total} câu : <b>${score}</b> điểm</p>

      <p style="font-weight:700;color:${passedText==='Đạt'?'#0b7a52':'#b42318'}">${lineAction}</p>

      <p>Hãy đăng ký tham gia các buổi đào tạo sắp tới của Minh Đức nhé.</p>
      <hr style="border:none;border-top:1px solid #e6f2ec;margin:14px 0"/>
      <p style="color:#456a5c;font-size:12px;margin:0">Email tự động từ hệ thống đào tạo MDC.</p>
    </div>
  `;

  MailApp.sendEmail({
    to,
    subject,
    htmlBody
  });

  return { ok:true };
}

/******** ✅ Cache join: cho phép làm bài sau khi xem xong ********/
function _joinCacheKey_(empId, content){
  const e = String(empId||'').trim();
  const c = String(content||'').trim();
  return `JOINED::${e}::${c}`;
}

function api_markJoined(empId, content){
  const now = new Date();
  const items = _getTrainingItems_();
  const active = _getActiveSession_(items, now);
  if(!active) throw new Error('Chưa tới giờ đào tạo hoặc đã quá giờ.');

  if(String(active.content).trim() !== String(content).trim()){
    throw new Error('Nội dung không đúng phiên đào tạo hiện tại.');
  }

  const startMs = active.scheduledAt.getTime();
  const earlyMs = startMs - EARLY_START_MINUTES * 60 * 1000;
  const lateMs  = startMs + LATE_JOIN_MAX_MINUTES * 60 * 1000;

  if(now.getTime() < earlyMs) throw new Error('Chưa tới giờ đào tạo.');
  if(now.getTime() > lateMs) throw new Error(`Bạn vào quá muộn (quá ${LATE_JOIN_MAX_MINUTES} phút).`);

  const key = _joinCacheKey_(empId, content);
  const ttlSec = (QUIZ_LIMIT_MINUTES + 120) * 60; // dư 2 giờ
  CacheService.getScriptCache().put(key, now.toISOString(), ttlSec);

  return { ok:true };
}

/******** APIs ********/
function api_getCentersAndEmployees(dateKey) {
  let targetDateKey = String(dateKey || '').trim();
  if (!targetDateKey) {
    const now = new Date();
    const items = _getTrainingItems_();
    const next = _getNextSession_(items, now);
    targetDateKey = next ? String(next.date || '').trim() : '';
  }

  const sh = _getSheet(SHEET_TRAINING);
  const { headers, rows } = _getValues(sh);

  const iCenter = _colIndex(headers, 'Trung Tâm');
  const iId = _colIndex(headers, 'Mã NV');
  const iName = _colIndex(headers, 'Họ tên');
  const iJoin = _colIndex(headers, 'Ngày gia nhập');
  const iTrainDate = _colIndex(headers, 'Ngày Đào Tạo');
  const iCourse = _colIndex(headers, 'Khóa đào tạo');

  const map = {};
  let totalMatched = 0;

  rows.forEach(r => {
    const center = String(r[iCenter] || '').trim();
    const id = String(r[iId] || '').trim();
    const name = String(r[iName] || '').trim();
    const joinDmy = _parseDateCellToDMY(r[iJoin]);
    const trainDmy = _parseDateCellToDMY(r[iTrainDate]);
    const course = String(r[iCourse] || '').trim();

    if (!center || !id || !name || !trainDmy) return;

    const rowDateKey = _dmyToKey(trainDmy);
    if (targetDateKey && !_sameDateKey(rowDateKey, targetDateKey)) return;

    totalMatched++;
    if (!map[center]) map[center] = [];
    map[center].push({
      id,
      name,
      joinDate: joinDmy ? _dmyToKey(joinDmy) : '',
      trainingDate: rowDateKey,
      course
    });
  });

  const centers = Object.keys(map).sort((a, b) => a.localeCompare(b, 'vi'));
  centers.forEach(c => map[c].sort((a, b) => a.name.localeCompare(b.name, 'vi')));

  return {
    dateKey: targetDateKey,
    totalMatched,
    centers,
    employeesByCenter: map
  };
}

// ✅ NEW: lấy danh sách khóa học đã đăng ký theo empId (ưu tiên từ hôm nay trở đi)
function api_getRegistrationsByEmp(empId){
  const target = String(empId||'').trim();
  if(!target) return { registrations: [] };

  const sh = _getSheet(SHEET_TRAINING);
  const { headers, rows } = _getValues(sh);

  const iId = _colIndex(headers, 'Mã NV');
  const iTrainDate = _colIndex(headers, 'Ngày Đào Tạo');
  const iCourse = _colIndex(headers, 'Khóa đào tạo');

  const now = new Date();
  const todayKey = _dmyToKey({dd: now.getDate(), MM: now.getMonth()+1, yyyy: now.getFullYear()});

  function keyToDate(k){
    const m = String(k||'').trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if(!m) return null;
    return new Date(Number(m[3]), Number(m[2])-1, Number(m[1]), 0,0,0,0);
  }

  const out = [];
  rows.forEach(r=>{
    const id = String(r[iId]||'').trim();
    if(id !== target) return;

    const dmy = _parseDateCellToDMY(r[iTrainDate]);
    const trainingDate = dmy ? _dmyToKey(dmy) : '';
    const course = String(r[iCourse]||'').trim();
    if(!trainingDate || !course) return;

    out.push({ trainingDate, course });
  });

  out.sort((a,b)=>{
    const da = keyToDate(a.trainingDate);
    const db = keyToDate(b.trainingDate);
    return (da?da.getTime():0) - (db?db.getTime():0);
  });

  const filtered = out.filter(x=>{
    const d = keyToDate(x.trainingDate);
    if(!d) return true;
    return d.getTime() >= keyToDate(todayKey).getTime();
  });

  const seen = {};
  const uniq = [];
  for(const it of filtered){
    const k = it.trainingDate + '|' + it.course;
    if(seen[k]) continue;
    seen[k] = true;
    uniq.push(it);
  }

  return { registrations: uniq };
}

function api_getTrainingStatus() {
  const now = new Date();
  const items = _getTrainingItems_();

  const next = _getNextSession_(items, now);
  const active = _getActiveSession_(items, now);

  let expired = null;
  if(!active){
    const exp = _getExpiredSession_(items, now);
    if(exp){
      expired = {
        content: exp.content,
        date: exp.date,
        time: exp.time,
        lateMaxMinutes: LATE_JOIN_MAX_MINUTES
      };
    }
  }

  const upcoming = [];
  const windowEnd = now.getTime() + UPCOMING_WINDOW_MINUTES * 60 * 1000;
  for(const it of items){
    const t = it.scheduledAt.getTime();
    if(t >= now.getTime() && t <= windowEnd){
      upcoming.push({
        content: it.content,
        date: it.date,
        time: it.time,
        scheduledAt: it.scheduledAt.toISOString(),
        sessionKey: _sessionKey(it),
      });
      if(upcoming.length >= UPCOMING_MAX) break;
    }
  }

  return {
    now: now.toISOString(),
    earlyStartMinutes: EARLY_START_MINUTES,
    lateJoinMaxMinutes: LATE_JOIN_MAX_MINUTES,
    quizLimitMinutes: QUIZ_LIMIT_MINUTES,

    next: next ? {
      content: next.content,
      date: next.date,
      time: next.time,
      scheduledAt: next.scheduledAt.toISOString(),
      sessionKey: _sessionKey(next),
    } : null,

    upcoming,

    active: active ? {
      content: active.content,
      date: active.date,
      time: active.time,
      scheduledAt: active.scheduledAt.toISOString(),
      videoUrl: active.videoUrl,
      sessionKey: _sessionKey(active),
    } : null,

    expired
  };
}

/**
 * ✅ Guard làm bài:
 * - Trong cửa sổ join: OK
 * - Quá 5 phút: chỉ OK nếu đã markJoined
 */
function _assertEligibleForQuiz_(content, empId) {
  const now = new Date();
  const items = _getTrainingItems_();
  if (!items.length) throw new Error('Chưa có lịch đào tạo.');

  const active = _getActiveSession_(items, now);
  let session = null;

  if(active && String(active.content).trim() === String(content).trim()){
    session = active;
  } else {
    for(let i = items.length - 1; i >= 0; i--){
      if(String(items[i].content).trim() === String(content).trim() && items[i].scheduledAt.getTime() <= now.getTime()){
        session = items[i];
        break;
      }
    }
    if(!session){
      for(const it of items){
        if(String(it.content).trim() === String(content).trim()){
          session = it;
          break;
        }
      }
    }
  }

  if(!session) throw new Error('Không tìm thấy phiên đào tạo phù hợp.');

  const startMs = session.scheduledAt.getTime();
  const earlyMs = startMs - EARLY_START_MINUTES * 60 * 1000;
  const lateMs  = startMs + LATE_JOIN_MAX_MINUTES * 60 * 1000;

  if (now.getTime() < earlyMs) throw new Error('Chưa tới giờ làm bài.');
  if (now.getTime() <= lateMs) return session;

  const key = _joinCacheKey_(empId, content);
  const joinedAt = CacheService.getScriptCache().get(key);
  if(!joinedAt){
    throw new Error(`Bạn vào quá muộn (quá ${LATE_JOIN_MAX_MINUTES} phút) nên không được làm bài.`);
  }

  return session;
}

function api_getQuestionsByContent(content, empId) {
  _assertEligibleForQuiz_(content, empId);

  const sh = _getSheet(SHEET_QA);
  const { headers, rows } = _getValues(sh);

  const iContent = _colIndex(headers, 'Nội dung đào tạo');
  const iQ = _colIndex(headers, 'Câu hỏi');
  const iA = _colIndex(headers, 'A');
  const iB = _colIndex(headers, 'B');
  const iC = _colIndex(headers, 'C');
  const iD = _colIndex(headers, 'D');
  const iAns = _colIndex(headers, 'Đáp án');

  const list = [];
  rows.forEach((r, idx) => {
    const c = String(r[iContent] || '').trim();
    if (c !== String(content).trim()) return;

    const q = String(r[iQ] || '').trim();
    if (!q) return;

    list.push({
      id: idx + 2,
      question: q,
      options: {
        A: String(r[iA] || '').trim(),
        B: String(r[iB] || '').trim(),
        C: String(r[iC] || '').trim(),
        D: String(r[iD] || '').trim(),
      },
      correct: String(r[iAns] || '').trim().toUpperCase()
    });
  });

  return {
    content: String(content).trim(),
    limitMinutes: QUIZ_LIMIT_MINUTES,
    questions: list
  };
}

function api_submitQuiz(payloadJson) {
  const payload = JSON.parse(payloadJson || '{}');

  const centerFromClient = String(payload.center || '').trim();
  const empId = String(payload.empId || '').trim();
  const empNameFromClient = String(payload.empName || '').trim();
  const content = String(payload.content || '').trim();
  const answers = payload.answers || {};

  if (!centerFromClient || !empId || !empNameFromClient || !content) {
    throw new Error('Thiếu thông tin Trung Tâm / Nhân viên / Nội dung đào tạo.');
  }

  const session = _assertEligibleForQuiz_(content, empId);
  const timeText = session ? `${session.time} ${session.date}` : '';

  const qData = api_getQuestionsByContent(content, empId);
  const questions = qData.questions;

  let correctCount = 0;
  const detail = [];

  questions.forEach(q => {
    const chosen = (answers[String(q.id)] || '').toUpperCase();
    const ok = chosen && chosen === q.correct;
    if (ok) correctCount++;

    detail.push({ qid: q.id, chosen: chosen || '', correct: q.correct || '', ok: !!ok });
  });

  const total = questions.length;
  const score = total === 0 ? 0 : Math.round((correctCount / total) * 100);
  const passed = score >= 80;

  // ✅ lấy info chuẩn từ sheet Nhân sự (ưu tiên)
  const emp = _getEmployeeById_(empId);
  const email = emp ? (emp.email || '') : '';
  const empName = emp ? (emp.name || empNameFromClient) : empNameFromClient;
  const center = emp ? (emp.center || centerFromClient) : centerFromClient;

  const shRes = _ensureResultSheet();
  shRes.appendRow([
    new Date(),
    center,
    empId,
    empName,
    email,
    content,
    score,
    passed ? 'Đạt' : 'Không đạt',
    correctCount,
    total,
    JSON.stringify(detail)
  ]);

  // ✅ gửi email
  let emailSent = false;
  if (ENABLE_EMAIL && email) {
    _sendResultEmail_({
      to: email,
      name: empName,
      empId,
      center,
      content,
      passedText: passed ? 'Đạt' : 'Không đạt',
      score,
      correctCount,
      total,
      timeText
    });
    emailSent = true;
  }

  return { score, passed, correctCount, total, emailSent };
}
