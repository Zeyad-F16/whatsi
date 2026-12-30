/**
 * preload.js — whatsi Z-ray Message Interceptor
 *
 * الاستراتيجية:
 * ─────────────
 * 1. نعترض WebSocket مباشرة من preload context (بدون script injection)
 *    لأن contextIsolation=false يجعل window مشتركاً بين preload والصفحة.
 *    نستبدل window.WebSocket قبل أن تستخدمه واتساب ويب.
 *
 * 2. بعد تحميل واتساب، نستخدم window.require('WAWebCollections').Msg
 *    للاستماع لأحداث الرسائل الجديدة من كل الشاتات في الخلفية.
 */

const { ipcRenderer } = require('electron');
// أقدم رسالة نسحبها: تُضبط من الـ Main Process حسب DATA_RETENTION_DAYS (الافتراضي: كل السجل).
let historyCutoffSeconds = 0;

// Keep the preload self-contained: sandboxed Electron preloads only support a
// small allowlist of require() modules and cannot load local CommonJS files.
function formatCairoTime(date = new Date()) {
  return new Intl.DateTimeFormat('ar-EG', {
    timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit'
  }).format(date);
}

function stableHash(value) {
  // A deterministic 64-bit non-cryptographic fingerprint is sufficient for
  // fallback message IDs and avoids requiring Node's crypto module in preload.
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ (code + index), 0x01000193);
  }
  const a = (first >>> 0).toString(16).padStart(8, '0');
  const b = (second >>> 0).toString(16).padStart(8, '0');
  return a + b;
}

function isWithinDataRetention(timestampSeconds) {
  const seconds = Number(timestampSeconds);
  return Number.isFinite(seconds) && seconds >= historyCutoffSeconds;
}

// ─── معلومات الحساب ──────────────────────────────────────────────────────────
let accountId   = null;
let accountName = null;
let audioTimestampCutoffSeconds = 0;
let captureHookStatus = 'waiting-account-info';
let dispatchedMessageCount = 0;
let dispatchedAudioCount = 0;
let lastDispatchedAt = null;

function setCaptureHookStatus(status) {
  if (captureHookStatus === status) return;
  captureHookStatus = status;
  console.log(`[Whatsi] Capture hook status: ${status}`);
  sendCaptureHeartbeat();
}

function sendCaptureHeartbeat() {
  if (!accountId) return;
  ipcRenderer.send('preload-heartbeat', {
    accountId,
    accountName,
    collectionHooked,
    captureHookStatus,
    dispatchedMessageCount,
    dispatchedAudioCount,
    lastDispatchedAt,
    wsIntercepted: !!window.__whatsiWsIntercepted,
    // البرنامج شغال والالتقاط شغال وواتساب متصل فعلًا (بيتسجل عشان تقرير الحضور)
    connected: Boolean(collectionHooked && isWhatsAppConnected()),
    timestamp: new Date().toISOString(),
  });
}

ipcRenderer.on('set-account-info', (_e, info) => {
  accountId   = info.accountId;
  accountName = info.accountName;
  if (Number.isFinite(info.audioTimestampCutoff)) audioTimestampCutoffSeconds = info.audioTimestampCutoff;
  if (Number.isFinite(info.historyCutoff)) historyCutoffSeconds = info.historyCutoff;
  console.log(`[Whatsi] Account set: ${accountName} (${accountId})`);
  scheduleHistoryBackfill();
  sendCaptureHeartbeat();
});

window.__whatsiSetAccount = (id, name, cutoffSeconds) => {
  accountId   = id;
  accountName = name;
  if (Number.isFinite(cutoffSeconds)) audioTimestampCutoffSeconds = cutoffSeconds;
  console.log(`[Whatsi] Account set (js): ${accountName}`);
  scheduleHistoryBackfill();
  sendCaptureHeartbeat();
};

