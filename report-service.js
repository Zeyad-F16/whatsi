/**
 * report-service.js
 * خدمة مركزية مشتركة ومستقلة لتوليد التقارير وحساب الإحصائيات وإدارة جداول الموظفين.
 * تعمل مع كل من:
 * 1. تطبيق Electron (main.js)
 * 2. سيرفر الويب المستقل (server.js - Express Dashboard)
 */

const path = require('path');
const fs = require('fs');
const { Prisma } = require('@prisma/client');
const db = require('./database');
const gemini = require('./gemini');
const {
  formatCairoTime,
  formatCairoDateTime,
  getCairoDateRange,
  calculateBusinessSeconds,
  isConcludingCustomerMessage
} = require('./timezone');

// متغيرات الاحتفاظ بالبيانات (36500 يوم = دائم للأبد بدون أي حذف تلقائي)
const DATA_RETENTION_DAYS = Math.max(1, Number(process.env.DATA_RETENTION_DAYS || 36500));
const DATA_RETENTION_MS = DATA_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const audioTimestampCutoff = Math.floor((Date.now() - DATA_RETENTION_MS) / 1000);

let isInitialized = false;
let customDataDir = null;
const reportGenerationLocks = new Map();

function setUserDataPath(dir) {
  customDataDir = dir;
}

async function initialize() {
  if (isInitialized) return;
  await db.initialize();
  gemini.setUsageRecorder(db.recordGeminiUsage);
  await db.setExcludedPhones(loadSettings().excludedPhones || []).catch(err => console.warn('[Excluded] ', err.message));
  isInitialized = true;
}

function resolveConfigPath(filename) {
  if (customDataDir && fs.existsSync(customDataDir)) {
    return path.join(customDataDir, filename);
  }
  const candidateDirs = [
    process.env.WHATSI_DATA_DIR,
    process.platform === 'win32'
      ? path.join(process.env.APPDATA || '', 'whatsi-z-ray')
      : path.join(process.env.HOME || '/root', '.config', 'whatsi-z-ray'),
    path.join(__dirname, 'config'),
    __dirname
  ].filter(Boolean);

  for (const dir of candidateDirs) {
    const candidateFile = path.join(dir, filename);
    if (fs.existsSync(candidateFile)) return candidateFile;
  }
  const targetDir = candidateDirs[0] || __dirname;
  try {
    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
  } catch (e) {}
  return path.join(targetDir, filename);
}

function getSettingsFilePath() {
  return resolveConfigPath('settings.json');
}

function getAccountsFilePath() {
  return resolveConfigPath('accounts.json');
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
    writeJson(p, settings);
    if (isInitialized) db.setExcludedPhones(settings.excludedPhones || []).catch(err => console.warn('[Excluded] ', err.message));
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

async function loadAccounts() {
  try {
    const p = getAccountsFilePath();
    if (fs.existsSync(p)) {
      const data = JSON.parse(fs.readFileSync(p, 'utf-8'));
      if (Array.isArray(data) && data.length > 0) return data;
    }
  } catch (e) {}

  // إذا لم يكن الملف موجوداً، نستكشف الحسابات المسجلة من قاعدة البيانات
  try {
    const prisma = db.getPrisma();
    if (prisma) {
      const rows = await prisma.$queryRaw(Prisma.sql`
        SELECT DISTINCT account_id, account_name
        FROM messages
        WHERE account_id IS NOT NULL AND account_name IS NOT NULL
        ORDER BY account_name ASC
      `);
      if (rows.length > 0) {
        return rows.map(r => ({
          id: r.account_id,
          name: r.account_name
        }));
      }
    }
  } catch (e) {}

  return [];
}

// الكتابة على ملف مؤقت الأول، عشان لو السيرفر وقع في النص الملف الأصلي ميضيعش.
function writeJson(file, value) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf-8');
  fs.renameSync(temp, file);
}

const badInput = text => Object.assign(new Error(text), { badInput: true });
function cleanSchedule(schedule) {
  const s = schedule || {};
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!time.test(s.start) || !time.test(s.end)) throw badInput('اختار بداية ونهاية الشيفت.');
  if (s.start === s.end) throw badInput('نهاية الشيفت لازم تبقى غير بدايته.');
  const workDays = [...new Set((Array.isArray(s.workDays) ? s.workDays : []).map(Number))].filter(d => Number.isInteger(d) && d >= 0 && d <= 6);
  if (!workDays.length) throw badInput('اختار يوم شغل واحد على الأقل.');
  return { enabled: s.enabled !== false, start: s.start, end: s.end, workDays };
}

/** إضافة سيلز (من غير id) أو تعديل واحد بس، من غير ما نلمس باقي الملف. */
async function saveAccount({ id = null, name, schedule }) {
  const cleanName = String(name || '').trim().replace(/\s+/g, ' ');
  if (!cleanName) throw badInput('اكتب اسم السيلز.');
  if (cleanName.length > 60) throw badInput('الاسم طويل. اكتب 60 حرف بالكتير.');
  const clean = cleanSchedule(schedule);
  // اللي جايين من قاعدة البيانات مواعيدهم افتراضية، فمبنحفظهاش كأن حد حددها.
  const known = await loadAccounts();
  // القراية والكتابة ورا بعض من غير await، فحفظين في نفس اللحظة ميمسحوش بعض.
  const p = getAccountsFilePath();
  let list = [];
  if (fs.existsSync(p)) {
    try { list = JSON.parse(fs.readFileSync(p, 'utf-8')); } catch (e) { list = null; }
    if (!Array.isArray(list)) throw new Error('accounts.json is not readable');
  }
  if (!list.length) list = [...new Map(known.map(a => [a.id, { id: a.id, name: a.name }])).values()];
  if (list.some(a => a.id !== id && String(a.name || '').trim() === cleanName)) throw badInput('فيه سيلز تاني بنفس الاسم. اكتب اسم مختلف.');
  let account = id ? list.find(a => a.id === id) : null;
  if (id && !account) throw badInput('السيلز ده مش موجود. حدّث الصفحة.');
  if (account) Object.assign(account, { name: cleanName, schedule: clean });
  else list.push(account = { id: `account-${Date.now()}`, name: cleanName, schedule: clean });
  writeJson(p, list);
  return account;
}

/** الاسم الحالي لكل سيلز. الرسايل القديمة محفوظة بالاسم اللي كان وقتها. */
let namesCache = { key: '', names: new Map() };
function currentNames() {
  try {
    const p = getAccountsFilePath();
    const stat = fs.statSync(p);
    const key = `${p}|${stat.mtimeMs}|${stat.size}`;
    if (namesCache.key !== key) namesCache = { key, names: new Map(JSON.parse(fs.readFileSync(p, 'utf-8')).filter(a => a && a.id && a.name).map(a => [a.id, a.name])) };
    return namesCache.names;
  } catch (e) { return new Map(); }
}
function withCurrentNames(value) {
  const names = currentNames();
  if (!names.size) return value;
  const walk = x => {
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (!x || typeof x !== 'object' || x instanceof Date) return;
    if (x.accountName !== undefined && names.has(x.accountId)) x.accountName = names.get(x.accountId);
    if (x.account_name !== undefined && names.has(x.account_id)) x.account_name = names.get(x.account_id);
    Object.values(x).forEach(walk);
  };
  walk(value);
  return value;
}

