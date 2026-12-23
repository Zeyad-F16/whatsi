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

  function teamSummary(data, reps) {
    const rows = reps.map(r => {
      const t = r.totals;
      return `<tr>
        <td><b>${esc(r.accountName)}</b><br><small>${r.schedule.startLabel} → ${r.schedule.endLabel}</small></td>
        <td class="num">${t.daysWorked} / ${t.workDays}</td>
        <td class="num ${t.lateDays ? 'score bad' : ''}">${t.lateDays}</td>
        <td class="num ${t.absentDays ? 'score bad' : ''}">${t.absentDays}</td>
        <td class="num">${t.avgFirst}</td><td class="num">${t.avgLast}</td>
        <td class="num">${t.chats}</td>
        <td class="num">${reply(t.medianReplyMin)}</td>
        <td class="num"><span class="score ${band(t.avgScore)}">${t.avgScore ?? '—'}</span></td>
        <td class="num ${t.critical ? 'score bad' : ''}">${t.critical}</td>
        <td class="num"><b>${t.deals.committed || 0}</b></td>
      </tr>`;
    }).join('');
    const all = reps.flatMap(r => r.days.flatMap(d => d.evaluatedChats));
    const scored = all.filter(c => c.scorable);
    const teamAvg = scored.length ? Math.round(scored.reduce((s, c) => s + c.score, 0) / scored.length) : null;
    const committed = all.filter(c => c.deal && c.deal.status === 'committed');
    const value = committed.reduce((s, c) => s + (PACKAGES[c.package]?.price || 0), 0);
    const late = reps.reduce((s, r) => s + r.totals.lateDays, 0);
    const absent = reps.reduce((s, r) => s + r.totals.absentDays, 0);
    return `
      <h2>ملخص الفريق</h2>
      <div class="kpis">
        ${kpi(teamAvg === null ? '—' : `${teamAvg}/100`, `درجة الالتزام بالـ Playbook · ${bandLabel(teamAvg)}`, band(teamAvg))}
        ${kpi(all.length, 'شات اتقيّم')}
        ${kpi(committed.length, `ديل شبه مقفول${value ? ` · ${value.toLocaleString('en-US')} جنيه` : ''}`, committed.length ? 'good' : '')}
        ${kpi(all.filter(c => c.critical).length, 'شات فيه غلطة خطيرة', all.some(c => c.critical) ? 'bad' : 'good')}
        ${kpi(reps.reduce((s, r) => s + r.totals.salesMsgs, 0), 'رسالة من السيلز')}
        ${kpi(reps.reduce((s, r) => s + r.totals.unreplied, 0), 'طالب آخر رسالة منه ومحدش رد', reps.some(r => r.totals.unreplied) ? 'warn' : 'good')}
        ${kpi(late, 'يوم تأخير (للفريق كله)', late ? 'bad' : 'good')}
        ${kpi(absent, 'يوم عمل من غير أي نشاط', absent ? 'bad' : 'good')}
      </div>
      <h3>مقارنة السيلز</h3>
      <table>
        <thead><tr><th>السيلز</th><th>أيام اشتغلها</th><th>تأخير</th><th>بدون نشاط</th><th>متوسط البداية</th><th>متوسط النهاية</th><th>شاتات</th><th>سرعة الرد</th><th>الدرجة</th><th>غلطات خطيرة</th><th>ديلز مقفولة</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="note">• يوم الشغل بيتحسب من 5 الفجر، والرسايل بعد نص الليل بتتحسب سهر على اليوم اللي قبله. • مسموح بـ 15 دقيقة تأخير.
      • "سرعة الرد" = الوقت المعتاد (الوسيط) بين رسالة الطالب ورد السيلز جوه ساعات العمل. • "بدون نشاط" = يوم عمل مفيش فيه ولا رسالة من السيلز، يا إما غياب يا إما البرنامج كان مقفول.</p>`;
  }

  function attendanceTable(rep) {
    const rows = rep.days.map(d => `<tr class="${d.statusCls === 'dim' ? 'row-dim' : ''}">
      <td><b>${esc(d.weekday)}</b> <small>${fmtDate(d.date)}</small></td>
      <td class="num">${d.firstLabel}</td><td class="num">${d.lastLabel}</td>
      <td><span class="pill ${d.statusCls}">${esc(d.status)}</span></td>
      <td class="num">${d.salesMsgs || '—'}${d.salesVoices ? ` <small>(${d.salesVoices} فويس)</small>` : ''}</td>
      <td class="num">${d.customerMsgs || '—'}</td>
      <td class="num">${d.chats || '—'}</td>
      <td class="num">${reply(d.medianReplyMin)}</td>
      <td class="num">${pct(d.under5)}</td>
      <td class="num ${d.unreplied ? 'score warn' : ''}">${d.unreplied || '—'}</td>
      <td class="num"><span class="score ${band(d.avgScore)}">${d.avgScore ?? '—'}</span></td>
    </tr>`).join('');
    return `<h3>الحضور والنشاط يوم بيوم</h3>
      <table>
        <thead><tr><th>اليوم</th><th>أول رسالة</th><th>آخر رسالة</th><th>الالتزام بالمواعيد</th><th>رسايل السيلز</th><th>رسايل الطلاب</th><th>شاتات</th><th>سرعة الرد</th><th>رد خلال 5 د</th><th>من غير رد</th><th>الدرجة</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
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
          <small>ساعات العمل الرسمية: ${rep.schedule.startLabel} → ${rep.schedule.endLabel} · أيام الشغل: ${esc(rep.schedule.workDays.join('، '))}</small></div>
        <div class="score-badge"><b>${t.avgScore ?? '—'}</b><span>${bandLabel(t.avgScore)}</span></div>
      </div>
      <div class="kpis">
        ${kpi(`${t.daysWorked} / ${t.workDays}`, 'أيام عمل اشتغلها')}
        ${kpi(t.lateDays, 'أيام تأخير', t.lateDays ? 'bad' : 'good')}
        ${kpi(t.avgFirst, 'متوسط أول رسالة')}
        ${kpi(t.avgLast, 'متوسط آخر رسالة')}
        ${kpi(t.chats, 'شات اتكلم فيه')}
        ${kpi(reply(t.medianReplyMin), `سرعة الرد · ${pct(t.under5)} خلال 5 د`)}
        ${kpi(t.critical, 'شات فيه غلطة خطيرة', t.critical ? 'bad' : 'good')}
        ${kpi(t.unreplied, 'طالب من غير رد', t.unreplied ? 'warn' : 'good')}
      </div>
      ${alertsSection(rep)}
      ${attendanceTable(rep)}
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
      const scope = params.get('accountId') && reps.length === 1 ? reps[0].accountName : 'كل الفريق';
      document.title = `تقرير المبيعات - ${scope} - ${data.periodLabel} - ${new Date().toISOString().slice(0, 10)}`;
      doc.innerHTML = `
        <section class="page cover">
          <div class="cover-band">
            <div class="brand">Whatsi Z-ray · خطوة</div>
            <h1>تقرير أداء فريق المبيعات</h1>
            <div class="sub">${esc(data.periodLabel)} · ${esc(scope)}</div>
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