// ─── تنسيق رقم الهاتف بفورمات دولي ─────────────────────────────────────────
// مثال: "201034450569" → "+20 10 3445 0569"
// مثال: "966512345678" → "+966 51 234 5678"
function formatPhoneNumber(raw) {
  if (!raw) return 'عميل';

  // تحويل الأرقام العربية إلى إنجليزية قبل الاستخراج
  const western = String(raw).replace(/[٠-٩۰-۹]/g, digit => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
  const digits = western.replace(/\D/g, '');
  if (digits.length < 7) return raw;

  // رقم مصري محلي: 01012345678 أو 1012345678 → الصيغة الدولية +20.
  if (/^01[0125]\d{8}$/.test(digits)) {
    const local = digits.slice(1);
    return `+20 ${local.slice(0,2)} ${local.slice(2,6)} ${local.slice(6)}`;
  }
  if (/^1[0125]\d{8}$/.test(digits)) {
    return `+20 ${digits.slice(0,2)} ${digits.slice(2,6)} ${digits.slice(6)}`;
  }

  // أكواد الدول الشائعة مع طريقة تقسيم الأرقام
  const countryFormats = [
    // مصر: +20 + 10 أرقام
    { code: '20',  local: 10, fmt: (d) => `+20 ${d.slice(0,2)} ${d.slice(2,6)} ${d.slice(6)}` },
    { code: '20',  local: 9,  fmt: (d) => `+20 ${d.slice(0,2)} ${d.slice(2,5)} ${d.slice(5)}` },
    // السعودية: +966 + 9 أرقام
    { code: '966', local: 9,  fmt: (d) => `+966 ${d.slice(0,2)} ${d.slice(2,5)} ${d.slice(5)}` },
    // الإمارات: +971 + 9 أرقام
    { code: '971', local: 9,  fmt: (d) => `+971 ${d.slice(0,2)} ${d.slice(2,5)} ${d.slice(5)}` },
    // الكويت: +965 + 8 أرقام
    { code: '965', local: 8,  fmt: (d) => `+965 ${d.slice(0,4)} ${d.slice(4)}` },
    // قطر: +974 + 8 أرقام
    { code: '974', local: 8,  fmt: (d) => `+974 ${d.slice(0,4)} ${d.slice(4)}` },
    // البحرين: +973 + 8 أرقام
    { code: '973', local: 8,  fmt: (d) => `+973 ${d.slice(0,4)} ${d.slice(4)}` },
    // عُمان: +968 + 8 أرقام
    { code: '968', local: 8,  fmt: (d) => `+968 ${d.slice(0,4)} ${d.slice(4)}` },
    // الأردن: +962 + 9 أرقام
    { code: '962', local: 9,  fmt: (d) => `+962 ${d.slice(0,1)} ${d.slice(1,5)} ${d.slice(5)}` },
    // لبنان: +961 + 7-8 أرقام
    { code: '961', local: 8,  fmt: (d) => `+961 ${d.slice(0,2)} ${d.slice(2,5)} ${d.slice(5)}` },
    // المغرب: +212 + 9 أرقام
    { code: '212', local: 9,  fmt: (d) => `+212 ${d.slice(0,2)} ${d.slice(2,5)} ${d.slice(5)}` },
    // تونس: +216 + 8 أرقام
    { code: '216', local: 8,  fmt: (d) => `+216 ${d.slice(0,2)} ${d.slice(2,5)} ${d.slice(5)}` },
    // الجزائر: +213 + 9 أرقام
    { code: '213', local: 9,  fmt: (d) => `+213 ${d.slice(0,2)} ${d.slice(2,5)} ${d.slice(5)}` },
  ];

  for (const country of countryFormats) {
    if (digits.startsWith(country.code)) {
      let localPart = digits.slice(country.code.length);
      // بعض المصادر تضع صفر الاتصال المحلي بعد كود الدولة.
      if (localPart.length === country.local + 1 && localPart.startsWith('0')) {
        localPart = localPart.slice(1);
      }
      if (localPart.length === country.local) {
        return country.fmt(localPart);
      }
    }
  }

  // للأرقام الدولية غير المدرجة، احتفظ بكل الأرقام ولا تخترع كود دولة.
  if (digits.length >= 11) return `+${digits}`;
  return raw;
}

// نأخذ رقم الاتصال فقط من معرف واتساب الهاتفي؛ معرفات LID ليست أرقامًا قابلة للاتصال.
function getCustomerWhatsAppNumber(chatId) {
  if (!chatId || !/@(?:c\.us|s\.whatsapp\.net)$/i.test(chatId)) return '';
  const digits = chatId.split('@')[0].replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return '';
  const formatted = formatPhoneNumber(digits);
  // لا نعرض رقمًا محليًا بلا كود دولة على أنه رقم دولي موثوق.
  return formatted.startsWith('+') ? formatted : '';
}

function serializeWhatsAppId(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (typeof value._serialized === 'string') return value._serialized;
  if (value.user && value.server) return `${value.user}@${value.server}`;
  return '';
}

function serializeMessageId(model) {
  const key = safeModelValue(model, 'id');
  const serialized = serializeWhatsAppId(key);
  if (serialized) return serialized;

  // Some WhatsApp builds expose the MessageKey fields without _serialized.
  if (key && typeof key === 'object' && key.id != null && typeof key.fromMe === 'boolean') {
    const remote = serializeWhatsAppId(key.remote);
    if (remote) return `${key.fromMe}_${remote}_${key.id}`;
  }

  return '';
}

function fallbackMessageId({ chatId, timestampSeconds, sender, kind, content = '' }) {
  const stableParts = [accountId || 'account-default', chatId || '', timestampSeconds, sender, kind, content];
  return `fallback:${stableHash(stableParts.join('\u0000'))}`;
}

function getPhoneFromPhoneField(value) {
  const serialized = serializeWhatsAppId(value);
  const direct = getCustomerWhatsAppNumber(serialized);
  if (direct) return direct;

  // Some WA builds expose contact.phoneNumber as a bare formatted number.
  if (typeof value !== 'string' || !/^[+\d\s().-]+$/.test(value.trim())) return '';
  const digits = value.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return '';
  const formatted = formatPhoneNumber(digits);
  return formatted.startsWith('+') ? formatted : '';
}

function safeModelValue(model, key) {
  try { return model?.get?.(key) ?? model?.[key] ?? null; }
  catch (_) { return model?.[key] ?? null; }
}

const lidPhoneCache = new Map();
const pendingLidLookups = new Map();
const recentLidLookupAttempts = new Map();
let lidLookupQueue = Promise.resolve();

// سؤال سيرفر واتساب "الرقم ده موجود؟" هو نفس اللي برامج السبام بتعمله، فلو اتكرر كتير
// واتساب ممكن يحظر الحساب. عشان كده: سؤال واحد كل 45 ثانية، وحد أقصى 15 سؤال في اليوم لكل حساب.
const LID_LOOKUP_GAP_MS = 45 * 1000;
const LID_LOOKUP_DAILY_CAP = 15;

function takeLidLookupSlot() {
  try {
    const key = `__whatsiLidLookups:${accountId || 'account-default'}`;
    const today = new Date().toISOString().slice(0, 10);
    const state = JSON.parse(localStorage.getItem(key) || '{}');
    const used = state.date === today ? Number(state.count) || 0 : 0;
    if (used >= LID_LOOKUP_DAILY_CAP) return false;
    localStorage.setItem(key, JSON.stringify({ date: today, count: used + 1 }));
    return true;
  } catch (_) { return false; }
}

function queryLidOnWhatsApp(wid) {
  const lookup = lidLookupQueue.then(async () => {
    if (!takeLidLookupSlot()) return null;
    await new Promise(resolve => setTimeout(resolve, LID_LOOKUP_GAP_MS));
    const query = window.require?.('WAWebQueryExistsJob');
    if (typeof query?.queryWidExists !== 'function') return null;
    // حد أقصى 5 ثواني: لو واتساب ما ردّش، نكمل بدل ما الطابور كله يقف للأبد.
    return Promise.race([
      query.queryWidExists(wid),
      new Promise(resolve => setTimeout(() => resolve(null), 5000))
    ]);
  });
  lidLookupQueue = lookup.catch(() => null);
  return lookup;
}

async function resolveLidPhoneNumber(lid, allowRemoteLookup = true) {
  if (!/@lid$/i.test(lid || '')) return '';
  if (lidPhoneCache.has(lid)) return lidPhoneCache.get(lid);
  if (pendingLidLookups.has(lid)) return pendingLidLookups.get(lid);

  const lookup = (async () => {
    try {
      const widFactory = window.require?.('WAWebWidFactory');
      const apiContact = window.require?.('WAWebApiContact');
      if (typeof widFactory?.createWid !== 'function' || typeof apiContact?.getPhoneNumber !== 'function') return '';

      const wid = widFactory.createWid(lid);
      let phone = getPhoneFromPhoneField(apiContact.getPhoneNumber(wid));
      if (phone) {
        lidPhoneCache.set(lid, phone);
        return phone;
      }

      if (!allowRemoteLookup) return '';
      const lastAttempt = recentLidLookupAttempts.get(lid) || 0;
      // نفس الرقم ميتسألش عليه تاني قبل 24 ساعة
      if (Date.now() - lastAttempt < 24 * 60 * 60 * 1000) return '';
      recentLidLookupAttempts.set(lid, Date.now());

      await queryLidOnWhatsApp(wid);
      phone = getPhoneFromPhoneField(apiContact.getPhoneNumber(wid));
      if (phone) lidPhoneCache.set(lid, phone);
      return phone;
    } catch (error) {
      console.warn('[Whatsi] Could not resolve a WhatsApp LID to a phone number:', error.message);
      return '';
    }
  })();

  pendingLidLookups.set(lid, lookup);
  try { return await lookup; }
  finally { pendingLidLookups.delete(lid); }
}

function isNonCustomerChat(chatId) {
  return typeof chatId === 'string' && /(?:@g\.us|@broadcast|@newsletter)$/i.test(chatId);
}

async function getCustomerPhoneNumber(chatId, chat, allowRemoteLookup = true) {
  const direct = getCustomerWhatsAppNumber(chatId);
  if (direct) return direct;

  const contact = safeModelValue(chat, 'contact') || chat?.contact;
  const phoneCandidates = [
    safeModelValue(contact, 'phoneNumber'), contact?.phoneNumber,
    safeModelValue(chat, 'phoneNumber'), chat?.phoneNumber
  ];
  for (const candidate of phoneCandidates) {
    const phone = getPhoneFromPhoneField(candidate);
    if (phone) return phone;
  }

  const contactId = safeModelValue(contact, 'id') || contact?.id;
  const contactSerialized = serializeWhatsAppId(contactId);
  const contactPhone = getCustomerWhatsAppNumber(contactSerialized);
  if (contactPhone) return contactPhone;

  const lid = /@lid$/i.test(chatId || '') ? chatId : contactSerialized;
  const resolved = await resolveLidPhoneNumber(lid, allowRemoteLookup);
  if (resolved) return resolved;

  // A visible contact name may itself be a phone number; accept it only when
  // the whole value is numeric/formatted phone text, never extract from names.
  return getPhoneFromPhoneField(safeModelValue(chat, 'name') || chat?.name);
}

// رقم الطالب: نجيبه محليًا فورًا. لو مش متاح، نسجل الرسالة حالًا ونكمل البحث في الخلفية
// ونحدّث الرقم بعدين (customer-phone-resolved) — عشان حفظ الرسايل والفويسات ميستناش أبدًا.
async function getPhoneWithoutBlocking(chatId, chat, allowRemoteLookup) {
  const phone = await getCustomerPhoneNumber(chatId, chat, false);
  if (!phone && allowRemoteLookup) {
    getCustomerPhoneNumber(chatId, chat, true)
      .then(resolved => { if (resolved) saveResolvedPhone({ id: accountId || 'account-default' }, chatId, resolved); })
      .catch(() => {});
  }
  return phone;
}

function saveResolvedPhone(account, chatId, phone) {
  if (!phone || !chatId || !account) return;
  ipcRenderer.send('customer-phone-resolved', { accountId: account.id, chatId, customerPhone: phone });
}
const sent = new Set();
function dedup(id) {
  if (sent.has(id)) return false;
  sent.add(id);
  if (sent.size > 20000) sent.clear();
  return true;
}

// ─── إرسال رسالة للـ Main Process ────────────────────────────────────────────
function dispatch(msg) {
  if (!msg.text || msg.text.trim().length === 0) return;
  ipcRenderer.send('new-message-captured', {
    messageId:    msg.messageId || null,
    chatId:       msg.chatId || null,
    accountId:    accountId   || 'account-default',
    accountName:  accountName || 'سيلز',
    customerName: msg.customerName || 'عميل',
    customerPhone: msg.customerPhone || '',
    sender:       msg.isOut ? 'sales' : 'customer',
    text:         msg.text.trim(),
    timestamp:    msg.timestamp || new Date().toISOString(),
    displayTime:  msg.displayTime || formatCairoTime(),
  });
  dispatchedMessageCount++;
  lastDispatchedAt = new Date().toISOString();
  console.log(`[Whatsi] ✉ ${msg.isOut ? 'OUT→' : 'IN←'} "${msg.text.slice(0, 60)}" | ${msg.customerName}`);
}

// ─── اعتراض URL.createObjectURL لالتقاط blob URLs الصوتية ──────────────────
// واتساب ويب ينشئ blob URL لكل رسالة صوتية عند تشغيلها أو معالجتها
;(function interceptObjectURL() {
  const _createObjectURL = URL.createObjectURL.bind(URL);
  URL.createObjectURL = function(obj) {
    const url = _createObjectURL(obj);
    // نتحقق إذا كان blob صوتي
    if (obj instanceof Blob && obj.type && obj.type.includes('audio')) {
      window.__whatsiLastAudioUrl = url;
      window.__whatsiLastAudioBlob = obj;
      console.log('[Whatsi] Intercepted audio blob URL:', url, 'type:', obj.type, 'size:', obj.size);
    }
    return url;
  };
})();
// contextIsolation=false → window مشترك → نستبدل WebSocket قبل استخدامه
;(function interceptWebSocket() {
  if (window.__whatsiWsIntercepted) return;

  const OrigWS = window.WebSocket;
  if (!OrigWS) {
    // WebSocket لم يتعرّف بعد — نعيد المحاولة
    setTimeout(interceptWebSocket, 100);
    return;
  }

  function WhatsiWebSocket(url, protocols) {
    const ws = protocols
      ? new OrigWS(url, protocols)
      : new OrigWS(url);

    // نراقب كل frame وارد
    ws.addEventListener('message', () => {
      // WebSocket نشط → نحاول hook الـ Collection إن لم يحدث بعد
      if (!collectionHooked) tryHookCollection();
    });

    return ws;
  }

  // نُبقي على كل خصائص WebSocket
  WhatsiWebSocket.prototype             = OrigWS.prototype;
  WhatsiWebSocket.CONNECTING            = OrigWS.CONNECTING;
  WhatsiWebSocket.OPEN                  = OrigWS.OPEN;
  WhatsiWebSocket.CLOSING               = OrigWS.CLOSING;
  WhatsiWebSocket.CLOSED                = OrigWS.CLOSED;
  Object.defineProperty(WhatsiWebSocket, 'name', { value: 'WebSocket' });

  window.WebSocket = WhatsiWebSocket;
  window.__whatsiWsIntercepted = true;
  console.log('[Whatsi] WebSocket intercepted ✓');
})();

// ─── الطبقة 2: WAWebCollections.Msg ──────────────────────────────────────────
let collectionHooked = false;
let hookedMsgCollection = null;
let msgCollectionAddHandler = null;
let msgCollectionChangeHandler = null;
let msgCollectionResetHandler = null;
let msgCollectionSyncHandler = null;
let messageRecoveryTimer = null;
let messageRecoveryRunning = false;
let messageRecoveryRequested = false;

async function recoverRecentMessages(collection = hookedMsgCollection) {
  if (!collection || messageRecoveryRunning) {
    if (collection) messageRecoveryRequested = true;
    return;
  }
  messageRecoveryRunning = true;
  try {
    do {
      messageRecoveryRequested = false;
      const rawModels = collection.getModelsArray?.() || collection.models || [];
      const models = Array.isArray(rawModels) ? rawModels : Object.values(rawModels);
      const recent = models.filter(model => isWithinDataRetention(safeModelValue(model, 't')));
      for (let index = 0; index < recent.length; index += 20) {
        await Promise.all(recent.slice(index, index + 20)
          .map(model => onMsgModel(model, { allowRemoteLookup: false, startupBackfill: true })));
      }
      console.log(`[Whatsi] Recovered ${recent.length} in-memory messages.`);
    } while (messageRecoveryRequested && collection === hookedMsgCollection);
  } catch (error) {
    console.error('[Whatsi] Recent-message recovery failed:', error?.message || error);
  } finally {
    messageRecoveryRunning = false;
    if (messageRecoveryRequested && hookedMsgCollection) scheduleRecentMessageRecovery();
  }
}

function scheduleRecentMessageRecovery() {
  if (messageRecoveryTimer) clearTimeout(messageRecoveryTimer);
  messageRecoveryTimer = setTimeout(() => {
    messageRecoveryTimer = null;
    void recoverRecentMessages();
  }, 1000);
}

let chatCollectionHooked = false;
function hookChatCollection(ChatCollection) {
  if (chatCollectionHooked || !ChatCollection) return;
  chatCollectionHooked = true;

  const lastReportedUnreadMap = new Map();

  function reportChatUnread(chatModel) {
    try {
      const chatId = chatModel.id?._serialized || chatModel.get?.('id')?._serialized;
      if (!chatId) return;
      const count = Number(chatModel.unreadCount ?? chatModel.get?.('unreadCount') ?? 0);
      
      // تفادي إرسال نفس الحالة مراراً وتكراراً لمنع الضغط واللاج
      if (lastReportedUnreadMap.get(chatId) === count) {
        return;
      }
      lastReportedUnreadMap.set(chatId, count);

      ipcRenderer.send('chat-unread-updated', {
        accountId: accountId || 'account-default',
        chatId,
        unreadCount: count,
        timestamp: new Date().toISOString()
      });
    } catch (_) {}
  }

  function syncAllChatsUnread() {
    try {
      const chatsArray = ChatCollection.getModelsArray?.() || ChatCollection.models || [];
      if (Array.isArray(chatsArray) && chatsArray.length > 0) {
        for (const chatModel of chatsArray) {
          reportChatUnread(chatModel);
        }
      }
    } catch (_) {}
  }

  // مزامنة هادئة عند اكتمال تحميل واتساب ودورية كل دقيقتين بدون أي ضغط على الشبكة
  setTimeout(syncAllChatsUnread, 3000);
  setTimeout(syncAllChatsUnread, 10000);
  setInterval(syncAllChatsUnread, 120000);

  try {
    ChatCollection.on?.('change:unreadCount', reportChatUnread);
    ChatCollection.on?.('reset', syncAllChatsUnread);
    ChatCollection.on?.('sync', syncAllChatsUnread);
  } catch (_) {}

  // عند قيام السيلز بالنقر داخل واتساب ويب لفتح أي محادثة (عمل سين)
  document.addEventListener('click', () => {
    setTimeout(() => {
      try {
        const activeChat = ChatCollection.getActive?.() || window.require?.('WAWebCollections')?.Chat?.getActive?.();
        if (activeChat) {
          reportChatUnread(activeChat);
        }
      } catch (_) {}
    }, 400);
  }, true);
}

function tryHookCollection() {
  if (!accountId) { setCaptureHookStatus('waiting-account-info'); return false; }
  if (typeof window.require !== 'function') { setCaptureHookStatus('node-require-unavailable'); return false; }

  // نتأكد أن واتساب ويب اكتمل تحميله قبل استدعاء WAWebCollections
  // علامة الجهوزية: وجود #app مع data-testid="startup-skeleton" مختفٍ
  const app = document.getElementById('app');
  if (!app) { setCaptureHookStatus('waiting-whatsapp-dom'); return false; }
  // لو لا يزال في شاشة التحميل، ننتظر
  if (app.querySelector('[data-testid="startup-skeleton"]')) { setCaptureHookStatus('whatsapp-loading'); return false; }
  // لو لا يزال QR code screen فقط، نكمل (المستخدم لم يسجّل دخول بعد)

  let collections;
  try {
    collections = window.require('WAWebCollections');
  } catch (e) {
    // المكتبة لم تُحمَّل بعد أو لديها unresolved dependencies — ننتظر
    setCaptureHookStatus('wa-collections-module-unavailable');
    return false;
  }

  const ChatCollection = collections?.Chat || collections?.default?.Chat;
  if (ChatCollection && !chatCollectionHooked) {
    hookChatCollection(ChatCollection);
  }

  // نتأكد أن الـ Msg collection موجود ومكتمل
  const MsgCollection = collections?.Msg || collections?.default?.Msg;
  if (!MsgCollection || typeof MsgCollection.on !== 'function') { setCaptureHookStatus('message-collection-unavailable'); return false; }

  // تأكد إضافي: الـ collection يحتوي على models (واتساب محمّل بالكامل)
  const models = MsgCollection.getModelsArray?.() || MsgCollection.models;
  if (!models) { setCaptureHookStatus('message-models-not-ready'); return false; }

  if (collectionHooked && hookedMsgCollection === MsgCollection) {
    setCaptureHookStatus('hooked');
    return true;
  }
  if (hookedMsgCollection) {
    try {
      if (msgCollectionChangeHandler) {
        hookedMsgCollection.off?.('change:type', msgCollectionChangeHandler);
        hookedMsgCollection.off?.('change:body', msgCollectionChangeHandler);
      }
      if (msgCollectionAddHandler) hookedMsgCollection.off?.('add', msgCollectionAddHandler);
      if (msgCollectionResetHandler) hookedMsgCollection.off?.('reset', msgCollectionResetHandler);
      if (msgCollectionSyncHandler) hookedMsgCollection.off?.('sync', msgCollectionSyncHandler);
    } catch (_) {}
  }

  msgCollectionAddHandler = model => { void onMsgModel(model); };
  msgCollectionResetHandler = scheduleRecentMessageRecovery;
  msgCollectionSyncHandler = scheduleRecentMessageRecovery;
  // نوع الرسالة اتغير: يا اتمسحت (revoked)، يا اتفك تشفيرها بعد ما وصلت "في انتظار الرسالة" → نسجلها دلوقتي.
  // الـ body اتغير: يا اتعدلت، يا النص وصل متأخر → نسجلها لو مكانتش اتسجلت.
  msgCollectionChangeHandler = model => { void onMsgChanged(model); void onMsgModel(model); };
  MsgCollection.on('add', msgCollectionAddHandler);
  MsgCollection.on('change:type', msgCollectionChangeHandler);
  MsgCollection.on('change:body', msgCollectionChangeHandler);
  MsgCollection.on('reset', msgCollectionResetHandler);
  MsgCollection.on('sync', msgCollectionSyncHandler);
  hookedMsgCollection = MsgCollection;
  collectionHooked = true;
  setCaptureHookStatus('hooked');

  // استعد من الحالة الحالية، وأعد الفحص بعد كل مزامنة أو إعادة بناء للمجموعة.
  void recoverRecentMessages(MsgCollection);
  startCatchUpTracking();

  console.log('[Whatsi] ✅ WAWebCollections.Msg hooked — all chats monitored in background.');
  return true;
}

// ─── رسالة اتمسحت للكل أو اتعدلت ────────────────────────────────────────────
// واتساب بيغير نوع الرسالة لـ revoked لما تتمسح، وبيغير الـ body ومعاه علامة التعديل لما تتعدل.
const reportedChanges = new Set();
function onMsgChanged(model) {
  try {
    if (!model || !accountId) return;
    const type = model.get?.('type') ?? model.type ?? '';
    const chatId = model.id?.remote?._serialized ?? model.get?.('id')?.remote?._serialized ?? '';
    if (!chatId || isNonCustomerChat(chatId)) return;
    const messageId = serializeMessageId(model);
    if (!messageId) return;
    let kind = null, newText = null;
    if (type === 'revoked' || type === 'admin_revoke' || type === 'sender_revoke') {
      kind = 'deleted';
    } else {
      const edited = model.get?.('latestEditMsgKey') ?? model.latestEditMsgKey
        ?? model.get?.('latestEditSenderTimestampMs') ?? model.latestEditSenderTimestampMs;
      if (!edited) return;
      newText = String(model.get?.('body') ?? model.body ?? '').trim();
      if (!newText) return;
      kind = 'edited';
    }
    const key = `${messageId}|${kind}|${newText || ''}`;
    if (reportedChanges.has(key)) return;
    reportedChanges.add(key);
    if (reportedChanges.size > 5000) reportedChanges.clear();
    ipcRenderer.send('message-changed', {
      accountId, accountName: accountName || 'سيلز', chatId, messageId, kind, newText,
      fromMe: model.id?.fromMe === true || model.get?.('id')?.fromMe === true,
      at: new Date().toISOString()
    });
    console.log(`[Whatsi] ${kind === 'deleted' ? '🗑️ رسالة اتمسحت' : '✏️ رسالة اتعدلت'} ${messageId}`);
  } catch (_) {}
}

// ─── Set لمنع تكرار الصوتيات ────────────────────────────────────────────────
const sentAudio = new Set();

/**
 * معالجة رسالة صوتية — نجلب الـ blob من URL المؤقت ونرسله للـ Main Process.
 */
async function onAudioModel(model, options = {}) {
  try {
    // dedup — نبني fingerprint من id أو من chatId + timestamp
    const rawId = serializeMessageId(model);
    const tSec  = model.get?.('t') ?? model.t ?? Math.floor(Date.now() / 1000);
    if (!isWithinDataRetention(tSec)) return;
    // كل فويس داخل فترة الحفظ يتفرّغ، سواء وصل لايف أو اتسحب من السجل/المزامنة.
    const allowTranscription = Number(tSec) >= audioTimestampCutoffSeconds;
    const chatId = model.id?.remote?._serialized
                ?? model.get?.('id')?.remote?._serialized ?? '';
    if (isNonCustomerChat(chatId)) return;
    const isOut = model.id?.fromMe === true
               || model.get?.('id')?.fromMe === true
               || model.fromMe === true;
    const sender = isOut ? 'sales' : 'customer';
    const rawDuration = Number(model.get?.('duration') ?? model.duration);
    const durationSec = Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration) : null;
    const encFilehash = model.get?.('encFilehash') ?? model.encFilehash ?? '';
    const mimetype = model.get?.('mimetype') ?? model.mimetype ?? '';
    const fileLength = model.get?.('size') ?? model.size ?? 0;
    const messageId = rawId || fallbackMessageId({
      chatId, timestampSeconds: tSec, sender, kind: 'audio',
      content: [encFilehash, durationSec, mimetype, fileLength].join('|')
    });
    const chat = model.get?.('chat')
              ?? window.require?.('WAWebCollections')?.Chat?.get?.(chatId);
    const fingerprint = messageId;
    if (sentAudio.has(fingerprint) && !options.keyRetry && !options.resync) return;
    sentAudio.add(fingerprint);
    if (sentAudio.size > 2000) sentAudio.clear();

    const customerPhone = await getPhoneWithoutBlocking(chatId, chat, !options.startupBackfill && options.allowRemoteLookup !== false);
    if (customerPhone) saveResolvedPhone({ id: accountId || 'account-default' }, chatId, customerPhone);
    if (options.resolveOnly) return;

    // اسم العميل
    let customerName = 'عميل';
    try {
      const nameFromChat    = chat?.get?.('name') ?? chat?.name;
      const nameFromContact = chat?.contact?.get?.('name') ?? chat?.contact?.name
                           ?? chat?.contact?.get?.('pushname') ?? chat?.contact?.pushname;
      const rawPhone = chatId.split('@')[0];
      customerName = nameFromChat ?? nameFromContact
                  ?? (rawPhone ? formatPhoneNumber(rawPhone) : 'عميل');
    } catch (_) {}

    const tDate = new Date(tSec * 1000);

    // مدة الصوت بالثواني (إذا متوفرة)
    // ─── جلب بيانات الميديا من الـ model ──────────────────────────────────────
    // لا نستخدم downloadMedia() (مكسورة منذ يوليو 2026 بسبب LID)
    // بدلاً من ذلك نأخذ mediaKey + directPath ونُرسلهما للـ Main Process
    // الذي يتولى التنزيل وفك التشفير مباشرة من سيرفر واتساب

    const mediaKey     = model.get?.('mediaKey')        ?? model.mediaKey        ?? null;
    const directPath   = model.get?.('directPath')       ?? model.directPath      ?? null;
    const audioEncFilehash = encFilehash || null;
    const audioMimetype = mimetype || 'audio/ogg; codecs=opus';

    // URL بديل في حالة وجوده
    const mediaUrl = model.get?.('clientUrl') ?? model.clientUrl
                  ?? model.get?.('deprecatedMms3Url') ?? model.deprecatedMms3Url
                  ?? null;

    const hasKeys = Boolean(mediaKey && (directPath || mediaUrl));
    if (hasKeys) {
      console.log(`[Whatsi] 🎤 Audio keys available — sending to Main for decryption`);
    } else if (allowTranscription && (options.keyRetry || 0) < 40) {
      // فويس لسه بيترفع (خصوصًا اللي السيلز بيبعته): المفتاح والمدة بييجوا بعد ثواني.
      // نسجله دلوقتي ونرجع نشوفه كل 3 ثواني لحد دقيقتين، وأول ما المفتاح يظهر نبعته للتفريغ.
      setTimeout(() => { void onAudioModel(model, { ...options, keyRetry: (options.keyRetry || 0) + 1 }); }, 3000);
      if (options.keyRetry) return;
    } else {
      console.warn(`[Whatsi] 🎤 Audio missing mediaKey or URL — metadata only`);
    }

    ipcRenderer.send('new-audio-captured', {
      messageId,
      chatId,
      accountId:    accountId   || 'account-default',
      accountName:  accountName || 'سيلز',
      customerName: formatPhoneNumber(customerName),
      customerPhone,
      sender:       isOut ? 'sales' : 'customer',
      // بيانات فك التشفير (بدلاً من buffer مباشر)
      mediaKey:     allowTranscription ? mediaKey : null,
      directPath:   allowTranscription ? directPath : null,
      mediaUrl:     allowTranscription ? mediaUrl : null,
      encFilehash:  allowTranscription ? audioEncFilehash : null,
      fileLength:   allowTranscription ? fileLength : 0,
      mimetype: audioMimetype,
      // buffer فارغ دائماً الآن (التنزيل يتم في Main Process)
      buffer:       null,
      durationSec,
      timestamp:    tDate.toISOString(),
      displayTime:  formatCairoTime(tDate),
    });
    dispatchedAudioCount++;
    lastDispatchedAt = new Date().toISOString();

    console.log(`[Whatsi] 🎤 Audio ${isOut ? 'OUT→' : 'IN←'} | ${customerName} | ${durationSec ? durationSec + 'ث' : '?ث'}`);

  } catch (e) {
    console.error('[Whatsi] onAudioModel error:', e.message);
    ipcRenderer.send('capture-error', { accountId, kind: 'audio', error: String(e && e.message || e) });
  }
}

