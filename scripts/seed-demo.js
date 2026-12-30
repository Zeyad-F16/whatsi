/**
 * يملأ قاعدة البيانات المحلية ببيانات وهمية (سيلز، شاتات، فويسات، تقييمات، صفقات) للشغل على الواجهة.
 * الاستخدام:  npm run db:seed:demo
 *
 * - بيشتغل على قاعدة محلية فقط، وبيرفض لو لقى رسايل حقيقية (أي حساب معرّفه مش بيبدأ بـ demo-).
 * - كل تشغيل بيمسح البيانات الوهمية القديمة ويعملها من جديد بتواريخ النهارده. حسابات الدخول متتلمسش.
 * - مفيش أي طلب لـ Gemini: التقييمات والتقارير المحفوظة مكتوبة هنا.
 */
const path = require('path');
const crypto = require('crypto');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const db = require('../database');
const { cairoMidnightUtc, formatCairoTime, getCairoDateString, getCairoDayOfWeek } = require('../timezone');
const { SCORE_AXES, PLAYBOOK_VERSION } = require('../sales-playbook');

const MIN = 60000;
const DAY = 24 * 60 * MIN;
const HISTORY_DAYS = 35;
const CHATS_PER_REP = 28;
const NOW = Date.now();

// أرقام عشوائية ثابتة: نفس الشاتات في كل تشغيل، والتواريخ بس اللي بتتحرك.
let state = 20261229;
function rnd() {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (min, max) => min + rnd() * (max - min);
const int = (min, max) => Math.floor(between(min, max + 1));
const pick = list => list[Math.floor(rnd() * list.length)];

// skill = مستوى التقييم، reply = دقايق الرد، start/end = ساعات الشغل الفعلية، absent = غايب من كام يوم.
const REPS = [
  { id: 'demo-sara', name: 'سارة محمود', skill: 0.92, reply: [1, 6], start: 9.6, end: 18.4, absent: [] },
  { id: 'demo-karim', name: 'كريم عادل', skill: 0.8, reply: [3, 18], start: 10.1, end: 19.5, absent: [] },
  { id: 'demo-mona', name: 'منى حسام', skill: 0.7, reply: [4, 30], start: 10.0, end: 17.9, absent: [9] },
  { id: 'demo-youssef', name: 'يوسف طارق', skill: 0.55, reply: [15, 90], start: 10.9, end: 17.2, absent: [3, 16] },
  { id: 'demo-nour', name: 'نور إبراهيم', skill: 0.62, reply: [8, 55], start: 10.3, end: 18.0, absent: [] }
];
const FIRST = ['محمد', 'أحمد', 'مريم', 'يارا', 'عمرو', 'هنا', 'زياد', 'ملك', 'حازم', 'جنى', 'مصطفى', 'روان', 'سيف', 'فريدة', 'مروان', 'ندى', 'أدهم', 'سلمى', 'باسم', 'لينا'];
const LAST = ['سامي', 'فؤاد', 'جمال', 'رمزي', 'شريف', 'نبيل', 'عاطف', 'رأفت', 'منير', 'صبري', 'لطفي', 'وجدي', 'أشرف', 'حلمي'];
const MAJORS = ['هندسة حاسبات', 'طب أسنان', 'إدارة أعمال', 'صيدلة', 'علوم سياسية', 'هندسة معمارية', 'تصميم جرافيك', 'ماجستير إدارة'];

/**
 * السيناريوهات. الرسالة: [يوم من بداية الشات، المرسل، النص، اختياري { voice: ثواني, tone, k: اسم مرجعي }].
 * المخالفات والأدلة بتشاور على k، فالاقتباس دايمًا موجود فعلًا في الشات.
 */
const S = 's', C = 'c';
const SCENARIOS = [
  { key: 'committed', quality: 0.95, stage: 9, leadType: 'informed', priority: 'ready', decision: 'father', pkg: 'excellence', price: '10,000 جنيه',
    msgs: m => [
      [0, C, `السلام عليكم، شوفت إعلان المنحة التركية وعايز أعرف التفاصيل لـ${m}`],
      [0, S, 'وعليكم السلام، أهلًا بيك 🙏 قبل ما أدخل في التفاصيل، احكيلي بدأت تفكر في الدراسة برة إمتى؟'],
      [0, C, 'من بعد الثانوية، ووالدي مشجعني جدًا بس عايز يفهم كل حاجة'],
      [0, S, 'جميل إن والدك معاك في القرار. إيه أكتر حاجة شاغلة بالكم دلوقتي؟'],
      [0, C, 'التكاليف، وهل في سكن ولا لأ'],
      [0, S, 'المنحة الممولة بالكامل بتغطي الرسوم والسكن وراتب شهري وتأمين صحي، والقرار النهائي بيبقى للجهة المانحة', { k: 'good' }],
      [1, S, 'بناءً على كلامنا، باقة التميز أنسب ليك لأن فيها تدريب المقابلة ومتابعة لحد النتيجة، ورسومها 10,000 جنيه'],
      [1, C, 'والدي وافق الحمد لله، هنيجي المكتب يوم الخميس ندفع ونمضي العقد', { voice: 14, tone: 'هادئ وواثق', k: 'deal' }],
      [1, S, 'ممتاز، مستنيكم الخميس الساعة 12. هبعتلك دلوقتي قايمة الأوراق تجهزها قبلها', { k: 'next' }],
      [2, C, 'تمام جهزت الشهادة وبيان الدرجات']
    ],
    deal: { status: 'committed', probability: 92, reason: 'الأب وافق وحددوا يوم للدفع والعقد في المكتب.', blocker: '' },
    next: ['زيارة المكتب للدفع وتوقيع العقد', 'الخميس 12 ظهرًا'],
    summary: 'سيلز فهم الاحتياج الأول، ورشح باقة مناسبة، وقفل بميعاد واضح مع ولي الأمر.', strengths: ['سأل عن صاحب القرار بدري', 'حدد ميعاد واضح للخطوة الجاية'] },

  { key: 'family', quality: 0.8, stage: 6, leadType: 'fresh', priority: 'hesitant', decision: 'mother', pkg: 'launch', price: '5,000 جنيه',
    msgs: m => [
      [0, C, `مساء الخير، بنتي عايزة تدرس ${m} في تركيا`],
      [0, S, 'مساء النور يا فندم، ألف مبروك ليها على النجاح. هي في سنة كام ومجموعها كام؟'],
      [0, C, 'خلصت ثانوية وجايبة 84٪، بس أنا قلقانة عليها من السكن والغربة'],
      [0, S, 'قلق حضرتك طبيعي جدًا. السكن جامعي ومجاني ضمن المنحة، وفي فريق بيتابع معاها بعد الوصول', { voice: 38, tone: 'ودود ومطمئن' }],
      [1, C, 'طيب ينفع نزور المكتب ونشوف العقد؟'],
      [1, S, 'أكيد، المقر موجود والعقد بيتشرح بند بند. تحبي نحدد يوم؟'],
      [2, C, 'هشاور باباها وأرد عليكم إن شاء الله', { k: 'deal' }],
      [2, S, 'براحتك يا فندم، هكلم حضرتك بكرة الساعة 5 أجاوب على أي سؤال عند والدها', { k: 'next' }]
    ],
    deal: { status: 'waiting_family', probability: 50, reason: 'الأم مقتنعة ومستنية رأي الأب.', blocker: 'موافقة الأب' },
    next: ['مكالمة مع الأم للرد على أسئلة الأب', 'بكرة 5 مساءً'],
    summary: 'طمأنة كويسة للأم على السكن والأمان، والقرار متوقف على رأي الأب.', strengths: ['رد على القلق بهدوء ومعلومات'] },

  { key: 'wrong_price', quality: 0.45, stage: 7, leadType: 'informed', priority: 'hesitant', decision: 'student', pkg: 'integrated', price: '12,000 جنيه', priceCorrect: false,
    msgs: () => [
      [0, C, 'السلام عليكم، عايز أعرف أسعار الباقات'],
      [0, S, 'الباقة المتكاملة بـ 12,000 جنيه بدل 15,000 لو دفعت النهارده بس', { k: 'price' }],
      [0, C, 'هي فيها إيه بالظبط؟'],
      [0, S, 'فيها كل حاجة، والقبول مضمون معانا إن شاء الله', { k: 'promise' }],
      [0, C, 'مضمون إزاي؟ مش القرار للجهة المانحة؟'],
      [1, S, 'متقلقش، كل اللي قدموا معانا اتقبلوا. الحق العرض قبل ما يخلص', { k: 'push' }],
      [1, C, 'طيب ينفع أقسط المبلغ؟ وبقارن بمكتب تاني كمان', { k: 'deal' }]
    ],
    violations: [
      ['V16', 'price', 'السعر المعتمد للباقة المتكاملة 15,000 جنيه ومفيش خصم معتمد.', 'باقة خطوة المتكاملة رسومها 15,000 جنيه. تحب أشرحلك الخدمات اللي فيها وأشوف لو هي الأنسب لحالتك؟'],
      ['V05', 'promise', 'مفيش قبول مضمون، القرار للجهة المانحة.', 'إحنا بنجهز ملفك ونقدمه بأفضل شكل ونتابعه، والقرار النهائي بيكون للجهة المانحة.'],
      ['V06', 'push', 'استعجال الطالب بعرض بينتهي بدل ما يفهم تردده.', 'خد وقتك، قولي بس إيه النقطة اللي محتاج تطمن عليها وأوضحهالك.']
    ],
    questions: [['ينفع أقسط المبلغ؟', 'deal', 'no_reply', false, '']],
    deal: { status: 'negotiating', probability: 35, reason: 'مهتم بس بيقارن وبيسأل عن التقسيط.', blocker: 'السعر والمقارنة بمكتب تاني' },
    summary: 'سعر غير معتمد ووعد بقبول مضمون، والطالب بدأ يشك.' },

  { key: 'no_money', quality: 0.7, stage: 5, leadType: 'fresh', priority: 'hesitant', decision: 'family', pkg: 'launch', price: '5,000 جنيه',
    msgs: m => [
      [0, C, `أهلًا، أنا عايز أقدم على ${m}`],
      [0, S, 'أهلًا بيك، قولي مجموعك كام وإيه اللي شدك لتركيا؟'],
      [0, C, 'جايب 78٪، وصاحبي هناك وبيشكر فيها'],
      [0, S, 'كويس، مجموعك فوق الحد الأدنى للبكالوريوس. أقل باقة رسومها 5,000 جنيه وفيها التقديم والترجمة'],
      [1, C, 'بصراحة مفيش فلوس دلوقتي، والدي ظروفه صعبة الفترة دي', { voice: 11, tone: 'متردد', k: 'deal' }],
      [1, S, 'ولا يهمك خالص، التقديم لسه قدامه وقت. ابدأ جهز ورقك، وهبعتلك أول الشهر معاد التقديم', { k: 'next' }],
      [1, C, 'تمام شكرا ليك']
    ],
    deal: { status: 'no_money', probability: 15, reason: 'مهتم بس قال صراحة مفيش فلوس دلوقتي.', blocker: 'الميزانية' },
    next: ['إرسال مواعيد التقديم وتجهيز الورق', 'أول الشهر'],
    summary: 'تعامل محترم مع ظروف الطالب مع خطوة متابعة مفيدة.', strengths: ['مضغطش على الطالب في الفلوس'] },

  { key: 'backed_out', quality: 0.5, stage: 7, leadType: 'bad_experience', priority: 'hesitant', decision: 'father', pkg: 'excellence', price: '10,000 جنيه',
    msgs: () => [
      [0, C, 'أنا اتعاملت مع مكتب قبلكم وضيعوا عليا سنة'],
      [0, S, 'المكاتب التانية دي كلها نصب، إحنا غيرهم خالص', { k: 'attack' }],
      [0, C, 'طيب أنا موافق أبدأ معاكم، هدفع الأسبوع الجاي'],
      [1, S, 'تمام، مستنيك'],
      [4, S, 'ها عملت إيه؟', { k: 'chase' }],
      [4, C, 'معلش أنا لقيت مكتب تاني ومش هكمل معاكم', { k: 'deal' }],
      [4, S, 'خلاص براحتك', { k: 'end' }]
    ],
    violations: [
      ['V03', 'attack', 'هجوم على المكاتب التانية بدل سماع تجربة الطالب.', 'حقك تقلق بعد اللي حصل. احكيلي إيه اللي ضايقك بالظبط عشان نتأكد إنه ميتكررش؟'],
      ['V08', 'chase', 'متابعة من غير أي قيمة بعد 3 أيام سكوت.', 'جهزتلك قايمة الأوراق المطلوبة، تحب نراجعها سوا النهارده؟'],
      ['V07', 'end', 'قفل الكلام من غير ما يفهم السبب أو يسيب باب مفتوح.', 'أتمنالك التوفيق. لو احتجت تراجع أي ورقة أو سؤال أنا موجود.']
    ],
    deal: { status: 'backed_out', probability: 5, reason: 'كان موافق يدفع وبعدين اختار مكتب تاني.', blocker: 'فقد الثقة', history: 'وافق يدفع الأسبوع الجاي ← رجع في كلامه واختار مكتب تاني' },
    summary: 'طالب بتجربة سيئة سابقة، متسمعش كويس وضاع.' },

  { key: 'unanswered', quality: 0.55, stage: 3, leadType: 'fresh', priority: 'exploring', decision: 'unknown', pkg: 'none', price: '',
    msgs: m => [
      [0, C, `لو سمحت المنحة متاحة لـ${m}؟`],
      [0, S, 'أيوه متاحة، ابعتلي صورة الشهادة'],
      [0, C, '[صورة] الشهادة أهي'],
      [0, S, 'تمام وصلت'],
      [1, C, 'هل ينفع أشتغل جنب الدراسة؟ وكمان السن له حد أقصى؟', { k: 'ask' }],
      [1, C, 'مستني ردكم لو سمحت', { k: 'deal' }]
    ],
    violations: [['V14', 'ask', 'سؤالين واضحين من غير أي رد.', 'سؤال مهم جدًا 🙏 هتأكدلك من النقطة دي بالظبط وأرجعلك النهارده قبل الساعة 6.', 'customer']],
    questions: [['هل ينفع أشتغل جنب الدراسة؟', 'ask', 'no_reply', false, ''], ['السن له حد أقصى؟', 'ask', 'no_reply', false, '']],
    deal: { status: 'none', probability: 10, reason: 'لسه في مرحلة الأسئلة ومحدش رد عليه.', blocker: 'مستني رد' },
    summary: 'طالب مهتم سأل سؤالين مهمين ومحدش رد عليه.' },

  { key: 'cold', quality: 0.6, stage: 4, leadType: 'fresh', priority: 'exploring', decision: 'student', pkg: 'none', price: '',
    msgs: () => [
      [0, C, 'عايز أعرف عن الدراسة في تركيا'],
      [0, S, 'أهلًا بيك، تحب تدرس إيه؟'],
      [0, C, 'لسه مش عارف بصراحة، بشوف الدنيا'],
      [0, S, 'تركيا فيها جامعات كتير وتخصصات كتير وفيها هندسة وطب وصيدلة وإدارة وسياحة وإعلام وكل مدينة ليها مميزاتها وتكاليفها ومواعيدها وشروطها', { k: 'flood' }],
      [2, S, 'لسه مهتم؟', { k: 'chase' }],
      [5, S, 'موجود؟']
    ],
    violations: [
      ['V11', 'flood', 'تفاصيل كتير لطالب لسه بيستكشف.', 'مفيش مشكلة خالص إنك لسه بتشوف. إيه المواد اللي كنت بتحبها في الثانوي؟'],
      ['V08', 'chase', 'متابعة من غير قيمة.', 'لقيت دليل بسيط بيقارن 3 تخصصات مطلوبة، أبعتهولك؟']
    ],
    deal: { status: 'cold', probability: 5, reason: 'مبيردش من فترة.', blocker: 'مفيش اهتمام واضح' },
    summary: 'طالب بيستكشف واتغرق بالتفاصيل وبطل يرد.' },

  { key: 'side_deal', quality: 0.3, stage: 7, leadType: 'informed', priority: 'ready', decision: 'student', pkg: 'launch', price: '5,000 جنيه',
    msgs: () => [
      [0, C, 'أنا جاهز أبدأ، أدفع إزاي؟'],
      [0, S, 'حولي على المحفظة بتاعتي أسرع، وهعملك خصم من تحت لتحت', { k: 'side' }],
      [0, C, 'مش المفروض الدفع في المكتب؟'],
      [0, S, 'المكتب بيعطل الدنيا، خليها بيني وبينك', { k: 'bad' }],
      [1, C, 'لا أنا هاجي المكتب أدفع بكرة', { k: 'deal' }]
    ],
    violations: [
      ['V16', 'side', 'خصم غير معتمد.', 'رسوم باقة الانطلاق 5,000 جنيه، والدفع بيكون في المكتب مع عقد يحفظ حقك.'],
      ['V12', 'bad', 'تهرب من سؤال الدفع الرسمي.', 'عندك حق، الدفع الرسمي في المكتب ومعاه العقد. تحب تيجي إمتى؟']
    ],
    conduct: [['side_deal', 'high', 'side', 'السيلز بيطلب الفلوس على محفظته الشخصية.'], ['badmouthing', 'medium', 'bad', 'بيقلل من الشركة قدام الطالب.']],
    deal: { status: 'committed', probability: 86, reason: 'قال هييجي المكتب يدفع بكرة.', blocker: 'محتاج متابعة من الإدارة' },
    summary: 'خطر: طلب تحويل على محفظة شخصية وخصم غير معتمد.' },

  { key: 'rude', quality: 0.25, stage: 2, leadType: 'fresh', priority: 'exploring', decision: 'unknown', pkg: 'none', price: '',
    msgs: () => [
      [0, C, 'أنا بعتلكم من امبارح ومحدش رد'],
      [0, S, 'ما إحنا عندنا ناس تانية غيرك', { k: 'rude' }],
      [0, C, 'ده أسلوب يعني؟'],
      [0, S, 'بص يا فاشل، انت بتضيع وقتي', { k: 'insult' }],
      [0, C, 'خلاص مش عايز منكم حاجة', { k: 'deal' }]
    ],
    violations: [
      ['V15', 'rude', 'رد حاد على شكوى مشروعة.', 'حقك عليا على التأخير 🙏 أنا معاك دلوقتي، قولي محتاج تعرف إيه؟'],
      ['V15', 'insult', 'إهانة مباشرة للطالب.', 'أعتذرلك جدًا عن التأخير، خلينا نبدأ من الأول.']
    ],
    conduct: [['suspicious', 'high', 'insult', 'إهانة مباشرة للطالب محتاجة تدخل فوري.']],
    deal: { status: 'cold', probability: 2, reason: 'الطالب رفض يكمل بسبب الأسلوب.', blocker: 'أسلوب السيلز' },
    summary: 'أسلوب غير مهني وإهانة خسرت الطالب.' },

  { key: 'low_gpa', quality: 0.5, stage: 5, leadType: 'informed', priority: 'hesitant', decision: 'father', pkg: 'excellence', price: '10,000 جنيه',
    msgs: () => [
      [0, C, 'أنا جايب 63٪ ينفع أقدم على المنحة؟'],
      [0, S, 'أيوه طبعًا هتتقبل عادي', { k: 'wrong' }],
      [0, C, 'بس قريت إن الحد الأدنى 70٪'],
      [0, S, 'هسأل وأرد عليك', { voice: 6, tone: 'غير واثق' }],
      [1, C, 'والدي بيسأل الشهادة معترف بيها في مصر؟', { k: 'ask' }],
      [1, S, 'أيوه تقريبًا', { k: 'vague' }],
      [1, C, 'طيب هفكر وأشوف السعر مناسب ولا لأ', { k: 'deal' }]
    ],
    violations: [['V17', 'wrong', 'طمأنة بالقبول لمعدل أقل من الحد الأدنى.', 'الحد الأدنى للبكالوريوس 70٪، وبمعدلك القبول صعب. ممكن نقوي الملف بس مقدرش أوعدك بالقبول.']],
    questions: [['الشهادة معترف بيها في مصر؟', 'ask', 'vague', false, 'أيوه تقريبًا'], ['ينفع أقدم بـ 63٪؟', null, 'wrong', true, 'أيوه طبعًا هتتقبل عادي']],
    deal: { status: 'negotiating', probability: 25, reason: 'بيفكر ومستني إجابات واضحة.', blocker: 'المعدل والاعتراف بالشهادة' },
    summary: 'معلومة غلط عن شرط المعدل وردود غير واثقة.' },

  { key: 'consult', quality: 0.88, stage: 7, leadType: 'informed', priority: 'hesitant', decision: 'student', pkg: 'integrated', price: '15,000 جنيه',
    msgs: m => [
      [0, C, `عايز أقدم ${m} بس سمعت كلام متضارب من كذا مكتب`],
      [0, S, 'طبيعي جدًا. قولي سمعت إيه وإيه أكتر نقطة مش واضحة؟'],
      [0, C, 'ناس قالت في سنة لغة وناس قالت لأ'],
      [0, S, 'لو مش بتتكلم تركي بتاخد سنة تحضيرية للغة، ودي مجانية ضمن المنحة', { voice: 27, tone: 'واثق وواضح' }],
      [1, C, 'تمام كده وضحت. وإيه الفرق بين الباقات؟'],
      [1, S, 'المتكاملة 15,000 جنيه وبتزود ترشيح 3 منح والتقديم لمنحة إضافية. بناءً على كلامك هي الأنسب عشان عايز أكتر من فرصة'],
      [2, C, 'حلو، ينفع أعرف مواعيد الدفع وأشوف مناسبة ولا لأ؟', { k: 'deal' }],
      [2, S, 'هبعتلك التفاصيل كاملة النهارده، ونتكلم بكرة الساعة 4 نحسم سوا', { k: 'next' }]
    ],
    deal: { status: 'negotiating', probability: 48, reason: 'اقتنع بالباقة وبيسأل على الدفع.', blocker: 'مواعيد الدفع' },
    next: ['مكالمة لحسم الباقة ومواعيد الدفع', 'بكرة 4 مساءً'],
    summary: 'استشارة ممتازة صححت المعلومات وربطت الباقة باحتياج الطالب.', strengths: ['سمع قبل ما يصحح', 'ربط الباقة بكلام الطالب'] },

  { key: 'short', quality: 0, stage: 1, leadType: 'unknown', priority: 'unknown', decision: 'unknown', pkg: 'none', price: '', insufficient: true,
    msgs: () => [
      [0, C, 'السلام عليكم'],
      [0, S, 'وعليكم السلام، أهلًا بيك مع خطوة، أقدر أساعدك في إيه؟']
    ],
    deal: { status: 'none', probability: 5, reason: 'مفيش كلام كفاية.', blocker: '' },
    summary: 'محادثة قصيرة، مفيش دليل كافي للتقييم.' }
];
// السيلز الشاطر بياخد سيناريوهات أحسن: وزن كل سيناريو = قربه من مستوى السيلز.
// الحالات الخطيرة متثبتة (سيلز:رقم الشات) عشان تظهر في كل تشغيل؛ 9 و16 و23 = آخر أسبوع، و1 = امبارح.
const FIXED = { "demo-youssef:9": "side_deal", "demo-youssef:1": "rude", "demo-nour:16": "rude", "demo-karim:23": "wrong_price" };
function scenarioFor(rep, seq) {
  const fixed = FIXED[`${rep.id}:${seq}`];
  if (fixed) return SCENARIOS.find(s => s.key === fixed);
  const weights = SCENARIOS.map(s => {
    if (s.key === 'side_deal' || s.key === 'rude') return 0;
    if (s.insufficient) return 0.35;
    return Math.exp(-Math.pow(s.quality - rep.skill, 2) / 0.09);
  });
  let roll = rnd() * weights.reduce((a, b) => a + b, 0);
  return SCENARIOS.find((_, i) => (roll -= weights[i]) <= 0) || SCENARIOS[0];
}

function assertSafeTarget() {
  if (process.env.NODE_ENV === 'production') throw new Error('السكريبت ده للتطوير المحلي بس (NODE_ENV=production).');
  const host = new URL(process.env.DATABASE_URL || 'postgresql://missing').hostname;
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) throw new Error(`DATABASE_URL بيشاور على ${host}، والسكريبت بيشتغل على قاعدة محلية بس.`);
}

