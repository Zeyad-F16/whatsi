/**
 * dashboard.js
 * لوحة التحكم والتقارير والتدقيق الذكي (AI Dashboard Server)
 * تطبيق Whatsi Z-ray Enterprise
 * 
 * الميزات:
 * 1. لوحة إحصائيات لحظية وشاملة لأداء المبيعات
 * 2. تقارير تفاعلية بواسطة Gemini AI مع قياس سرعة الرد وكفاية العينة
 * 3. تحليل التسجيلات الصوتية واكتشاف التجاوزات
 * 4. سجل تاريخي لتقييم السيلز الشهري وتصدير Excel
 * 5. إدارة مواعيد وساعات عمل الموظفين والأرقام المستبعدة
 * 6. نظام مستخدمين وصلاحيات (أعضاء مجلس الإدارة ومراقبو الجودة)
 * 7. مزامنة لحظية فورية عبر Server-Sent Events (SSE)
 */

// ===== Global State =====
let accounts = [];
let allSystemAccounts = [];
let currentPeriod = 'today';
let reportData = null;
let latestEvidenceGate = null;
let editingAccountId = null;
let sseConnection = null;
let currentUser = null;
let systemUsersList = [];

const dayNamesArabic = {
  6: 'السبت',
  0: 'الأحد',
  1: 'الإثنين',
  2: 'الثلاثاء',
  3: 'الأربعاء',
  4: 'الخميس',
  5: 'الجمعة'
};

// ===== FETCH INTERCEPTOR (Attaches Bearer Token to all /api/ calls) =====
const originalFetch = window.fetch;
window.fetch = async function(url, options = {}) {
  if (typeof url === 'string' && url.startsWith('/api/')) {
    const token = localStorage.getItem('whatsi_auth_token');
    options = options || {};
    options.headers = options.headers || {};
    if (token) {
      if (options.headers instanceof Headers) {
        options.headers.set('Authorization', `Bearer ${token}`);
      } else {
        options.headers['Authorization'] = `Bearer ${token}`;
      }
    }
    const res = await originalFetch(url, options);
    if (res.status === 401 && !url.includes('/api/auth/login')) {
      localStorage.removeItem('whatsi_auth_token');
      currentUser = null;
      showLoginModal();
    }
    return res;
  }
  return originalFetch(url, options);
};

// ===== AUTHENTICATION & PROFILE LOGIC =====
function showLoginModal() {
  const modal = document.getElementById('login-modal');
  if (modal) {
    modal.classList.remove('hidden');
    const userField = document.getElementById('login-username');
    if (userField) setTimeout(() => userField.focus(), 100);
  }
  const headerPill = document.getElementById('user-header-pill');
  if (headerPill) headerPill.style.display = 'none';
  if (sseConnection) {
    sseConnection.close();
    sseConnection = null;
  }
}

function hideLoginModal() {
  const modal = document.getElementById('login-modal');
  if (modal) modal.classList.add('hidden');
}

function renderUserProfileHeader() {
  const headerPill = document.getElementById('user-header-pill');
  if (!headerPill || !currentUser) return;

  headerPill.style.display = 'flex';
  const nameEl = document.getElementById('user-display-name');
  const roleEl = document.getElementById('user-role-badge');
  const avatarEl = document.getElementById('user-avatar-initials');
  const usersBtn = document.getElementById('header-btn-users');

  if (nameEl) nameEl.textContent = currentUser.name || currentUser.username;
  if (roleEl) {
    roleEl.textContent = currentUser.roleLabel || (currentUser.isBoardMember ? 'عضو مجلس إدارة' : 'مدير مبيعات ومراقب جودة');
    roleEl.className = 'role-badge ' + (currentUser.isBoardMember ? 'role-badge-board' : 'role-badge-sales');
  }
  if (avatarEl) {
    const letter = (currentUser.name || currentUser.username || 'U').charAt(0).toUpperCase();
    avatarEl.textContent = letter;
  }

  if (usersBtn) {
    usersBtn.style.display = currentUser.isBoardMember ? 'inline-flex' : 'none';
  }

  // إخفاء أزرار الإعدادات ومواعيد العمل لمن ليسوا في مجلس الإدارة
  const settingsButtons = document.querySelectorAll('.toolbar-btn[onclick*="Settings"], .toolbar-btn[onclick*="Schedules"]');
  settingsButtons.forEach(btn => {
    btn.style.display = currentUser.isBoardMember ? '' : 'none';
  });
  const adminLabel = document.getElementById('nav-admin-label');
  if (adminLabel) adminLabel.style.display = currentUser.isBoardMember ? '' : 'none';
}

window.togglePasswordVisibility = function(fieldId) {
  const input = document.getElementById(fieldId);
  if (!input) return;
  input.type = input.type === 'password' ? 'text' : 'password';
};

window.submitLoginForm = async function(e) {
  if (e) e.preventDefault();
  const usernameInput = document.getElementById('login-username');
  const passwordInput = document.getElementById('login-password');
  const errorMsg = document.getElementById('login-error-msg');
  const submitBtn = document.getElementById('login-submit-btn');
  const btnText = document.getElementById('login-btn-text');
  const btnSpinner = document.getElementById('login-btn-spinner');

  if (errorMsg) errorMsg.style.display = 'none';

  const username = usernameInput ? usernameInput.value.trim() : '';
  const password = passwordInput ? passwordInput.value : '';

  if (!username || !password) {
    if (errorMsg) {
      errorMsg.textContent = 'يرجى إدخال اسم المستخدم وكلمة السر';
      errorMsg.style.display = 'block';
    }
    return;
  }

  if (submitBtn) submitBtn.disabled = true;
  if (btnText) btnText.style.display = 'none';
  if (btnSpinner) btnSpinner.style.display = 'inline-block';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (data.success && data.token) {
      localStorage.setItem('whatsi_auth_token', data.token);
      currentUser = data.user;
      hideLoginModal();
      renderUserProfileHeader();
      if (passwordInput) passwordInput.value = '';
      showToast(`مرحباً بك يا ${currentUser.name || currentUser.username} 👋`, 'success');
      await init();
    } else {
      if (errorMsg) {
        errorMsg.textContent = data.error || 'اسم المستخدم أو كلمة السر غير صحيحة';
        errorMsg.style.display = 'block';
      }
    }
  } catch (err) {
    if (errorMsg) {
      errorMsg.textContent = 'تعذر الاتصال بالخادم: ' + err.message;
      errorMsg.style.display = 'block';
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
    if (btnText) btnText.style.display = 'inline-block';
    if (btnSpinner) btnSpinner.style.display = 'none';
  }
};

window.handleLogout = async function() {
  if (!confirm('هل تريد بالتأكيد تسجيل الخروج من منظومة Whatsi Z-ray؟')) return;
  try {
    await fetch('/api/auth/logout', { method: 'POST' });
  } catch (e) {}
  localStorage.removeItem('whatsi_auth_token');
  currentUser = null;
  showLoginModal();
};

async function checkAuthAndInit() {
  const token = localStorage.getItem('whatsi_auth_token');
  if (!token) {
    showLoginModal();
    return;
  }

  try {
    const res = await fetch('/api/auth/me');
    const data = await res.json();
    if (data.success && data.user) {
      currentUser = data.user;
      hideLoginModal();
      renderUserProfileHeader();
      await init();
    } else {
      localStorage.removeItem('whatsi_auth_token');
      showLoginModal();
    }
  } catch (err) {
    console.warn('Auth check error:', err.message);
    showLoginModal();
  }
}

// ===== USERS MANAGEMENT (BOARD MEMBER ONLY) =====
window.openUsersModal = async function() {
  const modal = document.getElementById('users-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  await loadUsersList();
};

window.closeUsersModal = function() {
  const modal = document.getElementById('users-modal');
  if (modal) modal.classList.add('hidden');
};

async function loadUsersList() {
  const tbody = document.getElementById('users-table-body');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding: 20px; color:var(--text-2);">جاري تحميل المستخدمين...</td></tr>';

  try {
    const res = await fetch('/api/users');
    const data = await res.json();
    if (data.success && Array.isArray(data.users)) {
      systemUsersList = data.users;
      renderUsersTable(data.users);
    } else {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding: 20px; color:var(--bad);">خطأ: ${data.error || 'تعذر جلب المستخدمين'}</td></tr>`;
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding: 20px; color:var(--bad);">خطأ في الاتصال: ${err.message}</td></tr>`;
  }
}

function renderUsersTable(usersList) {
  const tbody = document.getElementById('users-table-body');
  if (!tbody) return;
  if (!usersList.length) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding: 20px; color:var(--text-2);">لا يوجد مستخدمين مسجلين بعد.</td></tr>';
    return;
  }

  tbody.innerHTML = usersList.map(u => {
    const isBoard = u.role === 'BOARD_MEMBER';
    const roleBadge = `<span class="role-badge ${isBoard ? 'role-badge-board' : 'role-badge-sales'}">${escapeHtml(u.roleLabel || u.role)}</span>`;

    let scopeLabel = '—';
    if (isBoard) {
      scopeLabel = '<span style="color:var(--good); font-weight:600;">كامل الحسابات والتقارير (مجلس إدارة)</span>';
    } else if (u.allAccounts) {
      scopeLabel = '<span style="color:var(--info);">جميع الحسابات</span>';
    } else if (Array.isArray(u.allowedAccounts) && u.allowedAccounts.length > 0) {
      const names = u.allowedAccounts.map(accId => {
        const found = allSystemAccounts.find(a => a.id === accId || a.name === accId);
        return found ? found.name : accId;
      });
      scopeLabel = `<span style="font-size:0.8rem; color:var(--text-2);">${escapeHtml(names.join('، '))}</span>`;
    } else {
      scopeLabel = '<span style="color:var(--bad); font-size:0.8rem;">لا يوجد حسابات محددة</span>';
    }

    const isCurrent = currentUser && currentUser.id === u.id;
    const actionsHtml = `
      <button class="table-btn" onclick="openEditUserModal('${u.id}')">✏️ تعديل</button>
      ${!isCurrent ? `<button class="table-btn delete-btn" onclick="deleteUserItem('${u.id}', '${escapeAttr(u.username)}')">🗑️ حذف</button>` : '<span style="font-size:0.75rem; color:var(--text-2); margin-right:6px;">(حسابك الحالي)</span>'}
    `;

    return `
      <tr>
        <td>
          <div style="font-weight:700; color:var(--text);">${escapeHtml(u.name || u.username)}</div>
          <div style="font-size:0.76rem; color:var(--text-2);">@${escapeHtml(u.username)}</div>
        </td>
        <td>${roleBadge}</td>
        <td>${scopeLabel}</td>
        <td style="font-size:0.78rem; color:var(--text-2);">${escapeHtml((u.createdAt || '').slice(0, 10))}</td>
        <td>${actionsHtml}</td>
      </tr>
    `;
  }).join('');
}

window.openAddUserModal = function() {
  document.getElementById('user-edit-modal-title').textContent = 'إضافة مستخدم جديد';
  document.getElementById('user-edit-id').value = '';
  document.getElementById('user-edit-username').value = '';
  document.getElementById('user-edit-username').disabled = false;
  document.getElementById('user-edit-name').value = '';
  document.getElementById('user-edit-password').value = '';
  document.getElementById('user-edit-password').required = true;
  document.getElementById('user-password-hint').textContent = 'كلمة السر مطلوبة لإنشاء الحساب (8 حروف على الأقل، فيها حروف وأرقام).';
  document.getElementById('user-edit-role').value = 'SALES_MANAGER_QC';
  document.getElementById('scope-all').checked = true;
  document.getElementById('scope-specific').checked = false;
  document.getElementById('user-edit-error').style.display = 'none';

  handleUserRoleChange();
  renderAccountsChecklist([]);
  document.getElementById('user-edit-modal').classList.remove('hidden');
};

window.openEditUserModal = function(userId) {
  const user = systemUsersList.find(u => u.id === userId);
  if (!user) return;

  document.getElementById('user-edit-modal-title').textContent = `تعديل المستخدم: ${user.name || user.username}`;
  document.getElementById('user-edit-id').value = user.id;
  document.getElementById('user-edit-username').value = user.username;
  document.getElementById('user-edit-username').disabled = true;
  document.getElementById('user-edit-name').value = user.name || '';
  document.getElementById('user-edit-password').value = '';
  document.getElementById('user-edit-password').required = false;
  document.getElementById('user-password-hint').textContent = 'اترك كلمة السر فارغة إذا كنت لا ترغب في تغييرها.';
  document.getElementById('user-edit-role').value = user.role || 'SALES_MANAGER_QC';

  if (user.allAccounts || user.role === 'BOARD_MEMBER') {
    document.getElementById('scope-all').checked = true;
    document.getElementById('scope-specific').checked = false;
  } else {
    document.getElementById('scope-all').checked = false;
    document.getElementById('scope-specific').checked = true;
  }

  document.getElementById('user-edit-error').style.display = 'none';

  handleUserRoleChange();
  renderAccountsChecklist(user.allowedAccounts || []);
  document.getElementById('user-edit-modal').classList.remove('hidden');
};

window.closeUserEditModal = function() {
  const modal = document.getElementById('user-edit-modal');
  if (modal) modal.classList.add('hidden');
};

window.handleUserRoleChange = function() {
  const role = document.getElementById('user-edit-role').value;
  const configBox = document.getElementById('sales-manager-config-box');
  if (configBox) {
    configBox.style.display = role === 'BOARD_MEMBER' ? 'none' : 'block';
  }
  toggleScopeInputs();
};

window.toggleScopeInputs = function() {
  const isSpecific = document.getElementById('scope-specific').checked;
  const selector = document.getElementById('specific-accounts-selector');
  if (selector) {
    selector.style.display = isSpecific ? 'block' : 'none';
  }
};

function renderAccountsChecklist(selectedIds = []) {
  const container = document.getElementById('accounts-checklist-grid');
  if (!container) return;

  if (!allSystemAccounts.length) {
    container.innerHTML = '<div style="color:var(--text-2); font-size:0.8rem; padding:8px;">لا توجد خطوط مبيعات مسجلة في النظام.</div>';
    return;
  }

  container.innerHTML = allSystemAccounts.map(acc => {
    const isChecked = selectedIds.includes(acc.id) || selectedIds.includes(acc.name);
    return `
      <label class="account-check-chip">
        <input type="checkbox" name="user-allowed-account" value="${escapeAttr(acc.id)}" ${isChecked ? 'checked' : ''} />
        <span>${escapeHtml(acc.name)}</span>
      </label>
    `;
  }).join('');
}

window.toggleAllUserAccounts = function(check) {
  document.querySelectorAll('input[name="user-allowed-account"]').forEach(cb => {
    cb.checked = check;
  });
};

window.submitUserEditForm = async function(e) {
  if (e) e.preventDefault();
  const id = document.getElementById('user-edit-id').value;
  const username = document.getElementById('user-edit-username').value.trim();
  const name = document.getElementById('user-edit-name').value.trim();
  const password = document.getElementById('user-edit-password').value;
  const role = document.getElementById('user-edit-role').value;
  const isAllAccounts = document.getElementById('scope-all').checked;
  const errorEl = document.getElementById('user-edit-error');
  const saveBtn = document.getElementById('save-user-btn');

  if (errorEl) errorEl.style.display = 'none';

  let allowedAccounts = [];
  if (role !== 'BOARD_MEMBER' && !isAllAccounts) {
    document.querySelectorAll('input[name="user-allowed-account"]:checked').forEach(cb => {
      allowedAccounts.push(cb.value);
    });
    if (allowedAccounts.length === 0) {
      if (errorEl) {
        errorEl.textContent = 'يرجى اختيار خط مبيعات واحد على الأقل، أو تحديد خيار "السماح برؤية كل شيء"';
        errorEl.style.display = 'block';
      }
      return;
    }
  }

  const payload = {
    username,
    name,
    role,
    allAccounts: role === 'BOARD_MEMBER' ? true : isAllAccounts,
    allowedAccounts: role === 'BOARD_MEMBER' ? [] : allowedAccounts
  };

  if (password) {
    if (password.length < 8 || !/[A-Za-z\u0600-\u06FF]/.test(password) || !/\d/.test(password)) {
      if (errorEl) {
        errorEl.textContent = 'كلمة السر لازم تكون 8 حروف على الأقل وفيها حروف وأرقام';
        errorEl.style.display = 'block';
      }
      return;
    }
    payload.password = password;
  } else if (!id) {
    if (errorEl) {
      errorEl.textContent = 'كلمة السر مطلوبة عند إنشاء مستخدم جديد';
      errorEl.style.display = 'block';
    }
    return;
  }

  if (saveBtn) saveBtn.disabled = true;

  try {
    const isEdit = Boolean(id);
    const url = isEdit ? `/api/users/${id}` : '/api/users';
    const method = isEdit ? 'PUT' : 'POST';

    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (data.success) {
      showToast(isEdit ? 'تم تحديث بيانات وصلاحيات المستخدم بنجاح' : 'تم إضافة المستخدم الجديد بنجاح', 'success');
      closeUserEditModal();
      await loadUsersList();
    } else {
      if (errorEl) {
        errorEl.textContent = data.error || 'تعذر حفظ بيانات المستخدم';
        errorEl.style.display = 'block';
      }
    }
  } catch (err) {
    if (errorEl) {
      errorEl.textContent = 'خطأ في الاتصال: ' + err.message;
      errorEl.style.display = 'block';
    }
  } finally {
    if (saveBtn) saveBtn.disabled = false;
  }
};

window.deleteUserItem = async function(userId, username) {
  if (!confirm(`هل أنت متأكد من حذف المستخدم (@${username}) نهائياً؟`)) return;
  try {
    const res = await fetch(`/api/users/${userId}`, { method: 'DELETE' });
    const data = await res.json();
    if (data.success) {
      showToast(`تم حذف المستخدم (@${username}) بنجاح`, 'success');
      await loadUsersList();
    } else {
      alert(`⚠️ تعذر حذف المستخدم: ${data.error || 'خطأ غير معروف'}`);
    }
  } catch (err) {
    alert(`⚠️ خطأ في الاتصال: ${err.message}`);
  }
};

// ===== Elements =====
const reportAccountSelect = document.getElementById('report-account');

// ===== Initialization =====
async function init() {
  await loadAccounts();
  loadUnansweredQuestions();
  await refreshLiveData();
  await loadMonthlyScores();
  connectSSE();
  startPeriodicSync();
  startCaptureStatus();
  loadAlerts();
  // المدير يفتح يلاقي التقرير جاهز من غير ما يدوس حاجة
  setPeriodAndGenerate(currentPeriod);
}

// ===== Accounts Management =====
async function loadAccounts() {
  try {
    const res = await fetch('/api/accounts');
    const data = await res.json();
    if (data.success && Array.isArray(data.accounts)) {
      accounts = data.accounts;
      if (Array.isArray(data.allAvailableAccounts)) {
        allSystemAccounts = data.allAvailableAccounts;
      } else {
        allSystemAccounts = data.accounts;
      }
      populateAccountDropdowns();
    }
  } catch (err) {
    console.error('Failed to load accounts:', err);
  }
}

function populateAccountDropdowns() {
  if (reportAccountSelect) {
    const prevVal = reportAccountSelect.value;
    reportAccountSelect.innerHTML = '<option value="">كل الفريق</option>';
    for (const acc of accounts) {
      const opt = document.createElement('option');
      opt.value = acc.id;
      opt.textContent = acc.name;
      reportAccountSelect.appendChild(opt);
    }
    if (prevVal) reportAccountSelect.value = prevVal;
  }
}

// ===== AI Dashboard & Report Logic =====
if (reportAccountSelect) {
  reportAccountSelect.addEventListener('change', () => {
    refreshLiveData();
    loadMonthlyScores();
  });
}

window.refreshLiveData = async function() {
  const accountId = reportAccountSelect ? reportAccountSelect.value : '';
  try {
    const res = await fetch(`/api/stats?period=${currentPeriod}&accountId=${encodeURIComponent(accountId)}`);
    const data = await res.json();
    if (data.success && data.stats) {
      const s = data.stats;
      const elChats = document.getElementById('stat-chats');
      const elMsgs = document.getElementById('stat-messages');
      const elSales = document.getElementById('stat-sales-messages');
      const elCust = document.getElementById('stat-customer-messages');
      const elLeads = document.getElementById('stat-leads');
      const elFollow = document.getElementById('stat-followups');

      if (elChats) elChats.textContent = s.chats || 0;
      if (elMsgs) elMsgs.textContent = s.total_messages || 0;
      if (elSales) elSales.textContent = s.sales_messages || 0;
      if (elCust) elCust.textContent = s.customer_messages || 0;
      if (elLeads) elLeads.textContent = s.leadCount || 0;
      if (elFollow) elFollow.textContent = s.followupCount || 0;
      const periodWord = { today: 'اليوم', yesterday: 'أمس', last48h: 'أمس واليوم', last7days: 'آخر 7 أيام', thisMonth: 'الشهر ده' }[currentPeriod] || 'اليوم';
      const leadLabel = elLeads && elLeads.parentElement.querySelector('.web-kpi-label');
      const followLabel = elFollow && elFollow.parentElement.querySelector('.web-kpi-label');
      if (leadLabel) { leadLabel.textContent = 'ليدات جديدة'; leadLabel.title = 'طلاب أول تواصل معاهم على الإطلاق كان في الفترة دي (سواء الطالب بعت أو السيلز بدأ)'; }
      if (followLabel) { followLabel.textContent = 'متابعات'; followLabel.title = 'طلاب كان ليهم شات قبل كده واتكلموا تاني في الفترة دي (من أي ناحية)'; }
    }
  } catch (err) {
    console.error('Failed to refresh stats:', err);
  }
};

window.setPeriodAndGenerate = function(period) {
  currentPeriod = period;
  const buttons = document.querySelectorAll('.period-btn');
  buttons.forEach(btn => {
    const active = (period === 'today' && btn.id === 'report-today-btn') ||
                   (period === 'yesterday' && btn.id === 'report-yesterday-btn') ||
                   (period === 'last48h' && btn.id === 'report-last48-btn') ||
                   (period === 'last7days' && btn.id === 'report-last7days-btn') ||
                   (period === 'thisMonth' && btn.id === 'report-month-btn');
    btn.classList.toggle('active', active);
  });
  refreshLiveData();
  generateReport(period);
};

window.generateReport = async function(periodParam) {
  const period = periodParam || currentPeriod;
  currentPeriod = period;

  const reportEmpty = document.getElementById('report-empty');
  const reportLoading = document.getElementById('report-loading');
  const reportOutput = document.getElementById('report-output');
  const reportError = document.getElementById('report-error');
  const loadingProgress = document.getElementById('loading-progress');

  const periodButtons = [...document.querySelectorAll('.period-btn')];
  periodButtons.forEach(b => b.disabled = true);

  if (reportEmpty) reportEmpty.classList.add('hidden');
  if (reportOutput) reportOutput.classList.add('hidden');
  if (reportError) reportError.classList.add('hidden');
  if (reportLoading) reportLoading.classList.remove('hidden');

  const loadingMessages = [
    period === 'today' ? 'يقرأ محادثات اليوم منذ منتصف الليل...' :
    period === 'yesterday' ? 'يقرأ تقرير ورسائل أمس المحفوظة...' :
    period === 'last7days' ? 'يجمع ويفحص المحادثات خلال آخر 7 أيام (من 12 ص)...' :
    period === 'thisMonth' ? 'يجمع تقييم كل شاتات الشهر...' :
    'يجمع المحادثات من أمس واليوم (من 12 ص أمس)...',
    'يحلل أسلوب ممثلي المبيعات وسرعة الرد...',
    'يكتشف الفرص الضائعة ونقاط التحسين...',
    'يرتب التوصيات حسب الأولوية...',
    'يكتب التقرير النهائي التفاعلي...'
  ];

  let msgIdx = 0;
  const loadingInterval = setInterval(() => {
    msgIdx = (msgIdx + 1) % loadingMessages.length;
    if (loadingProgress) loadingProgress.textContent = loadingMessages[msgIdx];
  }, 3000);

  try {
    const accountId = reportAccountSelect ? reportAccountSelect.value || null : null;
    const res = await fetch('/api/generate-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId, period })
    });
    const result = await res.json();

    clearInterval(loadingInterval);
    if (reportLoading) reportLoading.classList.add('hidden');

    if (result.success) {
      reportData = result;
      latestEvidenceGate = {
        date: result.date,
        period: result.period,
        evidenceByAccount: result.currentStats?.evidenceByAccount || {}
      };
      displayReport(result);
      renderMonthlyScores(result.monthlyScores || []);
      if (reportOutput) reportOutput.classList.remove('hidden');
    } else {
      showReportError(result.error || 'تعذر استخراج التقرير');
    }
  } catch (err) {
    clearInterval(loadingInterval);
    if (reportLoading) reportLoading.classList.add('hidden');
    showReportError(err.message || 'حدث خطأ في الاتصال بالخادم');
  } finally {
    periodButtons.forEach(b => b.disabled = false);
  }
};

