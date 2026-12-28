// secure.js — Firebase sign-in, authenticated DB requests, and loading of encrypted voter data.
(function () {
  'use strict';
  const API_KEY = 'AIzaSyAjX3UyHiXLAyv001F-_P3T9EicozgZmOw'; // public identifier; access is enforced by database rules
  const DB = 'https://dronadula-panchayat-default-rtdb.asia-southeast1.firebasedatabase.app';
  const USER_DOMAIN = '@dronadula.app'; // username "ward3" signs in as ward3@dronadula.app
  const TOKEN_KEY = 'dronadula_refresh_v1';
  const rawFetch = window.fetch.bind(window);
  let idToken = '', expires = 0, refreshToken = localStorage.getItem(TOKEN_KEY) || '', session = null;
  window.getCurrentAuthSession = () => session;

  async function post(url, body, form) {
    const r = await rawFetch(`${url}?key=${API_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
      body: form ? new URLSearchParams(body) : JSON.stringify(body)
    });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error((j.error && j.error.message) || 'HTTP ' + r.status), { status: r.status });
    return j;
  }
  function keep(t, r, sec) {
    idToken = t; refreshToken = r; expires = Date.now() + (Number(sec) - 60) * 1000;
    localStorage.setItem(TOKEN_KEY, r);
  }
  async function token() {
    if (idToken && Date.now() < expires) return idToken;
    const j = await post('https://securetoken.googleapis.com/v1/token', { grant_type: 'refresh_token', refresh_token: refreshToken }, true);
    keep(j.id_token, j.refresh_token, j.expires_in);
    return idToken;
  }

  // Every database request carries the sign-in token; a rejected request is an error, never a silent success.
  window.fetch = async function (input, init) {
    const url = String(input);
    if (!url.startsWith(DB + '/')) return rawFetch(input, init);
    const u = new URL(url);
    u.searchParams.set('auth', await token());
    const res = await rawFetch(u.toString(), init);
    if (!res.ok) {
      if (init && init.method && typeof window.showToast === 'function') window.showToast('NOT saved to cloud (kept on this phone)');
      throw new Error('Database HTTP ' + res.status);
    }
    return res;
  };
  const dbGet = async p => (await window.fetch(`${DB}/${p}.json`)).json();

  function addScript(src) {
    return new Promise((ok, bad) => {
      const s = document.createElement('script');
      s.src = src; s.onload = ok; s.onerror = () => bad(new Error('Could not load ' + src));
      document.body.appendChild(s);
    });
  }

  async function loadApp(uid) {
    // Only the owner can read the key; the database rules refuse every other account.
    session = { uid, username: 'owner', name: 'Owner', role: 'admin', scope: 'all' };
    let secret;
    try { secret = await dbGet('secrets/dataKey'); }
    catch (e) { session = null; throw new Error('This app is private. Access denied.'); }

    const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(secret), c => c.charCodeAt(0)), 'AES-GCM', false, ['decrypt']);
    const enc = new Uint8Array(await (await rawFetch('data.enc', { cache: 'no-cache' })).arrayBuffer());
    const gz = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: enc.slice(0, 12) }, key, enc.slice(12));
    const code = await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    window.RAW_VOTERS = []; window.VOTER_PHOTOS = {};
    const blob = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    await addScript(blob); URL.revokeObjectURL(blob);

    await addScript('app.js?v=3');
    document.dispatchEvent(new Event('DOMContentLoaded')); // app.js waits for this event, which has already fired
    for (const f of ['search-fix.js?v=5', 'features-v3.js?v=7', 'contestants-info.js?v=5']) await addScript(f);
  }

  function signOut() { localStorage.removeItem(TOKEN_KEY); location.reload(); }

  function gate() {
    document.body.insertAdjacentHTML('beforeend', `
      <div id="auth-gate" class="fixed inset-0 z-50 bg-slate-900 flex items-center justify-center p-4">
        <form id="auth-form" class="w-full max-w-sm bg-white rounded-2xl p-5 space-y-3">
          <h2 class="text-lg font-extrabold text-center">ద్రోణాదుల పంచాయతీ ఓటర్లు</h2>
          <input id="auth-username" autocomplete="username" required placeholder="Username" class="w-full px-3 py-2 rounded-xl border border-slate-300" />
          <input id="auth-password" type="password" autocomplete="current-password" required placeholder="Password" class="w-full px-3 py-2 rounded-xl border border-slate-300" />
          <p id="auth-error" class="text-xs font-semibold text-rose-600"></p>
          <button id="auth-submit" class="w-full py-2.5 rounded-xl bg-indigo-700 text-white font-bold">Sign In</button>
        </form>
      </div>`);
    const el = id => document.getElementById(id);
    const enter = async (uid) => {
      el('auth-submit').disabled = true; el('auth-error').textContent = 'Loading voter list…';
      await loadApp(uid);
      el('auth-gate').remove();
      document.getElementById('add-btn')?.insertAdjacentHTML('afterend', '<button id="logout-btn" type="button" class="px-2 py-1.5 rounded-lg bg-white/15 text-white text-xs font-bold">Exit</button>');
      el('logout-btn')?.addEventListener('click', signOut);
    };
    const fail = e => { el('auth-submit').disabled = false; el('auth-error').textContent = e.message; };

    el('auth-form').addEventListener('submit', async ev => {
      ev.preventDefault();
      try {
        const name = el('auth-username').value.trim().toLowerCase();
        const j = await post('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword',
          { email: name.includes('@') ? name : name + USER_DOMAIN, password: el('auth-password').value, returnSecureToken: true });
        keep(j.idToken, j.refreshToken, j.expiresIn);
        await enter(j.localId);
      } catch (e) { fail(e); }
    });

    if (refreshToken) (async () => {
      try {
        const t = await token();
        await enter(JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).user_id);
      } catch (e) { fail(e); }
    })();
  }

  // Remove secrets left by the old PIN login.
  localStorage.removeItem('dronadula_auth_v1'); localStorage.removeItem('dronadula_session_v1');
  gate();
})();
