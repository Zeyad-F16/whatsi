/**
 * gemini.js
 * طبقة التواصل مع Gemini API.
 *
 * - المرجع الحاكم للتقييم: sales-playbook.js (نظام المنحة الممولة بالكامل).
 * - موجّه موديلات (router): يبدأ بأرخص موديل، ويتحوّل تلقائيًا للموديل التالي عند الضغط (429/503/timeout)
 *   مع "قاطع دائرة" يريح الموديل المتعطل فترة قصيرة، فلا يتوقف الشغل ولا ندفع محاولات ضائعة.
 * - المرجع والتعليمات الثابتة تُرسل في systemInstruction (بادئة ثابتة) ليستفيد Gemini من
 *   التخزين المؤقت الضمني، فتنخفض تكلفة الإدخال المتكرر.
 * - التفكير (thinking) مضبوط صراحة لكل مهمة لأنه يُحاسب كتوكنز إخراج.
 */

const { GoogleGenAI } = require('@google/genai');
const {
  PLAYBOOK_TEXT, PLAYBOOK_VERSION, SCORE_AXES, POLICY_VIOLATIONS,
  LEAD_TYPES, LEAD_PRIORITIES, DECISION_MAKERS, PACKAGE_KEYS, humanizeViolationCodes
} = require('./sales-playbook');

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY });

// ─────────────────────────────── إعداد الموديلات ───────────────────────────────
// الترتيب = الأولوية. الأرخص أولًا، والأقوى كآخر احتياطي. يمكن تغييره من .env بدون تعديل الكود.
function modelList(envName, fallback) {
  const raw = process.env[envName] || process.env.GEMINI_MODELS || fallback;
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}
// gemini-2.5-* و gemini-2.0-* أُوقفت لهذا المفتاح (404)، لذلك السلسلة كلها من الجيل الحالي:
// 3.1 Flash-Lite (الأرخص) ← 3.5 Flash-Lite ← 3.6 Flash (الأقوى والأغلى؛ ملاذ أخير فقط).
const DEFAULT_MODELS = 'gemini-3.1-flash-lite,gemini-3.5-flash-lite,gemini-3.6-flash';
const TASK_MODELS = {
  report: modelList('GEMINI_REPORT_MODELS', DEFAULT_MODELS),
  delta: modelList('GEMINI_DELTA_MODELS', DEFAULT_MODELS),
  chat_qc: modelList('GEMINI_QC_MODELS', DEFAULT_MODELS),
  audio: modelList('GEMINI_AUDIO_MODELS', DEFAULT_MODELS),
  test: modelList('GEMINI_TEST_MODELS', DEFAULT_MODELS)
};

// مهلة كل طلب (ميلي ثانية). بدونها طلب معلّق كان يقفل توليد التقرير للأبد.
const TIMEOUTS = {
  report: Number(process.env.GEMINI_REPORT_TIMEOUT_MS) || 240000,
  delta: 120000,
  chat_qc: 90000,
  audio: 120000,
  test: 20000
};

// أسعار تقديرية لكل مليون توكن (USD). عدّلها من GEMINI_PRICES (JSON) لو تغيرت أسعار Google.
const DEFAULT_PRICES = {
  'gemini-3.1-flash-lite': { textInput: 0.25, audioInput: 0.50, output: 1.50 },
  'gemini-3.5-flash-lite': { textInput: 0.30, audioInput: 0.30, output: 2.50 },
  'gemini-3.6-flash': { textInput: 1.50, audioInput: 1.50, output: 7.50 },
  'gemini-3.5-flash': { textInput: 1.50, audioInput: 1.50, output: 9.00 },
  'gemini-2.5-flash-lite': { textInput: 0.10, audioInput: 0.30, output: 0.40 },
  'gemini-2.5-flash': { textInput: 0.30, audioInput: 1.00, output: 2.50 },
  'gemini-2.0-flash': { textInput: 0.10, audioInput: 0.70, output: 0.40 }
};
let PRICES = DEFAULT_PRICES;
try { if (process.env.GEMINI_PRICES) PRICES = { ...DEFAULT_PRICES, ...JSON.parse(process.env.GEMINI_PRICES) }; }
catch { console.warn('[Gemini] GEMINI_PRICES is not valid JSON; using defaults.'); }

function priceFor(model) {
  const key = Object.keys(PRICES).sort((a, b) => b.length - a.length).find(name => String(model).startsWith(name));
  const price = PRICES[key] || PRICES['gemini-3.1-flash-lite'];
  return { ...price, cachedTextInput: price.textInput * 0.1, cachedAudioInput: price.audioInput * 0.1 };
}

let usageRecorder = null;
function setUsageRecorder(recorder) { usageRecorder = recorder; }

function errorCode(error) {
  const raw = error && (error.status || error.code || error.name) || 'UNKNOWN';
  return String(raw).replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 80) || 'UNKNOWN';
}

async function recordUsage(response, { callType, model, accountId = null, status = 'success', error = null, audioInput = false }) {
  if (!usageRecorder) return;
  const meta = response && response.usageMetadata || {};
  const inputTokens = Number.isFinite(meta.promptTokenCount) ? meta.promptTokenCount : null;
  const outputTokens = Number.isFinite(meta.candidatesTokenCount) ? meta.candidatesTokenCount : null;
  const thinkingTokens = Number.isFinite(meta.thoughtsTokenCount) ? meta.thoughtsTokenCount : null;
  const cachedInputTokens = Number.isFinite(meta.cachedContentTokenCount) ? meta.cachedContentTokenCount : 0;
  const details = meta.promptTokensDetails || [];
  const reportedAudioTokens = details.filter(item => String(item.modality).toUpperCase() === 'AUDIO').reduce((sum, item) => sum + (Number(item.tokenCount) || 0), 0);
  const inputAudioTokens = audioInput ? (reportedAudioTokens || inputTokens || 0) : reportedAudioTokens;
  const inputTextTokens = inputTokens === null ? null : Math.max(0, inputTokens - inputAudioTokens);
  const nonCachedTextTokens = Math.max(0, (inputTextTokens || 0) - cachedInputTokens);
  const billableOutput = (outputTokens || 0) + (thinkingTokens || 0);
  const price = priceFor(model);
  const estimatedCostUsd = inputTokens === null && outputTokens === null ? null :
    (nonCachedTextTokens * price.textInput + inputAudioTokens * price.audioInput +
      cachedInputTokens * price.cachedTextInput + billableOutput * price.output) / 1_000_000;
  try {
    await usageRecorder({ callType, accountId, model, status, inputTokens, inputTextTokens, inputAudioTokens,
      cachedInputTokens, outputTokens, thinkingTokens, estimatedCostUsd, errorCode: error ? errorCode(error) : null });
  } catch (loggingError) {
    console.warn('[Gemini] Could not persist usage metrics:', loggingError.message);
  }
}

