/* Revolution, the parts that make the engine anyone's: profile + setup, Gmail intake, the "New from email" inbox,
   safe updates (schema migrations + automatic backup), and feedback. Loaded before the engine script. */
(function (root) {
  'use strict';
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const FEEDBACK = 'revolution.selftape@gmail.com';

  /* ================= safe updates ================= */
  // Every saved thing lives under "st3." (the engine) or "rev." (this layer). Before a new version touches anything,
  // the old data is copied aside; migrations run in order and never delete what they don't understand.
  const SCHEMA = 2;
  const MIGRATIONS = {
    1: () => { /* first Open Edition schema: nothing to convert yet */ },
    2: () => {                                    // v1.1: several agents per agency + chosen casting sources
      const p = LS.get('rev.profile', null); if (!p) return;
      (p.agencies || []).forEach(a => { if (!a.agents) a.agents = a.email || a.contact ? [{ name: a.contact || '', email: a.email || '' }] : []; finishAgency(a); });
      const also = new Set([].concat(...(p.agencies || []).map(a => a.also || [])));
      p.extraSenders = (p.extraSenders || []).filter(x => !also.has(x));
      if (!p.sources) p.sources = Object.assign({}, RevParse.DEFAULT_ON);
      LS.set('rev.profile', p);
    }
  };
  // what an agency's emails can come from: each agent's address (or their company domain) plus any extra addresses
  function finishAgency(a) {
    a.agents = (a.agents || []).filter(x => x.name || x.email);
    a.contact = (a.agents[0] || {}).name || ''; a.email = (a.agents[0] || {}).email || '';
    a.matches = [...new Set(a.agents.map(x => matchFrom(x.email)).concat(a.also || []).filter(Boolean))];
    a.match = a.matches[0] || '';
    return a;
  }
  function snapshot() {
    const out = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (/^(st3|rev)\./.test(k) && k !== 'rev.backup') out[k] = localStorage.getItem(k); }
    return out;
  }
  function backupNow(why) {
    const b = { at: Date.now(), why, version: root.APP_VERSION || '', data: snapshot() };
    const list = LS.get('rev.backup', []).filter(x => x && x.data); list.unshift(b);
    while (list.length > 3) list.pop();
    if (!LS.set('rev.backup', list)) LS.set('rev.backup', [b]);   // storage tight: keep just the newest
  }
  function restore(b) { Object.keys(b.data || {}).forEach(k => { if (/^(st3|rev)\./.test(k)) localStorage.setItem(k, b.data[k]); }); }
  function migrate(appVersion) {
    const have = LS.get('rev.schema', 0), lastVer = LS.get('rev.lastVer', '');
    if (lastVer && lastVer !== appVersion) backupNow('before ' + appVersion);
    if (have < SCHEMA) {
      if (have) backupNow('before data update ' + have + '→' + SCHEMA);
      for (let v = have + 1; v <= SCHEMA; v++) { try { MIGRATIONS[v] && MIGRATIONS[v](); } catch (e) { LS.set('rev.lastError', 'migration ' + v + ': ' + e.message); } }
      LS.set('rev.schema', SCHEMA);
    }
    LS.set('rev.lastVer', appVersion);
    reloadProfile();
  }
  function exportFile() {
    const blob = new Blob([JSON.stringify({ app: 'Revolution', at: new Date().toISOString(), version: root.APP_VERSION, data: snapshot() }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'Revolution backup ' + new Date().toISOString().slice(0, 10) + '.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  async function importFile(f) {
    const j = JSON.parse(await f.text()); if (j.app !== 'Revolution' || !j.data) throw new Error('That isn’t a Revolution backup file.');
    backupNow('before restoring a file'); restore(j); location.reload();
  }

  /* ================= profile ================= */
  const DEF = { name: '', height: '', city: '', gender: '', ageMin: '', ageMax: '', union: '', agencies: [], gmail: '', signOff: 'Best,', camera: 'phone', checkEvery: 15, extraSenders: [], sources: null };
  let profile = Object.assign({}, DEF, LS.get('rev.profile', {}));
  const reloadProfile = () => { profile = Object.assign({}, DEF, LS.get('rev.profile', {})); if (!profile.sources) profile.sources = Object.assign({}, RevParse.DEFAULT_ON); };
  reloadProfile();
  const saveProfile = () => LS.set('rev.profile', profile);
  const slateDefault = () => [profile.name, profile.height, profile.city].filter(Boolean).join(', ');
  const isSetUp = () => !!(profile.name && LS.get('rev.setupDone', false));
  function agencyFor(sourceOrEmail) {
    const s = String(sourceOrEmail || '').toLowerCase();
    for (const a of profile.agencies || []) {
      const ag = (a.agents || []).find(x => x.email && s.includes(x.email.toLowerCase()));
      if (ag) return { name: a.name, contact: ag.name, email: ag.email };
      if ((a.name && s.includes(a.name.toLowerCase())) || (a.matches || []).some(m => s.includes(m))) return a;
    }
    return null;
  }
  const matchFrom = email => { const e = String(email || '').trim().toLowerCase(); const d = e.split('@')[1] || ''; return /^(gmail|yahoo|hotmail|outlook|icloud|aol|me|live|msn)\./.test(d) ? e : d; };

  /* ================= setup screen ================= */
  function agencyRow(a, i) {
    const agents = (a.agents && a.agents.length ? a.agents : [{ name: a.contact || '', email: a.email || '' }]);
    return `<div class="card" data-ag="${i}" style="padding:12px"><label class="f">Agency name</label><input data-k="name" value="${esc(a.name)}" placeholder="e.g. The Belle Agency">
      <label class="f">Agents who send you auditions</label>
      ${agents.map((x, j) => `<div class="row" data-agent="${j}" style="flex-wrap:nowrap;margin-top:6px"><input data-a="name" value="${esc(x.name)}" placeholder="First name" style="flex:1 1 35%"><input data-a="email" type="email" value="${esc(x.email)}" placeholder="their@email.com" style="flex:1 1 65%"></div>`).join('')}
      <button class="ghost small" data-addagent style="margin-top:6px">+ Add another agent</button>
      <label class="f">Other addresses this agency's notices come from (optional)</label><input data-k="also" value="${esc((a.also || []).join(', '))}" placeholder="e.g. agencypro4.com">
      <button class="ghost small" data-rm style="margin-top:8px">Remove this agency</button></div>`;
  }
  function sourcesHtml() {
    const note = { backstage: 'Job alerts and invites from Backstage. You look at each one before it goes on your list.', facebook: 'Posts from casting and extras groups. In Facebook, open each group, tap Notifications and choose All posts, so they arrive by email. Revolution only shows posts that mention casting, extras, auditions or paid work, and you decide on each one.' };
    return RevParse.SOURCES.map(x => `<label class="srcrow" style="display:flex;gap:10px;align-items:flex-start;margin:10px 0"><input type="checkbox" data-src="${x.key}" ${RevParse.isOn(profile, x.key) ? 'checked' : ''} style="width:22px;height:22px;flex:none;margin-top:2px"><span><b>${esc(x.name === 'Facebook group' ? 'Facebook groups' : x.name)}</b>${note[x.key] ? `<br><span class="small dim">${note[x.key]}</span>` : ''}</span></label>`).join('');
  }
  function renderSetup() {
    const el = document.getElementById('setup'), p = profile;
    el.innerHTML = `<div class="row"><h1 class="grow">${isSetUp() ? 'Your details' : 'Welcome to Revolution'}</h1>${isSetUp() ? '<button class="ghost" id="suBack">‹ Today</button>' : ''}</div>
      <p class="dim">${isSetUp() ? 'Change anything here, your auditions and tapes stay as they are.' : 'Enter this once (<a href="start.html" target="_blank" rel="noopener">step-by-step guide</a>). It fills your slates, file names and thank-you notes. It stays on this device (and, if you turn on sync later, in your own Google Drive). Nobody else sees it.'}</p>
      <h2>You</h2>
      <label class="f">Name as you slate it</label><input id="pName" value="${esc(p.name)}" placeholder="First Last">
      <div class="row"><div class="grow"><label class="f">Height</label><input id="pHeight" value="${esc(p.height)}" placeholder="5'10&quot;"></div><div class="grow"><label class="f">City you work from</label><input id="pCity" value="${esc(p.city)}" placeholder="Chicago, IL"></div></div>
      <div class="row"><div class="grow"><label class="f">Roles you go out for</label><select id="pGender"><option value="">Any (don't flag)</option><option value="male"${p.gender === 'male' ? ' selected' : ''}>Men's roles</option><option value="female"${p.gender === 'female' ? ' selected' : ''}>Women's roles</option></select></div>
      <div class="grow"><label class="f">Playing age</label><div class="row" style="flex-wrap:nowrap"><input id="pAgeMin" type="number" min="1" max="99" value="${esc(p.ageMin)}" placeholder="25"><span>–</span><input id="pAgeMax" type="number" min="1" max="99" value="${esc(p.ageMax)}" placeholder="40"></div></div></div>
      <label class="f">Union status</label><select id="pUnion"><option value="">Choose</option><option value="non-union"${p.union === 'non-union' ? ' selected' : ''}>Non-union</option><option value="sag-e"${p.union === 'sag-e' ? ' selected' : ''}>SAG-AFTRA eligible</option><option value="sag"${p.union === 'sag' ? ' selected' : ''}>SAG-AFTRA</option></select>
      <p class="small dim">Playing age and roles are only used to put a small “check this” flag on requests that look like they're for someone else. Nothing is ever hidden or declined for you.</p>
      <h2>Where your auditions come from</h2>
      <p class="small dim">Tick every place that emails you auditions. You can change this any time in the menu under Your details.</p>
      <div id="srcList">${sourcesHtml()}</div>
      <h2>Agencies</h2>
      <p class="small dim">Add every agent who sends you work. Thank-you notes go to whoever sent that audition.</p>
      <div id="agList">${(p.agencies.length ? p.agencies : [{ agents: [{}] }]).map(agencyRow).join('')}</div>
      <button class="ghost small" id="agAdd">+ Add another agency</button>
      <h2>Notes &amp; filming</h2>
      <label class="f">How you sign emails</label><input id="pSign" value="${esc(p.signOff)}" placeholder="Best,">
      <input id="pCam" type="hidden" value="phone"><p class="small dim">Films with this device's camera. (Separate cameras like a DJI Pocket 3 come with the desktop helper.)</p>
      <label class="f">Anyone else who emails you auditions directly (optional, separate with commas)</label><input id="pExtra" value="${esc((p.extraSenders || []).join(', '))}" placeholder="e.g. a casting director who emails you directly">
      <p id="suMsg" class="msg" hidden></p>
      <button class="primary" id="suSave" style="margin-top:16px;width:100%">${isSetUp() ? 'Save' : 'Next: connect Gmail ›'}</button>`;
    const collect = () => {
      const v = id => document.getElementById(id).value.trim();
      const ags = [...el.querySelectorAll('[data-ag]')].map(c => { const g = k => c.querySelector(`[data-k="${k}"]`).value.trim();
          const agents = [...c.querySelectorAll('[data-agent]')].map(r => ({ name: r.querySelector('[data-a="name"]').value.trim(), email: r.querySelector('[data-a="email"]').value.trim() }));
          return finishAgency({ name: g('name'), agents, also: g('also').split(',').map(s => s.trim().replace(/^@/, '')).filter(Boolean) }); })
        .filter(a => a.name || a.agents.length);
      const sources = {}; el.querySelectorAll('[data-src]').forEach(b => sources[b.dataset.src] = b.checked);
      Object.assign(profile, { name: v('pName'), height: v('pHeight'), city: v('pCity'), gender: v('pGender'), ageMin: +v('pAgeMin') || '', ageMax: +v('pAgeMax') || '', union: v('pUnion'), agencies: ags,
        signOff: v('pSign') || 'Best,', camera: v('pCam'), sources, extraSenders: v('pExtra').split(',').map(s => s.trim().replace(/^@/, '')).filter(Boolean) });
    };
    el.querySelector('#agAdd').onclick = () => { collect(); profile.agencies.push({ agents: [{}] }); renderSetup(); };
    el.querySelectorAll('[data-addagent]').forEach(b => b.onclick = () => { collect(); const i = +b.closest('[data-ag]').dataset.ag; if (!profile.agencies[i]) profile.agencies[i] = { agents: [] }; profile.agencies[i].agents.push({ name: '', email: '' }); renderSetup(); });
    el.querySelectorAll('[data-rm]').forEach((b, i) => b.onclick = () => { collect(); profile.agencies.splice(i, 1); renderSetup(); });
    const back = el.querySelector('#suBack'); if (back) back.onclick = () => { root.renderToday(); root.show('today'); };
    el.querySelector('#suSave').onclick = () => {
      collect();
      const m = el.querySelector('#suMsg');
      if (!profile.name) { m.hidden = false; m.textContent = 'Please add your name, it goes on every slate.'; return; }
      saveProfile();
      if (root.opts) { root.opts.mode = profile.camera; root.saveAll(); }
      if (!isSetUp()) { LS.set('rev.setupDone', true); renderConnect(); return; }
      root.renderToday(); root.show('today');
    };
  }
  function renderConnect() {
    const el = document.getElementById('setup');
    el.innerHTML = `<h1>Connect your Gmail</h1>
      <p>Revolution reads <b>only</b> casting emails from the places you picked (${esc(RevParse.SOURCES.filter(x => RevParse.isOn(profile, x.key)).map(x => x.name === 'Facebook group' ? 'Facebook groups' : x.name).concat(profile.agencies.length ? ['your agents'] : []).join(', '))}) and turns them into your audition list.</p>
      <div class="card"><p class="small">🔒 <b>Read-only.</b> It can't send, delete or change anything in your email.</p>
      <p class="small">📱 <b>Stays on your device.</b> Emails are read by the app on this device and never sent to any other server, not ours, not anyone's.</p>
      <p class="small">🤖 <b>No AI.</b> Plain, fixed rules read each email. Nothing is analyzed, stored or watched by anyone.</p>
      <p class="small">↩️ You can disconnect any time here, or at myaccount.google.com › Security › Third-party connections.</p></div>
      <p class="small dim">While Revolution is in testing, Google shows a “Google hasn't verified this app” screen. Tap <b>Continue</b>, that's expected for test versions.</p>
      <button class="primary" id="gConnect" style="width:100%;margin-top:12px">Connect Gmail</button>
      <p id="gMsg" class="msg" hidden></p>
      <button class="ghost small" id="gLater" style="margin-top:10px">Skip for now, I'll add auditions by hand</button>`;
    el.querySelector('#gConnect').onclick = async () => {
      const m = el.querySelector('#gMsg'); m.hidden = false; m.textContent = 'Opening Google…';
      try { await RevGmail.signIn(true, profile.gmail); profile.gmail = await RevGmail.whoAmI(); saveProfile(); m.textContent = '✓ Connected as ' + profile.gmail + '. Looking for auditions…'; await check(true); root.renderToday(); root.show('today'); }
      catch (e) { m.textContent = 'That didn’t finish: ' + e.message + ' Try again, or skip for now.'; }
    };
    el.querySelector('#gLater').onclick = () => { root.renderToday(); root.show('today'); };
  }
  function openSetup() { renderSetup(); root.show('setup'); }

  /* ================= Gmail intake ================= */
  let checking = false;
  const seen = new Set(LS.get('rev.seen', []));
  const saveSeen = () => LS.set('rev.seen', [...seen].slice(-3000));
  // emails passed over as "not a casting email" are remembered separately, so they get a second look
  // whenever the actor changes their sources or agencies (or asks to look again)
  let ignored = new Set(LS.get('rev.ignored', []));
  const saveIgnored = () => LS.set('rev.ignored', [...ignored].slice(-3000));
  const sourcesSig = () => JSON.stringify([profile.sources, (profile.agencies || []).map(a => [a.name, a.matches, (a.agents || []).map(x => x.email)]), profile.extraSenders, profile.gender, profile.ageMin, profile.ageMax]);
  function lookAgain() { ignored.forEach(id => seen.delete(id)); ignored = new Set(); saveIgnored(); saveSeen(); LS.set('rev.sig', ''); }
  let inbox = LS.get('rev.inbox', []);                     // waiting for one tap: [{ msgId, threadId, kind, item, roles, flags, missing, subject, fromName, date }]
  const saveInbox = () => LS.set('rev.inbox', inbox);
  const line = t => { const e = document.getElementById('syncLine'); if (e) e.innerHTML = t; };

  // parsed item → the engine's audition record
  function toAud(r, msg, roleName) {
    const it = Object.assign({}, r.item);
    const role = roleName || it.role || '';
    if (r.kind === 'lead') { it.task = 'lead'; it.photoNote = 'Follow the post: submit how it asks (photos, a message, a form or a tape)'; }
    const p = {
      id: 'gm-' + msg.id + (roleName ? '-' + roleName.replace(/\W+/g, '').toLowerCase() : ''), project: it.project, role, source: it.source, due: it.due, shoot: it.shoot,
      platform: it.platform, uploadUrl: it.uploadUrl, formUrl: it.formUrl, wardrobe: it.wardrobe, framing: it.framing, direction: it.direction, character: it.character || (r.roles || []).filter(x => x.name === roleName).map(x => x.desc).join(''),
      sides: '', slate: it.slate, slateText: String(it.slateText || slateDefault()).replace('{role}', role), slateFraming: '', rateInfo: it.rateInfo, notes: it.slateNotes || '',
      takes: it.takes, maxMB: it.maxMB, agentEmail: it.agentEmail || '', agentName: it.agentName || '', castingName: it.castingName || '', task: it.task || '', photoNote: it.photoNote || '',
      fileName: it.fileNamePattern ? it.fileNamePattern.replace(/ROLE/i, role.toUpperCase().replace(/\W+/g, '_')).replace(/NAME/i, (profile.name.split(' ').pop() || '').toUpperCase()) : '',
      mailThread: msg.threadId, needsSides: !it.task && r.kind !== 'lead', order: 999
    };
    if (r.item.media === 'audio') p.media = 'audio';
    return p;
  }
  // an agent's heads-up and the casting site's own notice are the same job: fold them together
  function addOrMerge(p) {
    const k = RevParse.mergeKey(p), auds = root.getAuds();
    const twin = auds.find(a => a.status === 'todo' && RevParse.mergeKey(a) === k && !a.task === !p.task && (!a.role || !p.role || /your role|principal/i.test(a.role + p.role) || a.role === p.role));
    if (twin) { const merged = RevParse.merge(twin, p); merged.id = twin.id; root.takeIn([merged]); return 'merged'; }
    root.takeIn([p]); return 'added';
  }
  // requests that aren't worth showing: open-ended ones that have gone stale, and site blasts plainly meant for someone else.
  // (Anything from the actor's own agent is always shown, with a note, since agents already picked them.)
  function notForYou(x) {
    const age = Date.now() - (x.date || 0), noDue = !(x.item && x.item.due);
    if (noDue && x.kind !== 'avail' && age > (x.asap ? 3 : 5) * 864e5) return true;
    const site = x.site != null ? x.site : !agencyFor((x.item && x.item.source) || x.fromName);
    if (site && (x.flags || []).some(f => /^asks for (women|men)$/.test(f))) return true;
    if (site && (x.flags || []).some(f => /^age range/.test(f)) && profile.ageMin && profile.ageMax) return true;
    if (x.kind === 'avail' && age > 5 * 864e5) return true;
    return false;
  }
  function triage(r, msg) {
    if (r.kind === 'ignore') return null;
    if (notForYou({ kind: r.kind, item: r.item, flags: r.flags, site: r.site, asap: r.asap, date: msg.date })) return null;
    const base = { msgId: msg.id, threadId: msg.threadId, kind: r.kind, site: !!r.site, asap: !!r.asap, item: r.item, roles: r.roles || [], flags: r.flags || [], missing: r.missing || [], subject: msg.subject, fromName: msg.fromName || msg.from, date: msg.date, timeGuessed: !!r.timeGuessed, updated: !!r.updated };
    // sure enough to go straight on the list: a tape/photo request with a deadline, one role, nothing that looks off
    const sure = (r.kind === 'tape' || r.kind === 'photos') && r.item.due && !(r.flags || []).length && (r.roles || []).length <= 1 && new Date(r.item.due) > Date.now();
    if (sure) { const how = addOrMerge(toAud(r, msg)); return { auto: how }; }
    if (r.item && r.item.due && new Date(r.item.due) < Date.now() - 6 * 36e5) return null;   // long past: nothing to do
    if (r.kind === 'tape' && !r.item.due) {                                                      // e.g. a site notice with no date: fold into a twin if there is one
      const k = RevParse.mergeKey(r.item); if (root.getAuds().some(a => a.status === 'todo' && RevParse.mergeKey(a) === k)) { addOrMerge(toAud(r, msg)); return { auto: 'merged' }; }
    }
    inbox = inbox.filter(x => x.msgId !== msg.id); inbox.push(base); return { review: true };
  }
  async function check(manual) {
    if (checking || !isSetUp()) return; checking = true;
    try {
      if (!RevGmail.ready()) {
        const onToday = !document.getElementById('today').hidden && !root.isRunning();
        try { await RevGmail.signIn(!!manual, profile.gmail, onToday); }
        catch (e) { line(profile.gmail ? 'Tap ↻ to check Gmail for new auditions' : 'Gmail isn’t connected · <a href="#" id="connNow">connect</a>'); const c = document.getElementById('connNow'); if (c) c.onclick = ev => { ev.preventDefault(); renderConnect(); root.show('setup'); }; checking = false; return; }
      }
      if (!profile.gmail) { try { profile.gmail = await RevGmail.whoAmI(); saveProfile(); } catch (e) {} }
      line('Checking Gmail…');
      let days = seen.size ? 10 : 21;
      if (LS.get('rev.sig', '') !== sourcesSig()) { ignored.forEach(id => seen.delete(id)); ignored = new Set(); days = 21; }
      const msgs = await RevGmail.fetchNew(profile, seen, days);
      let added = 0, review = 0, merged = 0;
      for (const m of msgs) {
        seen.add(m.id);
        let r; try { r = RevParse.parseEmail(m, profile); } catch (e) { LS.set('rev.lastError', 'parse: ' + e.message); continue; }
        if (r.kind === 'ignore') { ignored.add(m.id); continue; }
        const t = triage(r, m); if (!t) continue;
        if (t.auto === 'added') added++; else if (t.auto === 'merged') merged++; else if (t.review) review++;
      }
      saveSeen(); saveIgnored(); saveInbox(); LS.set('rev.lastCheck', Date.now()); LS.set('rev.sig', sourcesSig());
      line(`✓ Gmail checked ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${added ? ' · ' + added + ' new' : ''}${review ? ' · ' + review + ' to look at' : ''}${!added && !review ? ' · nothing new' : ''}`);
      if (added && root.Notification && Notification.permission === 'granted' && document.hidden) try { new Notification('Revolution', { body: added + ' new audition' + (added > 1 ? 's' : ''), icon: 'icon.png' }); } catch (e) {}
      if (!root.isRunning()) root.renderToday();
    } catch (e) {
      LS.set('rev.lastError', 'check: ' + e.message);
      const at = LS.get('rev.lastCheck', 0);
      line(navigator.onLine === false ? 'Offline, showing your saved list.' : e.message === 'needs-tap' ? 'Tap ↻ to check Gmail' : 'Couldn’t check Gmail just now' + (at ? ' (last checked ' + new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ')' : ''));
    }
    checking = false;
  }

  /* ================= "New from email" card ================= */
  function renderInbox() {
    const box = document.getElementById('inboxBox'); if (!box) return; box.textContent = '';
    inbox = inbox.filter(x => !(x.item && x.item.due && new Date(x.item.due) < Date.now() - 24 * 36e5) && !notForYou(x));
    if (!inbox.length) return;
    const h = document.createElement('h2'); h.textContent = 'New from email · ' + inbox.length; box.append(h);
    inbox.slice().sort((a, b) => b.date - a.date).forEach(x => {
      const it = x.item || {}, c = document.createElement('div'); c.className = 'card';
      const kindTxt = { tape: '🎬 Self-tape request', photos: '📸 Photos + form', avail: '📅 Availability check', lead: '📣 Casting call' }[x.kind] || 'Email';
      const why = [].concat(x.flags.map(f => '⚠️ ' + f), x.missing.map(m => '❔ No ' + m + ' found'), x.timeGuessed ? ['🕔 No time given, set to 5 PM'] : [], x.updated ? ['🔁 Casting updated this request'] : []);
      c.innerHTML = `<div class="kicker">${kindTxt} · ${esc(x.fromName)}</div><h3>${esc(it.project || x.subject)}</h3>
        ${it.due ? `<span class="pill">Due ${esc(new Date(it.due).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span>` : ''}${it.platform ? `<span class="pill">${esc(it.platform)}</span>` : ''}
        ${it.shoot ? `<p class="small dim">📅 ${esc(it.shoot)}</p>` : ''}${x.kind === 'lead' && it.direction ? `<p class="small">${esc(it.direction)}</p>` : ''}${it.rateInfo ? `<p class="small dim">💵 ${esc(it.rateInfo)}</p>` : ''}
        ${why.length ? `<p class="small" style="color:var(--me)">${why.map(esc).join('<br>')}</p>` : ''}
        ${x.kind === 'tape' && x.roles.length > 1 ? `<p class="small">Which role${'s'}? Tap each one you're taping:</p><div class="chips">${x.roles.map((r, i) => `<button class="chip" data-role="${i}" title="${esc(r.desc)}">${esc(r.name)}</button>`).join('')}</div>` : ''}
        ${!it.due && x.kind !== 'avail' && x.kind !== 'lead' ? `<label class="f">Deadline</label><input type="datetime-local" data-due>` : ''}
        <div class="row" style="margin-top:10px;gap:8px">${x.kind === 'avail' ? '' : `<button class="primary small" data-add>${x.kind === 'lead' ? 'I\'m submitting: add it' : 'Add to my list'}</button>`}${x.kind === 'lead' && it.uploadUrl ? `<a class="btn ghost small" href="${esc(it.uploadUrl)}" target="_blank" rel="noopener">Open the post</a>` : ''}
        <a class="btn ghost small" href="${esc(RevGmail.openUrl(x.threadId, profile.gmail))}" target="_blank" rel="noopener">Open the email</a><button class="ghost small" data-no>${x.kind === 'avail' ? 'Got it' : 'Not for me'}</button></div>`;
      const picked = new Set();
      c.querySelectorAll('[data-role]').forEach(b => b.onclick = () => { const i = +b.dataset.role; picked.has(i) ? picked.delete(i) : picked.add(i); b.setAttribute('aria-pressed', picked.has(i)); });
      const add = c.querySelector('[data-add]');
      if (add) add.onclick = () => {
        const d = c.querySelector('[data-due]'); if (d && d.value) x.item.due = d.value;
        const msg = { id: x.msgId, threadId: x.threadId }, r = { item: x.item, roles: x.roles, kind: x.kind };
        if (x.roles.length > 1) { if (!picked.size) return alert('Tap the role (or roles) you want to tape first.'); [...picked].forEach(i => addOrMerge(Object.assign(toAud(r, msg, x.roles[i].name), { groupTitle: x.item.project + ' · ' + x.roles[i].name }))); }
        else addOrMerge(toAud(r, msg));
        inbox = inbox.filter(y => y !== x); saveInbox(); root.renderToday();
      };
      c.querySelector('[data-no]').onclick = () => { inbox = inbox.filter(y => y !== x); saveInbox(); renderInbox(); };
      box.append(c);
    });
  }

  /* ================= sides for requests that came by email ================= */
  function sidesNeed(u, el) {
    if (!el) return;
    el.innerHTML = `<div class="req"><span class="ic">📄</span><div><b>Sides</b><span class="v">${u.platform === 'Casting Networks' ? 'They’re on Casting Networks, download them there, then add them here.' : 'Add the script so the prompter and reader can run. No lines (physical/improv)? Just go.'}</span>
      <div class="row" style="margin-top:6px;gap:6px">${u.uploadUrl ? `<a class="btn ghost small" href="${esc(u.uploadUrl)}" target="_blank" rel="noopener">Open ${esc(u.platform || 'the request')}</a>` : ''}${u.mailThread ? `<a class="btn ghost small" href="${esc(RevGmail.openUrl(u.mailThread, profile.gmail))}" target="_blank" rel="noopener">Open the email</a>` : ''}
      <button class="ghost small" data-sf>Choose file</button><button class="ghost small" data-sp>Paste</button><button class="ghost small" data-sn>No lines</button><input type="file" accept=".pdf,.docx,.txt,.md,application/pdf,text/plain" hidden></div>
      <textarea hidden placeholder="Paste the sides here" style="margin-top:6px"></textarea><button class="primary small" data-ss hidden style="margin-top:6px">Use these sides</button><p class="small msg" hidden></p></div></div>`;
    const f = el.querySelector('input[type=file]'), ta = el.querySelector('textarea'), ss = el.querySelector('[data-ss]'), m = el.querySelector('.msg');
    const put = t => { root.getAuds().filter(a => a.group === u.group && !a.sides && !a.isSlate).slice(0, 1).forEach(a => { a.sides = t; a.needsSides = false; }); root.saveAll(); root.renderToday(); };
    el.querySelector('[data-sf]').onclick = () => f.click();
    f.onchange = async () => { const file = f.files[0]; f.value = ''; if (!file) return; try { put(await root.readFile(file)); } catch (e) { m.hidden = false; m.textContent = e.message; } };
    el.querySelector('[data-sp]').onclick = () => { ta.hidden = false; ss.hidden = false; ta.focus(); };
    ss.onclick = () => ta.value.trim() && put(ta.value.trim());
    el.querySelector('[data-sn]').onclick = () => { u.needsSides = false; root.saveAll(); root.renderToday(); };
  }

  /* ================= menu: account, backup, feedback ================= */
  function menuHtml() {
    return `<h2 style="margin-top:18px">Account</h2>
      <p class="small dim" id="mAcct"></p>
      <button id="mProfile">Your details (name, slate, agencies)</button>
      <button id="mGmail"></button>
      <button id="mNotify">🔔 Notify me on this device</button>
      <button id="mAgain">🔎 Look through the last 3 weeks again</button>
      <h2>Your data</h2>
      <p class="small dim">Everything is kept on this device. Updates never erase it, a copy is set aside automatically before each one.</p>
      <button id="mExport">⬇ Download a backup file</button>
      <button id="mImport">⬆ Restore from a backup file</button><input id="mImportF" type="file" accept="application/json,.json" hidden>
      <button id="mUndo" class="ghost small">↩ Undo the last update (restore the automatic copy)</button>
      <h2>Help</h2>
      <a class="btn" href="guide.html" target="_blank" rel="noopener" style="display:block;margin:6px 0">📖 How Revolution works</a>
      <a class="btn" href="start.html" target="_blank" rel="noopener" style="display:block;margin:6px 0">🧭 Setup guide</a>
      <h2>Help make it better</h2>
      <button id="mFeedback">✉️ Send feedback or report a problem</button>
      <p class="small dim">Opens an email to the Revolution team with the app version and device type. Nothing from your inbox is included, you choose what to write.</p>`;
  }
  function wireMenu() {
    const $ = id => document.getElementById(id);
    $('mAcct').textContent = profile.name ? profile.name + (profile.gmail ? ' · ' + profile.gmail : '') : '';
    $('mGmail').textContent = profile.gmail ? 'Disconnect Gmail' : 'Connect Gmail';
    $('mGmail').onclick = () => { if (profile.gmail) { if (!confirm('Disconnect Gmail? Your audition list stays; new emails just stop coming in until you reconnect.')) return; RevGmail.signOut(); profile.gmail = ''; saveProfile(); wireMenu(); line('Gmail isn’t connected'); } else { renderConnect(); root.show('setup'); } };
    $('mProfile').onclick = openSetup;
    $('mAgain').onclick = () => { lookAgain(); $('menu').hidden = true; check(true); };
    $('mNotify').hidden = !root.Notification || Notification.permission === 'granted';
    $('mNotify').onclick = () => Notification.requestPermission().then(wireMenu);
    $('mExport').onclick = exportFile;
    $('mImport').onclick = () => $('mImportF').click();
    $('mImportF').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f && confirm('Replace what’s on this device with that backup? (What’s here now is set aside first.)')) importFile(f).catch(err => alert(err.message)); };
    const bk = LS.get('rev.backup', []);
    $('mUndo').hidden = !bk.length;
    $('mUndo').onclick = () => { const b = bk[0]; if (confirm('Restore the copy saved ' + new Date(b.at).toLocaleString() + ' (' + b.why + ')?')) { restore(b); location.reload(); } };
    $('mFeedback').onclick = () => {
      const diag = ['Version: ' + root.APP_VERSION, 'Device: ' + navigator.userAgent, 'Installed app: ' + (matchMedia('(display-mode: standalone)').matches ? 'yes' : 'no'),
        'Gmail connected: ' + (profile.gmail ? 'yes' : 'no'), 'Auditions on list: ' + root.getAuds().length, 'Waiting in New from email: ' + inbox.length, 'Last problem: ' + (LS.get('rev.lastError', '') || 'none')].join('\n');
      location.href = 'mailto:' + FEEDBACK + '?subject=' + encodeURIComponent('Revolution feedback (' + root.APP_VERSION + ')') + '&body=' + encodeURIComponent('What happened / what would help:\n\n\n\n, , , \n' + diag);
    };
  }

  // coming back from Google's sign-in page (iPhone/iPad)
  function afterRedirect() {
    const r = RevGmail.redirectResult(); if (!r) return false;
    if (r.ok) return false;                                         // normal start; the first check uses the new key
    if (r.interactive && isSetUp()) { renderConnect(); root.show('setup'); const m = document.getElementById('gMsg'); if (m && r.error !== 'needs-tap') { m.hidden = false; m.textContent = r.error; } return true; }
    return false;
  }
  root.Rev = { afterRedirect, LS, profile: () => profile, slateDefault, agencyFor, isSetUp, openSetup, renderConnect, check, renderInbox, sidesNeed, menuHtml, wireMenu, migrate, backupNow };
})(window);
