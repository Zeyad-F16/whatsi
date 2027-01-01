/** PostgreSQL data access for whatsi Z-ray — powered by Prisma Client. */
const { PrismaClient, Prisma } = require('@prisma/client');
const crypto = require('crypto');
const { formatCairoTime, getCairoDateString, getCairoDateRange } = require('./timezone');

let prisma;
const DATA_RETENTION_DAYS = Math.max(1, Number(process.env.DATA_RETENTION_DAYS || 36500));
const DATA_RETENTION_MS = DATA_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const RETENTION_INTERVAL = `${DATA_RETENTION_DAYS} days`;
const RETENTION_SQL_INTERVAL = Prisma.raw(`INTERVAL '${DATA_RETENTION_DAYS} days'`);
const RETENTION_PLUS_1_SQL = Prisma.raw(`INTERVAL '${DATA_RETENTION_DAYS + 1} days'`);
// "آخر 7 أيام" = 7 أيام فعلًا (أو أقل لو مدة الاحتفاظ أقصر)، وليست كل مدة الاحتفاظ.
const LAST7_MS = Math.min(7, DATA_RETENTION_DAYS) * 24 * 60 * 60 * 1000;
const { PLAYBOOK_VERSION } = require('./sales-playbook');
let audioTimestampCutoff = new Date(Date.now() - 5 * 60 * 1000);

function setAudioTimestampCutoff(timestampSeconds) {
  const timestamp = Number(timestampSeconds) * 1000;
  if (Number.isFinite(timestamp)) audioTimestampCutoff = new Date(timestamp);
}

function isWithinRetention(timestamp) {
  if (DATA_RETENTION_DAYS >= 36500) return true;
  const time = timestamp instanceof Date ? timestamp.getTime() : Date.parse(timestamp);
  return Number.isFinite(time) && time >= Date.now() - DATA_RETENTION_MS;
}

function getPrisma() {
  if (!prisma) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL غير مضبوط في ملف .env');
    prisma = new PrismaClient({
      datasources: { db: { url: connectionString } },
      log: []
    });
  }
  return prisma;
}

/** للتوافق مع الكود القديم في report-service الذي يستدعي db.getPool() مباشرةً */
function getPool() {
  // إرجاع كائن وهمي يحاكي pool.query عبر Prisma.$queryRaw
  const p = getPrisma();
  return {
    query: async (sql, values = []) => {
      const tagged = buildTaggedQuery(sql, values);
      const rows = await p.$queryRaw(tagged);
      return { rows, rowCount: Array.isArray(rows) ? rows.length : 0 };
    }
  };
}

/** تحويل استعلام pg نمط $1,$2 إلى Prisma.sql tagged template */
function buildTaggedQuery(sql, values = []) {
  if (!values || values.length === 0) {
    return Prisma.sql([sql]);
  }
  // تقسيم SQL على placeholder وبناء tagged template ديناميكياً
  const parts = sql.split(/\$\d+/);
  const fragments = [Prisma.sql([parts[0]])];
  for (let i = 0; i < values.length; i++) {
    fragments.push(Prisma.sql`${values[i]}`);
    if (parts[i + 1] !== undefined) fragments.push(Prisma.sql([parts[i + 1]]));
  }
  return Prisma.join(fragments, '');
}

async function initialize() {
  const p = getPrisma();
  await p.$queryRaw(Prisma.sql`SELECT 1`);

  // التحقق من وجود الجداول الأساسية المنشأة بواسطة Prisma migrate
  const tableCheck = await p.$queryRaw(Prisma.sql`
    SELECT
      to_regclass('public.messages')::text AS messages,
      to_regclass('public.audio_messages')::text AS audio_messages,
      to_regclass('public.audio_job_outbox')::text AS audio_job_outbox,
      to_regclass('public.daily_report_revisions')::text AS report_revisions,
      to_regclass('public.daily_report_cache')::text AS report_cache,
      to_regclass('public.gemini_usage')::text AS gemini_usage,
      to_regclass('public.customer_contact_history')::text AS contact_history,
      to_regclass('public.sales_daily_scores')::text AS sales_daily_scores,
      to_regclass('public.users')::text AS users
  `);
  const tc = tableCheck[0];
  if (!tc.messages || !tc.audio_messages || !tc.audio_job_outbox ||
      !tc.report_revisions || !tc.report_cache || !tc.gemini_usage ||
      !tc.contact_history || !tc.sales_daily_scores || !tc.users) {
    throw new Error('مخطط PostgreSQL غير مطبق. نفّذ الأمر npm run db:migrate قبل تشغيل التطبيق.');
  }

  // إنشاء الجداول الإضافية غير المُدارة بـ Prisma migrate
  await p.$executeRaw(Prisma.sql`
    CREATE TABLE IF NOT EXISTS sales_chat_seen (
      account_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      unread_count INT NOT NULL DEFAULT 0,
      PRIMARY KEY (account_id, chat_id)
    )
  `);
  await p.$executeRaw(Prisma.sql`
    CREATE TABLE IF NOT EXISTS customer_profiles (
      chat_id TEXT NOT NULL PRIMARY KEY,
      customer_phone TEXT,
      customer_name TEXT,
      first_account_name TEXT,
      last_account_name TEXT,
      first_contact_at TIMESTAMPTZ DEFAULT NOW(),
      last_contact_at TIMESTAMPTZ DEFAULT NOW(),
      brief TEXT DEFAULT '',
      status TEXT DEFAULT 'active',
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  // الفويس اللي فشل تفريغه بيحتفظ ببيانات التحميل عشان المدير يقدر يعيده من الموقع
  await p.$executeRaw(Prisma.sql`ALTER TABLE audio_job_outbox ADD COLUMN IF NOT EXISTS failed_payload JSONB`);
  // كل 5 دقايق كان فيها البرنامج شغال وواتساب متصل لكل حساب (عشان الغياب ميتحسبش لو البرنامج كان مقفول)
  await p.$executeRaw(Prisma.sql`
    CREATE TABLE IF NOT EXISTS account_uptime (
      account_id TEXT NOT NULL,
      bucket_at TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (account_id, bucket_at)
    )
  `);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_customer_profiles_phone ON customer_profiles (customer_phone)`);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_customer_profiles_updated_at ON customer_profiles (updated_at)`);
  // أعمدة تقييم QC لكل شات (نظام المنحة الممولة بالكامل)
  await p.$executeRaw(Prisma.sql`
    ALTER TABLE customer_profiles
      ADD COLUMN IF NOT EXISTS account_id TEXT,
      ADD COLUMN IF NOT EXISTS qc_score INT,
      ADD COLUMN IF NOT EXISTS qc_payload JSONB,
      ADD COLUMN IF NOT EXISTS qc_evaluated_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS qc_source_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS playbook_version VARCHAR(40)
  `);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_customer_profiles_qc ON customer_profiles (qc_evaluated_at DESC)`);
  // تقييم كل شات لكل سيلز لوحده: الطالب اللي كلم اتنين سيلز ليه تقييم منفصل مع كل واحد
  await p.$executeRaw(Prisma.sql`
    CREATE TABLE IF NOT EXISTS chat_qc (
      account_id TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      account_name TEXT,
      qc_score INT,
      qc_payload JSONB,
      qc_evaluated_at TIMESTAMPTZ,
      qc_source_at TIMESTAMPTZ,
      playbook_version VARCHAR(40),
      PRIMARY KEY (account_id, chat_id)
    )
  `);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_chat_qc_evaluated ON chat_qc (qc_evaluated_at DESC)`);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_chat_qc_chat ON chat_qc (chat_id)`);
  // "التقييم ده غلط": التقييم بيطلع من المتوسط لحد ما يتقيّم تاني بملاحظة المدير
  await p.$executeRaw(Prisma.sql`ALTER TABLE chat_qc ADD COLUMN IF NOT EXISTS disputed_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS dispute_note TEXT, ADD COLUMN IF NOT EXISTS disputed_by TEXT`);
  await p.$executeRaw(Prisma.sql`
    CREATE TABLE IF NOT EXISTS qc_feedback (
      id BIGSERIAL PRIMARY KEY,
      account_id TEXT NOT NULL, chat_id TEXT NOT NULL,
      user_name TEXT, note TEXT,
      old_score INT, new_score INT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), resolved_at TIMESTAMPTZ
    )
  `);
  // الرسايل اللي اتمسحت أو اتعدلت بعد ما اتبعتت (النص الأصلي بيفضل متسجل في messages)
  await p.$executeRaw(Prisma.sql`
    CREATE TABLE IF NOT EXISTS message_changes (
      id BIGSERIAL PRIMARY KEY,
      account_id TEXT NOT NULL, chat_id TEXT, message_id TEXT NOT NULL,
      kind TEXT NOT NULL, sender TEXT,
      old_text TEXT, new_text TEXT,
      changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_message_changes_chat ON message_changes (chat_id, changed_at)`);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_message_changes_msg ON message_changes (account_id, message_id)`);
  // تنبيهات المدير الفورية (بتتبعت مرة واحدة بفضل dedupe_key)
  await p.$executeRaw(Prisma.sql`
    CREATE TABLE IF NOT EXISTS manager_alerts (
      id BIGSERIAL PRIMARY KEY,
      kind TEXT NOT NULL, account_id TEXT, account_name TEXT, chat_id TEXT,
      dedupe_key TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL, detail TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), sent_at TIMESTAMPTZ
    )
  `);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_manager_alerts_created ON manager_alerts (created_at DESC)`);
  // طلبات سحب شات كامل من واتساب (الموقع بيطلب، والبرنامج اللي فاتح الواتساب بينفذ)
  await p.$executeRaw(Prisma.sql`
    CREATE TABLE IF NOT EXISTS chat_sync_requests (
      id BIGSERIAL PRIMARY KEY,
      account_id TEXT NOT NULL, chat_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      result JSONB, requested_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), started_at TIMESTAMPTZ, done_at TIMESTAMPTZ
    )
  `);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_chat_sync_chat ON chat_sync_requests (account_id, chat_id, created_at DESC)`);
  // أول مرة: ننقل التقييمات القديمة (كانت متسجلة على آخر سيلز رد)
  await p.$executeRaw(Prisma.sql`
    INSERT INTO chat_qc (account_id, chat_id, account_name, qc_score, qc_payload, qc_evaluated_at, qc_source_at, playbook_version)
    SELECT account_id, chat_id, last_account_name, qc_score, qc_payload, qc_evaluated_at, qc_source_at, playbook_version
    FROM customer_profiles
    WHERE qc_payload IS NOT NULL AND account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM chat_qc LIMIT 1)
    ON CONFLICT DO NOTHING
  `);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_audio_timestamp ON audio_messages (timestamp)`);

  // Indexes لتسريع استعلامات حساب الـ unread_count الفعلي
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_messages_chat_sender_time ON messages (chat_id, sender, timestamp DESC)`);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_audio_chat_sender_time ON audio_messages (chat_id, sender, timestamp DESC)`);
  await p.$executeRaw(Prisma.sql`CREATE INDEX IF NOT EXISTS idx_sales_chat_seen_chat ON sales_chat_seen (chat_id, seen_at DESC)`);

  await backfillCustomerContactHistory();
  console.log('[Database] PostgreSQL connected via Prisma; schema is ready.');
}

const ALL_ACCOUNTS_KEY = '__all__';
// إصدار المرجع يُخزَّن مع كل تقرير للتوثيق فقط؛ التقارير القديمة لا يُعاد توليدها تلقائيًا.
const REPORT_PROMPT_VERSION = `daily-report-v15-${PLAYBOOK_VERSION}`;

function normalizeReportPeriod(period) {
  return ['last48h', 'last7days'].includes(period) ? period : 'today';
}

function reportRevisionKey(accountId, period) {
  return `${accountId || ALL_ACCOUNTS_KEY}::${normalizeReportPeriod(period)}`;
}

