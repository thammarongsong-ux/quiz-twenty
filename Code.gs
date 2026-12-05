/**
 * ============================================================================
 *  Quiz Twenty — Google Apps Script Web App (บันทึกผลคะแนนลง Google Sheets)
 * ============================================================================
 *  ใช้คู่กับไฟล์ quiz-twenty.html
 *  หน้าจอเกมส่ง JSON แบบ POST (Content-Type: text/plain, mode: no-cors) มาที่
 *  Web App URL นี้ โดยมีฟิลด์: eventType, appName, sheetId, timestamp, gameId,
 *  roomCode, playerName, packTitle, themeKey, score, correctCount,
 *  totalQuestions, accuracy, mode, players[], standings[]
 *
 *  วิธีติดตั้ง
 *  1) เปิด https://script.google.com  >  New project
 *  2) วางโค้ดนี้ทับไฟล์ Code.gs ทั้งไฟล์ แล้วกด Save
 *  3) เลือกฟังก์ชัน setupSheet แล้วกด Run หนึ่งครั้ง (อนุญาตสิทธิ์ให้เรียบร้อย)
 *  4) Deploy > New deployment > เลือกประเภท "Web app"
 *       - Execute as        : Me (อีเมลของคุณ)
 *       - Who has access    : Anyone
 *     แล้วกด Deploy จะได้ URL ลงท้าย /exec
 *  5) เอา URL /exec ไปวางในหน้าเว็บ แท็บ "คะแนน & ชีต" ของโหมดแอดมิน
 *
  * หมายเหตุ: หน้าเว็บใช้ no-cors จึงอ่านคำตอบกลับไม่ได้ ให้ดูผลจากแถวใหม่ในชีต
 *
 *  อัปเดต: รองรับการอัปโหลดไฟล์แนบของ AI (รูปภาพ / PDF / Word) เข้า Google Drive
 *  โดยส่ง { action: "uploadSource", folderId, name, mimeType, base64 } มาที่
 *  Web App URL เดียวกัน แล้วได้ { ok, url, name } กลับไป (ใช้ DriveApp)
 *  ครั้งแรกที่รัน setupSheet หรือ testDriveUpload ระบบจะขอสิทธิ์ Drive เพิ่ม
 *  ให้กด Allow — หลังวางโค้ดใหม่ต้อง Deploy > Manage deployments > Edit >
 *  New version แล้วกด Deploy อีกครั้ง เพื่อให้ URL /exec เดิมใช้โค้ดใหม่
 * ============================================================================
 */

/** ID ของสเปรดชีตปลายทาง (จาก URL .../spreadsheets/d/<ID>/edit) */
const SHEET_ID = '1mY2h6tE2kef7jTWlSPEYt9qSDZmP9HTrY1RDG6LmOjk';

/** ชื่อแท็บที่ใช้เก็บ log */
const SHEET_NAME = 'Logs';

/** เขตเวลาที่ใช้ประทับเวลาฝั่งเซิร์ฟเวอร์ */
const TIMEZONE = 'Asia/Bangkok';

/** ความยาวสูงสุดต่อช่อง (กันชนลิมิต 50,000 ตัวอักษรของ Google Sheets) */
const MAX_CELL_CHARS = 4000;

/** โฟลเดอร์ Drive ปลายทางของไฟล์แนบ AI (ค่าเริ่มต้นมาจากหน้าเว็บ) */
const SOURCE_FOLDER_ID = '1JlBgUbGmkC9JimPAjXzepRjqrgajiiTl';

/** ขนาดไฟล์แนบสูงสุดต่อไฟล์ (ไบต์) — กันคำขอใหญ่เกินลิมิตของ Web App */
const MAX_UPLOAD_BYTES = 14 * 1024 * 1024;

/** หัวตาราง — ลำดับต้องตรงกับ buildRow_() */
const HEADERS = [
  'เวลาบันทึก (เซิร์ฟเวอร์)',
  'eventType',
  'gameId',
  'roomCode',
  'packTitle',
  'playerName',
  'mode',
  'score',
  'correctCount',
  'totalQuestions',
  'accuracy (%)',
  'themeKey',
  'standings',
  'players',
  'clientTimestamp',
  'appName'
];

/* ==========================================================================
   ฟังก์ชันที่เรียกจากเมนู/Editor
   ========================================================================== */

/** สร้างแท็บ Logs + หัวตาราง (รันครั้งเดียวหลังวางโค้ด) */
function setupSheet() {
  const sheet = getSheet_();
  Logger.log('พร้อมใช้งาน: ' + sheet.getName() + ' (' + sheet.getLastRow() + ' แถวรวมหัวตาราง)');
  return sheet.getName();
}

