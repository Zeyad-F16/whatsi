// صفحة تقرير المدير: تجيب البيانات من /api/manager-report وتعرضها جاهزة للطباعة كـ PDF.
(function () {
  const VIOLATIONS = {
    V01: 'بيع قبل الفهم', V02: 'استجواب أو مقاطعة', V03: 'مهاجمة مكاتب أخرى أو السخرية', V04: 'جدال لإثبات خطأ العميل',
    V05: 'وعود غير دقيقة أو مبالغة', V06: 'ضغط للإغلاق', V07: 'إنهاء بدون خطوة تالية', V08: 'متابعة بلا قيمة',
    V09: 'تجاهل صاحب القرار', V10: 'التعامل مع العميل كـ CRM', V11: 'إغراق بالتفاصيل', V12: 'عدم شفافية في الفلوس أو العقد',
    V13: 'عرض نظام ملغي (منحة جزئية/دفع سنوي)', V14: 'تجاهل سؤال صريح', V15: 'أسلوب غير مهني',
    V16: 'خطأ في الباقة أو السعر', V17: 'معلومة خاطئة عن المنحة'
  };
  const CRITICAL = new Set(['V05', 'V06', 'V12', 'V13', 'V15', 'V16', 'V17']);
  const STAGES = { 1: 'فهم نوع الطالب', 2: 'بناء العلاقة', 3: 'اكتشاف الاحتياج', 4: 'توجيه رؤيته عن تركيا', 5: 'تعريف الشركة وبناء الثقة',
    6: 'التواصل مع ولي الأمر', 7: 'التوجيه والبيع', 8: 'رسم الرحلة والطمأنة', 9: 'الإغلاق والمتابعة' };
  const PACKAGES = { launch: { name: 'الانطلاق', price: 5000 }, excellence: { name: 'التميز', price: 10000 }, integrated: { name: 'المتكاملة', price: 15000 } };
  const DEALS = [
    { key: 'committed', title: 'شبه مقفول', cls: 'good' },
    { key: 'waiting_family', title: 'مستني الأهل', cls: 'warn' },
    { key: 'negotiating', title: 'بيتفاوض', cls: 'info' },
    { key: 'no_money', title: 'مفيش فلوس', cls: 'warn' },
    { key: 'backed_out', title: 'رجع في كلامه', cls: 'bad' },
    { key: 'cold', title: 'بارد / مبطل يرد', cls: 'dim' }
  ];
  const DEAL_BY_KEY = Object.fromEntries(DEALS.map(d => [d.key, d]));
  const CONDUCT = { excessive_joking: 'هزار زيادة عن اللزوم', personal: 'كلام شخصي برة الشغل', side_deal: 'فلوس أو اتفاق من برة الشركة',
    badmouthing: 'بيتكلم وحش عن الشركة', suspicious: 'حاجة غريبة تستاهل مراجعة' };
  const SEVERITY = { high: 'خطير', medium: 'متوسط', low: 'بسيط' };
  const Q_STATUS = { no_reply: 'محدش رد', unable: 'السيلز مكنش عارف', wrong: 'إجابة غلط', vague: 'رد عام مش إجابة', answered: 'اتجاوب' };

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDate = d => d.split('-').reverse().join('/');
  const band = s => s === null || s === undefined ? '' : s >= 75 ? 'good' : s >= 55 ? 'warn' : 'bad';
  const bandLabel = s => s === null || s === undefined ? 'مفيش تقييم كافي' : s >= 85 ? 'ممتاز' : s >= 75 ? 'جيد جدًا' : s >= 60 ? 'جيد' : s >= 45 ? 'محتاج تحسين' : 'ضعيف';
  const reply = m => m === null || m === undefined ? '—' : m < 1 ? 'أقل من دقيقة' : m < 60 ? `${m} د` : `${Math.floor(m / 60)} س ${m % 60 ? `${m % 60} د` : ''}`;
  const pct = v => v === null || v === undefined ? '—' : `${v}%`;
  const student = c => {
    const name = c.customer && !/^\+?\d[\d\s]{6,}$/.test(String(c.customer).trim()) ? c.customer : '';
    return name ? `<b>${esc(name)}</b>${c.customerPhone ? `<br><small class="ltr">${esc(c.customerPhone)}</small>` : ''}`
      : `<b class="ltr">${esc(c.customerPhone || c.customer || 'طالب')}</b>`;
  };
  const pkg = key => PACKAGES[key] ? `${PACKAGES[key].name} (${PACKAGES[key].price.toLocaleString('en-US')})` : '';

  function kpi(value, label, cls = '') { return `<div class="kpi ${cls}"><b>${value}</b><span>${label}</span></div>`; }

  const daysAr = n => n === 1 ? 'يوم واحد' : n === 2 ? 'يومين' : n <= 10 ? `${n} أيام` : `${n} يوم`;
  const dur = m => !m ? '—' : m < 60 ? `${m} د` : `${Math.floor(m / 60)} س${m % 60 ? ` ${m % 60} د` : ''}`;
  const cell = (days, min, cls) => days ? `<span class="${cls}">${dur(min)}</span><br><small>في ${daysAr(days)}</small>` : '<span class="c-zero">—</span>';

  function payCards(t) {
    const card = (cls, value, label, tag, has) => `<div class="pay ${has ? cls : 'zero'}"><b>${value}</b><span>${label}</span>${has ? `<em>${tag}</em>` : ''}</div>`;
    return `<div class="pay-grid">
      ${card('bonus', t.bonusDays ? dur(t.bonusMin) : '—', `شغل فعلي قبل 10 ص · في ${daysAr(t.bonusDays)}`, 'بونص', t.bonusDays)}
      ${card('ot', t.overtimeDays ? dur(t.overtimeMin) : '—', `شغل فعلي بعد 6 م أو يوم الجمعة · في ${daysAr(t.overtimeDays)}`, 'أوفر تايم', t.overtimeDays)}
      ${card('cut', t.lateDays ? dur(t.lateMin) : '—', `تأخير عن 10 ص · في ${daysAr(t.lateDays)}`, 'خصم', t.lateDays)}
      ${card('cut', t.slackDays ? dur(t.slackMin) : '—', `تكاسل والطلاب مستنيين · في ${daysAr(t.slackDays)}`, 'خصم', t.slackDays)}
      ${card('cut', t.absentDays || '—', 'يوم غياب / من غير نشاط', 'خصم', t.absentDays)}
    </div>`;
  }

  function payTable(reps) {
    return `<table class="pay-table">
      <thead><tr><th>السيلز</th><th>بونص<br>(شغل قبل 10)</th><th>أوفر تايم<br>(شغل بعد 6 / الجمعة)</th><th>تأخير<br>(خصم)</th><th>تكاسل<br>(خصم)</th><th>غياب<br>(خصم)</th><th>مشي قبل 6</th></tr></thead>
      <tbody>${reps.map(r => { const t = r.totals; return `<tr>
        <td><b>${esc(r.accountName)}</b><br><small>اشتغل ${t.daysWorked} من ${t.workDays} يوم</small></td>
        <td>${cell(t.bonusDays, t.bonusMin, 'c-bonus')}</td>
        <td>${cell(t.overtimeDays, t.overtimeMin, 'c-ot')}</td>
        <td>${cell(t.lateDays, t.lateMin, 'c-bad')}</td>
        <td>${cell(t.slackDays, t.slackMin, 'c-bad')}</td>
        <td>${t.absentDays ? `<span class="c-bad">${t.absentDays} يوم</span>` : '<span class="c-zero">—</span>'}</td>
        <td>${t.earlyLeaveDays ? `${t.earlyLeaveDays} يوم<br><small>${dur(t.earlyLeaveMin)}</small>` : '<span class="c-zero">—</span>'}</td>
      </tr>`; }).join('')}</tbody></table>`;
  }

  function activityKpis(t) {
    return `<div class="kpis">
      ${kpi(t.shiftHours ? `${t.activeHours} من ${t.shiftHours}` : '—', `ساعة كان بيرد فيها جوه الشيفت${t.activePct !== null ? ` · ${t.activePct}%` : ''}`, t.activePct === null ? '' : t.activePct >= 75 ? 'good' : t.activePct >= 50 ? 'warn' : 'bad')}
      ${kpi(t.neglectHours, 'ساعة مردّش فيها وكان في طلاب مستنيين', t.neglectHours ? 'bad' : 'good')}
      ${kpi(t.shiftChats, 'شات رد عليه جوه الشيفت (مجموع الأيام)')}
      ${t.team ? kpi(t.unreplied, 'طالب آخر رسالة منه ومحدش رد', t.unreplied ? 'warn' : 'good')
        : kpi(reply(t.medianReplyMin), `سرعة الرد المعتادة · ${pct(t.under5)} خلال 5 د`, t.medianReplyMin === null ? '' : t.medianReplyMin <= 5 ? 'good' : t.medianReplyMin <= 15 ? 'warn' : 'bad')}
    </div>`;
  }

  function teamSummary(data, reps) {
    const single = reps.length === 1;
    const all = reps.flatMap(r => r.days.flatMap(d => d.evaluatedChats));
    const scored = all.filter(c => c.scorable);
    const avg = scored.length ? Math.round(scored.reduce((s, c) => s + c.score, 0) / scored.length) : null;
    const committed = all.filter(c => c.deal && c.deal.status === 'committed');
    const value = committed.reduce((s, c) => s + (PACKAGES[c.package]?.price || 0), 0);
    const sum = key => reps.reduce((s, r) => s + (r.totals[key] || 0), 0);
    const shiftHours = sum('shiftHours'), activeHours = sum('activeHours');
    const merged = { ...reps[0].totals, shiftHours, activeHours, activePct: shiftHours ? Math.round(activeHours * 100 / shiftHours) : null,
      neglectHours: sum('neglectHours'), shiftChats: sum('shiftChats'),
      team: !single, unreplied: sum('unreplied') };
    const compare = single ? '' : `<h3>مقارنة السيلز</h3>
      <table>
        <thead><tr><th>السيلز</th><th>متوسط أول رسالة</th><th>متوسط آخر رسالة</th><th>ساعات نشاط</th><th>ساعات من غير رد</th><th>شاتات</th><th>سرعة الرد</th><th>الدرجة</th><th>غلطات خطيرة</th><th>ديلز مقفولة</th></tr></thead>
        <tbody>${reps.map(r => { const t = r.totals; return `<tr>
          <td><b>${esc(r.accountName)}</b></td>
          <td class="num">${t.avgFirst}</td><td class="num">${t.avgLast}</td>
          <td class="num">${t.activeHours} من ${t.shiftHours}</td>
          <td class="num ${t.neglectHours ? 'score bad' : ''}">${t.neglectHours}</td>
          <td class="num">${t.chats}</td>
          <td class="num">${reply(t.medianReplyMin)}</td>
          <td class="num"><span class="score ${band(t.avgScore)}">${t.avgScore ?? '—'}</span></td>
          <td class="num ${t.critical ? 'score bad' : ''}">${t.critical}</td>
          <td class="num"><b>${t.deals.committed || 0}</b></td>
        </tr>`; }).join('')}</tbody>
      </table>`;
    return `
      <div class="policy">🕘 مواعيد الشغل الرسمية: <b>من ${esc(data.policy.start)} لـ ${esc(data.policy.end)}</b> · <b>${esc(data.policy.offDay)} إجازة</b> · كل المواعيد بتوقيت القاهرة، واليوم بيبدأ 12 ص.</div>
      <h2>1) الحضور والحساب${single ? '' : ' لكل سيلز'}</h2>
      ${single ? payCards(reps[0].totals) : payTable(reps)}
      <h2>2) هل كان شغال فعلًا جوه الشيفت؟</h2>
      ${activityKpis(merged)}
      <h2>3) جودة البيع</h2>
      <div class="kpis">
        ${kpi(avg === null ? '—' : `${avg}/100`, `درجة الالتزام بالـ Playbook · ${bandLabel(avg)}`, band(avg))}
        ${kpi(all.length, 'شات اتقيّم')}
        ${kpi(committed.length, `ديل شبه مقفول${value ? ` · ${value.toLocaleString('en-US')} جنيه` : ''}`, committed.length ? 'good' : '')}
        ${kpi(all.filter(c => c.critical).length, 'شات فيه غلطة خطيرة', all.some(c => c.critical) ? 'bad' : 'good')}
      </div>
      ${compare}
      <p class="note">
        • <b>بونص:</b> وقت الشغل الفعلي قبل 10 ص (من 6 ص). • <b>أوفر تايم:</b> وقت الشغل الفعلي بعد 6 م، أو بعد 12 بالليل، أو يوم الجمعة.
        • <b>وقت الشغل الفعلي:</b> الرسايل اللي بينها 15 دقيقة أو أقل تتحسب شغل متصل، ومدتها من أول رسالة لآخر رسالة + دقيقة. يعني لو رد رسالة واحدة الساعة 10 بالليل تتحسب دقيقة واحدة بس، مش 4 ساعات. أقل من 5 دقايق مش بيتحسب بونص أو أوفر تايم.
        • <b>تأخير:</b> أول رسالة بعد 10 ص بأكتر من ${data.policy.graceMin} دقيقة. • <b>تكاسل:</b> ${data.policy.idleGapMin} دقيقة أو أكتر جوه الشيفت (بين أول وآخر رسالة) فيها طالب مستني رد والسيلز مبعتش ولا رسالة لأي حد. الطالب يتحسب مستني لو سأل أو طلب حاجة أو بعت فويس، أو لو السيلز رد عليه في نفس اليوم.
        • <b>غياب:</b> يوم عمل مفيهوش ولا رسالة من السيلز، يا إما غاب يا إما البرنامج كان مقفول.</p>`;
  }

  const EXTRA_KINDS = new Set(['bonus', 'overtime', 'outside']);
  const shiftTags = d => { const l = d.tags.filter(t => !EXTRA_KINDS.has(t.kind)); return l.length ? l : [{ cls: 'dim', text: d.isWorkDay ? '—' : 'إجازة (الجمعة)' }]; };
  const durLabel = m => !m ? '—' : m < 60 ? `${m} د` : `${Math.floor(m / 60)} س${m % 60 ? ` ${m % 60} د` : ''}`;
  function attendanceTable(rep) {
    const rows = rep.days.map(d => `<tr class="${!d.isWorkDay && !d.salesMsgs ? 'row-dim' : ''}">
      <td><b>${esc(d.weekday)}</b><br><small>${fmtDate(d.date)}</small></td>
      <td class="num">${d.shiftFirstLabel ?? d.firstLabel}</td><td class="num">${d.shiftLastLabel ?? d.lastLabel}</td>
      <td><div class="tags">${shiftTags(d).map(t => `<span class="pill ${t.cls}">${esc(t.text)}</span>`).join('')}</div></td>
      <td class="num">${d.shiftMsgs || '—'}</td>
      <td class="num">${d.shiftChats || '—'}</td>
      <td class="num">${reply(d.medianReplyMin)}</td>
      <td class="num">${d.longestWaitMin ? reply(d.longestWaitMin) : '—'}</td>
      <td class="num ${d.unreplied ? 'score warn' : ''}">${d.unreplied || '—'}</td>
    </tr>`).join('');
    return `<h3>الحضور يوم بيوم (جوه الشيفت بس)</h3>
      <table>
        <thead><tr><th style="width:12%">اليوم</th><th>أول رسالة في الشيفت</th><th>آخر رسالة في الشيفت</th><th style="width:34%">الحالة</th><th>رسايل في الشيفت</th><th>شاتات في الشيفت</th><th>سرعة الرد</th><th>أطول انتظار</th><th>من غير رد</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }

  // كل مرة اشتغل فيها برة المواعيد: الساعة بالظبط، المدة الفعلية، الرسايل والطلاب
  function outsideTable(rep) {
    const dur = m => m < 60 ? `${m} د` : `${Math.floor(m / 60)} س${m % 60 ? ` ${m % 60} د` : ''}`;
    const rows = [];
    for (const d of rep.days) {
      const list = d.outsideSessions || [];
      if (!list.length) continue;
      const totals = {};
      for (const x of list) { const k = x.kind === 'offday' ? 'after' : x.kind; totals[k] = (totals[k] || 0) + x.minutes; }
      list.forEach((x, i) => {
        const k = x.kind === 'offday' ? 'after' : x.kind;
        const counted = totals[k] >= 5;
        rows.push(`<tr class="${i === 0 ? 'day-start' : ''}">
          ${i === 0 ? `<td rowspan="${list.length}"><b>${esc(d.weekday)}</b><br><small>${fmtDate(d.date)}</small></td>` : ''}
          <td>${esc(x.kindLabel)}</td>
          <td class="num">${x.fromLabel === x.toLabel ? esc(x.fromLabel) : `من ${esc(x.fromLabel)} لـ ${esc(x.toLabel)}`}</td>
          <td class="num"><b>${dur(x.minutes)}</b></td>
          <td class="num">${x.msgs}</td>
          <td class="num">${x.students || '—'}</td>
          <td class="${counted ? (x.kind === 'before' ? 'c-bonus' : 'c-ot') : 'c-muted'}">${counted ? `محسوب ${x.kind === 'before' ? 'بونص' : 'أوفر تايم'}` : 'مش محسوب (أقل من 5 د)'}</td>
        </tr>`);
      });
    }
    if (!rows.length) return '';
    return `<h3>كل مرة اشتغل فيها برة المواعيد</h3>
      <table>
        <thead><tr><th style="width:12%">اليوم</th><th>إمتى</th><th>الوقت بالظبط</th><th>المدة الفعلية</th><th>رسايل السيلز</th><th>طلاب</th><th>الحساب</th></tr></thead>
        <tbody>${rows.join('')}</tbody>
      </table>
      <p class="note">المدة = من أول رسالة لآخر رسالة في المرة دي + دقيقة، فالرد الواحد = دقيقة واحدة بس. الرسايل اللي بينها 15 دقيقة أو أقل تتحسب مرة واحدة متصلة. أقل من 5 دقايق في اليوم مش بيتحسب بونص أو أوفر تايم.</p>`;
  }

  function hoursHeatmap(rep) {
    const days = rep.days.filter(d => d.isWorkDay || d.salesMsgs);
    if (!days.length) return '';
    const head = days[0].hours.map(h => `<th>${h.label}</th>`).join('');
    const rows = days.map(d => `<tr>
      <td><b>${esc(d.weekday)}</b> <small>${fmtDate(d.date).slice(0, 5)}</small>${d.gaps.length ? `<div class="gaps">${d.gaps.slice(0, 2).map(g => `سكت من ${g.from} لـ ${g.to}`).join('<br>')}</div>` : ''}</td>
      ${d.hours.map(h => `<td class="h ${h.cls}" title="${h.waitingMin} د انتظار">${h.cls === 'active' ? h.sales : h.cls === 'neglect' ? '✕' : ''}</td>`).join('')}
      <td class="sum">${d.isWorkDay && d.shiftHours ? `<b>${d.activeHours} من ${d.shiftHours} ساعات</b>${(d.activeRanges || []).length ? `<br><small>${d.activeRanges.map(r => `من ${r.from} لـ ${r.to}`).join('<br>')}</small>` : ''}${d.neglectHours ? `<br><span class="c-bad">${d.neglectHours} من غير رد</span>` : ''}` : '—'}</td>
    </tr>`).join('');
    return `<h3>النشاط ساعة بساعة جوه الشيفت (من 10 ص لـ 6 م)</h3>
      <div class="legend"><span><i class="h active"></i>بيرد (الرقم = عدد رسايله)</span><span><i class="h neglect"></i>مبعتش ولا رسالة وفي طالب مستني</span><span><i class="h quiet"></i>هادي: مفيش طلاب مستنيين</span><span><i class="h off"></i>إجازة</span></div>
      <table class="heat"><thead><tr><th>اليوم</th>${head}<th>نشاط</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  function dealsSection(rep) {
    const chats = rep.days.flatMap(d => d.evaluatedChats);
    const chips = DEALS.map(d => `<div class="deal-chip"><b class="score ${d.cls === 'dim' ? '' : d.cls}">${rep.totals.deals[d.key] || 0}</b><span>${d.title}</span></div>`).join('');
    const hot = chats.filter(c => c.deal && ['committed', 'waiting_family', 'backed_out', 'no_money'].includes(c.deal.status))
      .sort((a, b) => ['committed', 'waiting_family', 'backed_out', 'no_money'].indexOf(a.deal.status) - ['committed', 'waiting_family', 'backed_out', 'no_money'].indexOf(b.deal.status) || (b.deal.probability || 0) - (a.deal.probability || 0));
    const rows = hot.map(c => {
      const g = DEAL_BY_KEY[c.deal.status] || { title: c.deal.status, cls: 'dim' };
      return `<tr>
        <td>${student(c)}</td>
        <td><span class="pill ${g.cls}">${g.title}</span>${c.deal.probability ? ` <small>${c.deal.probability}%</small>` : ''}</td>
        <td>${pkg(c.package) || '—'}</td>
        <td>${esc(c.deal.reason || '')}${c.deal.blocker ? `<br><small>🚧 ${esc(c.deal.blocker)}</small>` : ''}</td>
        <td>${c.nextStep ? esc(c.nextStep) : '<span class="pill bad">مفيش خطوة جاية</span>'}</td>
      </tr>`;
    }).join('');
    return `<h3>الصفقات</h3><div class="deal-chips">${chips}</div>
      ${hot.length ? `<table><thead><tr><th>الطالب</th><th>الموقف</th><th>الباقة</th><th>السبب / العائق</th><th>الخطوة الجاية</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="empty">مفيش صفقات قريبة من القفل أو معلّقة في الفترة دي.</p>'}`;
  }

  function issuesSection(rep) {
    const chats = rep.days.flatMap(d => d.evaluatedChats);
    const top = rep.totals.topViolations || [];
    if (!top.length) return `<h3>أكتر الأخطاء المتكررة</h3><p class="empty">مفيش أخطاء متكررة ✅</p>`;
    return `<h3>أكتر الأخطاء المتكررة</h3>` + top.map(v => {
      const example = chats.flatMap(c => c.violationDetails || []).find(d => d.code === v.code && d.quote);
      return `<div class="issue ${CRITICAL.has(v.code) ? 'critical' : ''}">
        <div class="issue-title">${esc(VIOLATIONS[v.code] || v.code)}<span>اتكررت ${v.count} مرة${CRITICAL.has(v.code) ? ' · خطيرة' : ''}</span></div>
        ${example ? `<div class="quote">${example.quoteFrom === 'customer' ? '👤 الطالب' : '👔 السيلز'}: «${esc(example.quote)}»</div>` : ''}
        ${example && example.betterReply ? `<div class="better">✅ الأصح: «${esc(example.betterReply)}»</div>` : ''}
      </div>`;
    }).join('');
  }

  function alertsSection(rep) {
    let html = '';
    if (rep.textAbuse.length || rep.voiceAbuse.length) {
      html += `<div class="alert-box"><h3>🚨 كلام مسيء</h3>
        ${rep.textAbuse.map(a => `<div class="item"><b>${a.sender === 'sales' ? '👔 السيلز' : '👤 الطالب'}</b> (${esc(a.time)}) — ${esc(a.customerName || '')}: «${esc(a.text)}»</div>`).join('')}
        ${rep.voiceAbuse.map(a => `<div class="item"><b>🎤 فويس ${a.sender === 'sales' ? 'من السيلز' : 'من الطالب'}</b> (${esc(a.time)}) — ${esc(a.customerName || '')}: «${esc(a.transcript)}»</div>`).join('')}
      </div>`;
    }
    const conduct = rep.totals.conduct || [];
    if (conduct.length) {
      html += `<div class="alert-box warn"><h3>⚠️ سلوك محتاج انتباه</h3>
        ${conduct.map(f => `<div class="item"><b>${esc(CONDUCT[f.type] || f.type)}</b> <span class="pill ${f.severity === 'high' ? 'bad' : 'warn'}">${SEVERITY[f.severity] || ''}</span> — ${esc(f.customer || '')}: «${esc(f.quote)}»${f.explanation ? `<br><small>${esc(f.explanation)}</small>` : ''}</div>`).join('')}
      </div>`;
    }
    return html;
  }

  function questionsSection(rep) {
    if (!rep.questions.length) return '';
    return `<h3>أسئلة طلاب ملهاش إجابة صح</h3>
      <table><thead><tr><th>الطالب</th><th>السؤال</th><th>اللي حصل</th><th>رد السيلز</th></tr></thead><tbody>
      ${rep.questions.map(q => `<tr><td>${esc(q.customer)}</td><td>${esc(q.question)}</td><td><span class="pill ${q.status === 'wrong' || q.status === 'no_reply' ? 'bad' : 'warn'}">${Q_STATUS[q.status] || esc(q.status)}</span></td><td><small>${esc(q.salesReply || '—')}</small></td></tr>`).join('')}
      </tbody></table>`;
  }

  function dailyChats(rep) {
    const days = rep.days.filter(d => d.evaluatedChats.length);
    if (!days.length) return '';
    return `<h3>تفاصيل الشاتات يوم بيوم</h3>
      <p class="note">كل شات متسجل في آخر يوم اتكلم فيه. الدرجة على الشات كله، والأقل درجة الأول.</p>` + days.map(d => `
      <div class="day-block">
        <div class="day-title"><b>${esc(d.weekday)} ${fmtDate(d.date)}</b>
          <span>${d.evaluatedChats.length} شات · متوسط الدرجة <span class="score ${band(d.avgScore)}">${d.avgScore ?? '—'}</span>${d.critical ? ` · <span class="score bad">${d.critical} غلطة خطيرة</span>` : ''}</span></div>
        <table><thead><tr><th>الطالب</th><th>الدرجة</th><th>وصل لـ</th><th>الصفقة</th><th>الملاحظات</th></tr></thead><tbody>
        ${d.evaluatedChats.map(c => {
          const g = c.deal && DEAL_BY_KEY[c.deal.status];
          const problems = c.violations.map(code => `<span class="pill ${CRITICAL.has(code) ? 'bad' : 'warn'}">${esc(VIOLATIONS[code] || code)}</span>`).join(' ');
          return `<tr>
            <td>${student(c)}</td>
            <td class="num">${c.scorable ? `<span class="score ${band(c.score)}">${c.score}</span>` : '<small>كلام قليل</small>'}</td>
            <td><small>${esc(STAGES[c.stage] || '—')}</small>${c.package ? `<br><small>📦 ${pkg(c.package)}</small>` : ''}</td>
            <td>${g ? `<span class="pill ${g.cls}">${g.title}</span>` : '<small>—</small>'}</td>
            <td>${problems || '<small>مفيش أخطاء</small>'}${c.summary ? `<br><small>${esc(c.summary)}</small>` : ''}</td>
          </tr>`;
        }).join('')}
        </tbody></table>
      </div>`).join('');
  }

  function repPage(rep) {
    const t = rep.totals;
    return `<section class="page">
      <div class="rep-head">
        <div><h2>${esc(rep.accountName)}</h2>
          <small>الشيفت: من ${rep.schedule.startLabel} لـ ${rep.schedule.endLabel} · ${esc(rep.schedule.offDays.join('، '))} إجازة · اشتغل ${t.daysWorked} من ${t.workDays} يوم عمل${rep.trackedFrom && rep.trackedFrom > (rep.periodStart || '') ? ` · المراقبة بدأت ${fmtDate(rep.trackedFrom)}` : ''}</small></div>
        <div class="score-badge"><b>${t.avgScore ?? '—'}</b><span>${bandLabel(t.avgScore)}</span></div>
      </div>
      <h3>الحساب</h3>
      ${payCards(t)}
      ${alertsSection(rep)}
      <h2 class="sec">🏢 الشغل جوه الشيفت (من ${rep.schedule.startLabel} لـ ${rep.schedule.endLabel})</h2>
      ${attendanceTable(rep)}
      ${hoursHeatmap(rep)}
      <h3>هل كان شغال فعلًا؟</h3>
      ${activityKpis(t)}
      <div class="kpis">
        ${kpi(t.avgShiftFirst || '—', 'متوسط أول رسالة في الشيفت')}
        ${kpi(t.avgShiftLast || '—', 'متوسط آخر رسالة في الشيفت')}
        ${kpi(durLabel(t.shiftWorkMin), 'شغل فعلي جوه الشيفت')}
        ${kpi(t.unreplied, 'طالب آخر رسالة منه ومحدش رد', t.unreplied ? 'warn' : 'good')}
      </div>
      <h2 class="sec ot">⏰ البونص والأوفر تايم (الشغل برة مواعيد العمل)</h2>
      <div class="kpis">
        ${kpi(t.bonusDays ? durLabel(t.bonusMin) : '—', `بونص: شغل قبل 10${t.bonusDays ? ` في ${daysAr(t.bonusDays)}` : ''}`, t.bonusDays ? 'bonus' : '')}
        ${kpi(t.overtimeDays ? durLabel(t.overtimeMin) : '—', `أوفر تايم: بعد 6 أو بالليل أو الجمعة${t.overtimeDays ? ` في ${daysAr(t.overtimeDays)}` : ''}`, t.overtimeDays ? 'ot' : '')}
        ${kpi(durLabel(t.outsideWorkMin), `إجمالي الشغل الفعلي برة المواعيد · ${t.outsideMsgs || 0} رسالة`)}
        ${kpi(t.outsideChats, 'شات اتكلم فيه برة مواعيد العمل', t.outsideChats ? 'ot' : '')}
      </div>
      ${outsideTable(rep) || '<p class="note">مشتغلش برة مواعيد العمل في الفترة دي.</p>'}
      ${dealsSection(rep)}
      ${issuesSection(rep)}
      ${questionsSection(rep)}
      ${dailyChats(rep)}
    </section>`;
  }

  async function load() {
    const params = new URLSearchParams(location.search);
    const token = localStorage.getItem('whatsi_auth_token');
    const doc = document.getElementById('doc');
    if (!token) { doc.innerHTML = '<p class="error">لازم تسجل دخول في لوحة التقارير الأول.</p>'; return; }
    try {
      const res = await fetch(`/api/manager-report?${params.toString()}`, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'تعذر تحميل التقرير');
      const reps = data.reps.filter(r => r.totals.salesMsgs || r.totals.customerMsgs || r.totals.evaluated);
      reps.forEach(r => { r.periodStart = data.days[0]; });
      const single = Boolean(params.get('accountId')) && reps.length === 1;
      const scope = single ? reps[0].accountName : 'كل الفريق';
      document.title = `تقرير المبيعات - ${scope} - ${data.periodLabel} - ${new Date().toISOString().slice(0, 10)}`;
      doc.innerHTML = `
        <section class="page cover">
          <div class="cover-band">
            <div class="brand">Whatsi Z-ray · خطوة</div>
            <h1>${single ? `تقرير أداء ${esc(scope)}` : 'تقرير أداء فريق المبيعات'}</h1>
            <div class="sub">${esc(data.periodLabel)} · ${single ? 'سيلز' : `${reps.length} سيلز`}</div>
          </div>
          <div class="cover-meta">
            <div><small>من</small><b>${esc(data.fromLabel)}</b></div>
            <div><small>إلى</small><b>${esc(data.toLabel)}</b></div>
            <div><small>اتعمل في</small><b>${esc(data.generatedAt)}</b></div>
          </div>
          <div class="cover-body">${reps.length ? teamSummary(data, reps) : '<p class="empty">مفيش نشاط في الفترة دي.</p>'}</div>
        </section>
        ${reps.map(repPage).join('')}
        <p class="footer-note no-print">نهاية التقرير</p>`;
      const btn = document.getElementById('print-btn');
      btn.disabled = false;
      btn.addEventListener('click', () => window.print());
    } catch (err) {
      doc.innerHTML = `<p class="error">${esc(err.message)}</p>`;
    }
  }
  load();
})();
