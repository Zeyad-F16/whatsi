/**
 * main.js
 * العملية الرئيسية (Main Process) لتطبيق whatsi Z-ray.
 * مسؤولة عن:
 * - إدارة نوافذ التطبيق
 * - استقبال الرسائل من الـ webviews عبر IPC
 * - حفظها في PostgreSQL
 * - التواصل مع Gemini API لتوليد التقارير
 */

const { app, BrowserWindow, ipcMain, session, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { Queue, Worker, UnrecoverableError } = require('bullmq');

// تحميل متغيرات البيئة من .env
require('dotenv').config({ path: path.join(__dirname, '.env') });

// ===== حماية البرنامج (الأمان) =====
// الشاشة الرئيسية بس هي اللي تقدر تبعت أوامر الإدارة (حفظ الحسابات، مسح الرسايل، DevTools...).
// نوافذ واتساب تبعت رسايل التسجيل بس، وباسم الحساب اللي اتسجلت بيه، فصفحة غريبة متقدرش تزوّر بيانات.
const WEBVIEW_CHANNELS = new Set([
  'new-message-captured', 'message-changed', 'customer-phone-resolved', 'chat-unread-updated',
  'preload-heartbeat', 'history-backfill-progress', 'fetch-audio-response', 'resync-chat-response',
  'capture-error', 'new-audio-captured'
]);
const PRELOAD_PATH = path.join(__dirname, 'preload.js');
const WHATSAPP_HOST = /^(?:[a-z0-9-]+\.)*(?:whatsapp\.com|whatsapp\.net)$/i;
function isWhatsAppUrl(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && WHATSAPP_HOST.test(u.hostname); } catch (_) { return false; }
}
function isMainWindowSender(event) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
    && (!event.senderFrame || event.senderFrame === mainWindow.webContents.mainFrame));
}
function ipcAllowed(channel, event, data) {
  if (isMainWindowSender(event)) return true;
  if (!WEBVIEW_CHANNELS.has(channel)) return false;
  const info = webviewInfoMap.get(event.sender.id);
  if (!info || !isWhatsAppUrl(event.sender.getURL())) return false;
  // حساب في الرسالة غير الحساب اللي النافذة اتسجلت بيه = تزوير
  if (data && typeof data === 'object' && data.accountId != null && String(data.accountId) !== String(info.accountId)) return false;
  return true;
}
const rawIpcOn = ipcMain.on.bind(ipcMain);
const rawIpcHandle = ipcMain.handle.bind(ipcMain);
ipcMain.on = (channel, listener) => rawIpcOn(channel, (event, ...args) => {
  if (!ipcAllowed(channel, event, args[0])) { console.warn(`[Security] blocked IPC "${channel}" from webContents ${event.sender.id}`); return; }
  return listener(event, ...args);
});
ipcMain.handle = (channel, listener) => rawIpcHandle(channel, (event, ...args) => {
  if (!ipcAllowed(channel, event, args[0])) { console.warn(`[Security] blocked IPC "${channel}" from webContents ${event.sender.id}`); throw new Error('blocked'); }
  return listener(event, ...args);
});

// صلاحيات واتساب: الإشعارات والميكروفون والنسخ بس، ولصفحات واتساب بس. (مفيش فتح برامج خارجية ولا موقع ولا كاميرا)
const ALLOWED_PERMISSIONS = new Set(['notifications', 'media', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen']);
function permissionAllowed(webContents, permission, requestingOrigin, details) {
  const origin = requestingOrigin || details?.requestingUrl || webContents?.getURL() || '';
  if (!ALLOWED_PERMISSIONS.has(permission) || !isWhatsAppUrl(origin)) return false;
  if (permission === 'media' && Array.isArray(details?.mediaTypes) && details.mediaTypes.includes('video')) return false;
  return true;
}

app.on('web-contents-created', (_event, contents) => {
  // ممنوع فتح أي نافذة جديدة (لينك من طالب في الشات كان بيفتح نافذة جوه البرنامج بصلاحياته)
  contents.setWindowOpenHandler(({ url }) => {
    console.warn(`[Security] blocked new window: ${String(url).slice(0, 200)}`);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    const type = contents.getType();
    const mainUrl = require('url').pathToFileURL(path.join(__dirname, 'index.html')).href;
    const ok = type === 'webview' ? isWhatsAppUrl(url) : (url === mainUrl || url.startsWith(mainUrl + '#'));
    if (!ok) { event.preventDefault(); console.warn(`[Security] blocked navigation (${type}): ${String(url).slice(0, 200)}`); }
  });
  contents.on('will-redirect', (event, url) => {
    if (contents.getType() === 'webview' && !isWhatsAppUrl(url)) { event.preventDefault(); console.warn(`[Security] blocked redirect: ${String(url).slice(0, 200)}`); }
  });
  // أي webview لازم يكون واتساب، وبالـ preload بتاعنا بس، ومن غير Node
  contents.on('will-attach-webview', (event, webPreferences, params) => {
    if (!isWhatsAppUrl(params.src)) {
      event.preventDefault();
      console.warn(`[Security] blocked webview: ${String(params.src).slice(0, 200)}`);
      return;
    }
    webPreferences.preload = PRELOAD_PATH; // الـ preload بتاعنا بس، مهما اتكتب في الصفحة
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = false;
    webPreferences.webSecurity = true;
    webPreferences.allowRunningInsecureContent = false;
    delete params.allowpopups;
  });
});
// الافتراضي: نحفظ كل سجل الشات من أوله (زي database.js و report-service.js)
const DATA_RETENTION_DAYS = Math.max(1, Number(process.env.DATA_RETENTION_DAYS || 36500));
const DATA_RETENTION_MS = DATA_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const audioTimestampCutoff = Math.floor((Date.now() - DATA_RETENTION_MS) / 1000);
// أقدم رسالة يسحبها التطبيق من سجل واتساب (DATA_RETENTION_DAYS=36500 تعني كل السجل).
const historyCutoff = DATA_RETENTION_DAYS >= 36500 ? 0 : audioTimestampCutoff;
const AUDIO_MAX_ROUNDS = Math.max(1, Number(process.env.AUDIO_MAX_ROUNDS || 3));

// ===== سجل أخطاء دائم (whatsi.log في مجلد بيانات التطبيق) عشان أي مشكلة في الالتقاط أو التفريغ تبان =====
function logToFile(...parts) {
  try {
    const line = `[${new Date().toISOString()}] ${parts.map(p => (p instanceof Error ? p.stack || p.message : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`;
    fs.appendFileSync(path.join(app.getPath('userData'), 'whatsi.log'), line);
  } catch (_) {}
}
for (const level of ['error', 'warn']) {
  const original = console[level].bind(console);
  console[level] = (...args) => { original(...args); logToFile(level.toUpperCase(), ...args); };
}
const originalLog = console.log.bind(console);
console.log = (...args) => {
  originalLog(...args);
  const first = String(args[0] || '');
  if (/^\[(Queue|History|Capture Health|Main\] Audio|ChatQC)/.test(first)) logToFile('INFO', ...args);
};

// ===== إعدادات محرك Chromium لمنع رسائل الكاش غير المؤثرة في التيرمينال =====
app.commandLine.appendSwitch('log-level', '3'); // إخفاء رسائل Chromium C++ الداخلية
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache'); // منع تضارب كاش الرسوميات
// فحص شهادات HTTPS شغال (قفله كان بيخلي جلسات واتساب عرضة للتجسس). للضرورة القصوى بس: WHATSI_IGNORE_CERT_ERRORS=1
if (process.env.WHATSI_IGNORE_CERT_ERRORS === '1') app.commandLine.appendSwitch('ignore-certificate-errors');

// قاعدة البيانات وGemini - يتم استيرادهم بعد جهوزية التطبيق
let db;
let gemini;
let audioQueue;
let audioWorker;
let publishingAudioJobs = false;
let outboxTimer;
let retentionTimer;
let dailyReportTimer;
let automaticReportsRunning = false;
const automaticReportsCompleted = new Map();
const automaticReportRetry = new Map();


let mainWindow;

function shiftDateByDays(dateString, days) {
  const [year, month, day] = String(dateString).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

function getGemini() {
  if (!gemini) {
    gemini = require('./gemini');
    if (db) gemini.setUsageRecorder(db.recordGeminiUsage);
  }
  return gemini;
}

// تخزين معلومات الحسابات النشطة وربطها بـ webContents IDs
const webviewInfoMap = new Map(); // webContentsId -> { accountId, accountName }
const captureHeartbeatState = new Map(); // accountId -> last preload capture-health snapshot



function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    icon: path.join(__dirname, 'whatsi.png'),
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webviewTag: true, // ضروري لتفعيل <webview>
    },
    backgroundColor: '#111b21',
    show: false, // نخفيها حتى تتحمل بالكامل
  });

  mainWindow.loadFile('index.html');

  // نظهر النافذة بعد التحميل للحصول على تجربة أفضل
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // mainWindow.webContents.openDevTools();
}