function displayReport(result) {
  const reportText = document.getElementById('report-text');
  if (!reportText) return;
  // نرجّع اللوحات الثابتة لمكانها قبل ما نمسح المحتوى (عشان متتمسحش مع التقرير القديم)
  restoreDockedPanels();
  reportText.innerHTML = '';

  const subtitle = result.period === 'today'
    ? `تاريخ اليوم: ${result.date}`
    : result.period === 'yesterday'
      ? `تاريخ أمس: ${result.date}`
      : result.period === 'thisMonth'
        ? `الشهر الحالي (من يوم 1 لحد دلوقتي)`
      : result.period === 'last7days'
        ? `آخر 7 أيام حتى الآن`
        : `أمس واليوم حتى الآن`;
  const subEl = document.getElementById('report-subtitle-text');
  if (subEl) subEl.textContent = subtitle;

  const stats = result.currentStats || {};
  const days = result.period === 'thisMonth' ? 'month' : result.period === 'yesterday' ? 'yesterday' : result.period === 'last7days' ? 7 : result.period === 'last48h' ? 2 : 1;
  const accountId = document.getElementById('report-account')?.value || '';
  const audio = Array.isArray(result.audioEvidence) ? result.audioEvidence : [];
  const abusive = audio.filter(item => item.abusive).length;

  const tabs = [
    { key: 'overview', label: '📊 الملخص' },
    { key: 'conduct', label: `📝 رأي المدقق${(result.textAbuse || []).length ? ` <b class="rtab-alert">🚨 ${(result.textAbuse || []).length}</b>` : ''}` },
    { key: 'speed', label: '⏱️ سرعة الرد' },
    { key: 'hours', label: '🕘 المواعيد' },
    { key: 'audio', label: `🎤 الفويسات${audio.length ? ` (${audio.length})` : ''}${abusive ? ` <b class="rtab-alert">🚨 ${abusive}</b>` : ''}` },
    { key: 'questions', label: '❓ أسئلة بلا إجابة' },
    { key: 'history', label: '📈 تطور التقييم' },
    { key: 'lookup', label: '🔎 بحث عن طالب' }
  ];
  const shell = document.createElement('div');
  shell.className = 'rtabs';
  shell.innerHTML = `<nav class="rtabs-nav">${tabs.map((t, i) => `<button class="rtab${i ? '' : ' active'}" data-tab="${t.key}">${t.label}</button>`).join('')}</nav>
    ${tabs.map((t, i) => `<div class="rtab-panel" data-panel="${t.key}"${i ? ' hidden' : ''}></div>`).join('')}`;
  reportText.appendChild(shell);
  const panel = key => shell.querySelector(`[data-panel="${key}"]`);
  // التنقل بقى من القايمة الجانبية: نعرض الصفحة المختارة حاليًا
  showPagePanel(currentPage);
  const textAbuseCount = (result.textAbuse || []).length;
  setNavBadge('conduct', textAbuseCount, 'bad');
  setNavBadge('audio', abusive, 'bad');

  // الملخص: أرقام قابلة للضغط + بطاقة لكل سيلز + الشاتات
  const qcHost = document.createElement('div');
  qcHost.className = 'qcx';
  qcHost.innerHTML = '<p class="qcx-loading">جاري تحميل تقييم الشاتات...</p>';
  panel('overview').appendChild(qcHost);
  loadQcBoard(qcHost, days, accountId);

  // البحث عن شات طالب برقمه (أول حاجة في رأي المدقق)
  panel('lookup').appendChild(renderChatLookup());
  // رأي المدقق (ملخص Gemini المختصر)
  const textAbuse = Array.isArray(result.textAbuse) ? result.textAbuse : [];
  if (textAbuse.length) panel('conduct').appendChild(renderTextAbuse(textAbuse));
  const conductHost = document.createElement('div');
  panel('conduct').appendChild(conductHost);
  loadConductAlerts(conductHost, days, accountId, 'conduct');
  // رأي المدقق نفسه: مبني من تقييم كل شات (دقيق ومختصر) بدل نص Gemini الطويل
  const auditorHost = document.createElement('div');
  auditorHost.className = 'aud';
  auditorHost.innerHTML = '<p class="qcx-loading">جاري تجهيز رأي المدقق...</p>';
  panel('conduct').appendChild(auditorHost);
  loadAuditorView(auditorHost, days, accountId, stats.responseMetrics || {});

  // سرعة الرد وحجم العينة
  const metrics = renderResponseMetrics(stats.responseMetrics || {}, stats.evidenceByAccount || {});
  if (metrics) panel('speed').appendChild(metrics);
  else panel('speed').innerHTML = '<p class="qcx-empty">لا توجد بيانات سرعة رد في الفترة دي.</p>';

  // المواعيد: أول وآخر رسالة لكل سيلز في كل يوم مقارنة بساعات شغله
  const hoursHost = document.createElement('div');
  hoursHost.className = 'att';
  hoursHost.innerHTML = '<p class="qcx-loading">جاري حساب المواعيد...</p>';
  panel('hours').appendChild(hoursHost);
  loadAttendance(hoursHost, result.period, accountId);

  // الفويسات (المسيء الأول)
  const audioSection = audio.length ? renderAudioEvidence(audio) : null;
  if (audioSection) panel('audio').appendChild(audioSection);
  else panel('audio').innerHTML = '<p class="qcx-empty">مفيش فويسات في الفترة دي.</p>';

  // اللوحات الثابتة (أسئلة بلا إجابة + تطور التقييم) تتنقل جوه التبويبات بدل ما تبقى تحت التقرير
  dockPanel('unanswered-panel', panel('questions'));
  // قائمة الأسئلة تمشي على نفس فترة التقرير
  const qSelect = document.getElementById('unanswered-days');
  if (qSelect) {
    const want = days === 'month' ? 'month' : days === 'yesterday' ? 'yesterday' : days >= 7 ? '7' : '1';
    if (qSelect.value !== want) { qSelect.value = want; if (typeof loadUnansweredQuestions === 'function') loadUnansweredQuestions(); }
  }
  dockPanel('monthly-scores-panel', panel('history'));
}

// ===== شات طالب كامل: ابحث برقمه وشوف كل الرسايل والفويسات المفرغة والتقييم =====
// لو السيرفر قديم (متعملهوش restart) بيرجع صفحة HTML بدل JSON
async function lookupJson(url) {
  const res = await fetch(url);
  const text = await res.text();
  try { return JSON.parse(text); } catch {
    throw new Error('السيرفر لسه شغال بالنسخة القديمة ومش عارف خاصية البحث دي. اعمل restart للسيرفر (pm2 restart 3 4) وجرب تاني.');
  }
}
function renderChatLookup() {
  const box = document.createElement('section');
  box.className = 'clk';
  box.innerHTML = `
    <div class="clk-head">
      <div><h3>🔎 شات طالب كامل</h3><small>ابحث برقم الطالب أو اسمه أو الـ ID بتاع الواتساب، وهيظهر لك الشات كله من أوله بالفويسات متفرغة وتقييم الشات.</small></div>
      <form class="clk-form">
        <input type="search" class="clk-input" placeholder="رقم، اسم، أو ID الواتساب" autocomplete="off">
        <button type="submit" class="btn btn-primary">عرض الشات</button>
      </form>
    </div>
    <div class="clk-body"></div>`;
  const body = box.querySelector('.clk-body');
  const input = box.querySelector('.clk-input');

  async function openChat(chatId, accountId) {
    await loadFullChatInto(body, chatId, accountId);
  }

  box.querySelector('.clk-form').addEventListener('submit', async ev => {
    ev.preventDefault();
    const phone = input.value.trim();
    if (!phone) return input.focus();
    body.innerHTML = '<p class="qcx-loading">بدوّر...</p>';
    try {
      const data = await lookupJson(`/api/chat-lookup?phone=${encodeURIComponent(phone)}`);
      if (!data.success) throw new Error(data.error || 'تعذر البحث');
      const chats = data.chats || [];
      const what = data.mode === 'name' ? 'الاسم ده' : data.mode === 'id' ? 'الـ ID ده' : 'الرقم ده';
      if (!chats.length) {
        const hint = data.mode === 'name' && /^[a-z0-9._]+$/i.test(phone.replace(/^@/, ''))
          ? '<br><small>لو ده اسم المستخدم اللي بيبدأ بـ @ في الواتساب (username)، البرنامج مش بيسجله. ابحث باسم الطالب أو رقمه.</small>' : '';
        body.innerHTML = `<p class="clk-error">مفيش شات بـ${what}.${hint}</p>`; return;
      }
      if (chats.length === 1) return openChat(chats[0].chatId, chats[0].accountId);
      body.innerHTML = `<p class="clk-note">لقيت ${chats.length} شات بـ${what}${chats.length >= 30 ? ' (أول 30، اكتب الاسم أوضح)' : ''}. اختار الشات:</p>
        <div class="clk-pick">${chats.map(c => `<button class="clk-pick-item" data-chat="${escapeHtml(c.chatId)}" data-acc="${escapeHtml(c.accountId || '')}">
          <div>${studentLabel(c)}<br><small class="clk-id" dir="ltr">${escapeHtml(c.chatId)}</small></div><span>مع <b>${escapeHtml(c.accountName)}</b> · ${c.msgs} رسالة${c.voices ? ` (${c.voices} فويس)` : ''} · آخر رسالة ${escapeHtml(c.lastAt)}</span></button>`).join('')}</div>`;
      body.querySelectorAll('.clk-pick-item').forEach(b => b.addEventListener('click', () => openChat(b.dataset.chat, b.dataset.acc)));
    } catch (err) {
      body.innerHTML = `<p class="clk-error">${escapeHtml(err.message)}</p>`;
    }
  });
  return box;
}

