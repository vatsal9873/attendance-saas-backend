(function(){
  const href='css/salary-sathi-modern.css';
  if(!document.querySelector('link[href="'+href+'"]')){
    const l=document.createElement('link');l.rel='stylesheet';l.href=href;document.head.appendChild(l);
  }
  if(!document.querySelector('link[rel~="icon"]')){
    const icon=document.createElement('link');icon.rel='icon';icon.type='image/svg+xml';icon.href='/assets/favicon.svg';document.head.appendChild(icon);
  }
})();
// Renders the sidebar + topbar into #app-shell on every authenticated page.
const SEARCH_CONTEXT = {
  employees: { placeholder: 'Search employees...', aria: 'Search employees' },
  attendance: { placeholder: 'Search employee...', aria: 'Search attendance records' },
  devices: { placeholder: 'Search devices...', aria: 'Search devices' },
  branches: { placeholder: 'Search branches...', aria: 'Search branches' },
  leave: { placeholder: 'Search employee or leave...', aria: 'Search leave management' },
  payroll: { placeholder: 'Search payroll employees...', aria: 'Search payroll employees' }
};

const NAV_ITEMS = [
  { key: 'dashboard', label: 'Dashboard', icon: 'dashboard', href: 'dashboard.html' },
  { key: 'platform-admin', label: 'Platform Admin', icon: 'admin_panel_settings', href: 'platform-admin.html', superAdminOnly: true },
  { key: 'employees', label: 'Employees', icon: 'badge', href: 'employees.html' },
  { key: 'attendance', label: 'Attendance Records', icon: 'schedule', href: 'attendance.html' },
  { key: 'devices', label: 'Devices', icon: 'fingerprint', href: 'devices.html' },
  { key: 'branches', label: 'Branches', icon: 'business', href: 'branches.html' },
  { key: 'leave', label: 'Leave Management', icon: 'event_busy', href: 'leave.html' },
  { key: 'rules', label: 'Rules', icon: 'rule', href: 'rules.html', ownerOnly: true },
  { key: 'reports', label: 'Reports', icon: 'assessment', href: 'reports.html' },
  { key: 'payroll', label: 'Payroll', icon: 'payments', href: 'payroll.html' },
  { key: 'settings', label: 'Settings', icon: 'settings', href: 'settings.html' },
];