// PostgreSQL is the source of truth; a transactional outbox feeds durable BullMQ jobs.
function redisConnectionOptions() {
  const raw = process.env.REDIS_URL;
  if (!raw) throw new Error('REDIS_URL غير مضبوط في ملف .env');
  const url = new URL(raw);
  if (!['redis:', 'rediss:'].includes(url.protocol)) throw new Error('REDIS_URL يجب أن يبدأ بـ redis:// أو rediss://');
  const options = { host: url.hostname, port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: Number(url.pathname.slice(1) || 0), maxRetriesPerRequest: null,
    enableReadyCheck: true, connectTimeout: 10000,
    retryStrategy: attempts => Math.min(attempts * 500, 5000) };
  if (url.protocol === 'rediss:') options.tls = {};
  return options;
}

async function publishPendingAudioJobs() {
  if (publishingAudioJobs || !db || !audioQueue) return;
  publishingAudioJobs = true;
  try {
    for (const job of await db.publishedAudioJobs()) {
      const activeJob = await audioQueue.getJob(job.job_id);
      if (!activeJob) await db.markAudioJobForRetry(job.audio_id);
      else if (await activeJob.getState() === 'completed') await db.completeAudioJob(job.audio_id);
    }
    for (const job of await db.pendingAudioJobs()) {
      const existing = await audioQueue.getJob(job.job_id);
      if (existing) {
        if (await existing.getState() === 'failed') {
          // بيانات جديدة لو المدير طلب إعادة التفريغ من الموقع
          await existing.updateData(job.payload).catch(() => {});
          await existing.retry('failed', { resetAttemptsMade: true });
        }
      } else {
        await audioQueue.add('download-transcribe-audio', job.payload, {
          jobId: job.job_id, attempts: 6,
          backoff: { type: 'exponential', delay: 20000 },
        removeOnComplete: true, removeOnFail: 1000
        });
      }
      await db.markAudioJobPublished(job.job_id);
    }
  } catch (err) { console.error('[Queue] Could not publish pending audio jobs:', err.message); }
  finally { publishingAudioJobs = false; }
}

