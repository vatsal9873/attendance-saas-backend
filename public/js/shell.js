// Renders the sidebar + topbar into #app-shell on every authenticated page.
// The current page is read from <body data-page="...">.

const NAV_ITEMS = [
  { key: 'dashboard', label: 'Dashboard', icon: 'dashboard', href: 'dashboard.html' },
  { key: 'employees', label: 'Employees', icon: 'badge', href: 'employees.html' },
  { key: 'attendance', label: 'Attendance Records', icon: 'schedule', href: 'attendance.html' },
  { key: 'shifts', label: 'Shifts', icon: 'calendar_month', href: 'shifts.html' },
  { key: 'devices', label: 'Devices', icon: 'fingerprint', href: 'devices.html' },
  { key: 'leave', label: 'Leave Management', icon: 'event_busy', href: 'leave.html' },
  { key: 'reports', label: 'Reports', icon: 'assessment', href: 'reports.html' },
  { key: 'payroll', label: 'Payroll', icon: 'payments', href: 'payroll.html' },
  { key: 'settings', label: 'Settings', icon: 'settings', href: 'settings.html' },
];

function renderShell() {
  const page = document.body.getAttribute('data-page');
  const user = Api.user() || { name: 'User', title: '' };
  const initials = user.name ? user.name.split(' ').map(n => n[0]).join('').slice(0, 2) : 'U';

  const navHtml = NAV_ITEMS.map(item => {
    const active = item.key === page;
    return `<a href="${item.href}" class="flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-medium transition-colors ${active ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}">
      <span class="material-symbols-outlined text-[20px]">${item.icon}</span><span>${item.label}</span>
    </a>`;
  }).join('');

  const shell = document.getElementById('app-shell');
  shell.innerHTML = `
    <aside class="fixed left-0 top-0 h-full w-64 bg-white border-r border-slate-200 z-40 flex flex-col justify-between py-6">
      <div class="flex flex-col px-4">
        <div class="flex items-center gap-2 px-2 mb-8">
          <div class="h-8 w-8 rounded-lg bg-indigo-600 flex items-center justify-center">
            <span class="material-symbols-outlined text-white text-[18px]">check</span>
          </div>
          <span class="text-lg font-bold text-slate-900 tracking-tight">Workforce Clarity</span>
        </div>
        <nav class="flex flex-col gap-1">${navHtml}</nav>
      </div>
      <div class="px-4">
        <button id="logout-btn" class="w-full flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium text-slate-500 hover:bg-slate-100 hover:text-red-600 transition-colors">
          <span class="material-symbols-outlined text-[20px]">logout</span><span>Log out</span>
        </button>
      </div>
    </aside>
    <header class="fixed top-0 left-64 right-0 h-16 bg-white/90 backdrop-blur border-b border-slate-200 z-30 px-8 flex items-center justify-between">
      <div class="flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-50 text-emerald-700 text-xs font-medium">
        <span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span> Devices Connected
      </div>
      <div class="flex items-center gap-3">
        <div class="h-8 w-8 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-xs font-semibold">${initials}</div>
        <div class="text-left leading-tight">
          <div class="text-sm font-semibold text-slate-900">${user.name}</div>
          <div class="text-xs text-slate-500">${user.title || ''}</div>
        </div>
      </div>
    </header>
    <main class="pl-64 pt-16 min-h-screen bg-slate-50"><div id="page-content" class="p-8 max-w-[1400px] mx-auto"></div></main>
  `;

  document.getElementById('logout-btn').addEventListener('click', () => {
    Api.clearSession();
    window.location.href = 'login.html';
  });
}

if (Api.requireAuth()) {
  renderShell();
}