// ─────────────────────────────── موجّه الموديلات ───────────────────────────────
const cooldownUntil = new Map(); // model -> timestamp
let availableModels = null;      // Set of model ids that exist for this API key
let availableModelsAt = 0;
const MODEL_LIST_TTL_MS = 6 * 60 * 60 * 1000;

/** يجلب قائمة الموديلات المتاحة مرة كل 6 ساعات، حتى لا نهدر طلبًا على اسم موديل غير موجود. */
async function refreshAvailableModels() {
  if (availableModels && Date.now() - availableModelsAt < MODEL_LIST_TTL_MS) return availableModels;
  try {
    const names = new Set();
    const pager = await ai.models.list({ config: { pageSize: 200 } });
    for await (const m of pager) {
      if (m && m.name) names.add(String(m.name).replace(/^models\//, ''));
    }
    if (names.size) { availableModels = names; availableModelsAt = Date.now(); }
  } catch (err) {
    console.warn('[Gemini] Could not list models (will use configured names as-is):', err.message);
    availableModelsAt = Date.now() - MODEL_LIST_TTL_MS + 5 * 60 * 1000; // retry listing after 5 minutes
  }
  return availableModels;
}

/** يحوّل الاسم المكتوب لاسم موجود فعلًا (مثلا يضيف -preview لو لزم). */
function resolveModelName(name) {
  if (!availableModels) return name;
  if (availableModels.has(name)) return name;
  for (const suffix of ['-preview', '-latest', '-001']) if (availableModels.has(name + suffix)) return name + suffix;
  const prefixed = [...availableModels].filter(m => m.startsWith(name + '-')).sort();
  return prefixed.length ? prefixed[prefixed.length - 1] : null;
}

async function modelsForTask(task) {
  await refreshAvailableModels();
  const resolved = [];
  for (const name of TASK_MODELS[task] || TASK_MODELS.report) {
    const real = resolveModelName(name);
    if (real && !resolved.includes(real)) resolved.push(real);
  }
  if (!resolved.length) resolved.push(...(TASK_MODELS[task] || TASK_MODELS.report));
  // الموديلات المتاحة الآن أولًا، والمرتاحة (cooldown) في آخر القائمة كملاذ أخير بدل التوقف التام.
  const now = Date.now();
  const ready = resolved.filter(m => (cooldownUntil.get(m) || 0) <= now);
  const cooling = resolved.filter(m => (cooldownUntil.get(m) || 0) > now)
    .sort((a, b) => cooldownUntil.get(a) - cooldownUntil.get(b));
  return [...ready, ...cooling];
}

function classifyError(err) {
  const status = Number(err && (err.status || err.code));
  const msg = String(err && err.message || '');
  if (err && (err.name === 'AbortError' || /timed? ?out|ETIMEDOUT|ECONNRESET|socket hang up|fetch failed/i.test(msg))) return 'transient';
  if (status === 429 || /RESOURCE_EXHAUSTED|\b429\b/.test(msg)) return 'quota';
  if (status === 503 || status === 500 || status === 502 || status === 504 || /UNAVAILABLE|INTERNAL|overloaded|high demand|\b50[0-4]\b/i.test(msg)) return 'transient';
  if (status === 404 || /NOT_FOUND|is not found|not supported for generateContent/i.test(msg)) return 'missing_model';
  if (/thinking/i.test(msg) && (status === 400 || /INVALID_ARGUMENT/.test(msg))) return 'bad_thinking';
  if (status === 401 || status === 403 || /API key|PERMISSION_DENIED|UNAUTHENTICATED/i.test(msg)) return 'auth';
  if (status === 400 || /INVALID_ARGUMENT/.test(msg)) return 'bad_request';
  return 'invalid_output';
}

/** إعداد التفكير لكل عائلة موديل. التفكير يُحاسب كإخراج، فنضبطه على أقل قدر يكفي المهمة. */
function thinkingFor(model, level) {
  if (/^gemini-3/.test(model)) return { thinkingLevel: level === 'report' ? 'LOW' : 'MINIMAL' };
  if (/^gemini-2\.5-flash-lite/.test(model)) return { thinkingBudget: 0 };
  if (/^gemini-2\.5-flash/.test(model)) return { thinkingBudget: level === 'report' ? 1024 : 0 };
  return null;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * ينفّذ طلبًا على أفضل موديل متاح مع تحويل تلقائي عند الفشل.
 * parse(response) يجب أن يرمي خطأ لو الإخراج غير صالح، فيُجرَّب الموديل التالي.
 */
async function callWithFallback({ task, callType, accountId = null, audioInput = false, buildRequest, parse, thinking = 'light' }) {
  const models = await modelsForTask(task);
  let lastError = null;
  for (const model of models) {
    let useThinking = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      let response = null;
      try {
        const request = buildRequest(model);
        const thinkingConfig = useThinking ? thinkingFor(model, thinking) : null;
        request.config = { ...(request.config || {}), httpOptions: { timeout: TIMEOUTS[task] || 120000 } };
        if (thinkingConfig) request.config.thinkingConfig = thinkingConfig;
        response = await ai.models.generateContent({ model, ...request });
        const finish = response && response.candidates && response.candidates[0] && response.candidates[0].finishReason;
        let parsed;
        try { parsed = parse(response); }
        catch (parseError) {
          if (finish === 'MAX_TOKENS') parseError.message = `الإخراج اتقطع لأنه وصل للحد الأقصى (MAX_TOKENS): ${parseError.message}`;
          throw Object.assign(parseError, { kind: 'invalid_output' });
        }
        await recordUsage(response, { callType, model, accountId, audioInput });
        cooldownUntil.delete(model);
        return { ...parsed, model };
      } catch (err) {
        lastError = err;
        const kind = err.kind || classifyError(err);
        await recordUsage(response, { callType, model, accountId, audioInput,
          status: response ? 'invalid_response' : 'failed', error: err });
        console.warn(`[Gemini] ${callType} on ${model} failed (${kind}): ${String(err.message).slice(0, 160)}`);
        if (kind === 'bad_thinking' && useThinking) { useThinking = false; continue; }
        if (kind === 'auth') return { success: false, error: 'واتسي مش قادر يوصل لخدمة التحليل. بلّغ المسؤول التقني يراجع إعدادات السيرفر.', fatal: true, stopBatch: true };
        if (kind === 'missing_model') { cooldownUntil.set(model, Date.now() + MODEL_LIST_TTL_MS); break; }
        if (kind === 'quota') { cooldownUntil.set(model, Date.now() + 60000); break; }
        if (kind === 'transient') {
          cooldownUntil.set(model, Date.now() + 30000);
          if (attempt === 0 && models.length === 1) { await sleep(1500 + Math.random() * 1500); continue; }
          break;
        }
        // bad_request أو إخراج غير صالح: نجرب الموديل التالي مرة واحدة فقط بدون انتظار.
        break;
      }
    }
  }
  // stopBatch: الحصة خلصت، فمفيش فايدة نكمل باقي الشاتات في نفس الدورة.
  const lastKind = lastError ? (lastError.kind || classifyError(lastError)) : '';
  return { success: false, error: friendlyError(lastError), stopBatch: lastKind === 'quota' };
}

function friendlyError(err) {
  const kind = err ? (err.kind || classifyError(err)) : 'transient';
  if (kind === 'quota') return 'واتسي وصل لحد التحليل المؤقت. جرّب تاني بعد دقيقة.';
  if (kind === 'transient') return 'واتسي عليه ضغط دلوقتي. جرّب تاني بعد ثواني.';
  // التفاصيل التقنية (واسم المزود) في الـ log بس، والمستخدم بيشوف رسالة مفهومة.
  return 'واتسي معرفش يكمل التحليل. جرّب تاني، ولو اتكررت بلّغ المسؤول التقني.';
}

function parseJson(response, validate) {
  const output = JSON.parse(response.text || '{}');
  const problem = validate(output);
  if (problem) throw new Error(problem);
  return output;
}

// ─────────────────────────────── تعليمات ثابتة ───────────────────────────────
// كل ما هو ثابت يوضع هنا (systemInstruction) ليكون بادئة مشتركة بين كل الطلبات.
const REPORT_RULES = `
## قواعد التقرير الإلزامية
- الأعداد والأوقات وإحصائيات المتابعة حقائق محسوبة من قاعدة البيانات؛ اعرضها كما هي ولا تعِد حسابها ولا تنسبها لنفسك. «أول رد» هو أول رد مرصود لدور بدأ في الفترة. الانتظار الحالي حد أدنى (≥) إذا بدأ قبل نافذة الرصد.
- تقييم السلوك استنتاج وليس حقيقة: افصل بين «الواقعة» (ما قاله السيلز حرفيًا) و«الاستنتاج» و«الأثر المحتمل».
- كل حكم على سلوك سيلز (إيجابي أو سلبي) يذكر رقم واتساب الطالب كما في عنوان المحادثة (أو معرّف الشات مع «رقم واتساب غير متاح»)، والتوقيت، واقتباسًا حرفيًا قصيرًا. لا تخلط بين محادثتين أو حسابين ولا تخترع رقمًا.
- الحد الأدنى لدرجة يومية قابلة للاعتماد: 3 محادثات و10 رسائل سيلز و5 رسائل عملاء للحساب. لو حالة الحساب في evidenceByAccount هي insufficient اكتب «دليل غير كافٍ» ولا تعرض له درجة، وأعد overallScore=0 مع evidenceStatus="insufficient" (قيمة شكلية لا تُحفظ).
- المحادثة القصيرة (أقل من 4 رسائل أو أحادية الطرف) لا تكفي لتقييم سلوكها؛ اكتب «دليل غير كافٍ لتقييم هذه المحادثة».
- لا تستنتج نية أو صفة دائمة من كلمة منفردة، ولا من كثرة الصوتيات أو وقت الإرسال. لا تصف الموظف بالكسل أو الإهمال. لا تصف صفقة بأنها مغلقة أو ضائعة دون دليل صريح.
- لا تخترع أسعارًا أو شروط منحة أو قبول أو أي معلومة عن السكن أو الجامعات أو الإجراءات. أي معلومة مش مكتوبة صراحة في المرجع أعلاه ممنوع تكتبها كحقيقة، حتى داخل الرد البديل؛ اكتب مكانها [معلومة غير موجودة في المرجع — للتحقق من الإدارة].
- «موجود في المرجع؟» = نعم فقط لو الإجابة مكتوبة صراحة في نص المرجع أعلاه؛ غير كده = لا.
- إذا لم يتوفر تفريغ صوت فاذكر أن محتواه غير متاح. تصنيف «مسيء» في الصوت إشارة للمراجعة فقط ما لم يدعمه التفريغ باقتباس.
- افحص الرسائل الكتابية للسيلز: الوضوح، ملاءمة الرد للسؤال، المهنية، التعاطف، الاختصار، وضوح الخطوة التالية. فرّق بين **خطأ كتابي مثبت** و**فرصة لتحسين الأسلوب** (بالخط العريض). اللهجة المصرية والأخطاء الإملائية البسيطة ليست أخطاء.
- اكتب كل مخالفة **باسمها** كما في قائمة المخالفات (مثل «إنهاء بدون خطوة تالية»). ممنوع تمامًا كتابة الأكواد (V01، V07...) داخل نص التقرير؛ الأكواد مكانها حقل violationCodes فقط. مع كل مخالفة: رقم الطالب، التوقيت، الاقتباس، وكان المفروض يقول إيه. لو مفيش مخالفة مدعومة قل ذلك صراحة ولا تختلق خطأ.
- التقرير بيقراه مدير مشغول مش متخصص: جمل قصيرة وبسيطة، بدون مصطلحات إنجليزي إلا اللي متعارف عليه (Follow up)، وبدون حشو أو تكرار. لا تكرر نص المحادثة؛ اقتبس القدر اللازم فقط. أجب بالعربية بالكامل.
`.trim();

const REPORT_STRUCTURE = `
## هيكل التقرير المطلوب (Markdown) — قصير وواضح
تقييم كل شات بالتفصيل بيتعرض في بطاقات منفصلة في الداشبورد، فالتقرير ده **ملخص للمدير** مش مراجعة شات شات. ممنوع جداول المحاور الطويلة.
### الخلاصة
3–5 جمل بسيطة: الفريق ماشي إزاي النهارده، أكبر مشكلة متكررة، وأهم حاجة لازم المدير يعملها.
### تقييم كل سيلز
لكل حساب عنوان فرعي باسمه (#### الاسم — الدرجة/100 أو «دليل غير كافٍ»)، وتحته بالترتيب:
- **عمل كويس:** نقطتين بالكتير، كل نقطة بمثال قصير.
- **محتاج يتصلح:** 3 نقاط بالكتير مرتبة بالأهمية. كل نقطة: اسم المشكلة — مثال (رقم الطالب، التوقيت، «الاقتباس») — كان المفروض يقول: «...».
- **فين بيقف مع الطلاب:** جملة واحدة عن أبعد مرحلة بيوصلها في رحلة البيع وفين بيقف.
### مواقف محتاجة تدخل النهارده
جدول (5 صفوف بالكتير، الأخطر أولًا): الطالب | السيلز | المشكلة | اللي حصل | المطلوب دلوقتي. يشمل: سعر أو باقة غلط، معلومة غلط عن المنحة، سؤال اتساب من غير رد، طالب جاهز ومحدش حدد معاه خطوة. لو مفيش اكتب «لا يوجد».
### أسئلة الطلاب اللي ملهاش إجابة
جدول: الطالب | السؤال | اللي حصل | الإجابة موجودة في الـ Playbook؟ — كل الأسئلة اللي ما اتجاوبتش صح أو إجابتها مش في المرجع. لو مفيش اكتب «لا يوجد».
### المطلوب في التدريب
3 نقاط بالكتير، كل نقطة: المهارة + جملة جاهزة السيلز يستخدمها.
`.trim();

const REPORT_SYSTEM = `أنت مدقق جودة مبيعات (Senior Sales QC Auditor) لشركة استشارات دراسة في تركيا. مهمتك تحل محل موظف الـ QC: تقييم التزام كل سيلز بسياسة الشركة في شاتات واتساب بدقة وإنصاف وبأدلة.

${PLAYBOOK_TEXT}

${REPORT_RULES}

${REPORT_STRUCTURE}

## صيغة الإخراج
JSON صالح فقط: report (نص التقرير Markdown كاملًا) وdailyScores (عنصر لكل حساب في التوزيع، يحتوي accountId حرفيًا من التوزيع، accountName، overallScore عدد صحيح 0–100 محسوب من أوزان المحاور القابلة للتقييم، improvement أهم نقطة تطوير مدعومة بمثال، evidenceStatus sufficient أو insufficient، evidenceNote سبب مختصر، violationCodes مصفوفة أكواد المخالفات المثبتة). لا تسقط حسابًا ولا تخترع معرّفًا.`;

const DELTA_SYSTEM = `أنت مدقق جودة مبيعات (Sales QC Auditor). هذا تحديث تزايدي لتقرير محفوظ: تحلل الرسائل الجديدة فقط وفق المرجع.

${PLAYBOOK_TEXT}

${REPORT_RULES}

## مهمة التحديث
- حلّل الرسائل الجديدة أو التي اكتمل تفريغها فقط. لا تعِد تحليل محادثات قديمة ولا تكرر التقرير السابق ولا أعداد النشاط.
- لكل محادثة متأثرة، باختصار وبجمل بسيطة: الجديد، المرحلة اللي وصلها السيلز، أي مخالفة جديدة باسمها ودليلها (بدون أكواد)، والخطوة التالية.
- dailyScores: درجة محدثة لكل حساب في stats.perAccount. ابدأ من الدرجة السابقة كخط أساس وعدّلها فقط بقدر ما تثبته الأدلة الجديدة (ارفعها لسلوك جيد مثبت، واخفضها لمخالفة مثبتة)، ولا تغيّرها أكثر من 15 نقطة في تحديث واحد إلا لمخالفة high مثبتة.
- إذا لم يوجد تغيير سلوكي ذو دلالة اجعل appendix فارغًا.

## صيغة الإخراج
JSON صالح فقط: appendix (Markdown) وdailyScores (accountId وaccountName وoverallScore 0–100 وimprovement وevidenceStatus وevidenceNote وviolationCodes).`;

const axisKeys = SCORE_AXES.map(a => a.key);
const violationCodes = POLICY_VIOLATIONS.map(v => v.code);

const scoreSchema = { type: 'OBJECT', properties: {
  accountId: { type: 'STRING' }, accountName: { type: 'STRING' }, overallScore: { type: 'INTEGER' }, improvement: { type: 'STRING' },
  evidenceStatus: { type: 'STRING', enum: ['sufficient', 'insufficient'] }, evidenceNote: { type: 'STRING' },
  violationCodes: { type: 'ARRAY', items: { type: 'STRING', enum: violationCodes } }
}, required: ['accountId', 'accountName', 'overallScore', 'improvement', 'evidenceStatus', 'evidenceNote'] };

function periodLabel(period) {
  return period === 'last7days' ? 'آخر 7 أيام متحركة' : period === 'last48h' ? 'آخر 48 ساعة متحركة'
    : period === 'yesterday' ? 'أمس من منتصف الليل حتى نهايته' : 'اليوم من منتصف الليل حتى الآن';
}

/**
 * تحليل محادثات فترة كاملة وإصدار تقرير QC شامل.
 */
async function analyzeDailyChats(formattedChats, stats, reportDate, audioSummary = null, accountId = null, period = 'today') {
  const today = reportDate || new Date().toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const chats = Number(stats.chats) || 1;
  // كل ما زاد عدد المحادثات نقصّر مراجعة كل محادثة حتى لا يتقطع الإخراج عند الحد الأقصى.
  const perChatWords = chats > 80 ? '40–70' : chats > 40 ? '60–100' : '100–180';

  const prompt = `
## الفترة: ${today} — ${periodLabel(period)}

## إحصائيات محسوبة من قاعدة البيانات (اعرضها كما هي):
- ممثلو المبيعات النشطون: ${stats.accounts || 0}
- المحادثات: ${stats.chats || 0}
- إجمالي الرسائل: ${stats.total_messages || stats.messages || 0} (صادر من السيلز: ${stats.sales_messages || 0}، وارد من العملاء: ${stats.customer_messages || 0})
- ليدات جديدة: ${stats.leadCount || 0} — فولو أب: ${stats.followupCount || 0}
- التوزيع لكل حساب: ${JSON.stringify(stats.perAccount || {})}
- إحصائيات المتابعة والرد: ${JSON.stringify(stats.responseMetrics || {})}
- كفاية الأدلة لكل حساب: ${JSON.stringify(stats.evidenceByAccount || {})}
- مؤشرات الرسائل النصية فقط (محسوبة محليًا): ${JSON.stringify(stats.textActivityByAccount || {})}

## المحادثات:
${formattedChats}

${audioSummary ? `## الرسائل الصوتية وتفريغها:\n${audioSummary}\n` : ''}
اكتب التقرير وفق الهيكل والمرجع. طول مراجعة كل محادثة ذات سجل كافٍ: ${perChatWords} كلمة.`;

  const maxOutputTokens = Math.min(60000, Math.max(16000, chats * 450));
  const result = await callWithFallback({
    task: 'report', callType: 'daily_report', accountId, thinking: 'report',
    buildRequest: () => ({ contents: prompt, config: {
      systemInstruction: REPORT_SYSTEM, maxOutputTokens, responseMimeType: 'application/json',
      responseSchema: { type: 'OBJECT', properties: { report: { type: 'STRING' }, dailyScores: { type: 'ARRAY', items: scoreSchema } }, required: ['report', 'dailyScores'] }
    } }),
    parse: response => parseJson(response, out => (typeof out.report !== 'string' || !Array.isArray(out.dailyScores)) ? 'استجابة التقرير لا تطابق مخطط التقييم' : null)
  });

  if (result.success === false) return { success: false, error: result.error, stats, date: today };
  return { success: true, report: humanizeViolationCodes(result.report), scores: result.dailyScores, stats, date: today, model: result.model, playbookVersion: PLAYBOOK_VERSION };
}

/** تحليل الرسائل الجديدة فقط وإرجاع ملحق يُضاف للتقرير المحفوظ. */
async function analyzeDailyChatsDelta(formattedDelta, stats, reportDate, audioSummary, previousScores = [], accountId = null, period = 'today') {
  const prompt = `
## الفترة: ${reportDate} — ${periodLabel(period)}
الأعداد الحالية الدقيقة: ${JSON.stringify(stats)}
التقييمات المحفوظة قبل هذا التحديث: ${JSON.stringify(previousScores)}

## رسائل نصية جديدة أو متغيرة فقط:
${formattedDelta || 'لا توجد رسائل نصية جديدة.'}

${audioSummary ? `## تفريغات صوتية جديدة أو مكتملة فقط:\n${audioSummary}\n` : ''}`;
  const deltaChats = Math.max(1, Number(stats.deltaChats) || 1);
  const maxOutputTokens = Math.min(8000, Math.max(1500, deltaChats * 700));

  const result = await callWithFallback({
    task: 'delta', callType: 'daily_report', accountId, thinking: 'light',
    buildRequest: () => ({ contents: prompt, config: {
      systemInstruction: DELTA_SYSTEM, maxOutputTokens, responseMimeType: 'application/json',
      responseSchema: { type: 'OBJECT', properties: { appendix: { type: 'STRING' }, dailyScores: { type: 'ARRAY', items: scoreSchema } }, required: ['appendix', 'dailyScores'] }
    } }),
    parse: response => parseJson(response, out => (typeof out.appendix !== 'string' || !Array.isArray(out.dailyScores)) ? 'استجابة تحديث التقرير غير مكتملة' : null)
  });
  if (result.success === false) return { success: false, error: result.error };
  return { success: true, appendix: humanizeViolationCodes(result.appendix), scores: result.dailyScores, model: result.model };
}

// ─────────────────────────────── تقييم QC لكل شات ───────────────────────────────
const CHAT_QC_SYSTEM = `أنت مسؤول جودة (QC) ومسؤول CRM لشركة استشارات دراسة في تركيا. تقيّم محادثة واتساب واحدة بين سيلز وطالب/ولي أمر وفق المرجع، وتكتب ملف الطالب.

${PLAYBOOK_TEXT}

## قواعد
- كل مخالفة لازم يكون معاها اقتباس حرفي قصير من رسالة السيلز (quote) وتوقيتها (time) كما يظهر في السجل. لو المخالفة إن السيلز ما ردش (زي تجاهل سؤال)، الاقتباس يكون سؤال الطالب وquoteFrom = "customer"؛ غير كده quoteFrom = "sales". بدون دليل لا تسجل مخالفة.
- explanation: جملة واحدة بسيطة توضح الغلط ليه غلط. betterReply (إلزامي): الرسالة اللي كان المفروض السيلز يبعتها بالظبط، بالعامية المصرية المهذبة، جاهزة للنسخ. ممنوع منعًا باتًا تكتب فيها أي معلومة مش مكتوبة حرفيًا في المرجع أعلاه (سكن، جامعات، مواعيد، سن، استرداد فلوس...). لو إجابة السؤال مش في المرجع، الرد الصح هو التزام صادق بميعاد، مثال: «سؤال مهم جدًا 🙏 هتأكدلك من النقطة دي بالظبط وأرجعلك النهارده قبل الساعة 6، وتحب نكمل في ورقك على ما أرد عليك؟».
- المحور اللي مرحلته لم تظهر في المحادثة: score = null مع note «غير قابل للتقييم». overallScore = مجموع درجات المحاور القابلة للتقييم ÷ مجموع أوزانها × 100 (عدد صحيح).
- درجة كل محور من 0 حتى وزنه.
- لو المحادثة أقل من 4 رسائل أو من طرف واحد: evidenceStatus = "insufficient" وoverallScore = 0 ولا مخالفات إلا لو صريحة جدًا.
- journeyStage = أبعد مرحلة (1–9) نفّذها السيلز بشكل صحيح في المحادثة.
- nextStep.defined = true فقط لو السيلز حدد صراحة: الطالب هيعمل إيه + إمتى (أو ميعاد المتابعة الجاية).
- لا تخترع معلومات عن الطالب. ما لم يُذكر يُكتب «غير مذكور».
- packageDiscussed: الباقة اللي السيلز عرضها أو رشحها فعلًا (launch / excellence / integrated)، أو none لو مفيش باقة اتعرضت، أو unclear. priceQuoted = السعر كما كتبه السيلز حرفيًا (أو فارغ). priceCorrect = false لو السعر أو الاسم أو الخدمات المذكورة مخالفة للمعتمد (وسجّل V16). لو مفيش سعر مذكور اجعلها true.
- unansweredQuestions: كل سؤال حقيقي سأله الطالب/ولي الأمر وحالته واحدة من: no_reply (محدش رد عليه)، unable (السيلز قال مش عارف/هسأل ومرجعش بإجابة في السجل)، wrong (إجابة خاطئة أو متناقضة مع المرجع)، vague (رد عام مايجاوبش السؤال)، answered (اتجاوب صح). اكتب السؤال بصياغة الطالب مختصرة، وinPlaybook = true لو إجابته موجودة في المرجع أعلاه. playbookAnswer = الإجابة منقولة من نص المرجع لو مكتوبة فيه صراحة، وإلا فارغ (ممنوع تأليف إجابة). أدرج فقط الأسئلة اللي حالتها غير answered، أو اللي إجابتها مش موجودة في المرجع حتى لو السيلز جاوب (عشان الإدارة تضيفها للـ Playbook). لا تدرج التحيات أو الأسئلة الشكلية.
- deal (حالة الصفقة — أهم حقل للإدارة): اقرا الشات كله بالترتيب من أوله لآخره، والتسجيلات الصوتية ([تسجيل صوتي: ...]) ليها نفس وزن الرسايل المكتوبة بالظبط. احكم على **آخر موقف** للطالب/ولي الأمر، مش أول موقف:
  • committed = الطالب أو ولي الأمر قال صراحة إنه هيدفع/هييجي المكتب يدفع/حدد ميعاد دفع أو زيارة للدفع، أو دفع فعلًا (ديل شبه مقفول، probability 85–95).
  • waiting_family = الطالب مهتم بس مستني رأي/موافقة أهله أو بيشاورهم ولسه مردوش (probability 35–60).
  • no_money = قال صراحة مفيش فلوس / مش قادر يدفع / الميزانية مش كفاية / مستني فلوس ومش عارف إمتى (probability 5–20).
  • backed_out = كان وافق أو قال هيدفع، وبعدين رجع في كلامه وقال مش هيكمل/هيلغي/لقى مكان تاني (probability 0–10). ده له الأولوية لو آخر موقف كان التراجع. (لو رفض من الأول بسبب السعر من غير ما يكون وافق قبل كده → no_money لو السبب فلوس، أو cold لو مش مهتم.)
  • negotiating = مهتم وبيسأل عن السعر/التقسيط/التفاصيل/بيقارن ولسه ماخدش قرار (probability 20–50).
  • cold = مبطل يرد على السيلز من فترة أو قال مش مهتم (probability 0–10).
  • none = لسه مفيش كلام عن دفع أو قرار (تعارف أو أسئلة أولية) (probability 0–15).
  evidence = اقتباس حرفي قصير من كلام الطالب/ولي الأمر نفسه (مكتوب أو من تفريغ الفويس) هو اللي بنيت عليه الحكم، وevidenceTime توقيته، وevidenceSource = text أو voice. reason = جملة واحدة بالعامية تشرح الحكم. history = لو الموقف اتغير خلال الشات، اكتب التسلسل باختصار بالتواريخ (مثال: «يوم 10 قال هيدفع الخميس ← يوم 14 قال أهله رفضوا»)، وإلا فارغ. blocker = إيه اللي مانع القفل دلوقتي (أو فارغ). ممنوع تحكم committed من غير جملة صريحة من الطالب/ولي الأمر. evidence لازم يكون كلام الطالب/ولي الأمر بس، ممنوع تقتبس كلام السيلز. لو المحادثة داخلية بين موظفين أو مش مع طالب فعلي → status = none.
- conduct (سلوك محتاج انتباه الإدارة): راجع العلاقة بين السيلز والطالب/ولي الأمر في الشات كله (مكتوب + فويسات). سجّل فقط اللي فيه دليل صريح:
  • excessive_joking = هزار زيادة عن اللزوم أو قلة احترام متبادلة أو ألفاظ سوقية/تريقة بتخرج عن صورة شركة محترمة (الهزار الخفيف المهذب مش مشكلة).
  • personal = كلام شخصي مالوش علاقة بالشغل، تقرب أو غزل أو طلب مقابلة/تواصل شخصي، أو كلام عن مواضيع خاصة.
  • side_deal = السيلز بيطلب فلوس على رقمه/محفظته الشخصية، أو عرض خصم أو سعر مش معتمد "من تحت لتحت"، أو بيحاول ياخد الطالب برة الشركة أو لشركة/شخص تاني.
  • badmouthing = السيلز بيتكلم وحش عن الشركة أو زمايله أو بيقلل منها قدام الطالب.
  • suspicious = أي حاجة غريبة تانية تستاهل مراجعة (تهديد، ضغط غير طبيعي، طلب بيانات حساسة مالهاش لازمة، وعود خطيرة، تناقض مريب).
  flags = قايمة بكل نوع ظهر، ولكل واحد: type، severity (low/medium/high)، quote حرفي قصير، quoteFrom (sales/customer)، time، explanation (جملة واحدة بالعامية: إيه الغريب في ده). لو مفيش حاجة: flags فاضية. ممنوع تسجل حاجة من غير اقتباس حرفي، وممنوع تعتبر الود العادي أو الإيموجي أو "حبيبي/يا باشا" مخالفة لوحدها.
- brief: ملخص ملف الطالب بالعربية في نقاط قصيرة: التخصص والوجهة، الخلفية الدراسية، الميزانية/الموقف المالي، صاحب القرار، المخاوف والاعتراضات، موقف الأوراق، آخر اتفاق، والخطوة التالية. ابنِ على الملف السابق إن وُجد وادمج المستجدات.

## صيغة الإخراج
JSON صالح فقط مطابق للمخطط.`;

const CONDUCT_TYPES = ['excessive_joking', 'personal', 'side_deal', 'badmouthing', 'suspicious'];
function normalizeConduct(conduct) {
  const flags = (conduct && Array.isArray(conduct.flags) ? conduct.flags : [])
    .filter(f => f && CONDUCT_TYPES.includes(f.type) && String(f.quote || '').trim())
    .map(f => ({
      type: f.type,
      severity: ['low', 'medium', 'high'].includes(f.severity) ? f.severity : 'medium',
      quote: String(f.quote).trim().slice(0, 400),
      quoteFrom: f.quoteFrom === 'customer' ? 'customer' : 'sales',
      time: String(f.time || '').trim(),
      explanation: String(f.explanation || '').trim()
    }));
  return { flags };
}
const DEAL_STATUSES = ['committed', 'waiting_family', 'no_money', 'backed_out', 'negotiating', 'cold', 'none'];
const DEAL_PROBABILITY_RANGE = { committed: [85, 95], waiting_family: [35, 60], no_money: [5, 20], backed_out: [0, 10], negotiating: [20, 50], cold: [0, 10], none: [0, 15] };
function normalizeDeal(deal) {
  const d = deal && typeof deal === 'object' ? deal : {};
  let status = DEAL_STATUSES.includes(d.status) ? d.status : 'none';
  // الدليل لازم يكون كلام الطالب: لو الموديل اقتبس السيلز نشيله
  let evidence = String(d.evidence || '').replace(/^\s*\[[^\]]{1,25}\]\s*/, '').trim();
  if (/^(?:السيلز|sales)\b/i.test(evidence) || /السيلز\s*\(/.test(evidence)) evidence = '';
  d.evidence = evidence;
  // مفيش اقتباس من الطالب = منقدرش نقول ديل مقفول
  if (status === 'committed' && !String(d.evidence || '').trim()) status = 'negotiating';
  const [lo, hi] = DEAL_PROBABILITY_RANGE[status];
  const p = Number(d.probability);
  return {
    status,
    probability: Number.isFinite(p) ? Math.max(lo, Math.min(hi, Math.round(p))) : Math.round((lo + hi) / 2),
    evidence: String(d.evidence || '').trim(),
    evidenceTime: String(d.evidenceTime || '').trim(),
    evidenceSource: d.evidenceSource === 'voice' ? 'voice' : 'text',
    reason: String(d.reason || '').trim(),
    history: String(d.history || '').trim(),
    blocker: String(d.blocker || '').trim()
  };
}

const chatQcSchema = { type: 'OBJECT', properties: {
  brief: { type: 'STRING' },
  summary: { type: 'STRING' },
  overallScore: { type: 'INTEGER' },
  evidenceStatus: { type: 'STRING', enum: ['sufficient', 'insufficient'] },
  journeyStage: { type: 'INTEGER' },
  leadType: { type: 'STRING', enum: LEAD_TYPES },
  leadPriority: { type: 'STRING', enum: LEAD_PRIORITIES },
  decisionMaker: { type: 'STRING', enum: DECISION_MAKERS },
  axes: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
    key: { type: 'STRING', enum: axisKeys }, score: { type: 'INTEGER', nullable: true }, note: { type: 'STRING' }
  }, required: ['key', 'note'] } },
  violations: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
    code: { type: 'STRING', enum: violationCodes }, quote: { type: 'STRING' }, time: { type: 'STRING' },
    explanation: { type: 'STRING' }, betterReply: { type: 'STRING' }, quoteFrom: { type: 'STRING', enum: ['sales', 'customer'] }
  }, required: ['code', 'quote', 'explanation', 'betterReply'] } },
  strengths: { type: 'ARRAY', items: { type: 'STRING' } },
  packageDiscussed: { type: 'STRING', enum: PACKAGE_KEYS },
  priceQuoted: { type: 'STRING' },
  priceCorrect: { type: 'BOOLEAN' },
  unansweredQuestions: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
    question: { type: 'STRING' }, time: { type: 'STRING' }, askedBy: { type: 'STRING', enum: ['student', 'parent', 'unknown'] },
    status: { type: 'STRING', enum: ['no_reply', 'unable', 'wrong', 'vague', 'answered'] },
    salesReply: { type: 'STRING' }, inPlaybook: { type: 'BOOLEAN' }, playbookAnswer: { type: 'STRING' }
  }, required: ['question', 'status', 'inPlaybook'] } },
  concerns: { type: 'ARRAY', items: { type: 'STRING' } },
  nextStep: { type: 'OBJECT', properties: {
    defined: { type: 'BOOLEAN' }, description: { type: 'STRING' }, due: { type: 'STRING' }
  }, required: ['defined', 'description'] },
  conduct: { type: 'OBJECT', properties: {
    flags: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      type: { type: 'STRING', enum: CONDUCT_TYPES }, severity: { type: 'STRING', enum: ['low', 'medium', 'high'] },
      quote: { type: 'STRING' }, quoteFrom: { type: 'STRING', enum: ['sales', 'customer'] }, time: { type: 'STRING' }, explanation: { type: 'STRING' }
    }, required: ['type', 'severity', 'quote', 'explanation'] } }
  }, required: ['flags'] },
  deal: { type: 'OBJECT', properties: {
    status: { type: 'STRING', enum: DEAL_STATUSES }, probability: { type: 'INTEGER' },
    evidence: { type: 'STRING' }, evidenceTime: { type: 'STRING' }, evidenceSource: { type: 'STRING', enum: ['text', 'voice'] },
    reason: { type: 'STRING' }, history: { type: 'STRING' }, blocker: { type: 'STRING' }
  }, required: ['status', 'probability', 'reason'] }
}, required: ['deal', 'conduct', 'brief', 'summary', 'overallScore', 'evidenceStatus', 'journeyStage', 'leadType', 'leadPriority', 'decisionMaker', 'axes', 'violations', 'nextStep', 'packageDiscussed', 'unansweredQuestions'] };

function formatChatForQc(messages, customerName) {
  return (messages || [])
    .slice(-(Number(process.env.QC_MAX_MESSAGES) || 400))
    .map(m => {
      const senderLabel = m.sender === 'sales' ? `السيلز (${m.accountName || m.account_name || ''})` : (customerName || 'الطالب');
      const time = m.displayTime || m.display_time || m.timestamp || '';
      const text = m.type === 'audio' ? `[تسجيل صوتي: ${m.transcript || 'بدون تفريغ'}]` : (m.text || '');
      return `[${time}] ${senderLabel}: ${text}`;
    })
    .join('\n');
}

/** يصحح درجة الشات من المحاور (لا نثق في حساب الموديل للنسبة) ويقص القيم الشاذة. */
// لو السؤال إجابته مش في الـ Playbook، الرد البديل لازم يكون التزام بميعاد مش معلومة مؤلفة.
function questionWords(text) {
  return new Set(String(text || '').replace(/[؟?.,!،«»"']/g, ' ').split(/\s+/).filter(w => w.length > 2));
}
function sameQuestion(a, b) {
  const wa = questionWords(a), wb = questionWords(b);
  if (!wa.size || !wb.size) return false;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common++;
  return common / Math.min(wa.size, wb.size) >= 0.5;
}
function safeBetterReply(violation, questions) {
  if (violation.quoteFrom !== 'customer' && violation.code !== 'V14') return violation.betterReply || '';
  const q = questions.find(item => sameQuestion(item.question, violation.quote));
  if (!q || q.inPlaybook) return violation.betterReply || '';
  return 'سؤال مهم جدًا 🙏 هتأكدلك من النقطة دي بالظبط من الإدارة وأرجعلك النهارده قبل آخر اليوم، وعلى ما أرد عليك نكمل في باقي خطوات ملفك.';
}

function normalizeChatQc(out) {
  const weights = Object.fromEntries(SCORE_AXES.map(a => [a.key, a.weight]));
  const axes = (out.axes || []).filter(a => weights[a.key] !== undefined).map(a => ({
    key: a.key, note: a.note || '',
    score: Number.isFinite(a.score) ? Math.max(0, Math.min(weights[a.key], Math.round(a.score))) : null
  }));
  const scored = axes.filter(a => a.score !== null);
  const totalWeight = scored.reduce((s, a) => s + weights[a.key], 0);
  let overallScore = totalWeight ? Math.round(scored.reduce((s, a) => s + a.score, 0) / totalWeight * 100) : 0;
  // مفيش ولا محور قابل للتقييم = الشات مش كفاية للحكم (مش درجة صفر).
  if (!totalWeight) out = { ...out, evidenceStatus: 'insufficient' };
  if (out.evidenceStatus === 'insufficient') overallScore = 0;
  return {
    ...out, axes, overallScore,
    summary: humanizeViolationCodes(out.summary || ''),
    brief: humanizeViolationCodes(out.brief || ''),
    journeyStage: Math.max(0, Math.min(9, Number(out.journeyStage) || 0)),
    violations: (out.violations || []).filter(v => v.code && v.quote)
      .map(v => ({ ...v, explanation: humanizeViolationCodes(v.explanation || ''), betterReply: safeBetterReply(v, out.unansweredQuestions || []) })),
    unansweredQuestions: (out.unansweredQuestions || [])
      .filter(q => q && q.question && (q.status !== 'answered' || q.inPlaybook === false)),
    packageDiscussed: out.packageDiscussed || 'none',
    priceCorrect: out.priceCorrect !== false,
    deal: normalizeDeal(out.deal),
    conduct: normalizeConduct(out.conduct),
    playbookVersion: PLAYBOOK_VERSION
  };
}

/**
 * توليد/تحديث ملف الطالب + تقييم QC للشات في طلب واحد (أرخص من طلبين).
 * يرجع { success, brief, qc, model }.
 */
async function generateCustomerBrief({ customerName, customerPhone, messages, existingBrief = '', accountId = null, managerNote = '' }) {
  const prompt = `
بيانات الطالب: الاسم: ${customerName || 'غير محدد'} — الهاتف: ${customerPhone || 'غير محدد'}
${existingBrief ? `## ملف الطالب السابق:\n${existingBrief}\n` : '## لا يوجد ملف سابق لهذا الطالب.\n'}${managerNote ? `## ملاحظة المدير على التقييم السابق (قال إنه غلط):\n${managerNote}\nراجع الحكم على ضوء الملاحظة دي: صحّح اللي الشات نفسه بيثبت إنه غلط، ومتغيرش حاجة الشات بيثبتها لمجرد إن المدير قال كده.\n` : ''}
## سجل المحادثة:
${formatChatForQc(messages, customerName) || 'لا توجد رسائل مسجلة.'}`;

  const result = await callWithFallback({
    task: 'chat_qc', callType: 'chat_qc', accountId, thinking: 'light',
    buildRequest: () => ({ contents: prompt, config: {
      systemInstruction: CHAT_QC_SYSTEM, maxOutputTokens: 6000, responseMimeType: 'application/json', responseSchema: chatQcSchema
    } }),
    parse: response => parseJson(response, out => typeof out.brief !== 'string' || !Array.isArray(out.axes) ? 'استجابة تقييم الشات غير مكتملة' : null)
  });
  if (result.success === false) return { success: false, error: result.error || 'واتسي معرفش يقيّم الشات ده. جرّب تاني.', stopBatch: result.stopBatch };
  const { brief, model, ...qc } = result;
  return { success: true, brief: String(brief || '').trim(), qc: normalizeChatQc(qc), model };
}

/** تحليل محادثة واحدة فوريًا (نص Markdown مختصر) — يعتمد على نفس تقييم الـ QC المنظم. */
async function analyzeSingleChat(messages, customerName, salesRepName, accountId = null) {
  const normalized = (messages || []).map(m => ({ ...m, accountName: m.accountName || salesRepName }));
  const result = await generateCustomerBrief({ customerName, messages: normalized, accountId });
  if (!result.success) return result;
  const qc = result.qc;
  const lines = [
    `**الدرجة:** ${qc.evidenceStatus === 'insufficient' ? 'دليل غير كافٍ' : `${qc.overallScore}/100`} — **المرحلة:** ${qc.journeyStage}/9`,
    `**الملخص:** ${qc.summary}`,
    ...qc.violations.map(v => `- **${humanizeViolationCodes(v.code).trim()}** «${v.quote}» ${v.time ? `(${v.time})` : ''}: ${v.explanation}${v.betterReply ? ` — بديل: ${v.betterReply}` : ''}`),
    `**الخطوة التالية:** ${qc.nextStep && qc.nextStep.defined ? qc.nextStep.description : 'لم تُحدد خطوة تالية واضحة'}`
  ];
  return { success: true, analysis: lines.join('\n'), qc, model: result.model };
}

// ─────────────────────────────── تفريغ الصوت ───────────────────────────────
async function transcribeAudio(filePath, sender, repName, customerName, accountId = null, mimeType = 'audio/ogg') {
  const fs = require('fs');
  if (!fs.existsSync(filePath)) return { success: false, error: 'ملف الصوت غير موجود' };

  const audioData = (await fs.promises.readFile(filePath)).toString('base64');
  const senderLabel = sender === 'sales' ? `ممثل المبيعات (${repName})` : `العميل (${customerName})`;
  const prompt = `استمع إلى التسجيل الصوتي من ${senderLabel}. أخرج النتيجة بهذا التنسيق فقط:
<TRANSCRIPT>
التفريغ النصي الكامل والدقيق بنفس اللهجة المنطوقة (غالبًا عامية مصرية) كلمة بكلمة، بدون تلخيص أو تصحيح أو ترجمة. اكتب الأرقام والأسعار والنسب كأرقام (مثل 5000 جنيه، 85%). أسماء الجامعات والتخصصات والمنح اكتبها كما نُطقت. لو في أكتر من متحدث افصل بينهم بسطر جديد. إذا تعذر فهم جزء فاكتب [غير واضح] ولا تخمّن.
</TRANSCRIPT>
<TONE>
وصف قصير للنبرة المسموعة فقط، مثل: هادئ وواثق، متردد، مستعجل، منزعج، محايد، أو غير واضح. لا تستنتج شخصية المتحدث أو نيته أو جودة أداء المبيعات.
</TONE>
<CONTENT_CLASSIFICATION>
اكتب «مسيء» إذا احتوى التفريغ بوضوح على شتيمة أو إهانة مباشرة أو تهديد. اكتب «غير مسيء» إذا لم يظهر ذلك، و«غير محسوم» إذا كان الصوت أو التفريغ غير واضح. لا تصنّف الاعتراض أو الاختلاف أو ارتفاع الصوت وحده كإساءة.
</CONTENT_CLASSIFICATION>`;

  const result = await callWithFallback({
    task: 'audio', callType: 'audio_transcription', accountId, audioInput: true, thinking: 'light',
    buildRequest: () => ({
      contents: [{ role: 'user', parts: [{ text: prompt }, { inlineData: { mimeType: String(mimeType || 'audio/ogg').split(';')[0].trim() || 'audio/ogg', data: audioData } }] }],
      config: { maxOutputTokens: 6000 }
    }),
    parse: response => {
      const fullText = response.text || '';
      if (!fullText.trim()) throw new Error('تفريغ صوتي فارغ');
      const transcriptMatch = fullText.match(/<TRANSCRIPT>\s*([\s\S]*?)\s*<\/TRANSCRIPT>/i);
      const toneMatch = fullText.match(/<TONE>\s*([\s\S]*?)\s*<\/TONE>/i);
      const contentMatch = fullText.match(/<CONTENT_CLASSIFICATION>\s*([\s\S]*?)\s*<\/CONTENT_CLASSIFICATION>/i);
      const transcriptFallback = fullText.replace(/<(?:TONE|CONTENT_CLASSIFICATION)>[\s\S]*?<\/(?:TONE|CONTENT_CLASSIFICATION)>/ig, '').trim();
      const classification = contentMatch ? contentMatch[1].trim() : 'غير محسوم';
      const toneAnalysis = [toneMatch ? toneMatch[1].trim() : '', `تصنيف المحتوى: ${classification}`].filter(Boolean).join('\n');
      return { transcript: (transcriptMatch ? transcriptMatch[1] : transcriptFallback).trim(), toneAnalysis: toneAnalysis || null, rawResponse: fullText };
    }
  });
  if (result.success === false) return { success: false, error: result.error || 'واتسي معرفش يفرّغ الفويس ده.' };
  return { success: true, ...result };
}

/** اختبار الاتصال بـ Gemini API — يعرض الموديل المستخدم وحالة الموديلات. */
async function testConnection() {
  const result = await callWithFallback({
    task: 'test', callType: 'connection_test', thinking: 'light',
    buildRequest: () => ({ contents: 'قل "مرحباً! اتصال Gemini يعمل بنجاح." فقط.', config: { maxOutputTokens: 50 } }),
    parse: response => ({ text: String(response.text || '').trim() })
  });
  if (result.success === false) return { success: false, message: result.error || 'واتسي مش متصل. جرّب تاني.' };
  return { success: true, message: 'واتسي متصل وجاهز.', model: result.model, models: getModelStatus() };
}

/** حالة كل موديل (للمراقبة): متاح أم في فترة راحة ولمدة كام ثانية. */
function getModelStatus() {
  const now = Date.now();
  const all = [...new Set(Object.values(TASK_MODELS).flat())];
  return all.map(name => {
    const real = resolveModelName(name) || name;
    const until = cooldownUntil.get(real) || 0;
    return { model: name, resolved: real, available: until <= now, cooldownSeconds: until > now ? Math.ceil((until - now) / 1000) : 0 };
  });
}

module.exports = {
  setUsageRecorder,
  analyzeDailyChats,
  analyzeDailyChatsDelta,
  analyzeSingleChat,
  generateCustomerBrief,
  transcribeAudio,
  testConnection,
  getModelStatus,
  PLAYBOOK_VERSION
};