async function initializeServices() {
  db = require('./database');
  db.setAudioTimestampCutoff(audioTimestampCutoff);
  await db.initialize();
  getGemini();
  const connection = redisConnectionOptions();
  audioQueue = new Queue('whatsi-audio', { connection });
  await audioQueue.waitUntilReady();
  await purgeExpiredData();
  const staleAudioJobIds = await db.discardAudioJobsBefore(new Date(audioTimestampCutoff * 1000));
  for (const jobId of staleAudioJobIds) {
    try {
      const job = await audioQueue.getJob(jobId);
      if (job && await job.getState() !== 'active') await job.remove();
    } catch (err) {
      console.warn('[Retention] Could not remove pre-start audio job:', err.message);
    }
  }
  audioWorker = new Worker('whatsi-audio', processAudioJob, {
    connection, concurrency: Math.max(1, Math.min(4, Number(process.env.AUDIO_CONCURRENCY || 2)))
  });
  audioWorker.on('failed', (job, err) => {
    console.error(`[Queue] Audio job ${job?.id} failed:`, err.message);
    // لا نعيد المحاولة للأبد: ملف اتمسح من واتساب ومحدش قدر يجيبه، أو فشل بعد كذا جولة = نوقف ونسجل السبب.
    const permanent = err.name === 'UnrecoverableError' || /HTTP (?:403|404|410)|No download URL|bad decrypt|empty or invalid/i.test(err.message);
    if (!job || (!permanent && job.attemptsMade < Number(job.opts.attempts || 1))) return;
    const handler = permanent
      ? db.markAudioJobFailed(job.data.audioId, err.message)
      : db.markAudioJobForRetry(job.data.audioId, AUDIO_MAX_ROUNDS, err.message);
    handler.then(publishPendingAudioJobs).catch(dbErr => console.error('[Queue] Could not reschedule failed audio:', dbErr.message));
  });
  audioWorker.on('error', err => console.error('[Queue] Worker connection error:', err.message));
  await audioWorker.waitUntilReady();
  await publishPendingAudioJobs();
  outboxTimer = setInterval(publishPendingAudioJobs, 2000);
  retentionTimer = setInterval(() => {
    purgeExpiredData().catch(err => console.error('[Retention] Automatic cleanup failed:', err.message));
  }, 10 * 60 * 1000);
  startDailyReportScheduler();
  console.log('[Main] PostgreSQL and BullMQ/Redis are ready.');
}

// ===== استقبال الرسائل من الـ Webviews (عبر IPC) =====

/**
 * يستقبل رسالة واتساب ملتقطة من الـ preload script ويحفظها في PostgreSQL.
 */
// ─── طابور إعادة الحفظ: لو الحفظ في القاعدة فشل (ضغط أو انقطاع) الرسالة متضيعش ─────────
// الرسايل اللي فشل حفظها بتتكتب في ملف على الجهاز وبتتعاد كل 15 ثانية، حتى بعد إعادة تشغيل البرنامج.
const PENDING_SAVES_FILE = path.join(app.getPath('userData'), 'pending-saves.json');
const FAILED_SAVES_FILE = path.join(app.getPath('userData'), 'failed-saves.jsonl');
const PENDING_MAX_TRIES = 5760; // يوم كامل من المحاولات كل 15 ثانية
let pendingSaves = [];
try { pendingSaves = JSON.parse(fs.readFileSync(PENDING_SAVES_FILE, 'utf-8')) || []; } catch (_) { pendingSaves = []; }
if (pendingSaves.length) console.log(`[Main] ${pendingSaves.length} captured items waiting to be saved again.`);
function persistPendingSaves() {
  try {
    if (pendingSaves.length) fs.writeFileSync(PENDING_SAVES_FILE, JSON.stringify(pendingSaves));
    else if (fs.existsSync(PENDING_SAVES_FILE)) fs.unlinkSync(PENDING_SAVES_FILE);
  } catch (err) { console.error('[Main] Could not write pending saves file:', err.message); }
}
function queueFailedSave(kind, data, err) {
  pendingSaves.push({ kind, data, tries: 0, firstError: String(err && err.message || err), at: Date.now() });
  persistPendingSaves();
  console.warn(`[Main] ${kind} save failed, queued for retry (${pendingSaves.length} waiting):`, err && err.message);
}
function saveCaptured(kind, data) {
  if (kind === 'change') return saveMessageChange(data);
  return kind === 'audio' ? db.captureAudio(data) : db.saveMessage(data);
}
// رسالة اتمسحت أو اتعدلت: النص الأصلي بيفضل متسجل، وبنسجل التغيير. لو السيلز مسح رسالة → تنبيه للمدير.
async function saveMessageChange(data) {
  const row = await db.recordMessageChange(data);
  if (row && row.sender === 'sales') {
    const verb = data.kind === 'deleted' ? 'مسح' : 'عدّل';
    const student = row.customerName || 'طالب';
    await db.createManagerAlert({
      kind: data.kind === 'deleted' ? 'sales_deleted' : 'sales_edited',
      accountId: data.accountId, accountName: row.accountName || data.accountName || '', chatId: row.chat_id,
      dedupeKey: `${data.kind}:${data.accountId}:${data.messageId}:${row.new_text || ''}`,
      title: `🗑️ ${row.accountName || data.accountName || 'السيلز'} ${verb} رسالة في شات ${student}`,
      detail: data.kind === 'deleted'
        ? `الرسالة اللي اتمسحت: «${String(row.old_text || '(مكانتش متسجلة)').slice(0, 300)}»`
        : `كانت: «${String(row.old_text || '').slice(0, 200)}» وبقت: «${String(row.new_text || '').slice(0, 200)}»`
    });
  }
  return row ? row.id : true;
}
let retryingSaves = false;
async function retryPendingSaves() {
  if (retryingSaves || !db || !pendingSaves.length) return;
  retryingSaves = true;
  let saved = 0;
  try {
    const batch = pendingSaves.splice(0, 200);
    const keep = [];
    for (let i = 0; i < batch.length; i++) {
      const item = batch[i];
      try {
        await saveCaptured(item.kind, item.data);
        saved++;
      } catch (err) {
        item.tries++;
        item.lastError = String(err && err.message || err);
        if (item.tries >= PENDING_MAX_TRIES) {
          try { fs.appendFileSync(FAILED_SAVES_FILE, JSON.stringify(item) + '\n'); } catch (_) {}
          console.error('[Main] Gave up saving item after a day of retries; written to failed-saves.jsonl');
        } else keep.push(item);
        // القاعدة لسه واقعة: نوقف الجولة دي ونرجع الباقي زي ما هو
        if (i < batch.length - 1 && /connect|timeout|ECONN|pool|closed|terminat/i.test(item.lastError)) { keep.push(...batch.slice(i + 1)); break; }
      }
    }
    pendingSaves = keep.concat(pendingSaves);
    persistPendingSaves();
    if (saved) {
      console.log(`[Main] Re-saved ${saved} queued items (${pendingSaves.length} still waiting).`);
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('message-count-updated');
      publishPendingAudioJobs().catch(() => {});
    }
  } finally {
    retryingSaves = false;
  }
}
setInterval(() => { retryPendingSaves().catch(err => console.error('[Main] retryPendingSaves:', err.message)); }, 15000);

