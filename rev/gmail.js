/* Revolution, reads casting emails straight from the actor's own Gmail, in the browser.
   Nothing goes to any server but Google's. Read-only (gmail.readonly). The sign-in token lives in memory only. */
(function (root) {
  'use strict';
  const CLIENT_ID = '365186884219-a7b1couaavvaomvhendt33monn7elie5.apps.googleusercontent.com';
  const SCOPES = 'https://www.googleapis.com/auth/gmail.readonly';
  const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
  let token = null, tokenExp = 0, client = null, waiting = null;
  // iPhone/iPad home-screen apps can't receive an answer from a sign-in pop-up, so there we sign in on the full page:
  // the app goes to Google's page and Google sends the person straight back with a short-lived key in the address.
  const IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const RETURN_URL = location.origin + '/index.html';
  const SS = { get: k => { try { return sessionStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, v); } catch (e) {} } };
  // a key from an earlier full-page sign-in in this session
  (() => { const t = SS.get('rev.tok'), e = +SS.get('rev.tokExp') || 0; if (t && Date.now() < e) { token = t; tokenExp = e; } })();
  let redirectResult = null;
  // runs before anything else reads the address: pick up Google's answer and clean the address bar
  (() => {
    const h = location.hash; if (!/[#&](access_token|error)=/.test(h)) return;
    const q = new URLSearchParams(h.slice(1)); let want = ''; try { want = localStorage.getItem('rev.authState') || ''; localStorage.removeItem('rev.authState'); } catch (e) {}
    const st = q.get('state') || '';
    history.replaceState(null, '', location.pathname);
    if (!want || st.split('.')[0] !== want) { redirectResult = { error: 'The sign-in answer didn\u2019t match. Please try again.', interactive: true }; return; }
    const interactive = st.split('.')[1] === 'i';
    if (q.get('access_token')) {
      token = q.get('access_token'); tokenExp = Date.now() + ((+q.get('expires_in') || 3600) - 120) * 1000;
      SS.set('rev.tok', token); SS.set('rev.tokExp', String(tokenExp)); redirectResult = { ok: true, interactive };
    } else redirectResult = { error: q.get('error') === 'access_denied' ? 'Access wasn\u2019t allowed. Tap Connect Gmail and choose Allow.' : 'needs-tap', interactive };
  })();
  function goToGoogle(interactive, hint) {
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    try { localStorage.setItem('rev.authState', state); localStorage.setItem('rev.authTry', String(Date.now())); } catch (e) {}
    const p = new URLSearchParams({ client_id: CLIENT_ID, redirect_uri: RETURN_URL, response_type: 'token', scope: SCOPES, include_granted_scopes: 'true', state: state + '.' + (interactive ? 'i' : 's') });
    if (hint) p.set('login_hint', hint);
    if (!interactive) p.set('prompt', 'none');
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + p);
    return new Promise(() => {});                                // the page is leaving
  }

  function loadGis() {
    if (root.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    return new Promise((ok, no) => {
      const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = ok; s.onerror = () => no(new Error('Could not reach Google sign-in. Check the internet connection.'));
      document.head.appendChild(s);
    });
  }
  async function getClient() {
    await loadGis();
    if (!client) client = google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID, scope: SCOPES,
      callback: r => { const w = waiting; waiting = null; if (!w) return; if (r.error) w.no(new Error(r.error_description || r.error)); else { token = r.access_token; tokenExp = Date.now() + (r.expires_in - 120) * 1000; w.ok(token); } },
      error_callback: e => { const w = waiting; waiting = null; if (w) w.no(new Error(e && e.type === 'popup_closed' ? 'Sign-in window was closed.' : 'Sign-in did not finish.')); }
    });
    return client;
  }
  // interactive = true only from a button press (browsers block pop-ups otherwise)
  async function signIn(interactive, hint, quietOk) {
    if (token && Date.now() < tokenExp) return token;
    if (IOS) {
      if (interactive) return goToGoogle(true, hint);
      // a quiet trip to Google (no screens if already allowed), at most every 10 minutes, and only when it can't interrupt anything
      let last = 0; try { last = +localStorage.getItem('rev.authTry') || 0; } catch (e) {}
      if (quietOk && hint && Date.now() - last > 10 * 60 * 1000) return goToGoogle(false, hint);
      throw new Error('needs-tap');
    }
    const c = await getClient();
    return new Promise((ok, no) => {
      waiting = { ok, no };
      c.requestAccessToken({ prompt: interactive ? '' : 'none', login_hint: hint || undefined });
      if (!interactive) setTimeout(() => { if (waiting) { waiting = null; no(new Error('needs-tap')); } }, 15000);
    });
  }
  function signOut() { if (token) { if (root.google) try { google.accounts.oauth2.revoke(token, () => {}); } catch (e) {} else fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(token), { method: 'POST', mode: 'no-cors' }).catch(() => {}); } token = null; tokenExp = 0; SS.set('rev.tok', null); SS.set('rev.tokExp', null); }
  const ready = () => !!token && Date.now() < tokenExp;

  async function call(path) {
    if (!ready()) throw new Error('needs-tap');
    const r = await fetch(API + path, { headers: { Authorization: 'Bearer ' + token } });
    if (r.status === 401) { token = null; SS.set('rev.tok', null); throw new Error('needs-tap'); }
    if (r.status === 429 || r.status >= 500) { await new Promise(x => setTimeout(x, 1500)); const r2 = await fetch(API + path, { headers: { Authorization: 'Bearer ' + token } }); if (!r2.ok) throw new Error('Gmail is busy (' + r2.status + ')'); return r2.json(); }
    if (!r.ok) throw new Error('Gmail said ' + r.status);
    return r.json();
  }

  /* ---------- turning a Gmail message into plain text + links ---------- */
  const b64 = s => { try { const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/')); return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0))); } catch (e) { return ''; } };
  function htmlToText(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('style,script,head').forEach(n => n.remove());
    const links = [...doc.querySelectorAll('a[href]')].map(a => ({ href: a.getAttribute('href'), text: a.textContent.trim() })).filter(l => /^https?:/i.test(l.href));
    doc.querySelectorAll('br').forEach(n => n.replaceWith('\n'));
    doc.querySelectorAll('p,div,tr,li,h1,h2,h3,h4,table').forEach(n => n.append('\n'));
    doc.querySelectorAll('td,th').forEach(n => n.append(' | '));
    doc.querySelectorAll('a[href]').forEach(a => { const h = a.getAttribute('href'); if (/^https?:/i.test(h) && !a.textContent.includes(h)) a.append(' (' + h + ')'); });
    return { text: doc.body ? doc.body.textContent : '', links };
  }
  function walk(part, out) {
    if (!part) return;
    const mt = part.mimeType || '';
    if (part.body && part.body.data) {
      if (mt === 'text/plain' && !out.plain) out.plain = b64(part.body.data);
      if (mt === 'text/html' && !out.html) out.html = b64(part.body.data);
    }
    (part.parts || []).forEach(p => walk(p, out));
  }
  const hdr = (m, n) => ((m.payload.headers || []).find(h => h.name.toLowerCase() === n) || {}).value || '';
  function toMsg(m) {
    const out = {}; walk(m.payload, out);
    let text = '', links = [];
    if (out.html) { const h = htmlToText(out.html); text = h.text; links = h.links; }
    if (!text.trim() && out.plain) text = out.plain;
    if (out.plain) (out.plain.match(/https?:\/\/[^\s)>\]"']+/g) || []).forEach(u => { if (!links.some(l => l.href === u)) links.push({ href: u, text: '' }); });
    const from = hdr(m, 'from'), fm = from.match(/^\s*"?([^"<]*)"?\s*<([^>]+)>/);
    const rt = hdr(m, 'reply-to'), rtm = rt.match(/<([^>]+)>/);
    return { id: m.id, threadId: m.threadId, from: fm ? fm[2] : from, fromName: fm ? fm[1].trim() : '', replyTo: rtm ? rtm[1] : rt, subject: hdr(m, 'subject'), date: +m.internalDate, text, links };
  }

  // the search sent to the actor's own Gmail: casting sites + the agencies they listed
  function query(profile, days) {
    const P = root.RevParse, senders = Object.keys(P.SENDERS).filter(k => P.isOn(profile, k)).reduce((l, k) => l.concat(P.SENDERS[k]), [])
      .concat(...(profile.agencies || []).map(a => a.matches || [a.match].concat(a.also || [])))
      .concat((profile.extraSenders || []));
    // agencies are also found by name, since many send notices through a booking service with its own address
    const names = (profile.agencies || []).map(a => String(a.name || '').replace(/^the\s+/i, '').replace(/["{}()]/g, '').trim()).filter(n => n.length > 2).map(n => 'from:"' + n + '"');
    return `newer_than:${days || 10}d -in:sent -in:drafts -in:trash {${[...new Set(senders.filter(Boolean))].map(s => 'from:' + s).concat(names).join(' ')}}`;
  }
  async function fetchNew(profile, seen, days) {
    const ids = []; let page = '';
    do {
      const r = await call('/messages?maxResults=100&q=' + encodeURIComponent(query(profile, days)) + (page ? '&pageToken=' + page : ''));
      (r.messages || []).forEach(m => ids.push(m.id)); page = r.nextPageToken || '';
    } while (page && ids.length < 300);
    const fresh = ids.filter(id => !seen.has(id)), msgs = [];
    for (let i = 0; i < fresh.length; i += 8) {                 // a few at a time, gently
      const got = await Promise.all(fresh.slice(i, i + 8).map(id => call('/messages/' + id + '?format=full').then(toMsg).catch(() => null)));
      got.forEach(m => m && msgs.push(m));
    }
    return msgs.sort((a, b) => a.date - b.date);
  }
  async function whoAmI() { return (await call('/profile')).emailAddress; }
  const openUrl = (threadId, email) => 'https://mail.google.com/mail/' + (email ? '?authuser=' + encodeURIComponent(email) : '') + '#all/' + threadId;

  root.RevGmail = { signIn, signOut, ready, fetchNew, whoAmI, openUrl, query, toMsg, redirectResult: () => redirectResult, IOS };
})(window);