function renderFullChat(chat, messages) {
  const qc = chat.qc;
  const c = chat.counts;
  const dateLabel = d => { const [y, m, dd] = d.split('-'); const w = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'][new Date(`${d}T12:00:00Z`).getUTCDay()]; return `${w} ${dd}/${m}/${y}`; };
  let qcHtml = '<p class="clk-note">الشات ده لسه متقيّمش.</p>';
  if (qc) {
    const deal = qc.deal && DEAL_GROUPS.find(g => g.key === qc.deal.status);
    const violations = (qc.violations || []).filter(v => v && (v.code || typeof v === 'string'));
    const score = qc.evidenceStatus === 'insufficient' ? null : qc.score;
    qcHtml = `<div class="clk-qc">
      <div class="clk-qc-top">
        <div class="clk-score ${score === null ? '' : score >= 75 ? 'good' : score >= 55 ? 'mid' : 'bad'}"><b>${score ?? '—'}</b><span>${score === null ? 'كلام قليل' : 'من 100'}</span></div>
        <div class="clk-qc-facts">
          ${qc.journeyStage ? `<span>📍 وصل لـ <b>${escapeHtml(STAGE_NAMES[qc.journeyStage] || qc.journeyStage)}</b></span>` : ''}
          ${PACKAGE_NAMES[qc.packageDiscussed] ? `<span>📦 ${escapeHtml(PACKAGE_NAMES[qc.packageDiscussed])}</span>` : ''}
          ${deal ? `<span class="clk-deal clk-deal-${deal.cls}">${deal.icon} ${escapeHtml(deal.title)}${qc.deal.probability ? ` · ${qc.deal.probability}%` : ''}</span>` : ''}
          ${qc.nextStep && qc.nextStep.defined ? `<span>➡️ ${escapeHtml(qc.nextStep.description || '')}</span>` : '<span class="clk-bad">مفيش خطوة جاية متفق عليها</span>'}
        </div>
      </div>
      ${qc.brief || qc.summary ? `<p class="clk-brief">${escapeHtml(qc.brief || qc.summary)}</p>` : ''}
      ${violations.length ? `<div class="clk-viol"><b>الأخطاء:</b>${violations.map(v => { const code = typeof v === 'string' ? v : v.code; return `<div class="clk-viol-item"><span class="clk-tag">${escapeHtml(QC_VIOLATION_TITLES[code] || code)}</span>${v.quote ? ` «${escapeHtml(v.quote)}»` : ''}${v.betterReply ? `<div class="clk-better">✅ الأصح: «${escapeHtml(v.betterReply)}»</div>` : ''}</div>`; }).join('')}</div>` : '<p class="clk-good">مفيش أخطاء في الشات ده ✅</p>'}
      <div class="clk-qc-foot">
        ${qc.evaluatedAt ? `<small class="clk-note">آخر تقييم: ${escapeHtml(qc.evaluatedAt)}</small>` : ''}
        ${qc.disputed
          ? `<span class="clk-disputed">⏳ اتعلم عليه إنه غلط${qc.disputedBy ? ` (${escapeHtml(qc.disputedBy)})` : ''} وبيتقيّم تاني دلوقتي، ومش داخل في المتوسط لحد ما يخلص.</span>`
          : (qc.accountId ? `<button type="button" class="audio-btn" data-chat="${escapeHtml(chat.chatId)}" data-acc="${escapeHtml(qc.accountId)}" onclick="disputeQc(this)">⚠️ التقييم ده غلط</button>` : '')}
      </div>
    </div>`;
  }
  let lastDate = '';
  const bubbles = messages.map(m => {
    let sep = '';
    if (m.date !== lastDate) { lastDate = m.date; sep = `<div class="clk-day">${dateLabel(m.date)}</div>`; }
    const mine = m.sender === 'sales';
    const content = m.type === 'audio'
      ? `<div class="clk-voice">🎤 فويس${m.durationSec ? ` · ${m.durationSec} ث` : ''}</div>${m.transcript ? `<div class="clk-text">${escapeHtml(m.transcript)}</div>` : '<div class="clk-text clk-muted">لسه متفرغش</div>'}`
      : `<div class="clk-text">${escapeHtml(m.text || '')}</div>`;
    const changeHtml = (m.changes || []).map(ch => ch.kind === 'deleted'
      ? `<div class="clk-change clk-deleted">🗑️ ${mine ? 'السيلز' : 'الطالب'} مسح الرسالة دي (${escapeHtml(ch.at)}) — ده النص اللي كان مكتوب</div>`
      : `<div class="clk-change clk-edited">✏️ اتعدلت (${escapeHtml(ch.at)}) لـ: «${escapeHtml(ch.newText)}»</div>`).join('');
    return `${sep}<div class="clk-msg ${mine ? 'clk-sales' : 'clk-cust'}"><div class="clk-bubble${(m.changes || []).some(ch => ch.kind === 'deleted') ? ' clk-was-deleted' : ''}">${content}${changeHtml}<small>${mine ? '👔 ' + escapeHtml(m.accountName || 'السيلز') : '👤 الطالب'} · ${escapeHtml(m.displayTime || '')}</small></div></div>`;
  }).join('');
  return `<div class="clk-chat">
    <div class="clk-info">
      <div>${studentLabel(chat)} <small class="clk-id" dir="ltr">${escapeHtml(chat.chatId)}</small><br><small>مع السيلز <b>${escapeHtml(chat.accountName)}</b> · من ${escapeHtml(chat.firstAt)} لحد ${escapeHtml(chat.lastAt)}</small></div>
      <div class="clk-counts">${chat.changes && chat.changes.deleted ? `<span class="clk-bad">🗑️ ${chat.changes.deleted} اتمسحت</span>` : ''}${chat.changes && chat.changes.edited ? `<span>✏️ ${chat.changes.edited} اتعدلت</span>` : ''}<span>${c.total} رسالة</span><span>👔 ${c.sales}</span><span>👤 ${c.customer}</span><span>🎤 ${c.voices} فويس${c.untranscribed ? ` (${c.untranscribed} لسه متفرغوش)` : ''}</span></div>
    </div>
    ${qcHtml}
    <div class="clk-thread">${bubbles}</div>
  </div>`;
}

// ===== رأي المدقق: ملخص قصير + كارت لكل سيلز، كله من بيانات تقييم الشاتات =====
const CODE_TRAINING = {
  V01: 'يفهم الطالب واحتياجه الأول قبل ما يعرض باقة', V02: 'يسأل سؤال واحد في المرة ويسمع للآخر',
  V03: 'ميتكلمش عن المكاتب التانية خالص', V04: 'يحتوي الاعتراض بدل ما يجادل', V05: 'ميوعدش بحاجة مش مكتوبة في الـ Playbook',
  V06: 'ميضغطش على الطالب عشان يقفل', V07: 'يقفل كل شات بخطوة جاية وميعاد محدد', V08: 'كل متابعة تبقى فيها معلومة أو قيمة جديدة',
  V09: 'يوصل لصاحب القرار (ولي الأمر) بدري', V10: 'يتعامل بإنسانية مش بأسلوب الاستمارات', V11: 'يختصر ويوصل المعلومة على قد السؤال',
  V12: 'يوضح الفلوس والعقد بشفافية كاملة', V13: 'ميعرضش النظام القديم (منحة جزئية/دفع سنوي)', V14: 'يرد على كل سؤال صريح أو يلتزم بميعاد رد',
  V15: 'يلتزم بأسلوب محترم في الكلام', V16: 'يحفظ أسماء الباقات وأسعارها صح (5,000 / 10,000 / 15,000)', V17: 'يراجع شروط المنحة الممولة بالكامل'
};
async function loadAuditorView(host, days, accountId, responseMetrics) {
  let chats = [];
  try {
    const res = await fetch(`/api/qc-chats?days=${days}${accountId ? `&accountId=${encodeURIComponent(accountId)}` : ''}`);
    const data = await res.json();
    if (!data.success) throw new Error(data.error || '');
    chats = data.chats || [];
  } catch (err) {
    host.innerHTML = `<p class="qcx-loading">تعذر تحميل رأي المدقق.</p>`;
    return;
  }
  if (!host.isConnected) return;
  if (!chats.length) { host.innerHTML = '<p class="qcx-empty">لسه مفيش شاتات متقيّمة في الفترة دي.</p>'; return; }

  const byRep = new Map();
  for (const c of chats) {
    const key = c.accountId || c.accountName;
    if (!byRep.has(key)) byRep.set(key, { name: c.accountName || key, chats: [] });
    byRep.get(key).chats.push(c);
  }
  const reps = [...byRep.values()].map(r => {
    const scored = r.chats.filter(isScorable);
    const avg = scored.length ? Math.round(scored.reduce((a, c) => a + c.score, 0) / scored.length) : null;
    const codes = {};
    for (const c of r.chats) for (const v of c.qc.violations || []) (codes[v.code] = codes[v.code] || []).push({ chat: c, v });
    const problems = Object.entries(codes).sort((a, b) => b[1].length - a[1].length).slice(0, 3);
    // نقاط القوة من أحسن الشاتات (مش من أي شات)
    const strengths = [];
    for (const c of [...scored].sort((a, b) => b.score - a.score)) {
      for (const st of c.qc.strengths || []) if (st && !strengths.some(x => x === st) && strengths.length < 2) strengths.push(st);
    }
    const deals = r.chats.filter(c => c.qc.deal && c.qc.deal.status === 'committed').length;
    return { ...r, avg, scoredCount: scored.length, problems, strengths, deals };
  }).sort((a, b) => (a.avg ?? 101) - (b.avg ?? 101));

  // الخلاصة: أرقام واضحة بدل كلام عام
  const scoredAll = chats.filter(isScorable);
  const teamAvg = scoredAll.length ? Math.round(scoredAll.reduce((a, c) => a + c.score, 0) / scoredAll.length) : null;
  const critical = chats.filter(isCritical).length;
  const committed = chats.filter(c => c.qc.deal && c.qc.deal.status === 'committed').length;
  const atRisk = chats.filter(c => c.qc.deal && ['waiting_family', 'negotiating'].includes(c.qc.deal.status) && !(c.qc.nextStep && c.qc.nextStep.defined)).length;
  const unanswered = chats.reduce((n, c) => n + (c.qc.unansweredQuestions || []).filter(q => q.status !== 'answered').length, 0);
  const waiting = Object.values(responseMetrics.perAccount || {}).reduce((n, a) => n + (a.pendingSalesReplyCount || 0), 0);
  const worst = reps.find(r => r.avg !== null);
  const lines = [
    teamAvg === null ? null : `درجة الالتزام بالـ Playbook للفريق <b>${teamAvg}/100</b> (${scoreBand(teamAvg, false).label}) من ${scoredAll.length} شات اتقيّم.`,
    worst && reps.filter(r => r.avg !== null).length > 1 ? `أضعف أداء: <b>${escapeHtml(worst.name)}</b> بـ ${worst.avg}/100.` : null,
    critical ? `<span class="aud-bad">${critical} شات فيه غلطة خطيرة</span> (سعر غلط، وعد مش حقيقي، ضغط، أو إساءة).` : 'مفيش أغلاط خطيرة ✅',
    committed ? `<span class="aud-good">${committed} ديل شبه مقفول</span> — تابع إن الدفع يتم فعلًا.` : null,
    atRisk ? `<span class="aud-warn">${atRisk} طالب مهتم من غير خطوة جاية متفق عليها</span> — ممكن يضيعوا.` : null,
    unanswered ? `<span class="aud-warn">${unanswered} سؤال طالب من غير إجابة صح.</span>` : null,
    waiting ? `<span class="aud-warn">${waiting} طالب آخر رسالة منهم ومحدش رد.</span>` : null
  ].filter(Boolean);

  const repCard = r => {
    const b = scoreBand(r.avg, r.avg === null);
    const problemsHtml = r.problems.length ? r.problems.map(([code, list]) => {
      const ex = list.find(x => x.v.betterReply) || list[0];
      return `<li>
        <div class="aud-problem"><b>${escapeHtml(QC_VIOLATION_TITLES[code] || code)}</b><span>${list.length}×</span></div>
        <p class="aud-quote">${ex.v.quoteFrom === 'customer' ? '👤 الطالب سأل' : '👔 قال'}: «${escapeHtml(ex.v.quote)}»</p>
        ${ex.v.betterReply ? `<p class="aud-better">✅ الأصح: «${escapeHtml(ex.v.betterReply)}»</p>` : ''}
      </li>`;
    }).join('') : '<li class="qcx-none">مفيش مشاكل متكررة 👏</li>';
    const training = r.problems.map(([code]) => CODE_TRAINING[code]).filter(Boolean);
    return `<article class="aud-rep">
      <header>
        <div><h4>${escapeHtml(r.name)}</h4><small>${r.chats.length} شات · ${r.scoredCount} اتقيّموا${r.deals ? ` · ${r.deals} ديل شبه مقفول` : ''}</small></div>
        <div class="qcx-score qcx-${b.cls}"><b>${r.avg === null ? '—' : r.avg}</b><small>${b.label}</small></div>
      </header>
      ${r.strengths.length ? `<div class="aud-sec"><h5>👍 بيعمل كويس</h5><ul class="aud-plain">${r.strengths.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>` : ''}
      <div class="aud-sec"><h5>🔧 محتاج يتصلح</h5><ul class="aud-problems">${problemsHtml}</ul></div>
      ${training.length ? `<div class="aud-sec"><h5>🎯 يتدرب على</h5><ul class="aud-plain">${training.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>` : ''}
    </article>`;
  };

  host.innerHTML = `
    <section class="aud-summary"><h4>📌 الخلاصة</h4><ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul></section>
    ${reps.map(repCard).join('')}`;
}

// ===== سلوك محتاج انتباه: هزار زيادة، كلام شخصي، فلوس من تحت لتحت، حاجة غريبة =====
const CONDUCT_LABELS = {
  excessive_joking: '😬 هزار زيادة عن اللزوم',
  personal: '💬 كلام شخصي برة الشغل',
  side_deal: '💰 فلوس أو اتفاق من برة الشركة',
  badmouthing: '👎 بيتكلم وحش عن الشركة',
  suspicious: '🕵️ حاجة غريبة تستاهل مراجعة'
};
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };
const SEVERITY_LABEL = { high: 'خطير', medium: 'متوسط', low: 'بسيط' };
async function loadConductAlerts(host, days, accountId, tabButton) {
  try {
    const res = await fetch(`/api/qc-chats?days=${days}${accountId ? `&accountId=${encodeURIComponent(accountId)}` : ''}`);
    const data = await res.json();
    if (!data.success || !host.isConnected) return;
    const items = [];
    for (const c of data.chats || []) {
      for (const f of (c.qc && c.qc.conduct && c.qc.conduct.flags) || []) items.push({ chat: c, flag: f });
    }
    if (!items.length) return;
    items.sort((a, b) => SEVERITY_ORDER[a.flag.severity] - SEVERITY_ORDER[b.flag.severity]);
    const serious = items.filter(i => i.flag.severity !== 'low').length;
    if (tabButton && serious) setNavBadge(tabButton, serious + (Number(document.querySelector('.nav-item[data-page="conduct"] .nav-badge')?.dataset.count) || 0), 'bad');
    host.innerHTML = `<section class="conduct-box" dir="rtl">
      <h4>⚠️ سلوك محتاج انتباهك (${items.length}) <small>— هزار زيادة، كلام شخصي، فلوس من برة الشركة، أو أي حاجة غريبة</small></h4>
      <ul>${items.map(({ chat, flag }) => `<li class="conduct-${flag.severity}">
        <div class="abuse-meta">
          <span class="conduct-type">${CONDUCT_LABELS[flag.type] || flag.type}</span>
          <span class="conduct-sev">${SEVERITY_LABEL[flag.severity]}</span>
          <span class="abuse-who">${escapeHtml(chat.accountName || '')} مع ${studentLabel(chat)}</span>
          ${flag.time ? `<span>${escapeHtml(flag.time)}</span>` : ''}
        </div>
        <p class="conduct-quote" dir="auto">${flag.quoteFrom === 'customer' ? '👤 الطالب' : '👔 السيلز'}: «${escapeHtml(flag.quote)}»</p>
        ${flag.explanation ? `<p class="conduct-why">${escapeHtml(flag.explanation)}</p>` : ''}
      </li>`).join('')}</ul>
    </section>`;
  } catch (err) {
    console.warn('conduct alerts failed', err);
  }
}

function renderTextAbuse(items) {
  const box = document.createElement('section');
  box.className = 'abuse-box';
  box.dir = 'rtl';
  const sales = items.filter(i => i.sender === 'sales').length;
  box.innerHTML = `<h4>🚨 كلام مسيء مكتوب في الشات (${items.length})${sales ? ` — منهم ${sales} من السيلز` : ''}</h4>
    <ul>${items.map(i => `<li class="${i.sender === 'sales' ? 'from-sales' : ''}">
      <div class="abuse-meta">
        <span class="abuse-who">${i.sender === 'sales' ? `👔 السيلز: ${escapeHtml(i.accountName)}` : `👤 الطالب: ${escapeHtml(i.customerName || i.customerPhone || '')}`}</span>
        <span>${i.sender === 'sales' ? `مع ${escapeHtml(i.customerName || i.customerPhone || 'طالب')}` : `في شات ${escapeHtml(i.accountName)}`}</span>
        <span>${escapeHtml(i.time || '')}</span>
        <span class="abuse-tag">${escapeHtml(i.label)}</span>
      </div>
      <p class="abuse-text" dir="auto">«${escapeHtml(i.text)}»</p>
    </li>`).join('')}</ul>`;
  return box;
}

function dockPanel(id, target) {
  const el = document.getElementById(id);
  if (!el || !target) return;
  if (!el.dataset.homeId) {
    const marker = document.createElement('div');
    marker.id = `${id}-home`;
    marker.hidden = true;
    el.parentNode.insertBefore(marker, el);
    el.dataset.homeId = marker.id;
  }
  el.style.marginTop = '0';
  target.appendChild(el);
}

function restoreDockedPanels() {
  for (const id of ['unanswered-panel', 'monthly-scores-panel']) {
    const el = document.getElementById(id);
    const home = el && el.dataset.homeId ? document.getElementById(el.dataset.homeId) : null;
    if (el && home) home.parentNode.insertBefore(el, home);
  }
}

const JOURNEY_STAGE_NAMES = ['لم يبدأ', 'فهم نوع الطالب', 'بناء العلاقة', 'اكتشاف الاحتياج', 'توجيه رؤيته عن تركيا', 'تعريف الشركة والثقة', 'التواصل مع ولي الأمر', 'التوجيه والبيع', 'رسم الرحلة والطمأنة', 'الإغلاق والمتابعة'];
const PACKAGE_NAMES = { launch: 'الانطلاق (5,000)', excellence: 'التميز (10,000)', integrated: 'المتكاملة (15,000)' };

function humanizeCodes(text) {
  return String(text || '').replace(/\(?\b(V\d{2})\b\)?\s*[:：-]?\s*/g, (m, code) => QC_VIOLATION_TITLES[code] ? `«${QC_VIOLATION_TITLES[code]}» ` : m);
}

function scoreBand(score, insufficient) {
  if (insufficient || score === null || score === undefined) return { cls: 'na', label: 'دليل غير كافٍ' };
  if (score >= 80) return { cls: 'good', label: 'ممتاز' };
  if (score >= 65) return { cls: 'ok', label: 'جيد' };
  if (score >= 45) return { cls: 'warn', label: 'محتاج تحسين' };
  return { cls: 'bad', label: 'ضعيف' };
}

let qcBoardPollTimer = null;
async function loadQcBoard(host, days, accountId = '') {
  if (qcBoardPollTimer) { clearTimeout(qcBoardPollTimer); qcBoardPollTimer = null; }
  let data;
  try {
    const res = await fetch(`/api/qc-chats?days=${days}${accountId ? `&accountId=${encodeURIComponent(accountId)}` : ''}`);
    data = await res.json();
    if (!data.success) throw new Error(data.error || 'تعذر التحميل');
  } catch (err) {
    host.innerHTML = `<p class="qcx-loading">تعذر تحميل تقييم الشاتات: ${escapeHtml(err.message)}</p>`;
    return;
  }
  if (!host.isConnected) return;
  const chats = data.chats || [];
  host.innerHTML = renderQcBoard(chats, data.pending || 0, days);
  bindQcBoard(host, chats);
  // في شاتات لسه بتتقيّم في الخلفية → نحدّث اللوحة لوحدها
  if (data.pending > 0) {
    qcBoardPollTimer = setTimeout(() => { if (host.isConnected) loadQcBoard(host, days, accountId); }, 25000);
  }
}

// الشات "قابل للتقييم" لو فيه كلام كفاية وعلى الأقل محور واحد اتقيّم.
function isScorable(c) {
  const qc = c.qc || {};
  if (qc.evidenceStatus === 'insufficient' || c.score === null || c.score === undefined) return false;
  return (qc.axes || []).some(axis => axis.score !== null && axis.score !== undefined);
}
const CRITICAL_CODES = ['V05', 'V06', 'V12', 'V13', 'V15', 'V16', 'V17'];
const isCritical = c => (c.qc.violations || []).some(v => CRITICAL_CODES.includes(v.code)) || c.qc.priceCorrect === false;
const hasUnanswered = c => (c.qc.unansweredQuestions || []).some(q => q.status !== 'answered');
const noNextStep = c => isScorable(c) && !(c.qc.nextStep && c.qc.nextStep.defined);

function groupByAccount(chats) {
  const map = new Map();
  for (const c of chats) {
    const key = c.accountId || c.accountName;
    if (!map.has(key)) map.set(key, { accountId: c.accountId, name: c.accountName || c.accountId, chats: [] });
    map.get(key).chats.push(c);
  }
  return [...map.values()].map(acc => {
    const scored = acc.chats.filter(isScorable);
    const problems = {};
    let wrongPrices = 0, unanswered = 0, noNext = 0;
    const packages = {};
    for (const c of acc.chats) {
      for (const v of c.qc.violations || []) problems[v.code] = (problems[v.code] || 0) + 1;
      if (c.qc.priceCorrect === false) wrongPrices++;
      unanswered += (c.qc.unansweredQuestions || []).filter(q => q.status !== 'answered').length;
      if (noNextStep(c)) noNext++;
      if (PACKAGE_NAMES[c.qc.packageDiscussed]) packages[c.qc.packageDiscussed] = (packages[c.qc.packageDiscussed] || 0) + 1;
    }
    const avg = scored.length ? Math.round(scored.reduce((a, c) => a + c.score, 0) / scored.length) : null;
    return { ...acc, avg, scoredCount: scored.length, problems, wrongPrices, unanswered, noNext, packages };
  }).sort((a, b) => (a.avg ?? 101) - (b.avg ?? 101));
}

const KPI_FILTERS = {
  all: { title: 'كل الشاتات اللي اتقيّمت', test: () => true },
  scored: { title: 'الشاتات اللي دخلت في حساب المتوسط — الأقل درجة الأول', test: isScorable },
  critical: { title: 'الشاتات اللي فيها غلطة خطيرة', test: isCritical },
  unanswered: { title: 'الشاتات اللي فيها سؤال طالب من غير إجابة', test: hasUnanswered },
  nonext: { title: 'الشاتات اللي خلصت من غير خطوة جاية', test: noNextStep }
};

// ===== تتبع الصفقات: حالة كل طالب من قراءة الشات كله (مكتوب + فويسات) =====
const PACKAGE_PRICES = { launch: 5000, excellence: 10000, integrated: 15000 };
const PACKAGE_SHORT = { launch: 'الانطلاق', excellence: 'التميز', integrated: 'المتكاملة' };
const STAGE_NAMES = {
  1: 'فهم نوع الطالب', 2: 'بناء العلاقة', 3: 'اكتشاف الاحتياج', 4: 'توجيه رؤيته عن تركيا', 5: 'تعريف الشركة وبناء الثقة',
  6: 'التواصل مع ولي الأمر', 7: 'التوجيه والبيع', 8: 'رسم الرحلة والطمأنة', 9: 'الإغلاق والمتابعة'
};
const DEAL_GROUPS = [
  { key: 'committed', icon: '✅', title: 'ديل شبه مقفول', hint: 'الطالب قال صراحة هيدفع أو هييجي المكتب يدفع', cls: 'good' },
  { key: 'waiting_family', icon: '👨‍👩‍👦', title: 'معلّق — مستني رأي الأهل', hint: 'مهتم بس بيشاور أهله ولسه مردوش', cls: 'mid' },
  { key: 'negotiating', icon: '💬', title: 'بيتفاوض / بيقارن', hint: 'بيسأل عن السعر والتفاصيل ولسه ماقررش', cls: 'info' },
  { key: 'no_money', icon: '💸', title: 'مفيش فلوس دلوقتي', hint: 'قال صراحة مش قادر يدفع أو مش جاهز ماليًا', cls: 'warn' },
  { key: 'backed_out', icon: '↩️', title: 'رجع في كلامه / ألغى', hint: 'كان وافق وبعدين تراجع', cls: 'bad' },
  { key: 'cold', icon: '🧊', title: 'بارد / مبطل يرد', hint: 'مش مهتم أو مبطل يرد من فترة', cls: 'dim' }
];
function studentLabel(c) {
  const realName = c.customer && !/^\+?\d[\d\s]{6,}$/.test(String(c.customer).trim()) ? c.customer : '';
  return realName
    ? `<b>${escapeHtml(realName)}</b>${c.customerPhone ? ` <small dir="ltr">${escapeHtml(c.customerPhone)}</small>` : ''}`
    : `<b dir="ltr">${escapeHtml(c.customerPhone || c.customer || 'طالب')}</b>`;
}
function renderDealRow(c) {
  const qc = c.qc || {}, d = qc.deal || {};
  const pkg = PACKAGE_SHORT[qc.packageDiscussed];
  const stage = STAGE_NAMES[qc.journeyStage];
  return `<article class="deal-row">
    <div class="deal-row-head">
      <span class="deal-student">${studentLabel(c)}</span>
      ${pkg ? `<span class="deal-badge deal-badge--${qc.packageDiscussed}">باقة ${pkg}${qc.priceCorrect === false ? ' · <b class="deal-wrong">سعر غلط ⚠️</b>' : ''}</span>` : '<span class="deal-badge">لسه مفيش باقة</span>'}
      <span class="deal-prob">${Number.isFinite(d.probability) ? `${d.probability}%` : ''}</span>
      <span class="deal-meta">${escapeHtml(c.accountName || '')}${stage ? ` · وصل لـ: ${escapeHtml(stage)}` : ''}</span>
    </div>
    ${d.evidence ? `<p class="deal-evidence">${d.evidenceSource === 'voice' ? '🎤 قال في فويس' : '💬 كتب'}${d.evidenceTime ? ` (${escapeHtml(d.evidenceTime)})` : ''}: «${escapeHtml(d.evidence)}»</p>` : ''}
    ${d.reason ? `<p class="deal-reason">${escapeHtml(d.reason)}</p>` : ''}
    ${d.history ? `<p class="deal-history">📜 الموقف اتغير: ${escapeHtml(d.history)}</p>` : ''}
    <div class="deal-foot">
      ${d.blocker ? `<span class="deal-blocker">🚧 المانع: ${escapeHtml(d.blocker)}</span>` : ''}
      <span>${qc.nextStep && qc.nextStep.defined ? `⏭️ الخطوة الجاية: ${escapeHtml(qc.nextStep.description || '')}` : '<span class="deal-wrong">⚠️ مفيش خطوة جاية متفق عليها</span>'}</span>
    </div>
  </article>`;
}
function renderDealsPanel(chats) {
  const withDeal = chats.filter(c => c.qc && c.qc.deal);
  const waiting = chats.length - withDeal.length;
  const groups = DEAL_GROUPS.map(g => ({ ...g, items: withDeal.filter(c => c.qc.deal.status === g.key)
    .sort((a, b) => (b.qc.deal.probability || 0) - (a.qc.deal.probability || 0)) }));
  const committedValue = groups[0].items.reduce((sum, c) => sum + (PACKAGE_PRICES[c.qc.packageDiscussed] || 0), 0);
  const pendingNote = waiting ? `<p class="deal-note">⏳ ${waiting} شات لسه بيتقري عشان نحدد حالة الصفقة — اللوحة هتكمل لوحدها.</p>` : '';
  if (!groups.some(g => g.items.length)) {
    return `<section class="deals"><h4>🤝 تتبع الصفقات</h4>${pendingNote}<p class="qcx-empty">لسه مفيش طلاب وصلوا لكلام عن الدفع أو القرار.</p></section>`;
  }
  const pkgCount = key => groups[0].items.filter(c => c.qc.packageDiscussed === key).length;
  return `<section class="deals">
    <h4>🤝 تتبع الصفقات <small>— الحكم من قراءة الشات كله بالفويسات، على آخر موقف للطالب</small></h4>
    ${pendingNote}
    <div class="deal-status-cards">
      ${groups.map(g => `<button class="deal-status deal-status--${g.cls}" data-deal="${g.key}" ${g.items.length ? '' : 'disabled'}>
        <span>${g.icon} ${g.title}</span><b>${g.items.length}</b><small>${g.hint}</small></button>`).join('')}
    </div>
    ${groups[0].items.length ? `<p class="deal-value-line">💰 قيمة الديلز شبه المقفولة: <b>${committedValue.toLocaleString('en-US')} جنيه</b>
      — الانطلاق ${pkgCount('launch')} · التميز ${pkgCount('excellence')} · المتكاملة ${pkgCount('integrated')}</p>` : ''}
    ${groups.filter(g => g.items.length).map((g, i) => `<details class="deal-group deal-group--${g.cls}" data-group="${g.key}" >
      <summary>${g.icon} ${g.title} <b>(${g.items.length})</b></summary>
      ${g.items.map(renderDealRow).join('')}
    </details>`).join('')}
  </section>`;
}

function renderQcBoard(chats, pending, days) {
  const periodLabel = days === 'month' ? 'الشهر ده' : days === 'yesterday' ? 'امبارح' : days === 1 ? 'النهارده' : days === 2 ? 'أمس واليوم' : `آخر ${days} أيام`;
  const pendingNote = pending > 0
    ? `<div class="qcx-pending">⏳ في ${pending} شات لسه بيتقيّموا دلوقتي — الصفحة هتتحدث لوحدها.</div>` : '';
  if (!chats.length) {
    return `${pendingNote}<div class="qcx-empty">لسه مفيش شاتات متقيّمة ${periodLabel}. التقييم بيحصل تلقائيًا بعد ما الشات يهدى.</div>`;
  }
  const accounts = groupByAccount(chats);
  const scored = chats.filter(isScorable);
  const teamAvg = scored.length ? Math.round(scored.reduce((a, c) => a + c.score, 0) / scored.length) : null;
  const band = scoreBand(teamAvg, teamAvg === null);
  const count = test => chats.filter(test).length;
  const critical = count(isCritical), unanswered = count(hasUnanswered), noNext = count(noNextStep);

  const kpi = (filter, num, label, hint, cls = '') => `<button class="qcx-kpi ${cls}" data-filter="${filter}" title="${escapeAttr(hint)}">
      <span class="qcx-kpi-num">${num}</span><span class="qcx-kpi-label">${label}</span><small>${hint}</small></button>`;
  const kpis = `<div class="qcx-kpis">
    ${kpi('all', chats.length, `شات اتقيّم ${periodLabel}`, 'اضغط لعرض كل الشاتات')}
    ${kpi('scored', teamAvg === null ? '—' : `${teamAvg}<em>/100</em>`, `درجة الالتزام بالـ Playbook · ${band.label}`,
      teamAvg === null ? 'مفيش شاتات فيها كلام كفاية للحكم لسه' : `متوسط درجات ${scored.length} شات فيهم كلام كفاية للحكم`, `qcx-${band.cls}`)}
    ${kpi('critical', critical, 'شات فيه غلطة خطيرة', 'سعر غلط، وعد مش حقيقي، ضغط، إساءة...', critical ? 'qcx-bad' : '')}
    ${kpi('unanswered', unanswered, 'شات فيه سؤال من غير رد', 'الطالب سأل والسيلز مجاوبش صح', unanswered ? 'qcx-warn' : '')}
    ${kpi('nonext', noNext, 'شات خلص من غير خطوة جاية', 'السيلز محددش هيكلم الطالب تاني إمتى', noNext ? 'qcx-warn' : '')}
  </div>`;

  const cards = accounts.map(acc => {
    const b = scoreBand(acc.avg, acc.avg === null);
    const top = Object.entries(acc.problems).sort((x, y) => y[1] - x[1]).slice(0, 3);
    const problemsHtml = top.length
      ? top.map(([code, n]) => `<li><span>${escapeHtml(QC_VIOLATION_TITLES[code] || code)}</span><b>${n}×</b></li>`).join('')
      : '<li class="qcx-none">مفيش مشاكل متكررة 👏</li>';
    const pk = Object.entries(acc.packages).map(([k, n]) => `${PACKAGE_NAMES[k].split(' ')[0]} ${n}`).join(' · ') || 'لم تُعرض باقات';
    return `<article class="qcx-card">
      <header>
        <div><h4>${escapeHtml(acc.name)}</h4><small>${acc.chats.length} شات · ${acc.scoredCount} منهم كفاية للحكم</small></div>
        <div class="qcx-score qcx-${b.cls}"><b>${acc.avg === null ? '—' : acc.avg}</b><small>${b.label}</small></div>
      </header>
      <div class="qcx-card-label">أكتر المشاكل:</div>
      <ul class="qcx-problems">${problemsHtml}</ul>
      <div class="qcx-chips">
        <span class="${acc.wrongPrices ? 'bad' : ''}">💰 أسعار غلط: ${acc.wrongPrices}</span>
        <span class="${acc.unanswered ? 'warn' : ''}">❓ أسئلة من غير رد: ${acc.unanswered}</span>
        <span class="${acc.noNext ? 'warn' : ''}">⏭️ من غير خطوة جاية: ${acc.noNext}</span>
        <span>📦 ${escapeHtml(pk)}</span>
      </div>
      <button class="qcx-open" data-account="${escapeAttr(acc.accountId || acc.name)}">عرض شاتاته (${acc.chats.length})</button>
    </article>`;
  }).join('');

  return `${pendingNote}${kpis}<h3 class="section-title">أداء كل سيلز</h3><div class="qcx-cards">${cards}</div><div class="qcx-chatlist" hidden></div>${renderDealsPanel(chats)}`;
}

function renderChatCard(c) {
  const qc = c.qc || {};
  const insufficient = !isScorable(c);
  const b = scoreBand(c.score, insufficient);
  const problems = (qc.violations || []).map(v => `<div class="qcx-problem">
      <div class="qcx-problem-title">⚠️ ${escapeHtml(QC_VIOLATION_TITLES[v.code] || v.code)}${v.time ? ` <small>${escapeHtml(v.time)}</small>` : ''}</div>
      ${v.quote ? `<div class="qcx-said"><span>${v.quoteFrom === 'customer' ? 'الطالب سأل:' : 'السيلز قال:'}</span> «${escapeHtml(v.quote)}»</div>` : ''}
      ${v.explanation ? `<div class="qcx-why">${escapeHtml(humanizeCodes(v.explanation))}</div>` : ''}
      ${v.betterReply ? `<div class="qcx-better"><span>كان المفروض يقول:</span> «${escapeHtml(v.betterReply)}»</div>` : ''}
    </div>`).join('');
  const questions = (qc.unansweredQuestions || []).map(q => `<li>«${escapeHtml(q.question)}» — ${escapeHtml(UNANSWERED_STATUS[q.status] || q.status)}${q.inPlaybook ? '' : ' <em>(الإجابة مش في الـ Playbook)</em>'}</li>`).join('');
  const next = qc.nextStep && qc.nextStep.defined
    ? `✅ الخطوة الجاية: ${escapeHtml(qc.nextStep.description || '')}${qc.nextStep.due ? ` (${escapeHtml(qc.nextStep.due)})` : ''}`
    : (insufficient ? '' : '❌ الشات خلص من غير خطوة جاية واضحة');
  const pkg = PACKAGE_NAMES[qc.packageDiscussed]
    ? `📦 ${PACKAGE_NAMES[qc.packageDiscussed]}${qc.priceQuoted ? ` — السيلز قال: «${escapeHtml(qc.priceQuoted)}»` : ''}${qc.priceCorrect === false ? ' <b class="qcx-badtext">السعر/الباقة غلط</b>' : ''}` : '';
  return `<details class="qcx-chat qcx-border-${b.cls}">
    <summary>
      <span class="qcx-chat-score qcx-${b.cls}">${insufficient || c.score === null ? '—' : c.score}</span>
      <span class="qcx-chat-name">${escapeHtml(c.customer)}${c.customerPhone && c.customerPhone !== c.customer ? ` <small>${escapeHtml(c.customerPhone)}</small>` : ''}</span>
      <span class="qcx-chat-meta">${(qc.violations || []).length ? `${qc.violations.length} مشكلة` : 'مفيش مشاكل'} · وصل لـ: ${escapeHtml(JOURNEY_STAGE_NAMES[qc.journeyStage] || '—')}</span>
    </summary>
    <div class="qcx-chat-body">
      ${qc.summary ? `<p class="qcx-summary">${escapeHtml(humanizeCodes(qc.summary))}</p>` : ''}
      ${pkg ? `<p>${pkg}</p>` : ''}
      ${problems || (insufficient ? '<p class="qcx-none">الشات قصير ومش كفاية للحكم.</p>' : '<p class="qcx-none">مفيش مخالفات للـ Playbook في الشات ده 👏</p>')}
      ${questions ? `<div class="qcx-card-label">أسئلة الطالب اللي ما اتجاوبتش:</div><ul class="qcx-questions">${questions}</ul>` : ''}
      ${next ? `<p class="qcx-next">${next}</p>` : ''}
      ${(qc.strengths || []).length ? `<p class="qcx-strengths">👍 ${qc.strengths.map(escapeHtml).join(' · ')}</p>` : ''}
    </div>
  </details>`;
}

function bindQcBoard(host, chats) {
  host.querySelectorAll('.deal-status[data-deal]').forEach(btn => btn.addEventListener('click', () => {
    const group = host.querySelector(`.deal-group[data-group="${btn.dataset.deal}"]`);
    if (!group) return;
    host.querySelectorAll('.deal-group').forEach(g => { g.open = g === group; });
    group.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
  const list = host.querySelector('.qcx-chatlist');
  const buttons = () => host.querySelectorAll('.qcx-open, .qcx-kpi');
  const show = (key, title, own, btn) => {
    const wasOpen = !list.hidden && list.dataset.key === key;
    buttons().forEach(b => b.classList.remove('active'));
    if (wasOpen) { list.hidden = true; list.dataset.key = ''; return; }
    btn.classList.add('active');
    list.dataset.key = key;
    list.hidden = false;
    const sorted = [...own].sort((a, b) => (isScorable(a) ? a.score : 101) - (isScorable(b) ? b.score : 101));
    list.innerHTML = `<div class="qcx-list-head"><h4 class="qcx-list-title">${escapeHtml(title)} (${own.length})</h4><button class="qcx-close">إغلاق ✕</button></div>
      ${own.length ? sorted.map(renderChatCard).join('') : '<p class="qcx-empty">مفيش شاتات هنا 👏</p>'}`;
    list.querySelector('.qcx-close').addEventListener('click', () => { list.hidden = true; list.dataset.key = ''; buttons().forEach(b => b.classList.remove('active')); });
    list.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  host.querySelectorAll('.qcx-kpi').forEach(btn => btn.addEventListener('click', () => {
    const f = KPI_FILTERS[btn.dataset.filter];
    show(`kpi:${btn.dataset.filter}`, f.title, chats.filter(f.test), btn);
  }));
  host.querySelectorAll('.qcx-open').forEach(btn => btn.addEventListener('click', () => {
    const key = btn.dataset.account;
    const own = chats.filter(c => (c.accountId || c.accountName) === key);
    show(`acc:${key}`, `شاتات ${own[0]?.accountName || key}`, own, btn);
  }));
}

function currentUserIsBoard() {
  return Boolean(currentUser && currentUser.isBoardMember);
}

async function downloadExport(btn, kind, accountId) {
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'جاري التجهيز...';
  try {
    const res = await fetch(`/api/export/${kind}${accountId ? `?accountId=${encodeURIComponent(accountId)}` : ''}`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
    const blob = await res.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `whatsi-${kind}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  } catch (err) {
    alert('تعذر التصدير: ' + err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

async function startQcBackfill(btn) {
  if (!confirm('هيتم تقييم كل الشاتات القديمة اللي اتسحبت (آخر سنة) في الخلفية. ده بيستهلك من رصيد Gemini (تقريبًا نص سنت لكل شات). تكمل؟')) return;
  const res = await fetch('/api/qc-backfill', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ days: 365 }) });
  const data = await res.json();
  if (!data.success) { alert(data.error || 'تعذر البدء'); return; }
  btn.disabled = true;
  const tick = async () => {
    const st = (await (await fetch('/api/qc-backfill')).json()).state || {};
    btn.textContent = st.running ? `جاري التقييم... اتقيّم ${st.updated || 0} شات` : `خلص: اتقيّم ${st.updated || 0} شات${st.error ? ' (وقف: ' + st.error + ')' : ''}`;
    if (st.running) setTimeout(tick, 5000); else btn.disabled = false;
  };
  tick();
}

const QC_VIOLATION_TITLES = {
  V01: 'بيع قبل الفهم', V02: 'استجواب أو مقاطعة', V03: 'مهاجمة مكاتب أخرى أو السخرية', V04: 'جدال لإثبات خطأ العميل',
  V05: 'وعود غير دقيقة أو مبالغة', V06: 'ضغط للإغلاق', V07: 'إنهاء بدون خطوة تالية', V08: 'متابعة بلا قيمة',
  V09: 'تجاهل صاحب القرار', V10: 'التعامل مع العميل كـ CRM', V11: 'إغراق بالتفاصيل', V12: 'عدم شفافية في الفلوس أو العقد',
  V13: 'عرض نظام ملغي (منحة جزئية/دفع سنوي)', V14: 'تجاهل سؤال صريح', V15: 'أسلوب غير مهني',
  V16: 'خطأ في الباقة أو السعر', V17: 'معلومة خاطئة عن المنحة'
};

const UNANSWERED_STATUS = { no_reply: 'محدش رد', unable: 'السيلز مكنش عارف', wrong: 'إجابة غلط', vague: 'رد عام مش إجابة', answered: 'اتجاوب (مش في الـ Playbook)' };

window.loadUnansweredQuestions = async function loadUnansweredQuestions() {
  const body = document.getElementById('unanswered-body');
  if (!body) return;
  const days = document.getElementById('unanswered-days')?.value || '7';
  const missing = document.getElementById('unanswered-missing')?.checked ? '1' : '0';
  try {
    const res = await fetch(`/api/unanswered-questions?days=${encodeURIComponent(days)}&missing=${missing}`);
    const data = await res.json();
    const list = data.success ? (data.questions || []) : [];
    const countEl = document.getElementById('unanswered-count');
    if (countEl) {
      const notInPlaybook = list.filter(q => !q.inPlaybook).length;
      countEl.textContent = list.length ? `${list.length} سؤال — منهم ${notInPlaybook} إجابته مش موجودة في الـ Playbook` : '';
    }
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="7" class="scores-empty">لا توجد أسئلة بدون إجابة في الفترة دي.</td></tr>';
      return;
    }
    body.innerHTML = list.map(q => `<tr>
      <td>${escapeHtml(q.accountName)}</td>
      <td>${escapeHtml(q.customer)}${q.customerPhone && q.customerPhone !== q.customer ? `<br><small dir="ltr">${escapeHtml(q.customerPhone)}</small>` : ''}${q.askedBy === 'parent' ? '<br><small>(ولي أمر)</small>' : ''}</td>
      <td>${escapeHtml(q.askedTime)}</td>
      <td class="score-improvement"><strong>${escapeHtml(q.question)}</strong>${q.playbookAnswer ? `<br><small>إجابة الـ Playbook: ${escapeHtml(q.playbookAnswer)}</small>` : ''}</td>
      <td>${escapeHtml(UNANSWERED_STATUS[q.status] || q.status)}</td>
      <td class="score-improvement">${escapeHtml(q.salesReply || '—')}</td>
      <td>${q.inPlaybook ? 'موجودة' : '<strong style="color:var(--bad)">مش موجودة</strong>'}</td>
    </tr>`).join('');
  } catch (err) {
    body.innerHTML = `<tr><td colspan="7" class="scores-empty">تعذر تحميل الأسئلة: ${escapeHtml(err.message)}</td></tr>`;
  }
};

// تبويب سرعة الرد: كارت لكل سيلز فيه رقم واحد كبير واضح، توزيع الردود، والطلاب اللي مستنيين رد دلوقتي.
const SPEED_TARGET_SECONDS = 5 * 60;
function speedBand(seconds) {
  if (seconds === null || seconds === undefined) return { cls: 'none', label: 'مفيش ردود كفاية' };
  if (seconds <= 5 * 60) return { cls: 'good', label: 'سريع ✅' };
  if (seconds <= 30 * 60) return { cls: 'mid', label: 'مقبول' };
  return { cls: 'bad', label: 'بطيء ⚠️' };
}
function shortDuration(seconds, lowerBound = false) {
  if (seconds === null || seconds === undefined) return '—';
  const s = Math.round(Number(seconds));
  const pre = lowerBound ? '+' : '';
  if (s < 60) return `${pre}${s} ثانية`;
  const m = Math.round(s / 60);
  if (m < 60) return `${pre}${m} دقيقة`;
  const h = Math.floor(m / 60), rm = m % 60;
  if (h < 24) return `${pre}${h} ساعة${rm ? ` و${rm} د` : ''}`;
  return `${pre}${Math.floor(h / 24)} يوم`;
}

function renderResponseMetrics(metrics, evidenceByAccount = {}) {
  const accountsList = Object.values(metrics.perAccount || {});
  if (!accountsList.length) return null;
  const section = document.createElement('section');
  section.className = 'spd';
  section.dir = 'rtl';

  const card = acc => {
    const all = [acc.firstReply, acc.repeatedReplies].filter(Boolean);
    const count = all.reduce((n, x) => n + (x.count || 0), 0);
    const buckets = [0, 1, 2, 3].map(i => all.reduce((n, x) => n + ((x.buckets || [])[i] || 0), 0));
    const typical = acc.firstReply?.medianSeconds ?? acc.repeatedReplies?.medianSeconds ?? null;
    const band = speedBand(typical);
    const fastPct = count ? Math.round((buckets[0] / count) * 100) : null;
    const labels = ['أقل من 5 دقايق', '5 – 30 دقيقة', '30 – 60 دقيقة', 'أكتر من ساعة'];
    const colors = ['good', 'mid', 'warn', 'bad'];
    const bar = count ? `<div class="spd-bar">${buckets.map((n, i) => n ? `<span class="spd-${colors[i]}" style="flex:${n}" title="${labels[i]}: ${n} رد"></span>` : '').join('')}</div>
      <ul class="spd-legend">${buckets.map((n, i) => `<li><i class="spd-${colors[i]}"></i>${labels[i]}<b>${n}</b></li>`).join('')}</ul>` : '<p class="qcx-none">مفيش ردود في الفترة دي.</p>';
    const pending = acc.pending || [];
    const row = p => `<li class="${p.unseen ? 'unseen' : ''} ${p.seconds > 3600 ? 'late' : ''}">
          <span class="spd-wait">${p.seconds < 60 ? 'جديدة' : shortDuration(p.seconds, p.lowerBound)}</span>
          <span class="spd-who"><b>${escapeHtml(p.customerName || p.customerPhone || 'طالب')}</b>${p.customerName && p.customerPhone ? ` <small dir="ltr">${escapeHtml(p.customerPhone)}</small>` : ''}</span>
          <span class="spd-last">${p.unseen && p.unreadCount > 1 ? `<b class="spd-count">${p.unreadCount} رسايل</b> ` : ''}«${escapeHtml(p.lastMessage || '...')}»</span></li>`;
    const unseenList = pending.filter(p => p.unseen);
    const seenList = pending.filter(p => !p.unseen);
    const unseenTotal = acc.pendingUnseenCount ?? unseenList.length;
    const seenTotal = acc.pendingSeenCount ?? seenList.length;
    const listBlock = (cls, title, hint, items) => `<div class="spd-pending ${cls}">
        <h5>${title} (${items.total}) <small>— ${hint}</small></h5>
        <ul>${items.list.map(row).join('')}</ul></div>`;
    let pendingHtml = '';
    if (unseenTotal) pendingHtml += listBlock('spd-unseen', '📩 رسايل متفتحتش ولا اتردّ عليها', 'الطالب بعت والسيلز معملش سين أصلًا', { total: unseenTotal, list: unseenList });
    if (seenTotal) pendingHtml += listBlock('', '👁️ رسايل اتقرت ومتردش عليها', 'السيلز فتح الشات وشاف الرسالة ومردش', { total: seenTotal, list: seenList });
    if (!pendingHtml) {
      pendingHtml = acc.pendingSalesReplyCount
        ? '<div class="spd-pending">⚠️ أعد تشغيل سيرفر الداشبورد عشان تظهر أسماء الطلاب المستنيين رد.</div>'
        : '<div class="spd-pending spd-ok">✅ مفيش طالب مستني رد</div>';
    }
    const ev = evidenceByAccount[acc.accountId];
    return `<article class="spd-card">
      <header><h4>${escapeHtml(acc.accountName || 'غير معروف')}</h4>${ev ? `<small>${ev.chats} محادثة · ${count} رد في الفترة</small>` : `<small>${count} رد في الفترة</small>`}</header>
      <div class="spd-stats">
        <div class="spd-big spd-${band.cls}"><b>${shortDuration(typical)}</b><span>بيرد عادةً في</span><em>${band.label}</em></div>
        <div class="spd-big"><b>${fastPct === null ? '—' : `${fastPct}%`}</b><span>من الردود في أقل من 5 دقايق</span></div>
        <div class="spd-big ${acc.pendingSalesReplyCount ? 'spd-bad' : 'spd-good'}"><b>${acc.pendingSalesReplyCount || 0}</b><span>طالب مستني رد</span>${acc.pendingUnseenCount !== undefined && acc.pendingSalesReplyCount ? `<em>📩 ${acc.pendingUnseenCount} متفتحتش · 👁️ ${acc.pendingSeenCount} اتقرت ومتردش</em>` : ''}${acc.oldestPendingSeconds ? `<em>أقدمهم من ${shortDuration(acc.oldestPendingSeconds, acc.oldestPendingIsLowerBound)}</em>` : ''}</div>
      </div>
      <div class="spd-dist"><h5>سرعة كل الردود</h5>${bar}</div>
      ${pendingHtml}
    </article>`;
  };

  section.innerHTML = `
    <p class="spd-note">⏱️ الوقت بيتحسب جوه مواعيد الشغل بس — الليل والإجازات مش بيتحسبوا تأخير. الهدف: الرد في أقل من 5 دقايق.</p>
    ${accountsList.sort((a, b) => (b.pendingSalesReplyCount || 0) - (a.pendingSalesReplyCount || 0)).map(card).join('')}`;
  return section;
}

function renderAudioEvidence(items) {
  if (!items.length) return null;
  const section = document.createElement('section');
  section.className = 'report-audio-evidence';
  section.dir = 'rtl';
  // الفويسات المسيئة الأول، وبعدها الباقي بترتيبهم.
  const sorted = [...items].sort((a, b) => Number(Boolean(b.abusive)) - Number(Boolean(a.abusive)));
  const abusiveCount = items.filter(item => item.abusive).length;
  section.innerHTML = `
    <h3>التقرير الشامل للتسجيلات الصوتية (${items.length} تسجيل)</h3>
    ${abusiveCount ? `<p class="audio-abusive-banner">🚨 ${abusiveCount} فويس مسيء — معروضين الأول ومحتاجين مراجعة فورية</p>` : ''}
    ${sorted.map(item => `
      <article class="audio-evidence-card${item.abusive ? ' audio-evidence-card--abusive' : ''}">
        <h4>🎤 رسالة صوتية — ${escapeHtml(item.time || item.timestamp || '')} — ${escapeHtml(item.sender === 'sales' ? item.accountName : item.customerName)}</h4>
        <p class="audio-evidence-classification${item.abusive ? ' audio-evidence-classification--abusive' : ''}">تصنيف المحتوى: ${escapeHtml(item.abuseLabel || 'غير مصنّف')}</p>
        ${item.abuseReason ? `<p class="audio-evidence-reason">${escapeHtml(item.abuseReason)}</p>` : ''}
        <p class="audio-evidence-meta">${item.customerPhone ? `واتساب: ${escapeHtml(item.customerPhone)}` : ''} ${item.durationSec ? `· المدة: ${item.durationSec} ثانية` : ''}</p>
        <div class="audio-actions" data-audio-id="${escapeHtml(item.id || '')}">
          <button type="button" class="audio-btn" onclick="playAudio(this)">▶️ اسمع الفويس</button>
          ${/^تعذر التفريغ/.test(item.tone || '') && !item.transcript ? '<button type="button" class="audio-btn" onclick="retryAudio(this)">🔁 إعادة التفريغ</button>' : ''}
        </div>
        <strong>التفريغ الصوتي:</strong>
        <pre class="audio-transcript-raw${item.abusive ? ' audio-transcript-raw--abusive' : ''}" dir="auto">${escapeHtml(item.transcript || 'لا يوجد تفريغ متاح.')}</pre>
        ${item.tone ? `<p class="audio-evidence-tone">نبرة الصوت: ${escapeHtml(item.tone)}</p>` : ''}
      </article>
    `).join('')}
  `;
  return section;
}

async function loadMonthlyScores() {
  const accountId = reportAccountSelect ? reportAccountSelect.value : '';
  try {
    const res = await fetch(`/api/monthly-scores?accountId=${encodeURIComponent(accountId)}`);
    const data = await res.json();
    if (data.success) {
      renderMonthlyScores(data.scores || []);
    }
  } catch (err) {
    console.error('Failed to load monthly scores:', err);
  }
}

function renderMonthlyScores(scores = []) {
  const body = document.getElementById('monthly-scores-body');
  if (!body) return;

  if (latestEvidenceGate && !['last48h', 'last7days'].includes(latestEvidenceGate.period)) {
    const insufficientAccountIds = new Set(Object.values(latestEvidenceGate.evidenceByAccount)
      .filter(acc => acc.status === 'insufficient').map(acc => acc.accountId));
    scores = scores.filter(row => !(insufficientAccountIds.has(row.account_id) && String(row.score_date).slice(0, 10) === latestEvidenceGate.date));
  }

  if (!scores.length) {
    body.innerHTML = '<tr><td colspan="7" class="scores-empty">لا توجد تقييمات محفوظة لهذا الشهر بعد. استخرج تقرير اليوم لحفظ تقييم.</td></tr>';
    return;
  }

  body.innerHTML = scores.map(row => {
    const rawDate = String(row.score_date).slice(0, 10);
    const dateLabel = rawDate.split('-').reverse().join('/');
    const score = Number(row.overall_score) || 0;
    const scoreClass = score >= 80 ? 'score-high' : score >= 60 ? 'score-medium' : 'score-low';
    return `
      <tr>
        <td>${escapeHtml(dateLabel)}</td>
        <td><b>${escapeHtml(row.account_name || '')}</b></td>
        <td><span class="score-pill ${scoreClass}">${score}/100</span></td>
        <td>${Number(row.lead_count) || 0}</td>
        <td>${Number(row.followup_count) || 0}</td>
        <td>${Number(row.conversation_count) || 0}</td>
        <td class="score-improvement">${escapeHtml(row.improvement || '—')}</td>
      </tr>
    `;
  }).join('');
}

function renderMarkdownTables(text) {
  const lines = String(text || '').split('\n');
  const rendered = [];
  const isPipeRow = line => /^\s*\|.*\|\s*$/.test(line);
  const cellsFrom = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
  const isSeparator = line => isPipeRow(line) && cellsFrom(line).every(cell => /^:?-{3,}:?$/.test(cell));
  const inline = cell => escapeHtml(cell).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  for (let index = 0; index < lines.length;) {
    if (!isPipeRow(lines[index]) || index + 1 >= lines.length || !isSeparator(lines[index + 1])) {
      // كل نص خارج الجداول يُهرَّب: التقرير يقتبس رسائل العملاء وقد تحتوي HTML ضار.
      rendered.push(escapeHtml(lines[index++]));
      continue;
    }
    const headers = cellsFrom(lines[index]);
    index += 2;
    const rows = [];
    while (index < lines.length && isPipeRow(lines[index]) && !isSeparator(lines[index])) {
      rows.push(cellsFrom(lines[index]));
      index++;
    }
    const head = headers.map(cell => `<th scope="col">${inline(cell)}</th>`).join('');
    const body = rows.map(cells => `<tr>${headers.map((_, i) => `<td>${inline(cells[i] || '—')}</td>`).join('')}</tr>`).join('');
    rendered.push(`<div class="report-table-wrap" dir="rtl"><table class="report-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`);
  }
  return rendered.join('\n');
}

// Gemini أحيانًا بيرجّع التقرير كله في سطر واحد → نرجّع فواصل السطور قبل العناوين والنقاط.
function restoreMarkdownBreaks(text) {
  let t = String(text || '');
  // علامة العنوان (###) في نص السطر بدل أوله = النص اتلزق في سطر واحد
  if (/[^\n#\s][ \t]+#{2,6}\s/.test(t)) {
    t = t
      .replace(/\s*(#{2,6}\s)/g, '\n\n$1')
      .replace(/(#{2,6}\s[^\n]{1,60}?)(?=\s+(?:-\s|\d+\.\s|\|))/g, '$1\n')
      .replace(/\s+(-\s)/g, '\n$1')
      .replace(/\s+(\d{1,2}\.\s)/g, '\n$1')
      .replace(/(#{2,6}\s[^:\n#]{1,40}:)\s*/g, '$1\n')
      .replace(/\|\s+\|(?=\s*[^\s|])/g, '|\n|')
      .trim();
  }
  return t.replace(/^#{4,6}\s/gm, '### ');
}

function formatMarkdown(text) {
  if (!text) return '';
  return renderMarkdownTables(restoreMarkdownBreaks(text))
    .replace(/^### (.+)$/gm, '<h3 class="report-h3">$1</h3>')
    .replace(/^## (.+)$/gm, '<h2 class="report-h2">$1</h2>')
    .replace(/^# (.+)$/gm, '<h1 class="report-h1">$1</h1>')
    .replace(/\*\*خطأ كتابي مثبت\*\*/g, '<strong class="report-error-flag">خطأ كتابي مثبت</strong>')
    .replace(/\*\*فرصة لتحسين الأسلوب\*\*/g, '<strong class="report-improvement-flag">فرصة لتحسين الأسلوب</strong>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/^&gt; ?(.+)$/gm, '<blockquote class="report-quote">$1</blockquote>')
    .replace(/^[*-] (.+)$/gm, '<li class="report-bullet">$1</li>')
    .replace(/^(\d+)\. (.+)$/gm, '<li class="numbered"><span class="num">$1.</span> $2</li>')
    .replace(/^---+$/gm, '<hr class="report-divider">')
    .replace(/\n\n/g, '</p><p class="report-para">')
    .replace(/(?:<li class="numbered">.*<\/li>\n?)+/g, match => `<ol class="report-ordered-list">${match}</ol>`)
    .replace(/(?:<li class="report-bullet">.*<\/li>\n?)+/g, match => `<ul class="report-list">${match}</ul>`);
}

function formatDuration(seconds, isLowerBound = false) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) return '—';
  const prefix = isLowerBound ? '≥ ' : '';
  const total = Math.round(Number(seconds));
  if (total < 60) return `${prefix}${total} ثانية`;
  const minutes = Math.floor(total / 60);
  const remainingSeconds = total % 60;
  if (minutes < 60) return `${prefix}${minutes} دقيقة · ${remainingSeconds} ث`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) return `${prefix}${hours} س · ${remainingMinutes} د`;
  const days = Math.floor(hours / 24);
  return `${prefix}${days} يوم`;
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return String(str || '').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function showReportError(msg) {
  const el = document.getElementById('report-error');
  if (el) {
    el.classList.remove('hidden');
    const msgEl = document.getElementById('error-message');
    if (msgEl) msgEl.textContent = msg;
  }
}

// ===== Actions =====
window.copyReport = function() {
  if (!reportData || !reportData.report) return;
  navigator.clipboard.writeText(reportData.report).then(() => {
    showToast('تم نسخ التقرير إلى الحافظة بنجاح', 'success');
  });
};

window.printReport = function() {
  if (!reportData) {
    showToast('يرجى استخراج التقرير أولاً للطباعة', 'error');
    return;
  }
  window.print();
};

window.exportCsvLeads = function() {
  if (!reportData) {
    showToast('يرجى استخراج التقرير أولاً للتصدير', 'error');
    return;
  }
  const date = reportData.date || new Date().toISOString().slice(0, 10);
  const scores = reportData.scores || [];
  const stats = reportData.currentStats || {};

  let csvContent = '\uFEFF';
  csvContent += 'الحساب,إجمالي الرسائل,رسائل السيلز,رسائل العملاء,المحادثات,التقييم,أهم فرصة تطوير\n';

  for (const score of scores) {
    const accStats = (stats.perAccount && stats.perAccount[score.accountId]) || {};
    const totalMsgs = accStats.totalMessages || 0;
    const salesMsgs = accStats.salesMessages || 0;
    const custMsgs = accStats.customerMessages || 0;
    const chatsCount = accStats.chats || 0;
    const overall = score.overallScore ?? '—';
    const improvement = (score.improvement || '—').replace(/[\r\n",]+/g, ' ');
    csvContent += `"${score.accountName || ''}",${totalMsgs},${salesMsgs},${custMsgs},${chatsCount},"${overall}","${improvement}"\n`;
  }

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', `whatsi_sales_report_${date}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  showToast('تم تصدير ملف Excel بنجاح', 'success');
};

// ===== Modals =====
window.openWorkSchedulesModal = function() {
  const modalEl = document.getElementById('schedules-modal');
  const container = document.getElementById('schedules-accounts-list');
  if (!modalEl || !container) return;

  container.innerHTML = '';
  if (!accounts || accounts.length === 0) {
    container.innerHTML = '<p style="text-align:center; padding: 20px;">لا توجد حسابات مبيعات مسجلة حالياً.</p>';
  } else {
    for (const acc of accounts) {
      const schedule = acc.schedule || { enabled: true, start: '10:00', end: '18:00', workDays: [6, 0, 1, 2, 3, 4] };
      const card = document.createElement('div');
      card.className = 'schedule-account-card';
      const initial = (acc.name || '').charAt(0).toUpperCase() || 'ح';

      const daysText = Array.isArray(schedule.workDays) && schedule.workDays.length > 0
        ? schedule.workDays.map(d => dayNamesArabic[d] || d).join('، ')
        : 'طوال الأسبوع';

      const hoursText = schedule.enabled !== false
        ? `من ${schedule.start || '10:00'} إلى ${schedule.end || '18:00'}`
        : 'غير محدد (متاح دائماً)';

      card.innerHTML = `
        <div class="schedule-card-info">
          <div class="schedule-card-avatar">${initial}</div>
          <div class="schedule-card-details">
            <span class="schedule-card-name">${escapeHtml(acc.name || 'موظف')}</span>
            <span class="schedule-card-hours">⏰ ${hoursText}</span>
            <span class="schedule-card-days">📅 أيام العمل: ${daysText}</span>
          </div>
        </div>
        <button class="schedule-card-btn" onclick="closeWorkSchedulesModal(); openEditAccountModal('${acc.id}')">✏️ تعديل المواعيد</button>
      `;
      container.appendChild(card);
    }
  }

  modalEl.classList.remove('hidden');
};

window.closeWorkSchedulesModal = function() {
  const modalEl = document.getElementById('schedules-modal');
  if (modalEl) modalEl.classList.add('hidden');
};

window.openAddAccountModal = function() {
  closeWorkSchedulesModal();
  editingAccountId = null;
  document.getElementById('modal-title').textContent = 'إضافة ممثل مبيعات / خط جديد';
  document.getElementById('account-name-input').value = '';
  setScheduleToModal(null);
  document.getElementById('name-modal').classList.remove('hidden');
};

window.openEditAccountModal = function(id) {
  const acc = accounts.find(a => a.id === id);
  if (!acc) return;
  editingAccountId = id;
  document.getElementById('modal-title').textContent = `تعديل مواعيد: ${acc.name}`;
  document.getElementById('account-name-input').value = acc.name;
  setScheduleToModal(acc.schedule);
  document.getElementById('name-modal').classList.remove('hidden');
};

window.closeModal = function() {
  document.getElementById('name-modal').classList.add('hidden');
};

window.toggleScheduleInputs = function() {
  const enabled = document.getElementById('account-schedule-enabled').checked;
  const area = document.getElementById('schedule-inputs-area');
  if (area) area.classList.toggle('disabled', !enabled);
};

function setScheduleToModal(schedule = null) {
  const s = schedule || { enabled: true, start: '10:00', end: '18:00', workDays: [6, 0, 1, 2, 3, 4] };
  document.getElementById('account-schedule-enabled').checked = s.enabled !== false;
  document.getElementById('account-work-start').value = s.start || '10:00';
  document.getElementById('account-work-end').value = s.end || '18:00';
  const workDays = Array.isArray(s.workDays) ? s.workDays.map(Number) : [6, 0, 1, 2, 3, 4];
  document.querySelectorAll('input[name="work-day-check"]').forEach(cb => {
    cb.checked = workDays.includes(Number(cb.value));
  });
  window.toggleScheduleInputs();
}

function getScheduleFromModal() {
  const enabled = document.getElementById('account-schedule-enabled').checked;
  const start = document.getElementById('account-work-start').value || '10:00';
  const end = document.getElementById('account-work-end').value || '18:00';
  const checks = document.querySelectorAll('input[name="work-day-check"]:checked');
  const workDays = Array.from(checks).map(cb => Number(cb.value));
  return { enabled, start, end, workDays };
}

window.saveAccountFromModal = async function() {
  const name = document.getElementById('account-name-input').value.trim();
  if (!name) {
    showToast('يرجى كتابة اسم الموظف / الخط', 'error');
    return;
  }

  const schedule = getScheduleFromModal();

  if (editingAccountId) {
    const acc = accounts.find(a => a.id === editingAccountId);
    if (acc) {
      acc.name = name;
      acc.schedule = schedule;
    }
  } else {
    accounts.push({
      id: `acc-${Date.now()}`,
      name,
      schedule
    });
  }

  try {
    const res = await fetch('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accounts })
    });
    const data = await res.json();
    if (data.success) {
      showToast('تم حفظ التعديلات بنجاح', 'success');
      closeModal();
      populateAccountDropdowns();
    } else {
      showToast('فشل حفظ الحسابات: ' + (data.error || ''), 'error');
    }
  } catch (err) {
    showToast('خطأ في الاتصال: ' + err.message, 'error');
  }
};

window.openSettingsModal = async function() {
  const modal = document.getElementById('settings-modal');
  const textarea = document.getElementById('excluded-phones-input');
  try {
    const res = await fetch('/api/settings');
    const data = await res.json();
    const phones = (data.success && data.settings && Array.isArray(data.settings.excludedPhones))
      ? data.settings.excludedPhones
      : [];
    textarea.value = phones.join('\n');
  } catch (err) {
    textarea.value = '';
  }
  modal.classList.remove('hidden');
};

window.closeSettingsModal = function() {
  document.getElementById('settings-modal').classList.add('hidden');
};

window.saveInternalSettings = async function() {
  const textarea = document.getElementById('excluded-phones-input');
  const raw = textarea.value.split(/[\n,;]+/).map(p => p.trim()).filter(Boolean);
  try {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ excludedPhones: raw })
    });
    const data = await res.json();
    if (data.success) {
      showToast(`اتحفظ: ${raw.length} رقم مستبعد. شاتاتهم مش هتظهر في أي تقرير.`, 'success');
      closeSettingsModal();
      if (typeof refreshLiveData === 'function') refreshLiveData();
    } else {
      showToast('فشل حفظ الإعدادات: ' + (data.error || ''), 'error');
    }
  } catch (err) {
    showToast('خطأ: ' + err.message, 'error');
  }
};

window.testGeminiConnection = async function() {
  showToast('جاري فحص اتصال Gemini AI...', 'info');
  try {
    const res = await fetch('/api/test-gemini');
    const data = await res.json();
    if (data.success) {
      showToast(`✅ الاتصال ناجح: ${data.message || 'النموذج جاهز'}`, 'success');
    } else {
      showToast(`❌ فشل الاتصال: ${data.error || 'خطأ'}`, 'error');
    }
  } catch (err) {
    showToast(`❌ خطأ: ${err.message}`, 'error');
  }
};

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;

  container.appendChild(toast);
  setTimeout(() => toast.classList.add('show'), 10);
  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

// ===== Server-Sent Events (SSE) Realtime Stream =====
let sseWasConnected = false;

async function connectSSE() {
  const statusLabel = document.getElementById('sse-status-label');

  if (sseConnection) {
    sseConnection.close();
  }

  const token = localStorage.getItem('whatsi_auth_token') || '';
  if (!token) return;

  // تذكرة قصيرة لمرة واحدة بدل التوكن نفسه في الرابط (عشان التوكن ميتسجلش في logs السيرفر)
  let ticket = '';
  try {
    const res = await fetch('/api/live-stream/ticket', { method: 'POST' });
    const data = await res.json();
    ticket = data.ticket || '';
  } catch (_) {}
  if (!ticket) { setTimeout(connectSSE, 30000); return; }

  sseConnection = new EventSource(`/api/live-stream?ticket=${encodeURIComponent(ticket)}`);

  sseConnection.onopen = () => {
    if (statusLabel) statusLabel.textContent = 'متصل';
    if (sseWasConnected) {
      console.log('[SSE] Reconnected – resyncing stats...');
      refreshLiveData();
      loadMonthlyScores();
    }
    sseWasConnected = true;
  };

  sseConnection.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data);
      if (data.type === 'new_events') {
        refreshLiveData();
      } else if (data.type === 'manager_alert' && data.alert) {
        onManagerAlert(data.alert);
      }
    } catch (e) {
      console.error('SSE JSON error:', e);
    }
  };

  sseConnection.onerror = () => {
    if (statusLabel) statusLabel.textContent = 'بيعيد الاتصال...';
    // التذكرة بتتستخدم مرة واحدة، فلازم نطلب واحدة جديدة بدل إعادة الاتصال التلقائية
    const current = sseConnection;
    current.close();
    setTimeout(() => { if (sseConnection === current) connectSSE(); }, 5000);
  };
}

// ===== Periodic Sync Fallback =====
function startPeriodicSync() {
  setInterval(async () => {
    try {
      if (!sseConnection || sseConnection.readyState === EventSource.CLOSED) {
        console.log('[PeriodicSync] SSE is closed, refreshing stats...');
        await refreshLiveData();
      }
    } catch (e) {
      console.warn('[PeriodicSync] error:', e);
    }
  }, 90_000);
}

// ===== Entry Point =====
checkAuthAndInit();


// ─── المواعيد: أول وآخر رسالة في اليوم مقابل ساعات العمل ─────────────────────
async function loadAttendance(host, period, accountId) {
  try {
    const res = await fetch(`/api/manager-report?period=${encodeURIComponent(period || 'today')}${accountId ? `&accountId=${encodeURIComponent(accountId)}` : ''}`);
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'تعذر التحميل');
    host.innerHTML = renderAttendance(data);
  } catch (err) {
    host.innerHTML = `<p class="qcx-empty">تعذر حساب المواعيد: ${escapeHtml(err.message)}</p>`;
  }
}

const EXTRA_TAG_KINDS = new Set(['bonus', 'overtime', 'outside']);
// وسوم الشيفت بس (من غير بونص/أوفر تايم)
function shiftTags(d) {
  const list = (d.tags || []).filter(x => !EXTRA_TAG_KINDS.has(x.kind));
  if (list.length) return list;
  return [{ cls: 'dim', text: d.isWorkDay ? '—' : `إجازة (${d.weekday})` }];
}
function renderAttendance(data) {
  const reps = (data.reps || []).filter(r => r.totals.salesMsgs || r.totals.customerMsgs);
  if (!reps.length) return '<p class="qcx-empty">مفيش رسايل في الفترة دي.</p>';
  const dur = m => !m ? '—' : m < 60 ? `${m} د` : `${Math.floor(m / 60)} س${m % 60 ? ` ${m % 60} د` : ''}`;
  const daysAr = n => n === 1 ? 'يوم واحد' : n === 2 ? 'يومين' : n <= 10 ? `${n} أيام` : `${n} يوم`;
  const policy = data.policy || { start: '10:00 ص', end: '6:00 م', offDay: 'الجمعة', graceMin: 15, idleGapMin: 30 };
  return `<p class="att-note">مواعيد كل سيلز زي ما اتحددت في "مواعيد وساعات العمل"، ولو مش متحددة: من ${escapeHtml(policy.start)} لـ ${escapeHtml(policy.end)} و${escapeHtml(policy.offDay)} إجازة. كله بتوقيت القاهرة (اليوم بيبدأ 12 ص).
    <b class="att-c-bonus">بونص</b> = وقت الشغل الفعلي قبل بداية الشيفت · <b class="att-c-ot">أوفر تايم</b> = وقت الشغل الفعلي بعد نهاية الشيفت أو بالليل أو يوم الإجازة (الرسايل اللي بينها أقل من 15 د تتحسب شغل متصل) ·
    <b class="att-c-bad">خصم</b> = تأخير أكتر من ${policy.graceMin} د، أو تكاسل (${policy.idleGapMin} د أو أكتر جوه الشيفت مبعتش فيها ولا رسالة وفي طالب مستني رد)، أو غياب.</p>` + reps.map(rep => {
    const t = rep.totals;
    const sc = rep.schedule || { startLabel: policy.start, endLabel: policy.end, startShort: '10', endShort: '6', offDays: [policy.offDay] };
    const rows = rep.days.map(d => `<tr class="${!d.isWorkDay && !d.salesMsgs ? 'att-dim' : ''}">
        <td><b>${escapeHtml(d.weekday)}</b><br><small>${escapeHtml(d.date.split('-').reverse().join('/'))}</small></td>
        <td>${d.shiftFirstLabel ?? d.firstLabel}</td><td>${d.shiftLastLabel ?? d.lastLabel}</td>
        <td><div class="att-tags">${shiftTags(d).map(x => `<span class="att-pill att-pill-${x.cls}">${escapeHtml(x.text)}</span>`).join('')}</div></td>
        <td><div class="att-hours">${(d.hours || []).map(h => `<i class="att-h att-h-${h.cls}" title="الساعة ${escapeHtml(h.label)}: ${h.cls === 'active' ? `فيها ${h.sales} رسالة (ولو رسالة واحدة الساعة بتتلون)` : h.cls === 'neglect' ? `مفيش رد و${h.waitingMin} د انتظار` : h.cls === 'quiet' ? 'هادي' : h.cls === 'off' ? 'إجازة' : 'لسه'}">${h.hour % 12 || 12}</i>`).join('')}</div>
          ${d.isWorkDay && d.shiftHours ? `<small class="att-range">${splitLine(d.shiftSplit, dur)}</small>` : ''}</td>
        <td>${d.shiftChats || '—'}</td><td>${d.medianReplyMin === null ? '—' : d.medianReplyMin < 1 ? 'أقل من دقيقة' : dur(d.medianReplyMin)}</td>
      </tr>`).join('');
    return `<div class="att-card">
      <div class="att-head">
        <div><h4>${escapeHtml(rep.accountName)}</h4><small>${rep.trackedFrom && data.days && rep.trackedFrom > data.days[0] ? `المراقبة بدأت ${escapeHtml(rep.trackedFrom.split('-').reverse().join('/'))} · ` : ''}اشتغل ${t.daysWorked} من ${t.workDays} يوم عمل</small></div>
      </div>
      <h5 class="att-section">🏢 الشغل جوه الشيفت (من ${escapeHtml(sc.startLabel)} لـ ${escapeHtml(sc.endLabel)} · ${escapeHtml((sc.offDays || []).join('، ') || 'مفيش')} إجازة)</h5>
      <div class="att-kpis att-kpis-row">
          <span>متوسط أول رسالة في الشيفت <b>${t.avgShiftFirst || '—'}</b></span>
          <span>متوسط آخر رسالة في الشيفت <b>${t.avgShiftLast || '—'}</b></span>
          <span>شغل فعلي جوه الشيفت <b>${dur(t.shiftWorkMin)}</b></span>
          <span class="${t.lateDays ? 'bad' : ''}">تأخير <b>${t.lateDays ? `${dur(t.lateMin)}</b> <small>في ${daysAr(t.lateDays)}</small>` : '—</b>'}</span>
          <span class="${t.slackDays ? 'bad' : ''}">تكاسل <b>${t.slackDays ? `${dur(t.slackMin)}</b> <small>في ${daysAr(t.slackDays)}</small>` : '—</b>'}</span>
          <span class="${t.absentDays ? 'bad' : ''}">غياب <b>${t.absentDays || '—'}</b></span>
          ${t.offlineDays ? `<span class="warn">البرنامج كان مقفول <b>${daysAr(t.offlineDays)}</b> <small>مش محسوب غياب</small></span>` : ''}
          <span>ساكت من غير تكاسل <b>${dur((t.shiftSplit || {}).quietMin)}</b></span>
      </div>
      <table class="att-table"><thead><tr><th>اليوم</th><th>أول رسالة في الشيفت</th><th>آخر رسالة في الشيفت</th><th>الحالة</th><th>ساعات العمل (من ${escapeHtml(sc.startLabel)} لـ ${escapeHtml(sc.endLabel)})</th><th>شاتات في الشيفت</th><th>سرعة الرد</th></tr></thead><tbody>${rows}</tbody></table>
      <small class="att-note">المربعات بتتلون أخضر لو الساعة فيها ولو رسالة واحدة، فالساعة ممكن تكون خضرا وفيها تكاسل. الوقت الحقيقي بالدقايق في الجدول اللي تحت.</small>
      ${shiftTimelineHtml(rep, dur, escapeHtml)}
      <h5 class="att-section att-section-ot">⏰ البونص والأوفر تايم (الشغل برة مواعيد العمل)</h5>
      <div class="att-kpis att-kpis-row">
          <span class="${t.bonusDays ? 'bonus' : ''}">بونص: اشتغل قبل ${escapeHtml(sc.startShort)} <b>${t.bonusDays ? `${dur(t.bonusMin)}</b> <small>في ${daysAr(t.bonusDays)}</small>` : '—</b>'}</span>
          <span class="${t.overtimeDays ? 'ot' : ''}">أوفر تايم: اشتغل بعد ${escapeHtml(sc.endShort)} أو بالليل أو يوم الإجازة <b>${t.overtimeDays ? `${dur(t.overtimeMin)}</b> <small>في ${daysAr(t.overtimeDays)}</small>` : '—</b>'}</span>
          <span>إجمالي الشغل الفعلي برة المواعيد <b>${dur(t.outsideWorkMin)}</b> <small>${t.outsideMsgs || 0} رسالة</small></span>
          <span class="${t.outsideChats ? 'ot' : ''}">شاتات برة المواعيد <b>${t.outsideChats || '—'}</b></span>
      </div>
      ${outsideDetailHtml(rep, dur, escapeHtml, 'att') || '<p class="qcx-empty">مشتغلش برة مواعيد العمل في الفترة دي.</p>'}
    </div>`;
  }).join('');
}

// ─── تقرير PDF لمدير المبيعات ────────────────────────────────────────────────
window.openManagerPdf = function openManagerPdf() {
  const accountId = document.getElementById('report-account')?.value || '';
  const url = `/manager-report.html?period=${encodeURIComponent(currentPeriod || 'today')}${accountId ? `&accountId=${encodeURIComponent(accountId)}` : ''}`;
  window.open(url, '_blank');
};


// تفاصيل كل مرة اشتغل فيها برة مواعيد العمل: الساعة بالظبط، المدة الفعلية، عدد الرسايل والطلاب
function outsideDetailHtml(rep, dur, esc, prefix) {
  const extra = 5;
  const rows = [];
  for (const d of rep.days || []) {
    const list = d.outsideSessions || [];
    if (!list.length) continue;
    const totals = {};
    for (const x of list) { const k = x.kind === 'offday' ? 'after' : x.kind; totals[k] = (totals[k] || 0) + x.minutes; }
    list.forEach((x, i) => {
      const k = x.kind === 'offday' ? 'after' : x.kind;
      const counted = totals[k] >= extra;
      const what = x.kind === 'before' ? 'بونص' : 'أوفر تايم';
      rows.push(`<tr class="${i === 0 ? 'att-day-start' : ''}">
        ${i === 0 ? `<td rowspan="${list.length}"><b>${esc(d.weekday)}</b><br><small>${esc(d.date.split('-').reverse().join('/'))}</small></td>` : ''}
        <td>${esc(x.kindLabel)}</td>
        <td class="num">${x.fromLabel === x.toLabel ? esc(x.fromLabel) : `من ${esc(x.fromLabel)} لـ ${esc(x.toLabel)}`}</td>
        <td class="num"><b>${dur(x.minutes)}</b></td>
        <td class="num">${x.msgs}</td>
        <td class="num">${x.students || '—'}</td>
        <td class="${counted ? `${prefix}-c-${x.kind === 'before' ? 'bonus' : 'ot'}` : `${prefix}-c-zero`}">${counted ? `محسوب ${what}` : `مش محسوب (أقل من ${extra} د)`}</td>
      </tr>`);
    });
  }
  if (!rows.length) return '';
  const t = rep.totals || {};
  return `<details class="${prefix}-outside" open>
    <summary>كل مرة اشتغل فيها برة المواعيد بالتفصيل</summary>
    <table class="${prefix === 'att' ? 'att-table' : ''}"><thead><tr><th>اليوم</th><th>إمتى</th><th>الوقت بالظبط</th><th>المدة الفعلية</th><th>رسايل السيلز</th><th>طلاب</th><th>الحساب</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table>
    <small>المدة = من أول رسالة لآخر رسالة في المرة دي + دقيقة. الرد الواحد = دقيقة واحدة. الرسايل اللي بينها 15 دقيقة أو أقل تتحسب مرة واحدة متصلة.</small>
  </details>`;
}


// الشيفت دقيقة بدقيقة: كان شغال من كذا لكذا، وساكت/متكاسل من كذا لكذا
const TIMELINE_TYPES = {
  work: { label: 'شغال', cls: 'work' },
  slack: { label: 'تكاسل: ساكت وفي طلاب مستنيين رد', cls: 'slack' },
  quiet: { label: 'ساكت بس مش تكاسل (مفيش طالب مستني نص ساعة)', cls: 'quiet' },
  before: { label: 'قبل أول رسالة في الشيفت', cls: 'before' },
  after: { label: 'بعد آخر رسالة في الشيفت', cls: 'before' },
  none: { label: 'مبعتش ولا رسالة', cls: 'before' }
};
function splitLine(sp, dur) {
  if (!sp || !sp.totalMin) return '';
  const parts = [`<b class="tl-c-work">شغل فعلي ${dur(sp.workMin)}</b>`];
  if (sp.slackMin) parts.push(`<b class="tl-c-slack">تكاسل ${dur(sp.slackMin)}</b>`);
  if (sp.quietMin) parts.push(`ساكت ${dur(sp.quietMin)}`);
  if (sp.beforeMin) parts.push(`قبل أول رسالة ${dur(sp.beforeMin)}`);
  if (sp.afterMin) parts.push(`بعد آخر رسالة ${dur(sp.afterMin)}`);
  return `${parts.join(' · ')} <span class="tl-total">= ${dur(sp.totalMin)}</span>`;
}
function shiftTimelineHtml(rep, dur, esc) {
  const rows = [];
  for (const d of rep.days || []) {
    const list = (d.shiftTimeline || []);
    if (!list.some(x => x.type === 'work' || x.type === 'slack')) continue;
    list.forEach((x, i) => {
      const t = TIMELINE_TYPES[x.type] || TIMELINE_TYPES.quiet;
      rows.push(`<tr class="tl-row tl-${t.cls}${i === 0 ? ' att-day-start' : ''}">
        ${i === 0 ? `<td rowspan="${list.length}"><b>${esc(d.weekday)}</b><br><small>${esc(d.date.split('-').reverse().join('/'))}</small><br><small>${splitLine(d.shiftSplit, dur)}</small></td>` : ''}
        <td class="num">${x.fromLabel === x.toLabel ? `الساعة ${esc(x.fromLabel)}` : `من ${esc(x.fromLabel)} لـ ${esc(x.toLabel)}`}</td>
        <td class="num"><b>${dur(x.minutes)}</b></td>
        <td>${esc(t.label)}</td>
        <td class="num">${x.type === 'work' ? x.msgs : '—'}</td>
        <td class="num">${x.type === 'work' ? (x.students || '—') : '—'}</td>
      </tr>`);
    });
  }
  if (!rows.length) return '';
  return `<details class="att-outside att-timeline" open>
    <summary>الشيفت دقيقة بدقيقة: كان شغال إمتى ومتكاسل إمتى</summary>
    <table class="att-table"><thead><tr><th>اليوم</th><th>الوقت بالظبط</th><th>المدة</th><th>كان بيعمل إيه</th><th>رسايل السيلز</th><th>طلاب</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table>
    <small>شغال = رسايل ورا بعض بينها 15 دقيقة أو أقل (المدة من أول رسالة لآخر رسالة + دقيقة). تكاسل = 30 دقيقة أو أكتر من غير ولا رسالة وفي طالب مستني رد. ساكت = مفيش رسايل بس مفيش طالب مستني نص ساعة. مجموع الفترات = مدة الشيفت.</small>
  </details>`;
}


// ─── تشغيل الفويس وإعادة تفريغه ───────────────────────────────────────────────
window.playAudio = async function playAudio(btn) {
  const box = btn.closest('.audio-actions');
  const id = box && box.dataset.audioId;
  if (!id) return;
  btn.disabled = true;
  btn.textContent = '⏳ بيحمل...';
  try {
    const res = await fetch(`/api/audio/${encodeURIComponent(id)}/file`);
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'الفويس مش متاح');
    const url = URL.createObjectURL(await res.blob());
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.src = url;
    audio.className = 'audio-player';
    btn.replaceWith(audio);
    audio.play().catch(() => {});
  } catch (err) {
    btn.disabled = false;
    btn.textContent = '▶️ اسمع الفويس';
    showToast(err.message, 'error');
  }
};
window.retryAudio = async function retryAudio(btn) {
  const id = btn.closest('.audio-actions')?.dataset.audioId;
  if (!id) return;
  btn.disabled = true;
  try {
    const res = await fetch('/api/audio/retry', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ audioIds: [id] }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'تعذر');
    btn.textContent = data.count ? '✅ اتحط في الطابور، هيتفرغ في خلال دقايق' : 'الفويس ده مش محتاج إعادة';
  } catch (err) {
    btn.disabled = false;
    showToast(err.message, 'error');
  }
};

// ─── تنبيه لو واتساب سيلز فصل أو البرنامج وقع ─────────────────────────────────
async function refreshCaptureStatus() {
  const box = document.getElementById('capture-alert');
  if (!box) return;
  try {
    const res = await fetch('/api/capture-status');
    const data = await res.json();
    const down = (data.accounts || []).filter(a => a.alert);
    if (!down.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
    box.innerHTML = `⚠️ ${down.map(a => `واتساب <b>${escapeHtml(a.accountName)}</b> مش متصل${a.minutesAgo !== null ? ` من ${a.minutesAgo} دقيقة` : ' (مفيش تسجيل اتصال لسه)'}`).join(' · ')}. الرسايل مش بتتلقط دلوقتي؛ افتح البرنامج على السيرفر وتأكد إن واتساب شغال. اللي فات هيتسحب لوحده لما يرجع.`;
    box.classList.remove('hidden');
  } catch (_) {}
}
function startCaptureStatus() {
  refreshCaptureStatus();
  setInterval(refreshCaptureStatus, 120000);
}

// ─── شاشة التكلفة ─────────────────────────────────────────────────────────────
const COST_TYPE_LABELS = { chat_qc: 'تقييم الشاتات', audio_transcription: 'تفريغ الفويسات', daily_report: 'التقرير اليومي القديم (اتلغى)', connection_test: 'فحص الاتصال' };
window.openCostSettings = async function openCostSettings() {
  const modal = document.getElementById('cost-modal');
  const body = document.getElementById('cost-modal-body');
  modal.classList.remove('hidden');
  body.textContent = 'جاري التحميل...';
  try {
    const res = await fetch('/api/gemini-cost?days=30');
    const d = await res.json();
    if (!d.success) throw new Error(d.error || 'تعذر التحميل');
    const usd = v => `$${(Number(v) || 0).toFixed(2)}`;
    body.innerHTML = `
      <p class="modal-intro">الإجمالي: <b>${usd(d.totalCost)}</b> في ${d.totalCalls} طلب. الأسعار تقديرية من عدد التوكنز.</p>
      <table class="att-table"><thead><tr><th>نوع الشغل</th><th>طلبات</th><th>فشل</th><th>التكلفة</th></tr></thead><tbody>
        ${d.byType.map(r => `<tr><td>${escapeHtml(COST_TYPE_LABELS[r.call_type] || r.call_type)}</td><td>${r.calls}</td><td>${r.failed || '—'}</td><td><b>${usd(r.cost)}</b></td></tr>`).join('')}
      </tbody></table>
      <div id="qc-feedback-box"><p class="clk-note">بيحمّل دقة التقييم...</p></div>
      <h4>كل يوم</h4>
      <table class="att-table"><thead><tr><th>اليوم</th><th>طلبات</th><th>التكلفة</th></tr></thead><tbody>
        ${d.byDay.map(r => `<tr><td>${escapeHtml(r.day.split('-').reverse().join('/'))}</td><td>${r.calls}</td><td>${usd(r.cost)}</td></tr>`).join('')}
      </tbody></table>
      <h4>حسب الموديل</h4>
      <table class="att-table"><thead><tr><th>الموديل</th><th>طلبات</th><th>التكلفة</th></tr></thead><tbody>
        ${d.byModel.map(r => `<tr><td dir="ltr">${escapeHtml(r.model)}</td><td>${r.calls}</td><td>${usd(r.cost)}</td></tr>`).join('')}
      </tbody></table>`;
    loadQcFeedback();
  } catch (err) {
    body.textContent = err.message;
  }
};


// ─── "التقييم ده غلط" ───────────────────────────────────────────────────────────
window.disputeQc = async function disputeQc(btn) {
  const note = window.prompt('إيه اللي غلط في التقييم ده؟ (مثلًا: السيلز رد على السؤال في فويس، أو السعر اللي قاله صح)\nالملاحظة دي هتتبعت مع إعادة التقييم.', '');
  if (note === null) return;
  btn.disabled = true;
  try {
    const res = await fetch('/api/qc-dispute', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId: btn.dataset.chat, accountId: btn.dataset.acc, note }) });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'تعذر');
    btn.outerHTML = '<span class="clk-disputed">⏳ اتسجل. الشات بيتقيّم تاني دلوقتي بملاحظتك، ومش داخل في المتوسط لحد ما يخلص (دقيقة تقريبًا).</span>';
  } catch (err) {
    btn.disabled = false;
    showToast(err.message, 'error');
  }
};

async function loadQcFeedback() {
  const box = document.getElementById('qc-feedback-box');
  if (!box) return;
  try {
    const res = await fetch('/api/qc-feedback?days=30');
    const d = await res.json();
    if (!d.success) throw new Error(d.error || '');
    const pct = d.evaluated ? (Math.floor(((d.evaluated - d.disputed) / d.evaluated) * 1000) / 10).toLocaleString('ar-EG') : null;
    box.innerHTML = `<h4>دقة التقييم</h4>
      <p class="modal-intro">${d.disputed ? `المديرين علّموا على <b>${d.disputed}</b> تقييم إنه غلط من ${d.evaluated} شات اتقيّم${pct !== null ? ` (يعني ${pct}% محدش اعترض عليهم)` : ''}${d.avg_change !== null && d.avg_change !== undefined ? ` · الدرجة اتغيرت في المتوسط ${d.avg_change} درجة بعد إعادة التقييم` : ''}${d.pending ? ` · ${d.pending} لسه بيتقيّموا` : ''}.` : `محدش علّم على أي تقييم إنه غلط من ${d.evaluated} شات اتقيّم.`}</p>
      ${d.recent && d.recent.length ? `<table class="att-table"><thead><tr><th>السيلز</th><th>مين اعترض</th><th>الملاحظة</th><th>الدرجة قبل ← بعد</th></tr></thead><tbody>
        ${d.recent.map(r => `<tr><td>${escapeHtml(r.account_name || r.account_id)}</td><td>${escapeHtml(r.user_name || '')}</td><td>${escapeHtml(r.note || '—')}</td><td>${r.old_score ?? '—'} ← ${r.resolved_at ? (r.new_score ?? '—') : '⏳'}</td></tr>`).join('')}
      </tbody></table>` : ''}`;
  } catch (_) {
    box.innerHTML = '';
  }
}

// ─── تنبيهات المدير الفورية ─────────────────────────────────────────────────────
let managerAlerts = [];
const ALERT_SEEN_KEY = 'whatsi_alerts_seen_id';
function alertTime(ts) {
  try { return new Intl.DateTimeFormat('ar-EG', { timeZone: 'Africa/Cairo', day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ts)); } catch { return ''; }
}
function updateAlertsBadge() {
  const badge = document.getElementById('alerts-badge');
  if (!badge) return;
  const seen = Number(localStorage.getItem(ALERT_SEEN_KEY) || 0);
  const unseen = managerAlerts.filter(a => Number(a.id) > seen).length;
  badge.textContent = unseen > 99 ? '99+' : String(unseen);
  badge.classList.toggle('hidden', unseen === 0);
}
function renderAlertsPanel() {
  const panel = document.getElementById('alerts-panel');
  if (!panel) return;
  if (!managerAlerts.length) { panel.innerHTML = '<p class="alerts-empty">مفيش تنبيهات لسه. هيظهر هنا: طالب جاهز يدفع ومستني رد، سعر غلط، فلوس برة الشركة، أو سيلز مسح رسالة.</p>'; return; }
  const seen = Number(localStorage.getItem(ALERT_SEEN_KEY) || 0);
  panel.innerHTML = managerAlerts.map(a => `<button type="button" class="alert-item ${Number(a.id) > seen ? 'unseen' : ''}" data-chat="${escapeHtml(a.chat_id || '')}" data-acc="${escapeHtml(a.account_id || '')}">
      <b>${escapeHtml(a.title)}</b>${a.detail ? `<span>${escapeHtml(a.detail)}</span>` : ''}<small>${escapeHtml(alertTime(a.created_at))}${a.chat_id ? ' · اضغط لعرض الشات' : ''}</small>
    </button>`).join('');
  panel.querySelectorAll('.alert-item').forEach(el => el.addEventListener('click', () => { if (el.dataset.chat) openChatModal(el.dataset.chat, el.dataset.acc); }));
}
async function loadAlerts() {
  try {
    const res = await fetch('/api/alerts?limit=50');
    const data = await res.json();
    if (!data.success) return;
    managerAlerts = data.alerts || [];
    updateAlertsBadge();
    renderAlertsPanel();
  } catch (_) {}
}
window.toggleAlertsPanel = function toggleAlertsPanel() {
  const panel = document.getElementById('alerts-panel');
  if (!panel) return;
  const opening = panel.classList.contains('hidden');
  panel.classList.toggle('hidden');
  if (opening) {
    renderAlertsPanel();
    if (managerAlerts[0]) localStorage.setItem(ALERT_SEEN_KEY, String(Math.max(...managerAlerts.map(a => Number(a.id) || 0))));
    updateAlertsBadge();
  }
};
document.addEventListener('click', ev => {
  const wrap = ev.target.closest && ev.target.closest('.alerts-wrap');
  if (!wrap) document.getElementById('alerts-panel')?.classList.add('hidden');
});
function onManagerAlert(alert) {
  if (managerAlerts.some(a => a.id === alert.id)) return;
  managerAlerts.unshift(alert);
  managerAlerts = managerAlerts.slice(0, 100);
  updateAlertsBadge();
  if (!document.getElementById('alerts-panel')?.classList.contains('hidden')) renderAlertsPanel();
  showToast(alert.title, 'error');
}
async function openChatModal(chatId, accountId) {
  const modal = document.getElementById('chat-modal');
  const body = document.getElementById('chat-modal-body');
  document.getElementById('alerts-panel')?.classList.add('hidden');
  modal.classList.remove('hidden');
  await loadFullChatInto(body, chatId, accountId);
}

// ─── تحميل الشات كامل + مراجعته من واتساب ───────────────────────────────────────
// أول ما الشات يتفتح، البرنامج بيسحبه من واتساب من أوله؛ لما يخلص الشات بيتحدث لوحده بأي رسالة كانت ناقصة.
async function loadFullChatInto(body, chatId, accountId, { quiet = false } = {}) {
  if (!quiet) body.innerHTML = '<p class="qcx-loading">جاري تحميل الشات كله...</p>';
  const token = String(Date.now() + Math.random());
  body.dataset.chatLoad = token;
  try {
    const data = await lookupJson(`/api/full-chat?chatId=${encodeURIComponent(chatId)}${accountId ? `&accountId=${encodeURIComponent(accountId)}` : ''}${quiet ? '&sync=0' : ''}`);
    if (!data.success) throw new Error(data.error || 'تعذر تحميل الشات');
    if (body.dataset.chatLoad !== token) return;
    const before = quiet ? Number(body.dataset.chatCount || 0) : 0;
    body.innerHTML = syncBarHtml(data.chat, quiet ? data.messages.length - before : null) + renderFullChat(data.chat, data.messages);
    body.dataset.chatCount = String(data.messages.length);
    body.querySelector('.clk-sync-btn')?.addEventListener('click', async ev => {
      ev.target.disabled = true;
      await fetch('/api/chat-sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chatId, accountId: data.chat.accountId }) });
      body.querySelector('.clk-sync').innerHTML = '⏳ بيسحب الشات كامل من واتساب دلوقتي...';
      watchChatSync(body, chatId, data.chat.accountId, token);
    });
    if (data.chat.sync && (data.chat.sync.status === 'pending' || data.chat.sync.status === 'running')) watchChatSync(body, chatId, data.chat.accountId, token);
  } catch (err) {
    if (!quiet) body.innerHTML = `<p class="clk-error">${escapeHtml(err.message)}</p>`;
  }
}
function syncBarHtml(chat, added) {
  const s = chat.sync;
  const merged = chat.relatedChatIds && chat.relatedChatIds.length ? ` · اتجمع معاه ${chat.relatedChatIds.length} شات تاني لنفس الطالب` : '';
  let text;
  if (!s) text = 'الشات ده لسه متراجعش من واتساب.';
  else if (s.status === 'pending' || s.status === 'running') text = '⏳ بيسحب الشات كامل من واتساب دلوقتي، والشات هيتحدث لوحده لما يخلص...';
  else if (s.status === 'error') text = `⚠️ تعذر سحب الشات من واتساب: ${escapeHtml((s.result && s.result.error) || '')}`;
  else {
    const r = s.result || {};
    text = `✅ اتراجع من واتساب ${escapeHtml(s.doneAt)}: ${r.complete ? 'الشات كامل من أول رسالة' : 'واتساب مرجعش رسايل أقدم من كده (ممكن الموبايل يكون مش متصل أو الرسايل القديمة اتمسحت منه)'}${added > 0 ? ` · اتضاف ${added} رسالة كانت ناقصة` : added === 0 ? ' · مكانش فيه رسايل ناقصة' : ''}`;
  }
  return `<div class="clk-sync">${text}${merged} <button type="button" class="audio-btn clk-sync-btn">🔄 اسحبه تاني من واتساب</button></div>`;
}
function watchChatSync(body, chatId, accountId, token) {
  let tries = 0;
  const tick = async () => {
    if (body.dataset.chatLoad !== token || !body.isConnected || ++tries > 150) return;
    try {
      const res = await fetch(`/api/chat-sync?chatId=${encodeURIComponent(chatId)}&accountId=${encodeURIComponent(accountId)}`);
      const d = await res.json();
      if (d.success && d.sync && (d.sync.status === 'done' || d.sync.status === 'error')) {
        return loadFullChatInto(body, chatId, accountId, { quiet: true });
      }
    } catch (_) {}
    setTimeout(tick, 4000);
  };
  setTimeout(tick, 4000);
}


// ─── الوضع النهاري/الليلي + القوايم الصغيرة في الهيدر ───────────────────────────
function applyThemeIcon() {
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.textContent = document.documentElement.dataset.theme === 'dark' ? '☀️' : '🌙';
}
window.toggleTheme = function toggleTheme() {
  const dark = document.documentElement.dataset.theme !== 'dark';
  if (dark) document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  try { localStorage.setItem('whatsi_theme', dark ? 'dark' : 'light'); } catch (_) {}
  applyThemeIcon();
};
applyThemeIcon();
function toggleMenu(id, ev) {
  if (ev) ev.stopPropagation();
  const menu = document.getElementById(id);
  if (!menu) return;
  const open = menu.classList.contains('hidden');
  document.querySelectorAll('.user-menu, .tools-menu').forEach(m => m.classList.add('hidden'));
  if (open) menu.classList.remove('hidden');
}
window.toggleUserMenu = ev => toggleMenu('user-menu', ev);
window.toggleToolsMenu = ev => toggleMenu('tools-menu', ev);
document.addEventListener('click', ev => {
  if (!ev.target.closest || (!ev.target.closest('.user-menu-wrap') && !ev.target.closest('.tools-wrap'))) {
    document.querySelectorAll('.user-menu, .tools-menu').forEach(m => m.classList.add('hidden'));
  } else if (ev.target.closest('.tools-menu button, .user-menu button')) {
    document.querySelectorAll('.user-menu, .tools-menu').forEach(m => m.classList.add('hidden'));
  }
});


// ─── التنقل بين الصفحات (القايمة الجانبية) ───────────────────────────────────
const PAGE_META = {
  overview:  ['نظرة عامة', 'أهم الأرقام وأداء كل سيلز في الفترة المختارة'],
  conduct:   ['السلوك والمخالفات', 'الألفاظ والسلوك الغلط، رأي المدقق في كل سيلز'],
  speed:     ['سرعة الرد', 'السيلز بيرد في قد إيه، ومين لسه مستني رد'],
  hours:     ['الحضور والمواعيد', 'أول وآخر رسالة لكل سيلز مقارنة بمواعيد شغله'],
  audio:     ['الفويسات', 'كل الفويسات متفرغة، والمسيء منها الأول'],
  questions: ['أسئلة بلا إجابة', 'أسئلة الطلاب اللي السيلز مجاوبش عليها صح'],
  history:   ['تطور التقييم', 'تقييم كل سيلز يوم بيوم خلال الشهر'],
  lookup:    ['بحث عن طالب', 'اكتب رقم الطالب أو اسمه وشوف الشات كامل وتقييمه'],
};
let currentPage = (() => { try { const p = localStorage.getItem('whatsi_page'); return PAGE_META[p] ? p : 'overview'; } catch (_) { return 'overview'; } })();
function showPagePanel(page) {
  document.querySelectorAll('.rtabs .rtab-panel').forEach(p => { p.hidden = p.dataset.panel !== page; });
}
function setNavBadge(page, count, tone) {
  const badge = document.querySelector(`.nav-item[data-page="${page}"] .nav-badge`);
  if (!badge) return;
  badge.dataset.count = count || 0;
  badge.textContent = count > 99 ? '99+' : String(count || '');
  badge.className = `nav-badge${tone ? ` nav-badge--${tone}` : ''}`;
  badge.hidden = !count;
}
window.goPage = function goPage(page) {
  if (!PAGE_META[page]) page = 'overview';
  currentPage = page;
  try { localStorage.setItem('whatsi_page', page); } catch (_) {}
  document.querySelectorAll('.nav-item[data-page]').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  const body = document.getElementById('app-body');
  if (body) body.dataset.page = page;
  const [title, desc] = PAGE_META[page];
  const t = document.getElementById('page-title'); if (t) t.textContent = title;
  const d = document.getElementById('page-desc'); if (d) d.textContent = desc;
  showPagePanel(page);
  const main = document.getElementById('page-main'); if (main) main.scrollTop = 0;
  window.scrollTo(0, 0);
  toggleSidenav(false);
  if (page === 'lookup') setTimeout(() => document.querySelector('.clk-input')?.focus(), 50);
};
window.toggleSidenav = function toggleSidenav(open) {
  document.body.classList.toggle('sidenav-open', !!open);
};
goPage(currentPage);