/** تحديث أرقام إصدارات تقارير اليوم داخل transaction */
async function bumpDailyReportRevision(tx, accountId, date) {
  const revisions = new Set([
    [reportRevisionKey(accountId, 'today'), date],
    [reportRevisionKey(null, 'today'), date],
    [reportRevisionKey(accountId, 'last48h'), getLocalDateString()],
    [reportRevisionKey(null, 'last48h'), getLocalDateString()],
    [reportRevisionKey(accountId, 'last7days'), getLocalDateString()],
    [reportRevisionKey(null, 'last7days'), getLocalDateString()]
  ].map(([key, revisionDate]) => `${key}\u0000${revisionDate}`));

  for (const revision of revisions) {
    const [key, revisionDate] = revision.split('\u0000');
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO daily_report_revisions (account_key, report_date, version, updated_at)
      VALUES (${key}, ${revisionDate}, 1, NOW())
      ON CONFLICT (account_key, report_date)
      DO UPDATE SET version = daily_report_revisions.version + 1, updated_at = NOW()
    `);
  }
}

async function getDailyReportRevision(accountId, date, period = 'today') {
  const key = reportRevisionKey(accountId, period);
  const globalKey = reportRevisionKey(null, period);
  const p = getPrisma();
  const result = await p.$queryRaw(Prisma.sql`
    SELECT
      COALESCE((SELECT version FROM daily_report_revisions WHERE account_key = ${key} AND report_date = ${date}), 0) AS scoped,
      COALESCE((SELECT version FROM daily_report_revisions WHERE account_key = ${globalKey} AND report_date = ${date}), 0) AS global
  `);
  return `${result[0].scoped}:${result[0].global}`;
}

async function getCachedDailyReport(accountId, date, sourceVersion, period = 'today', allowSourceChanges = false, allowPromptChanges = false) {
  const p = getPrisma();
  const isRolling = ['last48h', 'last7days'].includes(normalizeReportPeriod(period));
  const key = reportRevisionKey(accountId, period);

  const sourceFilter = !allowSourceChanges ? Prisma.sql`AND source_version = ${sourceVersion}` : Prisma.sql``;
  const promptFilter = !allowPromptChanges ? Prisma.sql`AND prompt_version = ${REPORT_PROMPT_VERSION}` : Prisma.sql``;
  const rollingFilter = isRolling
    ? Prisma.sql`AND NULLIF(payload->>'cacheValidUntil','') IS NOT NULL AND (payload->>'cacheValidUntil')::timestamptz > NOW()`
    : Prisma.sql``;
  const retentionFilter = DATA_RETENTION_DAYS >= 36500
    ? Prisma.sql``
    : Prisma.sql`AND generated_at >= NOW() - ${RETENTION_SQL_INTERVAL}`;

  const [row] = await p.$queryRaw(Prisma.sql`
    SELECT payload, source_version, prompt_version FROM daily_report_cache
    WHERE account_key = ${key} AND report_date = ${date}
      ${sourceFilter}
      ${promptFilter}
      ${retentionFilter}
      ${rollingFilter}
  `);

  if (!row) return null;
  return { ...row.payload, _cacheSourceVersion: row.source_version, _cachePromptVersion: row.prompt_version };
}

async function storeDailyReportCache(accountId, date, sourceVersion, payload, period = 'today') {
  const p = getPrisma();
  const key = reportRevisionKey(accountId, period);
  // نحفظ دائمًا: processedManifest داخل الـ payload يحدد بدقة الرسائل التي حُللت، والرسائل التي وصلت
  // أثناء التوليد ستظهر كـ "جديدة" في الطلب التالي وتُحلل كملحق. شرط الإصدار القديم كان يمنع الحفظ
  // طوال ساعات العمل فيدفع كل طلب ثمن تحليل اليوم بالكامل.
  await p.$executeRaw(Prisma.sql`
    INSERT INTO daily_report_cache (account_key, report_date, source_version, prompt_version, payload, generated_at)
    VALUES (${key}, ${date}, ${sourceVersion}, ${REPORT_PROMPT_VERSION}, ${JSON.stringify(payload)}::jsonb, NOW())
    ON CONFLICT (account_key, report_date)
    DO UPDATE SET
      source_version = EXCLUDED.source_version,
      prompt_version = EXCLUDED.prompt_version,
      payload = EXCLUDED.payload,
      generated_at = EXCLUDED.generated_at
  `);
}

async function recordGeminiUsage(usage) {
  await getPrisma().geminiUsage.create({
    data: {
      callType: usage.callType,
      accountId: usage.accountId || null,
      model: usage.model,
      status: usage.status,
      inputTokens: usage.inputTokens ?? null,
      inputTextTokens: usage.inputTextTokens ?? null,
      inputAudioTokens: usage.inputAudioTokens ?? null,
      cachedInputTokens: usage.cachedInputTokens ?? null,
      outputTokens: usage.outputTokens ?? null,
      thinkingTokens: usage.thinkingTokens ?? null,
      estimatedCostUsd: usage.estimatedCostUsd ?? null,
      errorCode: usage.errorCode || null
    }
  });
}

// ملخص تكلفة Gemini: لكل يوم، ولكل نوع شغل (تقييم شات / تفريغ فويس / ...) ولكل موديل
async function getGeminiCostSummary(days = 30) {
  const since = new Date(Date.now() - Math.max(1, Math.min(365, days)) * 86400000);
  const p = getPrisma();
  const [byType, byDay, byModel] = await Promise.all([
    p.$queryRaw(Prisma.sql`SELECT call_type, COUNT(*)::int AS calls, COUNT(*) FILTER (WHERE status <> 'success')::int AS failed,
      COALESCE(SUM(estimated_cost_usd), 0)::float AS cost, COALESCE(SUM(input_tokens), 0)::bigint AS input, COALESCE(SUM(output_tokens), 0)::bigint AS output
      FROM gemini_usage WHERE occurred_at >= ${since} GROUP BY call_type ORDER BY cost DESC`),
    p.$queryRaw(Prisma.sql`SELECT to_char(occurred_at AT TIME ZONE 'Africa/Cairo', 'YYYY-MM-DD') AS day, COUNT(*)::int AS calls, COALESCE(SUM(estimated_cost_usd), 0)::float AS cost
      FROM gemini_usage WHERE occurred_at >= ${since} GROUP BY 1 ORDER BY 1 DESC`),
    p.$queryRaw(Prisma.sql`SELECT model, COUNT(*)::int AS calls, COALESCE(SUM(estimated_cost_usd), 0)::float AS cost
      FROM gemini_usage WHERE occurred_at >= ${since} GROUP BY model ORDER BY cost DESC`)
  ]);
  const fix = rows => rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v])));
  const t = fix(byType);
  return { days, totalCost: t.reduce((s, r) => s + (r.cost || 0), 0), totalCalls: t.reduce((s, r) => s + r.calls, 0), byType: t, byDay: fix(byDay), byModel: fix(byModel) };
}

async function close() {
  if (prisma) { const p = prisma; prisma = null; await p.$disconnect(); }
}

// بداية الشهر الحالي بتوقيت القاهرة
function getCairoMonthStart(now = new Date()) {
  const today = getLocalDateString(now);
  return getCairoDateRange(`${today.slice(0, 7)}-01`)[0];
}

// بداية اليوم بتوقيت القاهرة (12 ص) من N يوم فات: 0 = النهارده، 1 = امبارح...
function getCairoDayStart(daysAgo = 0, now = new Date()) {
  const [y, m, d] = getLocalDateString(now).split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d - daysAgo)).toISOString().slice(0, 10);
  return getCairoDateRange(date)[0];
}

// فترة يختارها المستخدم: «2026-12-01_2026-12-15» (من أول يوم لآخر يوم، بتوقيت مصر).
const MAX_RANGE_DAYS = 92;
function shiftDay(date, days) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
function parseRangePeriod(period) {
  const match = /^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/.exec(String(period || ''));
  if (!match) return null;
  const real = day => { const t = Date.parse(`${day}T00:00:00Z`); return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === day; };
  let [, from, to] = match;
  if (!real(from) || !real(to)) return null;
  if (from > to) [from, to] = [to, from];
  const today = getLocalDateString();
  if (from > today) return null;
  if (to > today) to = today;
  if (from < shiftDay(to, -(MAX_RANGE_DAYS - 1))) from = shiftDay(to, -(MAX_RANGE_DAYS - 1));
  return { from, to, key: `${from}_${to}` };
}

function getReportRange(period = 'today', date = null) {
  const custom = parseRangePeriod(period);
  if (custom) {
    const end = getCairoDateRange(custom.to)[1];
    return [getCairoDateRange(custom.from)[0], new Date(Math.min(Date.parse(end), Date.now())).toISOString()];
  }
  if (period === 'thisMonth') return [getCairoMonthStart(), new Date().toISOString()];
  // كل الفترات أيام كاملة بتوقيت مصر تبدأ 12 ص: 7 أيام = النهارده + 6 أيام قبله، 48 ساعة = امبارح + النهارده.
  if (period === 'last7days') return [getCairoDayStart(Math.min(7, DATA_RETENTION_DAYS) - 1), new Date().toISOString()];
  if (normalizeReportPeriod(period) === 'last48h') return [getCairoDayStart(1), new Date().toISOString()];
  let reportDate = date || getLocalDateString();
  if (period === 'yesterday' && !date) {
    const [year, month, day] = reportDate.split('-').map(Number);
    reportDate = new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
  }
  const [start, end] = getCairoDateRange(reportDate);
  return [start, new Date(Math.min(Date.parse(end), Date.now())).toISOString()];
}

function getLocalDateString(d = new Date()) { return getCairoDateString(d); }

// ─── دوال SQL مساعدة للاستعلامات الخام ───────────────────────────────────────
function customerKeySql(alias) {
  const digits = `regexp_replace(COALESCE(${alias}.customer_phone,''), '[^0-9]', '', 'g')`;
  return `NULLIF(CASE WHEN ${digits} ~ '^0020[1][0125][0-9]{8}$' THEN substring(${digits} from 3) ` +
    `WHEN ${digits} ~ '^01[0125][0-9]{8}$' THEN '20' || substring(${digits} from 2) ` +
    `WHEN ${digits} ~ '^1[0125][0-9]{8}$' THEN '20' || ${digits} ` +
    `ELSE ${digits} END, '')`;
}

function chatKeySql(alias) {
  return `NULLIF(regexp_replace(BTRIM(COALESCE(${alias}.chat_id,'')), '@(c\\.us|s\\.whatsapp\\.net|lid)$', '', 'i'), '')`;
}

function isDirectChatSql(alias) {
  return `(${alias}.chat_id IS NULL OR (${alias}.chat_id NOT LIKE '%@g.us' AND ${alias}.chat_id NOT LIKE '%@broadcast' AND ${alias}.chat_id NOT LIKE '%@newsletter')) AND ${excludedChatSql(alias)}`;
}

// ─── أرقام الفريق المستبعدة (مدير/زميل): شاتاتهم متتقيّمش ومتظهرش في أي تقرير ───────
// الأرقام بتتحول لـ chat_id (حتى شاتات @lid اللي اتعرف رقمها)، وبتتفلتر من كل الاستعلامات.
let excludedPhoneKeys = new Set();
let excludedChatIds = new Set();
const phoneKey = value => {
  const digits = normalizePhoneDigits(value);
  return digits.length >= 8 ? digits.slice(-10) : '';
};
function excludedChatSql(alias) {
  if (!excludedChatIds.size) return '1=1';
  const list = [...excludedChatIds].map(id => `'${String(id).replace(/'/g, "''")}'`).join(',');
  return `(${alias}.chat_id IS NULL OR ${alias}.chat_id NOT IN (${list}))`;
}
function isExcludedChat(chatId, customerPhone = null) {
  if (!excludedChatIds.size && !excludedPhoneKeys.size) return false;
  if (chatId && excludedChatIds.has(chatId)) return true;
  const phone = phoneKey(customerPhone);
  if (phone && excludedPhoneKeys.has(phone)) return true;
  if (chatId && /@(c\.us|s\.whatsapp\.net)$/i.test(chatId)) {
    const fromId = phoneKey(String(chatId).split('@')[0]);
    if (fromId && excludedPhoneKeys.has(fromId)) return true;
  }
  return false;
}
function withoutExcluded(rows) {
  if (!Array.isArray(rows) || (!excludedChatIds.size && !excludedPhoneKeys.size)) return rows;
  return rows.filter(row => !isExcludedChat(row?.chat_id ?? row?.chatId, row?.customer_phone ?? row?.customerPhone));
}
let excludedRefreshTimer = null;
let excludedEntries = [];
async function setExcludedPhones(entries = []) {
  excludedEntries = Array.isArray(entries) ? entries : [];
  const keys = new Set();
  const ids = new Set();
  for (const entry of excludedEntries) {
    const value = String(entry || '').trim();
    if (!value) continue;
    if (value.includes('@')) ids.add(value); // ممكن يتكتب الـ ID نفسه (مثلاً ...@lid)
    const key = phoneKey(value.split('@')[0]);
    if (key && !value.includes('@lid')) keys.add(key);
  }
  excludedPhoneKeys = keys;
  if (keys.size) {
    const arr = [...keys];
    const rows = await getPrisma().$queryRaw(Prisma.sql`
      SELECT DISTINCT chat_id FROM (
        SELECT DISTINCT chat_id, customer_phone FROM messages
        UNION SELECT DISTINCT chat_id, customer_phone FROM audio_messages
        UNION SELECT chat_id, customer_phone FROM customer_profiles
      ) x
      WHERE chat_id IS NOT NULL AND (
        RIGHT(regexp_replace(COALESCE(customer_phone, ''), '[^0-9]', '', 'g'), 10) = ANY(${arr}::text[])
        OR (chat_id NOT LIKE '%@lid' AND RIGHT(regexp_replace(split_part(chat_id, '@', 1), '[^0-9]', '', 'g'), 10) = ANY(${arr}::text[]))
      )
    `);
    for (const row of rows) ids.add(row.chat_id);
  }
  excludedChatIds = ids;
  // الشاتات الجديدة اللي رقمها بيتعرف بعدين: نعيد الربط كل 5 دقايق
  if (!excludedRefreshTimer) {
    excludedRefreshTimer = setInterval(() => { setExcludedPhones(excludedEntries).catch(() => {}); }, 5 * 60 * 1000);
    excludedRefreshTimer.unref?.();
  }
  return { phones: keys.size, chats: ids.size };
}

function retentionSql(alias = null) {
  if (DATA_RETENTION_DAYS >= 36500) return '1=1';
  const col = alias ? `${alias}.timestamp` : 'timestamp';
  return `${col} >= NOW() - INTERVAL '${DATA_RETENTION_DAYS} days'`;
}

// ─── إدارة جهات الاتصال ──────────────────────────────────────────────────────
function contactHash(customerPhone, chatId) {
  const phone = normalizePhoneDigits(customerPhone);
  const chat = String(chatId || '').trim().replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
  const identifier = phone ? `phone:${phone}` : chat ? `chat:${chat}` : '';
  return identifier ? crypto.createHash('sha256').update('whatsi-contact-v1:' + identifier).digest('hex') : null;
}

function normalizePhoneDigits(value) {
  let digits = String(value || '').replace(/[٠-٩۰-۹]/g, digit => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  }).replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (/^01[0125]\d{8}$/.test(digits)) return '20' + digits.slice(1);
  if (/^1[0125]\d{8}$/.test(digits)) return '20' + digits;
  return digits;
}

