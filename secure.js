// secure.js — Firebase sign-in, authenticated DB requests, and loading of encrypted voter data.
(function () {
  'use strict';
  const API_KEY = 'AIzaSyAjX3UyHiXLAyv001F-_P3T9EicozgZmOw'; // public identifier; access is enforced by database rules
  const DB = 'https://dronadula-panchayat-default-rtdb.asia-southeast1.firebasedatabase.app';
  const OWNER_UID = 'mKAnTsLI1CXzPem6BzoRw79yyn03'; // the only account that can approve or remove people (also fixed in database rules)
  const AUTH = 'https://identitytoolkit.googleapis.com/v1/accounts:';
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
      throw Object.assign(new Error('Database HTTP ' + res.status), { status: res.status });
    }
    if (init && init.method) return res;
    // Others can write to the database now, so strip characters that could inject HTML or script before the app renders them.
    return new Response(JSON.stringify(clean(await res.json())), { status: res.status, headers: { 'Content-Type': 'application/json' } });
  };
  const strip = s => s.replace(/[<>"'`]/g, '');
  function clean(v) {
    if (typeof v === 'string') return strip(v);
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [strip(k), clean(x)]));
    return v;
  }
  const dbGet = async p => (await window.fetch(`${DB}/${p}.json`)).json();
  const dbSend = (p, method, data) => window.fetch(`${DB}/${p}.json`, { method, body: data === undefined ? undefined : JSON.stringify(data) });
  const account = async () => (await post(AUTH + 'lookup', { idToken: await token() })).users[0];
  const sendVerification = async () => post(AUTH + 'sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: await token() });

  function addScript(src) {
    return new Promise((ok, bad) => {
      const s = document.createElement('script');
      s.src = src; s.onload = ok; s.onerror = () => bad(new Error('Could not load ' + src));
      document.body.appendChild(s);
    });
  }

  // Signed in but not approved: make sure the email is real, then queue a request for the owner.
  async function requestAccess(uid) {
    const me = await account();
    if (!me.emailVerified) {
      await sendVerification().catch(() => {});
      return 'Verify your email first: open the link we sent (check spam), then Sign In again.';
    }
    await dbSend(`requests/${uid}`, 'PUT', { email: me.email, name: (me.displayName || me.email).slice(0, 60), at: { '.sv': 'timestamp' } });
    return 'Request sent. Waiting for admin approval.';
  }

  async function loadApp(uid) {
    // The database rules give the key only to the owner and to people the owner approved.
    let secret;
    try { secret = await dbGet('secrets/dataKey'); }
    catch (e) {
      if (e.status !== 401) throw e;
      const message = await requestAccess(uid);
      idToken = ''; refreshToken = ''; localStorage.removeItem(TOKEN_KEY);
      throw new Error(message);
    }
    const owner = uid === OWNER_UID;
    const name = owner ? 'Owner' : strip((await account()).email);
    session = { uid, username: owner ? 'owner' : name, name, role: 'admin', scope: 'all' };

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

  // Owner-only panel: approve or reject sign-up requests, and remove approved admins.
  function usersPanel() {
    document.body.insertAdjacentHTML('beforeend', `
      <div id="users-panel" class="fixed inset-0 z-50 bg-slate-900/80 flex items-center justify-center p-4">
        <div class="w-full max-w-md max-h-[85vh] overflow-y-auto bg-white text-slate-800 rounded-2xl p-4 space-y-3">
          <div class="flex justify-between items-center"><h2 class="font-extrabold">Users</h2>
            <button id="users-close" type="button" class="px-3 py-1 rounded-lg bg-slate-100 text-xs font-bold">Close</button></div>
          <div id="users-list" class="space-y-2 text-sm">Loading…</div>
        </div>
      </div>`);
    document.getElementById('users-close').onclick = () => document.getElementById('users-panel').remove();
    drawUsers();
  }

  const node = (tag, cls, text) => Object.assign(document.createElement(tag), { className: cls, textContent: text || '' });

  async function drawUsers() {
    const list = document.getElementById('users-list');
    if (!list) return;
    try {
      const [requests, members] = [(await dbGet('requests')) || {}, (await dbGet('members')) || {}];
      list.textContent = '';
      const section = (title, people, buttons) => {
        list.appendChild(node('h3', 'font-bold pt-1', `${title} (${Object.keys(people).length})`));
        for (const [uid, p] of Object.entries(people)) {
          const row = node('div', 'flex items-center gap-2 border border-slate-200 rounded-xl p-2');
          const who = node('div', 'flex-1 min-w-0 break-all');
          who.append(node('div', 'font-semibold', p.name), node('div', 'text-xs text-slate-500', p.email));
          row.appendChild(who);
          for (const [label, cls, ask, run] of buttons) {
            const b = node('button', 'px-2.5 py-1 rounded-lg text-xs font-bold text-white ' + cls, label);
            b.type = 'button';
            b.onclick = async () => {
              if (!confirm(`${ask} ${p.email}?`)) return;
              b.disabled = true;
              try { await run(uid, p); } catch (e) { alert('Failed: ' + e.message); }
              drawUsers();
            };
            row.appendChild(b);
          }
          list.appendChild(row);
        }
      };
      section('Waiting for approval', requests, [
        ['Approve', 'bg-emerald-600', 'Let this person see all voters and mark them:', async (uid, p) => {
          await dbSend(`members/${uid}`, 'PUT', { email: p.email, name: p.name, at: { '.sv': 'timestamp' } });
          await dbSend(`requests/${uid}`, 'DELETE');
        }],
        ['Reject', 'bg-rose-600', 'Reject', uid => dbSend(`requests/${uid}`, 'DELETE')]
      ]);
      section('Approved admins', members, [['Remove', 'bg-rose-600', 'Remove access for', uid => dbSend(`members/${uid}`, 'DELETE')]]);
    } catch (e) { list.textContent = 'Could not load: ' + e.message; }
  }

  function gate() {
    document.body.insertAdjacentHTML('beforeend', `
      <div id="auth-gate" class="fixed inset-0 z-50 bg-slate-900 flex items-center justify-center p-4">
        <form id="auth-form" class="w-full max-w-sm bg-white rounded-2xl p-5 space-y-3">
          <h2 class="text-lg font-extrabold text-center">ద్రోణాదుల పంచాయతీ ఓటర్లు</h2>
          <input id="auth-name" autocomplete="name" maxlength="60" placeholder="Your name" class="hidden w-full px-3 py-2 rounded-xl border border-slate-300" />
          <input id="auth-username" type="email" autocomplete="username" required placeholder="Email" class="w-full px-3 py-2 rounded-xl border border-slate-300" />
          <input id="auth-password" type="password" autocomplete="current-password" required placeholder="Password" class="w-full px-3 py-2 rounded-xl border border-slate-300" />
          <p id="auth-error" class="text-xs font-semibold text-rose-600"></p>
          <button id="auth-submit" class="w-full py-2.5 rounded-xl bg-indigo-700 text-white font-bold">Sign In</button>
          <button id="auth-toggle" type="button" class="w-full text-xs font-bold text-indigo-700">New user? Sign up</button>
        </form>
      </div>`);
    const el = id => document.getElementById(id);
    let signup = false;
    const mode = on => {
      signup = on;
      el('auth-name').classList.toggle('hidden', !on); el('auth-name').required = on;
      el('auth-password').minLength = on ? 8 : 0; el('auth-password').autocomplete = on ? 'new-password' : 'current-password';
      el('auth-submit').textContent = on ? 'Sign Up' : 'Sign In';
      el('auth-toggle').textContent = on ? 'Already signed up? Sign in' : 'New user? Sign up';
      el('auth-error').textContent = '';
    };
    el('auth-toggle').onclick = () => mode(!signup);
    const enter = async (uid) => {
      el('auth-submit').disabled = true; el('auth-error').textContent = 'Loading voter list…';
      await loadApp(uid);
      el('auth-gate').remove();
      const users = uid === OWNER_UID ? '<button id="users-btn" type="button" class="px-2 py-1.5 rounded-lg bg-amber-400 text-slate-900 text-xs font-bold">Users</button>' : '';
      document.getElementById('add-btn')?.insertAdjacentHTML('afterend', users + '<button id="logout-btn" type="button" class="px-2 py-1.5 rounded-lg bg-white/15 text-white text-xs font-bold">Exit</button>');
      el('logout-btn')?.addEventListener('click', signOut);
      el('users-btn')?.addEventListener('click', usersPanel);
      if (users) dbGet('requests').then(r => { const n = Object.keys(r || {}).length; if (n && el('users-btn')) el('users-btn').textContent = `Users (${n})`; }).catch(() => {});
    };
    const fail = e => { el('auth-submit').disabled = false; el('auth-error').textContent = e.message; };

    el('auth-form').addEventListener('submit', async ev => {
      ev.preventDefault();
      el('auth-submit').disabled = true;
      try {
        const email = el('auth-username').value.trim().toLowerCase();
        const password = el('auth-password').value;
        const j = await post(AUTH + (signup ? 'signUp' : 'signInWithPassword'), { email, password, returnSecureToken: true });
        keep(j.idToken, j.refreshToken, j.expiresIn);
        if (!signup) return await enter(j.localId);
        await post(AUTH + 'update', { idToken: j.idToken, displayName: el('auth-name').value.trim() });
        await sendVerification();
        idToken = ''; refreshToken = ''; localStorage.removeItem(TOKEN_KEY);
        mode(false); el('auth-submit').disabled = false;
        el('auth-error').textContent = 'Open the link we emailed you (check spam), then Sign In to send your request.';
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
