// Shared UI helpers for loading, errors, escaping, and safe user feedback.
window.UI = (() => {
  const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function showPageState(message, kind = 'loading') {
    const el = document.getElementById('page-content');
    if (!el) return;
    const cls = kind === 'error' ? 'border-red-200 bg-red-50 text-red-700' : 'border-slate-200 bg-white text-slate-500';
    el.innerHTML = `<div class="border rounded-xl p-6 ${cls}"><div class="flex items-center gap-3"><span class="material-symbols-outlined">${kind === 'error' ? 'error' : 'progress_activity'}</span><span>${escapeHtml(message)}</span></div>${kind === 'error' ? '<button onclick="location.reload()" class="mt-4 h-9 px-3 rounded-lg bg-white border border-red-200 text-sm font-medium">Retry</button>' : ''}</div>`;
  }

  async function run(loadFn) {
    try { return await loadFn(); }
    catch (err) { console.error(err); showPageState(err.message || 'Something went wrong while loading this page.', 'error'); }
  }

  async function action(fn, successMessage) {
    try {
      const result = await fn();
      if (successMessage) toast(successMessage);
      return result;
    } catch (err) {
      toast(err.message || 'Action failed.', 'error');
      throw err;
    }
  }

  function bindValidation() {
    if (window.__uiValidationBound) return;
    window.__uiValidationBound = true;
    if (!document.getElementById('ui-accessibility-styles')) {
      const style = document.createElement('style');
      style.id = 'ui-accessibility-styles';
      style.textContent = ':where(button,a,input,select,textarea):focus-visible{outline:3px solid rgba(79,70,229,.35);outline-offset:2px}.ui-invalid{border-color:#ef4444!important;box-shadow:0 0 0 2px rgba(239,68,68,.08)}.ui-field-error{margin-top:4px;font-size:12px;line-height:1.35;color:#dc2626}@media print{.no-print{display:none!important}}';
      document.head.appendChild(style);
    }
    document.addEventListener('invalid', event => showFieldError(event.target), true);
    document.addEventListener('input', event => { if (event.target.matches?.('input,select,textarea')) showFieldError(event.target); }, true);
  }

  function showFieldError(input) {
    if (!input || !input.matches('input,select,textarea')) return;
    const parent = input.parentElement;
    const old = parent?.querySelector(':scope > .ui-field-error');
    if (old) old.remove();
    const message = input.validity && !input.validity.valid
      ? (input.validity.valueMissing ? 'This field is required.' : input.validity.typeMismatch ? 'Please enter a valid value.' : input.validity.patternMismatch ? (input.title || 'Please match the requested format.') : 'Please correct this field.')
      : '';
    input.classList.toggle('ui-invalid', Boolean(message));
    if (message) { const error = document.createElement('div'); error.className='ui-field-error'; error.textContent=message; input.insertAdjacentElement('afterend',error); }
  }

  function toast(message, kind = 'success') {
    const old = document.getElementById('ui-toast');
    if (old) old.remove();
    const el = document.createElement('div');
    el.id = 'ui-toast';
    el.className = `fixed right-5 bottom-5 z-[100] max-w-sm rounded-xl border px-4 py-3 text-sm shadow-lg ${kind === 'error' ? 'border-red-200 bg-red-50 text-red-700' : 'border-emerald-200 bg-emerald-50 text-emerald-700'}`;
    el.textContent = message;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function setBusy(button, busy, busyText = 'Working…') {
    if (!button) return;
    if (busy) {
      button.dataset.originalText = button.textContent;
      button.disabled = true;
      button.classList.add('opacity-60', 'cursor-not-allowed');
      button.textContent = busyText;
    } else {
      button.disabled = false;
      button.classList.remove('opacity-60', 'cursor-not-allowed');
      if (button.dataset.originalText) button.textContent = button.dataset.originalText;
    }
  }

  bindValidation();
  return { escapeHtml, showPageState, run, action, toast, setBusy, showFieldError, bindValidation };
})();

window.addEventListener('unhandledrejection', (event) => { console.error(event.reason); if (window.UI) UI.showPageState(event.reason?.message || 'Unexpected error. Please retry.', 'error'); });

window.esc = window.UI.escapeHtml;