async function registerCustomerContact(tx, data, baseline = false) {
  const phoneHash = contactHash(data.customerPhone, null);
  const chatHash = contactHash(null, data.chatId);
  const hashes = [...new Set([phoneHash, chatHash].filter(Boolean))];
  if (!hashes.length) return null;
  const timestamp = data.timestamp || new Date().toISOString();
  const accountId = data.accountId || 'unknown';
  for (const hash of hashes) {
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO customer_contact_history (contact_hash, first_contact_at, first_account_id, baseline_contact, updated_at)
      VALUES (${hash}, ${new Date(timestamp)}, ${accountId}, ${baseline}, NOW())
      ON CONFLICT (contact_hash) DO UPDATE SET
        first_account_id = CASE
          WHEN EXCLUDED.first_contact_at < customer_contact_history.first_contact_at THEN EXCLUDED.first_account_id
          ELSE customer_contact_history.first_account_id
        END,
        first_contact_at = LEAST(customer_contact_history.first_contact_at, EXCLUDED.first_contact_at),
        baseline_contact = customer_contact_history.baseline_contact OR EXCLUDED.baseline_contact,
        updated_at = NOW()
    `);
  }
  return phoneHash || chatHash;
}

async function backfillCustomerContactHistory() {
  const p = getPrisma();
  const [existing] = await p.$queryRaw(Prisma.sql`SELECT EXISTS(SELECT 1 FROM customer_contact_history) AS ready`);
  if (existing.ready) return;

  const rows = await p.$queryRaw(Prisma.sql`
    SELECT account_id, customer_phone, chat_id, timestamp FROM messages WHERE ${Prisma.raw(retentionSql())}
    UNION ALL
    SELECT account_id, customer_phone, chat_id, timestamp FROM audio_messages WHERE ${Prisma.raw(retentionSql())}
    ORDER BY timestamp
  `);
  if (!rows.length) return;

  await p.$transaction(async tx => {
    for (const row of rows) await registerCustomerContact(tx, row, true);
  });
}

// ─── حفظ الرسائل ─────────────────────────────────────────────────────────────
// جروبات وبرودكاست وقنوات مش شاتات طلاب: متتسجلش ومتتقيّمش أبدًا.
function isNonCustomerChatId(chatId) {
  return typeof chatId === 'string' && /(?:@g\.us|@broadcast|@newsletter)$/i.test(chatId.trim());
}

async function saveMessage(data) {
  if (isNonCustomerChatId(data && data.chatId)) return null;
  if (!isWithinRetention(data.timestamp || new Date())) return null;
  const p = getPrisma();

  const accountId = data.accountId || 'unknown';
  const accountName = data.accountName || 'Unknown Account';
  const customerName = data.customerName || 'Unknown Customer';
  const customerPhone = data.customerPhone || null;
  const chatId = data.chatId || null;
  const messageId = data.messageId || null;
  const sender = ['sales', 'customer'].includes(data.sender) ? data.sender : 'customer';
  const text = data.text || '';
  const timestamp = new Date(data.timestamp || new Date().toISOString());
  const displayTime = data.displayTime || formatCairoTime();

  return await p.$transaction(async tx => {
    // تعامل مع fallback message_id
    if (String(messageId || '').startsWith('fallback:')) {
      const [legacy] = await tx.$queryRaw(Prisma.sql`
        SELECT id FROM messages
        WHERE account_id = ${accountId} AND message_id IS NULL
          AND chat_id IS NOT DISTINCT FROM ${chatId}
          AND timestamp = ${timestamp}::timestamptz
          AND sender = ${sender} AND text = ${text}
        LIMIT 1
      `);
      if (legacy) return legacy.id;
    }

    const [inserted] = await tx.$queryRaw(Prisma.sql`
      INSERT INTO messages (account_id, account_name, customer_name, customer_phone, chat_id, message_id, sender, text, timestamp, display_time)
      VALUES (${accountId}, ${accountName}, ${customerName}, ${customerPhone}, ${chatId}, ${messageId}, ${sender}, ${text}, ${timestamp}, ${displayTime})
      ON CONFLICT (account_id, message_id) DO NOTHING
      RETURNING id
    `);

    if (inserted) {
      await registerCustomerContact(tx, { accountId, customerPhone, chatId, timestamp: timestamp.toISOString() });
      await bumpDailyReportRevision(tx, accountId, getLocalDateString(timestamp));
      if (sender === 'sales' && chatId) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO sales_chat_seen (account_id, chat_id, seen_at, unread_count)
          VALUES (${accountId}, ${chatId}, ${timestamp}, 0)
          ON CONFLICT (account_id, chat_id) DO UPDATE SET seen_at = EXCLUDED.seen_at, unread_count = 0
        `);
      }
      return inserted.id;
    }
    return null;
  });
}

async function updateCustomerPhoneForChat(accountId, chatId, customerPhone) {
  if (!accountId || !chatId || !customerPhone) return 0;
  const p = getPrisma();

  return await p.$transaction(async tx => {
    const retSQL = retentionSql();
    const messagesUpdated = await tx.$queryRaw(Prisma.sql`
      UPDATE messages SET customer_phone = ${customerPhone}
      WHERE account_id = ${accountId} AND chat_id = ${chatId}
        AND ${Prisma.raw(retSQL)}
        AND (customer_phone IS NULL OR customer_phone = '')
      RETURNING timestamp, chat_id
    `);
    const audioUpdated = await tx.$queryRaw(Prisma.sql`
      UPDATE audio_messages SET customer_phone = ${customerPhone}
      WHERE account_id = ${accountId} AND chat_id = ${chatId}
        AND ${Prisma.raw(retSQL)}
        AND (customer_phone IS NULL OR customer_phone = '')
      RETURNING timestamp, chat_id
    `);
    const updatedRows = [...messagesUpdated, ...audioUpdated];
    if (updatedRows.length) {
      const first = updatedRows.reduce((a, b) => new Date(a.timestamp) <= new Date(b.timestamp) ? a : b);
      await registerCustomerContact(tx, { accountId, customerPhone, chatId: first.chat_id, timestamp: first.timestamp });
    }
    const dates = new Set(updatedRows.map(row => getLocalDateString(new Date(row.timestamp))));
    for (const date of dates) await bumpDailyReportRevision(tx, accountId, date);
    return messagesUpdated.length + audioUpdated.length;
  });
}

