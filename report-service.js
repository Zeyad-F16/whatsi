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
          name: r.account_name,
          schedule: { enabled: true, start: '10:00', end: '19:00', workDays: [6, 0, 1, 2, 3, 4] }
        }));
      }
    }
  } catch (e) {}

  return [];
}

async function saveAccounts(accounts) {
  try {
    const p = getAccountsFilePath();
    fs.writeFileSync(p, JSON.stringify(accounts, null, 2), 'utf-8');
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

function getAccountScheduleMapSync() {
  try {
    const p = getAccountsFilePath();
    if (fs.existsSync(p)) {
      const accounts = JSON.parse(fs.readFileSync(p, 'utf-8'));
      const map = new Map();
      for (const acc of accounts) {
        if (acc && acc.id) {
          map.set(acc.id, acc.schedule || { enabled: true, start: '10:00', end: '19:00', workDays: [6, 0, 1, 2, 3, 4] });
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

function buildAudioSummary(audioRows) {
  if (!audioRows || audioRows.length === 0) return 'لا توجد تسجيلات صوتية مسجلة في هذه الفترة.';
  const lines = audioRows.map((audio, index) => {
    const time = formatCairoTime(audio.timestamp);
    const sender = audio.sender === 'sales' ? `السيلز (${audio.account_name || 'غير معروف'})` : 'العميل';
    const student = audio.customer_name ? `العميل: ${audio.customer_name}` : `الهاتف: ${db.formatPhoneNumber(audio.customer_phone)}`;
    const duration = audio.duration_sec ? ` [المدة: ${audio.duration_sec} ثانية]` : '';
    if (audio.transcript) {
      const evidence = getAudioClassification(audio.transcript, audio.tone_analysis);
      const tone = evidence.tone ? ` | نبرة الصوت: ${evidence.tone}` : '';
      return `[${time}] 🎤 رسالة صوتية ${index + 1} — ${sender} | ${student}${duration}\nتصنيف المحتوى: ${evidence.label}${evidence.reason ? ` (${evidence.reason})` : ''}\nالتفريغ: "${audio.transcript}"${tone}`;
    }
    if (new Date(audio.timestamp).getTime() < audioTimestampCutoff * 1000) {
      return `[${time}] 🎤 رسالة صوتية ${index + 1} — ${sender} | ${student}${duration}\nℹ️ تم تجاوز تفريغها لأنها أقدم من حد بدء التطبيق`;
    }
    return `[${time}] 🎤 رسالة صوتية ${index + 1} — ${sender} | ${student}${duration}\n⚠️ لم يتمكن النظام من جلب ملف الصوت لتفريغه`;
  });
  return `═══ الرسائل الصوتية المسجلة: ${audioRows.length} رسالة ═══\n${lines.join('\n\n')}`;
}

function removeDuplicateActivitySection(text) {
  if (!text) return text;
  return text.replace(/\n\s*#{1,6}\s*(?:نشاط الحسابات اليومي|ملخص النشاط اليومي)[\s\S]*?(?=\n#{1,6}\s|\n---|\Z)/g, '\n').trim();
}

function hasUsefulReportAppendix(appendix) {
  if (!appendix) return false;
  const stripped = String(appendix).trim();
  if (!stripped) return false;
  const boilerplatePatterns = [
    /^(?:لا\s+توجد\s+رسائل\s+جديدة|لا\s+يوجد\s+تحديث\s+جديد|لم\s+تطرأ\s+تغييرات|لا\s+توجد\s+إضافات)/i,
    /^(?:التقرير\s+الحالي\s+شامل|لا\s+جديد\s+يستدعي\s+التحديث)/i
  ];
  return !boilerplatePatterns.some(pat => pat.test(stripped));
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
          customerName: lastMsg.customer_name || '',
          customerPhone: lastMsg.customer_phone || '',
          lastMessage: lastMsg.source === 'audio' ? '🎤 فويس' : String(lastMsg.text || lastMsg.message || '').slice(0, 120),
          since: new Date(waitingSince).toISOString(),
          unseen,
          unreadCount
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

function applyEvidenceGate(reportText, scores, evidenceByAccount) {
  const normalized = (scores || []).map(score => {
    const evidence = evidenceByAccount[score.accountId];
    if (!evidence || evidence.status === 'insufficient') {
      return { ...score, overallScore: 0, evidenceStatus: 'insufficient', evidenceNote: evidence?.note || 'دليل غير كافٍ' };
    }
    return { ...score, evidenceStatus: 'sufficient', evidenceNote: evidence.note };
  });
  const insufficientNames = Object.values(evidenceByAccount).filter(row => row.status === 'insufficient').map(row => row.accountName);
  let text = reportText;
  for (const name of insufficientNames) {
    const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const namePattern = new RegExp(`(^#{1,6}[^\\n]*${escaped}[^\\n]*\\n[\\s\\S]{0,500}?)(?:الدرجة الإجمالية|الدرجة الكلية|الدرجة)\\s*[:：]?\\s*\\d+\\s*\\/?\\s*100`, 'm');
    text = text.replace(namePattern, `$1**التقييم: دليل غير كافٍ**`);
  }
  return { report: text, scores: normalized };
}

function reportStatsForEmpty(dateStats, contacts) {
  return { ...dateStats, leadCount: contacts.leadCount, followupCount: contacts.followupCount };
}

async function generateDailyReportInternal({ accountId, period, allowEmpty = false } = {}) {
  await initialize();
  period = ['today', 'yesterday', 'last48h', 'last7days', 'thisMonth'].includes(period) ? period : 'today';
  const cairoToday = db.getLocalDateString();
  const selectedDate = period === 'yesterday' ? shiftDateByDays(cairoToday, -1) : cairoToday;
  const reportDate = period === 'today'
    ? selectedDate.split('-').reverse().join('/')
    : period === 'yesterday'
      ? `أمس (${selectedDate.split('-').reverse().join('/')})`
      : period === 'thisMonth'
        ? `الشهر الحالي حتى ${formatCairoDateTime()}`
      : period === 'last7days'
        ? `آخر 7 أيام حتى ${formatCairoDateTime()}`
        : `آخر 48 ساعة حتى ${formatCairoDateTime()}`;

  const cutoffDate = db.getLocalDateString(new Date(Date.now() - DATA_RETENTION_MS));
  const cacheableDate = selectedDate > cutoffDate;
  const isMonth = period === 'thisMonth';
  const sourceVersion = isMonth ? '' : await db.getDailyReportRevision(accountId || null, selectedDate, period);
  // تقرير الشهر مبني من تقييم كل شات (مش بيبعت الشهر كله لـ Gemini مرة واحدة)، فمش محتاج كاش
  let cached = !isMonth && cacheableDate
    ? await db.getCachedDailyReport(accountId || null, selectedDate, sourceVersion, period, true, true)
    : null;

  const metricsPeriod = ['last7days', 'last48h', 'thisMonth'].includes(period) ? period : 'last48h';
  const [messages, audioRows, dateStats, contacts, recentMessages, recentAudioRows] = await Promise.all([
    db.getTodayMessages(accountId || null, selectedDate, period),
    db.getAudioMessages(accountId || null, selectedDate, period),
    db.getTodayStats(selectedDate, accountId || null, period),
    db.getLeadFollowupContacts(accountId || null, selectedDate, period),
    db.getTodayMessages(accountId || null, null, metricsPeriod),
    db.getAudioMessages(accountId || null, null, metricsPeriod)
  ]);

  const now = Date.now();
  const [periodStartIso, periodEndIso] = isMonth
    ? [db.getCairoMonthStart(), new Date(now).toISOString()]
    : period === 'last7days'
    ? [new Date(now - db.LAST7_MS).toISOString(), new Date(now).toISOString()]
    : period === 'last48h'
      ? [new Date(now - 48 * 60 * 60 * 1000).toISOString(), new Date(now).toISOString()]
      : getCairoDateRange(selectedDate);
  const periodStart = Date.parse(periodStartIso);
  const periodEnd = Math.min(Date.parse(periodEndIso), now);
  const observationHours = isMonth ? Math.max(24, Math.round((now - Date.parse(db.getCairoMonthStart())) / 3600000)) : period === 'last7days' ? Math.round(db.LAST7_MS / 3600000) : period === 'last48h' ? 48 : 24;
  const schedules = getAccountScheduleMapSync();
  const excludedPhones = getExcludedPhonesNormalized();

  const isExcluded = row => {
    if (!excludedPhones.size) return false;
    const pDigits = String(row.customer_phone || '').replace(/\D/g, '');
    if (pDigits && excludedPhones.has(pDigits)) return true;
    const cDigits = String(row.chat_id || '').split('@')[0].replace(/\D/g, '');
    if (cDigits && excludedPhones.has(cDigits)) return true;
    return false;
  };

  const validMessages = messages.filter(m => !isExcluded(m));
  const validAudioRows = audioRows.filter(a => !isExcluded(a));
  const validRecentMessages = recentMessages.filter(m => !isExcluded(m));
  const validRecentAudioRows = recentAudioRows.filter(a => !isExcluded(a));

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
  const responseMetrics = buildResponseMetrics(validRecentMessages, validRecentAudioRows, {
    periodStart, periodEnd, now, observationHours, schedules, unreadByChat
  });
  const evidenceByAccount = buildEvidenceByAccount(dateStats, validMessages, validAudioRows);
  const manifest = db.buildReportInputManifest(validMessages, validAudioRows);

  if (cached && !cached.processedManifest) {
    if (cached._cacheSourceVersion === sourceVersion) {
      cached.processedManifest = manifest;
      delete cached._cacheSourceVersion;
      delete cached._cachePromptVersion;
      if (cacheableDate) await db.storeDailyReportCache(accountId || null, selectedDate, sourceVersion, cached, period);
    } else {
      cached = null;
    }
  }
  if (cached) {
    delete cached._cacheSourceVersion;
    delete cached._cachePromptVersion;
    cached.report = removeDuplicateActivitySection(cached.report);
  }
  if (cached?.noActivity && (messages.length > 0 || audioRows.length > 0)) cached = null;
  if (!cached && messages.length === 0 && audioRows.length === 0 && !allowEmpty) {
    return { success: false, error: 'لا توجد رسائل محفوظة لهذه الفترة. تأكد من أن التطبيق يعمل ويلتقط الرسائل.' };
  }

  const oldManifest = cached && cached.processedManifest || { text: {}, audio: {} };
  const oldTextManifest = oldManifest.text || {};
  const oldAudioManifest = oldManifest.audio || {};
  // الأرقام المستبعدة (أرقام داخلية/اختبار) لا تُرسل لـ Gemini إطلاقًا.
  const newMessages = validMessages.filter(row => oldTextManifest[String(row.id)] !== manifest.text[String(row.id)]);
  const newAudioRows = validAudioRows.filter(row => oldAudioManifest[String(row.id)] !== manifest.audio[String(row.id)]);
  const hasNewInputs = newMessages.length > 0 || newAudioRows.length > 0;
  const messageTimesByAccount = buildCurrentMessageTimes(messages, audioRows);
  const currentStats = {
    accounts: dateStats.accounts, chats: dateStats.chats, total_messages: dateStats.total_messages,
    sales_messages: dateStats.sales_messages, customer_messages: dateStats.customer_messages,
    leadCount: contacts.leadCount, followupCount: contacts.followupCount, perAccount: dateStats.perAccount,
    messageTimesByAccount, responseMetrics, evidenceByAccount, period, calculatedAt: new Date().toISOString()
  };

  if (isMonth) {
    return {
      success: true, period, date: selectedDate, stats: currentStats, currentStats,
      leadCount: contacts.leadCount, followupCount: contacts.followupCount, report: '',
      scores: [], monthlyScores: await db.getMonthlySalesScores(selectedDate.slice(0, 7), accountId || null),
      audioEvidence: buildAudioEvidence(audioRows), textAbuse: buildTextAbuseEvidence(validMessages), cached: false
    };
  }

  if (!cached && messages.length === 0 && audioRows.length === 0 && allowEmpty) {
    const report = {
      success: true, period, date: selectedDate, stats: reportStatsForEmpty(dateStats, contacts),
      currentStats, leadCount: contacts.leadCount, followupCount: contacts.followupCount,
      report: `# تقرير أداء المبيعات — ${reportDate}\n\nلا توجد رسائل أو تسجيلات محفوظة لهذا الحساب خلال هذه الفترة؛ لذلك لا تتوفر أدلة لتقييم الأداء.`,
      scores: [], monthlyScores: await db.getMonthlySalesScores(selectedDate.slice(0, 7), accountId || null),
      audioEvidence: [], textAbuse: buildTextAbuseEvidence(validMessages), processedManifest: manifest, cached: false, noActivity: true
    };
    if (cacheableDate) await db.storeDailyReportCache(accountId || null, selectedDate, sourceVersion, report, period);
    return report;
  }

  if (cached && !hasNewInputs) {
    const gated = applyEvidenceGate(cached.report, cached.scores, evidenceByAccount);
    return {
      ...cached, report: gated.report, scores: gated.scores, date: selectedDate, period,
      currentStats, leadCount: contacts.leadCount, followupCount: contacts.followupCount,
      monthlyScores: await db.getMonthlySalesScores(selectedDate.slice(0, 7), accountId || null),
      audioEvidence: buildAudioEvidence(audioRows), textAbuse: buildTextAbuseEvidence(validMessages), cached: true, noNewMessages: true
    };
  }

  const fullText = cached ? null : await db.formatMessagesForGemini(accountId || null, selectedDate, period, validMessages, validMessages);
  const deltaText = cached
    ? await db.formatMessagesForGemini(accountId || null, selectedDate, period, newMessages, validMessages)
    : fullText;
  const textActivity = cached ? (dateStats.perAccount || {}) : (fullText.stats.perAccount || {});
  const reportStats = {
    ...dateStats, textActivityByAccount: textActivity,
    messageTimesByAccount, responseMetrics, evidenceByAccount,
    leadCount: contacts.leadCount, followupCount: contacts.followupCount, period
  };
  const audioSummary = buildAudioSummary(newAudioRows);

  let report;
  if (cached) {
    const delta = await gemini.analyzeDailyChatsDelta(
      deltaText.text || 'لا توجد رسائل نصية جديدة؛ يوجد تحديث صوتي موضح أدناه.',
      { ...reportStats, deltaChats: deltaText.stats.chats || newAudioRows.length },
      reportDate, audioSummary, cached.scores || [], accountId || null, period
    );
    if (!delta.success) {
      // لو تعذر تحليل الجديد نعرض التقرير المحفوظ بدل رسالة خطأ؛ الرسائل الجديدة تُحلل في المحاولة التالية.
      const gated = applyEvidenceGate(cached.report, cached.scores, evidenceByAccount);
      return {
        ...cached, report: gated.report, scores: gated.scores, date: selectedDate, period,
        currentStats, leadCount: contacts.leadCount, followupCount: contacts.followupCount,
        monthlyScores: await db.getMonthlySalesScores(selectedDate.slice(0, 7), accountId || null),
        audioEvidence: buildAudioEvidence(audioRows), textAbuse: buildTextAbuseEvidence(validMessages), cached: true, pendingUpdateError: delta.error
      };
    }
    const deltaAppendix = hasUsefulReportAppendix(delta.appendix)
      ? `\n\n---\n\n### ملحق تحديث — رسائل جديدة منذ آخر استخراج\n\n${delta.appendix.trim()}`
      : '';
    report = {
      ...cached, success: true, stats: reportStats,
      report: `${cached.report}${deltaAppendix}`,
      scores: delta.scores.length ? delta.scores : cached.scores, model: delta.model,
      incrementalUpdate: true, analyzedNewMessages: newMessages.length, analyzedNewAudio: newAudioRows.length
    };
  } else {
    report = await gemini.analyzeDailyChats(
      fullText.text || 'لا توجد رسائل نصية في هذه الفترة؛ توجد تسجيلات صوتية موضحة أدناه.',
      reportStats, reportDate, buildAudioSummary(validAudioRows), accountId || null, period
    );
  }

  if (report.success) {
    report.report = removeDuplicateActivitySection(report.report);
    const gated = applyEvidenceGate(report.report, report.scores, evidenceByAccount);
    report.report = gated.report;
    report.scores = gated.scores;
    report.period = period;
    report.date = selectedDate;
    report.leadCount = contacts.leadCount;
    report.followupCount = contacts.followupCount;
    report.currentStats = currentStats;
    report.processedManifest = manifest;

    if (!['last48h', 'last7days'].includes(period) && Array.isArray(report.scores) && report.scores.length) {
      const leadCounts = {}, followupCounts = {};
      for (const contact of contacts.leads) leadCounts[contact.accountId] = (leadCounts[contact.accountId] || 0) + 1;
      for (const contact of contacts.followups) followupCounts[contact.accountId] = (followupCounts[contact.accountId] || 0) + 1;
      const conversationCounts = Object.fromEntries(Object.entries(dateStats.perAccount || {}).map(([id, row]) => [id, row.chats]));
      const reliableScores = report.scores.filter(score => score.evidenceStatus !== 'insufficient');
      await db.saveSalesDailyScores(reliableScores, { date: selectedDate, leadCounts, followupCounts, conversationCounts });
    }
    report.monthlyScores = await db.getMonthlySalesScores(selectedDate.slice(0, 7), accountId || null);
    if (['last48h', 'last7days'].includes(period)) {
      const timestamps = [...messages.map(row => row.timestamp), ...audioRows.map(row => row.timestamp)].map(value => new Date(value).getTime()).filter(Number.isFinite);
      if (timestamps.length) report.cacheValidUntil = new Date(timestamps.reduce((earliest, value) => Math.min(earliest, value), Infinity) + (period === 'last7days' ? db.LAST7_MS : 48 * 60 * 60 * 1000)).toISOString();
    }
    if (cacheableDate) await db.storeDailyReportCache(accountId || null, selectedDate, sourceVersion, report, period);
  }
  if (report.success) {
    report.audioEvidence = buildAudioEvidence(audioRows);
    report.textAbuse = buildTextAbuseEvidence(validMessages);
  }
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
  if (allowedAccountIds && Array.isArray(allowedAccountIds)) {
    if (allowedAccountIds.length === 0) {
      return {
        totals: { accounts: 0, chats: 0, totalMessages: 0, salesMessages: 0, customerMessages: 0, leads: 0, followups: 0 },
        accounts: []
      };
    }
    if (accountId) {
      if (!allowedAccountIds.includes(String(accountId))) {
        return {
          totals: { accounts: 0, chats: 0, totalMessages: 0, salesMessages: 0, customerMessages: 0, leads: 0, followups: 0 },
          accounts: []
        };
      }
      return await db.getTodayStats(date, accountId, period);
    }
    const full = await db.getTodayStats(date, null, period);
    const filteredAccounts = (full.accounts || []).filter(acc =>
      allowedAccountIds.includes(String(acc.id || acc.account_id)) || allowedAccountIds.includes(String(acc.name || acc.account_name))
    );
    const totals = {
      accounts: filteredAccounts.length,
      chats: filteredAccounts.reduce((sum, a) => sum + (Number(a.chats) || 0), 0),
      totalMessages: filteredAccounts.reduce((sum, a) => sum + (Number(a.total_messages || a.messages) || 0), 0),
      salesMessages: filteredAccounts.reduce((sum, a) => sum + (Number(a.sales_messages) || 0), 0),
      customerMessages: filteredAccounts.reduce((sum, a) => sum + (Number(a.customer_messages) || 0), 0),
      leads: filteredAccounts.reduce((sum, a) => sum + (Number(a.leads) || 0), 0),
      followups: filteredAccounts.reduce((sum, a) => sum + (Number(a.followups) || 0), 0)
    };
    return { totals, accounts: filteredAccounts };
  }
  return await db.getTodayStats(date, accountId, period);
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

async function getChatMessages({ chatId, accountId = null, limit = 30, beforeTimestamp = null, beforeId = null, allowedAccountIds = null } = {}) {
  await initialize();
  const empty = [];
  empty.hasMore = false;
  if (!chatId) {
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

  const fetchLimit = Math.min(Math.max(Number(limit) || 30, 1), 1000);
  const queryLimit = fetchLimit + 1;

  // الاستعلام الصحيح: subquery مباشرة بدلاً من CTE لتجنب غموض ORDER BY داخل UNION ALL في PostgreSQL
  const res = await prisma.$queryRaw(Prisma.sql`
    SELECT * FROM (
      SELECT
        id, account_id, account_name, customer_name, customer_phone, chat_id,
        sender, text, NULL::text AS transcript, NULL::text AS tone_analysis, NULL::int AS duration_sec,
        'text' AS type, timestamp, display_time
      FROM messages
      WHERE chat_id = ${chatId} ${accFilter} ${retentionFilter} ${beforeFilter}
      UNION ALL
      SELECT
        id, account_id, account_name, customer_name, customer_phone, chat_id,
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

  const existingProfile = await db.getCustomerProfile(chatId);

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
  const accountName = salesMessage?.accountName || existingProfile?.last_account_name || '';
  const ownerAccountId = salesMessage?.accountId || messages[messages.length - 1]?.accountId || accountId || null;

  const aiResult = await gemini.generateCustomerBrief({
    customerName, customerPhone, messages, existingBrief: existingProfile?.brief || '', accountId: ownerAccountId
  });
  if (!aiResult.success) throw new Error(aiResult.error || 'فشل تقييم الشات عبر الذكاء الاصطناعي');
  verifyDealEvidence(aiResult.qc, messages);
  verifyConductQuotes(aiResult.qc, messages);

  await db.saveCustomerProfile({
    chatId, customerPhone, customerName,
    firstAccountName: existingProfile?.first_account_name || accountName,
    lastAccountName: accountName, brief: aiResult.brief, status: 'active'
  });
  await db.saveChatQc({ chatId, accountId: ownerAccountId, qc: aiResult.qc, qcSourceAt: new Date(lastAt).toISOString() });

  return { success: true, profile: await db.getCustomerProfile(chatId), qc: aiResult.qc, model: aiResult.model };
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
        const result = await generateOrUpdateCustomerBrief({ chatId: chat.chat_id });
        if (result.skipped) skipped++; else updated++;
      } catch (err) {
        errors++;
        console.warn(`[ChatQC] فشل تقييم الشات ${chat.chat_id}:`, err.message);
        if (/الحصة|مفتاح Gemini/.test(err.message)) break; // لا نكمل ونحرق محاولات وقت نفاد الحصة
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
  const d = Math.max(1, Math.min(3650, Number(days) || 1));
  return { since: new Date(Date.now() - d * 86400000), until: null };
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
    : Math.max(1, Math.min(3650, Number(days) || 1)) * 24;
  runChatQcSweep({ sinceHours, idleMinutes: 5, limit: 60 }).catch(err => console.warn('[ChatQC] refresh failed:', err.message));
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** تصدير كل الرسايل والفويسات CSV (يفتح في Excel بالعربي). بيكتب على دفعات في الـ stream. */
async function exportMessagesCsv(write, { days = null, allowedAccountIds = null, accountId = null } = {}) {
  await initialize();
  let accountIds = Array.isArray(allowedAccountIds) ? allowedAccountIds : null;
  if (accountId) accountIds = accountIds ? accountIds.filter(id => id === accountId) : [accountId];
  const since = days ? new Date(Date.now() - Math.max(1, Number(days)) * 86400000) : null;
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
  const chats = await getQcChats({ days, allowedAccountIds, accountId });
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
  const since = (days === 'month' || days === 'yesterday') ? periodWindow(days).since : new Date(Date.now() - Math.max(1, Math.min(90, Number(days) || 7)) * 86400000);
  return await db.getUnansweredQuestions({ since, accountIds: Array.isArray(allowedAccountIds) ? allowedAccountIds : null, onlyMissingFromPlaybook });
}

async function getQcSummary({ days = 7, allowedAccountIds = null } = {}) {
  await initialize();
  const since = (days === 'month' || days === 'yesterday') ? periodWindow(days).since : new Date(Date.now() - Math.max(1, Math.min(90, Number(days) || 7)) * 86400000);
  return await db.getQcSummary({ since, accountIds: Array.isArray(allowedAccountIds) ? allowedAccountIds : null });
}


// ─── تقرير المدير المفصّل (PDF) ────────────────────────────────────────────────
// يوم بيوم لكل سيلز: أول وآخر رسالة مقارنة بمواعيده، سرعة الرد، الشاتات وتقييمها، الصفقات والمخالفات.
const MANAGER_PERIODS = ['today', 'yesterday', 'last48h', 'last7days', 'thisMonth'];
const PERIOD_TO_DAYS = { today: 1, yesterday: 'yesterday', last48h: 2, last7days: 7, thisMonth: 'month' };
const PERIOD_LABELS = { today: 'اليوم', yesterday: 'أمس', last48h: 'آخر 48 ساعة', last7days: 'آخر 7 أيام', thisMonth: 'الشهر الحالي' };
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
// يوم الشغل بيبدأ 5 الفجر: رسايل السيلز بعد نص الليل (قبل 5 ص) تتحسب سهر على اليوم اللي قبله.
const WORKDAY_CUTOFF_MIN = 5 * 60;
function workParts(ts) {
  const p = cairoParts(ts);
  if (p.minutes >= WORKDAY_CUTOFF_MIN) return p;
  return { date: shiftDateByDays(p.date, -1), minutes: p.minutes + 1440, weekday: (p.weekday + 6) % 7 };
}
function hhmmToMinutes(value, fallback) {
  const [h, m] = String(value || fallback).split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}
function minutesToLabel(min) {
  if (min === null || min === undefined) return '—';
  const total = ((min % 1440) + 1440) % 1440;
  const h = Math.floor(total / 60), m = total % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'ص' : 'م'}`;
}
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

async function buildManagerReport({ period = 'last7days', accountId = null, allowedAccountIds = null } = {}) {
  await initialize();
  period = MANAGER_PERIODS.includes(period) ? period : 'last7days';
  const [startIso, endIso] = db.getReportRange(period);
  const startMs = Date.parse(startIso), endMs = Date.parse(endIso);
  let accountIds = Array.isArray(allowedAccountIds) ? allowedAccountIds : null;
  if (accountId) accountIds = accountIds ? accountIds.filter(id => id === accountId) : [accountId];

  const excluded = getExcludedPhonesNormalized();
  const keep = row => (!accountIds || accountIds.includes(row.account_id))
    && !db.isNonCustomerChatId(row.chat_id)
    && !excluded.has(String(row.chat_id || '').split('@')[0].replace(/\D/g, ''))
    && !excluded.has(String(row.customer_phone || '').replace(/\D/g, ''));

  const [messages, audioRows, qcChats, questions] = await Promise.all([
    db.getTodayMessages(accountId || null, null, period),
    db.getAudioMessages(accountId || null, null, period),
    getQcChats({ days: PERIOD_TO_DAYS[period], allowedAccountIds, accountId }),
    getUnansweredQuestions({ days: PERIOD_TO_DAYS[period] === 2 ? 2 : PERIOD_TO_DAYS[period], allowedAccountIds })
  ]);
  const textRows = messages.filter(keep);
  const voiceRows = audioRows.filter(keep);
  const schedules = getAccountScheduleMapSync();
  const accountsList = await loadAccounts().catch(() => []);
  const accountNameById = new Map((accountsList || []).map(a => [a.id, a.name]));

  // كل الأحداث (نص + فويس) مرتبة لكل شات
  const events = [
    ...textRows.map(r => ({ accountId: r.account_id, accountName: r.account_name, chatId: r.chat_id, sender: r.sender, ts: Date.parse(r.timestamp), text: r.text || '' })),
    ...voiceRows.map(r => ({ accountId: r.account_id, accountName: r.account_name, chatId: r.chat_id, sender: r.sender, ts: Date.parse(r.timestamp), text: r.transcript || '🎤', voice: true }))
  ].filter(e => Number.isFinite(e.ts)).sort((a, b) => a.ts - b.ts);

  // قائمة الأيام في الفترة
  const days = [];
  for (let t = startMs; ; t += 86400000) {
    const d = workParts(Math.min(t, endMs - 1)).date;
    if (!days.includes(d)) days.push(d);
    if (t >= endMs - 1) break;
  }
  const nowParts = workParts(Date.now());
  const todayDate = nowParts.date;

  const reps = new Map();
  const repFor = (id, name) => {
    if (!reps.has(id)) {
      const schedule = schedules.get(id) || { enabled: true, start: '10:00', end: '19:00', workDays: [6, 0, 1, 2, 3, 4] };
      reps.set(id, { accountId: id, accountName: accountNameById.get(id) || name || id, schedule, days: new Map(), chatsByDay: new Map() });
    }
    return reps.get(id);
  };
  if (accountIds) for (const id of accountIds) if (accountNameById.has(id)) repFor(id, accountNameById.get(id));
  else if (!accountId) for (const a of accountsList || []) if (a && a.id) repFor(a.id, a.name);

  const dayFor = (rep, date) => {
    if (!rep.days.has(date)) rep.days.set(date, { date, first: null, last: null, salesMsgs: 0, customerMsgs: 0, salesVoices: 0, chats: new Set(), waits: [], unreplied: 0 });
    return rep.days.get(date);
  };

  // أول/آخر رسالة + العدّادات
  for (const e of events) {
    const rep = repFor(e.accountId, e.accountName);
    const parts = workParts(e.ts);
    const day = dayFor(rep, parts.date);
    day.chats.add(e.chatId);
    if (e.sender === 'sales') {
      day.salesMsgs++;
      if (e.voice) day.salesVoices++;
      if (day.first === null || parts.minutes < day.first) day.first = parts.minutes;
      if (day.last === null || parts.minutes > day.last) day.last = parts.minutes;
    } else {
      day.customerMsgs++;
    }
  }

  // سرعة الرد: أول رسالة طالب مستنية ← أول رد من السيلز في نفس الشات (بساعات العمل)
  const byChat = new Map();
  for (const e of events) {
    const key = `${e.accountId}\u0000${e.chatId}`;
    if (!byChat.has(key)) byChat.set(key, []);
    byChat.get(key).push(e);
  }
  for (const list of byChat.values()) {
    const rep = repFor(list[0].accountId, list[0].accountName);
    let waitingSince = null;
    for (const e of list) {
      if (e.sender !== 'sales') {
        if (waitingSince === null && !isConcludingCustomerMessage(e.text)) waitingSince = e.ts;
      } else if (waitingSince !== null) {
        const sec = calculateBusinessSeconds(waitingSince, e.ts, rep.schedule);
        dayFor(rep, workParts(waitingSince).date).waits.push(sec / 60);
        waitingSince = null;
      }
    }
    if (waitingSince !== null) dayFor(rep, workParts(waitingSince).date).unreplied++;
  }

  // تقييم الشاتات لكل سيلز ولكل يوم (اليوم = آخر نشاط للشات في الفترة)
  for (const chat of qcChats) {
    const rep = repFor(chat.accountId, chat.accountName);
    const date = chat.lastAt ? workParts(chat.lastAt).date : null;
    if (!date) continue;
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
    summary: c.qc?.brief || c.qc?.summary || ''
  });

  const out = [];
  for (const rep of reps.values()) {
    const sched = rep.schedule || {};
    const startMin = hhmmToMinutes(sched.start, '10:00');
    const endMin = hhmmToMinutes(sched.end, '19:00');
    const workDays = Array.isArray(sched.workDays) && sched.workDays.length ? sched.workDays.map(Number) : [6, 0, 1, 2, 3, 4];
    const dayRows = days.map(date => {
      const d = rep.days.get(date) || { first: null, last: null, salesMsgs: 0, customerMsgs: 0, salesVoices: 0, chats: new Set(), waits: [], unreplied: 0 };
      const weekday = cairoParts(Date.parse(`${date}T12:00:00Z`)).weekday;
      const isWorkDay = sched.enabled === false ? true : workDays.includes(weekday);
      const isToday = date === todayDate;
      const lateMin = d.first !== null && isWorkDay ? Math.max(0, d.first - startMin) : 0;
      const dayOver = !isToday || nowParts.minutes >= endMin;
      const earlyMin = d.last !== null && isWorkDay && dayOver ? Math.max(0, endMin - d.last) : 0;
      let status, statusCls;
      if (!isWorkDay) { status = d.salesMsgs ? 'اشتغل في يوم إجازة' : 'إجازة'; statusCls = d.salesMsgs ? 'info' : 'dim'; }
      else if (!d.salesMsgs) {
        status = isToday && !dayOver ? 'لسه مبدأش' : d.customerMsgs ? 'مردّش على حد طول اليوم' : 'مفيش أي نشاط (غياب أو البرنامج كان مقفول)';
        statusCls = isToday && !dayOver ? 'dim' : 'bad';
      } else if (d.first >= endMin) {
        status = `مبدأش غير بعد المواعيد (${minutesToLabel(d.first)})`; statusCls = 'bad';
      } else {
        const late = lateMin > ATTENDANCE_GRACE_MIN, early = earlyMin > ATTENDANCE_GRACE_MIN;
        status = late && early ? `اتأخر ${durationLabel(lateMin)} ومشي بدري ${durationLabel(earlyMin)}` : late ? `اتأخر ${durationLabel(lateMin)}` : early ? `آخر رسالة قبل الميعاد بـ ${durationLabel(earlyMin)}` : (isToday && !dayOver ? 'بدأ في ميعاده (اليوم لسه مخلصش)' : 'ملتزم بالمواعيد');
        statusCls = late || early ? (late && early ? 'bad' : 'warn') : 'good';
      }
      const dayChats = (rep.chatsByDay.get(date) || []).map(chatSummary);
      const scored = dayChats.filter(c => c.scorable);
      const waitMedian = median(d.waits);
      return {
        date, weekday: WEEKDAY_NAMES[weekday], isWorkDay, isToday,
        first: d.first, last: d.last, firstLabel: minutesToLabel(d.first), lastLabel: minutesToLabel(d.last),
        lateMin, earlyMin, status, statusCls,
        salesMsgs: d.salesMsgs, salesVoices: d.salesVoices, customerMsgs: d.customerMsgs, chats: d.chats.size,
        replies: d.waits.length, medianReplyMin: waitMedian === null ? null : Math.round(waitMedian),
        under5: d.waits.length ? Math.round(d.waits.filter(w => w <= 5).length * 100 / d.waits.length) : null,
        unreplied: d.unreplied,
        avgScore: scored.length ? Math.round(scored.reduce((s, c) => s + c.score, 0) / scored.length) : null,
        critical: dayChats.filter(c => c.critical).length,
        evaluatedChats: dayChats.sort((a, b) => (a.score ?? 999) - (b.score ?? 999))
      };
    });
    const allChats = dayRows.flatMap(d => d.evaluatedChats);
    const scored = allChats.filter(c => c.scorable);
    const worked = dayRows.filter(d => d.isWorkDay && d.salesMsgs);
    const workDaysInRange = dayRows.filter(d => d.isWorkDay && !(d.isToday && d.statusCls === 'dim'));
    const vCount = {};
    for (const c of allChats) for (const code of c.violations) vCount[code] = (vCount[code] || 0) + 1;
    const deals = {};
    for (const c of allChats) if (c.deal && c.deal.status && c.deal.status !== 'none') deals[c.deal.status] = (deals[c.deal.status] || 0) + 1;
    const allWaits = [...rep.days.values()].flatMap(d => d.waits);
    const firstTimes = worked.map(d => d.first).filter(v => v !== null);
    const lastTimes = worked.filter(d => !d.isToday).map(d => d.last).filter(v => v !== null);
    out.push({
      accountId: rep.accountId, accountName: rep.accountName,
      schedule: { start: sched.start || '10:00', end: sched.end || '19:00', startLabel: minutesToLabel(startMin), endLabel: minutesToLabel(endMin), workDays: workDays.map(i => WEEKDAY_NAMES[i]), enabled: sched.enabled !== false },
      totals: {
        workDays: workDaysInRange.length, daysWorked: worked.length,
        absentDays: workDaysInRange.filter(d => !d.salesMsgs).length,
        lateDays: worked.filter(d => d.lateMin > ATTENDANCE_GRACE_MIN).length,
        earlyDays: worked.filter(d => d.earlyMin > ATTENDANCE_GRACE_MIN).length,
        avgFirst: firstTimes.length ? minutesToLabel(Math.round(firstTimes.reduce((a, b) => a + b, 0) / firstTimes.length)) : '—',
        avgLast: lastTimes.length ? minutesToLabel(Math.round(lastTimes.reduce((a, b) => a + b, 0) / lastTimes.length)) : '—',
        salesMsgs: dayRows.reduce((s, d) => s + d.salesMsgs, 0), salesVoices: dayRows.reduce((s, d) => s + d.salesVoices, 0),
        customerMsgs: dayRows.reduce((s, d) => s + d.customerMsgs, 0),
        chats: new Set([...rep.days.values()].flatMap(d => [...d.chats])).size,
        medianReplyMin: median(allWaits) === null ? null : Math.round(median(allWaits)),
        under5: allWaits.length ? Math.round(allWaits.filter(w => w <= 5).length * 100 / allWaits.length) : null,
        unreplied: dayRows.reduce((s, d) => s + d.unreplied, 0),
        evaluated: allChats.length, scored: scored.length,
        avgScore: scored.length ? Math.round(scored.reduce((s, c) => s + c.score, 0) / scored.length) : null,
        critical: allChats.filter(c => c.critical).length,
        topViolations: Object.entries(vCount).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([code, count]) => ({ code, count })),
        deals,
        conduct: allChats.flatMap(c => c.conduct.map(f => ({ ...f, customer: c.customer })))
      },
      questions: (questions || []).filter(q => q.accountId === rep.accountId).map(q => ({ customer: q.customer, question: q.question, status: q.status, salesReply: q.salesReply, inPlaybook: q.inPlaybook })),
      textAbuse: buildTextAbuseEvidence(textRows.filter(r => r.account_id === rep.accountId)),
      voiceAbuse: buildAudioEvidence(voiceRows.filter(r => r.account_id === rep.accountId)).filter(a => a.abusive).map(a => ({ time: a.time, sender: a.sender, customerName: a.customerName, transcript: a.transcript })),
      days: dayRows
    });
  }
  out.sort((a, b) => (b.totals.salesMsgs - a.totals.salesMsgs));
  return {
    success: true, period, periodLabel: PERIOD_LABELS[period],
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
  loadSettings,
  saveSettings,
  getExcludedPhonesNormalized,
  getAccountScheduleMapSync,
  generateDailyReport,
  getMonthlySalesScores,
  getTodayStats,
  getTodayMessagesPreview,
  testGeminiConnection,
  buildResponseMetrics,
  shiftDateByDays,
  getChatsList,
  getChatMessages,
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
  DATA_RETENTION_DAYS
};