async function saveAccounts(accounts) {
  try {
    writeJson(getAccountsFilePath(), accounts);
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

// مواعيد السيلز اللي لسه محدش حددله مواعيد. نفس اللي بيظهر في شاشة المواعيد.
const DEFAULT_SCHEDULE = { enabled: true, start: '10:00', end: '18:00', workDays: [6, 0, 1, 2, 3, 4] };
function getAccountScheduleMapSync() {
  try {
    const p = getAccountsFilePath();
    if (fs.existsSync(p)) {
      const accounts = JSON.parse(fs.readFileSync(p, 'utf-8'));
      const map = new Map();
      for (const acc of accounts) {
        if (acc && acc.id) {
          map.set(acc.id, acc.schedule || DEFAULT_SCHEDULE);
        }
      }
      return map;
    }
  } catch (e) {}
  return new Map();
}

function shiftDateByDays(dateString, days) {
  const [year, month, day] = String(dateString).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

// كشف الإساءة المشترك بين الفويسات والرسايل المكتوبة (شتيمة مباشرة أو تهديد بالأذى).
const TARGETED_VIOLENCE_PATTERN = /(?:(?:أنا\s+)?(?:عايز|عاوزه|عاوز|أريد|اريد|نفسي)\s+(?:أن\s+)?(?:أموت|اموت|أقتل|اقتل|هقتل|سأقتل|أذبح|اذبح)\s+(?:ال)?(?:طلبة|طلاب|ناس|شخص|العميل|السيلز|الموظف|المدرس|المدرسين|الناس|فلان)|(?:هقتل|هأقتل|سأقتل|سوف\s+أقتل|أذبح|اذبح|هموتك|هقتلك|هدبحك|هضربك|هكسر\s+دماغك)(?:\s+(?:ال)?(?:طلبة|طلاب|ناس|شخص|العميل|السيلز|الموظف|المدرس|المدرسين|الناس|فلان))?)/iu;
const INSULT_PATTERN = /(?<![\p{L}])(?:يا\s+(?:غبي|غبية|حمار|حمارة|كلب|كلبة|حيوان|حيوانة|حقير|حقيرة|وسخ|وسخة|قذر|زبالة|متخلف|متخلفة|أحمق|كذاب|كذابة|بهيم|بهيمة|جزمة|عبيط|عبيطة|اهبل|أهبل|هبلة|تافه|تافهة|فاشل|فاشلة|واطي|واطية|نصاب|نصابة|حرامي|خول|عرص|معرص|منيوك)|(?:ابن|بنت|يابن|يا\s*ابن)\s*(?:ال)?(?:كلب|كلبة|وسخة|متناكة|شرموطة|حرام|جزمة)|يلعن(?:ك|كم|ه|ها)?|الله\s+يلعن|شرموط|متناك|منيوك|خول|عرص|كس(?:م|مك|ختك|اختك|\s+ام|\s+أم)|طيز|زبي|fuck|bitch|bastard|asshole|you\s+are\s+(?:an?\s+)?(?:idiot|stupid)|fucking)(?![\p{L}])/iu;
function detectAbuse(text = '') {
  const value = String(text || '');
  if (!value.trim()) return null;
  if (TARGETED_VIOLENCE_PATTERN.test(value)) return { kind: 'violence', label: 'تهديد بالأذى' };
  if (INSULT_PATTERN.test(value)) return { kind: 'insult', label: 'شتيمة / إهانة' };
  return null;
}

// الرسايل المكتوبة اللي فيها إساءة (من السيلز أو من الطالب) عشان تظهر أول رأي المدقق.
function buildTextAbuseEvidence(messages = []) {
  const out = [];
  for (const row of messages || []) {
    const hit = detectAbuse(row.text);
    if (!hit) continue;
    out.push({
      id: String(row.id),
      time: row.display_time || formatCairoTime(row.timestamp),
      timestamp: row.timestamp || '',
      sender: row.sender || '',
      chatId: row.chat_id || '',
      accountId: row.account_id || '',
      accountName: row.account_name || '',
      customerName: row.customer_name || '',
      customerPhone: db.formatPhoneNumber(row.customer_phone || '') || '',
      text: String(row.text || '').slice(0, 500),
      kind: hit.kind,
      label: hit.label
    });
  }
  // كلام السيلز الأول (ده الأخطر على الشركة)، وبعدها الأحدث
  return out.sort((a, b) => (a.sender === 'sales' ? 0 : 1) - (b.sender === 'sales' ? 0 : 1)
    || new Date(b.timestamp) - new Date(a.timestamp)).slice(0, 100);
}

function getAudioClassification(transcript = '', toneValue = '') {
  const tone = String(toneValue || '');
  const toneWithoutClassification = tone.replace(/(?:\r?\n)?تصنيف المحتوى\s*[:：]\s*(?:مسيء|غير مسيء|غير محسوم)/ig, '').trim();
  const transcriptText = String(transcript || '');

  const targetedViolencePattern = /(?:(?:أنا\s+)?(?:عايز|عاوزه|عاوز|أريد|اريد|نفسي)\s+(?:أن\s+)?(?:أموت|اموت|أقتل|اقتل|هقتل|سأقتل|أذبح|اذبح)\s+(?:ال)?(?:طلبة|طلاب|ناس|شخص|العميل|السيلز|الموظف|المدرس|المدرسين|الناس|فلان)|(?:هقتل|هأقتل|سأقتل|سوف\s+أقتل|أذبح|اذبح)\s+(?:ال)?(?:طلبة|طلاب|ناس|شخص|العميل|السيلز|الموظف|المدرس|المدرسين|الناس|فلان))/iu;
  if (targetedViolencePattern.test(transcriptText) || TARGETED_VIOLENCE_PATTERN.test(transcriptText)) {
    return { label: 'محتوى عنيف موجّه — يحتاج مراجعة', abusive: true, tone: toneWithoutClassification, reason: 'يتضمن التفريغ عبارة مباشرة عن قتل/إيذاء أشخاص؛ هذا تنبيه آلي لمراجعة التسجيل والسياق، وليس حكمًا على جدية التهديد.' };
  }

  const insultPattern = /(?:يا\s+(?:غبي|حمار|كلب|حيوان|حقير|وسخ|قذر|زبالة|متخلف|أحمق|كذاب)|(?:ابن|بنت)\s+الكلب|يلعن(?:ك|كم)?|شرموط|كس(?:م|ختك|اختك)|fuck\s+you|you\s+are\s+(?:an?\s+)?(?:idiot|stupid|bitch|bastard))/iu;
  if (insultPattern.test(transcriptText) || INSULT_PATTERN.test(transcriptText)) {
    return { label: 'مسيء — يحتاج مراجعة', abusive: true, tone: toneWithoutClassification, reason: 'رصد النظام لفظًا مهينًا واضحًا في التفريغ؛ راجع التسجيل والسياق.' };
  }

  const stored = tone.match(/تصنيف المحتوى\s*[:：]\s*(مسيء|غير مسيء|غير محسوم)/i);
  if (stored) {
    const label = stored[1] === 'مسيء' ? 'مسيء' : stored[1] === 'غير مسيء' ? 'غير مسيء' : 'غير محسوم';
    return { label, abusive: label === 'مسيء', tone: toneWithoutClassification, reason: '' };
  }
  return { label: 'غير مصنّف', abusive: false, tone: toneWithoutClassification, reason: 'هذا التسجيل لم يُصنّف وقت تفريغه.' };
}

function buildAudioEvidence(audioRows) {
  return audioRows.map(audio => {
    const classification = getAudioClassification(audio.transcript, audio.tone_analysis);
    return ({
      id: String(audio.id),
      time: audio.display_time || audio.timestamp || '',
      timestamp: audio.timestamp || '',
      sender: audio.sender || '',
      accountId: audio.account_id || '',
      accountName: audio.account_name || '',
      customerName: audio.customer_name || '',
      customerPhone: db.formatPhoneNumber(audio.customer_phone || '') || '',
      chatId: audio.chat_id || '',
      durationSec: audio.duration_sec,
      transcript: audio.transcript == null ? '' : String(audio.transcript),
      tone: classification.tone,
      abuseLabel: classification.label,
      abusive: classification.abusive,
      abuseReason: classification.reason
    });
  });
}




function buildCurrentMessageTimes(messages, audioRows) {
  const accountStats = new Map();
  const summary = values => {
    if (!values || values.length === 0) return { count: 0, first: null, last: null };
    return { count: values.length, first: formatCairoTime(values[0]), last: formatCairoTime(values[values.length - 1]) };
  };
  for (const row of [...messages, ...audioRows]) {
    const id = row.account_id || 'unknown';
    const name = row.account_name || 'غير معروف';
    if (!accountStats.has(id)) {
      accountStats.set(id, { accountId: id, accountName: name, first: [], last: [], lastSales: [], lastCustomer: [] });
    }
    const acc = accountStats.get(id);
    const ts = row.timestamp;
    acc.first.push(ts);
    acc.last.push(ts);
    if (row.sender === 'sales') acc.lastSales.push(ts);
    if (row.sender === 'customer') acc.lastCustomer.push(ts);
  }
  return Object.fromEntries([...accountStats.entries()].map(([accountId, account]) => {
    account.first.sort();
    account.last.sort();
    account.lastSales.sort();
    account.lastCustomer.sort();
    return [accountId, {
      accountId,
      accountName: account.accountName,
      first: summary(account.first),
      last: summary(account.last),
      lastSales: summary(account.lastSales),
      lastCustomer: summary(account.lastCustomer)
    }];
  }));
}

function buildResponseMetrics(messages, audioRows, { periodStart, periodEnd, now = Date.now(), observationHours = 48, schedules = new Map(), unreadByChat = new Map() }) {
  const events = [
    ...messages.map(row => ({ ...row, source: 'text' })),
    ...audioRows.map(row => ({ ...row, source: 'audio' }))
  ].map(row => ({ ...row, milliseconds: new Date(row.timestamp).getTime() }))
    .filter(row => Number.isFinite(row.milliseconds) && ['sales', 'customer'].includes(row.sender));

  const chatKey = row => {
    const chatId = String(row.chat_id || '').trim().replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
    return `${row.account_id || 'unknown'}\u0000${chatId || row.customer_phone || row.customer_name || 'unknown'}`;
  };

  const conversations = new Map();
  for (const event of events) {
    const key = chatKey(event);
    if (!conversations.has(key)) conversations.set(key, { accountId: event.account_id || 'unknown', accountName: event.account_name || 'غير معروف', events: [] });
    conversations.get(key).events.push(event);
  }

  const stats = new Map();
  const ensure = (accountId, accountName) => {
    if (!stats.has(accountId)) stats.set(accountId, { accountId, accountName, firstReplies: [], repeatReplies: [], pending: [] });
    return stats.get(accountId);
  };

  const isInPeriod = timestamp => timestamp >= periodStart && timestamp < periodEnd;
  for (const conversation of conversations.values()) {
    const account = ensure(conversation.accountId, conversation.accountName);
    const accountSchedule = schedules.get(conversation.accountId) || { enabled: false };
    conversation.events.sort((a, b) => a.milliseconds - b.milliseconds);
    let waitingSince = null;
    let pendingStartIsLowerBound = false;
    let answeredTurnsInPeriod = 0;

    for (const event of conversation.events) {
      if (event.sender === 'customer') {
        if (waitingSince === null) {
          waitingSince = event.milliseconds;
          pendingStartIsLowerBound = conversation.events[0] === event;
        }
      } else if (waitingSince !== null) {
        const seconds = calculateBusinessSeconds(waitingSince, event.milliseconds, accountSchedule);
        if (isInPeriod(waitingSince) && event.milliseconds <= periodEnd) {
          const entry = { seconds, accountId: conversation.accountId };
          (answeredTurnsInPeriod++ === 0 ? account.firstReplies : account.repeatReplies).push(entry);
        }
        waitingSince = null;
        pendingStartIsLowerBound = false;
      }
    }

    if (waitingSince !== null && conversation.events.at(-1)?.sender === 'customer') {
      const lastMsg = conversation.events.at(-1);
      // حالة الشات الحالية من واتساب نفسه: عدد الرسايل اللي لسه متفتحتش (من غير سين)
      const unreadCount = unreadByChat.get(chatKey(lastMsg)) || 0;
      const unseen = unreadCount > 0;
      // رسالة شكر/ختام اتقرت مش محتاجة رد، بس لو محدش فتحها أصلًا بتظهر برضو
      if (unseen || !isConcludingCustomerMessage(lastMsg.text)) {
        const waitSeconds = calculateBusinessSeconds(waitingSince, now, accountSchedule);
        account.pending.push({
          seconds: waitSeconds,
          lowerBound: pendingStartIsLowerBound,
          chatId: lastMsg.chat_id || '',
          customerName: lastMsg.customer_name || '',
          customerPhone: lastMsg.customer_phone || '',
          lastMessage: lastMsg.source === 'audio' ? '🎤 فويس' : String(lastMsg.text || lastMsg.message || '').slice(0, 120),
          since: new Date(waitingSince).toISOString(),
          unseen,
          unreadCount,
          closing: isConcludingCustomerMessage(lastMsg.text)
        });
      }
    }
  }

  const summarize = values => {
    const seconds = values.map(item => item.seconds).filter(value => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
    const median = seconds.length === 0 ? null : seconds.length % 2
      ? seconds[Math.floor(seconds.length / 2)]
      : Math.round((seconds[seconds.length / 2 - 1] + seconds[seconds.length / 2]) / 2);
    return {
      count: seconds.length,
      averageSeconds: seconds.length ? Math.round(seconds.reduce((sum, value) => sum + value, 0) / seconds.length) : null,
      medianSeconds: median,
      maximumSeconds: seconds.length ? seconds.at(-1) : null,
      // توزيع الردود: في خلال 5 دقايق / 5–30 / 30–60 / أكتر من ساعة
      buckets: [300, 1800, 3600, Infinity].map((limit, i, arr) => seconds.filter(v => v <= limit && (i === 0 || v > arr[i - 1])).length)
    };
  };

  const serialize = account => {
    const oldest = account.pending.reduce((result, item) => !result || item.seconds > result.seconds ? item : result, null);
    return {
      accountId: account.accountId,
      accountName: account.accountName,
      firstReply: summarize(account.firstReplies),
      repeatedReplies: summarize(account.repeatReplies),
      pendingSalesReplyCount: account.pending.length,
      oldestPendingSeconds: oldest?.seconds ?? null,
      oldestPendingIsLowerBound: Boolean(oldest?.lowerBound),
      pendingUnseenCount: account.pending.filter(p => p.unseen).length,
      pendingSeenCount: account.pending.filter(p => !p.unseen).length,
      pending: [
        ...account.pending.filter(p => p.unseen).sort((a, b) => b.seconds - a.seconds).slice(0, 20),
        ...account.pending.filter(p => !p.unseen).sort((a, b) => b.seconds - a.seconds).slice(0, 20)
      ]
    };
  };

  const perAccount = Object.fromEntries([...stats].map(([id, account]) => [id, serialize(account)]));
  const all = { accountId: '__all__', accountName: 'الإجمالي', firstReplies: [], repeatReplies: [], pending: [] };
  for (const account of stats.values()) {
    all.firstReplies.push(...account.firstReplies);
    all.repeatReplies.push(...account.repeatReplies);
    all.pending.push(...account.pending);
  }

  return { observationHours, perAccount, total: serialize(all) };
}

function buildEvidenceByAccount(dateStats, messages, audioRows) {
  const chatsByAccount = new Map();
  for (const row of [...messages, ...audioRows]) {
    if (!['sales', 'customer'].includes(row.sender)) continue;
    const id = row.account_id || 'unknown';
    const chatId = String(row.chat_id || '').trim().replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
    const key = chatId || row.customer_phone || row.customer_name || 'unknown';
    if (!chatsByAccount.has(id)) chatsByAccount.set(id, new Map());
    if (!chatsByAccount.get(id).has(key)) chatsByAccount.get(id).set(key, { sales: 0, customer: 0 });
    const chat = chatsByAccount.get(id).get(key);
    if (row.sender === 'sales') chat.sales += 1;
    if (row.sender === 'customer') chat.customer += 1;
  }

  const perAccount = {};
  for (const [id, row] of Object.entries(dateStats.perAccount || {})) {
    const accountChats = chatsByAccount.get(id) || new Map();
    const shortChats = [...accountChats.values()].filter(c => (c.sales + c.customer) < 3 || c.sales === 0 || c.customer === 0).length;
    const sufficient = row.chats >= 3 && row.salesMessages >= 10 && row.customerMessages >= 5;
    perAccount[id] = {
      accountId: id,
      accountName: row.accountName,
      status: sufficient ? 'sufficient' : 'insufficient',
      chats: row.chats,
      salesMessages: row.salesMessages,
      customerMessages: row.customerMessages,
      shortChats,
      minimum: { chats: 3, salesMessages: 10, customerMessages: 5 },
      note: sufficient
        ? `${shortChats} محادثة قصيرة أو أحادية الطرف؛ التقييم العام يستند إلى عينة الحساب كاملة.`
        : `دليل غير كافٍ لدرجة يومية موثوقة: يلزم 3 محادثات و10 رسائل سيلز و5 رسائل عملاء على الأقل. المتاح: ${row.chats} محادثة، ${row.salesMessages} رسالة سيلز، ${row.customerMessages} رسالة عميل.`
    };
  }
  return perAccount;
}



function buildExclusionTest() {
  const excludedPhones = getExcludedPhonesNormalized();

  return row => {
    if (db.isExcludedChat(row.chat_id, row.customer_phone)) return true;
    if (!excludedPhones.size) return false;
    const pDigits = String(row.customer_phone || '').replace(/\D/g, '');
    if (pDigits && excludedPhones.has(pDigits)) return true;
    const cDigits = String(row.chat_id || '').split('@')[0].replace(/\D/g, '');
    if (cDigits && excludedPhones.has(cDigits)) return true;
    return false;
  };
}

async function loadUnreadByChat() {
  // حالة السين الحالية لكل شات (من واتساب ويب) عشان نفرق بين "اتقرت ومتردش عليها" و"متفتحتش أصلًا"
  const unreadByChat = new Map();
  try {
    const seenRows = await db.getPrisma().$queryRaw(Prisma.sql`SELECT account_id, chat_id, unread_count FROM sales_chat_seen WHERE unread_count > 0`);
    for (const row of seenRows) {
      const id = String(row.chat_id || '').trim().replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
      unreadByChat.set(`${row.account_id || 'unknown'}\u0000${id}`, Number(row.unread_count) || 0);
    }
  } catch (error) {
    console.warn('[Report] Failed to load unread state:', error.message);
  }
  return unreadByChat;
}

/**
 * حركة الفترة للواجهة الجديدة: الأعداد، سرعة الرد، المستنيين رد، والكلام المسيء (مكتوب وفويس).
 * قراءة من قاعدة البيانات بس: مبتشغلش أي تحليل، ففتح الصفحة ملوش تكلفة.
 */
async function getPeriodActivity({ period = 'today', accountId = null, allowedAccountIds = null } = {}) {
  await initialize();
  period = ['today', 'yesterday', 'last48h', 'last7days', 'thisMonth'].includes(period) ? period : 'today';
  const [startIso, endIso] = db.getReportRange(period);
  const periodStart = Date.parse(startIso);
  const periodEnd = Math.min(Date.parse(endIso), Date.now());
  // نفس نافذة التقرير: يومين على الأقل، عشان الطالب اللي بعت امبارح ولسه مستني يبان النهارده.
  const metricsPeriod = ['last7days', 'thisMonth'].includes(period) ? period : 'last48h';
  const [stats, messages, audioRows, unreadByChat] = await Promise.all([
    getTodayStats(null, accountId, period, allowedAccountIds),
    db.getTodayMessages(accountId, null, metricsPeriod),
    db.getAudioMessages(accountId, null, metricsPeriod),
    loadUnreadByChat()
  ]);
  const isExcluded = buildExclusionTest();
  const visible = row => !isExcluded(row) && (!Array.isArray(allowedAccountIds) || allowedAccountIds.includes(String(row.account_id)));
  const inPeriod = row => { const t = new Date(row.timestamp).getTime(); return t >= periodStart && t < periodEnd; };
  const texts = messages.filter(visible);
  const voices = audioRows.filter(visible);
  const response = buildResponseMetrics(texts, voices, { periodStart, periodEnd, schedules: getAccountScheduleMapSync(), unreadByChat });
  const abuse = [
    ...buildTextAbuseEvidence(texts.filter(inPeriod)).map(item => ({ ...item, source: 'text' })),
    ...buildAudioEvidence(voices.filter(inPeriod)).filter(item => item.abusive)
      .map(item => ({ ...item, source: 'voice', text: item.transcript.slice(0, 500), label: item.abuseLabel }))
  ].map(({ id, chatId, accountId, accountName, customerName, customerPhone, sender, timestamp, text, label, source }) =>
    ({ id, chatId, accountId, accountName, customerName, customerPhone, sender, timestamp, text, label, source }));
  return { period, stats, response, abuse };
}

/** كل فويسات الفترة بالتفريغ والنبرة، لشاشة التنبيهات. قراءة بس زي getPeriodActivity. */
async function getPeriodVoices({ period = 'today', accountId = null, allowedAccountIds = null } = {}) {
  await initialize();
  period = ['today', 'yesterday', 'last48h', 'last7days', 'thisMonth'].includes(period) ? period : 'today';
  const isExcluded = buildExclusionTest();
  const rows = (await db.getAudioMessages(accountId, null, period))
    .filter(row => !isExcluded(row) && (!Array.isArray(allowedAccountIds) || allowedAccountIds.includes(String(row.account_id))));
  return buildAudioEvidence(rows).map(({ id, chatId, accountId, accountName, customerName, customerPhone, sender, timestamp, durationSec, transcript, tone, abusive }) => {
    // سبب فشل التفريغ متخزن مكان النبرة، وهو نص تقني مش للمستخدم.
    const failed = !transcript.trim() && /^\s*تعذر/.test(tone);
    return { id, chatId, accountId, accountName, customerName, customerPhone, sender, timestamp, durationSec, transcript: transcript.trim(), tone: failed ? '' : tone, abusive, failed };
  });
}

// التقرير اليومي بقى مبني من تقييم كل شات (مفيش طلب Gemini منفصل للتقرير):
// درجة السيلز = متوسط درجات شاتاته، فمفيش درجتين مختلفتين قدام المدير، ومفيش تكلفة على تقرير محدش بيقراه.
const MIN_SCORED_CHATS = 3;
async function generateDailyReportInternal({ accountId, period, allowEmpty = false, allowedAccountIds = null } = {}) {
  await initialize();
  period = ['today', 'yesterday', 'last48h', 'last7days', 'thisMonth'].includes(period) ? period : 'today';
  const cairoToday = db.getLocalDateString();
  const selectedDate = period === 'yesterday' ? shiftDateByDays(cairoToday, -1) : cairoToday;
  const reportDate = period === 'today' ? selectedDate.split('-').reverse().join('/')
    : period === 'yesterday' ? `أمس (${selectedDate.split('-').reverse().join('/')})`
      : period === 'thisMonth' ? `الشهر الحالي حتى ${formatCairoDateTime()}`
        : period === 'last7days' ? `آخر 7 أيام حتى ${formatCairoDateTime()}`
          : `أمس واليوم حتى ${formatCairoDateTime()}`;
  const isMonth = period === 'thisMonth';
  const metricsPeriod = ['last7days', 'last48h', 'thisMonth'].includes(period) ? period : 'last48h';
  const [messages, audioRows, dateStats, contacts, recentMessages, recentAudioRows, qcChats] = await Promise.all([
    db.getTodayMessages(accountId || null, selectedDate, period),
    db.getAudioMessages(accountId || null, selectedDate, period),
    db.getTodayStats(selectedDate, accountId || null, period),
    db.getLeadFollowupContacts(accountId || null, selectedDate, period),
    db.getTodayMessages(accountId || null, null, metricsPeriod),
    db.getAudioMessages(accountId || null, null, metricsPeriod),
    getQcChats({ days: PERIOD_TO_DAYS[period], allowedAccountIds, accountId })
  ]);

  const now = Date.now();
  const [periodStartIso, periodEndIso] = isMonth
    ? [db.getCairoMonthStart(), new Date(now).toISOString()]
    : (period === 'last7days' || period === 'last48h') ? db.getReportRange(period) : getCairoDateRange(selectedDate);
  const periodStart = Date.parse(periodStartIso);
  const periodEnd = Math.min(Date.parse(periodEndIso), now);
  const observationHours = Math.max(24, Math.round((now - periodStart) / 3600000));
  const isExcluded = buildExclusionTest();
  const validMessages = messages.filter(m => !isExcluded(m));
  const validAudioRows = audioRows.filter(a => !isExcluded(a));
  const unreadByChat = await loadUnreadByChat();
  const responseMetrics = buildResponseMetrics(recentMessages.filter(m => !isExcluded(m)), recentAudioRows.filter(a => !isExcluded(a)), {
    periodStart, periodEnd, now, observationHours, schedules: getAccountScheduleMapSync(), unreadByChat
  });
  const evidenceByAccount = buildEvidenceByAccount(dateStats, validMessages, validAudioRows);
  const currentStats = {
    accounts: dateStats.accounts, chats: dateStats.chats, total_messages: dateStats.total_messages,
    sales_messages: dateStats.sales_messages, customer_messages: dateStats.customer_messages,
    leadCount: contacts.leadCount, followupCount: contacts.followupCount, perAccount: dateStats.perAccount,
    messageTimesByAccount: buildCurrentMessageTimes(messages, audioRows), responseMetrics, evidenceByAccount, period, calculatedAt: new Date().toISOString()
  };
  if (!messages.length && !audioRows.length && !allowEmpty) {
    return { success: false, error: 'لا توجد رسائل محفوظة لهذه الفترة. تأكد من أن التطبيق يعمل ويلتقط الرسائل.' };
  }

  // درجة كل سيلز = متوسط درجات شاتاته اللي اتقيّمت (3 شاتات على الأقل عشان الدرجة تتعتمد)
  const { VIOLATION_TITLES } = require('./sales-playbook');
  const accounts = await loadAccounts().catch(() => []);
  const nameById = new Map((accounts || []).map(a => [a.id, a.name]));
  const byAcc = new Map();
  for (const c of qcChats) {
    if (!c.accountId) continue;
    const a = byAcc.get(c.accountId) || { accountId: c.accountId, accountName: nameById.get(c.accountId) || c.accountName || c.accountId, chats: 0, scores: [], violations: {}, better: {}, unanswered: 0, noNext: 0, wrongPrice: 0 };
    a.chats++;
    const qc = c.qc || {};
    if (c.score !== null && qc.evidenceStatus !== 'insufficient') a.scores.push(c.score);
    for (const v of qc.violations || []) {
      a.violations[v.code] = (a.violations[v.code] || 0) + 1;
      if (v.betterReply && !a.better[v.code]) a.better[v.code] = v.betterReply;
    }
    a.unanswered += (qc.unansweredQuestions || []).filter(q => q.status !== 'answered').length;
    if (qc.evidenceStatus !== 'insufficient' && !(qc.nextStep && qc.nextStep.defined)) a.noNext++;
    if (qc.priceCorrect === false) a.wrongPrice++;
    byAcc.set(c.accountId, a);
  }
  const scores = [...byAcc.values()].map(a => {
    const top = Object.entries(a.violations).sort((x, y) => y[1] - x[1])[0];
    const improvement = top ? `${VIOLATION_TITLES[top[0]] || top[0]} (${top[1]} مرة)${a.better[top[0]] ? ` — الأحسن يقول: ${a.better[top[0]]}` : ''}` : '';
    const reliable = a.scores.length >= MIN_SCORED_CHATS;
    return {
      accountId: a.accountId, accountName: a.accountName,
      overallScore: reliable ? Math.round(a.scores.reduce((s, x) => s + x, 0) / a.scores.length) : null,
      evidenceStatus: reliable ? 'sufficient' : 'insufficient',
      scoredChats: a.scores.length, chats: a.chats, improvement,
      unanswered: a.unanswered, noNextStep: a.noNext, wrongPrices: a.wrongPrice
    };
  }).sort((x, y) => (y.overallScore ?? -1) - (x.overallScore ?? -1));

  const lines = [`# تقرير أداء المبيعات — ${reportDate}`, ''];
  lines.push(`المحادثات: ${currentStats.chats || 0} · رسايل السيلز: ${currentStats.sales_messages || 0} · رسايل الطلاب: ${currentStats.customer_messages || 0} · ليدات جديدة: ${contacts.leadCount || 0} · فولو أب: ${contacts.followupCount || 0}`, '');
  if (!scores.length) lines.push('لسه مفيش شاتات متقيّمة في الفترة دي.');
  for (const sc of scores) {
    lines.push(`## ${sc.accountName}`);
    lines.push(`- الدرجة: ${sc.overallScore === null ? `دليل غير كافٍ (${sc.scoredChats} شات متقيّم، محتاج ${MIN_SCORED_CHATS})` : `${sc.overallScore}/100 (متوسط ${sc.scoredChats} شات)`}`);
    lines.push(`- شاتات فيها سؤال من غير رد: ${sc.unanswered} · من غير خطوة جاية: ${sc.noNextStep} · سعر غلط: ${sc.wrongPrices}`);
    if (sc.improvement) lines.push(`- أهم حاجة يتحسن فيها: ${sc.improvement}`);
    lines.push('');
  }
  const report = {
    success: true, period, date: selectedDate, stats: { ...dateStats, leadCount: contacts.leadCount, followupCount: contacts.followupCount },
    currentStats, leadCount: contacts.leadCount, followupCount: contacts.followupCount,
    report: lines.join('\n'), scores, model: 'chat-evaluations', cached: false,
    audioEvidence: buildAudioEvidence(audioRows), textAbuse: buildTextAbuseEvidence(validMessages)
  };

  if (['today', 'yesterday'].includes(period)) {
    const leadCounts = {}, followupCounts = {};
    for (const contact of contacts.leads) leadCounts[contact.accountId] = (leadCounts[contact.accountId] || 0) + 1;
    for (const contact of contacts.followups) followupCounts[contact.accountId] = (followupCounts[contact.accountId] || 0) + 1;
    const conversationCounts = Object.fromEntries(Object.entries(dateStats.perAccount || {}).map(([id, row]) => [id, row.chats]));
    await db.saveSalesDailyScores(scores.filter(sc => sc.overallScore !== null), { date: selectedDate, leadCounts, followupCounts, conversationCounts });
  }
  report.monthlyScores = await db.getMonthlySalesScores(selectedDate.slice(0, 7), accountId || null);
  return report;
}

async function generateDailyReport(request = {}) {
  await initialize();
  const period = ['today', 'yesterday', 'last48h', 'last7days', 'thisMonth'].includes(request.period) ? request.period : 'today';
  const today = db.getLocalDateString();
  const reportDate = period === 'yesterday' ? shiftDateByDays(today, -1) : today;
  const lockKey = `${request.accountId || '__all__'}::${period}::${reportDate}`;
  if (reportGenerationLocks.has(lockKey)) return reportGenerationLocks.get(lockKey);
  const pending = generateDailyReportInternal({ ...request, period });
  reportGenerationLocks.set(lockKey, pending);
  try {
    return await pending;
  } finally {
    if (reportGenerationLocks.get(lockKey) === pending) reportGenerationLocks.delete(lockKey);
  }
}

async function getMonthlySalesScores(month, accountId) {
  await initialize();
  return await db.getMonthlySalesScores(month, accountId);
}

async function getTodayStats(date, accountId, period, allowedAccountIds = null) {
  await initialize();
  const empty = { accounts: 0, chats: 0, total_messages: 0, sales_messages: 0, customer_messages: 0, leadCount: 0, followupCount: 0, perAccount: {} };
  const restricted = Array.isArray(allowedAccountIds);
  if (restricted && (!allowedAccountIds.length || (accountId && !allowedAccountIds.includes(String(accountId))))) return empty;
  const [stats, contacts] = await Promise.all([
    db.getTodayStats(date, accountId, period),
    db.getLeadFollowupContacts(accountId, date, period)
  ]);
  const allowed = id => !restricted || allowedAccountIds.includes(String(id));
  const excluded = getExcludedPhonesNormalized();
  const keep = c => allowed(c.accountId) && !excluded.has(String(c.customerPhone || '').replace(/\D/g, '')) && !db.isExcludedChat(null, c.customerPhone);
  // ليد جديد = طالب أول تواصل معاه على الإطلاق كان في الفترة دي (هو اللي بعت أو السيلز اللي بدأ)
  // فولو أب = طالب كان ليه شات قبل كده واتكلم تاني في الفترة دي (من أي ناحية)
  const leads = (contacts.leads || []).filter(keep);
  const followups = (contacts.followups || []).filter(keep);
  let result = stats;
  if (restricted && !accountId) {
    const rows = Object.values(stats.perAccount || {}).filter(r => allowed(r.accountId));
    result = {
      accounts: rows.length,
      chats: rows.reduce((sum, r) => sum + (r.chats || 0), 0),
      total_messages: rows.reduce((sum, r) => sum + (r.totalMessages || 0), 0),
      sales_messages: rows.reduce((sum, r) => sum + (r.salesMessages || 0), 0),
      customer_messages: rows.reduce((sum, r) => sum + (r.customerMessages || 0), 0),
      perAccount: Object.fromEntries(rows.map(r => [r.accountId, r]))
    };
  }
  return { ...result, leadCount: leads.length, followupCount: followups.length };
}

async function getTodayMessagesPreview(accountId, period, allowedAccountIds = null) {
  await initialize();
  if (allowedAccountIds && Array.isArray(allowedAccountIds)) {
    if (allowedAccountIds.length === 0) return [];
    if (accountId && !allowedAccountIds.includes(String(accountId))) return [];
  }
  const messages = await db.getTodayMessages(accountId, null, period || 'today');
  if (allowedAccountIds && Array.isArray(allowedAccountIds) && !accountId) {
    const filtered = messages.filter(m => allowedAccountIds.includes(String(m.account_id)) || allowedAccountIds.includes(String(m.account_name)));
    return filtered.slice(-100);
  }
  return messages.slice(-100);
}

async function getChatsList({ accountId = null, search = '', limit = 100, offset = 0, allowedAccountIds = null } = {}) {
  await initialize();
  const prisma = db.getPrisma();
  const excludedPhones = getExcludedPhonesNormalized();

  if (allowedAccountIds && Array.isArray(allowedAccountIds)) {
    if (allowedAccountIds.length === 0) return [];
    if (accountId && !allowedAccountIds.includes(String(accountId))) return [];
  }

  // بناء أجزاء SQL ديناميكية بأمان
  const retentionClause = DATA_RETENTION_DAYS >= 36500
    ? Prisma.sql`chat_id IS NOT NULL`
    : Prisma.sql`timestamp >= NOW() - ${Prisma.raw(`INTERVAL '${Number(DATA_RETENTION_DAYS)} days'`)} AND chat_id IS NOT NULL`;

  let accountClause = Prisma.sql``;
  if (accountId) {
    accountClause = Prisma.sql`AND (account_id = ${accountId} OR account_name = ${accountId})`;
  } else if (allowedAccountIds && Array.isArray(allowedAccountIds)) {
    accountClause = Prisma.sql`AND (account_id IN (${Prisma.join(allowedAccountIds)}) OR account_name IN (${Prisma.join(allowedAccountIds)}))`;
  }

  const searchTerm = search && String(search).trim() ? `%${String(search).trim()}%` : null;
  const searchClause = searchTerm
    ? Prisma.sql`AND (customer_name ILIKE ${searchTerm} OR customer_phone ILIKE ${searchTerm} OR text ILIKE ${searchTerm} OR chat_id ILIKE ${searchTerm})`
    : Prisma.sql``;
  const searchClauseAudio = searchTerm
    ? Prisma.sql`AND (customer_name ILIKE ${searchTerm} OR customer_phone ILIKE ${searchTerm} OR transcript ILIKE ${searchTerm} OR chat_id ILIKE ${searchTerm})`
    : Prisma.sql``;

  const limitVal = Number(limit) || 150;
  const offsetVal = Number(offset) || 0;

  const rows = await prisma.$queryRaw(Prisma.sql`
    WITH combined AS (
      SELECT id, chat_id, customer_name, customer_phone, account_id, account_name, text, sender, timestamp, 'text' AS msg_type
      FROM messages
      WHERE ${retentionClause} ${accountClause} ${searchClause}
      UNION ALL
      SELECT id, chat_id, customer_name, customer_phone, account_id, account_name, COALESCE(transcript, '🎤 تسجيل صوتي') AS text, sender, timestamp, 'audio' AS msg_type
      FROM audio_messages
      WHERE ${retentionClause} ${accountClause} ${searchClauseAudio}
    ),
    chat_seen AS (
      -- آخر seen_at وآخر رد sales لكل محادثة
      SELECT
        c.chat_id,
        MAX(CASE WHEN c.sender = 'sales' THEN c.timestamp ELSE NULL END) AS last_sales_time,
        MAX(scs.seen_at) AS last_seen_at
      FROM combined c
      LEFT JOIN sales_chat_seen scs ON (scs.chat_id = c.chat_id AND (scs.account_id = c.account_id OR scs.account_id = c.account_name))
      GROUP BY c.chat_id
    ),
    chat_unread_calc AS (
      -- حساب عدد رسائل العميل بعد آخر رد Sales أو آخر seen_at (أيهما أحدث)
      SELECT
        c.chat_id,
        COUNT(*) FILTER (
          WHERE c.sender = 'customer'
          AND c.timestamp > COALESCE(
            GREATEST(cs.last_sales_time, cs.last_seen_at),
            cs.last_sales_time,
            cs.last_seen_at,
            '1970-01-01'::timestamptz
          )
        ) AS real_unread_count
      FROM combined c
      JOIN chat_seen cs ON c.chat_id = cs.chat_id
      GROUP BY c.chat_id
    ),
    ranked AS (
      SELECT
        c.chat_id, c.customer_name, c.customer_phone, c.account_id, c.account_name, c.text, c.sender, c.timestamp, c.msg_type,
        ROW_NUMBER() OVER (PARTITION BY c.chat_id ORDER BY c.timestamp DESC) AS rn,
        COUNT(*) OVER (PARTITION BY c.chat_id) AS total_count,
        COALESCE(cu.real_unread_count, 0) AS unread_count
      FROM combined c
      JOIN chat_unread_calc cu ON c.chat_id = cu.chat_id
    )
    SELECT
      chat_id, customer_name, customer_phone, account_id, account_name,
      text AS last_message, sender AS last_sender, timestamp AS last_time,
      msg_type AS last_type, total_count AS message_count, unread_count
    FROM ranked
    WHERE rn = 1
    ORDER BY last_time DESC
    LIMIT ${limitVal} OFFSET ${offsetVal}
  `);

  return rows.filter(r => {
    if (db.isExcludedChat(r.chat_id, r.customer_phone)) return false;
    if (!excludedPhones.size) return true;
    const pDigits = String(r.customer_phone || '').replace(/\D/g, '');
    if (pDigits && excludedPhones.has(pDigits)) return false;
    const cDigits = String(r.chat_id || '').split('@')[0].replace(/\D/g, '');
    if (cDigits && excludedPhones.has(cDigits)) return false;
    return true;
  }).map(row => ({
    chatId: row.chat_id,
    customerName: row.customer_name || 'عميل غير مسجل',
    customerPhone: row.customer_phone ? db.formatPhoneNumber(row.customer_phone) : '',
    accountId: row.account_id,
    accountName: row.account_name || 'خط غير محدد',
    lastMessage: row.last_message || '',
    lastSender: row.last_sender || 'customer',
    lastType: row.last_type || 'text',
    lastTime: row.last_time,
    displayTime: formatCairoTime(row.last_time),
    messageCount: Number(row.message_count) || 0,
    unreadCount: Number(row.unread_count) || 0
  }));
}

async function getChatMessages({ chatId, accountId = null, limit = 30, beforeTimestamp = null, beforeId = null, allowedAccountIds = null, all = false } = {}) {
  await initialize();
  const empty = [];
  empty.hasMore = false;
  if (!chatId || db.isExcludedChat(chatId)) {
    return empty;
  }
  if (allowedAccountIds && Array.isArray(allowedAccountIds)) {
    if (allowedAccountIds.length === 0) return empty;
    if (accountId && !allowedAccountIds.includes(String(accountId))) return empty;
  }
  const prisma = db.getPrisma();

  let accFilter = Prisma.sql``;
  if (accountId) {
    accFilter = Prisma.sql`AND (account_id = ${accountId} OR account_name = ${accountId})`;
  } else if (allowedAccountIds && Array.isArray(allowedAccountIds)) {
    accFilter = Prisma.sql`AND (account_id IN (${Prisma.join(allowedAccountIds)}) OR account_name IN (${Prisma.join(allowedAccountIds)}))`;
  }

  // cursor يعتمد على (timestamp, id) معاً لتجنب ضياع رسائل لها نفس الـ timestamp
  let beforeFilter = Prisma.sql``;
  if (beforeTimestamp) {
    const parsedDate = new Date(beforeTimestamp);
    if (!isNaN(parsedDate.getTime())) {
      if (beforeId) {
        beforeFilter = Prisma.sql`AND (timestamp < ${parsedDate} OR (timestamp = ${parsedDate} AND id < ${BigInt(beforeId)}))`;
      } else {
        beforeFilter = Prisma.sql`AND timestamp < ${parsedDate}`;
      }
    }
  }

  const retentionFilter = DATA_RETENTION_DAYS >= 36500
    ? Prisma.sql``
    : Prisma.sql`AND timestamp >= NOW() - ${Prisma.raw(`INTERVAL '${Number(DATA_RETENTION_DAYS)} days'`)}`;

  // all: الشات كله مرة واحدة (من غير صفحات، عشان مفيش رسالة تقع بين صفحتين)
  const fetchLimit = all ? 100000 : Math.min(Math.max(Number(limit) || 30, 1), 1000);
  const queryLimit = fetchLimit + 1;

  // الاستعلام الصحيح: subquery مباشرة بدلاً من CTE لتجنب غموض ORDER BY داخل UNION ALL في PostgreSQL
  const res = await prisma.$queryRaw(Prisma.sql`
    SELECT * FROM (
      SELECT
        id, account_id, account_name, customer_name, customer_phone, chat_id, message_id,
        sender, text, NULL::text AS transcript, NULL::text AS tone_analysis, NULL::int AS duration_sec,
        'text' AS type, timestamp, display_time
      FROM messages
      WHERE chat_id = ${chatId} ${accFilter} ${retentionFilter} ${beforeFilter}
      UNION ALL
      SELECT
        id, account_id, account_name, customer_name, customer_phone, chat_id, message_id,
        sender, NULL::text AS text, transcript, tone_analysis, duration_sec,
        'audio' AS type, timestamp, display_time
      FROM audio_messages
      WHERE chat_id = ${chatId} ${accFilter} ${retentionFilter} ${beforeFilter}
    ) AS combined
    ORDER BY timestamp DESC, id DESC
    LIMIT ${queryLimit}
  `);
  // الصفوف جاءت DESC (الأحدث أولاً) بعدد queryLimit على الأكثر
  const rows = res;
  const hasMore = rows.length > fetchLimit;

  // نحذف الصف الزائد (الأقدم في النتيجة = rows[rows.length-1]) الذي جلبناه فقط للكشف عن hasMore
  // ثم نقلب الترتيب ليكون ASC (الأقدم أولاً) للعرض الصحيح في الواجهة
  const finalRows = (hasMore ? rows.slice(0, fetchLimit) : rows).reverse();

  const messages = finalRows.map(row => ({
    id: String(row.id),
    messageId: row.message_id || '',
    type: row.type,
    sender: row.sender,
    text: row.text || '',
    transcript: row.transcript || '',
    toneAnalysis: row.tone_analysis || '',
    durationSec: Number(row.duration_sec) || 0,
    timestamp: row.timestamp,
    displayTime: formatCairoTime(row.timestamp),
    accountId: row.account_id || '',
    accountName: row.account_name || '',
    customerName: row.customer_name || '',
    customerPhone: row.customer_phone ? db.formatPhoneNumber(row.customer_phone) : ''
  }));

  messages.hasMore = hasMore;
  return messages;
}

// ─── البحث عن شات طالب برقمه وعرض الشات كله (رسايل + فويسات بالتفريغ + التقييم) ───
async function findChatsByPhone({ query = '', allowedAccountIds = null } = {}) {
  await initialize();
  const raw = String(query || '').trim().replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
  if (!raw) return { success: false, error: 'اكتب رقم الطالب أو اسمه أو الـ ID بتاع الواتساب' };
  if (Array.isArray(allowedAccountIds) && !allowedAccountIds.length) return { success: true, chats: [] };
  const accFilter = Array.isArray(allowedAccountIds) ? Prisma.sql`AND account_id IN (${Prisma.join(allowedAccountIds)})` : Prisma.sql``;
  // توحيد الحروف العربي عشان "احمد" تلاقي "أحمد" و"ة/ه" و"ى/ي"
  const normSql = col => Prisma.sql`translate(lower(COALESCE(${Prisma.raw(col)}, '')), 'أإآةى', 'اااهي')`;
  const normJs = v => v.toLowerCase().replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
  let match, mode;
  if (raw.includes('@')) {
    // الـ ID بتاع الواتساب زي 123456789@lid أو 2010...@c.us
    mode = 'id';
    const id = raw.toLowerCase().replace(/\s/g, '');
    match = col => Prisma.sql`(lower(${Prisma.raw(col)}.chat_id) = ${id} OR lower(${Prisma.raw(col)}.chat_id) LIKE ${`${id.split('@')[0]}@%`})`;
  } else if (/[\p{L}]/u.test(raw)) {
    mode = 'name';
    if (raw.length < 2) return { success: false, error: 'اكتب حرفين على الأقل من الاسم' };
    const like = `%${normJs(raw)}%`;
    match = col => Prisma.sql`(${normSql(`${col}.customer_name`)} LIKE ${like}
      OR ${Prisma.raw(col)}.chat_id IN (SELECT chat_id FROM customer_profiles cp WHERE ${normSql('cp.customer_name')} LIKE ${like}))`;
  } else {
    mode = 'phone';
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 7) return { success: false, error: 'اكتب الرقم كامل (7 أرقام على الأقل)' };
    // رقم موبايل أو ID رقمي (lid): بنقارن بآخر 10 أرقام في رقم الطالب أو الـ ID
    const key = digits.length > 10 ? digits.slice(-10) : digits.replace(/^0+/, '');
    const like = `%${key}`;
    match = col => Prisma.sql`(regexp_replace(COALESCE(${Prisma.raw(col)}.customer_phone,''), '[^0-9]', '', 'g') LIKE ${like}
      OR regexp_replace(split_part(COALESCE(${Prisma.raw(col)}.chat_id,''), '@', 1), '[^0-9]', '', 'g') LIKE ${like})`;
  }
  const rows = await db.getPrisma().$queryRaw(Prisma.sql`
    SELECT chat_id, account_id, MAX(account_name) AS account_name, MAX(customer_name) AS customer_name, MAX(customer_phone) AS customer_phone,
           COUNT(*) AS msgs, SUM(CASE WHEN kind = 'audio' THEN 1 ELSE 0 END) AS voices, MIN(timestamp) AS first_at, MAX(timestamp) AS last_at
    FROM (
      SELECT chat_id, account_id, account_name, customer_name, customer_phone, timestamp, 'text' AS kind FROM messages m
        WHERE ${match('m')} AND chat_id NOT LIKE '%@g.us' AND chat_id NOT LIKE '%@broadcast' ${accFilter}
      UNION ALL
      SELECT chat_id, account_id, account_name, customer_name, customer_phone, timestamp, 'audio' AS kind FROM audio_messages a
        WHERE ${match('a')} AND chat_id NOT LIKE '%@g.us' AND chat_id NOT LIKE '%@broadcast' ${accFilter}
    ) t
    GROUP BY chat_id, account_id
    ORDER BY MAX(timestamp) DESC
    LIMIT 30`);
  const accounts = await loadAccounts().catch(() => []);
  const nameById = new Map((accounts || []).map(a => [a.id, a.name]));
  return {
    success: true, mode,
    chats: rows.filter(r => !db.isExcludedChat(r.chat_id, r.customer_phone)).map(r => ({
      chatId: r.chat_id, accountId: r.account_id, accountName: nameById.get(r.account_id) || r.account_name || '',
      customer: db.realCustomerName(r.customer_name, r.chat_id) || '', customerPhone: db.formatPhoneNumber(r.customer_phone || '') || '',
      msgs: Number(r.msgs) || 0, voices: Number(r.voices) || 0,
      firstAt: formatCairoDateTime(new Date(r.first_at)), lastAt: formatCairoDateTime(new Date(r.last_at))
    }))
  };
}

async function getFullChat({ chatId, accountId = null, allowedAccountIds = null } = {}) {
  await initialize();
  if (!chatId) return { success: false, error: 'chatId مطلوب' };
  const main = await getChatMessages({ chatId, accountId, all: true, allowedAccountIds });
  if (!main.length) return { success: false, error: 'مفيش رسايل للشات ده أو مش مسموح لك تشوفه' };
  // نفس الطالب ممكن يبقى ليه شاتين: واحد برقمه (@c.us) وواحد بالـ ID الجديد بتاع واتساب (@lid). بنجمعهم.
  const ownerAccount = accountId || main[main.length - 1].accountId;
  const related = await findRelatedChatIds(chatId, ownerAccount, main);
  const messages = [...main];
  for (const other of related) {
    messages.push(...await getChatMessages({ chatId: other, accountId: ownerAccount, all: true, allowedAccountIds }));
  }
  if (related.length) {
    const seen = new Set();
    const merged = messages.filter(m => {
      const key = `${m.type}|${m.accountId}|${m.messageId || m.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp) || Number(a.id) - Number(b.id));
    messages.length = 0;
    messages.push(...merged);
  }
  const profile = await db.getCustomerProfile(chatId, accountId || messages[messages.length - 1].accountId);
  const qc = profile && profile.qc_payload ? profile.qc_payload : null;
  // الرسايل اللي اتمسحت أو اتعدلت (النص الأصلي هو اللي في الشات)
  const changes = (await Promise.all([chatId, ...related].map(id => db.getMessageChanges({ chatId: id, accountIds: allowedAccountIds }).catch(() => [])))).flat();
  const syncStatus = ownerAccount ? await db.getChatSyncStatus({ accountId: ownerAccount, chatId }).catch(() => null) : null;
  const changesByMsg = new Map();
  for (const ch of changes) {
    const key = `${ch.account_id}|${ch.message_id}`;
    if (!changesByMsg.has(key)) changesByMsg.set(key, []);
    changesByMsg.get(key).push({ kind: ch.kind, newText: ch.new_text || '', at: formatCairoDateTime(new Date(ch.changed_at)) });
  }
  const day = ts => cairoParts(new Date(ts).getTime()).date;
  return {
    success: true,
    chat: {
      chatId, accountId: messages[messages.length - 1].accountId, accountName: messages[messages.length - 1].accountName,
      customer: db.realCustomerName(profile?.customer_name || messages.find(m => m.customerName)?.customerName, chatId) || '',
      customerPhone: messages.find(m => m.customerPhone)?.customerPhone || '',
      firstAt: formatCairoDateTime(new Date(messages[0].timestamp)), lastAt: formatCairoDateTime(new Date(messages[messages.length - 1].timestamp)),
      counts: {
        total: messages.length,
        sales: messages.filter(m => m.sender === 'sales').length,
        customer: messages.filter(m => m.sender !== 'sales').length,
        voices: messages.filter(m => m.type === 'audio').length,
        untranscribed: messages.filter(m => m.type === 'audio' && !m.transcript).length
      },
      qc: qc ? {
        ...qc, score: profile.qc_score ?? qc.overallScore ?? null,
        evaluatedAt: profile.qc_evaluated_at ? formatCairoDateTime(new Date(profile.qc_evaluated_at)) : '',
        accountId: profile.account_id || null,
        disputed: Boolean(profile.disputed_at), disputeNote: profile.dispute_note || '', disputedBy: profile.disputed_by || ''
      } : null,
      changes: { deleted: changes.filter(c => c.kind === 'deleted').length, edited: changes.filter(c => c.kind === 'edited').length },
      relatedChatIds: related,
      sync: syncStatus ? { status: syncStatus.status, result: syncStatus.result || null, doneAt: syncStatus.done_at ? formatCairoDateTime(new Date(syncStatus.done_at)) : '' } : null
    },
    messages: messages.map(m => ({ ...m, date: day(m.timestamp), changes: changesByMsg.get(`${m.accountId}|${m.messageId}`) || [] }))
  };
}

async function findRelatedChatIds(chatId, accountId, messages) {
  if (!accountId) return [];
  const digits = new Set();
  const own = /^(\d{7,15})@c\.us$/.exec(chatId || '');
  if (own) digits.add(own[1]);
  for (const m of messages) {
    const d = String(m.customerPhone || '').replace(/\D/g, '');
    if (d.length >= 7 && !String(chatId).startsWith(d + '@lid')) digits.add(d);
  }
  if (!digits.size) return [];
  const list = [...digits];
  const rows = await db.getPrisma().$queryRaw(Prisma.sql`
    SELECT DISTINCT chat_id FROM (
      SELECT chat_id, customer_phone FROM messages WHERE account_id = ${accountId}
      UNION ALL SELECT chat_id, customer_phone FROM audio_messages WHERE account_id = ${accountId}
    ) x
    WHERE chat_id <> ${chatId} AND chat_id NOT LIKE '%@g.us'
      AND (regexp_replace(COALESCE(customer_phone, ''), '[^0-9]', '', 'g') IN (${Prisma.join(list)})
           OR chat_id IN (${Prisma.join(list.map(d => d + '@c.us'))}))
    LIMIT 5
  `);
  return rows.map(r => r.chat_id);
}

async function getLatestMessageIds() {
  await initialize();
  const prisma = db.getPrisma();
  const [[resMsg], [resAudio]] = await Promise.all([
    prisma.$queryRaw(Prisma.sql`SELECT COALESCE(MAX(id), 0) AS max_id FROM messages`),
    prisma.$queryRaw(Prisma.sql`SELECT COALESCE(MAX(id), 0) AS max_id FROM audio_messages`)
  ]);
  return {
    lastMsgId: Number(resMsg.max_id) || 0,
    lastAudioId: Number(resAudio.max_id) || 0
  };
}

async function getNewMessagesSince(lastMsgId = 0, lastAudioId = 0) {
  await initialize();
  const prisma = db.getPrisma();

  const [msgs, audios] = await Promise.all([
    prisma.$queryRaw(Prisma.sql`
      SELECT id, account_id, account_name, customer_name, customer_phone, chat_id, sender, text, timestamp, display_time, 'text' AS type
      FROM messages
      WHERE id > ${BigInt(lastMsgId)}
      ORDER BY id ASC
      LIMIT 50
    `),
    prisma.$queryRaw(Prisma.sql`
      SELECT id, account_id, account_name, customer_name, customer_phone, chat_id, sender, transcript, tone_analysis, duration_sec, timestamp, display_time, 'audio' AS type
      FROM audio_messages
      WHERE id > ${BigInt(lastAudioId)}
      ORDER BY id ASC
      LIMIT 50
    `)
  ]);

  const newItems = [
    ...msgs.map(r => ({
      id: Number(r.id),
      chatId: r.chat_id,
      accountId: r.account_id,
      accountName: r.account_name,
      customerName: r.customer_name,
      customerPhone: r.customer_phone ? db.formatPhoneNumber(r.customer_phone) : '',
      sender: r.sender,
      text: r.text || '',
      type: 'text',
      timestamp: r.timestamp,
      displayTime: formatCairoTime(r.timestamp)
    })),
    ...audios.map(r => ({
      id: Number(r.id),
      chatId: r.chat_id,
      accountId: r.account_id,
      accountName: r.account_name,
      customerName: r.customer_name,
      customerPhone: r.customer_phone ? db.formatPhoneNumber(r.customer_phone) : '',
      sender: r.sender,
      transcript: r.transcript || '',
      toneAnalysis: r.tone_analysis || '',
      durationSec: Number(r.duration_sec) || 0,
      type: 'audio',
      timestamp: r.timestamp,
      displayTime: formatCairoTime(r.timestamp)
    }))
  ];

  newItems.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  const newMaxMsgId = msgs.length ? Math.max(...msgs.map(r => Number(r.id))) : lastMsgId;
  const newMaxAudioId = audios.length ? Math.max(...audios.map(r => Number(r.id))) : lastAudioId;

  return {
    items: newItems,
    maxMsgId: newMaxMsgId,
    maxAudioId: newMaxAudioId
  };
}

async function testGeminiConnection() {
  await initialize();
  return await gemini.testConnection();
}

async function getRecentSalesSeenUpdates(since) {
  try {
    await initialize();
    const prisma = db.getPrisma();
    const sinceDate = since ? new Date(since) : new Date(0);
    const rows = await prisma.$queryRaw(Prisma.sql`
      SELECT account_id, chat_id, unread_count, seen_at
      FROM sales_chat_seen
      WHERE seen_at > ${sinceDate}
      ORDER BY seen_at ASC
      LIMIT 200
    `);
    return rows.map(r => ({
      accountId: r.account_id,
      chatId: r.chat_id,
      unreadCount: Number(r.unread_count) || 0,
      seenAt: r.seen_at
    }));
  } catch (e) {
    return [];
  }
}

async function getUnreadCounts(allowedAccountIds = null) {
  try {
    await initialize();
    const prisma = db.getPrisma();
    const settings = loadSettings();
    const excludedPhones = new Set((settings.excludedPhones || []).map(p => String(p).replace(/\D/g, '')).filter(Boolean));

    if (allowedAccountIds && Array.isArray(allowedAccountIds) && allowedAccountIds.length === 0) {
      return { totalAll: 0, byAccountId: {}, byAccountName: {} };
    }

    const rows = await prisma.$queryRaw(Prisma.sql`
      WITH combined AS (
        SELECT id, chat_id, customer_phone, account_id, account_name, sender, timestamp
        FROM messages WHERE chat_id IS NOT NULL
        UNION ALL
        SELECT id, chat_id, customer_phone, account_id, account_name, sender, timestamp
        FROM audio_messages WHERE chat_id IS NOT NULL
      ),
      chat_seen AS (
        -- آخر seen_at وآخر رد sales لكل محادثة
        SELECT
          c.chat_id,
          c.account_id,
          c.account_name,
          MAX(CASE WHEN c.sender = 'sales' THEN c.timestamp ELSE NULL END) AS last_sales_time,
          MAX(scs.seen_at) AS last_seen_at
        FROM combined c
        LEFT JOIN sales_chat_seen scs ON (scs.chat_id = c.chat_id AND (scs.account_id = c.account_id OR scs.account_id = c.account_name))
        GROUP BY c.chat_id, c.account_id, c.account_name
      ),
      chat_unread_calc AS (
        -- حساب العدد الفعلي لرسائل العميل بعد آخر رد Sales أو seen_at
        SELECT
          c.chat_id,
          cs.account_id,
          cs.account_name,
          MIN(c.customer_phone) AS customer_phone,
          COUNT(*) FILTER (
            WHERE c.sender = 'customer'
            AND c.timestamp > COALESCE(
              GREATEST(cs.last_sales_time, cs.last_seen_at),
              cs.last_sales_time,
              cs.last_seen_at,
              '1970-01-01'::timestamptz
            )
          ) AS unread_count
        FROM combined c
        JOIN chat_seen cs ON c.chat_id = cs.chat_id AND c.account_id = cs.account_id
        GROUP BY c.chat_id, cs.account_id, cs.account_name
      )
      SELECT chat_id, customer_phone, account_id, account_name, unread_count
      FROM chat_unread_calc
      WHERE unread_count > 0
    `);
    const filteredRows = rows.filter(r => {
      if (allowedAccountIds && Array.isArray(allowedAccountIds)) {
        const isAllowed = allowedAccountIds.includes(String(r.account_id)) || allowedAccountIds.includes(String(r.account_name));
        if (!isAllowed) return false;
      }
      if (db.isExcludedChat(r.chat_id, r.customer_phone)) return false;
      if (!excludedPhones.size) return true;
      const pDigits = String(r.customer_phone || '').replace(/\D/g, '');
      if (pDigits && excludedPhones.has(pDigits)) return false;
      const cDigits = String(r.chat_id || '').split('@')[0].replace(/\D/g, '');
      if (cDigits && excludedPhones.has(cDigits)) return false;
      return true;
    });

    const byAccountId = {};
    const byAccountName = {};
    let totalAll = 0;

    for (const r of filteredRows) {
      totalAll++;
      if (r.account_id) {
        byAccountId[r.account_id] = (byAccountId[r.account_id] || 0) + 1;
      }
      if (r.account_name) {
        byAccountName[r.account_name] = (byAccountName[r.account_name] || 0) + 1;
      }
    }

    return {
      totalAll,
      byAccountId,
      byAccountName
    };
  } catch (err) {
    console.warn('[report-service] Error calculating unread counts:', err.message);
    return { totalAll: 0, byAccountId: {}, byAccountName: {} };
  }
}

async function getCustomerBrief(chatId) {
  await initialize();
  if (!chatId) return null;
  return await db.getCustomerProfile(chatId);
}

async function generateOrUpdateCustomerBrief({ chatId, accountId = null, force = false, allowedAccountIds = null } = {}) {
  await initialize();
  if (!chatId) throw new Error('معرف المحادثة (chatId) مطلوب');
  if (db.isNonCustomerChatId(chatId)) return { success: false, skipped: true, error: 'شاتات الجروبات مش بتتقيّم' };

  // التقييم بيبقى لكل سيلز لوحده: لو السيلز مش محدد، ناخد آخر سيلز رد في الشات
  if (!accountId) {
    const recent = await getChatMessages({ chatId, limit: 50, allowedAccountIds });
    const lastSales = [...recent].reverse().find(m => m.sender === 'sales');
    accountId = lastSales?.accountId || recent[recent.length - 1]?.accountId || null;
  }
  const existingProfile = await db.getCustomerProfile(chatId, accountId);

  // سجل الشات كله مع الطالب (من أول رسالة) بحد أقصى QC_MAX_MESSAGES رسالة للتحكم في التكلفة.
  const messages = await getChatMessages({ chatId, accountId, limit: Number(process.env.QC_MAX_MESSAGES) || 400, allowedAccountIds });
  if (!messages || messages.length === 0) {
    if (existingProfile && !allowedAccountIds) {
      return { success: true, profile: existingProfile, message: 'لا توجد رسائل جديدة، تم الاحتفاظ بالبريف السابق' };
    }
    return { success: false, error: 'لا توجد رسائل مسجلة لهذا العميل (أو ليس لديك صلاحية على هذا الحساب)' };
  }

  // لا ندفع ثمن تقييم شات لم يتغير منذ آخر تقييم بنفس المرجع.
  const lastAt = messages.reduce((max, m) => Math.max(max, new Date(m.timestamp).getTime() || 0), 0);
  const upToDate = existingProfile && existingProfile.qc_source_at
    && new Date(existingProfile.qc_source_at).getTime() >= lastAt
    // تقييم قديم من غير حالة الصفقة → لازم يتقري تاني
    && !(existingProfile.qc_payload && (!existingProfile.qc_payload.deal || !existingProfile.qc_payload.conduct));
  if (upToDate && !force) {
    return { success: true, profile: existingProfile, skipped: true, message: 'لا توجد رسائل جديدة منذ آخر تقييم' };
  }

  // الاسم الحقيقي من الرسايل (آخر اسم ظاهر) بدل معرّف واتساب الداخلي
  const realName = [...messages].reverse().map(m => db.realCustomerName(m.customerName, chatId)).find(Boolean) || '';
  const customerName = db.realCustomerName(existingProfile?.customer_name, chatId) || realName;
  const customerPhone = existingProfile?.customer_phone || messages.find(m => m.customerPhone)?.customerPhone || '';
  const salesMessage = [...messages].reverse().find(m => m.sender === 'sales');
  const accountName = salesMessage?.accountName || messages[messages.length - 1]?.accountName || existingProfile?.last_account_name || '';
  const ownerAccountId = accountId || salesMessage?.accountId || messages[messages.length - 1]?.accountId || null;

  const aiResult = await gemini.generateCustomerBrief({
    customerName, customerPhone, messages, existingBrief: existingProfile?.brief || '', accountId: ownerAccountId,
    managerNote: existingProfile?.disputed_at ? (existingProfile.dispute_note || 'المدير شايف إن التقييم ده مش مظبوط؛ راجعه بدقة.') : ''
  });
  if (!aiResult.success) throw Object.assign(new Error(aiResult.error || 'واتسي معرفش يقيّم الشات ده. جرّب تاني.'), { stopBatch: aiResult.stopBatch });
  verifyDealEvidence(aiResult.qc, messages);
  verifyConductQuotes(aiResult.qc, messages);
  verifyViolationQuotes(aiResult.qc, messages);

  await db.saveCustomerProfile({
    chatId, customerPhone, customerName,
    firstAccountName: existingProfile?.first_account_name || accountName,
    lastAccountName: accountName, brief: aiResult.brief, status: 'active'
  });
  await db.saveChatQc({ chatId, accountId: ownerAccountId, accountName, qc: aiResult.qc, qcSourceAt: new Date(lastAt).toISOString() });
  await raiseQcAlerts({ chatId, accountId: ownerAccountId, accountName, customerName, qc: aiResult.qc, lastAt }).catch(err => console.warn('[Alerts]', err.message));

  return { success: true, profile: await db.getCustomerProfile(chatId, ownerAccountId), qc: aiResult.qc, model: aiResult.model };
}

// تنبيه فوري للمدير من تقييم شات جديد: سعر غلط، أو فلوس/صفقة من تحت لتحت. بس للشاتات اللي اتكلمت آخر 24 ساعة،
// وكل اقتباس بيتبعت مرة واحدة حتى لو الشات اتقيّم تاني.
async function raiseQcAlerts({ chatId, accountId, accountName, customerName, qc, lastAt }) {
  if (!qc || !accountId || Date.now() - lastAt > 24 * 3600000) return;
  const student = customerName || 'طالب';
  const rep = accountName || 'السيلز';
  for (const v of qc.violations || []) {
    if (v.code !== 'V16' || v.quoteFrom === 'customer') continue;
    await db.createManagerAlert({
      kind: 'wrong_price', accountId, accountName: rep, chatId,
      dedupeKey: `wrong_price:${accountId}:${chatId}:${String(v.quote || '').slice(0, 120)}`,
      title: `💸 ${rep} قال سعر أو باقة غلط لـ ${student}`,
      detail: `«${String(v.quote || '').slice(0, 300)}»${v.betterReply ? ` — الصح: ${String(v.betterReply).slice(0, 300)}` : ''}`
    });
  }
  for (const f of (qc.conduct && qc.conduct.flags) || []) {
    if (f.type !== 'side_deal' || f.quoteFrom === 'customer') continue;
    await db.createManagerAlert({
      kind: 'side_deal', accountId, accountName: rep, chatId,
      dedupeKey: `side_deal:${accountId}:${chatId}:${String(f.quote || '').slice(0, 120)}`,
      title: `🚨 ${rep}: فلوس أو اتفاق برة الشركة مع ${student}`,
      detail: `«${String(f.quote || '').slice(0, 300)}»${f.explanation ? ` — ${String(f.explanation).slice(0, 300)}` : ''}`
    });
  }
}

// دليل حالة الصفقة لازم يكون كلام الطالب/ولي الأمر فعلًا: بندور على الاقتباس في الشات،
// ولو اتقال بس من السيلز بنشيله (والديل المقفول من غير دليل من الطالب ينزل لـ "بيتفاوض").
function verifyDealEvidence(qc, messages) {
  const deal = qc && qc.deal;
  if (!deal || !deal.evidence) return;
  const norm = value => String(value || '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const needle = norm(deal.evidence).split(' ').slice(0, 6).join(' ');
  if (needle.length < 6) return;
  const said = sender => messages.some(m => m.sender === sender && norm(m.type === 'audio' ? m.transcript : m.text).includes(needle));
  if (!said('customer') && said('sales')) {
    deal.evidence = '';
    deal.evidenceTime = '';
    if (deal.status === 'committed') { deal.status = 'negotiating'; deal.probability = Math.min(deal.probability || 40, 50); }
  }
}

// ملاحظات السلوك لازم يكون اقتباسها موجود فعلًا في الشات، وإلا بتتشال (منع التأليف).
function verifyConductQuotes(qc, messages) {
  if (!qc || !qc.conduct || !Array.isArray(qc.conduct.flags)) return;
  const norm = value => String(value || '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const corpus = messages.map(m => ({ sender: m.sender, text: norm(m.type === 'audio' ? m.transcript : m.text) }));
  qc.conduct.flags = qc.conduct.flags.filter(flag => {
    const needle = norm(flag.quote).split(' ').slice(0, 5).join(' ');
    if (needle.length < 4) return false;
    const hit = corpus.find(m => m.text.includes(needle));
    if (!hit) return false;
    flag.quoteFrom = hit.sender === 'customer' ? 'customer' : 'sales';
    return true;
  });
}

// المخالفات كمان: الاقتباس لازم يكون موجود فعلًا في الشات، وإلا المخالفة بتتشال (الموديل ممكن يألف).
// الدرجة نفسها بتتحسب من المحاور، فشيل مخالفة مؤلفة مش بيبوظ الدرجة.
function verifyViolationQuotes(qc, messages) {
  if (!qc || !Array.isArray(qc.violations)) return;
  const norm = value => String(value || '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  const corpus = messages.map(m => ({ sender: m.sender, text: norm(m.type === 'audio' ? m.transcript : m.text) }));
  const removed = [];
  qc.violations = qc.violations.filter(v => {
    const words = norm(v.quote).split(' ').filter(Boolean);
    if (words.length < 2) { removed.push(v.code); return false; }
    // أول 5 كلمات، أو آخر 5 لو الموديل قص البداية (الفويسات تفريغها بيختلف شوية)
    const heads = [words.slice(0, 5).join(' '), words.slice(-5).join(' ')];
    const hit = corpus.find(m => heads.some(h => h.length >= 4 && m.text.includes(h)));
    if (!hit) { removed.push(v.code); return false; }
    v.quoteFrom = hit.sender === 'sales' ? 'sales' : 'customer';
    return true;
  });
  if (removed.length) {
    qc.unverifiedViolations = removed;
    console.warn(`[ChatQC] شيلنا ${removed.length} مخالفة اقتباسها مش موجود في الشات: ${removed.join(', ')}`);
  }
}

let qcRunInProgress = null;
/**
 * تقييم QC تلقائي لكل الشاتات التي تغيّرت. خفيف على السيرفر:
 * - يقيّم الشات فقط بعد ما يهدأ (آخر رسالة من QC_IDLE_MINUTES دقيقة) فلا نعيد تقييم محادثة جارية كل شوية.
 * - حد أقصى QC_BATCH_SIZE شات في كل دورة، وطلب واحد في المرة.
 * - شات لم يتغير منذ آخر تقييم لا يُرسل لـ Gemini.
 */
async function runChatQcSweep({ sinceHours = 24, idleMinutes = Number(process.env.QC_IDLE_MINUTES) || 45, limit = Number(process.env.QC_BATCH_SIZE) || 40 } = {}) {
  if (qcRunInProgress) return qcRunInProgress;
  qcRunInProgress = (async () => {
    await initialize();
    const candidates = await db.getChatsNeedingQc({ since: new Date(Date.now() - sinceHours * 3600000), limit: limit * 3 });
    const idleCutoff = Date.now() - idleMinutes * 60000;
    const excluded = getExcludedPhonesNormalized();
    const ready = candidates
      .filter(c => new Date(c.last_at).getTime() <= idleCutoff)
      .filter(c => !excluded.has(String(c.chat_id).split('@')[0].replace(/\D/g, '')))
      .slice(0, limit);
    let updated = 0, skipped = 0, errors = 0;
    for (const chat of ready) {
      try {
        const result = await generateOrUpdateCustomerBrief({ chatId: chat.chat_id, accountId: chat.account_id });
        if (result.skipped) skipped++; else updated++;
      } catch (err) {
        errors++;
        console.warn(`[ChatQC] فشل تقييم الشات ${chat.chat_id}:`, err.message);
        if (err.stopBatch) break; // لا نكمل ونحرق محاولات وقت نفاد الحصة
      }
    }
    if (ready.length) console.log(`[ChatQC] دورة تقييم: ${updated} مُقيَّم، ${skipped} بدون تغيير، ${errors} أخطاء (من ${candidates.length} مرشح)`);
    return { candidates: candidates.length, processed: ready.length, updated, skipped, errors };
  })();
  try { return await qcRunInProgress; } finally { qcRunInProgress = null; }
}

/** التحديث اليومي (متوافق مع الواجهة القديمة): يقيّم كل شاتات اليوم المحدد التي تغيّرت. */
async function runDailyBriefsUpdate(dateStr) {
  await initialize();
  const dateTarget = dateStr || db.getLocalDateString();
  const [start] = getCairoDateRange(dateTarget);
  const sinceHours = Math.max(1, (Date.now() - Date.parse(start)) / 3600000);
  const result = await runChatQcSweep({ sinceHours, idleMinutes: 0, limit: Number(process.env.QC_DAILY_LIMIT) || 500 });
  return { date: dateTarget, total: result.candidates, updated: result.updated, skipped: result.skipped, errors: result.errors };
}

function periodWindow(days) {
  if (days === 'month') return { since: new Date(db.getCairoMonthStart()), until: null };
  if (days === 'yesterday') {
    const [start, end] = getCairoDateRange(shiftDateByDays(db.getLocalDateString(), -1));
    return { since: new Date(start), until: new Date(end) };
  }
  // أيام كاملة بتوقيت مصر: 1 = النهارده من 12 ص، 7 = النهارده + 6 أيام قبله.
  const d = Math.max(1, Math.min(3650, Number(days) || 1));
  return { since: new Date(db.getCairoDayStart(d - 1)), until: null };
}

/** بطاقات التقرير: كل شات نشط في الفترة مع تقييمه. */
async function getQcChats({ days = 1, allowedAccountIds = null, accountId = null } = {}) {
  await initialize();
  let accountIds = Array.isArray(allowedAccountIds) ? allowedAccountIds : null;
  if (accountId) accountIds = accountIds ? accountIds.filter(id => id === accountId) : [accountId];
  const excluded = getExcludedPhonesNormalized();
  const chats = await db.getQcChats({ ...periodWindow(days), accountIds });
  return chats.filter(c => !excluded.has(String(c.chatId).split('@')[0].replace(/\D/g, '')));
}

/** كام شات نشط في الفترة لسه مستني تقييم. */
async function countPendingQc({ days = 1, allowedAccountIds = null, accountId = null } = {}) {
  await initialize();
  let accountIds = Array.isArray(allowedAccountIds) ? allowedAccountIds : null;
  if (accountId) accountIds = accountIds ? accountIds.filter(id => id === accountId) : [accountId];
  return db.countChatsPendingQc({ ...periodWindow(days), accountIds });
}

/** يقيّم فورًا الشاتات اللي اتغيرت في الفترة (بدون انتظار فترة الهدوء) — بيتنادى لما حد يفتح التقرير. */
function refreshQcForPeriod({ days = 1 } = {}) {
  const sinceHours = days === 'yesterday' ? 48 : days === 'month'
    ? Math.ceil((Date.now() - Date.parse(db.getCairoMonthStart())) / 3600000) + 1
    : Math.ceil((Date.now() - periodWindow(days).since.getTime()) / 3600000) + 1;
  runChatQcSweep({ sinceHours, idleMinutes: 5, limit: 60 }).catch(err => console.warn('[ChatQC] refresh failed:', err.message));
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  // رسالة بتبدأ بـ = أو + أو @ ممكن Excel يشغّلها كمعادلة. أرقام التليفون بتفضل زي ما هي.
  if (/^[=+\-@\t\r]/.test(text) && !/^[+-]?[\d\s().-]+$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** تصدير كل الرسايل والفويسات CSV (يفتح في Excel بالعربي). بيكتب على دفعات في الـ stream. */
async function exportMessagesCsv(write, { days = null, allowedAccountIds = null, accountId = null } = {}) {
  await initialize();
  let accountIds = Array.isArray(allowedAccountIds) ? allowedAccountIds : null;
  if (accountId) accountIds = accountIds ? accountIds.filter(id => id === accountId) : [accountId];
  const since = days ? periodWindow(days).since : null;
  const excluded = getExcludedPhonesNormalized();
  // تاريخ بأرقام إنجليزية (2026-12-15 21:29) عشان Excel يفهمه ويرتب ويفلتر عليه.
  const excelTime = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const formatCairoDateTime = date => excelTime.format(date).replace(',', '');
  write('\ufeff' + ['السيلز', 'معرف الحساب', 'اسم الطالب', 'رقم الطالب', 'معرف الشات', 'التاريخ والوقت', 'المرسل', 'النوع', 'المحتوى', 'مدة الفويس (ث)', 'ملاحظة الفويس'].join(',') + '\r\n');
  let afterTs = null, afterKey = '', total = 0;
  for (;;) {
    const rows = await db.exportMessagesCsvRows({ since, accountIds, afterTs, afterKey, limit: 5000 });
    if (!rows.length) break;
    const lines = [];
    withCurrentNames(rows);
    for (const r of rows) {
      if (excluded.has(String(r.chat_id).split('@')[0].replace(/\D/g, ''))) continue;
      lines.push([
        r.account_name, r.account_id, r.customer_name, r.customer_phone ? db.formatPhoneNumber(r.customer_phone) : '', r.chat_id,
        formatCairoDateTime ? formatCairoDateTime(new Date(r.timestamp)) : new Date(r.timestamp).toISOString(),
        r.sender === 'sales' ? 'السيلز' : 'الطالب', r.kind,
        r.kind === 'فويس' ? (r.content || '(لم يتم التفريغ بعد)') : r.content, r.duration_sec || '', r.tone || ''
      ].map(csvCell).join(','));
    }
    if (lines.length) write(lines.join('\r\n') + '\r\n');
    total += rows.length;
    const last = rows[rows.length - 1];
    afterTs = last.timestamp; afterKey = last.k;
    if (rows.length < 5000) break;
  }
  return total;
}

/** تصدير تقييم كل شات CSV. */
async function exportQcCsv(write, { days = 30, allowedAccountIds = null, accountId = null } = {}) {
  const { VIOLATION_TITLES, PACKAGE_LABELS, JOURNEY_STAGES } = require('./sales-playbook');
  const chats = withCurrentNames(await getQcChats({ days, allowedAccountIds, accountId }));
  write('\ufeff' + ['السيلز', 'الطالب', 'الرقم', 'الدرجة', 'المرحلة', 'الباقة المعروضة', 'السعر المذكور', 'السعر صحيح؟', 'المشاكل', 'أسئلة بدون إجابة', 'الخطوة التالية', 'الملخص'].join(',') + '\r\n');
  for (const c of chats) {
    const qc = c.qc || {};
    const stage = (JOURNEY_STAGES || []).find(st => st.id === qc.journeyStage || st.stage === qc.journeyStage);
    write([
      c.accountName, c.customer, c.customerPhone, qc.evidenceStatus === 'insufficient' ? 'دليل غير كافٍ' : c.score,
      stage ? (stage.title || stage.name) : (qc.journeyStage || ''), PACKAGE_LABELS[qc.packageDiscussed] || '', qc.priceQuoted || '',
      qc.priceCorrect === false ? 'لا' : 'نعم',
      (qc.violations || []).map(v => VIOLATION_TITLES[v.code] || v.code).join(' | '),
      (qc.unansweredQuestions || []).map(q => q.question).join(' | '),
      qc.nextStep && qc.nextStep.defined ? qc.nextStep.description : 'لم تُحدد', qc.summary || ''
    ].map(csvCell).join(',') + '\r\n');
  }
  return chats.length;
}

/**
 * تقييم الشاتات القديمة (بعد سحب السجل): بيمشي على دفعات لحد ما يخلص أو يقف لو الحصة خلصت.
 * بيشتغل في الخلفية مرة واحدة في نفس الوقت.
 */
let qcBackfillState = { running: false };
function getQcBackfillState() { return { ...qcBackfillState }; }
function startQcBackfill({ days = 365 } = {}) {
  if (qcBackfillState.running) return getQcBackfillState();
  qcBackfillState = { running: true, days, startedAt: new Date().toISOString(), updated: 0, skipped: 0, errors: 0 };
  (async () => {
    try {
      for (let round = 0; round < 500; round++) {
        const r = await runChatQcSweep({ sinceHours: days * 24, idleMinutes: 0, limit: 25 });
        qcBackfillState.updated += r.updated || 0;
        qcBackfillState.skipped += r.skipped || 0;
        qcBackfillState.errors += r.errors || 0;
        if (!r.candidates || !r.updated) break;
      }
    } catch (err) {
      qcBackfillState.error = err.message;
    } finally {
      qcBackfillState.running = false;
      qcBackfillState.finishedAt = new Date().toISOString();
    }
  })();
  return getQcBackfillState();
}

async function getUnansweredQuestions({ days = 7, allowedAccountIds = null, onlyMissingFromPlaybook = false } = {}) {
  await initialize();
  const since = periodWindow((days === 'month' || days === 'yesterday') ? days : Math.max(1, Math.min(90, Number(days) || 7))).since;
  return await db.getUnansweredQuestions({ since, accountIds: Array.isArray(allowedAccountIds) ? allowedAccountIds : null, onlyMissingFromPlaybook });
}

async function getQcSummary({ days = 7, allowedAccountIds = null } = {}) {
  await initialize();
  const since = periodWindow((days === 'month' || days === 'yesterday') ? days : Math.max(1, Math.min(90, Number(days) || 7))).since;
  return await db.getQcSummary({ since, accountIds: Array.isArray(allowedAccountIds) ? allowedAccountIds : null });
}


// ─── تقرير المدير المفصّل (PDF) ────────────────────────────────────────────────
// يوم بيوم لكل سيلز: أول وآخر رسالة مقارنة بمواعيده، سرعة الرد، الشاتات وتقييمها، الصفقات والمخالفات.
const MANAGER_PERIODS = ['today', 'yesterday', 'last48h', 'last7days', 'thisMonth'];
const PERIOD_TO_DAYS = { today: 1, yesterday: 'yesterday', last48h: 2, last7days: 7, thisMonth: 'month' };
const PERIOD_LABELS = { today: 'اليوم', yesterday: 'أمس', last48h: 'أمس واليوم', last7days: 'آخر 7 أيام', thisMonth: 'الشهر الحالي' };
const WEEKDAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const ATTENDANCE_GRACE_MIN = 15;

function cairoParts(ts) {
  const d = new Date(ts);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short'
  }).formatToParts(d).map(p => [p.type, p.value]));
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday };
}
const IDLE_GAP_MIN = 30;   // سكوت 30 دقيقة أو أكتر وفي طالب مستني = تكاسل
const EXTRA_MIN = 5;       // بدري/أوفر تايم يتحسب من 5 دقايق
const NEGLECT_HOUR_MIN = 15; // ساعة من غير ولا رسالة وفي طالب مستني 15 دقيقة أو أكتر فيها
const NIGHT_END_MIN = 6 * 60; // رسايل من 12 ص لـ 6 ص = شغل بالليل (أوفر تايم)، مش بداية بدري
function hhmmToMinutes(value, fallback) {
  const [h, m] = String(value || fallback).split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}
/**
 * مواعيد السيلز بالدقايق من 12 ص. الشيفت اللي بيعدي نص الليل (2 م لـ 2 ص) نهايته أكبر من 1440،
 * ويومه بيبدأ من cut (نص المسافة بين آخر الشيفت وأول اللي بعده) عشان رسايل 1 ص تتحسب على شيفت امبارح.
 */
function shiftFor(schedule) {
  const custom = Boolean(schedule && schedule !== DEFAULT_SCHEDULE && schedule.enabled !== false);
  const s = custom ? schedule : DEFAULT_SCHEDULE;
  const start = hhmmToMinutes(s.start, DEFAULT_SCHEDULE.start), endRaw = hhmmToMinutes(s.end, DEFAULT_SCHEDULE.end);
  const overnight = endRaw <= start;
  const cut = overnight ? Math.floor((start + endRaw) / 2) : 0;
  const workDays = Array.isArray(s.workDays) && s.workDays.length ? s.workDays.map(Number) : DEFAULT_SCHEDULE.workDays;
  const offDays = [6, 0, 1, 2, 3, 4, 5].filter(d => !workDays.includes(d));
  // «10» أو «10:30» جوه الجمل القصيرة
  const short = min => minutesToLabel(min).replace(/ .*$/, '').replace(':00', '');
  return {
    schedule: { enabled: true, start: s.start || DEFAULT_SCHEDULE.start, end: s.end || DEFAULT_SCHEDULE.end, workDays }, custom,
    start, end: overnight ? endRaw + 1440 : endRaw, cut, nightEnd: overnight ? cut : Math.min(NIGHT_END_MIN, start), workDays,
    startShort: short(start), endShort: short(endRaw), startLabel: minutesToLabel(start), endLabel: minutesToLabel(endRaw),
    workDayNames: workDays.map(d => WEEKDAY_NAMES[d]), offDayNames: offDays.map(d => WEEKDAY_NAMES[d])
  };
}
/** السيلز جوه شيفته دلوقتي؟ للتنبيهات، وبيحسب الشيفت اللي بيعدي نص الليل. */
function isInShift(schedule, ts = Date.now()) {
  const shift = shiftFor(schedule);
  const p = shiftParts(ts, shift);
  return shift.workDays.includes(p.weekday) && p.minutes >= shift.start && p.minutes < shift.end;
}
// اليوم والدقيقة على حسب شيفت السيلز. لغير شيفت الليل = تقويم مصر العادي.
function shiftParts(ts, shift) {
  const p = cairoParts(ts);
  return p.minutes >= shift.cut ? p : { date: shiftDateByDays(p.date, -1), minutes: p.minutes + 1440, weekday: (p.weekday + 6) % 7 };
}
function minutesToLabel(min) {
  if (min === null || min === undefined) return '—';
  const total = ((min % 1440) + 1440) % 1440;
  const h = Math.floor(total / 60), m = total % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'ص' : 'م'}`;
}
function hourLabel(hour) { const h = hour % 24; const h12 = h % 12 === 0 ? 12 : h % 12; return `${h12} ${h < 12 ? 'ص' : 'م'}`; }
function durationLabel(min) {
  if (!min || min < 1) return '0 د';
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h} س${m ? ` ${m} د` : ''}` : `${m} د`;
}
function median(list) {
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
// دمج فترات [from, to] متداخلة
function mergeIntervals(list) {
  const sorted = list.filter(i => i.to > i.from).sort((a, b) => a.from - b.from);
  const out = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.from <= last.to) last.to = Math.max(last.to, i.to);
    else out.push({ from: i.from, to: i.to });
  }
  return out;
}
// وقت الشغل الفعلي: رسايل السيلز اللي بينها أقل من 15 دقيقة تتحسب شغل متصل،
// وكل فترة شغل بتاخد 3 دقايق زيادة (وقت كتابة آخر رسالة فيها). الفترات الفاضية مش بتتحسب.
const SESSION_GAP_MIN = 15;
// وقت الشغل الفعلي: الرسايل اللي بينها 15 دقيقة أو أقل = فترة شغل واحدة.
// مدة الفترة = من أول رسالة لآخر رسالة + دقيقة (يعني رد واحد = دقيقة واحدة بس، مش من 6 لحد وقت الرد).
function workSessions(events, from, to) {
  const list = events.map(e => (typeof e === 'number' ? { t: e, chat: null } : e))
    .filter(e => e.t >= from && e.t < to).sort((a, b) => a.t - b.t);
  const sessions = [];
  for (const e of list) {
    const last = sessions[sessions.length - 1];
    if (last && e.t - last.to <= SESSION_GAP_MIN * 60000) { last.to = e.t; last.msgs++; }
    else sessions.push({ from: e.t, to: e.t, msgs: 1, chats: new Set() });
    if (e.chat) sessions[sessions.length - 1].chats.add(e.chat);
  }
  for (const x of sessions) {
    // بالدقيقة زي ما الساعة مكتوبة (من 12:24 لـ 12:25 = 2 د)
    x.minutes = Math.max(1, Math.floor(x.to / 60000) - Math.floor(x.from / 60000) + 1);
    x.students = x.chats.size;
    x.fromLabel = minutesToLabel(cairoParts(x.from).minutes);
    x.toLabel = minutesToLabel(cairoParts(x.to).minutes);
    delete x.chats;
  }
  const chats = new Set(list.map(e => e.chat).filter(Boolean)).size;
  return { minutes: sessions.reduce((sum, x) => sum + x.minutes, 0), sessions, msgs: list.length, chats };
}
function overlapMs(intervals, from, to) {
  let sum = 0;
  for (const i of intervals) sum += Math.max(0, Math.min(i.to, to) - Math.max(i.from, from));
  return sum;
}

async function buildManagerReport({ period = 'last7days', accountId = null, allowedAccountIds = null } = {}) {
  await initialize();
  period = MANAGER_PERIODS.includes(period) ? period : 'last7days';
  const [startIso, endIso] = db.getReportRange(period);
  const startMs = Date.parse(startIso), endMs = Date.parse(endIso);
  const nowMs = Date.now();
  let accountIds = Array.isArray(allowedAccountIds) ? allowedAccountIds : null;
  if (accountId) accountIds = accountIds ? accountIds.filter(id => id === accountId) : [accountId];

  const excluded = getExcludedPhonesNormalized();
  const keep = row => (!accountIds || accountIds.includes(row.account_id))
    && !db.isNonCustomerChatId(row.chat_id)
    && !excluded.has(String(row.chat_id || '').split('@')[0].replace(/\D/g, ''))
    && !excluded.has(String(row.customer_phone || '').replace(/\D/g, ''))
    && !db.isExcludedChat(row.chat_id, row.customer_phone);

  const [messages, audioRows, qcChats, questions] = await Promise.all([
    db.getTodayMessages(accountId || null, null, period),
    db.getAudioMessages(accountId || null, null, period),
    getQcChats({ days: PERIOD_TO_DAYS[period], allowedAccountIds, accountId }),
    getUnansweredQuestions({ days: PERIOD_TO_DAYS[period], allowedAccountIds })
  ]);
  const textRows = messages.filter(keep);
  const voiceRows = audioRows.filter(keep);

  // نفس أرقام الموقع: الإحصائيات والليدات/الفولو أب وسرعة الرد وتطور التقييم
  const monthKey = db.getLocalDateString(new Date()).slice(0, 7);
  const [periodStats, leadContacts, monthlyScores, seenRows] = await Promise.all([
    db.getTodayStats(null, null, period).catch(() => ({ perAccount: {} })),
    db.getLeadFollowupContacts(null, null, period).catch(() => ({ leads: [], followups: [] })),
    db.getMonthlySalesScores(monthKey, accountId || null).catch(() => []),
    db.getPrisma().$queryRaw(Prisma.sql`SELECT account_id, chat_id, unread_count FROM sales_chat_seen WHERE unread_count > 0`).catch(() => [])
  ]);
  const schedules = getAccountScheduleMapSync();
  const unreadByChat = new Map();
  for (const row of seenRows) {
    const id = String(row.chat_id || '').trim().replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
    unreadByChat.set(`${row.account_id || 'unknown'}\u0000${id}`, Number(row.unread_count) || 0);
  }
  const speedMetrics = buildResponseMetrics(textRows, voiceRows, {
    periodStart: startMs, periodEnd: Math.min(endMs, nowMs), now: nowMs,
    observationHours: Math.max(24, Math.round((Math.min(endMs, nowMs) - startMs) / 3600000)),
    schedules, unreadByChat
  });
  const countBy = list => list.reduce((m, c) => (excluded.has(String(c.customerPhone || '').replace(/\D/g, '')) ? m : (m[c.accountId] = (m[c.accountId] || 0) + 1, m)), {});
  const leadsByAcc = countBy(leadContacts.leads || []);
  const followupsByAcc = countBy(leadContacts.followups || []);
  const accountsList = await loadAccounts().catch(() => []);
  const accountNameById = new Map((accountsList || []).map(a => [a.id, a.name]));
  const firstActivity = await db.getAccountsFirstActivity().catch(() => new Map());
  const uptime = await db.getAccountUptime(startIso, endIso).catch(() => ({ buckets: new Map(), firstAt: new Map(), bucketMs: 300000 }));

  const shifts = new Map();
  const shiftOf = id => {
    if (!shifts.has(id)) shifts.set(id, shiftFor(schedules.has(id) ? schedules.get(id) : DEFAULT_SCHEDULE));
    return shifts.get(id);
  };
  // «امبارح» بيقف عند 12 بالليل، فشيفت الليل محتاج باقي رسايله من النهارده.
  if (period === 'yesterday') {
    const night = [...new Set([...schedules.keys()])].filter(id => shiftOf(id).cut && (!accountIds || accountIds.includes(id)));
    await Promise.all(night.map(async id => {
      const until = endMs + shiftOf(id).cut * 60000;
      const early = r => keep(r) && Date.parse(r.timestamp) >= endMs && Date.parse(r.timestamp) < until;
      const [moreText, moreVoice] = await Promise.all([db.getTodayMessages(id, null, 'today'), db.getAudioMessages(id, null, 'today')]);
      textRows.push(...moreText.filter(early));
      voiceRows.push(...moreVoice.filter(early));
    }));
  }
  const firstDate = cairoParts(startMs).date;
  const events = [
    ...textRows.map(r => ({ accountId: r.account_id, accountName: r.account_name, chatId: r.chat_id, sender: r.sender, ts: Date.parse(r.timestamp), text: r.text || '' })),
    ...voiceRows.map(r => ({ accountId: r.account_id, accountName: r.account_name, chatId: r.chat_id, sender: r.sender, ts: Date.parse(r.timestamp), text: r.transcript || '🎤', voice: true }))
  ].filter(e => Number.isFinite(e.ts) && shiftParts(e.ts, shiftOf(e.accountId)).date >= firstDate).sort((a, b) => a.ts - b.ts);

  // الأيام في الفترة (تقويم مصر، كل يوم من 12 ص لـ 12 ص)
  const days = [];
  const lastDate = cairoParts(Math.max(startMs, endMs - 1)).date;
  for (let d = cairoParts(startMs).date; d <= lastDate; d = shiftDateByDays(d, 1)) days.push(d);
  const todayDate = cairoParts(nowMs).date;

  const reps = new Map();
  const repFor = (id, name) => {
    if (!reps.has(id)) reps.set(id, { accountId: id, accountName: accountNameById.get(id) || name || id, shift: shiftOf(id), days: new Map(), chatsByDay: new Map(), waitIntervals: [] });
    return reps.get(id);
  };
  if (accountIds) { for (const id of accountIds) if (accountNameById.has(id)) repFor(id, accountNameById.get(id)); }
  else for (const a of accountsList || []) if (a && a.id) repFor(a.id, a.name);

  const dayFor = (rep, date) => {
    if (!rep.days.has(date)) rep.days.set(date, { date, first: null, last: null, nightFirst: null, nightLast: null, salesMsgs: 0, customerMsgs: 0, salesVoices: 0, chats: new Set(), salesTs: [], salesEv: [], shiftChats: new Set(), outsideChats: new Set(), waits: [], unreplied: 0 });
    return rep.days.get(date);
  };

  for (const e of events) {
    const rep = repFor(e.accountId, e.accountName);
    const { shift } = rep;
    const parts = shiftParts(e.ts, shift);
    const day = dayFor(rep, parts.date);
    day.chats.add(e.chatId);
    if (e.sender === 'sales') {
      day.salesMsgs++;
      if (e.voice) day.salesVoices++;
      day.salesTs.push(e.ts);
      (day.salesEv || (day.salesEv = [])).push({ t: e.ts, chat: e.chatId });
      const inShift = shift.workDays.includes(parts.weekday) && parts.minutes >= shift.start && parts.minutes < shift.end;
      (inShift ? day.shiftChats : day.outsideChats).add(e.chatId);
      if (parts.minutes < shift.nightEnd) {
        if (day.nightFirst === null || parts.minutes < day.nightFirst) day.nightFirst = parts.minutes;
        if (day.nightLast === null || parts.minutes > day.nightLast) day.nightLast = parts.minutes;
      } else {
        if (day.first === null || parts.minutes < day.first) day.first = parts.minutes;
        if (day.last === null || parts.minutes > day.last) day.last = parts.minutes;
      }
    } else {
      day.customerMsgs++;
    }
  }

  // الطالب اللي كتب قبل آخر الشيفت بيتحاسب عليه في شيفت نفس اليوم، واللي كتب بعده في شيفت اليوم اللي بعده.
  // كده الشاتات القديمة اللي محدش رد عليها متفضلش تتحسب تكاسل كل يوم.
  const owningShiftEnd = (ts, shift) => {
    const p = shiftParts(ts, shift);
    const date = p.minutes < shift.end ? p.date : shiftDateByDays(p.date, 1);
    return Date.parse(getCairoDateRange(date)[0]) + shift.end * 60000;
  };

  // فترات انتظار الطلاب: من أول رسالة طالب مستنية لحد أول رد من السيلز في نفس الشات
  const byChat = new Map();
  for (const e of events) {
    const key = `${e.accountId}\u0000${e.chatId}`;
    if (!byChat.has(key)) byChat.set(key, []);
    byChat.get(key).push(e);
  }
  // رسالة محتاجة رد فعلًا: سؤال أو طلب أو فويس (مش "تمام" أو "ماشي" أو كلام عادي)
  const NEEDS_REPLY = /[?؟]|ممكن|عايز|عاوز|عايزة|عاوزة|محتاج|ازاي|إزاي|امتى|إمتى|فين|كام|ليه|إيه|ايه|هل |لو سمحت|بكام|السعر|الفلوس|المنحة|الباقة|التقديم|الأوراق|الاوراق/;
  for (const list of byChat.values()) {
    const rep = repFor(list[0].accountId, list[0].accountName);
    let waitingSince = null, needsReply = false;
    for (const e of list) {
      if (e.sender !== 'sales') {
        if (waitingSince === null && !isConcludingCustomerMessage(e.text)) { waitingSince = e.ts; needsReply = false; }
        if (waitingSince !== null && (e.voice || NEEDS_REPLY.test(e.text || ''))) needsReply = true;
      } else if (waitingSince !== null) {
        const sec = calculateBusinessSeconds(waitingSince, e.ts, rep.shift.schedule);
        dayFor(rep, shiftParts(waitingSince, rep.shift).date).waits.push(sec / 60);
        // للتكاسل: رد في نفس الشيفت، أو الطالب كان سائل/طالب حاجة. الرد بعد أيام على "تمام" مش انتظار.
        const shiftEnd = owningShiftEnd(waitingSince, rep.shift);
        if (e.ts <= shiftEnd || needsReply) rep.waitIntervals.push({ from: waitingSince, to: Math.min(e.ts, shiftEnd) });
        waitingSince = null;
      }
    }
    if (waitingSince !== null) {
      dayFor(rep, shiftParts(waitingSince, rep.shift).date).unreplied++;
      // انتظار من غير أي رد مش بيدخل في التكاسل: ممكن تكون رسالة مش محتاجة رد (بيتعد لوحده في "من غير رد")
      rep.openWaits = (rep.openWaits || 0) + 1;
    }
  }

  for (const chat of qcChats) {
    const rep = repFor(chat.accountId, chat.accountName);
    if (!chat.lastAt) continue;
    const own = shiftParts(chat.lastAt, rep.shift).date;
    const date = own < firstDate ? firstDate : own;
    if (!rep.chatsByDay.has(date)) rep.chatsByDay.set(date, []);
    rep.chatsByDay.get(date).push(chat);
  }

  const isScorable = c => c.score !== null && c.qc && c.qc.evidenceStatus !== 'insufficient';
  const CRITICAL = new Set(['V05', 'V06', 'V12', 'V13', 'V15', 'V16', 'V17']);
  const violationCodes = c => (Array.isArray(c.qc?.violations) ? c.qc.violations : []).map(v => (typeof v === 'string' ? v : v.code)).filter(Boolean);
  const chatSummary = c => ({
    customer: c.customer, customerPhone: c.customerPhone, score: c.score, scorable: isScorable(c),
    stage: c.qc?.journeyStage ?? null,
    package: c.qc?.packageDiscussed && !['none', 'unclear'].includes(c.qc.packageDiscussed) ? c.qc.packageDiscussed : '',
    deal: c.qc?.deal ? { status: c.qc.deal.status, probability: c.qc.deal.probability, reason: c.qc.deal.reason || '', blocker: c.qc.deal.blocker || '' } : null,
    violations: violationCodes(c),
    violationDetails: (Array.isArray(c.qc?.violations) ? c.qc.violations : []).filter(v => v && v.code).slice(0, 3).map(v => ({ code: v.code, quote: v.quote || '', quoteFrom: v.quoteFrom || 'sales', betterReply: v.betterReply || '' })),
    critical: violationCodes(c).some(code => CRITICAL.has(code)) || c.qc?.priceCorrect === false,
    nextStep: c.qc?.nextStep && c.qc.nextStep.defined ? (c.qc.nextStep.description || '') : '',
    conduct: (c.qc?.conduct?.flags || []).map(f => ({ type: f.type, severity: f.severity, quote: f.quote, explanation: f.explanation })),
    summary: c.qc?.brief || c.qc?.summary || '',
    fullSummary: c.qc?.summary || '',
    allViolations: (Array.isArray(c.qc?.violations) ? c.qc.violations : []).filter(v => v && v.code).map(v => ({ code: v.code, time: v.time || '', quote: v.quote || '', quoteFrom: v.quoteFrom || 'sales', explanation: v.explanation || '', betterReply: v.betterReply || '' })),
    unansweredQuestions: (c.qc?.unansweredQuestions || []).filter(q => q.status !== 'answered').map(q => ({ question: q.question, status: q.status, inPlaybook: Boolean(q.inPlaybook) })),
    nextStepDue: c.qc?.nextStep && c.qc.nextStep.defined ? (c.qc.nextStep.due || '') : '',
    noNextStep: Boolean(c.qc && c.qc.evidenceStatus !== 'insufficient' && !(c.qc.nextStep && c.qc.nextStep.defined)),
    priceQuoted: c.qc?.priceQuoted || '',
    priceCorrect: c.qc?.priceCorrect ?? null,
    strengths: Array.isArray(c.qc?.strengths) ? c.qc.strengths.filter(Boolean) : []
  });

  const out = [];
  for (const rep of reps.values()) {
    const { shift } = rep;
    const waitUnion = mergeIntervals(rep.waitIntervals);
    const trackedFrom = firstActivity.has(rep.accountId) ? cairoParts(firstActivity.get(rep.accountId)).date : null;
    const dayRows = days.filter(date => trackedFrom && date >= trackedFrom).map(date => {
      const d = rep.days.get(date) || { first: null, last: null, nightFirst: null, nightLast: null, salesMsgs: 0, customerMsgs: 0, salesVoices: 0, chats: new Set(), salesTs: [], salesEv: [], shiftChats: new Set(), outsideChats: new Set(), waits: [], unreplied: 0 };
      const dayStartMs = Date.parse(getCairoDateRange(date)[0]);
      const weekday = cairoParts(dayStartMs + 12 * 3600000).weekday;
      const isWorkDay = shift.workDays.includes(weekday);
      const isToday = date === todayDate;
      const shiftStartMs = dayStartMs + shift.start * 60000;
      const shiftEndMs = dayStartMs + shift.end * 60000;
      const shiftOver = nowMs >= shiftEndMs;
      const shiftStarted = nowMs >= shiftStartMs;
      const salesTs = [...d.salesTs].sort((a, b) => a - b);
      const nightStartMs = dayStartMs + shift.nightEnd * 60000;
      const nightMsgs = salesTs.filter(t => t < nightStartMs).length;
      const salesBefore = salesTs.filter(t => t >= nightStartMs && t < shiftStartMs).length;
      const dayTs = salesTs.filter(t => t >= nightStartMs);
      const salesAfter = salesTs.filter(t => t >= shiftEndMs).length;

      // نشاط ساعة بساعة جوه الشيفت
      const hours = [];
      for (let h = Math.floor(shift.start / 60); h < shift.end / 60; h++) {
        const hs = Math.max(shiftStartMs, dayStartMs + h * 3600000), he = Math.min(shiftEndMs, dayStartMs + (h + 1) * 3600000);
        const sales = salesTs.filter(t => t >= hs && t < he).length;
        const waitingMin = Math.round(overlapMs(waitUnion, hs, Math.min(he, nowMs)) / 60000);
        let cls;
        if (!isWorkDay) cls = 'off';
        else if (hs >= nowMs) cls = 'future';
        else if (sales) cls = 'active';
        else if (waitingMin >= NEGLECT_HOUR_MIN) cls = 'neglect';
        else cls = 'quiet';
        hours.push({ hour: h, label: hourLabel(h), sales, waitingMin, cls });
      }

      // فترات التكاسل: طالب مستني ومفيش ولا رسالة من السيلز 30 دقيقة أو أكتر (بعد ما بدأ شغله)
      const gaps = [];
      if (isWorkDay && dayTs.length) {
        const clipFrom = Math.max(shiftStartMs, dayTs[0]);
        // بعد آخر رسالة = مشي بدري (ليه وسم لوحده)، مش تكاسل
        const clipTo = Math.min(shiftEndMs, nowMs, Math.max(dayTs[dayTs.length - 1], clipFrom));
        for (const seg of waitUnion) {
          const from = Math.max(seg.from, clipFrom), to = Math.min(seg.to, clipTo);
          if (to - from < IDLE_GAP_MIN * 60000) continue;
          const points = [from, ...salesTs.filter(t => t > from && t < to), to];
          for (let i = 1; i < points.length; i++) {
            const minutes = Math.floor(points[i] / 60000) - Math.floor(points[i - 1] / 60000);
            if (minutes >= IDLE_GAP_MIN) gaps.push({ from: points[i - 1], to: points[i], minutes });
          }
        }
      }
      let slackMin = gaps.reduce((s, g) => s + g.minutes, 0);

      // فترات النشاط: الساعات المتتالية اللي بعت فيها رسايل جوه الشيفت (مثلاً من 10 ص لـ 1 م)
      const activeRanges = [];
      for (const h of hours) {
        if (h.cls !== 'active') continue;
        const last = activeRanges[activeRanges.length - 1];
        if (last && last.to === h.hour) last.to = h.hour + 1;
        else activeRanges.push({ from: h.hour, to: h.hour + 1 });
      }

      const dayEndMs = dayStartMs + (shift.cut + 1440) * 60000;
      const ev = d.salesEv || [];
      const noWork = { minutes: 0, sessions: [], msgs: 0, chats: 0 };
      const morningWork = isWorkDay ? workSessions(ev, nightStartMs, shiftStartMs) : noWork;
      const eveningWork = isWorkDay ? workSessions(ev, shiftEndMs, dayEndMs) : workSessions(ev, nightStartMs, dayEndMs);
      const nightWork = workSessions(ev, dayStartMs + shift.cut * 60000, nightStartMs);
      const shiftWork = isWorkDay ? workSessions(ev, shiftStartMs, shiftEndMs) : noWork;
      // أول وآخر رسالة جوه الشيفت بس (بمواعيد السيلز)، من غير شغل البونص والأوفر تايم
      const shiftTs = isWorkDay ? salesTs.filter(t => t >= shiftStartMs && t < shiftEndMs) : [];
      const shiftFirst = shiftTs.length ? cairoParts(shiftTs[0]).minutes : null;
      const shiftLast = shiftTs.length ? cairoParts(shiftTs[shiftTs.length - 1]).minutes : null;
      const earlyStartMin = morningWork.minutes;
      const nightMin = nightWork.minutes;
      const eveningMin = eveningWork.minutes;
      // الأوفر تايم المحسوب: كل جزء لوحده لازم يكون 5 دقايق شغل فعلي على الأقل
      const overtimeMin = (eveningMin >= EXTRA_MIN ? eveningMin : 0) + (nightMin >= EXTRA_MIN ? nightMin : 0);
      // الشيفت دقيقة بدقيقة: كان شغال إمتى، وساكت إمتى (تكاسل لو في طالب مستني 30 د أو أكتر).
      // كل دقيقة في الشيفت بتتحسب مرة واحدة بس، فمجموع الفترات = مدة الشيفت بالظبط.
      const shiftTimeline = [];
      const shiftSplit = { workMin: 0, slackMin: 0, quietMin: 0, beforeMin: 0, afterMin: 0, totalMin: 0 };
      if (isWorkDay && shiftStarted) {
        const M = ms => Math.floor(ms / 60000);
        const startM = M(shiftStartMs), endM = Math.max(startM, M(Math.min(shiftEndMs, nowMs)));
        shiftSplit.totalMin = endM - startM;
        const lbl = m => minutesToLabel(cairoParts(m * 60000).minutes);
        const works = shiftWork.sessions.map(x => ({ type: 'work', from: M(x.from), to: M(x.to) + 1, msgs: x.msgs, students: x.students }));
        const firstW = works.length ? works[0].from : null, lastW = works.length ? works[works.length - 1].to : null;
        const idleType = (from, to) => firstW === null ? 'none' : to <= firstW ? 'before' : from >= lastW ? 'after' : 'quiet';
        const push = (type, from, to, extra = {}) => {
          if (to <= from) return;
          shiftTimeline.push({ type, fromMin: from - M(dayStartMs), toMin: to - M(dayStartMs), fromLabel: lbl(from), toLabel: type === 'work' ? lbl(to - 1) : lbl(to), minutes: to - from, msgs: extra.msgs || 0, students: extra.students || 0 });
        };
        const segs = [...works, ...gaps.map(g => ({ type: 'slack', from: M(g.from), to: M(g.to) }))]
          .sort((x, y) => x.from - y.from || (x.type === 'work' ? -1 : 1));
        let cur = startM;
        for (const sg of segs) {
          const from = Math.max(sg.from, cur), to = Math.min(sg.to, endM);
          if (to <= from) continue;
          if (from > cur) push(idleType(cur, from), cur, from);
          push(sg.type, from, to, sg);
          cur = to;
        }
        if (cur < endM) push(idleType(cur, endM), cur, endM);
        for (const x of shiftTimeline) {
          const k = x.type === 'work' ? 'workMin' : x.type === 'slack' ? 'slackMin' : x.type === 'quiet' ? 'quietMin' : x.type === 'before' ? 'beforeMin' : 'afterMin';
          shiftSplit[k] += x.minutes;
        }
      }
      // التكاسل في الوسم = نفس دقايق الجدول بالظبط
      if (shiftTimeline.length) slackMin = shiftSplit.slackMin;
      const slackRanges = shiftTimeline.filter(x => x.type === 'slack');
      const msgsAr = n => n === 1 ? 'رسالة واحدة' : n === 2 ? 'رسالتين' : n <= 10 ? `${n} رسايل` : `${n} رسالة`;
      const studentsAr = n => n === 1 ? 'طالب واحد' : n === 2 ? 'طالبين' : n <= 10 ? `${n} طلاب` : `${n} طالب`;
      const timesAr = n => n === 1 ? 'مرة واحدة' : n === 2 ? 'مرتين' : `${n} مرات`;
      const sessionText = x => `${x.fromLabel === x.toLabel ? `الساعة ${x.fromLabel}` : `من ${x.fromLabel} لـ ${x.toLabel}`}: ${durationLabel(x.minutes)}، ${msgsAr(x.msgs)}${x.students ? `، ${studentsAr(x.students)}` : ''}`;
      const span = w => {
        const shown = w.sessions.slice(0, 4).map(sessionText).join(' · ');
        return `${timesAr(w.sessions.length)} — ${shown}${w.sessions.length > 4 ? ` · و${w.sessions.length - 4} مرات كمان (التفاصيل في جدول الشغل برة المواعيد)` : ''}`;
      };
      const outsideSessions = [
        ...nightWork.sessions.map(x => ({ ...x, kind: 'night', kindLabel: 'بالليل بعد 12' })),
        ...morningWork.sessions.map(x => ({ ...x, kind: 'before', kindLabel: `قبل ${shift.startShort}` })),
        ...eveningWork.sessions.map(x => ({ ...x, kind: isWorkDay ? 'after' : 'offday', kindLabel: isWorkDay ? `بعد ${shift.endShort}` : 'يوم الإجازة' }))
      ].map(x => ({ kind: x.kind, kindLabel: x.kindLabel, fromMin: Math.floor((x.from - dayStartMs) / 60000), toMin: Math.floor((x.to - dayStartMs) / 60000) + 1, fromLabel: x.fromLabel, toLabel: x.toLabel, minutes: x.minutes, msgs: x.msgs, students: x.students }));
      const lateMin = isWorkDay && d.first !== null && d.first > shift.start ? Math.min(d.first, shift.end) - shift.start : 0;
      const earlyLeaveMin = isWorkDay && d.last !== null && shiftOver && d.last < shift.end ? shift.end - d.last : 0;
      const isLate = lateMin > ATTENDANCE_GRACE_MIN;
      const isEarlyLeave = earlyLeaveMin > ATTENDANCE_GRACE_MIN;
      const daySales = d.first !== null;
      // البرنامج كان شغال وواتساب متصل قد إيه جوه الشيفت (بيتسجل كل 5 دقايق)
      const upSet = uptime.buckets.get(rep.accountId);
      const upFirst = uptime.firstAt.get(rep.accountId);
      const uptimeKnown = Boolean(upFirst && upFirst <= shiftStartMs);
      let connectedShiftMin = 0;
      if (upSet) for (const b of upSet) connectedShiftMin += Math.max(0, Math.min(b + uptime.bucketMs, shiftEndMs, nowMs) - Math.max(b, shiftStartMs)) / 60000;
      connectedShiftMin = Math.round(connectedShiftMin);
      const shiftSoFarMin = Math.max(0, Math.round((Math.min(shiftEndMs, nowMs) - shiftStartMs) / 60000));
      const noSalesDue = isWorkDay && !daySales && (shiftOver || (isToday && shiftStarted && nowMs - shiftStartMs > 2 * 3600000));
      // غياب بخصم بس لو متأكدين: طلاب بعتوا ومردّش (يعني البرنامج كان بيلقط)، أو البرنامج كان متصل نص الشيفت على الأقل
      const absent = noSalesDue && (d.customerMsgs > 0 || (uptimeKnown && connectedShiftMin >= shiftSoFarMin / 2));
      const offline = noSalesDue && !absent;

      // الوسوم: بونص / أوفر تايم / خصم
      const tags = [];
      if (!isWorkDay) {
        if (daySales) tags.push(eveningMin >= EXTRA_MIN
          ? { kind: 'overtime', cls: 'ot', text: `اشتغل يوم الإجازة ${durationLabel(eveningMin)} فعلي (${span(eveningWork)}) · أوفر تايم` }
          : { kind: 'outside', cls: 'dim', text: `رد يوم الإجازة ${durationLabel(eveningMin)} بس (${span(eveningWork)}) · مش محسوب (أقل من ${EXTRA_MIN} دقايق)` });
        else if (!nightMin) tags.push({ kind: 'off', cls: 'dim', text: `إجازة (${WEEKDAY_NAMES[weekday]})` });
      } else if (absent) {
        tags.push({ kind: 'absent', cls: 'bad', text: d.customerMsgs ? 'مردّش على أي طالب طول اليوم · خصم' : 'مفيش أي نشاط (غياب أو البرنامج كان مقفول) · خصم' });
      } else if (offline) {
        tags.push({ kind: 'offline', cls: 'warn', text: uptimeKnown
          ? `مفيش رسايل، والبرنامج كان مقفول أو واتساب فاصل (اتصل ${durationLabel(connectedShiftMin)} بس من الشيفت) · مش محسوب غياب، راجع معاه`
          : 'مفيش رسايل ومش متسجل لو البرنامج كان شغال اليوم ده · مش محسوب غياب، راجع معاه' });
      } else if (!daySales) {
        tags.push({ kind: 'pending', cls: 'dim', text: shiftStarted ? 'لسه مبعتش ولا رسالة' : 'الشيفت لسه مبدأش' });
      } else {
        if (earlyStartMin >= EXTRA_MIN) tags.push({ kind: 'bonus', cls: 'bonus', text: `اشتغل قبل ${shift.startShort}: ${durationLabel(earlyStartMin)} فعلي (${span(morningWork)}) · بونص` });
        else if (morningWork.msgs) tags.push({ kind: 'outside', cls: 'dim', text: `رد قبل ${shift.startShort}: ${durationLabel(earlyStartMin)} بس (${span(morningWork)}) · مش محسوب بونص (أقل من ${EXTRA_MIN} دقايق)` });
        if (isLate) tags.push({ kind: 'late', cls: 'bad', text: `اتأخر ${durationLabel(lateMin)} (أول رسالة ${minutesToLabel(d.first)}) · خصم` });
        if (slackMin >= IDLE_GAP_MIN) tags.push({ kind: 'slack', cls: 'bad', text: `تكاسل ${durationLabel(slackMin)}: سكت ${timesAr(slackRanges.length)} وطلاب مستنيين (${slackRanges.slice(0, 3).map(g => `${g.fromLabel}–${g.toLabel}: ${durationLabel(g.minutes)}`).join('، ')}${slackRanges.length > 3 ? ` و${slackRanges.length - 3 === 1 ? 'مرة' : slackRanges.length - 3 === 2 ? 'مرتين' : `${slackRanges.length - 3} مرات`} كمان (في جدول الشيفت دقيقة بدقيقة)` : ''}) · خصم` });
        if (isEarlyLeave) tags.push({ kind: 'early_leave', cls: 'warn', text: `آخر رسالة ${minutesToLabel(d.last)} قبل ${shift.endShort} بـ ${durationLabel(earlyLeaveMin)}` });
        if (eveningMin >= EXTRA_MIN) tags.push({ kind: 'overtime', cls: 'ot', text: `اشتغل بعد ${shift.endShort}: ${durationLabel(eveningMin)} فعلي (${span(eveningWork)}) · أوفر تايم` });
        else if (eveningWork.msgs) tags.push({ kind: 'outside', cls: 'dim', text: `رد بعد ${shift.endShort}: ${durationLabel(eveningMin)} بس (${span(eveningWork)}) · مش محسوب أوفر تايم (أقل من ${EXTRA_MIN} دقايق)` });
        if (!tags.some(t => ['late', 'slack', 'early_leave'].includes(t.kind))) tags.unshift({ kind: 'ok', cls: 'good', text: isToday && !shiftOver ? 'بدأ في ميعاده (الشيفت لسه شغال)' : 'ملتزم بالمواعيد' });
      }

      if (nightWork.msgs) tags.push(nightMin >= EXTRA_MIN
        ? { kind: 'overtime', cls: 'ot', text: `اشتغل بالليل بعد 12: ${durationLabel(nightMin)} فعلي (${span(nightWork)}) · أوفر تايم` }
        : { kind: 'outside', cls: 'dim', text: `رد بالليل بعد 12: ${durationLabel(nightMin)} بس (${span(nightWork)}) · مش محسوب أوفر تايم (أقل من ${EXTRA_MIN} دقايق)` });

      const dayChats = (rep.chatsByDay.get(date) || []).map(chatSummary);
      const scored = dayChats.filter(c => c.scorable);
      const waitMedian = median(d.waits);
      const pastHours = hours.filter(h => h.cls !== 'future' && h.cls !== 'off');
      return {
        date, weekday: WEEKDAY_NAMES[weekday], isWorkDay, isToday, absent,
        first: d.first, last: d.last, firstLabel: minutesToLabel(d.first), lastLabel: minutesToLabel(d.last),
        shiftFirst, shiftLast, shiftFirstLabel: minutesToLabel(shiftFirst), shiftLastLabel: minutesToLabel(shiftLast), shiftMsgs: shiftTs.length,
        earlyStartMin, overtimeMin, outsideSessions, outsideWorkMin: earlyStartMin + eveningMin + nightMin, outsideMsgs: morningWork.msgs + eveningWork.msgs + nightWork.msgs,
        shiftWorkMin: shiftWork.minutes, shiftSessions: shiftWork.sessions.length, shiftTimeline, shiftSplit, offline, uptimeKnown, connectedShiftMin: uptimeKnown ? connectedShiftMin : null, lateMin: isLate ? lateMin : 0, earlyLeaveMin: isEarlyLeave ? earlyLeaveMin : 0, slackMin,
        tags, status: tags[0]?.text || '', statusCls: tags.find(t => t.cls === 'bad')?.cls || tags[0]?.cls || 'dim',
        hours, activeRanges: activeRanges.map(r => ({ from: hourLabel(r.from), to: hourLabel(r.to), hours: r.to - r.from })), activeHours: pastHours.filter(h => h.cls === 'active').length, neglectHours: pastHours.filter(h => h.cls === 'neglect').length, shiftHours: pastHours.length,
        gaps: gaps.sort((a, b) => b.minutes - a.minutes).slice(0, 5).map(g => ({ from: minutesToLabel(cairoParts(g.from).minutes), to: minutesToLabel(cairoParts(g.to).minutes), minutes: g.minutes })),
        salesMsgs: d.salesMsgs, salesVoices: d.salesVoices, customerMsgs: d.customerMsgs, chats: d.chats.size,
        nightMsgs, nightLabel: d.nightFirst !== null ? `من ${minutesToLabel(d.nightFirst)} لـ ${minutesToLabel(d.nightLast)}` : '', salesBefore, salesAfter, shiftChats: d.shiftChats.size, outsideChats: d.outsideChats.size,
        replies: d.waits.length, medianReplyMin: waitMedian === null ? null : Math.round(waitMedian),
        longestWaitMin: d.waits.length ? Math.round(Math.max(...d.waits)) : null,
        under5: d.waits.length ? Math.round(d.waits.filter(w => w <= 5).length * 100 / d.waits.length) : null,
        unreplied: d.unreplied,
        avgScore: scored.length ? Math.round(scored.reduce((s, c) => s + c.score, 0) / scored.length) : null,
        critical: dayChats.filter(c => c.critical).length,
        evaluatedChats: dayChats.sort((a, b) => (a.score ?? 999) - (b.score ?? 999))
      };
    });
    const allChats = dayRows.flatMap(d => d.evaluatedChats);
    const scored = allChats.filter(c => c.scorable);
    const workRows = dayRows.filter(d => d.isWorkDay && !d.tags.some(t => t.kind === 'pending'));
    const worked = workRows.filter(d => d.first !== null);
    const vCount = {};
    for (const c of allChats) for (const code of c.violations) vCount[code] = (vCount[code] || 0) + 1;
    const deals = {};
    for (const c of allChats) if (c.deal && c.deal.status && c.deal.status !== 'none') deals[c.deal.status] = (deals[c.deal.status] || 0) + 1;
    const allWaits = [...rep.days.values()].flatMap(d => d.waits);
    const firstTimes = worked.map(d => d.first).filter(v => v !== null);
    const lastTimes = worked.filter(d => !d.isToday).map(d => d.last).filter(v => v !== null);
    const shiftFirsts = worked.map(d => d.shiftFirst).filter(v => v !== null);
    const shiftLasts = worked.filter(d => !d.isToday).map(d => d.shiftLast).filter(v => v !== null);
    const avgLabel = list => list.length ? minutesToLabel(Math.round(list.reduce((a, b) => a + b, 0) / list.length)) : '—';
    const sumOf = (rows, key) => rows.reduce((s, d) => s + (d[key] || 0), 0);
    const countOf = (kind) => dayRows.filter(d => d.tags.some(t => t.kind === kind)).length;
    const shiftHours = sumOf(workRows, 'shiftHours');
    out.push({
      accountId: rep.accountId, accountName: rep.accountName,
      trackedFrom,
      schedule: { startLabel: shift.startLabel, endLabel: shift.endLabel, startShort: shift.startShort, endShort: shift.endShort, startMin: shift.start, endMin: shift.end, workDays: shift.workDayNames, offDays: shift.offDayNames, custom: shift.custom },
      totals: {
        workDays: workRows.length, daysWorked: worked.length,
        absentDays: workRows.filter(d => d.absent).length, offlineDays: workRows.filter(d => d.offline).length,
        bonusDays: countOf('bonus'), bonusMin: sumOf(dayRows.filter(d => d.tags.some(t => t.kind === 'bonus')), 'earlyStartMin'),
        overtimeDays: countOf('overtime'), overtimeMin: sumOf(dayRows.filter(d => d.tags.some(t => t.kind === 'overtime')), 'overtimeMin'),
        outsideWorkMin: sumOf(dayRows, 'outsideWorkMin'), outsideMsgs: sumOf(dayRows, 'outsideMsgs'), shiftWorkMin: sumOf(dayRows, 'shiftWorkMin'), shiftSplit: ['workMin', 'slackMin', 'quietMin', 'beforeMin', 'afterMin', 'totalMin'].reduce((o, k) => { o[k] = dayRows.filter(r => (r.shiftTimeline || []).some(x => x.type === 'work')).reduce((sum, r) => sum + ((r.shiftSplit && r.shiftSplit[k]) || 0), 0); return o; }, {}),
        lateDays: countOf('late'), lateMin: sumOf(dayRows, 'lateMin'),
        slackDays: countOf('slack'), slackMin: sumOf(dayRows.filter(d => d.tags.some(t => t.kind === 'slack')), 'slackMin'),
        earlyLeaveDays: countOf('early_leave'), earlyLeaveMin: sumOf(dayRows, 'earlyLeaveMin'),
        offDaysWorked: dayRows.filter(d => !d.isWorkDay && d.first !== null).length,
        activeHours: sumOf(workRows, 'activeHours'), neglectHours: sumOf(workRows, 'neglectHours'), shiftHours,
        activePct: shiftHours ? Math.round(sumOf(workRows, 'activeHours') * 100 / shiftHours) : null,
        shiftChats: sumOf(dayRows, 'shiftChats'), outsideChats: sumOf(dayRows, 'outsideChats'),
        avgFirst: firstTimes.length ? minutesToLabel(Math.round(firstTimes.reduce((a, b) => a + b, 0) / firstTimes.length)) : '—',
        avgShiftFirst: avgLabel(shiftFirsts), avgShiftLast: avgLabel(shiftLasts),
        avgLast: lastTimes.length ? minutesToLabel(Math.round(lastTimes.reduce((a, b) => a + b, 0) / lastTimes.length)) : '—',
        salesMsgs: sumOf(dayRows, 'salesMsgs'), salesVoices: sumOf(dayRows, 'salesVoices'), customerMsgs: sumOf(dayRows, 'customerMsgs'),
        chats: new Set([...rep.days.values()].flatMap(d => [...d.chats])).size,
        medianReplyMin: median(allWaits) === null ? null : Math.round(median(allWaits)),
        under5: allWaits.length ? Math.round(allWaits.filter(w => w <= 5).length * 100 / allWaits.length) : null,
        unreplied: sumOf(dayRows, 'unreplied'),
        evaluated: allChats.length, scored: scored.length,
        avgScore: scored.length ? Math.round(scored.reduce((s, c) => s + c.score, 0) / scored.length) : null,
        critical: allChats.filter(c => c.critical).length,
        topViolations: Object.entries(vCount).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([code, count]) => ({ code, count })),
        deals,
        conduct: allChats.flatMap(c => c.conduct.map(f => ({ ...f, customer: c.customer })))
      },
      questions: (questions || []).filter(q => q.accountId === rep.accountId).map(q => ({ customer: q.customer, question: q.question, status: q.status, salesReply: q.salesReply, inPlaybook: q.inPlaybook })),
      textAbuse: buildTextAbuseEvidence(textRows.filter(r => r.account_id === rep.accountId)),
      voiceAbuse: buildAudioEvidence(voiceRows.filter(r => r.account_id === rep.accountId)).filter(a => a.abusive).map(a => ({ time: a.time, timestamp: a.timestamp, sender: a.sender, customerName: a.customerName, transcript: a.transcript })),
      voices: buildAudioEvidence(voiceRows.filter(r => r.account_id === rep.accountId))
        .sort((a, b) => Number(Boolean(b.abusive)) - Number(Boolean(a.abusive)) || String(a.timestamp).localeCompare(String(b.timestamp)))
        .map(a => ({ time: a.time, timestamp: a.timestamp, sender: a.sender, customerName: a.customerName, customerPhone: a.customerPhone, durationSec: a.durationSec, transcript: a.transcript, tone: a.tone, abuseLabel: a.abuseLabel, abuseReason: a.abuseReason, abusive: Boolean(a.abusive) })),
      stats: {
        chats: periodStats.perAccount?.[rep.accountId]?.chats || 0,
        totalMessages: periodStats.perAccount?.[rep.accountId]?.totalMessages || 0,
        salesMessages: periodStats.perAccount?.[rep.accountId]?.salesMessages || 0,
        customerMessages: periodStats.perAccount?.[rep.accountId]?.customerMessages || 0,
        leads: leadsByAcc[rep.accountId] || 0,
        followups: followupsByAcc[rep.accountId] || 0
      },
      speed: speedMetrics.perAccount?.[rep.accountId] || null,
      monthly: (monthlyScores || []).filter(r => r.account_id === rep.accountId).map(r => ({
        date: String(r.score_date instanceof Date ? db.getLocalDateString(r.score_date) : r.score_date).slice(0, 10),
        score: Number(r.overall_score) || 0, leads: Number(r.lead_count) || 0, followups: Number(r.followup_count) || 0,
        conversations: Number(r.conversation_count) || 0, improvement: r.improvement || ''
      })),
      days: dayRows
    });
  }
  out.sort((a, b) => (b.totals.salesMsgs - a.totals.salesMsgs));
  return {
    success: true, period, periodLabel: PERIOD_LABELS[period], singleRep: Boolean(accountId),
    policy: { start: minutesToLabel(hhmmToMinutes(DEFAULT_SCHEDULE.start)), end: minutesToLabel(hhmmToMinutes(DEFAULT_SCHEDULE.end)), offDay: 'الجمعة', graceMin: ATTENDANCE_GRACE_MIN, idleGapMin: IDLE_GAP_MIN, extraMin: EXTRA_MIN, sessionGapMin: SESSION_GAP_MIN },
    from: startIso, to: endIso, fromLabel: formatCairoDateTime(new Date(startMs)), toLabel: formatCairoDateTime(new Date(endMs)),
    generatedAt: formatCairoDateTime(new Date()), days, reps: out
  };
}

module.exports = {
  buildManagerReport,
  initialize,
  setUserDataPath,
  loadAccounts,
  saveAccounts,
  saveAccount,
  withCurrentNames,
  loadSettings,
  saveSettings,
  getExcludedPhonesNormalized,
  getAccountScheduleMapSync,
  generateDailyReport,
  getMonthlySalesScores,
  getTodayStats,
  getPeriodActivity,
  getPeriodVoices,
  getTodayMessagesPreview,
  testGeminiConnection,
  buildResponseMetrics,
  shiftDateByDays,
  getChatsList,
  getChatMessages,
  findChatsByPhone,
  getFullChat,
  getLatestMessageIds,
  getNewMessagesSince,
  getRecentSalesSeenUpdates,
  getUnreadCounts,
  getCustomerBrief,
  generateOrUpdateCustomerBrief,
  runDailyBriefsUpdate,
  runChatQcSweep,
  getQcSummary,
  getUnansweredQuestions,
  getQcChats,
  countPendingQc,
  refreshQcForPeriod,
  exportMessagesCsv,
  exportQcCsv,
  startQcBackfill,
  getQcBackfillState,
  getModelStatus: () => gemini.getModelStatus(),
  DATA_RETENTION_DAYS,
  isInShift,
  // للاختبارات بس
  __test: { verifyViolationQuotes, verifyConductQuotes, verifyDealEvidence, shiftFor, workSessions, minutesToLabel, durationLabel }
};