// ─── رسائل صوتية ─────────────────────────────────────────────────────────────
async function captureAudio(data) {
  if (isNonCustomerChatId(data && data.chatId)) return { id: null, inserted: false, ignored: true };
  if (!isWithinRetention(data.timestamp || new Date())) return { id: null, inserted: false, ignored: true };
  const allowTranscription = Date.parse(data.timestamp || new Date()) >= audioTimestampCutoff.getTime();
  const p = getPrisma();

  return await p.$transaction(async tx => {
    const accountId = data.accountId || 'unknown';
    const accountName = data.accountName || 'Unknown';
    const customerName = data.customerName || 'Unknown';
    const customerPhone = data.customerPhone || null;
    const chatId = data.chatId || null;
    const messageId = data.messageId || null;
    const sender = ['sales', 'customer'].includes(data.sender) ? data.sender : 'customer';
    // واتساب بيبعت المدة كنص ("6") والعمود رقم؛ من غير التحويل ده كل الفويسات كانت بتفشل في الحفظ.
    const parsedDuration = Math.round(Number(data.durationSec));
    const durationSec = Number.isFinite(parsedDuration) && parsedDuration > 0 ? parsedDuration : null;
    const timestamp = new Date(data.timestamp || new Date().toISOString());
    const displayTime = data.displayTime || '';

    if (String(messageId || '').startsWith('fallback:')) {
      const [legacy] = await tx.$queryRaw(Prisma.sql`
        SELECT id FROM audio_messages
        WHERE account_id = ${accountId} AND message_id IS NULL
          AND chat_id IS NOT DISTINCT FROM ${chatId}
          AND timestamp = ${timestamp}::timestamptz
          AND sender = ${sender}
          AND duration_sec IS NOT DISTINCT FROM ${durationSec}
        LIMIT 1
      `);
      if (legacy) return { id: String(legacy.id), inserted: false, recoveredLegacy: true };
    }

    const [inserted] = await tx.$queryRaw(Prisma.sql`
      INSERT INTO audio_messages (account_id, account_name, customer_name, customer_phone, chat_id, message_id, sender, duration_sec, timestamp, display_time)
      VALUES (${accountId}, ${accountName}, ${customerName}, ${customerPhone}, ${chatId}, ${messageId}, ${sender}, ${durationSec}, ${timestamp}, ${displayTime})
      ON CONFLICT (account_id, message_id) DO NOTHING
      RETURNING id
    `);

    let audioId = inserted && inserted.id;
    if (!audioId && messageId) {
      const [existing] = await tx.$queryRaw(Prisma.sql`
        SELECT id FROM audio_messages WHERE account_id = ${accountId} AND message_id = ${messageId} LIMIT 1
      `);
      audioId = existing && existing.id;
    }
    if (!audioId) throw new Error('تعذر حفظ سجل الرسالة الصوتية');
    if (!inserted && durationSec) {
      await tx.$executeRaw(Prisma.sql`UPDATE audio_messages SET duration_sec = ${durationSec} WHERE id = ${audioId} AND duration_sec IS NULL`);
    }

    if (inserted) {
      await registerCustomerContact(tx, { accountId, customerPhone, chatId, timestamp: timestamp.toISOString() });
      await bumpDailyReportRevision(tx, accountId, getLocalDateString(timestamp));
    }

    if (allowTranscription && ((data.mediaKey && (data.directPath || data.mediaUrl)) || (data.buffer && data.buffer.length > 100))) {
      const jobId = 'audio-' + String(audioId);
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO audio_job_outbox (job_id, audio_id, payload)
        VALUES (${jobId}, ${audioId}, ${JSON.stringify({
          audioId: String(audioId), mediaKey: data.mediaKey, directPath: data.directPath || null,
          mediaUrl: data.mediaUrl || null, encFilehash: data.encFilehash || null,
          fileLength: data.fileLength || 0, mimetype: data.mimetype || '', buffer: data.buffer || null,
          sender, accountId, accountName, customerName
        })}::jsonb)
        ON CONFLICT (job_id) DO UPDATE SET payload = EXCLUDED.payload, published_at = NULL
        WHERE audio_job_outbox.payload = '{}'::jsonb
          AND EXISTS (SELECT 1 FROM audio_messages a WHERE a.id = audio_job_outbox.audio_id AND a.transcript IS NULL
                      AND COALESCE(a.tone_analysis, '') NOT LIKE 'تعذر التفريغ%')
      `);
    }

    return { id: String(audioId), inserted: Boolean(inserted) };
  });
}

async function pendingAudioJobs(limit = 100) {
  const retentionClause = DATA_RETENTION_DAYS >= 36500
    ? Prisma.sql``
    : Prisma.sql`AND a.timestamp >= NOW() - ${RETENTION_SQL_INTERVAL}`;
  const rows = await getPrisma().$queryRaw(Prisma.sql`
    SELECT o.job_id, o.payload
    FROM audio_job_outbox o
    JOIN audio_messages a ON a.id = o.audio_id
    WHERE o.published_at IS NULL
      AND a.timestamp >= ${audioTimestampCutoff}
      ${retentionClause}
    ORDER BY o.created_at
    LIMIT ${limit}
  `);
  return rows;
}

async function publishedAudioJobs(limit = 100) {
  const retentionClause = DATA_RETENTION_DAYS >= 36500
    ? Prisma.sql``
    : Prisma.sql`AND a.timestamp >= NOW() - ${RETENTION_SQL_INTERVAL}`;
  const rows = await getPrisma().$queryRaw(Prisma.sql`
    SELECT o.job_id, o.audio_id
    FROM audio_job_outbox o
    JOIN audio_messages a ON a.id = o.audio_id
    WHERE o.published_at IS NOT NULL
      AND o.payload <> '{}'::jsonb
      AND a.timestamp >= ${audioTimestampCutoff}
      ${retentionClause}
    ORDER BY o.created_at
    LIMIT ${limit}
  `);
  return rows;
}

async function markAudioJobPublished(jobId) {
  await getPrisma().$executeRaw(Prisma.sql`
    UPDATE audio_job_outbox SET published_at = NOW()
    WHERE job_id = ${jobId} AND published_at IS NULL
  `);
}

async function completeAudioJob(audioId) {
  await getPrisma().$executeRaw(Prisma.sql`
    UPDATE audio_job_outbox SET payload = '{}'::jsonb WHERE audio_id = ${BigInt(audioId)}
  `);
}

/**
 * إعادة جدولة فويس فشل. بعد maxRounds جولة (كل جولة فيها كذا محاولة) نوقف ونسجل السبب
 * بدل ما يفضل يتعاد للأبد ويستهلك Gemini وواتساب.
 */
async function markAudioJobForRetry(audioId, maxRounds = null, reason = '') {
  if (maxRounds) {
    const [row] = await getPrisma().$queryRaw(Prisma.sql`
      UPDATE audio_job_outbox
      SET payload = jsonb_set(payload, '{retryRound}', to_jsonb(COALESCE((payload->>'retryRound')::int, 0) + 1))
      WHERE audio_id = ${BigInt(audioId)} AND payload <> '{}'::jsonb
      RETURNING (payload->>'retryRound')::int AS round
    `);
    if (row && row.round >= maxRounds) return markAudioJobFailed(audioId, reason);
  }
  await getPrisma().$executeRaw(Prisma.sql`
    UPDATE audio_job_outbox SET published_at = NULL WHERE audio_id = ${BigInt(audioId)}
  `);
}

async function markAudioJobFailed(audioId, reason = '') {
  await getPrisma().$transaction([
    getPrisma().$executeRaw(Prisma.sql`
      UPDATE audio_job_outbox
      SET failed_payload = CASE WHEN payload <> '{}'::jsonb THEN payload - 'retryRound' - 'manualRetry' ELSE failed_payload END,
          payload = '{}'::jsonb, published_at = NOW()
      WHERE audio_id = ${BigInt(audioId)}
    `),
    getPrisma().$executeRaw(Prisma.sql`
      UPDATE audio_messages SET tone_analysis = ${'تعذر التفريغ: ' + String(reason || 'سبب غير معروف').slice(0, 200)}
      WHERE id = ${BigInt(audioId)} AND transcript IS NULL
    `)
  ]);
}

/**
 * إعادة تفريغ فويسات فشلت (من زرار في الموقع). audioIds = فويسات معينة، أو null = كل اللي فشل في آخر sinceDays يوم.
 * برنامج واتساب (Electron) بيلقطها من الطابور في خلال دقيقة.
 */
async function retryFailedAudio({ audioIds = null, sinceDays = 30, accountIds = null } = {}) {
  const idFilter = Array.isArray(audioIds) && audioIds.length
    ? Prisma.sql`AND a.id IN (${Prisma.join(audioIds.map(id => BigInt(id)))})`
    : Prisma.sql`AND a.timestamp >= NOW() - (${Number(sinceDays) || 30} * INTERVAL '1 day')`;
  const accountFilter = Array.isArray(accountIds) ? Prisma.sql`AND a.account_id IN (${Prisma.join(accountIds.length ? accountIds : ['__none__'])})` : Prisma.sql``;
  return await getPrisma().$transaction(async tx => {
    const rows = await tx.$queryRaw(Prisma.sql`
      UPDATE audio_job_outbox o SET
        payload = COALESCE(o.failed_payload, jsonb_build_object(
          'audioId', a.id::text, 'accountId', a.account_id, 'accountName', a.account_name,
          'sender', a.sender, 'customerName', a.customer_name)) || '{"manualRetry": true}'::jsonb,
        failed_payload = NULL, published_at = NULL
      FROM audio_messages a
      WHERE a.id = o.audio_id AND a.transcript IS NULL AND COALESCE(a.tone_analysis, '') LIKE 'تعذر التفريغ%' ${idFilter} ${accountFilter}
      RETURNING o.audio_id
    `);
    if (rows.length) {
      await tx.$executeRaw(Prisma.sql`UPDATE audio_messages SET tone_analysis = NULL WHERE id IN (${Prisma.join(rows.map(r => r.audio_id))})`);
    }
    return rows.length;
  });
}

// مسار ملف الفويس على السيرفر (عشان يتسمع من الموقع)
async function getAudioFile(id) {
  const rows = await getPrisma().$queryRaw(Prisma.sql`SELECT id, account_id, file_path, chat_id, customer_phone FROM audio_messages WHERE id = ${BigInt(id)}`);
  return rows[0] || null;
}

async function getAudioJobState(id) {
  const rows = await getPrisma().$queryRaw(Prisma.sql`
    SELECT file_path, transcript, timestamp, message_id, account_id FROM audio_messages
    WHERE id = ${BigInt(id)}
      AND timestamp >= ${audioTimestampCutoff}
      AND ${Prisma.raw(retentionSql())}
  `);
  return rows[0] || null;
}

async function discardAudioJobsBefore(cutoff = audioTimestampCutoff) {
  const rows = await getPrisma().$queryRaw(Prisma.sql`
    UPDATE audio_job_outbox o
    SET payload = '{}'::jsonb, published_at = NOW()
    FROM audio_messages a
    WHERE o.audio_id = a.id AND a.timestamp < ${cutoff} AND o.payload <> '{}'::jsonb
    RETURNING o.job_id
  `);
  return rows.map(row => row.job_id);
}

async function updateAudioFilePath(id, filePath) {
  await getPrisma().$executeRaw(Prisma.sql`
    UPDATE audio_messages SET file_path = ${filePath || ''}
    WHERE id = ${BigInt(id)} AND ${Prisma.raw(retentionSql())}
  `);
}

async function updateAudioTranscript(id, transcript, toneAnalysis) {
  await getPrisma().$transaction(async tx => {
    const [updated] = await tx.$queryRaw(Prisma.sql`
      UPDATE audio_messages SET transcript = ${transcript || ''}, tone_analysis = ${toneAnalysis || ''}
      WHERE id = ${BigInt(id)} AND ${Prisma.raw(retentionSql())}
      RETURNING account_id, timestamp, chat_id
    `);
    if (updated) await bumpDailyReportRevision(tx, updated.account_id, getLocalDateString(new Date(updated.timestamp)));
    // الفويس اتفرّغ بعد تقييم الشات → نعلّم الشات إنه محتاج يتقيّم تاني عشان الفويس يدخل في الحكم.
    if (updated && updated.chat_id) {
      await tx.$executeRaw(Prisma.sql`UPDATE chat_qc SET qc_source_at = NULL WHERE chat_id = ${updated.chat_id} AND account_id = ${updated.account_id}`);
    }
  });
}

async function getAudioMessages(accountId = null, date = null, period = 'today') {
  const [start, end] = getReportRange(period, date);
  const p = getPrisma();
  const retSQL = retentionSql('audio_messages');
  let rows;
  if (accountId) {
    rows = await p.$queryRaw(Prisma.sql`
      SELECT * FROM audio_messages
      WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)}
        AND ${Prisma.raw(retSQL)} AND ${Prisma.raw(isDirectChatSql('audio_messages'))}
        AND account_id = ${accountId}
      ORDER BY timestamp
    `);
  } else {
    rows = await p.$queryRaw(Prisma.sql`
      SELECT * FROM audio_messages
      WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)}
        AND ${Prisma.raw(retSQL)} AND ${Prisma.raw(isDirectChatSql('audio_messages'))}
      ORDER BY timestamp
    `);
  }
  return rows.map(row => ({ ...row, display_time: formatCairoTime(new Date(row.timestamp)) }));
}

async function getCustomerNumbers(accountId = null, date = null, period = 'today') {
  const [start, end] = getReportRange(period, date);
  const p = getPrisma();
  const retSQL = retentionSql();
  let rows;
  if (accountId) {
    rows = await p.$queryRaw(Prisma.sql`
      SELECT DISTINCT ON (regexp_replace(customer_phone, '[^0-9]', '', 'g'))
        account_name, customer_name, customer_phone
      FROM (
        SELECT account_id, account_name, customer_name, customer_phone, chat_id, timestamp FROM messages
        UNION ALL
        SELECT account_id, account_name, customer_name, customer_phone, chat_id, timestamp FROM audio_messages
      ) c
      WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)}
        AND ${Prisma.raw(retSQL)}
        AND (chat_id IS NULL OR (chat_id NOT LIKE '%@g.us' AND chat_id NOT LIKE '%@broadcast' AND chat_id NOT LIKE '%@newsletter'))
        AND customer_phone IS NOT NULL AND customer_phone <> ''
        AND account_id = ${accountId}
      ORDER BY regexp_replace(customer_phone, '[^0-9]', '', 'g'), account_name, customer_name
    `);
  } else {
    rows = await p.$queryRaw(Prisma.sql`
      SELECT DISTINCT ON (regexp_replace(customer_phone, '[^0-9]', '', 'g'))
        account_name, customer_name, customer_phone
      FROM (
        SELECT account_id, account_name, customer_name, customer_phone, chat_id, timestamp FROM messages
        UNION ALL
        SELECT account_id, account_name, customer_name, customer_phone, chat_id, timestamp FROM audio_messages
      ) c
      WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)}
        AND ${Prisma.raw(retSQL)}
        AND (chat_id IS NULL OR (chat_id NOT LIKE '%@g.us' AND chat_id NOT LIKE '%@broadcast' AND chat_id NOT LIKE '%@newsletter'))
        AND customer_phone IS NOT NULL AND customer_phone <> ''
      ORDER BY regexp_replace(customer_phone, '[^0-9]', '', 'g'), account_name, customer_name
    `);
  }
  return rows;
}

async function getLeadFollowupContacts(accountId = null, date = null, period = 'today') {
  const [start, end] = getReportRange(period, date);
  const p = getPrisma();
  const isDirectSQL = isDirectChatSql('c');
  let result;
  if (accountId) {
    result = await p.$queryRaw(Prisma.sql`
      SELECT account_id, account_name, customer_name, customer_phone, chat_id, timestamp
      FROM (
        SELECT account_id, account_name, customer_name, customer_phone, chat_id, timestamp FROM messages
        UNION ALL
        SELECT account_id, account_name, customer_name, customer_phone, chat_id, timestamp FROM audio_messages
      ) c
      WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)}
        AND ${Prisma.raw(isDirectSQL)}
        AND account_id = ${accountId}
      ORDER BY timestamp
    `);
  } else {
    result = await p.$queryRaw(Prisma.sql`
      SELECT account_id, account_name, customer_name, customer_phone, chat_id, timestamp
      FROM (
        SELECT account_id, account_name, customer_name, customer_phone, chat_id, timestamp FROM messages
        UNION ALL
        SELECT account_id, account_name, customer_name, customer_phone, chat_id, timestamp FROM audio_messages
      ) c
      WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)}
        AND ${Prisma.raw(isDirectSQL)}
      ORDER BY timestamp
    `);
  }

  const contacts = new Map();
  const phoneByChat = new Map();
  for (const row of result) {
    if (!row.customer_phone || !row.chat_id) continue;
    const chat = String(row.chat_id).trim().replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
    const phoneHash = contactHash(row.customer_phone, null);
    if (phoneHash) phoneByChat.set(`${row.account_id}\u0000${chat}`, phoneHash);
  }
  for (const row of result) {
    const chat = String(row.chat_id || '').trim().replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
    const phoneHash = contactHash(row.customer_phone, null) || phoneByChat.get(`${row.account_id}\u0000${chat}`);
    const chatHash = contactHash(null, row.chat_id);
    const hash = phoneHash || chatHash;
    if (!hash) continue;
    const current = contacts.get(hash);
    if (!current) contacts.set(hash, { contactHash: hash, identityHashes: new Set(), accountId: row.account_id,
      customerName: row.customer_name, customerPhone: row.customer_phone, accountName: row.account_name,
      firstSeenInPeriod: row.timestamp });
    const contact = contacts.get(hash);
    if (phoneHash) contact.identityHashes.add(phoneHash);
    if (chatHash) contact.identityHashes.add(chatHash);
    if (!contact.customerPhone && row.customer_phone) contact.customerPhone = row.customer_phone;
    (contact.days || (contact.days = new Set())).add(getLocalDateString(new Date(row.timestamp)));
  }
  const hashes = [...new Set([...contacts.values()].flatMap(contact => [...contact.identityHashes]))];
  if (!hashes.length) return { leads: [], followups: [], leadCount: 0, followupCount: 0 };
  const history = await p.$queryRaw(Prisma.sql`
    SELECT contact_hash, first_contact_at, baseline_contact
    FROM customer_contact_history
    WHERE contact_hash = ANY(${hashes}::varchar[])
  `);
  const historyByHash = new Map(history.map(row => [row.contact_hash, row]));
  const startTime = new Date(start).getTime();
  const leads = [];
  const followups = [];
  for (const contact of contacts.values()) {
    const matchingHistory = [...contact.identityHashes].map(hash => historyByHash.get(hash)).filter(Boolean);
    const historicalBaseline = matchingHistory.some(record => Boolean(record.baseline_contact));
    const firstEver = matchingHistory.length
      ? Math.min(...matchingHistory.map(record => new Date(record.first_contact_at).getTime()))
      : null;
    // ليد جديد: أول تواصل على الإطلاق مع الطالب حصل جوه الفترة
    const isLead = firstEver !== null && !historicalBaseline && firstEver >= startTime;
    // فولو أب: الطالب اتكلم في الفترة في يوم بعد يوم أول تواصل معاه
    // (يعني نفس الطالب ممكن يبقى ليد جديد أول الشهر وفولو أب بعدها في نفس الشهر)
    const firstDay = firstEver === null ? null : getLocalDateString(new Date(firstEver));
    const isFollowup = historicalBaseline || firstDay === null || [...(contact.days || [])].some(day => day > firstDay);
    const item = { accountId: contact.accountId, customerName: contact.customerName, customerPhone: contact.customerPhone || '', accountName: contact.accountName, historicalBaseline };
    if (isLead) leads.push({ ...item, status: 'lead' });
    if (isFollowup) followups.push({ ...item, status: 'followup' });
  }
  return { leads, followups, leadCount: leads.length, followupCount: followups.length };
}

async function getTodayMessages(accountId = null, date = null, period = 'today') {
  const [start, end] = getReportRange(period, date);
  const p = getPrisma();
  const retSQL = retentionSql('messages');
  const isDirectSQL = isDirectChatSql('messages');
  let rows;
  if (accountId) {
    rows = await p.$queryRaw(Prisma.sql`
      SELECT id, account_id, account_name, customer_name, customer_phone, chat_id, message_id, sender, text, timestamp, display_time
      FROM messages
      WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)}
        AND ${Prisma.raw(retSQL)} AND ${Prisma.raw(isDirectSQL)}
        AND account_id = ${accountId}
      ORDER BY account_id, customer_name, timestamp
    `);
  } else {
    rows = await p.$queryRaw(Prisma.sql`
      SELECT id, account_id, account_name, customer_name, customer_phone, chat_id, message_id, sender, text, timestamp, display_time
      FROM messages
      WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)}
        AND ${Prisma.raw(retSQL)} AND ${Prisma.raw(isDirectSQL)}
      ORDER BY account_id, customer_name, timestamp
    `);
  }
  return rows.map(row => ({ ...row, display_time: formatCairoTime(new Date(row.timestamp)) }));
}

// اسم الطالب "الحقيقي": واتساب أحيانًا بيحط معرّف الشات الداخلي (LID) أو الرقم مكان الاسم.
// لو الاسم مجرد أرقام نعتبره مش اسم.
function realCustomerName(name, chatId = '') {
  const value = String(name || '').trim();
  if (!value) return '';
  const digits = value.replace(/[\s+\-()]/g, '');
  if (/^\d{6,}$/.test(digits)) return '';
  const lid = String(chatId || '').split('@')[0];
  if (lid && value.replace(/\D/g, '') === lid) return '';
  return value;
}

function formatPhoneNumber(raw) {
  if (!raw) return raw;
  if (/[a-zA-Z\u0600-\u06FF]/.test(raw)) return raw;
  const digits = String(raw).replace(/\D/g, '');
  if (digits.length < 7) return raw;
  if (/^01[0125]\d{8}$/.test(digits)) return '+20 ' + digits.slice(1,3) + ' ' + digits.slice(3,7) + ' ' + digits.slice(7);
  if (/^1[0125]\d{8}$/.test(digits)) return '+20 ' + digits.slice(0,2) + ' ' + digits.slice(2,6) + ' ' + digits.slice(6);
  const formats = [
    { code: '20', local: 10, fmt: d => '+20 ' + d.slice(0,2) + ' ' + d.slice(2,6) + ' ' + d.slice(6) },
    { code: '20', local: 9, fmt: d => '+20 ' + d.slice(0,2) + ' ' + d.slice(2,5) + ' ' + d.slice(5) },
    { code: '966', local: 9, fmt: d => '+966 ' + d.slice(0,2) + ' ' + d.slice(2,5) + ' ' + d.slice(5) },
    { code: '971', local: 9, fmt: d => '+971 ' + d.slice(0,2) + ' ' + d.slice(2,5) + ' ' + d.slice(5) },
    { code: '965', local: 8, fmt: d => '+965 ' + d.slice(0,4) + ' ' + d.slice(4) },
    { code: '974', local: 8, fmt: d => '+974 ' + d.slice(0,4) + ' ' + d.slice(4) },
    { code: '973', local: 8, fmt: d => '+973 ' + d.slice(0,4) + ' ' + d.slice(4) },
    { code: '968', local: 8, fmt: d => '+968 ' + d.slice(0,4) + ' ' + d.slice(4) },
    { code: '962', local: 9, fmt: d => '+962 ' + d.slice(0,1) + ' ' + d.slice(1,5) + ' ' + d.slice(5) },
    { code: '961', local: 8, fmt: d => '+961 ' + d.slice(0,2) + ' ' + d.slice(2,5) + ' ' + d.slice(5) },
    { code: '963', local: 9, fmt: d => '+963 ' + d.slice(0,2) + ' ' + d.slice(2,5) + ' ' + d.slice(5) },
    { code: '967', local: 9, fmt: d => '+967 ' + d.slice(0,1) + ' ' + d.slice(1,4) + ' ' + d.slice(4) },
    { code: '218', local: 9, fmt: d => '+218 ' + d.slice(0,2) + ' ' + d.slice(2,5) + ' ' + d.slice(5) },
    { code: '212', local: 9, fmt: d => '+212 ' + d.slice(0,2) + ' ' + d.slice(2,5) + ' ' + d.slice(5) },
    { code: '216', local: 8, fmt: d => '+216 ' + d.slice(0,2) + ' ' + d.slice(2,5) + ' ' + d.slice(5) },
    { code: '213', local: 9, fmt: d => '+213 ' + d.slice(0,2) + ' ' + d.slice(2,5) + ' ' + d.slice(5) },
    { code: '249', local: 9, fmt: d => '+249 ' + d.slice(0,2) + ' ' + d.slice(2,5) + ' ' + d.slice(5) }
  ];
  for (const country of formats) {
    if (!digits.startsWith(country.code)) continue;
    let local = digits.slice(country.code.length);
    if (local.length === country.local + 1 && local.startsWith('0')) local = local.slice(1);
    if (local.length === country.local) return country.fmt(local);
  }
  if (digits.length >= 11) return '+' + digits;
  return raw;
}

async function formatMessagesForGemini(accountId = null, date = null, period = 'today', rowsOverride = null, identityRowsOverride = null) {
  const rows = rowsOverride || withoutExcluded(await getTodayMessages(accountId, date, period));
  const identityRows = identityRowsOverride || rows;
  if (!rows.length) return { text: null, stats: { accounts: 0, chats: 0, messages: 0, firstTimestamp: null } };
  const grouped = Object.create(null);
  const phoneByChat = new Map();
  for (const row of identityRows) {
    if (!row.customer_phone || !row.chat_id) continue;
    const chatId = String(row.chat_id).trim().replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
    const phoneKey = normalizePhoneDigits(row.customer_phone);
    if (phoneKey) phoneByChat.set(`${row.account_id}\u0000${chatId}`, phoneKey);
  }
  for (const row of rows) {
    const chatId = String(row.chat_id || '').trim().replace(/@(c\.us|s\.whatsapp\.net|lid)$/i, '');
    const resolvedPhone = row.customer_phone || phoneByChat.get(`${row.account_id}\u0000${chatId}`) || '';
    const customerDisplay = formatPhoneNumber(resolvedPhone || row.customer_name);
    const phoneKey = normalizePhoneDigits(resolvedPhone);
    const customerKey = phoneKey ? 'phone:' + phoneKey : chatId ? 'chat:' + chatId : customerDisplay;
    if (!grouped[row.account_id]) grouped[row.account_id] = { accountId: row.account_id, accountName: row.account_name, chats: Object.create(null), allMessages: [] };
    const account = grouped[row.account_id];
    if (!account.chats[customerKey]) account.chats[customerKey] = { name: customerDisplay, phone: resolvedPhone ? formatPhoneNumber(resolvedPhone) : '', chatId, messages: [] };
    else if (!account.chats[customerKey].phone && resolvedPhone) account.chats[customerKey].phone = formatPhoneNumber(resolvedPhone);
    const displayRow = { ...row, customer_name: customerDisplay };
    account.chats[customerKey].messages.push(displayRow);
    account.allMessages.push(displayRow);
  }
  let text = '';
  let totalChats = 0;
  const perAccountStats = {};
  for (const account of Object.values(grouped)) {
    const chats = Object.values(account.chats);
    const all = account.allMessages.slice().sort((a,b) => new Date(a.timestamp)-new Date(b.timestamp));
    text += '\n' + '='.repeat(60) + '\n👤 ممثل المبيعات: ' + account.accountName + '\n👥 عدد العملاء المختلفين في الفترة: ' + chats.length + ' عميل\n';
    if (all.length) {
      text += '⏰ أول رسالة: ' + (all[0].display_time || all[0].timestamp) + (all[0].sender === 'sales' ? ' (صادرة للعميل: ' : ' (واردة من العميل: ') + all[0].customer_name + ')\n';
      text += '⏰ آخر رسالة: ' + (all[all.length-1].display_time || all[all.length-1].timestamp) + (all[all.length-1].sender === 'sales' ? ' (صادرة للعميل: ' : ' (واردة من العميل: ') + all[all.length-1].customer_name + ')\n';
      perAccountStats[account.accountId] = { accountId: account.accountId, accountName: account.accountName, customerCount: chats.length, firstMsg: all[0].display_time || all[0].timestamp,
        lastMsg: all[all.length-1].display_time || all[all.length-1].timestamp };
    }
    text += '='.repeat(60) + '\n\n';
    for (const chat of chats) {
      totalChats++;
      text += '--- محادثة الطالب: ' + chat.name + ' | رقم واتساب: ' + (chat.phone || 'غير متاح') +
        (chat.phone ? '' : ' | معرّف الشات البديل: ' + (chat.chatId || 'غير متاح')) + ' ---\n';
      for (const msg of chat.messages) {
        const sender = msg.sender === 'sales' ? '💼 ' + account.accountName + ' (السيلز)' : '👤 ' + chat.name + ' (العميل)';
        text += '[' + (msg.display_time || msg.timestamp) + '] ' + sender + ': ' + msg.text + '\n';
      }
      text += '\n';
    }
  }
  const firstTimestamp = rows.reduce((earliest, row) => !earliest || new Date(row.timestamp) < new Date(earliest) ? row.timestamp : earliest, null);
  return { text, stats: { accounts: Object.keys(grouped).length, chats: totalChats, messages: rows.length, firstTimestamp, perAccount: perAccountStats } };
}

function buildReportInputManifest(messages = [], audioRows = []) {
  const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const text = Object.create(null);
  for (const row of messages) text[String(row.id)] = digest([row.account_id,row.customer_name,row.customer_phone,row.chat_id,row.sender,row.text,row.timestamp]);
  const audio = Object.create(null);
  for (const row of audioRows) audio[String(row.id)] = digest([row.account_id,row.customer_name,row.customer_phone,row.chat_id,row.sender,row.transcript,row.tone_analysis,row.duration_sec,row.timestamp]);
  return { text, audio };
}

async function getTodayStats(date = null, accountId = null, period = 'today') {
  const [start, end] = getReportRange(period, date);
  const p = getPrisma();
  const retSQL = retentionSql();
  const isDirectM = isDirectChatSql('messages');
  const isDirectA = isDirectChatSql('audio_messages');
  const ckM = customerKeySql('messages');
  const ckA = customerKeySql('audio_messages');
  const chatM = chatKeySql('messages');
  const chatA = chatKeySql('audio_messages');

  const startDt = new Date(start);
  const endDt = new Date(end);

  const accountFilterM = accountId ? Prisma.sql`AND account_id = ${accountId}` : Prisma.sql``;
  const accountFilterA = accountId ? Prisma.sql`AND account_id = ${accountId}` : Prisma.sql``;

  const cte = Prisma.sql`
    WITH raw_messages AS (
      SELECT account_id, account_name, ${Prisma.raw(ckM)} AS phone_key, ${Prisma.raw(chatM)} AS raw_chat_key, sender
      FROM messages
      WHERE timestamp >= ${startDt} AND timestamp < ${endDt} AND ${Prisma.raw(retSQL)} ${accountFilterM} AND ${Prisma.raw(isDirectM)}
      UNION ALL
      SELECT account_id, account_name, ${Prisma.raw(ckA)} AS phone_key, ${Prisma.raw(chatA)} AS raw_chat_key, sender
      FROM audio_messages
      WHERE timestamp >= ${startDt} AND timestamp < ${endDt} AND ${Prisma.raw(retSQL)} ${accountFilterA} AND ${Prisma.raw(isDirectA)}
    ),
    day_messages AS (
      SELECT account_id, account_name,
        COALESCE(MAX(phone_key) OVER (PARTITION BY account_id, COALESCE(raw_chat_key, phone_key)), phone_key, raw_chat_key) AS chat_key, sender
      FROM raw_messages
    )
  `;

  let totals, accounts;
  [totals, accounts] = await Promise.all([
    p.$queryRaw(Prisma.sql`
      ${cte}
      SELECT COUNT(DISTINCT account_id) AS accounts,
             COUNT(DISTINCT (account_id,chat_key)) FILTER (WHERE chat_key IS NOT NULL) AS chats,
             COUNT(*) AS total_messages,
             COUNT(*) FILTER (WHERE sender='sales') AS sales_messages,
             COUNT(*) FILTER (WHERE sender='customer') AS customer_messages
      FROM day_messages
    `),
    p.$queryRaw(Prisma.sql`
      ${cte}
      SELECT account_id,
             MIN(account_name) AS account_name,
             COUNT(DISTINCT chat_key) FILTER (WHERE chat_key IS NOT NULL) AS chats,
             COUNT(*) AS total_messages,
             COUNT(*) FILTER (WHERE sender='sales') AS sales_messages,
             COUNT(*) FILTER (WHERE sender='customer') AS customer_messages
      FROM day_messages
      GROUP BY account_id
      ORDER BY account_name
    `)
  ]);

  const stats = totals[0] || {};
  for (const key of Object.keys(stats)) stats[key] = Number(stats[key]);
  stats.perAccount = Object.fromEntries(accounts.map(row => [row.account_id, {
    accountId: row.account_id, accountName: row.account_name, chats: Number(row.chats), totalMessages: Number(row.total_messages),
    salesMessages: Number(row.sales_messages), customerMessages: Number(row.customer_messages)
  }]));
  return stats;
}

async function saveSalesDailyScores(scores, { date, leadCounts = {}, followupCounts = {}, conversationCounts = {} }) {
  if (!Array.isArray(scores) || !scores.length) return 0;
  const p = getPrisma();
  let saved = 0;
  await p.$transaction(async tx => {
    for (const score of scores) {
      const overall = Number(score.overallScore);
      if (!score.accountId || !Number.isInteger(overall) || overall < 0 || overall > 100) continue;
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO sales_daily_scores (account_id, score_date, account_name, overall_score, improvement, lead_count, followup_count, conversation_count, generated_at)
        VALUES (${score.accountId}, ${date}::date, ${String(score.accountName || '')}, ${overall}, ${String(score.improvement || '').slice(0, 1200)},
          ${leadCounts[score.accountId] || 0}, ${followupCounts[score.accountId] || 0}, ${conversationCounts[score.accountId] || 0}, NOW())
        ON CONFLICT (account_id, score_date) DO UPDATE SET
          account_name = EXCLUDED.account_name,
          overall_score = EXCLUDED.overall_score,
          improvement = EXCLUDED.improvement,
          lead_count = EXCLUDED.lead_count,
          followup_count = EXCLUDED.followup_count,
          conversation_count = EXCLUDED.conversation_count,
          generated_at = NOW()
      `);
      saved++;
    }
  });
  return saved;
}