async function assertNoRealData(prisma) {
  const notDemo = { accountId: { not: { startsWith: 'demo-' } } };
  const [messages, audio, scores] = await Promise.all([
    prisma.message.count({ where: notDemo }), prisma.audioMessage.count({ where: notDemo }), prisma.salesDailyScore.count({ where: notDemo })
  ]);
  const [profiles] = await prisma.$queryRaw`SELECT COUNT(*)::int AS n FROM customer_profiles WHERE account_id IS NULL OR account_id NOT LIKE 'demo-%'`;
  if (messages + audio + scores + profiles.n) throw new Error('القاعدة فيها بيانات مش وهمية، فمش هلمسها. استخدم قاعدة محلية فاضية.');
}

async function clearDemo(prisma) {
  await prisma.$executeRaw`DELETE FROM chat_qc WHERE account_id LIKE 'demo-%'`;
  await prisma.$executeRaw`DELETE FROM account_uptime WHERE account_id LIKE 'demo-%'`;
  const demo = { accountId: { startsWith: 'demo-' } };
  await prisma.$transaction([
    prisma.message.deleteMany({ where: demo }),
    prisma.audioMessage.deleteMany({ where: demo }),
    prisma.salesChatSeen.deleteMany({ where: demo }),
    prisma.customerProfile.deleteMany({ where: demo }),
    prisma.salesDailyScore.deleteMany({ where: demo }),
    prisma.geminiUsage.deleteMany({ where: demo }),
    prisma.customerContactHistory.deleteMany({ where: { firstAccountId: { startsWith: 'demo-' } } }),
    // مفيش بيانات حقيقية (اتأكدنا فوق)، فالكاش كله ناتج عن البيانات الوهمية.
    prisma.dailyReportCache.deleteMany({}),
    prisma.dailyReportRevision.deleteMany({})
  ]);
}