const PENDING_TYPES = new Set(['ciphertext', 'unknown']);
const SYSTEM_TYPES = new Set(['protocol', 'e2e_notification', 'notification', 'notification_template', 'gp2',
  'reaction', 'keep_in_chat', 'pin_message', 'broadcast_notification', 'debug', 'newsletter_notification',
  'poll_update', 'message_history_bundle', 'encrypted_reaction', 'comment']);

async function onMsgModel(model, options = {}) {
  try {
    if (!model) return;

    const type = model.get?.('type') ?? model.type ?? '';
    if (type === 'revoked' || type === 'admin_revoke' || type === 'sender_revoke') { onMsgChanged(model); return; }

    // ─── رسائل صوتية (ptt = push-to-talk, audio) ───────────────────────────
    if (type === 'ptt' || type === 'audio') {
      await onAudioModel(model, options);
      return;
    }

    // ─── رسائل نصية ─────────────────────────────────────────────────────────
    // رسالة لسه متفكش تشفيرها ("في انتظار الرسالة"): بتتسجل لما نوعها يتغير (change:type)
    if (PENDING_TYPES.has(type)) return;
    // إشعارات النظام (تغيير رقم، تشفير، رياكشن...) مش كلام في الشات
    if (SYSTEM_TYPES.has(type)) return;
    const allowedTypes = ['chat', 'text', 'extended_text', 'buttons_response',
                          'list_response', 'template_button_reply', ''];
    const mediaLabels = {
      image: 'صورة', video: 'فيديو', ptv: 'فيديو قصير', document: 'مستند', sticker: 'ملصق', location: 'موقع',
      vcard: 'جهة اتصال', multi_vcard: 'جهات اتصال', poll_creation: 'استطلاع', call_log: 'مكالمة',
      list: 'رسالة تفاعلية', interactive: 'رسالة تفاعلية', buttons: 'رسالة تفاعلية', template: 'رسالة تفاعلية',
      hsm: 'رسالة تفاعلية', native_flow: 'رسالة تفاعلية', product: 'منتج', order: 'طلب', payment: 'دفع',
      groups_v4_invite: 'دعوة جروب', event_creation: 'دعوة لحدث', album: 'ألبوم صور'
    };

    let body;
    if (type && !allowedTypes.includes(type) && !mediaLabels[type]) {
      // نوع جديد مش معروف: نسجله بدل ما يضيع من الشات
      const text = model.get?.('body') ?? model.body ?? model.get?.('caption') ?? model.caption ?? '';
      body = `[رسالة من نوع ${type}]${text && typeof text === 'string' && text.length < 4000 ? ` ${text}` : ''}`;
    } else if (type === 'call_log') {
      const video = model.get?.('isVideoCall') ?? model.isVideoCall;
      const outcome = model.get?.('callOutcome') ?? model.callOutcome ?? '';
      const secs = Number(model.get?.('callDuration') ?? model.callDuration) || 0;
      body = `[مكالمة ${video ? 'فيديو' : 'صوتية'}${secs ? ` · ${Math.round(secs / 60) || 1} دقيقة` : ''}${/miss|reject/i.test(String(outcome)) ? ' · فايتة' : ''}]`;
    } else if (type === 'poll_creation') {
      const name = model.get?.('pollName') ?? model.pollName ?? '';
      const options = (model.get?.('pollOptions') ?? model.pollOptions ?? []).map(o => o?.name).filter(Boolean);
      body = `[استطلاع: ${name}${options.length ? ` (${options.join(' / ')})` : ''}]`;
    } else if (mediaLabels[type]) {
      // الصور والمستندات مهمة في ملف الطالب (شهادات، جوازات...): نسجلها كنص وصفي مع الكابشن.
      const caption = model.get?.('caption') ?? model.caption ?? '';
      const fileName = type === 'document' ? (model.get?.('filename') ?? model.filename ?? '') : '';
      const extra = ['list', 'interactive', 'buttons', 'template', 'hsm', 'native_flow'].includes(type)
        ? (model.get?.('body') ?? model.body ?? '') : '';
      body = `[${mediaLabels[type]}${fileName ? `: ${fileName}` : ''}]${caption ? ` ${caption}` : ''}${extra && typeof extra === 'string' ? ` ${extra}` : ''}`;
    } else {
      body = model.get?.('body') ?? model.body ?? model.get?.('caption') ?? '';
    }
    if (!body || String(body).trim().length === 0) return;

    const tSec = model.get?.('t') ?? model.t ?? Math.floor(Date.now() / 1000);
    if (!isWithinDataRetention(tSec)) return;
    const allowRemoteLookup = Number(tSec) >= audioTimestampCutoffSeconds && options.allowRemoteLookup !== false;

    const rawId = serializeMessageId(model);

    const isOut = model.id?.fromMe === true
               || model.get?.('id')?.fromMe === true
               || model.fromMe === true;

    // اسم العميل
    let customerName = 'عميل';
    let customerPhone = '';
    let chatId = '';
    let messageId = rawId;
    try {
      chatId = model.id?.remote?._serialized
                  ?? model.get?.('id')?.remote?._serialized
                  ?? '';
      if (isNonCustomerChat(chatId)) return;

      messageId = messageId || fallbackMessageId({
        chatId, timestampSeconds: tSec, sender: isOut ? 'sales' : 'customer',
        kind: 'text', content: String(body).trim()
      });
      if (!options.resync && !dedup(messageId)) return;

      const chat = model.get?.('chat')
                ?? window.require?.('WAWebCollections')?.Chat?.get?.(chatId);
      customerPhone = await getPhoneWithoutBlocking(chatId, chat, allowRemoteLookup);
      if (customerPhone) saveResolvedPhone({ id: accountId || 'account-default' }, chatId, customerPhone);
      if (options.resolveOnly) return;

      const nameFromChat    = chat?.get?.('name')    ?? chat?.name;
      const nameFromContact = chat?.contact?.get?.('name')     ?? chat?.contact?.name
                           ?? chat?.contact?.get?.('pushname') ?? chat?.contact?.pushname;
      const rawPhone        = chatId.split('@')[0];

      customerName = nameFromChat
                  ?? nameFromContact
                  ?? (rawPhone ? formatPhoneNumber(rawPhone) : 'عميل');
    } catch (_) {}

    // وقت الرسالة
    const tDate = new Date(tSec * 1000);

    dispatch({
      messageId,
      chatId,
      customerName: formatPhoneNumber(customerName),
      customerPhone,
      isOut,
      text:        String(body).trim(),
      timestamp:   tDate.toISOString(),
      displayTime: formatCairoTime(tDate),
    });
  } catch (error) {
    console.error('[Whatsi] Message capture failed:', error?.message || error);
  }
}