async function getMonthlySalesScores(month, accountId = null) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) throw new Error('شهر غير صالح');
  const [year, monthNumber] = month.split('-').map(Number);
  const nextMonth = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
  const p = getPrisma();
  if (accountId) {
    return await p.$queryRaw(Prisma.sql`
      SELECT account_id, score_date, account_name, overall_score, improvement, lead_count, followup_count, conversation_count, generated_at
      FROM sales_daily_scores
      WHERE score_date >= ${month + '-01'}::date AND score_date < ${nextMonth}::date AND account_id = ${accountId}
      ORDER BY score_date, account_name
    `);
  }
  return await p.$queryRaw(Prisma.sql`
    SELECT account_id, score_date, account_name, overall_score, improvement, lead_count, followup_count, conversation_count, generated_at
    FROM sales_daily_scores
    WHERE score_date >= ${month + '-01'}::date AND score_date < ${nextMonth}::date
    ORDER BY score_date, account_name
  `);
}

async function clearTodayMessages(date = null, accountId = null) {
  const [start, end] = getCairoDateRange(date);
  const p = getPrisma();
  const retSQL = retentionSql();

  return await p.$transaction(async tx => {
    let files, messages, audio;
    if (accountId) {
      files = await tx.$queryRaw(Prisma.sql`
        SELECT file_path FROM audio_messages WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)} AND ${Prisma.raw(retSQL)} AND account_id = ${accountId}
      `);
      messages = await tx.$queryRaw(Prisma.sql`
        DELETE FROM messages WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)} AND ${Prisma.raw(retSQL)} AND account_id = ${accountId} RETURNING id
      `);
      audio = await tx.$queryRaw(Prisma.sql`
        DELETE FROM audio_messages WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)} AND ${Prisma.raw(retSQL)} AND account_id = ${accountId} RETURNING id
      `);
    } else {
      files = await tx.$queryRaw(Prisma.sql`
        SELECT file_path FROM audio_messages WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)} AND ${Prisma.raw(retSQL)}
      `);
      messages = await tx.$queryRaw(Prisma.sql`
        DELETE FROM messages WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)} AND ${Prisma.raw(retSQL)} RETURNING id
      `);
      audio = await tx.$queryRaw(Prisma.sql`
        DELETE FROM audio_messages WHERE timestamp >= ${new Date(start)} AND timestamp < ${new Date(end)} AND ${Prisma.raw(retSQL)} RETURNING id
      `);
    }
    if (messages.length || audio.length) {
      await bumpDailyReportRevision(tx, accountId || null, getLocalDateString(new Date(start)));
    }
    return {
      messages: messages.length,
      audio: audio.length,
      deleted: messages.length + audio.length,
      audioFiles: files.map(r => r.file_path).filter(Boolean)
    };
  });
}