ipcMain.on('new-message-captured', async (event, messageData) => {
  if (!db) { queueFailedSave('message', messageData, 'database not ready yet'); return; }

  console.log(`[Main] ← new-message-captured from: ${messageData.accountName} | customer: ${messageData.customerName} | sender: ${messageData.sender} | text: "${(messageData.text||'').substring(0,60)}"`);
  
  try {
    const savedId = await db.saveMessage(messageData);
    
    if (savedId) {
      console.log(`[Main] Message saved [${messageData.accountName}] ${messageData.sender}: "${messageData.text.substring(0, 50)}..."`);
      
      // إخطار الواجهة بالرسالة الجديدة (لتحديث العداد)
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('message-count-updated');
      }
    } else {
      console.log(`[Main] Message ignored as duplicate or outside retention [${messageData.accountName}] ${messageData.sender} at ${messageData.timestamp}.`);
    }
  } catch (err) {
    queueFailedSave('message', messageData, err);
  }
});

ipcMain.on('message-changed', async (_event, data = {}) => {
  if (!data || typeof data.messageId !== 'string' || !['deleted', 'edited'].includes(data.kind)) return;
  if (!db) { queueFailedSave('change', data, 'database not ready yet'); return; }
  try {
    await saveMessageChange(data);
    console.log(`[Main] message ${data.kind} [${data.accountName}] ${data.messageId}`);
  } catch (err) {
    queueFailedSave('change', data, err);
  }
});

// A resolved WhatsApp LID→phone mapping also repairs prior records for that chat.
ipcMain.on('customer-phone-resolved', async (_event, data = {}) => {
  if (!db || typeof data.accountId !== 'string' || typeof data.chatId !== 'string' || typeof data.customerPhone !== 'string') return;
  try {
    const updated = await db.updateCustomerPhoneForChat(data.accountId, data.chatId, data.customerPhone);
    if (updated && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('message-count-updated');
    }
  } catch (err) {
    console.warn('[Main] Could not update resolved customer phone:', err.message);
  }
});

// تحديث حالة القراءة (Seen) عند قيام السيلز بالنقر أو قراءة المحادثة في واتساب
ipcMain.on('chat-unread-updated', async (_event, data = {}) => {
  if (!db || !data.accountId || !data.chatId) return;
  try {
    await db.recordSalesChatSeen(data.accountId, data.chatId, Number(data.unreadCount) || 0, data.timestamp || new Date().toISOString());
  } catch (err) {
    console.warn('[Main] Could not update sales chat seen:', err.message);
  }
});

/**
 * نبضة حياة من الـ preload script.
 */
const lastUptimeBucket = new Map();
ipcMain.on('preload-heartbeat', (event, data) => {
  if (!data || !data.accountId) return;
  if (data.connected && db && typeof db.recordAccountUptime === 'function') {
    const bucket = Math.floor(Date.now() / 300000);
    if (lastUptimeBucket.get(data.accountId) !== bucket) {
      lastUptimeBucket.set(data.accountId, bucket);
      db.recordAccountUptime(data.accountId).catch(err => {
        lastUptimeBucket.delete(data.accountId);
        console.warn('[Main] Could not record uptime:', err.message);
      });
    }
  }

  const key = String(data.accountId);
  const snapshot = {
    accountName: data.accountName || webviewInfoMap.get(event.sender.id)?.accountName || key,
    status: data.captureHookStatus || 'unknown',
    collectionHooked: Boolean(data.collectionHooked),
    wsIntercepted: Boolean(data.wsIntercepted),
    dispatchedMessageCount: Number(data.dispatchedMessageCount) || 0,
    dispatchedAudioCount: Number(data.dispatchedAudioCount) || 0,
    lastDispatchedAt: data.lastDispatchedAt || 'never',
  };
  const previous = captureHeartbeatState.get(key);
  if (!previous || Object.keys(snapshot).some(field => snapshot[field] !== previous[field])) {
    console.log(
      `[Capture Health] account=${snapshot.accountName} (${key}) status=${snapshot.status}` +
      ` hooked=${snapshot.collectionHooked} ws=${snapshot.wsIntercepted}` +
      ` text_sent=${snapshot.dispatchedMessageCount} audio_sent=${snapshot.dispatchedAudioCount}` +
      ` last_sent=${snapshot.lastDispatchedAt}`
    );
    captureHeartbeatState.set(key, snapshot);
  }
});

// ===== استقبال الرسائل الصوتية من الـ Webviews =====

// مجلد حفظ ملفات الصوت
const AUDIO_DIR = path.join(app.getPath('userData'), 'audio_messages');

function deleteAudioFiles(audioFiles = []) {
  const audioDirectory = path.resolve(AUDIO_DIR);
  for (const audioFile of audioFiles) {
    const fullPath = path.resolve(audioFile);
    const relativePath = path.relative(audioDirectory, fullPath);
    if (!relativePath || relativePath.startsWith(`..${path.sep}`) || relativePath === '..' || path.isAbsolute(relativePath)) continue;
    try { fs.unlinkSync(fullPath); } catch (fileErr) {
      if (fileErr.code !== 'ENOENT') console.warn('[Retention] Could not delete audio file:', fileErr.message);
    }
  }
}

async function purgeExpiredData() {
  const result = await db.purgeExpiredData();
  deleteAudioFiles(result.audioFiles);
  if (audioQueue) {
    for (const audioId of result.audioIds) {
      try {
        const job = await audioQueue.getJob('audio-' + audioId);
        if (job && await job.getState() !== 'active') await job.remove();
      } catch (err) {
        console.warn('[Retention] Could not remove expired audio job:', err.message);
      }
    }
  }
  if (result.messages || result.audio) {
    console.log(`[Retention] Deleted expired data: ${result.messages} text and ${result.audio} audio messages.`);
  }
  return result;
}

/**
 * ينشئ مجلد الصوت عند الحاجة.
 */
function ensureAudioDir() {
  if (!fs.existsSync(AUDIO_DIR)) {
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
    console.log('[Main] Created audio directory:', AUDIO_DIR);
  }
}

