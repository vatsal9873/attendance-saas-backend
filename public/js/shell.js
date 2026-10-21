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
      <div class="sf-topbar-row">
        <div class="sf-mobile-top">
          <button id="mobile-menu-btn" class="sf-mobile-menu" type="button" aria-label="Open navigation" aria-controls="mobile-nav" aria-expanded="false">
            <span id="mobile-menu-icon" class="material-symbols-outlined" aria-hidden="true">menu</span>
          </button>
        </div>
        <div id="global-search-area" class="sf-global-search-area">
          <label class="sf-search sf-global-search" aria-label="Search all SalarySathi sections">
            <span class="material-symbols-outlined text-[18px]" aria-hidden="true">search</span>
            <input id="global-search" type="search" placeholder="Search anything…" autocomplete="off" role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-controls="global-search-results" aria-expanded="false" maxlength="80" />
            <kbd class="sf-search-shortcut" aria-hidden="true">Ctrl K</kbd>
          </label>
          <div id="global-search-results" class="sf-global-search-results hidden" role="listbox" aria-label="Global search results"></div>
        </div>
      <div class="sf-top-actions">
        <button id="mobile-search-toggle" class="sf-icon-btn sf-mobile-search-toggle" type="button" aria-label="Open search" aria-controls="global-search-area" aria-expanded="false" title="Search">
          <span id="mobile-search-toggle-icon" class="material-symbols-outlined" aria-hidden="true">search</span>
        </button>
        <button id="theme-toggle" class="sf-icon-btn sf-theme-toggle" type="button" aria-label="Switch to dark mode" title="Switch theme" aria-pressed="false"><span id="theme-toggle-icon" class="material-symbols-outlined">dark_mode</span></button>
        <div class="relative sf-notifications-anchor"><button id="notifications-btn" class="sf-icon-btn" type="button" aria-label="Notifications" aria-haspopup="true" aria-controls="notifications-panel" aria-expanded="false">
          <span class="material-symbols-outlined">notifications</span><span class="sf-dot"></span>
        </button><div id="notifications-panel" class="hidden sf-notifications-panel absolute right-0 top-12 z-50 w-80 max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-xl shadow-xl p-4" role="region" aria-labelledby="notifications-title" tabindex="-1"><div class="flex items-start justify-between gap-3 mb-3"><strong id="notifications-title" class="text-sm text-slate-900 leading-snug">Recent attendance activity</strong><span id="notifications-status" class="text-[11px] text-slate-400 shrink-0"></span></div><div id="notifications-list" class="sf-notifications-list space-y-1 text-sm text-slate-600">Loading…</div><a href="attendance.html" class="sf-notifications-link block mt-3 pt-3 border-t border-slate-100 text-xs font-semibold text-indigo-600">Open attendance records →</a></div></div>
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
      </div>
    </header>

    <div id="mobile-nav" class="sf-mobile-nav hidden lg:hidden fixed top-16 left-0 right-0 z-40 p-3">
      <nav class="sf-nav" aria-label="Mobile navigation">${navHtml}</nav>
    </div>
    <main class="sf-main">
      <div id="page-content" class="sf-content"></div>
    </main>`;

  const mobileMenuBtn = document.getElementById('mobile-menu-btn');
  const mobileNav = document.getElementById('mobile-nav');
  const mobileMenuIcon = document.getElementById('mobile-menu-icon');

  function setMobileNavOpen(open) {
    if (!mobileMenuBtn || !mobileNav) return;
    const isOpen = Boolean(open);
    mobileNav.classList.toggle('hidden', !isOpen);
    mobileMenuBtn.setAttribute('aria-expanded', String(isOpen));
    mobileMenuBtn.setAttribute('aria-label', isOpen ? 'Close navigation' : 'Open navigation');
    if (mobileMenuIcon) mobileMenuIcon.textContent = isOpen ? 'close' : 'menu';
  }

  mobileMenuBtn?.addEventListener('click', event => {
    event.stopPropagation();
    setMobileNavOpen(mobileNav?.classList.contains('hidden'));
  });
  mobileNav?.addEventListener('click', event => {
    if (event.target.closest('a')) setMobileNavOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') setMobileNavOpen(false);
  });
  window.addEventListener('resize', () => {
    if (window.innerWidth > 1023) setMobileNavOpen(false);
  });
  setMobileNavOpen(false);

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
    if (!event.target.closest('#mobile-nav') && !event.target.closest('#mobile-menu-btn')) setMobileNavOpen(false);
    if (!event.target.closest('#global-search-area') && !event.target.closest('#mobile-search-toggle')) {
      closeGlobalSearchResults();
      if (window.innerWidth <= 1023) setMobileSearchOpen(false);
    }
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
  const globalSearchArea = document.getElementById('global-search-area');
  const globalSearchResults = document.getElementById('global-search-results');
  const mobileSearchToggle = document.getElementById('mobile-search-toggle');
  const mobileSearchToggleIcon = document.getElementById('mobile-search-toggle-icon');

  function setMobileSearchOpen(open) {
    if (!globalSearchArea || !mobileSearchToggle) return;
    const isOpen = Boolean(open);
    globalSearchArea.classList.toggle('is-mobile-open', isOpen);
    mobileSearchToggle.setAttribute('aria-expanded', String(isOpen));
    mobileSearchToggle.setAttribute('aria-label', isOpen ? 'Close search' : 'Open search');
    if (mobileSearchToggleIcon) mobileSearchToggleIcon.textContent = isOpen ? 'close' : 'search';
    if (!isOpen) closeGlobalSearchResults();
  }

  mobileSearchToggle?.addEventListener('click', event => {
    event.stopPropagation();
    const open = !globalSearchArea?.classList.contains('is-mobile-open');
    setMobileSearchOpen(open);
    if (open) {
      globalSearch?.focus();
      globalSearch?.select();
    }
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 1023) setMobileSearchOpen(false);
  });
  const searchPaths = {
    employee: 'employees.html',
    attendance: 'attendance.html',
    device: 'devices.html',
    branch: 'branches.html',
    leave: 'leave.html',
    shift: 'shifts.html',
  };
  const searchTypeLabels = {
    employee: 'Employee',
    attendance: 'Attendance',
    device: 'Device',
    branch: 'Branch',
    leave: 'Leave',
    shift: 'Shift',
  };
  const searchTypeIcons = {
    employee: 'badge',
    attendance: 'schedule',
    device: 'fingerprint',
    branch: 'business',
    leave: 'event_busy',
    shift: 'work_history',
  };
  let globalSearchRequest = 0;
  let globalSearchTimer = null;
  let localSearchTimer = null;
  let currentSearchQuery = '';
  let currentSearchResults = [];
  let activeSearchIndex = -1;

  function setGlobalSearchExpanded(expanded) {
    globalSearch?.setAttribute('aria-expanded', String(Boolean(expanded)));
    globalSearchResults?.classList.toggle('hidden', !expanded);
  }

  function closeGlobalSearchResults() {
    setGlobalSearchExpanded(false);
    activeSearchIndex = -1;
    globalSearch?.removeAttribute('aria-activedescendant');
  }

  function showGlobalSearchMessage(message, state = 'status') {
    if (!globalSearchResults) return;
    globalSearchResults.innerHTML = '<div class="sf-search-message" role="' + state + '">' + safe(message) + '</div>';
    setGlobalSearchExpanded(true);
    currentSearchResults = [];
    activeSearchIndex = -1;
  }

  function buildSearchResultUrl(result, queryText) {
    const path = searchPaths[result.type];
    if (!path) return null;
    const url = new URL(path, window.location.origin);
    url.searchParams.set('globalSearch', queryText);
    if (result.type === 'attendance' && /^\d{4}-\d{2}-\d{2}$/.test(String(result.date || ''))) {
      url.searchParams.set('date', result.date);
    }
    return url.pathname + url.search;
  }

  function renderGlobalSearchResults(queryText, results) {
    if (!globalSearchResults) return;
    currentSearchQuery = queryText;
    currentSearchResults = Array.isArray(results) ? results : [];
    activeSearchIndex = -1;
    if (!currentSearchResults.length) {
      showGlobalSearchMessage('No matches found. Try an employee name, attendance date, device serial, branch or leave type.');
      currentSearchQuery = queryText;
      return;
    }

    const groups = [];
    const groupIndex = new Map();
    currentSearchResults.forEach((item, index) => {
      const href = buildSearchResultUrl(item, queryText);
      if (!href) return;
      const key = item.type || 'result';
      if (!groupIndex.has(key)) {
        groupIndex.set(key, groups.length);
        groups.push({ key, items: [] });
      }
      groups[groupIndex.get(key)].items.push({ item, index, href });
    });

    globalSearchResults.innerHTML = groups.map(group => {
      const label = searchTypeLabels[group.key] || 'Results';
      const rows = group.items.map(({ item, index, href }) => {
        const icon = searchTypeIcons[item.type] || 'search';
        return '<a id="global-search-option-' + index + '" class="sf-search-result" role="option" aria-selected="false" data-search-index="' + index + '" href="' + safe(href) + '">' +
          '<span class="sf-search-result-icon material-symbols-outlined" aria-hidden="true">' + icon + '</span>' +
          '<span class="sf-search-result-copy"><span class="sf-search-result-title">' + safe(item.title || label) + '</span>' +
          '<span class="sf-search-result-subtitle">' + safe(item.subtitle || '') + '</span></span>' +
          '<span class="sf-search-result-type">' + safe(label) + '</span></a>';
      }).join('');
      return '<section class="sf-search-group" role="group" aria-label="' + safe(label) + '">' +
        '<div class="sf-search-group-title">' + safe(label) + '</div>' + rows + '</section>';
    }).join('');

    if (!globalSearchResults.querySelector('.sf-search-result')) {
      showGlobalSearchMessage('No matches found. Try a different search term.');
      currentSearchQuery = queryText;
      return;
    }
    setGlobalSearchExpanded(true);
  }

  async function runGlobalSearch(queryText) {
    const requestId = ++globalSearchRequest;
    if (queryText.length < 2) {
      closeGlobalSearchResults();
      return;
    }
    showGlobalSearchMessage('Searching employees, attendance, devices, branches, leave and shifts…');
    try {
      const response = await Api.get('/api/v1/search?q=' + encodeURIComponent(queryText));
      if (requestId !== globalSearchRequest || globalSearch?.value.trim() !== queryText) return;
      renderGlobalSearchResults(queryText, response?.results || []);
    } catch (err) {
      if (requestId !== globalSearchRequest) return;
      showGlobalSearchMessage(err?.message || 'Global search is temporarily unavailable.', 'alert');
    }
  }

  function setActiveSearchResult(nextIndex) {
    const results = [...(globalSearchResults?.querySelectorAll('.sf-search-result') || [])];
    if (!results.length) return;
    activeSearchIndex = Math.max(0, Math.min(nextIndex, results.length - 1));
    results.forEach((result, index) => {
      const active = index === activeSearchIndex;
      result.classList.toggle('is-active', active);
      result.setAttribute('aria-selected', String(active));
      if (active) globalSearch?.setAttribute('aria-activedescendant', 'global-search-option-' + index);
      result.id = 'global-search-option-' + index;
    });
  }

  globalSearch?.addEventListener('input', event => {
    clearTimeout(globalSearchTimer);
    clearTimeout(localSearchTimer);
    const queryText = String(event.target.value || '').trim();
    globalSearchTimer = setTimeout(() => runGlobalSearch(queryText), 180);
    localSearchTimer = setTimeout(() => {
      document.dispatchEvent(new CustomEvent('salary-sathi:search', { detail: { query: queryText } }));
    }, 220);
  });

  globalSearch?.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (window.innerWidth <= 1023) setMobileSearchOpen(true);
      globalSearch.focus();
      globalSearch.select();
      return;
    }
    if (event.key === 'ArrowDown') {
      if (!globalSearchResults?.classList.contains('hidden')) {
        event.preventDefault();
        setActiveSearchResult(activeSearchIndex + 1);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      if (!globalSearchResults?.classList.contains('hidden')) {
        event.preventDefault();
        setActiveSearchResult(activeSearchIndex < 0 ? 0 : activeSearchIndex - 1);
      }
      return;
    }
    if (event.key === 'Escape') {
      if (globalSearch?.value) {
        event.target.value = '';
        event.target.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        closeGlobalSearchResults();
        setMobileSearchOpen(false);
      }
      return;
    }
    if (event.key === 'Enter') {
      const options = [...(globalSearchResults?.querySelectorAll('.sf-search-result') || [])];
      if (options.length) {
        event.preventDefault();
        options[activeSearchIndex >= 0 ? activeSearchIndex : 0].click();
      }
    }
  });

  globalSearchResults?.addEventListener('click', event => {
    const link = event.target.closest('a.sf-search-result');
    if (!link) return;
    // The destination page listens for the shared search event and applies its
    // own filters. The query is carried in the URL so deep links also work.
  });

  globalSearch?.addEventListener('focus', () => {
    if (globalSearch.value.trim().length >= 2 && globalSearchResults?.innerHTML) {
      setGlobalSearchExpanded(true);
    }
  });

  // Search results navigate to an allow-listed page with the query preserved.
  // Populate and apply that query only after the destination page scripts register.
  const initialSearchQuery = new URLSearchParams(window.location.search).get('globalSearch');
  if (initialSearchQuery && globalSearch) {
    globalSearch.value = initialSearchQuery.slice(0, 80);
    document.addEventListener('DOMContentLoaded', () => {
      document.dispatchEvent(new CustomEvent('salary-sathi:search', {
        detail: { query: globalSearch.value.trim(), source: 'global-search-navigation' }
      }));
    }, { once: true });
  }

  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (window.innerWidth <= 1023) setMobileSearchOpen(true);
      globalSearch?.focus();
      globalSearch?.select();
    }
  });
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
