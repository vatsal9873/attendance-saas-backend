// Shared fetch helper. Every page includes this before its own script.
const Api = (() => {
  function token() { return localStorage.getItem('wc_token'); }
  function user() { try { return JSON.parse(localStorage.getItem('wc_user')); } catch { return null; } }
  function setSession(token, user) {
    localStorage.setItem('wc_token', token);
    localStorage.setItem('wc_user', JSON.stringify(user));
  }
  function clearSession() {
    localStorage.removeItem('wc_token');
    localStorage.removeItem('wc_user');
  }
  function requireAuth() {
    if (!token()) {
      window.location.href = 'login.html';
      return false;
    }
    return true;
  }

  async function req(path, opts = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (token()) headers['Authorization'] = 'Bearer ' + token();
    const res = await fetch(path, Object.assign({}, opts, { headers }));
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

  const get = (path) => req(path);
  const post = (path, body) => req(path, { method: 'POST', body: JSON.stringify(body || {}) });
  const put = (path, body) => req(path, { method: 'PUT', body: JSON.stringify(body || {}) });
  const del = (path) => req(path, { method: 'DELETE' });

  async function downloadFile(path, filename) {
    const headers = {};
    if (token()) headers['Authorization'] = 'Bearer ' + token();
    const res = await fetch(path, { headers });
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
    URL.revokeObjectURL(url);
  }

  return { token, user, setSession, clearSession, requireAuth, get, post, put, del, downloadFile };
})();
