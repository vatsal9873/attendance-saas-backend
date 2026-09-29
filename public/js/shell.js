(function(){const href='css/salary-sathi-modern.css';if(!document.querySelector('link[href="'+href+'"]')){const l=document.createElement('link');l.rel='stylesheet';l.href=href;document.head.appendChild(l);}})();
// Renders the sidebar + topbar into #app-shell on every authenticated page.
const SEARCH_CONTEXT = {
  employees: { placeholder: 'Search employees...', aria: 'Search employees' },
  attendance: { placeholder: 'Search employee...', aria: 'Search attendance records' },
  devices: { placeholder: 'Search devices...', aria: 'Search devices' },
  branches: { placeholder: 'Search branches...', aria: 'Search branches' },
  leave: { placeholder: 'Search employee or leave...', aria: 'Search leave management' }
};

const NAV_ITEMS = [
  { key: 'dashboard', label: 'Dashboard', icon: 'dashboard', href: 'dashboard.html' },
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
  const visibleNav = NAV_ITEMS.filter(item => !item.ownerOnly || activeUser.role === 'Owner');
  const navHtml = visibleNav.map(item => `
    <a href="${item.href}" class="${item.key === page ? 'sf-active' : ''}">
      <span class="material-symbols-outlined">${item.icon}</span><span>${item.label === 'Attendance Records' ? 'Attendance' : item.label}</span>
    </a>`).join('');

  const shell = document.getElementById('app-shell');
  shell.innerHTML = `
    <aside class="sf-sidebar">
      <div>
        <div class="sf-brand">
          <div class="sf-brand-mark">S</div>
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
        <button class="sf-icon-btn" type="button" aria-label="Notifications">
          <span class="material-symbols-outlined">notifications</span><span class="sf-dot"></span>
        </button>
        <div class="sf-profile">
          <div id="user-initials" class="sf-avatar">${initials}</div>
          <div>
            <div id="user-name" class="sf-profile-name">${safe(activeUser.name)}</div>
            <div id="user-title" class="sf-profile-role">${safe(activeUser.title || activeUser.role || '')}</div>
          </div>
          <span class="material-symbols-outlined text-[17px] text-slate-400">expand_more</span>
        </div>
      </div>
    </header>

    <div id="mobile-nav" class="hidden lg:hidden fixed top-16 left-0 right-0 z-40 bg-white border-b border-slate-200 p-3 space-y-1">${navHtml}</div>
    <main class="sf-main">
      <div id="page-content" class="sf-content"></div>
    </main>`;

  document.getElementById('mobile-menu-btn')?.addEventListener('click', () => document.getElementById('mobile-nav')?.classList.toggle('hidden'));
  document.getElementById('logout-btn')?.addEventListener('click', async () => { await Api.logout(); window.location.href = 'login.html'; });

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
