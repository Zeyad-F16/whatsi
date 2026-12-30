/**
 * server.js
 * خادم الويب المستقل (Web Dashboard Server) لتطبيق Whatsi Z-ray.
 * يتيح لعدة مديرين ومسؤولين فتح لوحة التحكم والتقارير عبر المتصفح بشكل مستقل
 * مع نظام صلاحيات وأدوار متقدم:
 * 1. عضو مجلس إدارة (BOARD_MEMBER): وصول شامل للمستخدمين وكافة التقارير وخطوط المبيعات
 * 2. مدير مبيعات ومراقب جودة (SALES_MANAGER_QC): مخصص لحسابات محددة أو الكل حسب الإذن
 */

const express = require('express');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');

// تحميل متغيرات البيئة من .env
require('dotenv').config({ path: path.join(__dirname, '.env') });

const reportService = require('./report-service');
const authService = require('./auth-service');
const db = require('./database');

const app = express();
const PORT = Number(process.env.DASHBOARD_PORT || process.env.PORT || 3050);
// الافتراضي: الموقع بيسمع على الجهاز نفسه بس، والدخول من برة عن طريق Nginx بـ HTTPS
const HOST = process.env.DASHBOARD_HOST || process.env.HOST || '127.0.0.1';

// دعم الـ Reverse Proxy (Nginx على نفس السيرفر). مش بنثق في X-Forwarded-For من أي حد تاني.
app.set('trust proxy', 'loopback');
app.disable('x-powered-by');

// ===== الأمان: ترويسات المتصفح =====
// CSP: الصفحة متقدرش تحمّل سكريبت أو تبعت بيانات لأي مكان غير السيرفر ده.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', req.secure ? `${CSP}; upgrade-insecure-requests` : CSP);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

// ===== الأمان: حد للطلبات من نفس الجهاز (ضد الإغراق والتخمين) =====
const API_RATE_WINDOW_MS = 60 * 1000;
const API_RATE_MAX = Number(process.env.API_RATE_LIMIT_PER_MIN || 1200);
const apiHits = new Map();
setInterval(() => { const now = Date.now(); for (const [k, v] of apiHits) if (now - v.start > API_RATE_WINDOW_MS) apiHits.delete(k); }, API_RATE_WINDOW_MS).unref();
app.use('/api', (req, res, next) => {
  const now = Date.now();
  let entry = apiHits.get(req.ip);
  if (!entry || now - entry.start > API_RATE_WINDOW_MS) {
    if (apiHits.size > 50000) apiHits.clear();
    entry = { start: now, count: 0, warned: false };
    apiHits.set(req.ip, entry);
  }
  if (++entry.count > API_RATE_MAX) {
    if (!entry.warned) { entry.warned = true; console.warn(`[Security] rate limit hit from ${req.ip} on ${req.method} ${req.path}`); }
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ success: false, error: 'طلبات كتير في وقت قصير. استنى دقيقة وجرب تاني.' });
  }
  next();
});

// معالجة JSON والطلبات (حجم صغير: مفيش طلب في الموقع محتاج أكتر من كده)
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
// JSON بايظ: رد واضح من غير تفاصيل داخلية
app.use((err, req, res, next) => {
  if (err && (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')) {
    return res.status(err.type === 'entity.too.large' ? 413 : 400).json({ success: false, error: 'الطلب ده مش مظبوط.' });
  }
  next(err);
});

// الواجهة (web/) بعد npm run build:web. ملفات assets اسمها بيتغير مع كل نسخة، فبتتخزن في المتصفح؛ index.html لأ.
const webDist = path.join(__dirname, 'web', 'dist');
app.use('/assets', express.static(path.join(webDist, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
app.use(express.static(webDist, { setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));
// روابط قديمة ممكن تكون محفوظة عند حد
app.get(/^\/v2(\/.*)?$/, (req, res) => res.redirect(302, `/${req.originalUrl.replace(/^\/v2\/*/, '')}`));
app.get('/manager-report.html', (req, res) => res.redirect(302, '/reports'));

// ===== AUTHENTICATION MIDDLEWARES =====

async function authenticateRequest(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    let token = null;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        error: 'يجب تسجيل الدخول أولاً للوصول إلى لوحة التحكم',
        code: 'UNAUTHORIZED'
      });
    }

    const user = await authService.getUserFromToken(token);
    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً',
        code: 'INVALID_TOKEN'
      });
    }

    req.user = user;
    req.token = token;
    next();
  } catch (err) {
    res.status(500).json({ success: false, error: 'خطأ في التحقق من المستخدم: ' + err.message });
  }
}

function requireBoardMember(req, res, next) {
  if (!req.user || !req.user.isBoardMember) {
    return res.status(403).json({
      success: false,
      error: 'هذا الإجراء مخصص فقط لأعضاء مجلس الإدارة',
      code: 'FORBIDDEN'
    });
  }
  next();
}