// حذف البيانات المنتهية الصلاحية؛ سجلات الصوت تتتالى إلى صفوف outbox
async function purgeExpiredData() {
  if (DATA_RETENTION_DAYS >= 36500) {
    console.log('[Retention] Permanent retention active (Never Delete); skipping cleanup.');
    return { messages: 0, audio: 0, audioIds: [], audioFiles: [] };
  }
  const p = getPrisma();

  return await p.$transaction(async tx => {
    const files = await tx.$queryRaw(Prisma.sql`
      SELECT id, file_path FROM audio_messages WHERE timestamp < NOW() - ${RETENTION_SQL_INTERVAL}
    `);
    const messages = await tx.$queryRaw(Prisma.sql`
      DELETE FROM messages WHERE timestamp < NOW() - ${RETENTION_SQL_INTERVAL} RETURNING account_id, timestamp
    `);
    const audio = await tx.$queryRaw(Prisma.sql`
      DELETE FROM audio_messages WHERE timestamp < NOW() - ${RETENTION_SQL_INTERVAL} RETURNING account_id, timestamp
    `);
    const touched = new Set([...messages, ...audio].map(row => `${row.account_id}\u0000${getLocalDateString(new Date(row.timestamp))}`));
    for (const item of touched) {
      const [accountId, date] = item.split('\u0000');
      await bumpDailyReportRevision(tx, accountId, date);
    }
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM daily_report_cache
      WHERE generated_at < NOW() - ${RETENTION_SQL_INTERVAL}
        OR report_date <= to_char((NOW() - ${RETENTION_SQL_INTERVAL})::date, 'YYYY-MM-DD')
    `);
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM daily_report_revisions WHERE report_date < to_char((NOW() - ${RETENTION_PLUS_1_SQL})::date, 'YYYY-MM-DD')
    `);
    await tx.$executeRaw(Prisma.sql`
      DELETE FROM gemini_usage WHERE occurred_at < NOW() - INTERVAL '30 days'
    `);
    return {
      messages: messages.length,
      audio: audio.length,
      audioIds: files.map(row => String(row.id)),
      audioFiles: files.map(row => row.file_path).filter(Boolean)
    };
  });
}

const UPTIME_BUCKET_MS = 5 * 60000;
async function recordAccountUptime(accountId, at = Date.now()) {
  const p = getPrisma();
  if (!p || !accountId) return;
  const bucket = new Date(Math.floor(Number(at) / UPTIME_BUCKET_MS) * UPTIME_BUCKET_MS);
  await p.$executeRaw(Prisma.sql`INSERT INTO account_uptime (account_id, bucket_at) VALUES (${String(accountId)}, ${bucket}) ON CONFLICT DO NOTHING`);
}
// الفترات اللي البرنامج كان متصل فيها: Map(accountId → Set(بداية كل 5 دقايق بالـ ms)) + أول تسجيل لكل حساب
async function getAccountUptime(fromIso, toIso) {
  const p = getPrisma();
  const result = { buckets: new Map(), firstAt: new Map(), bucketMs: UPTIME_BUCKET_MS };
  if (!p) return result;
  const [rows, firsts] = await Promise.all([
    p.$queryRaw(Prisma.sql`SELECT account_id, bucket_at FROM account_uptime WHERE bucket_at >= ${new Date(Date.parse(fromIso) - UPTIME_BUCKET_MS)} AND bucket_at < ${new Date(toIso)}`),
    p.$queryRaw(Prisma.sql`SELECT account_id, MIN(bucket_at) AS first_at FROM account_uptime GROUP BY account_id`)
  ]);
  for (const r of rows) {
    if (!result.buckets.has(r.account_id)) result.buckets.set(r.account_id, new Set());
    result.buckets.get(r.account_id).add(new Date(r.bucket_at).getTime());
  }
  for (const r of firsts) result.firstAt.set(r.account_id, new Date(r.first_at).getTime());
  return result;
}

async function recordSalesChatSeen(accountId, chatId, unreadCount = 0, seenAt = new Date().toISOString()) {
  if (!accountId || !chatId) return;
  // seen_at يتحرك فقط لما السيلز يفتح الشات فعلًا (unread = 0). زيادة العداد عند وصول رسالة جديدة
  // كانت تُسجَّل كـ "قراءة" فيظهر كل شيء مقروءًا دائمًا.
  const unread = Math.max(0, Number(unreadCount) || 0);
  const seenTime = new Date(seenAt);
  const effectiveSeen = Number.isFinite(seenTime.getTime()) ? new Date(Math.min(seenTime.getTime(), Date.now())) : new Date();
  await getPrisma().$executeRaw(Prisma.sql`
    INSERT INTO sales_chat_seen (account_id, chat_id, seen_at, unread_count)
    VALUES (${accountId}, ${chatId}, ${unread === 0 ? effectiveSeen : new Date(0)}, ${unread})
    ON CONFLICT (account_id, chat_id)
    DO UPDATE SET
      seen_at = CASE WHEN EXCLUDED.unread_count = 0 THEN GREATEST(sales_chat_seen.seen_at, EXCLUDED.seen_at) ELSE sales_chat_seen.seen_at END,
      unread_count = EXCLUDED.unread_count
  `);
}

// ملف الطالب + تقييم الشات مع سيلز معين (accountId)، أو آخر تقييم لو مفيش سيلز محدد
async function getCustomerProfile(chatId, accountId = null) {
  if (!chatId) return null;
  const accountFilter = accountId ? Prisma.sql`AND account_id = ${accountId}` : Prisma.sql``;
  const [rows, qcRows] = await Promise.all([
    getPrisma().$queryRaw(Prisma.sql`
      SELECT chat_id, customer_phone, customer_name, first_account_name, last_account_name,
             first_contact_at, last_contact_at, brief, status, updated_at
      FROM customer_profiles WHERE chat_id = ${chatId}
    `),
    getPrisma().$queryRaw(Prisma.sql`
      SELECT account_id, account_name, qc_score, qc_payload, qc_evaluated_at, qc_source_at, playbook_version, disputed_at, dispute_note, disputed_by
      FROM chat_qc WHERE chat_id = ${chatId} ${accountFilter}
      ORDER BY qc_evaluated_at DESC NULLS LAST LIMIT 1
    `)
  ]);
  const profile = rows[0] || null, qc = qcRows[0] || null;
  if (!profile && !qc) return null;
  return {
    ...(profile || { chat_id: chatId }),
    account_id: qc ? qc.account_id : (accountId || null),
    qc_account_name: qc ? qc.account_name : null,
    qc_score: qc ? qc.qc_score : null, qc_payload: qc ? qc.qc_payload : null,
    qc_evaluated_at: qc ? qc.qc_evaluated_at : null, qc_source_at: qc ? qc.qc_source_at : null,
    playbook_version: qc ? qc.playbook_version : null,
    disputed_at: qc ? qc.disputed_at : null, dispute_note: qc ? qc.dispute_note : null, disputed_by: qc ? qc.disputed_by : null
  };
}

async function saveCustomerProfile({ chatId, customerPhone, customerName, firstAccountName, lastAccountName, brief, status = 'active' }) {
  if (!chatId) return null;
  const rows = await getPrisma().$queryRaw(Prisma.sql`
    INSERT INTO customer_profiles (
      chat_id, customer_phone, customer_name, first_account_name, last_account_name,
      first_contact_at, last_contact_at, brief, status, updated_at
    )
    VALUES (${chatId}, ${customerPhone || null}, ${customerName || null}, ${firstAccountName || null}, ${lastAccountName || null}, NOW(), NOW(), ${brief || ''}, ${status}, NOW())
    ON CONFLICT (chat_id) DO UPDATE SET
      customer_phone = COALESCE(EXCLUDED.customer_phone, customer_profiles.customer_phone),
      customer_name = COALESCE(EXCLUDED.customer_name, customer_profiles.customer_name),
      last_account_name = COALESCE(EXCLUDED.last_account_name, customer_profiles.last_account_name),
      last_contact_at = NOW(),
      brief = EXCLUDED.brief,
      status = EXCLUDED.status,
      updated_at = NOW()
    RETURNING *
  `);
  return rows[0] || null;
}

/** حفظ تقييم QC للشات (مرتبط بملف الطالب). qcSourceAt = توقيت آخر رسالة شملها التقييم. */
async function saveChatQc({ chatId, accountId, accountName = null, qc, qcSourceAt }) {
  if (!chatId || !qc || !accountId) return null;
  const score = qc.evidenceStatus === 'insufficient' ? null : Math.max(0, Math.min(100, Math.round(Number(qc.overallScore) || 0)));
  const rows = await getPrisma().$queryRaw(Prisma.sql`
    INSERT INTO chat_qc (account_id, chat_id, account_name, qc_score, qc_payload, qc_evaluated_at, qc_source_at, playbook_version)
    VALUES (${accountId}, ${chatId}, ${accountName || null}, ${score}, ${JSON.stringify(qc)}::jsonb, NOW(), ${qcSourceAt ? new Date(qcSourceAt) : null}, ${PLAYBOOK_VERSION})
    ON CONFLICT (account_id, chat_id) DO UPDATE SET
      account_name = COALESCE(EXCLUDED.account_name, chat_qc.account_name),
      qc_score = EXCLUDED.qc_score, qc_payload = EXCLUDED.qc_payload,
      qc_evaluated_at = NOW(), qc_source_at = EXCLUDED.qc_source_at, playbook_version = EXCLUDED.playbook_version,
      disputed_at = NULL
    RETURNING chat_id, qc_score, qc_evaluated_at
  `);
  await getPrisma().$executeRaw(Prisma.sql`
    UPDATE qc_feedback SET new_score = ${score}, resolved_at = NOW()
    WHERE account_id = ${accountId} AND chat_id = ${chatId} AND resolved_at IS NULL
  `);
  return rows[0] || null;
}

/** المدير قال "التقييم ده غلط": يطلع من المتوسط ويتقيّم تاني في الدورة الجاية بملاحظته. */
async function disputeChatQc({ chatId, accountId, note = '', userName = '' }) {
  if (!chatId || !accountId) return null;
  const cleanNote = String(note || '').trim().slice(0, 1000);
  const rows = await getPrisma().$queryRaw(Prisma.sql`
    UPDATE chat_qc SET disputed_at = NOW(), dispute_note = ${cleanNote || null}, disputed_by = ${userName || null}, qc_source_at = NULL
    WHERE account_id = ${accountId} AND chat_id = ${chatId}
    RETURNING qc_score
  `);
  if (!rows.length) return null;
  await getPrisma().$executeRaw(Prisma.sql`
    INSERT INTO qc_feedback (account_id, chat_id, user_name, note, old_score)
    VALUES (${accountId}, ${chatId}, ${userName || null}, ${cleanNote || null}, ${rows[0].qc_score})
  `);
  return { oldScore: rows[0].qc_score };
}

/** دقة التقييم: كام تقييم المديرين قالوا عليه غلط، واتغير قد إيه بعد إعادة التقييم. */
async function getQcFeedbackStats(days = 30) {
  const since = new Date(Date.now() - Math.max(1, Number(days) || 30) * 86400000);
  const [[totals], recent] = await Promise.all([
    getPrisma().$queryRaw(Prisma.sql`
      SELECT (SELECT COUNT(*)::int FROM chat_qc WHERE qc_evaluated_at >= ${since}) AS evaluated,
             COUNT(*)::int AS disputed,
             COUNT(*) FILTER (WHERE resolved_at IS NULL)::int AS pending,
             ROUND(AVG(ABS(new_score - old_score)) FILTER (WHERE new_score IS NOT NULL AND old_score IS NOT NULL))::int AS avg_change
      FROM qc_feedback WHERE created_at >= ${since}`),
    getPrisma().$queryRaw(Prisma.sql`
      SELECT f.chat_id, f.account_id, c.account_name, f.user_name, f.note, f.old_score, f.new_score, f.created_at, f.resolved_at
      FROM qc_feedback f LEFT JOIN chat_qc c ON c.chat_id = f.chat_id AND c.account_id = f.account_id
      WHERE f.created_at >= ${since} ORDER BY f.created_at DESC LIMIT 30`)
  ]);
  return { ...totals, recent };
}

