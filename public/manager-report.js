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
  const TRAINING = {
    V01: 'يفهم الطالب واحتياجه الأول قبل ما يعرض باقة', V02: 'يسأل سؤال واحد في المرة ويسمع للآخر',
    V03: 'ميتكلمش عن المكاتب التانية خالص', V04: 'يحتوي الاعتراض بدل ما يجادل', V05: 'ميوعدش بحاجة مش مكتوبة في الـ Playbook',
    V06: 'ميضغطش على الطالب عشان يقفل', V07: 'يقفل كل شات بخطوة جاية وميعاد محدد', V08: 'كل متابعة تبقى فيها معلومة أو قيمة جديدة',
    V09: 'يوصل لصاحب القرار (ولي الأمر) بدري', V10: 'يتعامل بإنسانية مش بأسلوب الاستمارات', V11: 'يختصر ويوصل المعلومة على قد السؤال',
    V12: 'يوضح الفلوس والعقد بشفافية كاملة', V13: 'ميعرضش النظام القديم (منحة جزئية/دفع سنوي)', V14: 'يرد على كل سؤال صريح أو يلتزم بميعاد رد',
    V15: 'يلتزم بأسلوب محترم في الكلام', V16: 'يحفظ أسماء الباقات وأسعارها صح (5,000 / 10,000 / 15,000)', V17: 'يراجع شروط المنحة الممولة بالكامل'
  };
  const secs = v => {
    if (v === null || v === undefined) return '—';
    const m = Math.round(Number(v) / 60);
    if (Number(v) < 60) return `${Math.round(Number(v))} ثانية`;
    if (m < 60) return `${m} د`;
    const h = Math.floor(m / 60);
    return h < 24 ? `${h} س${m % 60 ? ` ${m % 60} د` : ''}` : `${Math.floor(h / 24)} يوم${h % 24 ? ` ${h % 24} س` : ''}`;
  };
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
      ${card('bonus', t.bonusDays ? dur(t.bonusMin) : '—', `شغل فعلي قبل بداية الشيفت · في ${daysAr(t.bonusDays)}`, 'بونص', t.bonusDays)}
      ${card('ot', t.overtimeDays ? dur(t.overtimeMin) : '—', `شغل فعلي بعد نهاية الشيفت أو يوم الإجازة · في ${daysAr(t.overtimeDays)}`, 'أوفر تايم', t.overtimeDays)}
      ${card('cut', t.lateDays ? dur(t.lateMin) : '—', `تأخير عن ميعاده · في ${daysAr(t.lateDays)}`, 'خصم', t.lateDays)}
      ${card('cut', t.slackDays ? dur(t.slackMin) : '—', `تكاسل والطلاب مستنيين · في ${daysAr(t.slackDays)}`, 'خصم', t.slackDays)}
      ${card('cut', t.absentDays || '—', 'يوم غياب / من غير نشاط', 'خصم', t.absentDays)}
    </div>`;
  }

  function payTable(reps) {
    return `<table class="pay-table">
      <thead><tr><th>السيلز</th><th>بونص<br>(قبل الشيفت)</th><th>أوفر تايم<br>(بعد الشيفت / الإجازة)</th><th>تأخير<br>(خصم)</th><th>تكاسل<br>(خصم)</th><th>غياب<br>(خصم)</th><th>مشي قبل آخر الشيفت</th></tr></thead>
      <tbody>${reps.map(r => { const t = r.totals; return `<tr>
        <td><b>${esc(r.accountName)}</b><br><small>اشتغل ${t.daysWorked} من ${t.workDays} يوم</small></td>
        <td>${cell(t.bonusDays, t.bonusMin, 'c-bonus')}</td>
        <td>${cell(t.overtimeDays, t.overtimeMin, 'c-ot')}</td>
        <td>${cell(t.lateDays, t.lateMin, 'c-bad')}</td>
        <td>${cell(t.slackDays, t.slackMin, 'c-bad')}</td>
        <td>${t.absentDays ? `<span class="c-bad">${t.absentDays} يوم</span>` : '<span class="c-zero">—</span>'}${t.offlineDays ? `<br><small class="c-muted">+ ${t.offlineDays} يوم البرنامج كان مقفول (مش محسوب)</small>` : ''}</td>
        <td>${t.earlyLeaveDays ? `${t.earlyLeaveDays} يوم<br><small>${dur(t.earlyLeaveMin)}</small>` : '<span class="c-zero">—</span>'}</td>
      </tr>`; }).join('')}</tbody></table>`;
  }

  function activityKpis(t) {
    return `<div class="kpis">
      ${kpi(t.shiftHours ? `${t.activeHours} من ${t.shiftHours}` : '—', `ساعة فيها ولو رسالة واحدة جوه الشيفت (مش وقت شغل فعلي)${t.activePct !== null ? ` · ${t.activePct}%` : ''}`, t.activePct === null ? '' : t.activePct >= 75 ? 'good' : t.activePct >= 50 ? 'warn' : 'bad')}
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
      <div class="policy">🕘 مواعيد الشغل: ${reps.map(r => `<b>${single ? '' : `${esc(r.accountName)}: `}من ${esc(r.schedule.startLabel)} لـ ${esc(r.schedule.endLabel)}</b>${r.schedule.offDays.length ? ` (إجازة ${esc(r.schedule.offDays.join('، '))})` : ''}`).join(' · ')} · كل المواعيد بتوقيت القاهرة.</div>
      <h2>أرقام الفترة${single ? '' : ' (الفريق كله)'}</h2>
      ${statsKpis(['chats', 'totalMessages', 'salesMessages', 'customerMessages', 'leads', 'followups'].reduce((o, k) => (o[k] = reps.reduce((n, r) => n + ((r.stats || {})[k] || 0), 0), o), {}))}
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
        • <b>بونص:</b> وقت الشغل الفعلي قبل بداية الشيفت (من 6 ص). • <b>أوفر تايم:</b> وقت الشغل الفعلي بعد نهاية الشيفت، أو بعد 12 بالليل، أو يوم الإجازة.
        • <b>وقت الشغل الفعلي:</b> الرسايل اللي بينها 15 دقيقة أو أقل تتحسب شغل متصل، ومدتها من أول رسالة لآخر رسالة + دقيقة. يعني لو رد رسالة واحدة الساعة 10 بالليل تتحسب دقيقة واحدة بس، مش 4 ساعات. أقل من 5 دقايق مش بيتحسب بونص أو أوفر تايم.
        • <b>تأخير:</b> أول رسالة بعد ميعاده بأكتر من ${data.policy.graceMin} دقيقة. • <b>تكاسل:</b> ${data.policy.idleGapMin} دقيقة أو أكتر جوه الشيفت (بين أول وآخر رسالة) فيها طالب مستني رد والسيلز مبعتش ولا رسالة لأي حد. الطالب يتحسب مستني لو سأل أو طلب حاجة أو بعت فويس، أو لو السيلز رد عليه في نفس اليوم.
        • <b>غياب:</b> يوم عمل مفيهوش ولا رسالة من السيلز، يا إما غاب يا إما البرنامج كان مقفول.</p>`;
  }

  const EXTRA_KINDS = new Set(['bonus', 'overtime', 'outside']);
  const shiftTags = d => { const l = d.tags.filter(t => !EXTRA_KINDS.has(t.kind)); return l.length ? l : [{ cls: 'dim', text: d.isWorkDay ? '—' : `إجازة (${d.weekday})` }]; };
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
      <td class="sum">${d.isWorkDay && d.shiftHours ? splitLine(d.shiftSplit, '<br>') : '—'}</td>
    </tr>`).join('');
    return `<h3>النشاط ساعة بساعة جوه الشيفت (من ${esc(rep.schedule.startLabel)} لـ ${esc(rep.schedule.endLabel)})</h3>
      <div class="legend"><span><i class="h active"></i>فيها ولو رسالة (الرقم = عدد رسايله)</span><span><i class="h neglect"></i>مبعتش ولا رسالة وفي طالب مستني</span><span><i class="h quiet"></i>هادي: مفيش طلاب مستنيين</span><span><i class="h off"></i>إجازة</span></div>
      <table class="heat"><thead><tr><th>اليوم</th>${head}<th>الوقت الحقيقي بالدقايق</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="note">الساعة بتتلون لو فيها ولو رسالة واحدة، فممكن تبقى ملونة وفيها تكاسل. الوقت الحقيقي بالدقايق في الجدول اللي بعده.</p>`;
  }

  // الشيفت دقيقة بدقيقة: شغال من كذا لكذا، ومتكاسل من كذا لكذا
  const TL = {
    work: { label: 'شغال', cls: 'c-good' },
    slack: { label: 'تكاسل: ساكت وفي طلاب مستنيين رد', cls: 'c-bad' },
    quiet: { label: 'ساكت بس مش تكاسل (مفيش طالب مستني نص ساعة)', cls: 'c-muted' },
    before: { label: 'قبل أول رسالة في الشيفت', cls: 'c-muted' },
    after: { label: 'بعد آخر رسالة في الشيفت', cls: 'c-muted' },
    none: { label: 'مبعتش ولا رسالة', cls: 'c-muted' }
  };
  function splitLine(sp, sep = ' · ') {
    if (!sp || !sp.totalMin) return '—';
    const parts = [`<b class="c-good">شغل فعلي ${durLabel(sp.workMin)}</b>`];
    if (sp.slackMin) parts.push(`<b class="c-bad">تكاسل ${durLabel(sp.slackMin)}</b>`);
    if (sp.quietMin) parts.push(`ساكت ${durLabel(sp.quietMin)}`);
    if (sp.beforeMin) parts.push(`قبل أول رسالة ${durLabel(sp.beforeMin)}`);
    if (sp.afterMin) parts.push(`بعد آخر رسالة ${durLabel(sp.afterMin)}`);
    return `${parts.join(sep)}${sep}<small>المجموع ${durLabel(sp.totalMin)}</small>`;
  }
  function shiftTimelineTable(rep) {
    const rows = [];
    for (const d of rep.days) {
      const list = d.shiftTimeline || [];
      if (!list.some(x => x.type === 'work' || x.type === 'slack')) continue;
      list.forEach((x, i) => {
        const t = TL[x.type] || TL.quiet;
        rows.push(`<tr class="${i === 0 ? 'day-start' : ''}${x.type === 'slack' ? ' row-bad' : ''}">
          ${i === 0 ? `<td rowspan="${list.length}"><b>${esc(d.weekday)}</b><br><small>${fmtDate(d.date)}</small><br><small>${splitLine(d.shiftSplit, '<br>')}</small></td>` : ''}
          <td class="num">${x.fromLabel === x.toLabel ? `الساعة ${esc(x.fromLabel)}` : `من ${esc(x.fromLabel)} لـ ${esc(x.toLabel)}`}</td>
          <td class="num"><b>${durLabel(x.minutes)}</b></td>
          <td class="${t.cls}">${t.label}</td>
          <td class="num">${x.type === 'work' ? x.msgs : '—'}</td>
          <td class="num">${x.type === 'work' ? (x.students || '—') : '—'}</td>
        </tr>`);
      });
    }
    if (!rows.length) return '';
    return `<h3>الشيفت دقيقة بدقيقة: كان شغال إمتى ومتكاسل إمتى</h3>
      <table class="compact">
        <thead><tr><th style="width:16%">اليوم</th><th>الوقت بالظبط</th><th>المدة</th><th>كان بيعمل إيه</th><th>رسايل السيلز</th><th>طلاب</th></tr></thead>
        <tbody>${rows.join('')}</tbody>
      </table>
      <p class="note">شغال = رسايل ورا بعض بينها 15 دقيقة أو أقل (المدة من أول رسالة لآخر رسالة + دقيقة). تكاسل = 30 دقيقة أو أكتر من غير ولا رسالة وفي طالب مستني رد. ساكت = مفيش رسايل بس مفيش طالب مستني نص ساعة. مجموع الفترات = مدة الشيفت.</p>`;
  }

  function dealsSection(rep) {
    const chats = rep.days.flatMap(d => d.evaluatedChats);
    const chips = DEALS.map(d => `<div class="deal-chip"><b class="score ${d.cls === 'dim' ? '' : d.cls}">${rep.totals.deals[d.key] || 0}</b><span>${d.title}</span></div>`).join('');
    const order = DEALS.map(d => d.key);
    const hot = chats.filter(c => c.deal && order.includes(c.deal.status))
      .sort((a, b) => order.indexOf(a.deal.status) - order.indexOf(b.deal.status) || (b.deal.probability || 0) - (a.deal.probability || 0));
    const committed = chats.filter(c => c.deal && c.deal.status === 'committed');
    const value = committed.reduce((s, c) => s + (PACKAGES[c.package]?.price || 0), 0);
    const byPkg = key => committed.filter(c => c.package === key).length;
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
      ${committed.length ? `<p class="note">💰 قيمة الديلز شبه المقفولة: <b>${value.toLocaleString('en-US')} جنيه</b> — الانطلاق ${byPkg('launch')} · التميز ${byPkg('excellence')} · المتكاملة ${byPkg('integrated')}</p>` : ''}
      ${hot.length ? `<table><thead><tr><th>الطالب</th><th>الموقف</th><th>الباقة</th><th>السبب / العائق</th><th>الخطوة الجاية</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="empty">مفيش صفقات في الفترة دي.</p>'}`;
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
      ${rep.questions.map(q => `<tr><td>${esc(q.customer)}</td><td>${esc(q.question)}</td><td><span class="pill ${q.status === 'wrong' || q.status === 'no_reply' ? 'bad' : 'warn'}">${Q_STATUS[q.status] || esc(q.status)}</span></td><td><small>${esc(q.salesReply || '—')}</small>${q.inPlaybook ? '' : '<br><small class="muted">الإجابة مش موجودة في الـ Playbook</small>'}</td></tr>`).join('')}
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
        <table><thead><tr><th style="width:14%">الطالب</th><th style="width:7%">الدرجة</th><th style="width:12%">وصل لـ</th><th style="width:11%">الصفقة</th><th>التقييم بالتفصيل</th></tr></thead><tbody>
        ${d.evaluatedChats.map(c => {
          const g = c.deal && DEAL_BY_KEY[c.deal.status];
          const problems = c.violations.map(code => `<span class="pill ${CRITICAL.has(code) ? 'bad' : 'warn'}">${esc(VIOLATIONS[code] || code)}</span>`).join(' ');
          return `<tr>
            <td>${student(c)}</td>
            <td class="num">${c.scorable ? `<span class="score ${band(c.score)}">${c.score}</span>` : '<small>كلام قليل</small>'}</td>
            <td><small>${esc(STAGES[c.stage] || '—')}</small>${c.package ? `<br><small>📦 ${pkg(c.package)}</small>` : ''}</td>
            <td>${g ? `<span class="pill ${g.cls}">${g.title}</span>` : '<small>—</small>'}</td>
            <td class="cd">${chatDetails(c) || '<small>مفيش أخطاء</small>'}</td>
          </tr>`;
        }).join('')}
        </tbody></table>
      </div>`).join('');
  }

  // ── أرقام الفترة (نفس اللي فوق في الموقع)
  function statsKpis(st) {
    if (!st) return '';
    return `<div class="kpis">
      ${kpi(st.chats, 'إجمالي المحادثات')}
      ${kpi(st.totalMessages, 'إجمالي الرسايل')}
      ${kpi(st.salesMessages, 'رسايل السيلز')}
      ${kpi(st.customerMessages, 'رسايل الطلاب')}
      ${kpi(st.leads, 'ليدات جديدة (أول تواصل على الإطلاق)', 'good')}
      ${kpi(st.followups, 'متابعات / فولو أب (طلاب كان ليهم شات قبل كده)')}
    </div>`;
  }

  // ── رأي المدقق: بيعمل كويس / محتاج يتصلح / يتدرب على + مؤشرات الجودة
  function auditorSection(rep) {
    const chats = rep.days.flatMap(d => d.evaluatedChats);
    if (!chats.length) return '';
    const strengths = [];
    for (const c of [...chats].filter(c => c.scorable).sort((a, b) => b.score - a.score)) {
      for (const st of c.strengths || []) if (!strengths.includes(st) && strengths.length < 3) strengths.push(st);
    }
    const top = (rep.totals.topViolations || []).slice(0, 3);
    const training = top.map(v => TRAINING[v.code]).filter(Boolean);
    const unansweredChats = chats.filter(c => (c.unansweredQuestions || []).length).length;
    const noNext = chats.filter(c => c.noNextStep).length;
    const wrongPrices = chats.filter(c => c.priceCorrect === false).length;
    const packages = {};
    for (const c of chats) if (c.package) packages[c.package] = (packages[c.package] || 0) + 1;
    const pk = Object.entries(packages).map(([k, n]) => `${PACKAGES[k]?.name || k}: ${n}`).join(' · ') || 'معرضش باقات';
    return `<h3>رأي المدقق</h3>
      <div class="kpis">
        ${kpi(unansweredChats, 'شات فيه سؤال من غير رد', unansweredChats ? 'warn' : 'good')}
        ${kpi(noNext, 'شات خلص من غير خطوة جاية', noNext ? 'warn' : 'good')}
        ${kpi(wrongPrices, 'شات فيه سعر أو باقة غلط', wrongPrices ? 'bad' : 'good')}
        ${kpi(esc(pk), 'الباقات اللي اتعرضت')}
      </div>
      <div class="aud-grid">
        <div class="aud-box good"><h4>👍 بيعمل كويس</h4>${strengths.length ? `<ul>${strengths.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="empty">—</p>'}</div>
        <div class="aud-box bad"><h4>🔧 محتاج يتصلح</h4>${top.length ? `<ul>${top.map(v => `<li>${esc(VIOLATIONS[v.code] || v.code)} <small>(${v.count} مرة)</small></li>`).join('')}</ul>` : '<p class="empty">مفيش مشاكل متكررة</p>'}</div>
        <div class="aud-box"><h4>🎯 يتدرب على</h4>${training.length ? `<ul>${training.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="empty">—</p>'}</div>
      </div>`;
  }

  // ── سرعة الرد (نفس تاب سرعة الرد)
  function speedSection(rep) {
    const acc = rep.speed;
    if (!acc) return '';
    const all = [acc.firstReply, acc.repeatedReplies].filter(Boolean);
    const count = all.reduce((n, x) => n + (x.count || 0), 0);
    const buckets = [0, 1, 2, 3].map(i => all.reduce((n, x) => n + ((x.buckets || [])[i] || 0), 0));
    const typical = acc.firstReply?.medianSeconds ?? acc.repeatedReplies?.medianSeconds ?? null;
    const fastPct = count ? Math.round(buckets[0] * 100 / count) : null;
    const labels = ['أقل من 5 دقايق', '5 – 30 دقيقة', '30 – 60 دقيقة', 'أكتر من ساعة'];
    const cls = ['good', 'info', 'warn', 'bad'];
    const pendingRows = (acc.pending || []).map(p => `<tr>
        <td class="num">${p.seconds < 60 ? 'جديدة' : `${p.lowerBound ? '+' : ''}${secs(p.seconds)}`}</td>
        <td><b>${esc(p.customerName || p.customerPhone || 'طالب')}</b>${p.customerName && p.customerPhone ? `<br><small class="ltr">${esc(p.customerPhone)}</small>` : ''}</td>
        <td><span class="pill ${p.unseen ? 'bad' : 'warn'}">${p.unseen ? 'متفتحتش' : 'اتقرت ومتردش'}</span>${p.unseen && p.unreadCount > 1 ? ` <small>${p.unreadCount} رسايل</small>` : ''}</td>
        <td><small>«${esc(p.lastMessage || '...')}»</small></td>
      </tr>`).join('');
    return `<h3>سرعة الرد</h3>
      <p class="note">الوقت بيتحسب جوه مواعيد الشغل بس، الليل والإجازات مش بيتحسبوا تأخير. الهدف: الرد في أقل من 5 دقايق.</p>
      <div class="kpis">
        ${kpi(secs(typical), 'بيرد عادةً في', typical === null ? '' : typical <= 300 ? 'good' : typical <= 1800 ? 'warn' : 'bad')}
        ${kpi(fastPct === null ? '—' : `${fastPct}%`, 'من الردود في أقل من 5 دقايق')}
        ${kpi(count, 'رد في الفترة')}
        ${kpi(acc.pendingSalesReplyCount || 0, `طالب مستني رد${acc.pendingSalesReplyCount ? ` · ${acc.pendingUnseenCount} متفتحتش · ${acc.pendingSeenCount} اتقرت ومتردش` : ''}`, acc.pendingSalesReplyCount ? 'bad' : 'good')}
      </div>
      ${count ? `<table class="compact"><thead><tr>${labels.map(l => `<th>${l}</th>`).join('')}</tr></thead>
        <tbody><tr>${buckets.map((n, i) => `<td class="num"><span class="score ${n ? cls[i] : ''}">${n}</span> <small>${count ? Math.round(n * 100 / count) : 0}%</small></td>`).join('')}</tr></tbody></table>` : ''}
      ${pendingRows ? `<h4 class="sub">طلاب مستنيين رد${acc.oldestPendingSeconds ? ` (أقدمهم من ${secs(acc.oldestPendingSeconds)})` : ''}</h4>
        <table><thead><tr><th style="width:12%">مستني من</th><th style="width:22%">الطالب</th><th style="width:16%">الحالة</th><th>آخر رسالة منه</th></tr></thead><tbody>${pendingRows}</tbody></table>` : '<p class="empty">✅ مفيش طالب مستني رد</p>'}`;
  }

  // ── الفويسات كلها بالتفريغ (المسيء الأول)
  function voicesSection(rep) {
    const list = rep.voices || [];
    if (!list.length) return '';
    const abusive = list.filter(v => v.abusive).length;
    const rows = list.map(v => `<tr class="${v.abusive ? 'row-bad' : ''}">
        <td class="num"><small>${esc(v.time)}</small></td>
        <td>${v.sender === 'sales' ? '👔 السيلز' : '👤 الطالب'}</td>
        <td><b>${esc(v.customerName || '')}</b>${v.customerPhone ? `<br><small class="ltr">${esc(v.customerPhone)}</small>` : ''}</td>
        <td class="num">${v.durationSec ? `${v.durationSec} ث` : '—'}</td>
        <td><span class="pill ${v.abusive ? 'bad' : 'dim'}">${esc(v.abuseLabel || 'غير مصنّف')}</span>${v.abuseReason ? `<br><small>${esc(v.abuseReason)}</small>` : ''}</td>
        <td><small>${v.transcript ? esc(v.transcript) : '<i>لسه متفرغش</i>'}</small>${v.tone ? `<br><small class="muted">نبرة الصوت: ${esc(v.tone)}</small>` : ''}</td>
      </tr>`).join('');
    return `<h3>الفويسات (${list.length})${abusive ? ` <span class="pill bad">🚨 ${abusive} مسيء</span>` : ''}</h3>
      <table class="voices"><thead><tr><th style="width:11%">الوقت</th><th style="width:9%">من</th><th style="width:14%">الطالب</th><th style="width:6%">المدة</th><th style="width:14%">التصنيف</th><th>التفريغ</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  // ── تطور التقييم اليومي في الشهر
  function monthlySection(rep) {
    const list = rep.monthly || [];
    if (!list.length) return '';
    return `<h3>تطور التقييم (الشهر ده)</h3>
      <table><thead><tr><th style="width:11%">اليوم</th><th style="width:9%">الدرجة</th><th style="width:8%">ليدات</th><th style="width:8%">فولو أب</th><th style="width:8%">محادثات</th><th>أهم حاجة يتحسن فيها</th></tr></thead><tbody>
      ${list.map(r => `<tr><td>${fmtDate(r.date)}</td><td class="num"><span class="score ${band(r.score)}">${r.score}</span></td><td class="num">${r.leads}</td><td class="num">${r.followups}</td><td class="num">${r.conversations}</td><td><small>${esc(r.improvement || '—')}</small></td></tr>`).join('')}
      </tbody></table>`;
  }

  // ── تفاصيل الشات زي كارت الموقع: المشكلة + قال إيه + ليه غلط + كان المفروض يقول
  function chatDetails(c) {
    const parts = [];
    if (c.fullSummary || c.summary) parts.push(`<div class="cd-sum">${esc(c.fullSummary || c.summary)}</div>`);
    if (c.package) parts.push(`<div>📦 ${pkg(c.package)}${c.priceQuoted ? ` — السيلز قال: «${esc(c.priceQuoted)}»` : ''}${c.priceCorrect === false ? ' <span class="pill bad">السعر/الباقة غلط</span>' : ''}</div>`);
    for (const v of c.allViolations || []) {
      parts.push(`<div class="cd-v ${CRITICAL.has(v.code) ? 'critical' : ''}"><b>⚠️ ${esc(VIOLATIONS[v.code] || v.code)}</b>${v.time ? ` <small>${esc(v.time)}</small>` : ''}
        ${v.quote ? `<div>${v.quoteFrom === 'customer' ? '👤 الطالب سأل' : '👔 السيلز قال'}: «${esc(v.quote)}»</div>` : ''}
        ${v.explanation ? `<div class="muted">${esc(v.explanation)}</div>` : ''}
        ${v.betterReply ? `<div class="better">✅ كان المفروض يقول: «${esc(v.betterReply)}»</div>` : ''}</div>`);
    }
    if ((c.unansweredQuestions || []).length) parts.push(`<div><b>أسئلة ما اتجاوبتش:</b> ${c.unansweredQuestions.map(q => `«${esc(q.question)}» (${Q_STATUS[q.status] || esc(q.status)}${q.inPlaybook ? '' : '، الإجابة مش في الـ Playbook'})`).join(' · ')}</div>`);
    if (c.nextStep) parts.push(`<div>✅ الخطوة الجاية: ${esc(c.nextStep)}${c.nextStepDue ? ` (${esc(c.nextStepDue)})` : ''}</div>`);
    else if (c.noNextStep) parts.push(`<div><span class="pill bad">الشات خلص من غير خطوة جاية</span></div>`);
    if ((c.strengths || []).length) parts.push(`<div class="good-t">👍 ${c.strengths.map(esc).join(' · ')}</div>`);
    return parts.join('');
  }

  function repPage(rep) {
    const t = rep.totals;
    return `<section class="page">
      <div class="rep-head">
        <div><h2>${esc(rep.accountName)}</h2>
          <small>الشيفت: من ${rep.schedule.startLabel} لـ ${rep.schedule.endLabel} · ${rep.schedule.offDays.length ? `${esc(rep.schedule.offDays.join('، '))} إجازة · ` : ''}اشتغل ${t.daysWorked} من ${t.workDays} يوم عمل${rep.trackedFrom && rep.trackedFrom > (rep.periodStart || '') ? ` · المراقبة بدأت ${fmtDate(rep.trackedFrom)}` : ''}</small></div>
        <div class="score-badge"><b>${t.avgScore ?? '—'}</b><span>${bandLabel(t.avgScore)}</span></div>
      </div>
      <h3>أرقام الفترة</h3>
      ${statsKpis(rep.stats)}
      <h3>الحساب</h3>
      ${payCards(t)}
      ${alertsSection(rep)}
      <h2 class="sec">🏢 الشغل جوه الشيفت (من ${rep.schedule.startLabel} لـ ${rep.schedule.endLabel})</h2>
      ${attendanceTable(rep)}
      ${hoursHeatmap(rep)}
      ${shiftTimelineTable(rep)}
      <h3>هل كان شغال فعلًا؟</h3>
      <div class="kpis">
        ${kpi(durLabel((t.shiftSplit || {}).workMin), 'شغل فعلي جوه الشيفت', 'good')}
        ${kpi((t.shiftSplit || {}).slackMin ? durLabel(t.shiftSplit.slackMin) : '—', 'تكاسل: ساكت وفي طلاب مستنيين', (t.shiftSplit || {}).slackMin ? 'bad' : 'good')}
        ${kpi(durLabel((t.shiftSplit || {}).quietMin), 'ساكت بس مش تكاسل')}
        ${kpi(durLabel(((t.shiftSplit || {}).beforeMin || 0) + ((t.shiftSplit || {}).afterMin || 0)), 'قبل أول رسالة وبعد آخر رسالة')}
      </div>
      ${activityKpis(t)}
      <div class="kpis">
        ${kpi(t.avgShiftFirst || '—', 'متوسط أول رسالة في الشيفت')}
        ${kpi(t.avgShiftLast || '—', 'متوسط آخر رسالة في الشيفت')}
        ${kpi(t.unreplied, 'طالب آخر رسالة منه ومحدش رد', t.unreplied ? 'warn' : 'good')}
      </div>
      <h2 class="sec ot">⏰ البونص والأوفر تايم (الشغل برة مواعيد العمل)</h2>
      <div class="kpis">
        ${kpi(t.bonusDays ? durLabel(t.bonusMin) : '—', `بونص: شغل قبل ${esc(rep.schedule.startShort || '10')}${t.bonusDays ? ` في ${daysAr(t.bonusDays)}` : ''}`, t.bonusDays ? 'bonus' : '')}
        ${kpi(t.overtimeDays ? durLabel(t.overtimeMin) : '—', `أوفر تايم: بعد ${esc(rep.schedule.endShort || '6')} أو بالليل أو يوم الإجازة${t.overtimeDays ? ` في ${daysAr(t.overtimeDays)}` : ''}`, t.overtimeDays ? 'ot' : '')}
        ${kpi(durLabel(t.outsideWorkMin), `إجمالي الشغل الفعلي برة المواعيد · ${t.outsideMsgs || 0} رسالة`)}
        ${kpi(t.outsideChats, 'شات اتكلم فيه برة مواعيد العمل', t.outsideChats ? 'ot' : '')}
      </div>
      ${outsideTable(rep) || '<p class="note">مشتغلش برة مواعيد العمل في الفترة دي.</p>'}
      <h2 class="sec q">⭐ جودة البيع</h2>
      ${auditorSection(rep)}
      ${dealsSection(rep)}
      ${issuesSection(rep)}
      ${questionsSection(rep)}
      ${speedSection(rep)}
      ${monthlySection(rep)}
      ${voicesSection(rep)}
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