// لو اسم سيلز اتغير، بيظهر بالاسم الجديد في كل الشاشات حتى على الشاتات القديمة.
app.use('/api', (req, res, next) => {
  // بيانات حساسة: متتخزنش في المتصفح ولا في أي proxy
  res.setHeader('Cache-Control', 'no-store');
  const send = res.json.bind(res);
  res.json = body => {
    // أخطاء السيرفر (500): التفاصيل في الـ log بس، والمستخدم يشوف رسالة عامة
    if (res.statusCode >= 500 && body && typeof body === 'object' && body.error) {
      console.error(`[API] ${req.method} ${req.path} → ${res.statusCode}:`, body.error);
      body = { ...body, error: 'حصلت مشكلة في السيرفر. جرب تاني بعد شوية، ولو فضلت كلّم المسؤول التقني.' };
    }
    const named = reportService.withCurrentNames(body);
    if (!req.acceptsEncodings('gzip')) return send(named);
    // ردود الشهر بتوصل لـ 6 ميجا، والضغط بيقللها 5 مرات. مهم للموبايل.
    const text = JSON.stringify(named);
    if (text === undefined || text.length < 2048) return send(named);
    zlib.gzip(text, { level: 5 }, (err, packed) => {
      if (res.destroyed || res.headersSent) return;
      if (err) return send(named);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.vary('Accept-Encoding');
      res.end(packed);
    });
    return res;
  };
  next();
});

// ===== API ROUTES =====

// 1. فحص صحة الخادم
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// ===== 2. AUTH & USER MANAGEMENT ROUTES =====

// 2.1. تسجيل الدخول — بحد للمحاولات: 5 محاولات غلط لنفس الاسم أو 20 من نفس الجهاز في 15 دقيقة
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const loginFailures = new Map();
function loginBlocked(key, max) {
  const entry = loginFailures.get(key);
  if (!entry || Date.now() - entry.first > LOGIN_WINDOW_MS) { loginFailures.delete(key); return 0; }
  return entry.count >= max ? Math.ceil((entry.first + LOGIN_WINDOW_MS - Date.now()) / 60000) : 0;
}
function noteLoginFailure(key) {
  const entry = loginFailures.get(key);
  if (!entry || Date.now() - entry.first > LOGIN_WINDOW_MS) loginFailures.set(key, { first: Date.now(), count: 1 });
  else entry.count++;
}
setInterval(() => { for (const [k, v] of loginFailures) if (Date.now() - v.first > LOGIN_WINDOW_MS) loginFailures.delete(k); }, 10 * 60 * 1000).unref();
const loginAlerted = new Map();
function alertLoginAttack(key, req) {
  // تنبيه واحد كل 15 دقيقة لنفس الجهاز/الاسم
  const last = loginAlerted.get(key) || 0;
  if (Date.now() - last < LOGIN_WINDOW_MS) return;
  loginAlerted.set(key, Date.now());
  console.warn(`[Security] login blocked for ${key} (ip ${req.ip})`);
  sendAlertWebhook(`🔐 محاولات دخول غلط كتير على واتسي (${key.startsWith('ip:') ? `من الجهاز ${req.ip}` : `على اسم المستخدم ${key.slice(5)}`}). اتقفل الدخول 15 دقيقة. لو مش انت، غيّر كلمة السر.`);
}

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body || {};
  const ipKey = `ip:${req.ip}`;
  const userKey = `user:${String(username || '').trim().toLowerCase()}`;
  if (typeof username !== 'string' || typeof password !== 'string' || username.length > 100 || password.length > 200) {
    return res.status(400).json({ success: false, error: 'اكتب اسم المستخدم وكلمة السر.' });
  }
  const wait = loginBlocked(userKey, 5) || loginBlocked(ipKey, 20);
  if (wait) {
    alertLoginAttack(loginBlocked(userKey, 5) ? userKey : ipKey, req);
    return res.status(429).json({ success: false, error: `محاولات دخول غلط كتير. جرب تاني بعد ${wait} دقيقة.` });
  }
  try {
    const result = await authService.login(username, password);
    loginFailures.delete(userKey);
    console.log(`[Security] login ok: ${result.user.username} from ${req.ip}`);
    res.json({ success: true, ...result });
  } catch (err) {
    if (loginFailures.size > 50000) loginFailures.clear();
    noteLoginFailure(userKey);
    noteLoginFailure(ipKey);
    console.warn(`[Security] login failed: "${String(username).slice(0, 40)}" from ${req.ip}`);
    res.status(401).json({ success: false, error: 'اسم المستخدم أو كلمة السر غلط.' });
  }
});

// 2.2. التحقق من المستخدم الحالي (من التوكن)
app.get('/api/auth/me', authenticateRequest, (req, res) => {
  res.json({ success: true, user: req.user });
});