// ─── سحب السجل الكامل لكل الشاتات (مرة لكل حساب، أو عند الطلب) ─────────────
// واتساب ويب بيحمّل آخر رسايل بس من كل شات؛ هنا بنطلب الرسايل الأقدم من الموبايل
// شات شات وبهدوء (تأخير بين كل طلب) لحد ما نوصل لأول رسالة أو لحد فترة الحفظ.
// سحب السجل القديم بالراحة زي ما إنسان بيقلّب في الشاتات، مش دفعة واحدة سريعة.
const HISTORY_STEP_DELAY_MS = 3000;
const HISTORY_CHAT_DELAY_MS = 8000;
const HISTORY_MAX_ROUNDS_PER_CHAT = 200; // كل جولة ≈ 50 رسالة → الشات كله من أوله (لحد ~10,000 رسالة)
let historyBackfillRunning = false;
let historyBackfillTimer = null;

// v2: السحب الكامل من أول الشات (النسخة الأولى كانت بتقف عند ~1000 رسالة، فلازم تتعاد مرة)
function historyDoneKey() { return `__whatsiHistoryDone:v2:${accountId || 'account-default'}`; }

function reportHistoryProgress(progress) {
  ipcRenderer.send('history-backfill-progress', { accountId, accountName, ...progress });
}