// ─── التواريخ ───
const todayNoon = (() => {
  const [y, m, d] = getCairoDateString(new Date(NOW)).split('-').map(Number);
  return { y, m, d };
})();
const midnightOf = daysAgo => {
  const date = new Date(Date.UTC(todayNoon.y, todayNoon.m - 1, todayNoon.d - daysAgo));
  return cairoMidnightUtc(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()).getTime();
};
/** أقرب يوم شغل للسيلز من اليوم المطلوب ولحد دلوقتي (مش الجمعة ولا يوم غياب). */
function workingDay(rep, daysAgo) {
  for (let d = daysAgo; d >= 0; d--) {
    const isFriday = getCairoDayOfWeek(new Date(midnightOf(d) + 12 * 60 * MIN)) === 5;
    if (!isFriday && !rep.absent.includes(d)) return d;
  }
  return 0;
}

// أول شات في يوم السيلز بيبقى أول الشيفت والتاني آخره، عشان مواعيد الحضور تطلع واقعية.
const chatsOnDay = new Map();

function buildChat(rep, scenario, index, seq) {
  const customerName = `${pick(FIRST)} ${pick(LAST)}`;
  const phone = `2010000${String(10000 + index)}`; // أرقام متسلسلة وهمية
  const chatId = `${phone}@c.us`;
  const lines = scenario.msgs(pick(MAJORS));
  const span = lines[lines.length - 1][0];
  const endAgo = seq % 7 === 0 ? 0 : seq % 7 === 1 ? 1 : seq % 7 === 2 ? int(2, 6) : int(2, HISTORY_DAYS - 6);
  const startAgo = Math.min(HISTORY_DAYS - 1, endAgo + span);

  const messages = [];
  const byKey = {};
  let day = null, cursor = 0;
  for (const [offset, sender, text, extra = {}] of lines) {
    const target = workingDay(rep, Math.max(0, startAgo - offset));
    if (target !== day) {
      day = target;
      const midnight = midnightOf(day);
      const open = midnight + rep.start * 60 * MIN, close = midnight + rep.end * 60 * MIN;
      const dayKey = `${rep.id}:${day}`;
      const nth = (chatsOnDay.get(dayKey) || 0) + 1;
      chatsOnDay.set(dayKey, nth);
      // لو السكريبت اشتغل الصبح بدري، شاتات النهارده بتبقى بالليل عشان تقرير اليوم ميبقاش فاضي.
      cursor = day === 0 && NOW < open + 60 * MIN
        ? midnight + between(5, Math.max(6, (NOW - midnight) / MIN * 0.6)) * MIN
        : nth === 1 ? open + between(-8, 8) * MIN
          : nth === 2 ? close - between(20, 45) * MIN
            : open + Math.pow(rnd(), 1.2) * (close - open) * 0.92;
      cursor = Math.max(cursor, messages.length ? messages[messages.length - 1].ts + MIN : 0);
    } else {
      cursor += (sender === S ? between(...rep.reply) : between(1, 7)) * MIN;
    }
    if (cursor > NOW) break; // مفيش رسايل من المستقبل
    const ts = Math.floor(cursor / 1000) * 1000;
    const message = { ts, sender: sender === S ? 'sales' : 'customer', text, voice: extra.voice || 0, tone: extra.tone || '', key: extra.k || '' };
    messages.push(message);
    if (extra.k) byKey[extra.k] = message;
  }
  return { rep, scenario, customerName, phone, chatId, messages, byKey, complete: messages.length === lines.length };
}