/**
 * يستقبل ملف صوت (ArrayBuffer) من preload، يحفظه OGG، ثم يُطلق تحليل Gemini.
 */
// تقدم سحب السجل القديم من كل حساب → يتعرض في واجهة التطبيق.
ipcMain.on('history-backfill-progress', (_event, progress) => {
  if (progress?.status === 'done' || progress?.status === 'error' || progress?.status === 'unavailable') {
    console.log(`[History] ${progress.accountName || progress.accountId}: ${progress.status} ${progress.done || 0}/${progress.total || 0} chats, ${progress.messages || 0} older messages`);
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('history-backfill-progress', progress);
});

// طلب يدوي من الواجهة: اسحب السجل الكامل للحساب ده من جديد.
ipcMain.on('request-history-backfill', (_event, { webContentsId }) => {
  try {
    const wc = require('electron').webContents.fromId(webContentsId);
    if (wc && !wc.isDestroyed()) wc.executeJavaScript('window.__whatsiBackfillHistory && window.__whatsiBackfillHistory(true)').catch(() => {});
  } catch (err) {
    console.error('[History] Could not start backfill:', err.message);
  }
});

// طلب ملف فويس من الـ webview بتاع الحساب، والرد بييجي على fetch-audio-response.
const pendingAudioFetches = new Map();
let audioFetchSeq = 0;
ipcMain.on('fetch-audio-response', (_event, data = {}) => {
  const pending = pendingAudioFetches.get(data.requestId);
  if (!pending) return;
  pendingAudioFetches.delete(data.requestId);
  clearTimeout(pending.timer);
  if (data.error || !data.data) pending.reject(new Error(data.error || 'لا يوجد ملف'));
  else pending.resolve(Buffer.from(data.data));
});

function fetchAudioThroughWhatsApp(accountId, messageId) {
  if (!messageId || String(messageId).startsWith('fallback:')) return Promise.reject(new Error('معرّف الرسالة غير متاح'));
  const { webContents } = require('electron');
  let target = null;
  for (const [wcId, info] of webviewInfoMap) {
    if (info.accountId === accountId) {
      const wc = webContents.fromId(wcId);
      if (wc && !wc.isDestroyed()) { target = wc; break; }
    }
  }
  if (!target) return Promise.reject(new Error('حساب الواتساب ده مش مفتوح في التطبيق'));
  const requestId = `fa-${++audioFetchSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pendingAudioFetches.delete(requestId); reject(new Error('واتساب ويب ما ردّش خلال 90 ثانية')); }, 90000);
    pendingAudioFetches.set(requestId, { resolve, reject, timer });
    target.send('fetch-audio-request', { requestId, messageId });
  });
}

// ─── سحب شات كامل من واتساب لما الموقع يطلبه ──────────────────────────────────
const pendingResyncs = new Map();
let resyncSeq = 0;
ipcMain.on('resync-chat-response', (_event, data = {}) => {
  const pending = pendingResyncs.get(data.requestId);
  if (!pending) return;
  pendingResyncs.delete(data.requestId);
  clearTimeout(pending.timer);
  if (data.error) pending.reject(new Error(data.error));
  else pending.resolve(data);
});
function webContentsForAccount(accountId) {
  const { webContents } = require('electron');
  for (const [wcId, info] of webviewInfoMap) {
    if (info.accountId === accountId) {
      const wc = webContents.fromId(wcId);
      if (wc && !wc.isDestroyed()) return wc;
    }
  }
  return null;
}
function resyncChatThroughWhatsApp(accountId, chatId) {
  const target = webContentsForAccount(accountId);
  if (!target) return Promise.reject(new Error('حساب الواتساب ده مش مفتوح في التطبيق'));
  const requestId = `rs-${++resyncSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pendingResyncs.delete(requestId); reject(new Error('واتساب ما خلصش سحب الشات في 10 دقايق')); }, 10 * 60000);
    pendingResyncs.set(requestId, { resolve, reject, timer });
    target.send('resync-chat-request', { requestId, chatId });
  });
}
let chatSyncBusy = false;
async function processChatSyncRequests() {
  if (chatSyncBusy || !db) return;
  const openAccounts = [...new Set([...webviewInfoMap.values()].map(i => i.accountId).filter(Boolean))];
  if (!openAccounts.length) return;
  chatSyncBusy = true;
  try {
    const requests = await db.takeChatSyncRequests(openAccounts);
    for (const r of requests) {
      try {
        const result = await resyncChatThroughWhatsApp(r.account_id, r.chat_id);
        // نستنى الحفظ يخلص قبل ما نقول للموقع إن الشات جاهز
        await new Promise(resolve => setTimeout(resolve, 3000));
        await db.finishChatSync(r.id, { result });
        console.log(`[Main] Chat resync ${r.chat_id}: ${result.checked} messages checked, complete=${result.complete}`);
      } catch (err) {
        await db.finishChatSync(r.id, { error: err.message }).catch(() => {});
        console.warn(`[Main] Chat resync failed ${r.chat_id}:`, err.message);
      }
    }
  } catch (err) {
    console.warn('[Main] processChatSyncRequests:', err.message);
  } finally {
    chatSyncBusy = false;
  }
}
setInterval(() => { processChatSyncRequests(); }, 10000);

ipcMain.on('capture-error', (_event, data = {}) => {
  console.error(`[Capture] ${data.kind || 'message'} capture failed in ${data.accountId || '?'}:`, data.error || '');
});

ipcMain.on('new-audio-captured', async (_event, data) => {
  if (!db) { queueFailedSave('audio', data, 'database not ready yet'); return; }
  let result;
  try {
    result = await db.captureAudio(data);
  } catch (err) {
    queueFailedSave('audio', data, err);
    return;
  }
  try {
    await publishPendingAudioJobs();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('message-count-updated');
    }
    if (result.inserted) console.log('[Main] Audio metadata saved:', result.id);
  } catch (err) {
    console.error('[Main] Error capturing audio:', err.message);
  }
});