function scheduleHistoryBackfill(force = false) {
  if (historyBackfillTimer) clearTimeout(historyBackfillTimer);
  historyBackfillTimer = setTimeout(() => { void backfillHistory(force); }, force ? 500 : 20000);
}

async function backfillHistory(force = false) {
  if (historyBackfillRunning || !accountId) return;
  if (!force) {
    try { if (localStorage.getItem(historyDoneKey())) return; } catch (_) {}
  }
  if (!collectionHooked) { scheduleHistoryBackfill(force); return; }

  let loader;
  try { loader = window.require('WAWebChatLoadMessages'); } catch (_) {}
  const collections = window.require?.('WAWebCollections');
  const ChatCollection = collections?.Chat || collections?.default?.Chat;
  if (typeof loader?.loadEarlierMsgs !== 'function' || !ChatCollection) {
    console.warn('[Whatsi] History backfill unavailable in this WhatsApp build.');
    reportHistoryProgress({ status: 'unavailable' });
    return;
  }

  historyBackfillRunning = true;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  try {
    const chats = (ChatCollection.getModelsArray?.() || ChatCollection.models || [])
      .filter(chat => !isNonCustomerChat(serializeWhatsAppId(safeModelValue(chat, 'id'))));
    let loadedMessages = 0;
    // نفتكر الشاتات اللي خلصت عشان لو البرنامج اتقفل في النص نكمل من مكان ما وقفنا
    const progressKey = `__whatsiHistoryChats:v2:${accountId}`;
    let doneChats = new Set();
    try { doneChats = new Set(JSON.parse(localStorage.getItem(progressKey) || '[]')); } catch (_) {}
    reportHistoryProgress({ status: 'running', done: doneChats.size, total: chats.length, messages: 0 });
    for (let index = 0; index < chats.length; index++) {
      const chat = chats[index];
      const chatKey = serializeWhatsAppId(safeModelValue(chat, 'id'));
      if (chatKey && doneChats.has(chatKey)) continue;
      for (let round = 0; round < HISTORY_MAX_ROUNDS_PER_CHAT; round++) {
        const msgs = chat.msgs;
        const models = msgs?.getModelsArray?.() || [];
        const oldest = models.length ? Number(safeModelValue(models[0], 't')) : Infinity;
        if (models.length && oldest < historyCutoffSeconds) break;
        if (msgs?.msgLoadState?.noEarlierMsgs) break;
        let loaded;
        try { loaded = await loader.loadEarlierMsgs(chat, msgs); }
        catch (error) { console.warn('[Whatsi] loadEarlierMsgs failed:', error?.message || error); break; }
        if (!loaded || !loaded.length) break;
        loadedMessages += loaded.length;
        await sleep(HISTORY_STEP_DELAY_MS);
      }
      // الرسايل اللي اتحملت بتدخل Msg collection وبتتسجل من الـ hook؛ نمرّ عليها كمان للتأكيد.
      const all = chat.msgs?.getModelsArray?.() || [];
      for (let i = 0; i < all.length; i += 25) {
        await Promise.all(all.slice(i, i + 25).map(model => onMsgModel(model, { allowRemoteLookup: false })));
      }
      if (chatKey) {
        doneChats.add(chatKey);
        try { localStorage.setItem(progressKey, JSON.stringify([...doneChats])); } catch (_) {}
      }
      if ((index + 1) % 5 === 0 || index === chats.length - 1) {
        reportHistoryProgress({ status: 'running', done: index + 1, total: chats.length, messages: loadedMessages });
      }
      await sleep(HISTORY_CHAT_DELAY_MS);
    }
    try { localStorage.setItem(historyDoneKey(), new Date().toISOString()); } catch (_) {}
    reportHistoryProgress({ status: 'done', done: chats.length, total: chats.length, messages: loadedMessages });
    console.log(`[Whatsi] History backfill finished: ${chats.length} chats, ${loadedMessages} earlier messages loaded.`);
  } catch (error) {
    console.error('[Whatsi] History backfill failed:', error?.message || error);
    reportHistoryProgress({ status: 'error', error: String(error?.message || error) });
  } finally {
    historyBackfillRunning = false;
  }
}
window.__whatsiBackfillHistory = force => scheduleHistoryBackfill(force !== false);

