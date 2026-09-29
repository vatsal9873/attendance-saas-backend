// Shared fetch helper. Browser authentication is kept in a strict httpOnly cookie;
// only non-sensitive user display data is kept in sessionStorage.
const Api = (() => {
  let currentUser = null;

  function token() {
    // Kept only for backward-compatible integrations that still supply a bearer token.
    // The Salary Sathi browser never stores a JWT in localStorage/sessionStorage.
    return null;
  }

  function user() {
    if (currentUser) return currentUser;
    try { return JSON.parse(sessionStorage.getItem('wc_user')) || null; } catch { return null; }
  }

  function setSession(_token, userData) {
    currentUser = userData || null;
    try {
      if (currentUser) sessionStorage.setItem('wc_user', JSON.stringify(currentUser));
      else sessionStorage.removeItem('wc_user');
    } catch {}
  }

  function clearSession() {
    currentUser = null;
    try { sessionStorage.removeItem('wc_user'); } catch {}
  }

  function requireAuth() {
    // Protected pages call their APIs immediately. Api.req() handles a 401 by
    // clearing the local display state and redirecting to the login page.
    return true;
  }

  let sessionPromise = null;

  async function ensureSession() {
    if (currentUser || user()) { currentUser = currentUser || user(); return currentUser; }
    if (!sessionPromise) sessionPromise = loadCurrentUser().catch(err => { sessionPromise = null; throw err; });
    return sessionPromise;
  }

  async function req(path, opts = {}) {
    await ensureSession();
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    const res = await fetch(path, Object.assign({}, opts, {
      headers,
      credentials: 'same-origin'
    }));
    if (res.status === 401) {
      clearSession();
      window.location.href = 'login.html';
      throw new Error('Not authenticated');
    }
    if (!res.ok) {
      let msg = 'Request failed';
      try { msg = (await res.json()).error || msg; } catch {}
      throw new Error(msg);
    }
    if (res.status === 204) return null;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) return res.json();
    return res.text();
  }

  function addEmployeeDateJoined(path, body) {
    if (!body || typeof body !== 'object') return body;
    const isEmployeeCreate = path === '/api/v1/employees';
    const isEmployeeProfile = /^\/api\/v1\/employees\/[^/]+\/profile(?:\/basic)?$/.test(path);
    if (!isEmployeeCreate && !isEmployeeProfile) return body;
    const dateInput = typeof document !== 'undefined' ? document.querySelector('[name="dateJoined"]') : null;
    if (!dateInput || !dateInput.value || body.dateJoined) return body;
    return Object.assign({}, body, { dateJoined: dateInput.value });
  }

  const get = (path) => req(path);
  const post = (path, body) => req(path, { method: 'POST', body: JSON.stringify(addEmployeeDateJoined(path, body || {})) });
  const put = (path, body) => req(path, { method: 'PUT', body: JSON.stringify(addEmployeeDateJoined(path, body || {})) });
  const patch = (path, body) => req(path, { method: 'PATCH', body: JSON.stringify(body || {}) });
  const del = (path) => req(path, { method: 'DELETE' });

  async function loadCurrentUser() {
    // This is used by the login page as a harmless session probe. It MUST NOT
    // use req(), because req() redirects every 401 to login.html and would make
    // an unauthenticated login page redirect to itself forever.
    const res = await fetch('/api/v1/auth/me', { credentials: 'same-origin' });
    if (res.status === 401) throw new Error('Not authenticated');
    if (!res.ok) throw new Error('Failed to load current user');
    const data = await res.json();
    setSession(null, data.user);
    return data.user;
  }

  async function logout() {
    try { await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'same-origin' }); } finally { clearSession(); }
  }

  async function downloadFile(path, filename) {
    const res = await fetch(path, { credentials: 'same-origin' });
    if (res.status === 401) { clearSession(); window.location.href = 'login.html'; throw new Error('Not authenticated'); }
    if (!res.ok) {
      let msg = 'Download failed';
      try { msg = (await res.json()).error || msg; } catch {}
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  return { token, user, setSession, clearSession, requireAuth, ensureSession, get, post, put, patch, del, loadCurrentUser, logout, downloadFile };
})();