function renderShell(user = null) {
  const page = document.body.getAttribute('data-page');
  const activeUser = user || { name: 'User', title: '', role: '' };
  const initials = activeUser.name ? activeUser.name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() : 'U';
  const safe = (v) => window.UI ? UI.escapeHtml(v) : String(v ?? '');
  const activeRole = String(activeUser.role || '').trim().toLowerCase();
  const visibleNav = NAV_ITEMS.filter(item => {
    if (item.superAdminOnly) return activeRole === 'superadmin';
    if (activeRole === 'superadmin') return false;
    if (item.ownerOnly) return activeRole === 'owner';
    return true;
  });
  const navHtml = visibleNav.map(item => `
    <a href="${item.href}" class="${item.key === page ? 'sf-active' : ''}">
      <span class="material-symbols-outlined">${item.icon}</span><span>${item.label === 'Attendance Records' ? 'Attendance' : item.label}</span>
    </a>`).join('');

  const shell = document.getElementById('app-shell');
  shell.innerHTML = `
    <aside class="sf-sidebar">
      <div>
        <div class="sf-brand">
          <img src="/assets/salary-sathi-mark.svg" alt="" class="sf-brand-mark" width="36" height="36" decoding="async">
          <span class="sf-brand-name">Salary Sathi</span>
        </div>
        <nav class="sf-nav" aria-label="Main navigation">${navHtml}</nav>
      </div>
      <div class="sf-sidebar-footer">
        <button id="logout-btn" class="sf-logout" type="button">
          <span class="material-symbols-outlined">logout</span><span>Log out</span>
        </button>
      </div>
    </aside>

    <header class="sf-topbar">
      <div class="sf-mobile-top">
        <button id="mobile-menu-btn" class="sf-mobile-menu" type="button" aria-label="Open navigation">
          <span class="material-symbols-outlined">menu</span>
        </button>
      </div>
      ${SEARCH_CONTEXT[page] ? `<label class="sf-search" aria-label="${SEARCH_CONTEXT[page].aria}">
        <span class="material-symbols-outlined text-[18px]">search</span>
        <input id="global-search" type="search" placeholder="${SEARCH_CONTEXT[page].placeholder}" autocomplete="off" />
      </label>` : '<div class="sf-topbar-spacer" aria-hidden="true"></div>'}
      <div class="sf-top-actions">
        <button id="theme-toggle" class="sf-icon-btn sf-theme-toggle" type="button" aria-label="Switch to dark mode" title="Switch theme" aria-pressed="false"><span id="theme-toggle-icon" class="material-symbols-outlined">dark_mode</span></button>
        <div class="relative"><button id="notifications-btn" class="sf-icon-btn" type="button" aria-label="Notifications" aria-haspopup="menu" aria-expanded="false">
          <span class="material-symbols-outlined">notifications</span><span class="sf-dot"></span>
        </button><div id="notifications-panel" class="hidden absolute right-0 top-12 z-50 w-80 max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-xl shadow-xl p-4"><div class="flex items-center justify-between mb-3"><strong class="text-sm text-slate-900">Recent attendance activity</strong><span id="notifications-status" class="text-[11px] text-slate-400"></span></div><div id="notifications-list" class="space-y-1 text-sm text-slate-600">Loading…</div><a href="attendance.html" class="block mt-3 pt-3 border-t border-slate-100 text-xs font-semibold text-indigo-600">Open attendance records →</a></div></div>
        <button id="profile-btn" class="sf-profile" type="button" aria-haspopup="menu" aria-expanded="false">
          <div id="user-initials" class="sf-avatar">${initials}</div>
          <div>
            <div id="user-name" class="sf-profile-name">${safe(activeUser.name)}</div>
            <div id="user-title" class="sf-profile-role">${safe(activeUser.title || activeUser.role || '')}</div>
          </div>
          <span class="material-symbols-outlined text-[17px] text-slate-400">expand_more</span>
        </button>
        <div id="profile-panel" class="hidden absolute right-0 top-12 z-50 w-64 bg-white border border-slate-200 rounded-xl shadow-xl p-3"><div class="px-3 py-2"><div id="profile-panel-name" class="font-semibold text-sm text-slate-900"></div><div id="profile-panel-role" class="text-xs text-slate-500 mt-0.5"></div><div id="profile-panel-email" class="text-xs text-slate-400 mt-1 break-all"></div></div><div class="border-t border-slate-100 my-2"></div><a href="settings.html" class="block px-3 py-2 rounded-lg text-sm hover:bg-slate-50">Profile & settings</a><button id="profile-logout-btn" type="button" class="w-full text-left px-3 py-2 rounded-lg text-sm text-red-600 hover:bg-red-50">Log out</button></div>
      </div>
    </header>

    <div id="mobile-nav" class="hidden lg:hidden fixed top-16 left-0 right-0 z-40 bg-white border-b border-slate-200 p-3 space-y-1">${navHtml}</div>
    <main class="sf-main">
      <div id="page-content" class="sf-content"></div>
    </main>`;

  document.getElementById('mobile-menu-btn')?.addEventListener('click', () => document.getElementById('mobile-nav')?.classList.toggle('hidden'));

  const themeToggle = document.getElementById('theme-toggle');
  function applyTheme(theme) {
    const normalized = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = normalized;
    if (document.body) document.body.dataset.theme = normalized;
    const icon = document.getElementById('theme-toggle-icon');
    if (icon) icon.textContent = normalized === 'dark' ? 'light_mode' : 'dark_mode';
    themeToggle?.setAttribute('aria-label', normalized === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
    themeToggle?.setAttribute('aria-pressed', String(normalized === 'dark'));
  }
  let savedTheme = 'light';
  try { savedTheme = localStorage.getItem('salary-sathi-theme') === 'dark' ? 'dark' : 'light'; } catch {}
  applyTheme(savedTheme);
  themeToggle?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    try { localStorage.setItem('salary-sathi-theme', next); } catch {}
  });

  const notificationsBtn = document.getElementById('notifications-btn');
  const notificationsPanel = document.getElementById('notifications-panel');
  const notificationsList = document.getElementById('notifications-list');
  const notificationsStatus = document.getElementById('notifications-status');
  notificationsBtn?.addEventListener('click', async (event) => {
    event.stopPropagation();
    const willOpen = notificationsPanel?.classList.contains('hidden');
    notificationsPanel?.classList.toggle('hidden', !willOpen);
    notificationsBtn.setAttribute('aria-expanded', String(Boolean(willOpen)));
    if (!willOpen) return;
    try {
      const summary = await Api.get('/api/v1/dashboard/summary');
      const activity = Array.isArray(summary.recentActivity) ? summary.recentActivity : [];
      notificationsStatus.textContent = activity.length ? activity.length + ' recent' : 'No activity';
      notificationsList.innerHTML = activity.length
        ? activity.map(item => '<div class="px-2 py-2 rounded-lg hover:bg-slate-50"><div class="font-medium text-slate-800">' + UI.escapeHtml(item.employee || 'Employee') + '</div><div class="text-xs text-slate-500">' + UI.escapeHtml(item.status || 'Attendance update') + (item.firstIn ? ' · punched in at ' + UI.escapeHtml(item.firstIn) : '') + '</div></div>').join('')
        : '<div class="py-3 text-center text-slate-400">No attendance activity today.</div>';
    } catch (err) {
      notificationsStatus.textContent = 'Unavailable';
      notificationsList.innerHTML = '<div class="py-3 text-center text-red-500">Could not load attendance notifications.</div>';
    }
  });

  const profileBtn = document.getElementById('profile-btn');
  const profilePanel = document.getElementById('profile-panel');
  profileBtn?.addEventListener('click', (event) => {
    event.stopPropagation();
    const willOpen = profilePanel?.classList.contains('hidden');
    profilePanel?.classList.toggle('hidden', !willOpen);
    profileBtn.setAttribute('aria-expanded', String(Boolean(willOpen)));
    if (willOpen) {
      document.getElementById('profile-panel-name').textContent = activeUser.name || 'User';
      document.getElementById('profile-panel-role').textContent = activeUser.title || activeUser.role || '';
      document.getElementById('profile-panel-email').textContent = activeUser.email || '';
    }
  });
  document.getElementById('profile-logout-btn')?.addEventListener('click', async () => { await Api.logout(); window.location.href = 'login.html'; });
  document.getElementById('logout-btn')?.addEventListener('click', async () => { await Api.logout(); window.location.href = 'login.html'; });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('#notifications-panel') && !event.target.closest('#notifications-btn')) {
      notificationsPanel?.classList.add('hidden');
      notificationsBtn?.setAttribute('aria-expanded', 'false');
    }
    if (!event.target.closest('#profile-panel') && !event.target.closest('#profile-btn')) {
      profilePanel?.classList.add('hidden');
      profileBtn?.setAttribute('aria-expanded', 'false');
    }
  });
  const globalSearch = document.getElementById('global-search');
  if (globalSearch) {
    globalSearch.addEventListener('input', event => {
      clearTimeout(globalSearch._searchTimer);
      const query = String(event.target.value || '').trim();
      globalSearch._searchTimer = setTimeout(() => {
        document.dispatchEvent(new CustomEvent('salary-sathi:search', {
          detail: { query }
        }));
      }, 220);
    });
    globalSearch.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.target.value = '';
        event.target.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (event.key === 'Enter') event.preventDefault();
    });
  }
}
function updateUserHeader(user) {
  if (!user) return;
  const safe = (v) => window.UI ? UI.escapeHtml(v) : String(v ?? '');
  const initials = user.name ? user.name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase() : 'U';
  const nameEl = document.getElementById('user-name');
  const titleEl = document.getElementById('user-title');
  const initialsEl = document.getElementById('user-initials');
  if (nameEl) nameEl.textContent = user.name || 'User';
  if (titleEl) titleEl.textContent = user.title || '';
  if (initialsEl) initialsEl.textContent = safe(initials);
}

renderShell(Api.user());
// Api.loadCurrentUser remains the underlying cookie-session probe used by ensureSession().
Api.ensureSession().then(user => updateUserHeader(user)).catch(() => {
  if (!window.location.pathname.endsWith('/login.html') && !window.location.pathname.endsWith('/login')) window.location.href = 'login.html';
});