// ─── استرجاع الرسايل اللي فاتت ─────────────────────────────────────────────────
// البرنامج بيسجل الرسايل وهي جاية بس. لو كان مقفول أو الواتساب فاصل (نت/بان/تسجيل خروج)
// الرسايل اللي وصلت في الوقت ده مكانتش بتتسجل. هنا بنفتكر آخر وقت كنا متصلين فيه،
// ولما نرجع نتصل بنسحب الرسايل من بعده للشاتات اللي كان فيها نشاط بس (بهدوء).
const CATCHUP_MARGIN_SEC = 30 * 60;      // نرجع نص ساعة زيادة قبل آخر وقت للاحتياط
const CATCHUP_MAX_ROUNDS = 8;            // ≈ 400 رسالة للشات كحد أقصى
const CATCHUP_MIN_GAP_SEC = 3 * 60;      // انقطاع أقل من 3 دقايق مش محتاج سحب
let catchUpSince = null;
let catchUpRunning = false;
let catchUpTimer = null;
let catchUpTracking = false;
let wasConnected = null;

function aliveKey() { return `__whatsiAliveAt:${accountId || 'account-default'}`; }
function readAliveAt() { try { return Number(localStorage.getItem(aliveKey())) || 0; } catch (_) { return 0; } }
function writeAliveAt() { try { localStorage.setItem(aliveKey(), String(Math.floor(Date.now() / 1000))); } catch (_) {} }
function isWhatsAppConnected() {
  if (navigator.onLine === false) return false;
  try {
    const socket = window.require?.('WAWebSocketModel')?.Socket;
    if (socket && typeof socket.state === 'string') return socket.state === 'CONNECTED';
  } catch (_) {}
  return true;
}