// 2.3. تسجيل الخروج
app.post('/api/auth/logout', authenticateRequest, async (req, res) => {
  try {
    await authService.logout(req.token);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2.3.1. الخروج من كل الأجهزة (لو حد شك إن حسابه اتسرق)
app.post('/api/auth/logout-all', authenticateRequest, async (req, res) => {
  try {
    const count = await authService.revokeUserSessions(req.user.id);
    closeSseFor(s => s.user && s.user.id === req.user.id);
    res.json({ success: true, count });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2.3.2. مجلس الإدارة يخرّج مستخدم من كل الأجهزة
app.delete('/api/users/:id/sessions', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    const count = await authService.revokeUserSessions(req.params.id);
    closeSseFor(s => s.user && s.user.id === Number(req.params.id));
    console.warn(`[Security] ${req.user.username} revoked all sessions of user #${req.params.id}`);
    res.json({ success: true, count });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2.4. جلب جميع المستخدمين (خاص بمجلس الإدارة فقط)
app.get('/api/users', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    const users = await authService.listUsers();
    res.json({ success: true, users });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2.5. إضافة مستخدم جديد (خاص بمجلس الإدارة فقط)
app.post('/api/users', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    const { username, password, name, role, allAccounts, allowedAccounts } = req.body;
    const user = await authService.createUser({
      username,
      password,
      name,
      role,
      allAccounts,
      allowedAccounts
    });
    res.json({ success: true, user });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 2.6. تعديل مستخدم (خاص بمجلس الإدارة فقط)
app.put('/api/users/:id', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    const { password, name, role, allAccounts, allowedAccounts } = req.body;
    const user = await authService.updateUser(req.params.id, {
      password,
      name,
      role,
      allAccounts,
      allowedAccounts
    }, req.user.id);
    res.json({ success: true, user });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// 2.7. حذف مستخدم (خاص بمجلس الإدارة فقط)
app.delete('/api/users/:id', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    const result = await authService.deleteUser(req.params.id, req.user.id);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// ===== 3. DASHBOARD & DATA ROUTES =====

// 3.1. جلب الحسابات المسجلة ومواعيد عمل كل موظف (مفلترة حسب صلاحيات المستخدم)
// تقرير المدير المفصّل: يوم بيوم لكل سيلز (مصدر صفحة الـ PDF وتبويب المواعيد)
app.get('/api/manager-report', authenticateRequest, async (req, res) => {
  try {
    const result = await reportService.buildManagerReport({
      period: req.query.period, accountId: req.query.accountId || null, allowedAccountIds: allowedAccountsFor(req)
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/accounts', authenticateRequest, async (req, res) => {
  try {
    const allAccounts = await reportService.loadAccounts();
    const accounts = authService.filterAccountsForUser(req.user, allAccounts);
    res.json({
      success: true,
      accounts,
      allAvailableAccounts: req.user.isBoardMember ? allAccounts : undefined
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.2. حفظ الحسابات ومواعيد العمل المخصصة (مجلس الإدارة فقط)
app.post('/api/accounts', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    const { accounts } = req.body;
    if (!Array.isArray(accounts)) {
      return res.status(400).json({ success: false, error: 'قائمة الحسابات غير صالحة' });
    }
    const result = await reportService.saveAccounts(accounts);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// إضافة سيلز أو تعديل واحد لوحده (الواجهة الجديدة)
const saveOneAccount = async (req, res) => {
  try {
    const { name, schedule } = req.body || {};
    res.json({ success: true, account: await reportService.saveAccount({ id: req.params.id || null, name, schedule }) });
  } catch (err) {
    if (!err.badInput) console.error('[Accounts] save failed:', err.message);
    res.status(err.badInput ? 400 : 500).json({ success: false, error: err.message });
  }
};
app.post('/api/accounts/add', authenticateRequest, requireBoardMember, saveOneAccount);
app.put('/api/accounts/:id', authenticateRequest, requireBoardMember, saveOneAccount);

// 3.3. جلب الإعدادات (الأرقام المستبعدة - مجلس الإدارة فقط)
app.get('/api/settings', authenticateRequest, requireBoardMember, (req, res) => {
  try {
    const settings = reportService.loadSettings();
    res.json({ success: true, settings });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.4. حفظ الإعدادات (الأرقام المستبعدة - مجلس الإدارة فقط)
app.post('/api/settings', authenticateRequest, requireBoardMember, (req, res) => {
  try {
    const phones = req.body?.excludedPhones;
    if (!Array.isArray(phones)) return res.status(400).json({ success: false, error: 'قايمة الأرقام مش صالحة.' });
    // بنغير الأرقام بس، وأي إعداد تاني في الملف بيفضل زي ما هو.
    const excludedPhones = [...new Set(phones.map(p => String(p || '').trim()).filter(Boolean))];
    const result = reportService.saveSettings({ ...reportService.loadSettings(), excludedPhones });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.5. جلب إحصائيات المبيعات الحية (مفلترة تلقائياً بحسابات المستخدم)
app.get('/api/stats', authenticateRequest, async (req, res) => {
  try {
    const { accountId, date, period } = req.query;
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    const stats = await reportService.getTodayStats(date || null, accountId || null, period || 'today', allowedAccounts);
    res.json({ success: true, stats });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.5.1. حركة الفترة للواجهة الجديدة (قراءة بس، من غير أي تحليل)
app.get('/api/activity', authenticateRequest, async (req, res) => {
  try {
    const accountId = req.query.accountId || null;
    const allowed = allowedAccountsFor(req);
    if (accountId && allowed && !allowed.includes(String(accountId))) {
      return res.status(403).json({ success: false, error: 'السيلز ده مش متاح لحسابك.' });
    }
    const activity = await reportService.getPeriodActivity({ period: req.query.period, accountId, allowedAccountIds: allowed });
    res.json({ success: true, ...activity });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.5.2. فويسات الفترة للواجهة الجديدة (قراءة بس)
app.get('/api/voices', authenticateRequest, async (req, res) => {
  try {
    const accountId = req.query.accountId || null;
    const allowed = allowedAccountsFor(req);
    if (accountId && allowed && !allowed.includes(String(accountId))) {
      return res.status(403).json({ success: false, error: 'السيلز ده مش متاح لحسابك.' });
    }
    const voices = await reportService.getPeriodVoices({ period: req.query.period, accountId, allowedAccountIds: allowed });
    res.json({ success: true, voices });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.6. جلب التقييم الشهري التاريخي
app.get('/api/monthly-scores', authenticateRequest, async (req, res) => {
  try {
    const { month, accountId } = req.query;
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    if (allowedAccounts && allowedAccounts.length === 0) {
      return res.json({ success: true, scores: [] });
    }
    if (accountId && allowedAccounts && !allowedAccounts.includes(String(accountId))) {
      return res.json({ success: true, scores: [] });
    }
    const cairoMonth = month || db.getLocalDateString().slice(0, 7);
    let scores = await reportService.getMonthlySalesScores(cairoMonth, accountId || null);
    if (allowedAccounts && !accountId) {
      scores = (scores || []).filter(s =>
        allowedAccounts.includes(String(s.accountId || s.account_id)) || allowedAccounts.includes(String(s.accountName || s.account_name))
      );
    }
    res.json({ success: true, scores });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.7. توليد واستخراج التقرير الشامل بواسطة Gemini
app.post('/api/generate-report', authenticateRequest, async (req, res) => {
  try {
    let { accountId, period, allowEmpty } = req.body;
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    if (allowedAccounts && Array.isArray(allowedAccounts)) {
      if (allowedAccounts.length === 0) {
        return res.status(403).json({ success: false, error: 'لم يتم تعيين أي خطوط مبيعات لحسابك بعد من قِبل مجلس الإدارة' });
      }
      if (accountId) {
        if (!allowedAccounts.includes(String(accountId))) {
          return res.status(403).json({ success: false, error: 'غير مصرح لك باستخراج تقارير لهذا الحساب' });
        }
      } else if (allowedAccounts.length === 1) {
        accountId = allowedAccounts[0];
      } else {
        // بدون accountId كان الطلب يرجع تقرير كل الخطوط (حتى غير المصرح بها) ويدفع تحليلًا كاملًا.
        return res.status(400).json({ success: false, error: 'اختر خط المبيعات المطلوب استخراج تقريره' });
      }
    }

    const report = await reportService.generateDailyReport({
      accountId: accountId || null,
      period: period || 'today',
      allowEmpty: Boolean(allowEmpty)
    });
    res.json(report);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.8. عرض الرسائل المسجلة في قاعدة البيانات (معاينة)
app.get('/api/messages-preview', authenticateRequest, async (req, res) => {
  try {
    const { accountId, period } = req.query;
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    const messages = await reportService.getTodayMessagesPreview(accountId || null, period || 'today', allowedAccounts);
    res.json({ success: true, messages });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.9. فحص اتصال Gemini API
app.get('/api/test-gemini', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    const result = await reportService.testGeminiConnection();
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/test-connection', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    const result = await reportService.testGeminiConnection();
    res.json(result.success ? { success: true } : { success: false, error: result.message });
  } catch (err) {
    console.error('[Connection] test failed:', err.message);
    res.status(500).json({ success: false, error: 'تعذر الفحص' });
  }
});

// 3.10. جلب قائمة محادثات واتساب الحية (Live WhatsApp Chats)
app.get('/api/chats', authenticateRequest, async (req, res) => {
  try {
    const { accountId, search, limit, offset } = req.query;
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    const chats = await reportService.getChatsList({
      accountId,
      search,
      limit,
      offset,
      allowedAccountIds: allowedAccounts
    });
    res.json({ success: true, chats });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.11. جلب عدادات المحادثات غير المقروءة الشاملة
app.get('/api/unread-counts', authenticateRequest, async (req, res) => {
  try {
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    const data = await reportService.getUnreadCounts(allowedAccounts);
    res.json({ success: true, ...data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.12. جلب رسائل وصوتيات محادثة معينة
app.get('/api/chat-messages', authenticateRequest, async (req, res) => {
  try {
    const { chatId, accountId, limit, beforeTimestamp, beforeId } = req.query;
    if (!chatId) return res.status(400).json({ success: false, error: 'chatId مطلوب' });
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    const result = await reportService.getChatMessages({
      chatId,
      accountId,
      limit,
      beforeTimestamp,
      beforeId,
      allowedAccountIds: allowedAccounts
    });
    const messages = Array.isArray(result) ? result : (result?.messages || []);
    const hasMore = Boolean(result.hasMore);
    res.json({ success: true, messages, hasMore });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.12.1. البحث عن شات طالب برقمه، وعرض الشات كله بالفويسات المفرغة وتقييمه
app.get('/api/chat-lookup', authenticateRequest, async (req, res) => {
  try {
    res.json(await reportService.findChatsByPhone({ query: req.query.phone, allowedAccountIds: allowedAccountsFor(req) }));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});
app.get('/api/full-chat', authenticateRequest, async (req, res) => {
  try {
    const { chatId, accountId } = req.query;
    const data = await reportService.getFullChat({ chatId, accountId, allowedAccountIds: allowedAccountsFor(req) });
    // كل ما حد يفتح شات: نطلب من البرنامج يراجعه من واتساب (لو متراجعش آخر 6 ساعات) عشان أي رسالة ناقصة تتسجل
    if (data.success && data.chat.accountId && req.query.sync !== '0') {
      const r = await db.requestChatSync({ accountId: data.chat.accountId, chatId, requestedBy: req.user.username, freshMinutes: 360 }).catch(() => null);
      if (r && (r.created || r.existing)) data.chat.sync = { status: 'pending' };
    }
    res.json(data);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});
app.post('/api/chat-sync', authenticateRequest, async (req, res) => {
  try {
    const { chatId, accountId } = req.body || {};
    if (!chatId || !accountId) return res.status(400).json({ success: false, error: 'chatId و accountId مطلوبين' });
    const allowed = allowedAccountsFor(req);
    if (Array.isArray(allowed) && !allowed.includes(accountId)) return res.status(403).json({ success: false, error: 'مش مسموح لك على الحساب ده' });
    res.json({ success: true, ...(await db.requestChatSync({ accountId, chatId, requestedBy: req.user.username })) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});
app.get('/api/chat-sync', authenticateRequest, async (req, res) => {
  try {
    const { chatId, accountId } = req.query;
    const allowed = allowedAccountsFor(req);
    if (Array.isArray(allowed) && !allowed.includes(accountId)) return res.status(403).json({ success: false, error: 'مش مسموح لك على الحساب ده' });
    res.json({ success: true, sync: await db.getChatSyncStatus({ accountId, chatId }) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.13. جلب بريف الطالب وملف العميل الدائم
app.get('/api/customer-brief', authenticateRequest, async (req, res) => {
  try {
    const { chatId } = req.query;
    if (!chatId) return res.status(400).json({ success: false, error: 'chatId مطلوب' });
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    if (allowedAccounts) {
      const visible = await reportService.getChatMessages({ chatId, limit: 1, allowedAccountIds: allowedAccounts });
      if (!visible.length) return res.status(403).json({ success: false, error: 'غير مصرح لك بهذه المحادثة' });
    }
    const profile = await reportService.getCustomerBrief(chatId);
    res.json({ success: true, profile });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.14. توليد أو تحديث بريف الطالب عبر الذكاء الاصطناعي
app.post('/api/customer-brief', authenticateRequest, async (req, res) => {
  try {
    const { chatId, accountId, force } = req.body;
    if (!chatId) return res.status(400).json({ success: false, error: 'chatId مطلوب' });
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    const result = await reportService.generateOrUpdateCustomerBrief({
      chatId, accountId, force: Boolean(force) && Boolean(req.user.isBoardMember), allowedAccountIds: allowedAccounts
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.15. تشغيل التحديث اليومي الشامل لملخصات العملاء (مجلس الإدارة فقط)
app.post('/api/daily-briefs-sync', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    const { date } = req.body;
    const result = await reportService.runDailyBriefsUpdate(date);
    res.json({ success: true, result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.15.1. لوحة QC: متوسط درجات كل سيلز وأكثر المخالفات تكرارًا وأضعف الشاتات (من تقييم كل شات)
app.get('/api/qc-summary', authenticateRequest, async (req, res) => {
  try {
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    const summary = await reportService.getQcSummary({ days: req.query.days, allowedAccountIds: allowedAccounts });
    res.json({ success: true, summary });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.15.0. بطاقات التقرير: تقييم كل شات نشط في الفترة
function allowedAccountsFor(req) {
  return req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
}

app.get('/api/alerts', authenticateRequest, async (req, res) => {
  try {
    res.json({ success: true, alerts: await db.getManagerAlerts({ accountIds: allowedAccountsFor(req), limit: req.query.limit }) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// "التقييم ده غلط": يطلع من المتوسط ويتقيّم تاني حالًا بملاحظة المدير
app.post('/api/qc-dispute', authenticateRequest, async (req, res) => {
  try {
    const { chatId, accountId, note = '' } = req.body || {};
    if (!chatId || !accountId) return res.status(400).json({ success: false, error: 'chatId و accountId مطلوبين' });
    const allowed = allowedAccountsFor(req);
    if (Array.isArray(allowed) && !allowed.includes(accountId)) return res.status(403).json({ success: false, error: 'مش مسموح لك على الحساب ده' });
    const result = await db.disputeChatQc({ chatId, accountId, note, userName: req.user.name || req.user.username || '' });
    if (!result) return res.status(404).json({ success: false, error: 'الشات ده ملهوش تقييم' });
    reportService.generateOrUpdateCustomerBrief({ chatId, accountId, force: true })
      .catch(err => console.warn('[QcDispute] re-evaluation failed:', err.message));
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/qc-feedback', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    res.json({ success: true, ...(await db.getQcFeedbackStats(req.query.days)) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/qc-chats', authenticateRequest, async (req, res) => {
  try {
    const options = { days: req.query.days, accountId: req.query.accountId || null, allowedAccountIds: allowedAccountsFor(req) };
    const [chats, pending] = await Promise.all([reportService.getQcChats(options), reportService.countPendingQc(options)]);
    // أول ما حد يفتح التقرير: نقيّم الشاتات المتغيرة في الخلفية (مرة واحدة في نفس الوقت).
    if (pending > 0 && req.query.refresh !== '0') reportService.refreshQcForPeriod({ days: req.query.days });
    res.json({ success: true, chats, pending });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.15.0.1. تصدير كل الرسايل والفويسات، أو تقييمات الشاتات، كملف CSV يفتح في Excel
app.get('/api/export/:kind', authenticateRequest, async (req, res) => {
  const kind = req.params.kind;
  if (!['messages', 'qc'].includes(kind)) return res.status(404).json({ success: false, error: 'نوع تصدير غير معروف' });
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="whatsi-${kind}-${stamp}.csv"`);
  try {
    const options = { days: req.query.days ? Number(req.query.days) : (kind === 'qc' ? 3650 : null), accountId: req.query.accountId || null, allowedAccountIds: allowedAccountsFor(req) };
    if (kind === 'messages') await reportService.exportMessagesCsv(chunk => res.write(chunk), options);
    else await reportService.exportQcCsv(chunk => res.write(chunk), options);
    res.end();
  } catch (err) {
    console.error('[Export] failed:', err.message);
    if (!res.headersSent) res.status(500).json({ success: false, error: err.message });
    else res.destroy(); // الملف ناقص، فالتحميل لازم يفشل بدل ما يبان كامل
  }
});

// 3.15.0.2. تقييم كل الشاتات القديمة اللي اتسحبت (أعضاء مجلس الإدارة فقط)
app.post('/api/qc-backfill', authenticateRequest, (req, res) => {
  if (!req.user.isBoardMember) return res.status(403).json({ success: false, error: 'متاح لأعضاء مجلس الإدارة فقط' });
  res.json({ success: true, state: reportService.startQcBackfill({ days: Number(req.body?.days) || 365 }) });
});
app.get('/api/qc-backfill', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    res.json({ success: true, state: reportService.getQcBackfillState(), pending: await reportService.countPendingQc({ days: 365 }) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.15.1.1. أسئلة الطلاب اللي ملهاش إجابة (أو إجابتها مش في الـ Playbook)
app.get('/api/unanswered-questions', authenticateRequest, async (req, res) => {
  try {
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    const questions = await reportService.getUnansweredQuestions({
      days: req.query.days, allowedAccountIds: allowedAccounts, onlyMissingFromPlaybook: req.query.missing === '1'
    });
    res.json({ success: true, questions });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3.15.2. حالة موديلات Gemini (متاح / في فترة راحة) للمراقبة
// إعادة تفريغ الفويسات اللي فشلت (فويس معين أو كل اللي فشل في آخر 30 يوم)
app.post('/api/audio/retry', authenticateRequest, async (req, res) => {
  try {
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    const ids = Array.isArray(req.body.audioIds) ? req.body.audioIds.filter(id => /^\d+$/.test(String(id))) : null;
    if (!ids && !req.user.isBoardMember) return res.status(403).json({ success: false, error: 'إعادة كل الفويسات لمجلس الإدارة بس' });
    const count = await db.retryFailedAudio({ audioIds: ids, accountIds: allowedAccounts });
    res.json({ success: true, count });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// تشغيل الفويس نفسه من الموقع
app.get('/api/audio/:id/file', authenticateRequest, async (req, res) => {
  try {
    if (!/^\d+$/.test(req.params.id)) return res.status(400).end();
    const row = await db.getAudioFile(req.params.id);
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    if (!row || (allowedAccounts && !allowedAccounts.includes(row.account_id)) || db.isExcludedChat(row.chat_id, row.customer_phone)) {
      return res.status(404).json({ success: false, error: 'الفويس مش موجود' });
    }
    if (!row.file_path || !fs.existsSync(row.file_path)) return res.status(404).json({ success: false, error: 'ملف الفويس مش محفوظ على السيرفر' });
    res.setHeader('Content-Type', 'audio/ogg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    fs.createReadStream(row.file_path).pipe(res);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// حالة اتصال واتساب لكل سيلز (آخر مرة البرنامج كان شغال ومتصل)
app.get('/api/capture-status', authenticateRequest, async (req, res) => {
  try {
    const allowedAccounts = req.user.isBoardMember || req.user.allAccounts ? null : req.user.allowedAccounts;
    const list = (await getCaptureStatus()).filter(a => !allowedAccounts || allowedAccounts.includes(a.accountId));
    res.json({ success: true, accounts: list });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// تكلفة Gemini (مسجلة لكل طلب) مقسمة حسب نوع الشغل والموديل
app.get('/api/cost', authenticateRequest, requireBoardMember, async (req, res) => {
  try {
    res.json({ success: true, ...(await db.getGeminiCostSummary(Number(req.query.days) || 30)) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/model-status', authenticateRequest, requireBoardMember, (req, res) => {
  res.json({ success: true, models: reportService.getModelStatus() });
});

// 3.16. قناة البث اللحظي للرسائل الجديدة عبر Server-Sent Events (SSE)
const sseClients = new Set();
const SSE_MAX_PER_USER = 10;
const SSE_MAX_TOTAL = 300;
function closeSseFor(match) {
  for (const client of sseClients) {
    if (!match(client)) continue;
    sseClients.delete(client);
    try { client.end(); } catch (_) {}
  }
}
// كل دقيقة: أي بث جلسته اتقفلت أو صلاحياته اتغيرت بيتقفل (المتصفح هيعيد الاتصال بالصلاحيات الجديدة)
setInterval(async () => {
  for (const client of [...sseClients]) {
    try {
      const fresh = await authService.getUserFromToken(client.sessionToken);
      const access = u => u && JSON.stringify([u.id, u.isBoardMember, u.allAccounts, [...(u.allowedAccounts || [])].sort()]);
      if (!fresh || access(fresh) !== access(client.user)) closeSseFor(c => c === client);
    } catch (_) { /* الداتابيز وقعت لحظة: نسيبه للدورة الجاية */ }
  }
}, 60 * 1000).unref();

// تذكرة البث: بتتطلب بالتوكن في الهيدر، وصالحة دقيقة واحدة ولمرة واحدة (بدل التوكن في الرابط)
const sseTickets = new Map();
app.post('/api/live-stream/ticket', authenticateRequest, (req, res) => {
  const ticket = require('crypto').randomBytes(24).toString('hex');
  sseTickets.set(ticket, { token: req.token, expiresAt: Date.now() + 60000 });
  for (const [k, v] of sseTickets) if (v.expiresAt < Date.now()) sseTickets.delete(k);
  res.json({ success: true, ticket });
});

app.get('/api/live-stream', async (req, res) => {
  const entry = req.query.ticket ? sseTickets.get(String(req.query.ticket)) : null;
  if (entry) sseTickets.delete(String(req.query.ticket));
  const token = entry && entry.expiresAt >= Date.now() ? entry.token
    : (req.headers.authorization ? req.headers.authorization.slice(7) : null);
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized SSE connection' });
  }
  const user = await authService.getUserFromToken(token);
  if (!user) {
    return res.status(401).json({ error: 'Invalid or expired SSE token' });
  }
  const mine = [...sseClients].filter(c => c.user && c.user.id === user.id);
  if (sseClients.size >= SSE_MAX_TOTAL) return res.status(503).json({ error: 'busy' });
  if (mine.length >= SSE_MAX_PER_USER) closeSseFor(c => c === mine[0]); // أقدم تاب بيتقفل

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // إيقاف الـ buffering في Nginx
  res.flushHeaders();

  res.user = user;
  res.sessionToken = token;
  res.write(`data: ${JSON.stringify({ type: 'connected', time: new Date().toISOString() })}\n\n`);
  sseClients.add(res);

  req.on('close', () => {
    sseClients.delete(res);
  });
});

// خدمة بث التحديثات اللحظية
let lastKnownMsgId = 0;
let lastKnownAudioId = 0;
let lastKnownSeenTime = new Date().toISOString();

async function startRealtimeLiveTracker() {
  try {
    const initial = await reportService.getLatestMessageIds();
    lastKnownMsgId = initial.lastMsgId;
    lastKnownAudioId = initial.lastAudioId;
  } catch (e) {
    console.error('[LiveStream] Tracker init error:', e.message);
  }

  setInterval(async () => {
    if (sseClients.size === 0) return;
    try {
      const { items, maxMsgId, maxAudioId } = await reportService.getNewMessagesSince(lastKnownMsgId, lastKnownAudioId);
      lastKnownMsgId = maxMsgId;
      lastKnownAudioId = maxAudioId;

      if (items.length > 0) {
        for (const client of sseClients) {
          try {
            let clientItems = items;
            if (!client.user?.isBoardMember && !client.user?.allAccounts) {
              const allowed = new Set(client.user?.allowedAccounts || []);
              clientItems = items.filter(ev => allowed.has(String(ev.accountId)) || allowed.has(String(ev.accountName)));
            }
            if (clientItems.length > 0) {
              client.write(`data: ${JSON.stringify({ type: 'new_events', events: clientItems })}\n\n`);
            }
          } catch (e) {
            sseClients.delete(client);
          }
        }
      }

      // التحقق من تحديثات قراءة السيلز للمحادثات (Seen Events)
      const seenUpdates = await reportService.getRecentSalesSeenUpdates(lastKnownSeenTime);
      if (seenUpdates && seenUpdates.length > 0) {
        lastKnownSeenTime = seenUpdates[seenUpdates.length - 1].seenAt;
        for (const client of sseClients) {
          try {
            let clientUpdates = seenUpdates;
            if (!client.user?.isBoardMember && !client.user?.allAccounts) {
              const allowed = new Set(client.user?.allowedAccounts || []);
              clientUpdates = seenUpdates.filter(u => allowed.has(String(u.accountId)));
            }
            if (clientUpdates.length > 0) {
              client.write(`data: ${JSON.stringify({ type: 'batch_unread_updated', updates: clientUpdates })}\n\n`);
            }
          } catch (e) {
            sseClients.delete(client);
          }
        }
      }
    } catch (err) {
      // quiet poll handler
    }
  }, 1500);
}

// تشغيل التحديث التلقائي اليومي لملخصات الطلاب في نهاية كل يوم
let lastBriefRunDate = '';
// ─── تنبيه فصل واتساب: لو حساب ملهوش نبضة اتصال من 15 دقيقة جوه مواعيد شغله ─────────
const CAPTURE_STALE_MIN = 15;
async function getCaptureStatus() {
  const accounts = await reportService.loadAccounts().catch(() => []);
  const rows = await db.getPrisma().$queryRaw`SELECT account_id, MAX(bucket_at) AS last_at FROM account_uptime GROUP BY account_id`.catch(() => []);
  const lastById = new Map(rows.map(r => [r.account_id, new Date(r.last_at).getTime()]));
  const schedules = reportService.getAccountScheduleMapSync();
  const now = Date.now();
  return (accounts || []).filter(a => a && a.id).map(a => {
    const inShift = reportService.isInShift(schedules.get(a.id), now);
    // آخر نبضة = بداية خانة الـ 5 دقايق، فبنزود 5 دقايق
    const lastAt = lastById.get(a.id) || null;
    const minutesAgo = lastAt ? Math.max(0, Math.round((now - lastAt) / 60000) - 5) : null;
    const connected = minutesAgo !== null && minutesAgo < CAPTURE_STALE_MIN;
    return { accountId: a.id, accountName: a.name, connected, inShift, lastAt: lastAt ? new Date(lastAt + 5 * 60000).toISOString() : null, minutesAgo, alert: inShift && !connected };
  });
}

let captureAlertState = new Map();
async function checkCaptureAlerts() {
  const list = await getCaptureStatus();
  for (const a of list) {
    const was = captureAlertState.get(a.accountId) || false;
    if (a.alert && !was) {
      console.warn(`[CaptureAlert] ⚠️ واتساب ${a.accountName} مش متصل${a.minutesAgo !== null ? ` من ${a.minutesAgo} دقيقة` : ' (مفيش أي تسجيل اتصال)'}`);
      await sendAlertWebhook(`⚠️ واتساب ${a.accountName} مش متصل في Whatsi${a.minutesAgo !== null ? ` من ${a.minutesAgo} دقيقة` : ''}. افتح البرنامج على السيرفر وتأكد إن واتساب شغال.`);
    } else if (!a.alert && was && a.connected) {
      await sendAlertWebhook(`✅ واتساب ${a.accountName} رجع اتصل في Whatsi.`);
    }
    captureAlertState.set(a.accountId, a.alert);
  }
}
// اختياري: ALERT_WEBHOOK_URL (Slack/Discord/Google Chat أو أي webhook بياخد JSON فيه text)
async function sendAlertWebhook(text) {
  const url = process.env.ALERT_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, content: text }) });
  } catch (err) {
    console.warn('[CaptureAlert] webhook failed:', err.message);
  }
}
function startCaptureAlerts() {
  setInterval(() => { checkCaptureAlerts().catch(err => console.warn('[CaptureAlert]', err.message)); }, 5 * 60 * 1000).unref();
  setInterval(() => { runManagerAlerts().catch(err => console.warn('[Alerts]', err.message)); }, 60 * 1000).unref();
}

// ─── تنبيهات المدير الفورية ──────────────────────────────────────────────────────
// 1) طالب قال هيدفع وآخر رسالة منه ومحدش رد من DEAL_WAIT_MIN دقيقة (جوه مواعيد السيلز).
// 2) التنبيهات اللي اتسجلت (سعر غلط، فلوس برة الشركة، السيلز مسح رسالة) بتتبعت على الموقع والـ webhook.
const DEAL_WAIT_MIN = Number(process.env.DEAL_WAIT_ALERT_MINUTES || 20);
let alertsRunning = false;
async function runManagerAlerts() {
  if (alertsRunning) return;
  alertsRunning = true;
  try {
    const schedules = reportService.getAccountScheduleMapSync();
    const waiting = await db.getCommittedWaitingChats(DEAL_WAIT_MIN);
    for (const w of waiting) {
      if (!reportService.isInShift(schedules.get(w.account_id))) continue;
      const mins = Math.round((Date.now() - new Date(w.last_at).getTime()) / 60000);
      const student = db.realCustomerName(w.customer_name, w.chat_id) || db.formatPhoneNumber(w.customer_phone) || 'طالب';
      await db.createManagerAlert({
        kind: 'deal_waiting', accountId: w.account_id, accountName: w.account_name || '', chatId: w.chat_id,
        dedupeKey: `deal_waiting:${w.account_id}:${w.chat_id}:${new Date(w.last_at).toISOString()}`,
        title: `💰 ${student} جاهز يدفع ومستني رد من ${w.account_name || 'السيلز'} من ${mins} دقيقة`,
        detail: w.evidence ? `الطالب قال: «${String(w.evidence).slice(0, 300)}»` : ''
      });
    }
    const fresh = await db.takeUnsentAlerts();
    for (const a of fresh) {
      await sendAlertWebhook(`${a.title}${a.detail ? `\n${a.detail}` : ''}`);
      for (const client of sseClients) {
        try {
          const u = client.user || {};
          if (!u.isBoardMember && !u.allAccounts && !(u.allowedAccounts || []).includes(a.account_id)) continue;
          client.write(`data: ${JSON.stringify({ type: 'manager_alert', alert: a })}\n\n`);
        } catch (_) { sseClients.delete(client); }
      }
    }
  } finally {
    alertsRunning = false;
  }
}

function scheduleDailyBriefsRunner() {
  setInterval(async () => {
    try {
      const nowCairo = new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Cairo' }));
      const hours = nowCairo.getHours();
      const minutes = nowCairo.getMinutes();
      const todayStr = `${nowCairo.getFullYear()}-${String(nowCairo.getMonth() + 1).padStart(2, '0')}-${String(nowCairo.getDate()).padStart(2, '0')}`;

      if (hours === 23 && minutes >= 50 && lastBriefRunDate !== todayStr) {
        lastBriefRunDate = todayStr;
        console.log(`[Scheduler] تشغيل التحديث التلقائي اليومي لبريفات الطلاب: ${todayStr}`);
        await reportService.runDailyBriefsUpdate(todayStr);
      }
    } catch (e) {
      console.error('[Scheduler] خطأ في مجدول بريفات الطلاب:', e.message);
    }
  }, 10 * 60 * 1000);

  // تقييم QC مستمر لكل شات هدأ (كل QC_SWEEP_MINUTES دقيقة، 0 = إيقاف). شات بدون جديد لا يكلّف شيئًا.
  const sweepMinutes = Number(process.env.QC_SWEEP_MINUTES ?? 15);
  if (sweepMinutes > 0) {
    setInterval(() => {
      reportService.runChatQcSweep().catch(err => console.error('[ChatQC] خطأ في دورة التقييم:', err.message));
    }, sweepMinutes * 60 * 1000);
  }
}

app.use('/api', (req, res) => res.status(404).json({ success: false, error: 'الطلب ده مش موجود.' }));

// كل شاشات الواجهة بتتفتح من نفس الصفحة
app.use((req, res) => {
  const indexHtml = path.join(webDist, 'index.html');
  if (fs.existsSync(indexHtml)) {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml);
  } else {
    console.error('[Dashboard] web/dist مش موجود. شغّل: npm run build:web');
    res.status(503).send('الواجهة لسه متجهزتش على السيرفر. بلّغ المسؤول التقني.');
  }
});

// بدء تشغيل الخادم
reportService.initialize().then(async () => {
  await authService.upgradePlaintextPasswords().catch(err => console.error('[Auth] password upgrade failed:', err.message));
  startRealtimeLiveTracker();
  scheduleDailyBriefsRunner();
  startCaptureAlerts();
  app.listen(PORT, HOST, () => {
    console.log(`====================================================`);
    console.log(`🚀 [Whatsi Dashboard] Web Server running at:`);
    console.log(`   http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
    console.log(`   Retention Days: ${reportService.DATA_RETENTION_DAYS} days`);
    console.log(`   Auth & Role System: Active (Board Member & Sales Manager QC)`);
    console.log(`   Realtime SSE Stream: /api/live-stream active`);
    console.log(`====================================================`);
  });
}).catch(err => {
  console.error('❌ Failed to initialize database / report service:', err);
  process.exit(1);
});