// ─── الرسايل الممسوحة والمتعدلة ─────────────────────────────────────────────────
async function recordMessageChange({ accountId, chatId = null, messageId, kind, newText = null, at = null }) {
  if (!accountId || !messageId || !['deleted', 'edited'].includes(kind)) return null;
  const [orig] = await getPrisma().$queryRaw(Prisma.sql`
    SELECT chat_id, sender, text, customer_name, account_name FROM messages WHERE account_id = ${accountId} AND message_id = ${messageId} LIMIT 1
  `);
  // رسالة مش متسجلة عندنا أصلًا (اتمسحت قبل ما البرنامج يشتغل) → مفيش حاجة نقارنها
  if (!orig) return null;
  const oldText = orig.text;
  const clean = newText === null || newText === undefined ? null : String(newText).trim();
  if (kind === 'edited' && (!clean || clean === String(oldText || '').trim())) return null;
  const [dup] = await getPrisma().$queryRaw(Prisma.sql`
    SELECT id FROM message_changes WHERE account_id = ${accountId} AND message_id = ${messageId} AND kind = ${kind}
      AND COALESCE(new_text, '') = ${clean || ''} LIMIT 1
  `);
  if (dup) return null;
  const changedAt = at ? new Date(at) : new Date();
  const [row] = await getPrisma().$queryRaw(Prisma.sql`
    INSERT INTO message_changes (account_id, chat_id, message_id, kind, sender, old_text, new_text, changed_at)
    VALUES (${accountId}, ${chatId || orig?.chat_id || null}, ${messageId}, ${kind}, ${orig?.sender || null}, ${oldText}, ${clean}, ${isNaN(changedAt) ? new Date() : changedAt})
    RETURNING id, chat_id, sender, old_text, new_text, changed_at
  `);
  return row ? { ...row, customerName: orig?.customer_name || '', accountName: orig?.account_name || '' } : null;
}

async function getMessageChanges({ chatId, accountIds = null }) {
  if (!chatId) return [];
  const accountFilter = Array.isArray(accountIds) ? Prisma.sql`AND account_id IN (${Prisma.join(accountIds.length ? accountIds : ['__none__'])})` : Prisma.sql``;
  return await getPrisma().$queryRaw(Prisma.sql`
    SELECT account_id, message_id, kind, sender, old_text, new_text, changed_at FROM message_changes
    WHERE chat_id = ${chatId} ${accountFilter} ORDER BY changed_at
  `);
}

// ─── تنبيهات المدير ────────────────────────────────────────────────────────────
async function createManagerAlert({ kind, accountId = null, accountName = null, chatId = null, dedupeKey, title, detail = '' }) {
  if (!kind || !dedupeKey || !title) return null;
  const rows = await getPrisma().$queryRaw(Prisma.sql`
    INSERT INTO manager_alerts (kind, account_id, account_name, chat_id, dedupe_key, title, detail)
    VALUES (${kind}, ${accountId}, ${accountName}, ${chatId}, ${String(dedupeKey).slice(0, 500)}, ${title}, ${String(detail || '').slice(0, 2000)})
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING id
  `);
  return rows[0] || null;
}

async function getManagerAlerts({ accountIds = null, limit = 50 } = {}) {
  const accountFilter = Array.isArray(accountIds) ? Prisma.sql`WHERE account_id IN (${Prisma.join(accountIds.length ? accountIds : ['__none__'])})` : Prisma.sql``;
  return await getPrisma().$queryRaw(Prisma.sql`
    SELECT id::text AS id, kind, account_id, account_name, chat_id, title, detail, created_at FROM manager_alerts
    ${accountFilter} ORDER BY created_at DESC LIMIT ${Math.max(1, Math.min(200, Number(limit) || 50))}
  `);
}

/** التنبيهات اللي لسه متبعتتش: بتتبعت مرة واحدة وبتتعلم إنها اتبعتت في نفس الخطوة. */
async function takeUnsentAlerts() {
  return await getPrisma().$queryRaw(Prisma.sql`
    UPDATE manager_alerts SET sent_at = NOW()
    WHERE id IN (SELECT id FROM manager_alerts WHERE sent_at IS NULL ORDER BY id LIMIT 50)
    RETURNING id::text AS id, kind, account_id, account_name, chat_id, title, detail, created_at
  `);
}

/** طلاب قالوا هيدفعوا وآخر رسالة في الشات منهم ومحدش رد عليها من أكتر من minutes دقيقة (آخر 24 ساعة). */
// ─── سحب شات كامل من واتساب ─────────────────────────────────────────────────────
/** يطلب سحب الشات، إلا لو فيه طلب لسه شغال أو اتسحب بنجاح من أقل من freshMinutes دقيقة. */
async function requestChatSync({ accountId, chatId, requestedBy = null, freshMinutes = 0 }) {
  if (!accountId || !chatId) return null;
  const [last] = await getPrisma().$queryRaw(Prisma.sql`
    SELECT id::text AS id, status, created_at, done_at FROM chat_sync_requests
    WHERE account_id = ${accountId} AND chat_id = ${chatId} ORDER BY id DESC LIMIT 1
  `);
  if (last && (last.status === 'pending' || last.status === 'running') && Date.now() - new Date(last.created_at).getTime() < 15 * 60000) return { id: last.id, existing: true };
  if (last && last.status === 'done' && freshMinutes > 0 && Date.now() - new Date(last.done_at).getTime() < freshMinutes * 60000) return { id: last.id, fresh: true };
  const [row] = await getPrisma().$queryRaw(Prisma.sql`
    INSERT INTO chat_sync_requests (account_id, chat_id, requested_by) VALUES (${accountId}, ${chatId}, ${requestedBy}) RETURNING id::text AS id
  `);
  return { id: row.id, created: true };
}

async function getChatSyncStatus({ accountId, chatId }) {
  const [row] = await getPrisma().$queryRaw(Prisma.sql`
    SELECT id::text AS id, status, result, created_at, done_at FROM chat_sync_requests
    WHERE account_id = ${accountId} AND chat_id = ${chatId} ORDER BY id DESC LIMIT 1
  `);
  return row || null;
}

/** البرنامج بياخد الطلبات الجديدة للحسابات اللي مفتوحة عنده. */
async function takeChatSyncRequests(accountIds = []) {
  if (!accountIds.length) return [];
  return await getPrisma().$queryRaw(Prisma.sql`
    UPDATE chat_sync_requests SET status = 'running', started_at = NOW()
    WHERE id IN (
      SELECT id FROM chat_sync_requests
      WHERE (status = 'pending' OR (status = 'running' AND started_at < NOW() - INTERVAL '15 minutes'))
        AND account_id IN (${Prisma.join(accountIds)})
      ORDER BY id LIMIT 3
    )
    RETURNING id::text AS id, account_id, chat_id
  `);
}

async function finishChatSync(id, { error = null, result = null } = {}) {
  await getPrisma().$executeRaw(Prisma.sql`
    UPDATE chat_sync_requests SET status = ${error ? 'error' : 'done'}, done_at = NOW(),
      result = ${JSON.stringify(error ? { error: String(error) } : (result || {}))}::jsonb
    WHERE id = ${BigInt(id)}
  `);
}

async function getCommittedWaitingChats(minutes = 20) {
  const olderThan = new Date(Date.now() - Math.max(1, Number(minutes) || 20) * 60000);
  const since = new Date(Date.now() - 24 * 3600000);
  return await getPrisma().$queryRaw(Prisma.sql`
    WITH last_msg AS (
      SELECT DISTINCT ON (chat_id, account_id) chat_id, account_id, sender, timestamp, customer_name, customer_phone FROM (
        SELECT chat_id, account_id, sender, timestamp, customer_name, customer_phone FROM messages WHERE timestamp >= ${since} AND chat_id IS NOT NULL
        UNION ALL
        SELECT chat_id, account_id, sender, timestamp, customer_name, customer_phone FROM audio_messages WHERE timestamp >= ${since} AND chat_id IS NOT NULL
      ) x ORDER BY chat_id, account_id, timestamp DESC
    )
    SELECT l.chat_id, l.account_id, c.account_name, l.timestamp AS last_at, l.customer_name, l.customer_phone, c.qc_payload->'deal'->>'evidence' AS evidence
    FROM last_msg l JOIN chat_qc c ON c.chat_id = l.chat_id AND c.account_id = l.account_id
    WHERE l.sender <> 'sales' AND l.timestamp < ${olderThan} AND c.qc_payload->'deal'->>'status' = 'committed'
  `);
}

/**
 * الشاتات التي تحتاج تقييم QC: فيها رسائل بعد آخر تقييم، أو تقييمها بمرجع قديم.
 * يرجع chat_id + الحساب + توقيت آخر رسالة، مرتبة بالأحدث، بحد أقصى limit (لحماية السيرفر والتكلفة).
 */
async function getChatsNeedingQc({ since, limit = 200 } = {}) {
  const sinceDate = since ? new Date(since) : new Date(Date.now() - 24 * 60 * 60 * 1000);
  return await getPrisma().$queryRaw(Prisma.sql`
    WITH recent AS (
      SELECT chat_id, account_id, MAX(timestamp) AS last_at FROM (
        SELECT chat_id, account_id, timestamp FROM messages WHERE timestamp >= ${sinceDate} AND chat_id IS NOT NULL
        UNION ALL
        SELECT chat_id, account_id, timestamp FROM audio_messages WHERE timestamp >= ${sinceDate} AND chat_id IS NOT NULL
      ) activity
      WHERE chat_id NOT LIKE '%@g.us' AND chat_id NOT LIKE '%@broadcast' AND chat_id NOT LIKE '%@newsletter' AND ${Prisma.raw(excludedChatSql('activity'))}
      GROUP BY chat_id, account_id
    )
    SELECT r.chat_id, r.account_id, r.last_at
    FROM recent r
    LEFT JOIN chat_qc cp ON cp.chat_id = r.chat_id AND cp.account_id = r.account_id
    WHERE r.account_id IS NOT NULL AND (cp.chat_id IS NULL OR cp.qc_source_at IS NULL OR cp.qc_source_at < r.last_at
      -- تقييمات قديمة من قبل إضافة حالة الصفقة → تتقيّم تاني
      OR (cp.qc_payload IS NOT NULL AND (cp.qc_payload->'deal' IS NULL OR cp.qc_payload->'conduct' IS NULL)))
      -- استنى تفريغ الفويسات الحديثة (آخر ساعتين) قبل التقييم، عشان الحكم يكون على الكلام كله.
      AND NOT EXISTS (
        SELECT 1 FROM audio_messages a JOIN audio_job_outbox o ON o.audio_id = a.id
        WHERE a.chat_id = r.chat_id AND a.account_id = r.account_id AND a.transcript IS NULL AND o.payload <> '{}'::jsonb
          AND a.timestamp >= NOW() - INTERVAL '2 hours'
      )
    ORDER BY r.last_at DESC
    LIMIT ${Math.max(1, Math.min(1000, Number(limit) || 200))}
  `);
}

/** ملخص QC لكل سيلز في فترة: متوسط الدرجات، توزيع المراحل، وأكثر المخالفات تكرارًا. */
async function getQcSummary({ since, accountIds = null } = {}) {
  const sinceDate = since ? new Date(since) : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const accountFilter = Array.isArray(accountIds) ? Prisma.sql`AND cp.account_id IN (${Prisma.join(accountIds.length ? accountIds : ['__none__'])})` : Prisma.sql``;
  const rows = await getPrisma().$queryRaw(Prisma.sql`
    SELECT cp.chat_id, cp.account_id, COALESCE(cp.account_name, pr.last_account_name) AS last_account_name, pr.customer_name, pr.customer_phone,
           CASE WHEN cp.disputed_at IS NULL THEN cp.qc_score END AS qc_score, cp.qc_payload, cp.qc_evaluated_at
    FROM chat_qc cp
    LEFT JOIN customer_profiles pr ON pr.chat_id = cp.chat_id
    WHERE cp.qc_evaluated_at >= ${sinceDate} AND cp.qc_payload IS NOT NULL ${accountFilter} AND ${Prisma.raw(excludedChatSql('cp'))}
    ORDER BY cp.qc_evaluated_at DESC
    LIMIT 2000
  `);
  const byAccount = {};
  for (const row of rows) {
    const id = row.account_id || row.last_account_name || 'unknown';
    const acc = byAccount[id] || (byAccount[id] = { accountId: id, accountName: row.last_account_name || id, chats: 0, scored: 0, scoreSum: 0, violations: {}, stages: {}, noNextStep: 0, lowestChats: [], packages: {}, wrongPrices: 0, unanswered: 0 });
    const qc = row.qc_payload || {};
    acc.chats++;
    if (row.qc_score !== null && row.qc_score !== undefined) { acc.scored++; acc.scoreSum += row.qc_score; }
    for (const v of qc.violations || []) acc.violations[v.code] = (acc.violations[v.code] || 0) + 1;
    acc.stages[qc.journeyStage || 0] = (acc.stages[qc.journeyStage || 0] || 0) + 1;
    if (qc.evidenceStatus !== 'insufficient' && !(qc.nextStep && qc.nextStep.defined)) acc.noNextStep++;
    if (qc.packageDiscussed && !['none', 'unclear'].includes(qc.packageDiscussed)) acc.packages[qc.packageDiscussed] = (acc.packages[qc.packageDiscussed] || 0) + 1;
    if (qc.priceCorrect === false) acc.wrongPrices++;
    acc.unanswered += (qc.unansweredQuestions || []).filter(q => q.status !== 'answered').length;
    if (row.qc_score !== null && row.qc_score !== undefined) acc.lowestChats.push({ chatId: row.chat_id, customer: row.customer_name || row.customer_phone, score: row.qc_score, summary: qc.summary || '' });
  }
  return Object.values(byAccount).map(acc => ({
    ...acc,
    averageScore: acc.scored ? Math.round(acc.scoreSum / acc.scored) : null,
    lowestChats: acc.lowestChats.sort((a, b) => a.score - b.score).slice(0, 5),
    scoreSum: undefined
  }));
}