function markGapFrom(lastAliveSec) {
  const nowSec = Math.floor(Date.now() / 1000);
  if (!lastAliveSec || nowSec - lastAliveSec < CATCHUP_MIN_GAP_SEC) return;
  const since = Math.max(lastAliveSec - CATCHUP_MARGIN_SEC, historyCutoffSeconds || 0);
  catchUpSince = catchUpSince ? Math.min(catchUpSince, since) : since;
  scheduleCatchUp(30000);
}

function catchUpTick() {
  if (!collectionHooked || !accountId) return;
  const connected = isWhatsAppConnected();
  if (connected && wasConnected === false) markGapFrom(readAliveAt()); // رجع اتصل بعد قطع
  if (connected) writeAliveAt();
  wasConnected = connected;
}

function startCatchUpTracking() {
  if (catchUpTracking || !accountId) return;
  catchUpTracking = true;
  // أول مرة بعد فتح البرنامج: الفترة من آخر مرة كان شغال لحد دلوقتي.
  // لو مفيش وقت متسجل (أول تشغيل للخاصية دي) بنسحب آخر 48 ساعة.
  const lastAlive = readAliveAt();
  markGapFrom(lastAlive || Math.floor(Date.now() / 1000) - 48 * 3600);
  if (!lastAlive) writeAliveAt();
  setInterval(catchUpTick, 60000);
}

function scheduleCatchUp(delay = 30000) {
  if (catchUpTimer) clearTimeout(catchUpTimer);
  catchUpTimer = setTimeout(() => { catchUpTimer = null; void catchUpMissedMessages(); }, delay);
}

async function catchUpMissedMessages() {
  if (catchUpSince === null || catchUpRunning || !accountId) return;
  if (!collectionHooked || historyBackfillRunning || !isWhatsAppConnected()) { scheduleCatchUp(60000); return; }
  let loader;
  try { loader = window.require('WAWebChatLoadMessages'); } catch (_) {}
  const collections = window.require?.('WAWebCollections');
  const ChatCollection = collections?.Chat || collections?.default?.Chat;
  if (typeof loader?.loadEarlierMsgs !== 'function' || !ChatCollection) return;

  const since = catchUpSince;
  catchUpSince = null;
  catchUpRunning = true;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  let chatsDone = 0, saved = 0;
  try {
    const chats = (ChatCollection.getModelsArray?.() || ChatCollection.models || [])
      .filter(chat => !isNonCustomerChat(serializeWhatsAppId(safeModelValue(chat, 'id'))))
      .filter(chat => Number(safeModelValue(chat, 't') || 0) >= since);
    console.log(`[Whatsi] Catch-up: ${chats.length} chats had activity since ${new Date(since * 1000).toLocaleString()}`);
    for (const chat of chats) {
      for (let round = 0; round < CATCHUP_MAX_ROUNDS; round++) {
        const msgs = chat.msgs;
        const models = msgs?.getModelsArray?.() || [];
        const oldest = models.length ? Number(safeModelValue(models[0], 't')) : Infinity;
        if (models.length && oldest < since) break;
        if (msgs?.msgLoadState?.noEarlierMsgs) break;
        let loaded;
        try { loaded = await loader.loadEarlierMsgs(chat, msgs); }
        catch (error) { console.warn('[Whatsi] Catch-up load failed:', error?.message || error); break; }
        if (!loaded || !loaded.length) break;
        await sleep(HISTORY_STEP_DELAY_MS);
      }
      const recent = (chat.msgs?.getModelsArray?.() || []).filter(model => Number(safeModelValue(model, 't') || 0) >= since);
      for (let i = 0; i < recent.length; i += 25) {
        await Promise.all(recent.slice(i, i + 25).map(model => onMsgModel(model, { allowRemoteLookup: false })));
      }
      saved += recent.length;
      chatsDone++;
      await sleep(HISTORY_CHAT_DELAY_MS / 2);
    }
    writeAliveAt();
    console.log(`[Whatsi] Catch-up finished: ${chatsDone} chats, ${saved} messages checked.`);
  } catch (error) {
    console.error('[Whatsi] Catch-up failed:', error?.message || error);
    catchUpSince = catchUpSince ? Math.min(catchUpSince, since) : since;
    scheduleCatchUp(5 * 60000);
  } finally {
    catchUpRunning = false;
  }
}
window.__whatsiCatchUp = hours => { catchUpSince = Math.floor(Date.now() / 1000) - Math.max(1, Number(hours) || 24) * 3600; scheduleCatchUp(500); };