async function processAudioJob(job) {
  const data = job.data;
  const existingRecord = await db.getAudioJobState(data.audioId);
  if (!existingRecord) return { deleted: true };
  if (Date.now() - new Date(existingRecord.timestamp).getTime() >= DATA_RETENTION_MS) return { expired: true };
  if (existingRecord.transcript !== null) {
    await db.completeAudioJob(data.audioId);
    return { alreadyTranscribed: true };
  }
  ensureAudioDir();
  let filePath = existingRecord.file_path && fs.existsSync(existingRecord.file_path) ? existingRecord.file_path : null;
  if (!filePath && data.mediaKey && (data.directPath || data.mediaUrl)) {
    let decrypted;
    try {
      decrypted = await downloadAndDecryptAudio(data);
    } catch (err) {
      if (!/HTTP (?:403|404|410)/.test(err.message)) throw err;
      // الرابط المباشر خلص → نخلي واتساب ويب يجيب الفويس (ويطلب من الموبايل يعيد رفعه لو لازم).
      const messageId = existingRecord.message_id;
      const accountId = existingRecord.account_id || data.accountId;
      try {
        decrypted = await fetchAudioThroughWhatsApp(accountId, messageId);
        console.log(`[Main] Audio ${data.audioId} fetched through WhatsApp Web after ${err.message}`);
      } catch (fallbackErr) {
        throw new UnrecoverableError(`${err.message}; WhatsApp Web: ${fallbackErr.message}`);
      }
    }
    if (!decrypted || decrypted.length <= 100) throw new Error('Downloaded audio is empty or invalid');
    filePath = path.join(AUDIO_DIR, 'audio_' + data.audioId + '.ogg');
    const tempPath = filePath + '.tmp';
    fs.writeFileSync(tempPath, decrypted);
    fs.renameSync(tempPath, filePath);
    await db.updateAudioFilePath(data.audioId, filePath);
  } else if (!filePath && data.buffer && Array.isArray(data.buffer) && data.buffer.length > 100) {
    filePath = path.join(AUDIO_DIR, 'audio_' + data.audioId + '.ogg');
    fs.writeFileSync(filePath, Buffer.from(data.buffer));
    await db.updateAudioFilePath(data.audioId, filePath);
  }
  // إعادة تفريغ طلبها المدير ومفيش رابط تحميل محفوظ: نخلي واتساب ويب يجيب الفويس من الرسالة نفسها
  if (!filePath && data.manualRetry && existingRecord.message_id) {
    const decrypted = await fetchAudioThroughWhatsApp(existingRecord.account_id || data.accountId, existingRecord.message_id);
    if (!decrypted || decrypted.length <= 100) throw new Error('Downloaded audio is empty or invalid');
    filePath = path.join(AUDIO_DIR, 'audio_' + data.audioId + '.ogg');
    fs.writeFileSync(filePath, decrypted);
    await db.updateAudioFilePath(data.audioId, filePath);
  }
  if (!filePath) {
    await db.completeAudioJob(data.audioId);
    return { metadataOnly: true };
  }
  // Re-check after download so an expired queued job cannot spend money on Gemini.
  if (!await db.getAudioJobState(data.audioId)) {
    deleteAudioFiles([filePath]);
    return { expired: true };
  }
  const result = await getGemini().transcribeAudio(filePath, data.sender, data.accountName, data.customerName, data.accountId, data.mimetype);
  if (!result.success) throw new Error(result.error || 'Audio transcription failed');
  await db.updateAudioTranscript(data.audioId, result.transcript, result.toneAnalysis);
  await db.completeAudioJob(data.audioId);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('message-count-updated');
  }
  console.log('[Queue] Audio transcribed:', job.id);
  return { success: true };
}
/**
 * تنزيل وفك تشفير ملف صوتي من سيرفر واتساب
 * الخوارزمية: HKDF(SHA-256) → AES-256-CBC
 */
async function downloadAndDecryptAudio(data) {
  const https  = require('https');
  const crypto = require('crypto');

  // ─── 1. بناء URL التنزيل ──────────────────────────────────────────────────
  // directPath مثل: /v/t62.7118-24/filename.enc?ccb=... — بنجرب كل الروابط المتاحة بالترتيب.
  const candidates = [...new Set([
    data.directPath ? `https://mmg.whatsapp.net${data.directPath}` : null,
    data.mediaUrl || null
  ].filter(Boolean))];
  if (!candidates.length) throw new Error('No download URL available');

  let encBuffer = null;
  let lastError = null;
  for (const downloadUrl of candidates) {
    try {
      console.log(`[Main] Downloading audio from: ${downloadUrl.slice(0, 80)}...`);
      encBuffer = await downloadEncryptedMedia(downloadUrl);
      break;
    } catch (err) {
      lastError = err;
    }
  }
  if (!encBuffer) throw lastError || new Error('No download URL available');
  return decryptWhatsAppAudio(encBuffer, data.mediaKey);
}