function buildQc(chat) {
  const { scenario, rep, byKey, complete } = chat;
  const time = m => m ? formatCairoTime(new Date(m.ts)) : '';
  const insufficient = Boolean(scenario.insufficient) || chat.messages.length < 4;
  const level = Math.max(0.1, Math.min(1, scenario.quality * 0.75 + rep.skill * 0.25 + between(-0.06, 0.06)));
  const reached = { lead_type: 1, rapport: 2, discovery: 3, turkey_guidance: 4, trust: 5, objections: 6, closing: 8, follow_up: 3 };
  const axes = SCORE_AXES.map(axis => {
    const evaluable = !insufficient && scenario.stage >= reached[axis.key];
    return { key: axis.key, score: evaluable ? Math.round(axis.weight * Math.max(0, Math.min(1, level + between(-0.12, 0.12)))) : null,
      note: evaluable ? (level > 0.75 ? 'أداء واضح ومدعوم بالمحادثة.' : 'محتاج تحسين في المرحلة دي.') : 'غير قابل للتقييم' };
  });
  const scored = axes.filter(a => a.score !== null);
  const weight = key => SCORE_AXES.find(a => a.key === key).weight;
  const overallScore = scored.length ? Math.round(scored.reduce((s, a) => s + a.score, 0) * 100 / scored.reduce((s, a) => s + weight(a.key), 0)) : 0;
  const dealSource = byKey.deal;
  const deal = complete || dealSource
    ? { history: '', ...scenario.deal, evidence: dealSource ? dealSource.text : '', evidenceTime: time(dealSource), evidenceSource: dealSource && dealSource.voice ? 'voice' : 'text' }
    : { status: 'none', probability: 10, reason: 'المحادثة لسه شغالة.', blocker: '', history: '', evidence: '', evidenceTime: '', evidenceSource: 'text' };
  const nextDefined = Boolean(scenario.next && byKey.next);
  return {
    summary: scenario.summary, overallScore, evidenceStatus: insufficient ? 'insufficient' : 'sufficient', journeyStage: scenario.stage,
    leadType: scenario.leadType, leadPriority: scenario.priority, decisionMaker: scenario.decision, axes,
    violations: (scenario.violations || []).filter(v => byKey[v[1]]).map(([code, key, explanation, betterReply, quoteFrom = 'sales']) =>
      ({ code, quote: byKey[key].text, time: time(byKey[key]), explanation, betterReply, quoteFrom })),
    strengths: insufficient ? [] : scenario.strengths || [],
    packageDiscussed: scenario.pkg, priceQuoted: scenario.price, priceCorrect: scenario.priceCorrect !== false,
    unansweredQuestions: (scenario.questions || []).filter(q => !q[1] || byKey[q[1]]).map(([question, key, status, inPlaybook, salesReply]) =>
      ({ question, time: time(byKey[key]), askedBy: 'student', status, salesReply, inPlaybook, playbookAnswer: inPlaybook ? 'الحد الأدنى للبكالوريوس 70%.' : '' })),
    concerns: deal.blocker ? [deal.blocker] : [],
    nextStep: { defined: nextDefined, description: nextDefined ? scenario.next[0] : '', due: nextDefined ? scenario.next[1] : '' },
    conduct: { flags: (scenario.conduct || []).filter(f => byKey[f[2]]).map(([type, severity, key, explanation]) =>
      ({ type, severity, quote: byKey[key].text, quoteFrom: 'sales', time: time(byKey[key]), explanation })) },
    deal, playbookVersion: PLAYBOOK_VERSION
  };
}