// ─── سحب شات واحد كامل من أوله (عند الطلب من الموقع أو في المراجعة اليومية) ─────
// بيطلب من واتساب كل الرسايل الأقدم لحد أول رسالة، وبيبعت كل رسالة للحفظ (المكرر بيتجاهل في قاعدة البيانات).
async function resyncChat(chat, { sinceSec = 0 } = {}) {
  let loader;
  try { loader = window.require('WAWebChatLoadMessages'); } catch (_) {}
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  let loaded = 0, complete = false;
  for (let round = 0; round < HISTORY_MAX_ROUNDS_PER_CHAT; round++) {
    const msgs = chat.msgs;
    const models = msgs?.getModelsArray?.() || [];
    const oldest = models.length ? Number(safeModelValue(models[0], 't')) : Infinity;
    if (msgs?.msgLoadState?.noEarlierMsgs) { complete = true; break; }
    if (sinceSec && models.length && oldest < sinceSec) break;
    if (models.length && oldest < historyCutoffSeconds) { complete = true; break; }
    if (typeof loader?.loadEarlierMsgs !== 'function') break;
    let batch;
    try { batch = await loader.loadEarlierMsgs(chat, msgs); }
    catch (error) { console.warn('[Whatsi] resync load failed:', error?.message || error); break; }
    if (!batch || !batch.length) { complete = Boolean(chat.msgs?.msgLoadState?.noEarlierMsgs); break; }
    loaded += batch.length;
    await sleep(1500);
  }
  const all = (chat.msgs?.getModelsArray?.() || []).filter(m => !sinceSec || Number(safeModelValue(m, 't') || 0) >= sinceSec);
  for (let i = 0; i < all.length; i += 25) {
    await Promise.all(all.slice(i, i + 25).map(model => onMsgModel(model, { allowRemoteLookup: false, resync: true })));
  }
  const first = all.length ? Number(safeModelValue(all[0], 't')) : null;
  return { loaded, checked: all.length, complete, firstAt: first ? new Date(first * 1000).toISOString() : null };
}

ipcRenderer.on('resync-chat-request', async (_e, { requestId, chatId }) => {
  const reply = payload => ipcRenderer.send('resync-chat-response', { requestId, ...payload });
  try {
    const collections = window.require?.('WAWebCollections');
    const ChatCollection = collections?.Chat || collections?.default?.Chat;
    const chat = ChatCollection?.get?.(chatId);
    if (!chat) return reply({ error: 'الشات ده مش موجود في واتساب الحساب ده (ممكن يكون اتمسح من الموبايل)' });
    reply(await resyncChat(chat));
  } catch (error) {
    reply({ error: String(error?.message || error) });
  }
});

// مراجعة يومية: كل شات اتكلم آخر 26 ساعة بنراجع رسايله من واتساب، والشات الجديد اللي عمره ما اتسحب كامل بنسحبه من أوله.
// كده أي رسالة فاتت (اتفك تشفيرها متأخر، أو اتبعتت من الموبايل والبرنامج مقفول، أو نوع جديد) بتتسجل.
const INTEGRITY_KEY = () => `__whatsiIntegrityAt:${accountId || 'account-default'}`;
let integrityRunning = false;
async function dailyIntegrityPass() {
  if (integrityRunning || !collectionHooked || !accountId || historyBackfillRunning || catchUpRunning || !isWhatsAppConnected()) return;
  try { if (Date.now() - Number(localStorage.getItem(INTEGRITY_KEY()) || 0) < 20 * 3600000) return; } catch (_) {}
  const collections = window.require?.('WAWebCollections');
  const ChatCollection = collections?.Chat || collections?.default?.Chat;
  if (!ChatCollection) return;
  integrityRunning = true;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const progressKey = `__whatsiHistoryChats:v2:${accountId}`;
  let doneChats = new Set();
  try { doneChats = new Set(JSON.parse(localStorage.getItem(progressKey) || '[]')); } catch (_) {}
  const sinceSec = Math.floor(Date.now() / 1000) - 26 * 3600;
  let chatsDone = 0, checked = 0;
  try {
    const chats = (ChatCollection.getModelsArray?.() || ChatCollection.models || [])
      .filter(chat => !isNonCustomerChat(serializeWhatsAppId(safeModelValue(chat, 'id'))))
      .filter(chat => Number(safeModelValue(chat, 't') || 0) >= sinceSec);
    for (const chat of chats) {
      const key = serializeWhatsAppId(safeModelValue(chat, 'id'));
      const full = key && !doneChats.has(key);
      const r = await resyncChat(chat, { sinceSec: full ? 0 : sinceSec });
      if (full && r.complete) {
        doneChats.add(key);
        try { localStorage.setItem(progressKey, JSON.stringify([...doneChats])); } catch (_) {}
      }
      checked += r.checked;
      chatsDone++;
      await sleep(HISTORY_CHAT_DELAY_MS / 2);
    }
    try { localStorage.setItem(INTEGRITY_KEY(), String(Date.now())); } catch (_) {}
    console.log(`[Whatsi] Daily integrity pass: ${chatsDone} chats, ${checked} messages checked.`);
  } catch (error) {
    console.error('[Whatsi] Integrity pass failed:', error?.message || error);
  } finally {
    integrityRunning = false;
  }
}
// بنجرب كل نص ساعة، وبتشتغل فعلًا مرة كل يوم بالليل (بعد 11 م بتوقيت القاهرة) أو لو فات عليها أكتر من يوم ونص
setInterval(() => {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  let last = 0;
  try { last = Number(localStorage.getItem(INTEGRITY_KEY()) || 0); } catch (_) {}
  if (hour >= 23 || hour < 6 || Date.now() - last > 36 * 3600000) void dailyIntegrityPass();
}, 30 * 60000);

// ─── تنزيل فويس عن طريق واتساب ويب نفسه ─────────────────────────────────────
// رابط التحميل المباشر بيخلص بعد فترة (HTTP 403). واتساب ويب يقدر يطلب من الموبايل يعيد
// رفع الفويس ويفك تشفيره، فبنستخدمه كبديل ونرجّع الملف للـ Main Process.
ipcRenderer.on('fetch-audio-request', async (_e, { requestId, messageId }) => {
  const reply = payload => ipcRenderer.send('fetch-audio-response', { requestId, ...payload });
  try {
    const collections = window.require?.('WAWebCollections');
    const Msg = collections?.Msg || collections?.default?.Msg;
    let model = Msg?.get?.(messageId);
    if (!model && typeof Msg?.getMessagesById === 'function') {
      const found = await Msg.getMessagesById([messageId]);
      model = found?.messages?.[0];
    }
    if (!model) return reply({ error: 'الرسالة مش محمّلة في واتساب ويب' });

    const stage = () => String(model.mediaData?.mediaStage || '');
    if (stage() !== 'RESOLVED' && typeof model.downloadMedia === 'function') {
      // rmrReason=1 = اطلب من الموبايل يعيد رفع الميديا لو اتمسحت من السيرفر
      await model.downloadMedia({ downloadEvenIfExpensive: true, rmrReason: 1, isUserInitiated: true });
    }
    if (/ERROR/i.test(stage())) return reply({ error: 'واتساب رفض التحميل: ' + stage() });

    const manager = window.require?.('WAWebDownloadManager')?.downloadManager;
    if (typeof manager?.downloadAndMaybeDecrypt !== 'function') return reply({ error: 'DownloadManager غير متاح' });
    const get = key => model.get?.(key) ?? model[key];
    const buffer = await manager.downloadAndMaybeDecrypt({
      directPath: get('directPath'), encFilehash: get('encFilehash'), filehash: get('filehash'),
      mediaKey: get('mediaKey'), mediaKeyTimestamp: get('mediaKeyTimestamp'), type: get('type'),
      signal: new AbortController().signal
    });
    if (!buffer || !buffer.byteLength) return reply({ error: 'ملف فاضي' });
    reply({ data: new Uint8Array(buffer) });
  } catch (error) {
    reply({ error: String(error?.message || error) });
  }
});

// ─── محاولة دورية لـ hook الـ Collection ─────────────────────────────────────
// نبدأ بمحاولات بطيئة (3 ثواني) حتى يكتمل تحميل واتساب
// ثم نتسارع (1.5 ثانية) بعد ظهور الـ app
const hookTimer = setInterval(() => {
  // tryHookCollection يحدد لنا بدقة ما الذي لم يجهز بعد، كما يحاول الربط عند جاهزية واتساب.
  tryHookCollection();
}, 2000);

// ─── نبضة حياة ───────────────────────────────────────────────────────────────
setInterval(() => {
  sendCaptureHeartbeat();
}, 30000);

console.log('[Whatsi Preload] Loaded ✓');