function downloadEncryptedMedia(downloadUrl) {
  const https = require('https');
  return new Promise((resolve, reject) => {
    const req = https.get(downloadUrl, {
      headers: {
        'User-Agent': 'WhatsApp/2.24.6.77 Mozilla/5.0',
        'Origin':  'https://web.whatsapp.com',
        'Referer': 'https://web.whatsapp.com/',
      },
      timeout: 15000,
    }, (res) => {
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode} from WhatsApp server`));
        return;
      }
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end',  () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Download timeout')); });
  });
}

function decryptWhatsAppAudio(encBuffer, mediaKey) {
  const crypto = require('crypto');
  console.log(`[Main] Downloaded ${encBuffer.length} bytes (encrypted)`);

  // ─── 3. فك التشفير بـ HKDF + AES-256-CBC ────────────────────────────────
  // mediaKey هو base64
  const mediaKeyBytes = Buffer.from(mediaKey, 'base64');

  // HKDF لتوسيع الـ key لـ 112 بايت
  // info: "WhatsApp Audio Keys" للصوت و PTT
  const mediaKeyExpanded = hkdfExpand(mediaKeyBytes, 112, 'WhatsApp Audio Keys');

  const iv         = mediaKeyExpanded.slice(0,  16);
  const cipherKey  = mediaKeyExpanded.slice(16, 48);
  // macKey = mediaKeyExpanded.slice(48, 80) — للتحقق فقط

  // إزالة الـ 10 bytes الأخيرة (MAC / HMAC)
  const ciphertext = encBuffer.slice(0, encBuffer.length - 10);

  const decipher = crypto.createDecipheriv('aes-256-cbc', cipherKey, iv);
  decipher.setAutoPadding(true);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  console.log(`[Main] Decrypted audio: ${decrypted.length} bytes`);

  return decrypted;
}

/**
 * HKDF Expand — توسيع المفتاح بـ SHA-256
 */
function hkdfExpand(inputKey, length, info) {
  const crypto = require('crypto');
  const salt   = Buffer.alloc(32, 0); // 32 bytes of zeros
  const infoBuffer = Buffer.from(info, 'utf-8');

  // Extract
  const prk = crypto.createHmac('sha256', salt).update(inputKey).digest();

  // Expand
  const result = Buffer.alloc(length);
  let prev     = Buffer.alloc(0);
  let offset   = 0;
  let counter  = 1;

  while (offset < length) {
    const hmac = crypto.createHmac('sha256', prk);
    hmac.update(prev);
    hmac.update(infoBuffer);
    hmac.update(Buffer.from([counter++]));
    prev = hmac.digest();
    const toCopy = Math.min(prev.length, length - offset);
    prev.copy(result, offset, 0, toCopy);
    offset += toCopy;
  }

  return result;
}

/**
 * الـ Renderer يطلب إرسال معلومات الحساب للـ webview.
 */
ipcMain.on('register-webview', (event, { webContentsId, accountId, accountName }) => {
  webviewInfoMap.set(webContentsId, { accountId, accountName });
  
  // إرسال معلومات الحساب للـ preload script داخل الـ webview
  try {
    const wc = require('electron').webContents.fromId(webContentsId);
    if (wc && !wc.isDestroyed()) {
      wc.send('set-account-info', { accountId, accountName, audioTimestampCutoff, historyCutoff });
      console.log(`[Main] Account info sent to webview: ${accountName} (${accountId})`);
      wc.executeJavaScript('typeof window.__whatsiSetAccount')
        .then(type => console.log(`[Capture Health] preload-api account=${accountName} (${accountId}) type=${type}`))
        .catch(err => console.warn(`[Capture Health] preload-api check failed for ${accountName} (${accountId}): ${err.message}`));
    }
  } catch (err) {
    console.error('[Main] Error sending account info to webview:', err);
  }
});

// ===== IPC Handlers للواجهة الرسومية =====

/**
 * جلب إحصائيات اليوم.
 */
ipcMain.handle('get-today-stats', async (event, { accountId, date, period } = {}) => {
  if (!db) return { accounts: 0, chats: 0, total_messages: 0 };
  return await db.getTodayStats(date || null, accountId || null, period || 'today');
});



// Keep a verbatim, database-backed copy for the report UI. Gemini may discuss
// the audio, but must never be the source of the transcript/tone shown here.





/** Generate a report once, then send only new/changed message events to Gemini. */

// التقرير اليومي: نفس كود الموقع (report-service) — مبني من تقييم الشاتات، من غير طلب Gemini منفصل.
let reportService = null;
function getReportService() {
  if (!reportService) {
    reportService = require('./report-service');
    reportService.setUserDataPath(app.getPath('userData'));
  }
  return reportService;
}
async function generateDailyReport(request = {}) {
  return getReportService().generateDailyReport(request);
}


ipcMain.handle('generate-daily-report', (_event, request) => generateDailyReport(request));

function readConfiguredSalesAccounts() {
  try {
    const filePath = getAccountsFilePath();
    if (!fs.existsSync(filePath)) return [];
    const value = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return Array.isArray(value) ? value.filter(account => account && account.id && account.name) : [];
  } catch (error) {
    console.error('[Daily Reports] Could not read configured accounts:', error.message);
    return [];
  }
}

function getSettingsFilePath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  try {
    const p = getSettingsFilePath();
    if (!fs.existsSync(p)) return { excludedPhones: [] };
    return JSON.parse(fs.readFileSync(p, 'utf-8'));
  } catch (e) {
    return { excludedPhones: [] };
  }
}

function saveSettings(settings) {
  try {
    const p = getSettingsFilePath();
    fs.writeFileSync(p, JSON.stringify(settings, null, 2), 'utf-8');
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

function getExcludedPhonesNormalized() {
  const s = loadSettings();
  const list = Array.isArray(s.excludedPhones) ? s.excludedPhones : [];
  const set = new Set();
  for (const item of list) {
    const digits = String(item || '').replace(/\D/g, '');
    if (digits) {
      set.add(digits);
      if (/^01[0125]\d{8}$/.test(digits)) set.add('20' + digits.slice(1));
      if (/^1[0125]\d{8}$/.test(digits)) set.add('20' + digits);
      if (digits.startsWith('20') && digits.length === 12) set.add('0' + digits.slice(2));
    }
  }
  return set;
}


async function runAutomaticPreviousDayReports() {
  if (!db || automaticReportsRunning) return;
  automaticReportsRunning = true;
  const cairoToday = db.getLocalDateString();
  for (const date of automaticReportsCompleted.keys()) if (date !== cairoToday) automaticReportsCompleted.delete(date);
  for (const [accountId, retryState] of automaticReportRetry.entries()) if (retryState.date !== cairoToday) automaticReportRetry.delete(accountId);
  const completed = automaticReportsCompleted.get(cairoToday) || new Set();
  automaticReportsCompleted.set(cairoToday, completed);
  try {
    const accounts = readConfiguredSalesAccounts();
    for (const account of accounts) {
      if (completed.has(account.id)) continue;
      const retry = automaticReportRetry.get(account.id);
      if (retry && retry.date === cairoToday && retry.nextAttemptAt > Date.now()) continue;
      try {
        const result = await generateDailyReport({ accountId: account.id, period: 'yesterday', allowEmpty: true });
        if (!result.success) throw new Error(result.error || 'لم يكتمل إنشاء التقرير');
        completed.add(account.id);
        automaticReportRetry.delete(account.id);
        console.log(`[Daily Reports] Yesterday report ready for ${account.name} (${shiftDateByDays(cairoToday, -1)}${result.cached ? ', reused saved report' : ''}).`);
      } catch (error) {
        const attempts = (retry && retry.date === cairoToday ? retry.attempts : 0) + 1;
        const delayMs = Math.min(4 * 60 * 60 * 1000, 5 * 60 * 1000 * (2 ** Math.min(attempts - 1, 6)));
        automaticReportRetry.set(account.id, { date: cairoToday, attempts, nextAttemptAt: Date.now() + delayMs });
        console.error(`[Daily Reports] Could not create yesterday report for ${account.name}; retry ${attempts} in ${Math.round(delayMs / 60000)} min:`, error.message);
      }
    }
  } finally {
    automaticReportsRunning = false;
  }
}

function startDailyReportScheduler() {
  // Run once on startup to catch a missed midnight, then check periodically.
  runAutomaticPreviousDayReports().catch(error => console.error('[Daily Reports] Scheduler failed:', error.message));
  dailyReportTimer = setInterval(() => {
    runAutomaticPreviousDayReports().catch(error => console.error('[Daily Reports] Scheduler failed:', error.message));
  }, 5 * 60 * 1000);
}

ipcMain.handle('get-monthly-sales-scores', async (_event, { month, accountId } = {}) => {
  if (!db) return [];
  return db.getMonthlySalesScores(month || db.getLocalDateString().slice(0, 7), accountId || null);
});

/**
 * جلب الأرقام المميزة من DB (للتشخيص)
 */
ipcMain.handle('debug-customer-names', async () => {
  if (!db) return [];
  const result = await db.getPool().query(`SELECT DISTINCT customer_name FROM messages WHERE timestamp >= NOW() - INTERVAL '${DATA_RETENTION_DAYS} days' LIMIT 30`);
  return result.rows;
});

/**
 * اختبار الاتصال بـ Gemini API.
 */
ipcMain.handle('test-gemini-connection', async () => {
  return await getGemini().testConnection();
});

/**
 * جلب رسائل اليوم لعرضها في الواجهة (للاطمئنان على التسجيل).
 */
ipcMain.handle('get-today-messages-preview', async (event, { accountId, period } = {}) => {
  if (!db) return [];
  const messages = await db.getTodayMessages(accountId, null, period || 'today');
  return messages.slice(-50); // آخر 50 رسالة فقط
});



/**
 * مسح رسائل اليوم
 */
ipcMain.handle('clear-today-messages', async (event, { date, accountId } = {}) => {
  if (!db) return { success: false, error: 'قاعدة البيانات غير متاحة' };
  try {
    const result = await db.clearTodayMessages(date || null, accountId || null);
    deleteAudioFiles(result.audioFiles);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('message-count-updated');
    }
    const { audioFiles, ...counts } = result;
    return { success: true, ...counts };
  } catch (err) {
    return { success: false, error: err.message };
  }
});


// ===== حفظ الحسابات في ملف دائم =====

function getAccountsFilePath() {
  return path.join(app.getPath('userData'), 'accounts.json');
}

ipcMain.handle('load-accounts', async () => {
  try {
    const filePath = getAccountsFilePath();
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('[Main] Error loading accounts:', err);
    return [];
  }
});

ipcMain.handle('save-accounts', async (event, accounts) => {
  try {
    const filePath = getAccountsFilePath();
    fs.writeFileSync(filePath, JSON.stringify(accounts, null, 2), 'utf-8');
    return { success: true };
  } catch (err) {
    console.error('[Main] Error saving accounts:', err);
    return { success: false, error: err.message };
  }
});

ipcMain.handle('load-settings', async () => loadSettings());
ipcMain.handle('save-settings', async (_event, settings) => saveSettings(settings));

// ===== App Lifecycle =====



// فتح DevTools للـ webview (للـ debugging)
ipcMain.on('open-webview-devtools', (event, { webContentsId }) => {
  try {
    const wc = require('electron').webContents.fromId(webContentsId);
    if (wc && !wc.isDestroyed()) {
      wc.openDevTools({ mode: 'detach' });
      console.log('[Main] Opened DevTools for webview:', webContentsId);
    }
  } catch (err) {
    console.error('[Main] Error opening DevTools:', err);
  }
});

// ===== دالة ضبط صلاحيات session واتساب =====
// تُستدعى من Main Process لكل session خاص بحساب
function setupWhatsAppSession(partitionName) {
  const sess = session.fromPartition(partitionName);

  sess.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const ok = permissionAllowed(webContents, permission, details?.requestingUrl, details);
    if (!ok) console.warn(`[Security] denied permission "${permission}" for ${String(details?.requestingUrl || '').slice(0, 120)}`);
    callback(ok);
  });
  sess.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) =>
    permissionAllowed(webContents, permission, requestingOrigin, details));
}

// استقبال طلب إعداد session من الـ renderer عند إنشاء كل webview
ipcMain.on('setup-whatsapp-session', (event, { partition } = {}) => {
  try {
    if (typeof partition !== 'string' || !/^persist:[\w-]{1,80}$/.test(partition)) return;
    setupWhatsAppSession(partition);
  } catch (err) {
    console.error('[Main] Error setting up session:', err);
  }
});

app.whenReady().then(async () => {
  try {
    await initializeServices();
    createWindow();
  } catch (err) {
    console.error('[Main] Startup failed:', err);
    dialog.showErrorBox('تعذر تشغيل whatsi Z-ray', 'تأكد من إعداد PostgreSQL وRedis في ملف .env وأن الخدمتين تعملان.\n\n' + err.message);
    app.quit();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let shuttingDown = false;
app.on('before-quit', event => {
  if (shuttingDown) return;
  event.preventDefault();
  shuttingDown = true;
  if (outboxTimer) clearInterval(outboxTimer);
  if (retentionTimer) clearInterval(retentionTimer);
  if (dailyReportTimer) clearInterval(dailyReportTimer);
  Promise.allSettled([
    audioWorker?.close(), audioQueue?.close(), db?.close()
  ]).finally(() => app.quit());
});
