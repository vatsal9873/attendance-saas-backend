// Renders the sidebar + topbar into #app-shell on every authenticated page.
const NAV_ITEMS = [
  { key: 'dashboard', label: 'Dashboard', icon: 'dashboard', href: 'dashboard.html' },
  { key: 'employees', label: 'Employees', icon: 'badge', href: 'employees.html' },
  { key: 'attendance', label: 'Attendance Records', icon: 'schedule', href: 'attendance.html' },
  { key: 'shifts', label: 'Shifts', icon: 'calendar_month', href: 'shifts.html' },
  { key: 'devices', label: 'Devices', icon: 'fingerprint', href: 'devices.html' },
  { key: 'branches', label: 'Branches', icon: 'business', href: 'branches.html' },
  { key: 'leave', label: 'Leave Management', icon: 'event_busy', href: 'leave.html' },
  { key: 'leave-settings', label: 'Leave Settings', icon: 'tune', href: 'leave-settings.html', ownerOnly: true },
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
  const navHtml = visibleNav.map(item => `<a href="${item.href}" class="flex items-center gap-3 px-4 py-2.5 rounded-xl text-sm font-medium transition-colors ${item.key === page ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}"><span class="material-symbols-outlined text-[20px]">${item.icon}</span><span>${item.label}</span></a>`).join('');
  document.getElementById('app-shell').innerHTML = `<aside class="fixed left-0 top-0 h-full w-64 hidden lg:flex bg-white border-r border-slate-200 z-40 flex flex-col justify-between py-6"><div class="flex flex-col px-4"><div class="flex items-center gap-2 px-2 mb-8"><div class="h-8 w-8 rounded-lg bg-indigo-600 flex items-center justify-center"><span class="material-symbols-outlined text-white text-[18px]">check</span></div><span class="text-lg font-bold text-slate-900 tracking-tight">Staffivo</span></div><nav class="flex flex-col gap-1">${navHtml}</nav></div><div class="px-4"><button id="logout-btn" class="w-full flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium text-slate-500 hover:bg-slate-100 hover:text-red-600 transition-colors"><span class="material-symbols-outlined text-[20px]">logout</span><span>Log out</span></button></div></aside><header class="fixed top-0 left-0 lg:left-64 right-0 h-16 bg-white/90 backdrop-blur border-b border-slate-200 z-30 px-8 flex items-center justify-between"><button id="mobile-menu-btn" class="lg:hidden h-9 w-9 rounded-lg border border-slate-200 bg-white text-slate-600" aria-label="Open navigation"><span class="material-symbols-outlined">menu</span></button><div class="flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-50 text-emerald-700 text-xs font-medium"><span class="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span> Devices Connected</div><div class="flex items-center gap-3"><div id="user-initials" class="h-8 w-8 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-xs font-semibold">${initials}</div><div class="text-left leading-tight"><div id="user-name" class="text-sm font-semibold text-slate-900">${safe(activeUser.name)}</div><div id="user-title" class="text-xs text-slate-500">${safe(activeUser.title || '')}</div></div></div></header><div id="mobile-nav" class="hidden lg:hidden fixed top-16 left-0 right-0 z-40 bg-white border-b border-slate-200 p-3 space-y-1">${navHtml}</div><main class="lg:pl-64 pt-16 min-h-screen bg-slate-50"><div id="page-content" class="p-4 sm:p-6 lg:p-8 max-w-[1400px] mx-auto"></div></main>`;
  document.getElementById('mobile-menu-btn')?.addEventListener('click', () => document.getElementById('mobile-nav')?.classList.toggle('hidden'));
  document.getElementById('logout-btn').addEventListener('click', async () => { await Api.logout(); window.location.href = 'login.html'; });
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