const hashContact = id => crypto.createHash('sha256').update('whatsi-contact-v1:' + id).digest('hex'); // نفس contactHash في database.js

async function main() {
  assertSafeTarget();
  await db.initialize();
  const prisma = db.getPrisma();
  await assertNoRealData(prisma);
  await clearDemo(prisma);

  const chats = [];
  for (const rep of REPS) {
    for (let i = 0; i < CHATS_PER_REP; i++) chats.push(buildChat(rep, scenarioFor(rep, i), chats.length, i));
  }
  const live = chats.filter(chat => chat.messages.length);

  const texts = [], voices = [], contacts = [], seen = [];
  let n = 0;
  for (const chat of live) {
    const last = chat.messages[chat.messages.length - 1];
    for (const m of chat.messages) {
      const base = { accountId: chat.rep.id, accountName: chat.rep.name, customerName: chat.customerName, customerPhone: db.formatPhoneNumber(chat.phone),
        chatId: chat.chatId, messageId: `demo_${++n}`, sender: m.sender, timestamp: new Date(m.ts), displayTime: formatCairoTime(new Date(m.ts)) };
      if (!m.voice) { texts.push({ ...base, text: m.text }); continue; }
      const failed = rnd() < 0.12 && m.key !== 'deal'; // شوية فويسات فشل تفريغها عشان نصمم الحالة دي
      voices.push({ ...base, durationSec: m.voice, transcript: failed ? null : m.text,
        toneAnalysis: failed ? 'تعذر التفريغ: HTTP 403 from WhatsApp server' : `${m.tone}\nتصنيف المحتوى: غير مسيء` });
    }
    const first = chat.messages[0];
    for (const id of [`phone:${chat.phone}`, `chat:${chat.phone}`]) contacts.push({ contactHash: hashContact(id), firstContactAt: new Date(first.ts), firstAccountId: chat.rep.id });
    const unread = last.sender === 'customer' && rnd() < 0.5 ? 1 : 0;
    seen.push({ accountId: chat.rep.id, chatId: chat.chatId, seenAt: new Date(unread ? first.ts : last.ts), unreadCount: unread });
  }
  const byTime = (a, b) => a.timestamp - b.timestamp;
  await prisma.message.createMany({ data: texts.sort(byTime) });
  await prisma.audioMessage.createMany({ data: voices.sort(byTime) });
  await prisma.customerContactHistory.createMany({ data: contacts });
  await prisma.salesChatSeen.createMany({ data: seen });

  // تقييم كل شات
  await prisma.customerProfile.createMany({ data: live.map(chat => {
    const qc = buildQc(chat);
    chat.qc = qc;
    const first = chat.messages[0].ts, last = chat.messages[chat.messages.length - 1].ts;
    return {
      chatId: chat.chatId, customerPhone: db.formatPhoneNumber(chat.phone), customerName: chat.customerName,
      firstAccountName: chat.rep.name, lastAccountName: chat.rep.name, accountId: chat.rep.id,
      firstContactAt: new Date(first), lastContactAt: new Date(last), brief: `${qc.summary}\nآخر موقف: ${qc.deal.reason}`,
      qcScore: qc.evidenceStatus === 'insufficient' ? null : qc.overallScore, qcPayload: qc,
      qcEvaluatedAt: new Date(Math.min(NOW, last + 50 * MIN)), qcSourceAt: new Date(last), playbookVersion: PLAYBOOK_VERSION
    };
  }) });

  await prisma.$executeRaw`
    INSERT INTO chat_qc (account_id, chat_id, account_name, qc_score, qc_payload, qc_evaluated_at, qc_source_at, playbook_version)
    SELECT account_id, chat_id, last_account_name, qc_score, qc_payload, qc_evaluated_at, qc_source_at, playbook_version FROM customer_profiles WHERE account_id LIKE 'demo-%'`;
  // البرنامج كان متصل طول الفترة، ماعدا يوم 16 عند يوسف: غيابه فيه مش محسوب عليه.
  for (const rep of REPS) {
    await prisma.$executeRaw`
      INSERT INTO account_uptime (account_id, bucket_at)
      SELECT ${rep.id}, t FROM generate_series(${new Date(midnightOf(HISTORY_DAYS))}::timestamptz, ${new Date(Math.floor(NOW / 300000) * 300000)}::timestamptz, INTERVAL '5 minutes') t
      WHERE NOT (${rep.id} = 'demo-youssef' AND t >= ${new Date(midnightOf(16))}::timestamptz AND t < ${new Date(midnightOf(15))}::timestamptz)
      ON CONFLICT DO NOTHING`;
  }

  // الدرجة اليومية لكل سيلز + استهلاك Gemini تقديري
  const improvements = ['تحديد خطوة تالية بميعاد في آخر كل محادثة.', 'اكتشاف صاحب القرار بدري.', 'متابعة تضيف قيمة بدل «ها عملت إيه؟».', 'الالتزام بأسعار الباقات المعتمدة.'];
  const scores = [], usage = [];
  for (const rep of REPS) {
    for (let d = HISTORY_DAYS - 1; d >= 1; d--) {
      if (workingDay(rep, d) !== d) continue;
      const trend = (HISTORY_DAYS - d) / HISTORY_DAYS * (rep.skill < 0.7 ? 7 : 3);
      const date = getCairoDateString(new Date(midnightOf(d) + 12 * 60 * MIN));
      scores.push({ accountId: rep.id, accountName: rep.name, scoreDate: new Date(`${date}T00:00:00Z`), overallScore: Math.max(20, Math.min(98, Math.round(rep.skill * 88 + trend + between(-7, 7)))),
        improvement: pick(improvements), leadCount: int(1, 5), followupCount: int(2, 9), conversationCount: int(4, 13) });
      const inputTokens = int(18000, 60000), outputTokens = int(2500, 9000);
      usage.push({ occurredAt: new Date(midnightOf(d) + 15 * 60 * MIN), callType: pick(['chat_qc', 'chat_qc', 'daily_report', 'audio_transcription']), accountId: rep.id, model: 'gemini-3.1-flash-lite',
        status: 'success', inputTokens, inputTextTokens: inputTokens, outputTokens, estimatedCostUsd: (inputTokens * 0.25 + outputTokens * 1.5) / 1e6 });
    }
  }
  await prisma.salesDailyScore.createMany({ data: scores });
  await prisma.geminiUsage.createMany({ data: usage });

  // تقارير محفوظة لكل فترة، ببصمة نفس الرسايل، عشان فتح التقرير ميطلبش Gemini.
  const today = db.getLocalDateString();
  const yesterday = getCairoDateString(new Date(midnightOf(1) + 12 * 60 * MIN));
  const tomorrow = new Date(midnightOf(-1)).toISOString();
  let reports = 0;
  for (const accountId of [null, ...REPS.map(r => r.id)]) {
    for (const [period, date] of [['today', today], ['yesterday', yesterday], ['last48h', today], ['last7days', today]]) {
      const [messages, audio] = await Promise.all([db.getTodayMessages(accountId, date, period), db.getAudioMessages(accountId, date, period)]);
      if (!messages.length && !audio.length) continue;
      const reportScores = REPS.filter(r => !accountId || r.id === accountId).map(r => ({
        accountId: r.id, accountName: r.name, overallScore: Math.round(r.skill * 90), improvement: improvements[0], evidenceStatus: 'sufficient', evidenceNote: '', violationCodes: [] }));
      const sourceVersion = await db.getDailyReportRevision(accountId, date, period);
      await db.storeDailyReportCache(accountId, date, sourceVersion, {
        success: true, period, date, report: '### الخلاصة\nتقرير وهمي للتجربة على الواجهة.', scores: reportScores, model: 'demo',
        playbookVersion: PLAYBOOK_VERSION, processedManifest: db.buildReportInputManifest(messages, audio), cacheValidUntil: tomorrow
      }, period);
      reports++;
    }
  }

  const deals = {};
  for (const chat of live) deals[chat.qc.deal.status] = (deals[chat.qc.deal.status] || 0) + 1;
  console.log(`تم: ${REPS.length} سيلز، ${live.length} شات، ${texts.length} رسالة، ${voices.length} فويس، ${scores.length} تقييم يومي، ${reports} تقرير محفوظ.`);
  console.log('حالات الصفقات:', deals);
  console.log('التقارير المحفوظة صالحة للنهارده بس؛ شغّل السكريبت تاني كل يوم شغل عشان التواريخ تتحدث.');
}

main().catch(err => { console.error('تعذر إنشاء البيانات الوهمية:', err.message); process.exitCode = 1; })
  .finally(() => db.close().catch(() => {}));
