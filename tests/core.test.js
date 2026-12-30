// اختبارات المنطق اللي بيأثر على الأرقام والخصومات. تشغيل: npm test
const test = require('node:test');
const assert = require('node:assert');
const { isConcludingCustomerMessage, calculateBusinessSeconds } = require('../timezone');
const rs = require('../report-service').__test;

test('رسالة الختام: الأسئلة والفويسات مش ختام', () => {
  for (const t of ['تمام بكام', 'طيب امتى', 'ماشي ابعتلي', 'شكرا بس السعر كام', 'طب والمصاريف', 'ممكن التفاصيل', '🎤']) {
    assert.strictEqual(isConcludingCustomerMessage(t), false, t);
  }
  for (const t of ['تمام شكرا', 'اوكي شكرا ليك', 'تمام 👍', 'ماشي', 'حاضر', 'ok thanks', '👍']) {
    assert.strictEqual(isConcludingCustomerMessage(t), true, t);
  }
});

test('مواعيد الموظف: من الموقع، والافتراضي 10–6 والجمعة إجازة', () => {
  const def = rs.shiftFor();
  assert.deepStrictEqual([def.start, def.end, def.offDayNames], [600, 1080, ['الجمعة']]);
  const custom = rs.shiftFor({ enabled: true, start: '09:30', end: '17:30', workDays: [0, 1, 2, 3, 4] });
  assert.deepStrictEqual([custom.start, custom.end, custom.startShort, custom.endShort], [570, 1050, '9:30', '5:30']);
  assert.deepStrictEqual(custom.offDayNames, ['السبت', 'الجمعة']);
  // مواعيد متقفلة → مواعيد الشركة
  assert.strictEqual(rs.shiftFor({ enabled: false, start: '08:00', end: '12:00' }).start, 600);
});

test('شيفت بيعدي نص الليل: 1 ص بتتحسب على شيفت امبارح', () => {
  const night = { enabled: true, start: '18:00', end: '02:00', workDays: [6] }; // السبت بس
  assert.deepStrictEqual([rs.shiftFor(night).start, rs.shiftFor(night).end], [1080, 1560]);
  const { isInShift } = require('../report-service');
  assert.strictEqual(isInShift(night, Date.parse('2026-01-03T20:00:00Z')), true);  // السبت 10 م
  assert.strictEqual(isInShift(night, Date.parse('2026-01-03T23:00:00Z')), true);  // الأحد 1 ص
  assert.strictEqual(isInShift(night, Date.parse('2026-01-04T01:00:00Z')), false); // الأحد 3 ص
  assert.strictEqual(isInShift(night, Date.parse('2026-01-04T20:00:00Z')), false); // الأحد 10 م
});

test('وقت الشغل الفعلي: رد واحد = دقيقة، والرسايل اللي بينها 15 د أو أقل = مرة واحدة', () => {
  const base = Date.UTC(2026, 0, 3, 8, 0); // 10:00 ص القاهرة
  const one = rs.workSessions([base + 12 * 3600000], base, base + 24 * 3600000);
  assert.strictEqual(one.minutes, 1);
  const s = rs.workSessions([base, base + 10 * 60000, base + 20 * 60000, base + 60 * 60000], base, base + 24 * 3600000);
  assert.strictEqual(s.sessions.length, 2);
  assert.strictEqual(s.sessions[0].minutes, 21);
  assert.strictEqual(s.minutes, 22);
});

test('المخالفات: الاقتباس اللي مش موجود في الشات بيتشال', () => {
  const messages = [
    { sender: 'customer', text: 'هو السعر كام للباقة المتكاملة؟' },
    { sender: 'sales', text: 'الباقة ب 20 ألف وخلاص كده' },
    { sender: 'sales', type: 'audio', transcript: 'ابعتلي الفلوس على رقمي الشخصي' }
  ];
  const qc = { violations: [
    { code: 'V05', quote: 'الباقة ب 20 ألف' },
    { code: 'V16', quote: 'ابعتلي الفلوس على رقمي الشخصي' },
    { code: 'V09', quote: 'انت مش فاهم حاجة خالص' },
    { code: 'V01', quote: 'ok' }
  ] };
  rs.verifyViolationQuotes(qc, messages);
  assert.deepStrictEqual(qc.violations.map(v => v.code), ['V05', 'V16']);
  assert.strictEqual(qc.violations[0].quoteFrom, 'sales');
  assert.deepStrictEqual(qc.unverifiedViolations, ['V09', 'V01']);
});

test('السلوك: الاقتباس المؤلف بيتشال', () => {
  const qc = { conduct: { flags: [{ type: 'insult', quote: 'يا غبي انت' }, { type: 'joke', quote: 'هههه ماشي يا عم' }] } };
  rs.verifyConductQuotes(qc, [{ sender: 'sales', text: 'هههه ماشي يا عم الحاج' }]);
  assert.deepStrictEqual(qc.conduct.flags.map(f => f.type), ['joke']);
});

test('الصفقة المقفولة لازم دليلها يكون من الطالب', () => {
  const qc = { deal: { status: 'committed', probability: 90, evidence: 'هحول الفلوس بكرة الصبح' } };
  rs.verifyDealEvidence(qc, [{ sender: 'sales', text: 'هحول الفلوس بكرة الصبح ان شاء الله؟' }]);
  assert.strictEqual(qc.deal.status, 'negotiating');
});

test('وقت الانتظار جوه مواعيد الشغل بس', () => {
  const sched = { enabled: true, start: '10:00', end: '18:00', workDays: [6, 0, 1, 2, 3, 4] };
  const from = new Date('2026-01-03T15:30:00Z'); // السبت 5:30 م القاهرة
  const to = new Date('2026-01-04T08:30:00Z');   // الأحد 10:30 ص
  assert.strictEqual(Math.round(calculateBusinessSeconds(from, to, sched) / 60), 60);
});

test('عرض الوقت والمدة', () => {
  assert.strictEqual(rs.minutesToLabel(600), '10:00 ص');
  assert.strictEqual(rs.minutesToLabel(1080), '6:00 م');
  assert.strictEqual(rs.durationLabel(125), '2 س 5 د');
});