/**
 * كل الأسئلة اللي الطلاب سألوها والسيلز مجاوبش عليها صح، أو إجابتها مش موجودة في الـ Playbook.
 * مستخرجة من تقييم QC المحفوظ لكل شات (بدون أي طلب لـ Gemini).
 */
async function getUnansweredQuestions({ since, until = null, accountIds = null, onlyMissingFromPlaybook = false, limit = 500 } = {}) {
  const sinceDate = since ? new Date(since) : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const accountFilter = Array.isArray(accountIds) ? Prisma.sql`AND cp.account_id IN (${Prisma.join(accountIds.length ? accountIds : ['__none__'])})` : Prisma.sql``;
  const playbookFilter = onlyMissingFromPlaybook ? Prisma.sql`AND COALESCE((q.item->>'inPlaybook')::boolean, false) = false` : Prisma.sql``;
  const rows = await getPrisma().$queryRaw(Prisma.sql`
    SELECT cp.chat_id, cp.account_id, COALESCE(cp.account_name, pr.last_account_name) AS last_account_name, pr.customer_name, pr.customer_phone, cp.qc_evaluated_at,
           q.item->>'question' AS question, q.item->>'time' AS asked_time, q.item->>'askedBy' AS asked_by,
           q.item->>'status' AS status, q.item->>'salesReply' AS sales_reply,
           COALESCE((q.item->>'inPlaybook')::boolean, false) AS in_playbook, q.item->>'playbookAnswer' AS playbook_answer
    FROM chat_qc cp
    LEFT JOIN customer_profiles pr ON pr.chat_id = cp.chat_id
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(cp.qc_payload->'unansweredQuestions', '[]'::jsonb)) AS q(item)
    WHERE cp.qc_evaluated_at >= ${sinceDate} ${until ? Prisma.sql`AND cp.qc_evaluated_at < ${new Date(until)}` : Prisma.sql``} ${accountFilter} ${playbookFilter}
    ORDER BY cp.qc_evaluated_at DESC
    LIMIT ${Math.max(1, Math.min(2000, Number(limit) || 500))}
  `);
  return rows.map(row => ({
    chatId: row.chat_id, accountId: row.account_id, accountName: row.last_account_name || row.account_id || '',
    customer: realCustomerName(row.customer_name, row.chat_id) || formatPhoneNumber(row.customer_phone) || 'رقم غير معروف',
    customerPhone: row.customer_phone && !String(row.chat_id || '').startsWith(String(row.customer_phone).replace(/\D/g, '') + '@lid') ? formatPhoneNumber(row.customer_phone) : '',
    question: row.question, askedTime: row.asked_time || '', askedBy: row.asked_by || 'unknown',
    status: row.status, salesReply: row.sales_reply || '', inPlaybook: row.in_playbook, playbookAnswer: row.playbook_answer || '',
    evaluatedAt: row.qc_evaluated_at
  }));
}

/** كل الشاتات اللي كان فيها نشاط في الفترة ومعاها تقييم QC — مصدر بطاقات التقرير الجديد. */
async function getQcChats({ since, until = null, accountIds = null, limit = 1000 } = {}) {
  const sinceDate = since ? new Date(since) : new Date(Date.now() - 24 * 60 * 60 * 1000);
  const untilDate = until ? new Date(until) : new Date(Date.now() + 60000);
  const accountFilter = Array.isArray(accountIds) ? Prisma.sql`AND cp.account_id IN (${Prisma.join(accountIds.length ? accountIds : ['__none__'])})` : Prisma.sql``;
  const rows = await getPrisma().$queryRaw(Prisma.sql`
    WITH active AS (
      SELECT chat_id, account_id, MAX(timestamp) AS last_at, COUNT(*)::int AS msgs FROM (
        SELECT chat_id, account_id, timestamp FROM messages WHERE timestamp >= ${sinceDate} AND timestamp < ${untilDate} AND chat_id IS NOT NULL
        UNION ALL
        SELECT chat_id, account_id, timestamp FROM audio_messages WHERE timestamp >= ${sinceDate} AND timestamp < ${untilDate} AND chat_id IS NOT NULL
      ) x GROUP BY chat_id, account_id
    )
    SELECT cp.chat_id, cp.account_id, COALESCE(cp.account_name, pr.last_account_name) AS last_account_name, pr.customer_name, pr.customer_phone,
           CASE WHEN cp.disputed_at IS NULL THEN cp.qc_score END AS qc_score, cp.qc_payload, cp.qc_evaluated_at, cp.disputed_at, a.last_at, a.msgs
    FROM active a
    JOIN chat_qc cp ON cp.chat_id = a.chat_id AND cp.account_id = a.account_id
    LEFT JOIN customer_profiles pr ON pr.chat_id = cp.chat_id
    WHERE cp.qc_payload IS NOT NULL ${accountFilter}
    ORDER BY cp.qc_score ASC NULLS LAST, a.last_at DESC
    LIMIT ${Math.max(1, Math.min(5000, Number(limit) || 1000))}
  `);
  return rows.map(row => ({
    chatId: row.chat_id, accountId: row.account_id, accountName: row.last_account_name || row.account_id || '',
    customer: realCustomerName(row.customer_name, row.chat_id) || formatPhoneNumber(row.customer_phone) || 'رقم غير معروف',
    customerPhone: row.customer_phone && !String(row.chat_id || '').startsWith(String(row.customer_phone).replace(/\D/g, '') + '@lid') ? formatPhoneNumber(row.customer_phone) : '',
    score: row.qc_score === null || row.qc_score === undefined ? null : Number(row.qc_score),
    qc: row.qc_payload || {}, lastAt: row.last_at, messagesInPeriod: Number(row.msgs) || 0,
    disputed: Boolean(row.disputed_at)
  }));
}

/** عدد الشاتات النشطة في الفترة اللي لسه متقيّمتش أو اتغيرت بعد آخر تقييم. */
// أول رسالة اتسجلت لكل حساب (بداية المراقبة) — الأيام قبلها مش غياب.
async function getAccountsFirstActivity() {
  const rows = await getPrisma().$queryRaw`
    SELECT account_id, MIN(timestamp) AS first_at FROM (
      SELECT account_id, timestamp FROM messages
      UNION ALL SELECT account_id, timestamp FROM audio_messages
    ) t GROUP BY account_id`;
  return new Map(rows.map(r => [r.account_id, new Date(r.first_at).getTime()]));
}

async function countChatsPendingQc({ since, until = null, accountIds = null } = {}) {
  const sinceDate = since ? new Date(since) : new Date(Date.now() - 24 * 60 * 60 * 1000);
  const untilDate = until ? new Date(until) : new Date(Date.now() + 60000);
  const accountFilter = Array.isArray(accountIds) ? Prisma.sql`AND account_id IN (${Prisma.join(accountIds.length ? accountIds : ['__none__'])})` : Prisma.sql``;
  const [row] = await getPrisma().$queryRaw(Prisma.sql`
    WITH active AS (
      SELECT chat_id, account_id, MAX(timestamp) AS last_at FROM (
        SELECT chat_id, account_id, timestamp FROM messages WHERE timestamp >= ${sinceDate} AND timestamp < ${untilDate} AND chat_id IS NOT NULL
        UNION ALL
        SELECT chat_id, account_id, timestamp FROM audio_messages WHERE timestamp >= ${sinceDate} AND timestamp < ${untilDate} AND chat_id IS NOT NULL
      ) x
      WHERE chat_id NOT LIKE '%@g.us' AND chat_id NOT LIKE '%@broadcast' AND chat_id NOT LIKE '%@newsletter' AND account_id IS NOT NULL ${accountFilter} AND ${Prisma.raw(excludedChatSql('x'))}
      GROUP BY chat_id, account_id
    )
    SELECT COUNT(*)::int AS pending FROM active a
    LEFT JOIN chat_qc cp ON cp.chat_id = a.chat_id AND cp.account_id = a.account_id
    WHERE cp.chat_id IS NULL OR cp.qc_source_at IS NULL OR cp.qc_source_at < a.last_at OR (cp.qc_payload IS NOT NULL AND (cp.qc_payload->'deal' IS NULL OR cp.qc_payload->'conduct' IS NULL))
  `);
  return Number(row?.pending) || 0;
}

/** صفوف تصدير كل الرسايل والفويسات (لتحليل خارجي في Excel). بتتقرا على دفعات عشان متتقلش على السيرفر. */
async function exportMessagesCsvRows({ since = null, until = null, accountIds = null, afterTs = null, afterKey = '', limit = 5000 } = {}) {
  const sinceDate = since ? new Date(since) : new Date(0);
  const untilDate = until ? new Date(until) : new Date(Date.now() + 60000);
  const accountFilter = Array.isArray(accountIds) ? Prisma.sql`AND account_id IN (${Prisma.join(accountIds.length ? accountIds : ['__none__'])})` : Prisma.sql``;
  const cursor = afterTs ? Prisma.sql`AND (timestamp, k) > (${new Date(afterTs)}::timestamptz, ${afterKey})` : Prisma.sql``;
  return await getPrisma().$queryRaw(Prisma.sql`
    SELECT * FROM (
      SELECT 't' || id AS k, account_id, account_name, customer_name, customer_phone, chat_id, sender,
             'نص' AS kind, text AS content, NULL::int AS duration_sec, NULL::text AS tone, timestamp
      FROM messages
      UNION ALL
      SELECT 'a' || id AS k, account_id, account_name, customer_name, customer_phone, chat_id, sender,
             'فويس' AS kind, transcript AS content, duration_sec, tone_analysis AS tone, timestamp
      FROM audio_messages
    ) x
    WHERE timestamp >= ${sinceDate} AND timestamp < ${untilDate}
      AND chat_id IS NOT NULL AND chat_id NOT LIKE '%@g.us' AND chat_id NOT LIKE '%@broadcast' AND chat_id NOT LIKE '%@newsletter'
      AND ${Prisma.raw(excludedChatSql('x'))}
      ${accountFilter} ${cursor}
    ORDER BY timestamp, k
    LIMIT ${Math.max(1, Math.min(20000, Number(limit) || 5000))}
  `);
}

async function getActiveChatsForDate(dateStr) {
  const p = getPrisma();
  const [start, end] = getCairoDateRange(dateStr);
  return await p.$queryRaw(Prisma.sql`
    SELECT DISTINCT chat_id, customer_name, customer_phone, account_name
    FROM (
      SELECT chat_id, customer_name, customer_phone, account_name, timestamp
      FROM messages WHERE timestamp >= ${new Date(start)} AND timestamp <= ${new Date(end)} AND chat_id IS NOT NULL
      UNION ALL
      SELECT chat_id, customer_name, customer_phone, account_name, timestamp
      FROM audio_messages WHERE timestamp >= ${new Date(start)} AND timestamp <= ${new Date(end)} AND chat_id IS NOT NULL
    ) active_today
  `);
}

const filtered = fn => async (...args) => withoutExcluded(await fn(...args));
module.exports = {
  setExcludedPhones, isExcludedChat, withoutExcluded,
  initialize, close, setAudioTimestampCutoff, saveMessage, captureAudio,
  pendingAudioJobs, publishedAudioJobs, discardAudioJobsBefore, markAudioJobPublished,
  completeAudioJob, markAudioJobForRetry, getAudioJobState, updateAudioFilePath, updateAudioTranscript,
  getAudioMessages: filtered(getAudioMessages), getCustomerNumbers: filtered(getCustomerNumbers), getTodayMessages: filtered(getTodayMessages),
  formatMessagesForGemini, buildReportInputManifest, getTodayStats, clearTodayMessages, purgeExpiredData,
  getLocalDateString, getPool, formatPhoneNumber, getCairoMonthStart, getReportRange, parseRangePeriod, MAX_RANGE_DAYS, realCustomerName, isNonCustomerChatId, updateCustomerPhoneForChat,
  getDailyReportRevision, getCachedDailyReport, storeDailyReportCache,
  recordGeminiUsage, REPORT_PROMPT_VERSION, getLeadFollowupContacts, saveSalesDailyScores, getMonthlySalesScores,
  DATA_RETENTION_DAYS, DATA_RETENTION_MS,
  recordSalesChatSeen, recordAccountUptime, getAccountUptime, getCustomerProfile, saveCustomerProfile, getActiveChatsForDate: filtered(getActiveChatsForDate),
  saveChatQc, getChatsNeedingQc: filtered(getChatsNeedingQc), getQcSummary, getUnansweredQuestions: filtered(getUnansweredQuestions), getQcChats: filtered(getQcChats), exportMessagesCsvRows, countChatsPendingQc, LAST7_MS, getCairoDayStart, getAccountsFirstActivity,
  markAudioJobFailed, retryFailedAudio, getAudioFile, getGeminiCostSummary,
  disputeChatQc, getQcFeedbackStats, recordMessageChange, getMessageChanges,
  createManagerAlert, getManagerAlerts, takeUnsentAlerts, getCommittedWaitingChats,
  requestChatSync, getChatSyncStatus, takeChatSyncRequests, finishChatSync,
  // Prisma instance مباشر للاستخدام الداخلي إن احتجت
  getPrisma
};