/** ทดสอบเขียนแถวลงชีตโดยไม่ต้องเปิดหน้าเว็บ */
function testConnection() {
  const sheet = getSheet_();
  sheet.appendRow(buildRow_({
    eventType: 'test_connection',
    appName: 'Quiz Twenty',
    timestamp: new Date().toISOString(),
    roomCode: 'TEST',
    packTitle: 'ทดสอบจาก Apps Script',
    playerName: 'ผู้ทดสอบระบบ',
    themeKey: 'classroom',
    score: 0,
    correctCount: 0,
    totalQuestions: 0,
    accuracy: 0,
    mode: 'solo'
  }));
  Logger.log('เขียนแถวทดสอบแล้ว แถวที่ ' + sheet.getLastRow());
}

/* ==========================================================================
   HTTP endpoints
   ========================================================================== */

/** รับข้อมูลจากหน้าเว็บ (POST) */
function doPost(e) {
  try {
    const data = parseBody_(e);
    if (!data) return json_({ ok: false, error: 'invalid payload' });

    if (String(data.action || '') === 'uploadSource') return doUploadSource_(data);

    const sheet = getSheet_();
    const lock = LockService.getScriptLock();
    let savedRow = 0;

    // กัน appendRow ชนกันเมื่อมีหลายเครื่องส่งพร้อมกัน
    if (lock.tryLock(30000)) {
      try {
        sheet.appendRow(buildRow_(data));
        savedRow = sheet.getLastRow();
      } finally {
        lock.releaseLock();
      }
    } else {
      return json_({ ok: false, error: 'busy, please retry' });
    }

    return json_({ ok: true, saved: true, eventType: String(data.eventType || ''), row: savedRow });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

/** ใช้ตรวจสุขภาพการเชื่อมต่อด้วยเบราว์เซอร์ (GET) */
function doGet(e) {
  try {
    const sheet = getSheet_();
    const params = (e && e.parameter) || {};
    if (String(params.action || '') === 'drive') return doDriveInfo_(params);
    if (params.eventType) {
      sheet.appendRow(buildRow_(params));
    }
    return json_({
      ok: true,
      app: 'Quiz Twenty',
      sheet: SHEET_NAME,
      rows: Math.max(sheet.getLastRow() - 1, 0),
      time: Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm:ss')
    });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

/* ==========================================================================
   อัปโหลดไฟล์แนบ AI ขึ้น Google Drive
   ========================================================================== */

/** รับไฟล์ base64 แล้วสร้างไฟล์ในโฟลเดอร์ Drive ปลายทาง */
function doUploadSource_(data) {
  try {
    const base64 = String(data.base64 || '').replace(/^data:[^,]*,/, '');
    if (!base64) return json_({ ok: false, error: 'ไม่พบข้อมูลไฟล์ (base64 ว่าง)' });

    const size = Math.floor((base64.length * 3) / 4);
    if (size > MAX_UPLOAD_BYTES) {
      return json_({ ok: false, error: 'ไฟล์ใหญ่เกิน ' + Math.round(MAX_UPLOAD_BYTES / 1048576) + ' MB' });
    }

    const folderId = String(data.folderId || SOURCE_FOLDER_ID).trim() || SOURCE_FOLDER_ID;
    let folder;
    try {
      folder = DriveApp.getFolderById(folderId);
    } catch (err) {
      return json_({ ok: false, error: 'เปิดโฟลเดอร์ปลายทางไม่ได้ — ตรวจ Folder ID และสิทธิ์เข้าถึง (' + folderId + ')' });
    }

    const name = String(data.name || '').trim() || ('ไฟล์แนบ-' + Date.now());
    const mimeType = String(data.mimeType || 'application/octet-stream');
    const blob = Utilities.newBlob(Utilities.base64Decode(base64), mimeType, name);
    const file = folder.createFile(blob);

    return json_({
      ok: true,
      id: file.getId(),
      name: file.getName(),
      url: file.getUrl(),
      folder: folder.getName(),
      folderUrl: folder.getUrl(),
      size: size,
      savedAt: Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm:ss')
    });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

/** ตรวจว่าโฟลเดอร์ปลายทางเข้าถึงได้ (เรียกจากปุ่ม “ทดสอบการเชื่อมต่อ”) */
function doDriveInfo_(params) {
  try {
    const folderId = String((params && params.folderId) || SOURCE_FOLDER_ID).trim();
    const folder = DriveApp.getFolderById(folderId);
    return json_({ ok: true, folder: folder.getName(), folderUrl: folder.getUrl(), folderId: folderId, files: folder.getFiles().hasNext() });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

/** ทดสอบอัปโหลดไฟล์เล็ก ๆ เข้า Drive จากหน้า Editor */
function testDriveUpload() {
  const folder = DriveApp.getFolderById(SOURCE_FOLDER_ID);
  const file = folder.createFile(Utilities.newBlob('ทดสอบจาก Apps Script ' + new Date().toISOString(), 'text/plain', 'quiz-twenty-test.txt'));
  Logger.log('อัปโหลดแล้ว: ' + file.getUrl());
}

/* ==========================================================================
   ตัวช่วยภายใน
   ========================================================================== */

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** ดึงออบเจ็กต์ข้อมูลจาก request (รองรับ JSON, form-encoded และ query string) */
function parseBody_(e) {
  if (!e) return null;
  const raw = e.postData && e.postData.contents;

  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (err) {
      // ไม่ใช่ JSON — ลองแบบ form-encoded ด้านล่าง
    }
    try {
      const obj = {};
      raw.split('&').forEach(function (pair) {
        if (!pair) return;
        const i = pair.indexOf('=');
        const k = decodeURIComponent((i < 0 ? pair : pair.slice(0, i)).replace(/\+/g, ' '));
        const v = i < 0 ? '' : decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
        if (k) obj[k] = v;
      });
      if (Object.keys(obj).length) return obj;
    } catch (err) {
      // ปล่อยผ่านไปคืน null
    }
  }

  if (e.parameter && Object.keys(e.parameter).length) return e.parameter;
  return null;
}

/** แปลง payload เป็นแถวเดียวตามลำดับ HEADERS */
function buildRow_(d) {
  const num = function (v) {
    const n = Number(v);
    return isFinite(n) ? n : 0;
  };

  return [
    Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm:ss'),
    text_(d.eventType),
    text_(d.gameId),
    text_(d.roomCode),
    text_(d.packTitle),
    text_(d.playerName),
    text_(d.mode),
    num(d.score),
    num(d.correctCount),
    num(d.totalQuestions),
    num(d.accuracy),
    text_(d.themeKey),
    listToText_(d.standings),
    listToText_(d.players),
    text_(d.timestamp),
    text_(d.appName)
  ];
}

/** แปลงค่าเป็นข้อความปลอดภัยสำหรับช่องเซลล์ */
function text_(v) {
  if (v === null || v === undefined) return '';
  let s;
  if (typeof v === 'object') {
    try { s = JSON.stringify(v); } catch (err) { s = String(v); }
  } else {
    s = String(v);
  }
  // กันการตีความเป็นสูตรเมื่อค่าขึ้นต้นด้วย = + - @
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s.length > MAX_CELL_CHARS ? s.slice(0, MAX_CELL_CHARS) + '…' : s;
}

/** แปลง array/object (standings, players) เป็นข้อความอ่านง่าย */
function listToText_(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'string') return text_(v);
  if (Array.isArray(v)) {
    const parts = v.map(function (item) {
      if (item && typeof item === 'object') {
        const name = item.name || item.playerName || '';
        const bits = [];
        if (item.score !== undefined) bits.push('คะแนน ' + item.score);
        if (item.correct !== undefined) bits.push('ถูก ' + item.correct);
        if (item.answered !== undefined) bits.push('ตอบ ' + item.answered);
        return bits.length ? name + ' (' + bits.join(', ') + ')' : String(name || JSON.stringify(item));
      }
      return String(item);
    });
    return text_(parts.join(' | '));
  }
  return text_(v);
}

/** คืนแท็บ Logs โดยสร้างและใส่หัวตารางให้อัตโนมัติถ้ายังไม่มี */
function getSheet_() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = ss.insertSheet(SHEET_NAME);
  ensureHeader_(sheet);
  return sheet;
}

/** ใส่หัวตารางถ้าแถวแรกยังว่าง */
function ensureHeader_(sheet) {
  const width = HEADERS.length;
  if (sheet.getMaxColumns() < width) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), width - sheet.getMaxColumns());
  }
  const firstRow = sheet.getRange(1, 1, 1, width).getValues()[0];
  const isEmpty = firstRow.every(function (v) { return v === '' || v === null; });
  if (!isEmpty) return;

  const header = sheet.getRange(1, 1, 1, width);
  header.setValues([HEADERS]);
  header.setFontWeight('bold');
  header.setBackground('#1f2937');
  header.setFontColor('#ffffff');
  header.setVerticalAlignment('middle');
  sheet.setFrozenRows(1);
  sheet.setRowHeight(1, 32);
}
