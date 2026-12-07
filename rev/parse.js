/* Revolution, reads casting emails with plain rules (no AI, nothing leaves the device).
   parseEmail(msg, profile) → { kind: 'tape'|'photos'|'avail'|'ignore', item, confidence, missing:[] }
   msg = { id, threadId, from, fromName, to, subject, date (ms), text, links:[{href,text}] } */
(function (root) {
  'use strict';
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const clean = s => String(s || '').replace(/\r/g, '').replace(/ /g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const pad = n => String(n).padStart(2, '0');
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

  /* ---------- dates ---------- */
  // time like "11am", "11:00 AM", "noon", "10AM", "3 pm"
  function timeOf(s) {
    s = String(s || '').toLowerCase();
    if (/\bnoon\b/.test(s)) return [12, 0];
    if (/\bmidnight\b/.test(s)) return [23, 59];
    if (/\b(eod|end of (the )?day|close of business|cob)\b/.test(s)) return [17, 0];
    const m = s.match(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)/);
    if (m) { let h = +m[1] % 12; if (/p/.test(m[3])) h += 12; return [h, +(m[2] || 0)]; }
    return null;
  }
  // a calendar date near `ref` from text like "12/2", "Dec 2", "December 2, 2026", "Wed 11/11", "Tuesday", "tomorrow"
  function dateOf(s, ref) {
    s = String(s || '').toLowerCase(); ref = new Date(ref || Date.now());
    let y = null, mo = null, d = null, m;
    if ((m = s.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/))) { mo = +m[1] - 1; d = +m[2]; if (m[3]) y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; }
    else if ((m = s.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?/))) { mo = MONTHS.indexOf(m[1]); d = +m[2]; if (m[3]) y = +m[3]; }
    else if ((m = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*/))) { d = +m[1]; mo = MONTHS.indexOf(m[2]); }
    if (mo != null && d) {
      if (y == null) { y = ref.getFullYear(); const t = new Date(y, mo, d); if (t < new Date(ref.getTime() - 60 * 864e5)) y++; }
      return new Date(y, mo, d);
    }
    if (/\btoday\b|\btonight\b/.test(s)) return new Date(ref.getFullYear(), ref.getMonth(), ref.getDate());
    if (/\btomorrow\b/.test(s)) return new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + 1);
    if ((m = s.match(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/))) {
      const want = DAYS.indexOf(m[1]); let add = (want - ref.getDay() + 7) % 7;
      if (add === 0 && !/\btoday\b/.test(s)) add = 0;              // "Tuesday" sent on a Tuesday usually means today
      return new Date(ref.getFullYear(), ref.getMonth(), ref.getDate() + add);
    }
    return null;
  }
  function dueFrom(text, ref) {
    const t = clean(text);
    // strongest signals first
    const pats = [
      /(?:this is\s+)?due(?: date)?\s*[:\-–]?\s*([^\n.;|]{3,80})/i,
      /(?:deadline|tapes? due|auditions? due|submissions? (?:due|close)s?|submit by|no later than|by)\s*(?:is|:)?\s*([^\n.;|]{3,80})/i,
      /\bdue\b\s+([a-z]+day[^\n.;|]{0,60})/i
    ];
    for (const re of pats) {
      const all = t.match(new RegExp(re.source, 'gi')) || [];
      for (const hit of all) {
        const m = hit.match(re); if (!m) continue;
        const part = m[1];
        // "due TUESDAY NO LATER THAN 10AM": time may sit a few words later
        const around = t.slice(t.indexOf(hit), t.indexOf(hit) + hit.length + 60);
        const dd = dateOf(part, ref) || dateOf(around, ref); if (!dd) continue;
        const tm = timeOf(part) || timeOf(around) || [17, 0];
        dd.setHours(tm[0], tm[1], 0, 0);
        if (dd.getTime() < ref - 7 * 864e5) continue;               // a date in the past isn't a deadline
        return { due: iso(dd), timeGuessed: !(timeOf(part) || timeOf(around)) };
      }
    }
    return null;
  }

  /* ---------- small helpers ---------- */
  const line = (t, label) => { const m = clean(t).match(new RegExp('(?:^|\\n|\\*)\\s*' + label + '\\s*\\*?\\s*[:\\-–]\\s*\\*?\\s*([^\\n]+)', 'i')); return m ? m[1].replace(/\*/g, '').trim() : ''; };
  const linksIn = (msg, re) => (msg.links || []).filter(l => re.test(l.href)).map(l => l.href);
  const firstLink = (msg, re) => linksIn(msg, re)[0] || ((clean(msg.text).match(re) || [])[0] || '');
  const sentences = t => clean(t).split(/(?<=[.!?])\s+|\n+/).map(x => x.trim()).filter(Boolean);
  const pick = (t, re, n) => sentences(t).filter(s => re.test(s)).slice(0, n || 3).join(' ');
  const title = s => String(s || '').toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
  const tidy = s => String(s || '').replace(/https?:\/\/\S+/g, '').split(/:{3,}|\bSUBMISSION\b|\bUPLOAD\b/i)[0].replace(/\s+/g, ' ').trim().slice(0, 160);

  function wardrobeOf(t) { return pick(t, /\b(wardrobe|wear|dress(ed)?|attire|outfit|clothing|solid colou?rs?|no logos?)\b/i, 2); }
  function framingOf(t) {
    if (/full[\s-]?(body|length)|head[\s-]?to[\s-]?toe/i.test(t) && !/slate/i.test(pick(t, /full[\s-]?(body|length)/i, 1))) return 'Full body';
    if (/waist[\s-]?up|mid[\s-]?shot|medium shot/i.test(t)) return 'Waist up';
    if (/close[\s-]?up|chest[\s-]?up|shoulders up/i.test(t)) return 'Close-up';
    return '';
  }
  function slateOf(t, profile) {
    const s = pick(t, /\bslate\b/i, 3);
    if (/\b(no slate|don'?t slate|do not slate|without (a )?slate)\b/i.test(t)) return { slate: 'none', slateText: '', notes: s };
    const parts = [profile.name || 'Your name'];
    const wantHeight = /\bheight\b/i.test(s), wantLoc = /\b(location|city|where you('| a)re (based|located)|based out of)\b/i.test(s),
      wantAgency = /\bagen(t|cy)\b|\brepresentation\b/i.test(s), wantRole = /\brole\b|\bcharacter\b/i.test(s), wantAge = /\bage\b/i.test(s);
    if (wantHeight || (!s && profile.height)) parts.push(profile.height);
    if (wantLoc || (!s && profile.city)) parts.push(profile.city);
    return { slate: /\btail slate\b|slate at the end/i.test(t) ? 'tail' : 'head', slateText: parts.filter(Boolean).join(', '), notes: s, wantAgency, wantRole, wantAge };
  }
  function takesOf(t) {
    const m = t.match(/\b(two|three|2|3)\s+(?:different\s+)?(takes|options|reads|versions)\b/i);
    return m ? ({ two: 2, three: 3 }[m[1].toLowerCase()] || +m[1]) : 1;
  }
  function eligibility(t, profile) {
    const flags = [];
    const g = (profile.gender || '').toLowerCase();
    if (g) {
      const wantsF = /\b(female|woman|women)\b/i.test(t) && !/\b(male|man|men)\b/i.test(t.replace(/\bfe?male\b/gi, m => /^fe/i.test(m) ? '' : m));
      const wantsM = /\b(male|man|men)\b/i.test(t.replace(/\bfemale\b/gi, '').replace(/\bwom[ae]n\b/gi, '')) && !/\b(female|wom[ae]n)\b/i.test(t);
      if (g.startsWith('m') && wantsF) flags.push('asks for women');
      if (g.startsWith('f') && wantsM) flags.push('asks for men');
    }
    const ages = [...t.matchAll(/\b(\d{2})\s*(?:-|–|to)\s*(\d{2})\b/g)].map(m => [+m[1], +m[2]]).filter(([a, b]) => a >= 5 && b <= 90 && b > a);
    if (profile.ageMin && profile.ageMax && ages.length && !ages.some(([a, b]) => b >= profile.ageMin && a <= profile.ageMax)) flags.push('age range ' + ages.map(x => x.join('–')).join(', '));
    if (/\b(sag[\s-]?aftra|union) only\b|\bmust be (sag|union)\b/i.test(t) && profile.union === 'non-union') flags.push('union only');
    return flags;
  }

  /* ---------- sources ---------- */
  const SRC = [
    { key: 'cn', name: 'Casting Networks', from: /castingnetworks\.com/i, skipFrom: /marketing@email\.castingnetworks/i, subj: /media request|request updated|audition|callback|booking/i },
    { key: 'aa', name: 'Actors Access', from: /actorsaccess\.com|breakdownexpress/i, subj: /eco ?cast|self[\s-]?tape|audition|cmail|invitation/i },
    { key: 'cc', name: 'Casting.com', from: /@casting\.com/i, subj: /self[\s-]?tape|audition|request/i },
    { key: 'oncata', name: 'Oncata', from: /oncata\.com/i, subj: /gig|casting|self[\s-]?tape|audition/i },
    { key: 'backstage', name: 'Backstage', from: /backstage\.com/i, skipFrom: /newsletter|marketing|editorial/i, subj: /audition|casting|self[\s-]?tape|role|job|application|invit|request/i, leads: true },
    { key: 'facebook', name: 'Facebook group', from: /facebookmail\.com/i, subj: /./, leads: true }
  ];
  // every source an actor can switch on in setup (agencies and extra senders are added separately)
  const SOURCES = SRC.map(s => ({ key: s.key, name: s.name }));
  const SENDERS = { cn: ['castingnetworks.com'], aa: ['actorsaccess.com', 'breakdownexpress.com'], cc: ['casting.com'], oncata: ['oncata.com'], backstage: ['backstage.com'], facebook: ['facebookmail.com'] };
  const DEFAULT_ON = { cn: true, aa: true, cc: true, oncata: true, backstage: false, facebook: false };
  const isOn = (profile, key) => { const s = profile.sources || DEFAULT_ON; return s[key] != null ? !!s[key] : !!DEFAULT_ON[key]; };
  // words that make a group post or job alert worth a look
  const CALL = /\b(extras?|background (actors?|talent|work)|stand[\s-]?ins?|casting( call)?|auditions?|self[\s-]?tapes?|seeking|now booking|talent needed|paid (gig|role|shoot)|sag[\s-]?aftra|non[\s-]?union|actors? needed|submit)\b/i;
  const NOISE = /\b(reset your password|activate your account|welcome to|order confirmation|receipt|newsletter|webinar|unsubscribe confirmation|verify your email|security alert)\b/i;
  const TAPE = /\bself[\s-]?tapes?\b|\baudition(s|ing)?\b|\beco ?cast\b|\bmedia request\b|\bvideo (submission|audition)\b|\bsides\b|\bslate\b/i;
  const PHOTOS = /\b(digitals?|current photos?|headshots?|photo submission|submit (your )?photos?|full[\s-]?length (photo|shot))\b/i;
  const AVAIL = /\bavail(ability)?( check)?\b|\bare you available\b|\bbooking\b|\bhold\b/i;

  function sourceOf(msg, profile) {
    for (const s of SRC) if (s.from.test(msg.from) && !(s.skipFrom && s.skipFrom.test(msg.from))) return isOn(profile, s.key) ? s : null;
    const from = String(msg.from || '').toLowerCase(), has = m => m && from.includes(String(m).toLowerCase());
    const fromName = String(msg.fromName || '').toLowerCase(), replyTo = String(msg.replyTo || '').toLowerCase();
    const plain = n => String(n || '').toLowerCase().replace(/^the\s+/, '').replace(/\s+(agency|talent|management|models?|inc\.?|llc|ltd\.?)\b.*$/, '').trim();
    const ag = (profile.agencies || []).find(a => (a.matches || [a.match].concat(a.also || [])).some(has))
      || (profile.agencies || []).find(a => (a.agents || []).some(x => x.email && replyTo && replyTo.includes(x.email.toLowerCase())))
      || (profile.agencies || []).find(a => plain(a.name).length > 2 && fromName.includes(plain(a.name)));
    if (ag) return { key: 'agent', name: ag.name, agency: ag };
    if ((profile.extraSenders || []).some(has)) return { key: 'agent', name: msg.fromName || msg.from, agency: null };
    return null;
  }

  /* ---------- Casting Networks notice ---------- */
  function parseCN(msg, profile, src) {
    const t = clean(msg.text), subj = msg.subject;
    const sm = subj.match(/(?:media request|request updated)\s*-\s*(.+?)\s*-\s*"([^"]+)"/i);
    const project = sm ? sm[1].trim() : (line(t, 'Project Name') || subj);
    const castingName = sm ? sm[2].trim() : (t.match(/from \*?"([^"]+)"/) || [])[1] || '';
    const cells = t.split('\n').map(x => x.replace(/^\|\s*|\s*\|$/g, '').replace(/\*/g, '').trim()).filter(Boolean);
    const roleLine = cells.find(x => /\/\s*\d{1,2}\s*-\s*\d{1,2}\s*\//.test(x) || /\/\s*(man|woman|male|female|any gender)\b/i.test(x)) || '';
    const rateLine = cells.find(x => /\b(union|non[\s-]?union|sag)\b/i.test(x) && /\$|rate|session|buyout/i.test(x)) || '';
    const iInstr = cells.findIndex(x => /^instructions for talent$/i.test(x));
    const instructions = iInstr >= 0 ? cells[iInstr + 1] || '' : pick(t, /\b(please|tape|slate|deadline)\b/i, 4);
    const iRoleDesc = cells.indexOf(rateLine) >= 0 ? cells.indexOf(rateLine) + 1 : -1;
    const character = iRoleDesc > 0 && iRoleDesc < iInstr ? cells[iRoleDesc] : '';
    const media = (cells[cells.findIndex(x => /^media requested$/i.test(x)) + 1] || '');
    const rep = (t.match(/representative from \*?([^*]+?)\*? has forwarded/i) || [])[1] || '';
    const uploadUrl = firstLink(msg, /https:\/\/app\.castingnetworks\.com\/talent\/media-request\/[^\s)>"']+/i);
    const roleName = (cells[cells.findIndex(x => /^role$/i.test(x)) + 1] || '').replace(/^(dud|due) date$/i, '');
    const due = dueFrom(instructions + '\n' + t, msg.date);
    const sl = slateOf(instructions, profile);
    const audio = /\baudio\b/i.test(media) || /\(vo\)|voice[\s-]?over/i.test(subj);
    return {
      kind: 'tape', updated: /request updated/i.test(subj),
      item: {
        project, castingName, role: roleName || roleLine.split('/').map(x => x.trim()).filter(Boolean).slice(0, 3).join(' · ') || 'Role on Casting Networks', source: 'Casting Networks' + (rep ? ' (via ' + rep.trim() + ')' : ''),
        platform: 'Casting Networks', uploadUrl, due: due ? due.due : '', rateInfo: rateLine, character: [roleLine, character].filter(Boolean).join(', '),
        direction: instructions, wardrobe: wardrobeOf(instructions), framing: framingOf(instructions), slate: sl.slate, slateText: sl.slateText, slateNotes: sl.notes,
        takes: takesOf(instructions), maxMB: 100, sides: '', media: audio ? 'audio' : 'video', agentName: '', castingNameFull: castingName, needsSides: true
      },
      flags: eligibility(roleLine + ' ' + character, profile),
      missing: [due ? '' : 'deadline', 'sides (on Casting Networks)'].filter(Boolean), timeGuessed: due && due.timeGuessed
    };
  }

  /* ---------- an agent's own email (Lori Lins style, Belle-style blasts, anyone the actor listed) ---------- */
  function parseAgent(msg, profile, src) {
    const t = clean(msg.text.split(/\n(?:on .{5,80} wrote:|-{2,} ?original message|from: )/i)[0]), subj = msg.subject;
    const isTape = TAPE.test(subj + ' ' + t), isPhotos = PHOTOS.test(subj + ' ' + t), isAvail = AVAIL.test(subj);
    let project = '';
    const sp = subj.replace(/^(re|fw|fwd):\s*/ig, '');
    let m = sp.match(/(?:self[\s-]?tape(?: request)?|audition(?: request)?|seeking extras|avail(?:ability)? check)\s*[-–:]\s*(.+?)(?:\s*[-–]\s*due\b.*)?$/i);
    if (m) project = m[1].trim();
    if (!project && (m = t.match(/(?:for|project)\s+[“"]([^”"]{2,60})[”"]/i))) project = m[1];
    if (!project) project = /^[A-Z0-9 &'!:-]{3,}$/.test(sp.trim()) ? title(sp.trim()) : sp.trim();
    project = project.replace(/\s*[-–]\s*due.*$/i, '').replace(/\s*(availability check|avail check|avails?)\s*$/i, '').trim();
    const due = dueFrom(sp + '\n' + t, msg.date);
    const shoot = ['Callback', 'Fitting', 'Working', 'Shoot Date', 'Shoot Dates', 'Shoot', 'Date', 'Dates', 'Hold', 'Location'].map(k => { const v = line(t, k); return v ? k + ': ' + v : ''; }).filter(Boolean).join(' · ');
    const rate = tidy(['Rate', 'Rates', 'Session', 'Buyout', 'Pay', 'Union Status'].map(k => { const v = line(t, k); return v ? k + ': ' + v : ''; }).filter(Boolean).join(' · ') || (t.match(/\$\s?\d[\d,]*(?:\.\d\d)?[^\n]{0,80}/) || [''])[0]);
    const formUrl = firstLink(msg, /https:\/\/(docs\.google\.com\/forms|forms\.gle)\/[^\s)>"']+/i);
    const dropbox = firstLink(msg, /https:\/\/(www\.)?dropbox\.com\/request\/[^\s)>"']+/i);
    const wetransfer = firstLink(msg, /https:\/\/[a-z0-9-]*\.?wetransfer\.com[^\s)>"']*/i);
    const ecocast = firstLink(msg, /https:\/\/[^\s)>"']*(ecocast|actorsaccess)[^\s)>"']*/i);
    const cnLink = /casting networks/i.test(t) ? 'https://app.castingnetworks.com/talent/' : '';
    const uploadUrl = dropbox || wetransfer || ecocast || formUrl || cnLink;
    const sidesUrl = firstLink(msg, /https:\/\/(docs\.google\.com\/(document|file)|drive\.google\.com\/file)[^\s)>"']+|https:\/\/[^\s)>"']+\.pdf\b/i);
    // Belle-style blasts list several roles: "ROLE NAME Male, early 30s. …"
    const roles = [];
    const roleRe = /(?:^|\n|\s)([A-Z][A-Z /&'’-]{2,40}[A-Z])\s+((?:Male|Female|Man|Woman|Mixed|Any)[^\n]{0,140})/g;
    let r; while ((r = roleRe.exec(t)) && roles.length < 12) { const name = r[1].trim(); if (!/^(SPOT|AUDITION|ALL ROLES|RATES?|SUBMISSION|EXTRAS?)\b/.test(name)) roles.push({ name: title(name), desc: r[2].trim() }); }
    const fileName = (t.match(/save (?:your )?(?:project|file|video) as[-:\s]*([A-Za-z]+(?:[_-][A-Za-z]+)*)/i) || [])[1] || '';
    const sl = slateOf(t, profile);
    if (sl.wantAgency && src.agency && src.agency.name) sl.slateText += ', ' + src.agency.name;
    if (sl.wantRole) sl.slateText += ', {role}';                // filled in once the role is chosen
    const base = {
      project, source: src.name, platform: dropbox ? 'Dropbox file request' : wetransfer ? 'WeTransfer' : ecocast ? 'Eco Cast' : cnLink ? 'Casting Networks' : formUrl ? 'Google Form' : 'Email',
      uploadUrl, formUrl, due: due ? due.due : '', shoot, rateInfo: rate, direction: pick(t, /\b(please|tape|slate|perform|read|improv|show us|you'?re|imagine)\b/i, 5),
      wardrobe: wardrobeOf(t), framing: framingOf(t), slate: sl.slate, slateText: sl.slateText, slateNotes: sl.notes, takes: takesOf(t), maxMB: dropbox || wetransfer ? 300 : 100,
      sides: '', sidesUrl, agentName: (msg.fromName || '').split(' ')[0], agentEmail: msg.replyTo || msg.from, fileNamePattern: fileName.trim()
    };
    const flags = eligibility(t, profile);
    if (isPhotos && !/\bself[\s-]?tape|video audition|eco ?cast|media request\b/i.test(subj + ' ' + t)) {
      return { kind: 'photos', item: Object.assign(base, { task: 'photos', role: roles.map(x => x.name).join(' / ') || 'Talent', photoNote: (() => { const near = sentences(t).filter(x => /\b(digitals?|photos?|upload)\b/i.test(x) && !/\b(do not|don'?t|no additional)\b/i.test(x)).slice(0, 5).join(' '); const kinds = [[/waist[\s-]?up/i, 'waist up'], [/full[\s-]?(length|body)/i, 'full length'], [/smiling/i, 'smiling'], [/head[\s-]?shot/i, 'headshot']].filter(k => k[0].test(near)).map(k => k[1]);
            const n = (t.match(/\bonly\s+(\d|two|three)\s+photos?\b/i) || [])[1]; return 'Current digitals' + (kinds.length ? ': ' + kinds.join(', ') : '') + (n ? ' (only ' + n + ')' : ''); })() }), flags, missing: [], roles };
    }
    if (!isTape && isAvail) return { kind: 'avail', item: Object.assign(base, { role: 'Availability check' }), flags, missing: [], roles };
    if (!isTape) return { kind: 'ignore', item: base, flags, missing: [], roles };
    return { kind: 'tape', item: Object.assign(base, { role: roles.length === 1 ? roles[0].name : roles.length ? '' : 'Your role' }), roles, flags, missing: [due ? '' : 'deadline', roles.length > 1 ? 'which role(s)' : ''].filter(Boolean), timeGuessed: due && due.timeGuessed };
  }

  /* ---------- casting calls that need a human look: Facebook group posts, Backstage job alerts ---------- */
  function parseLead(msg, profile, src) {
    const subj = clean(msg.subject);
    let group = '';
    if (src.key === 'facebook') group = (subj.match(/(?:posted|post|shared|commented) in (.+?)$/i) || subj.match(/^(.+?):/) || [])[1] || '';
    // judge the post itself, never the group's name ("Midwest Extras" says nothing about one post)
    const gx = group ? new RegExp(group.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') : null;
    const t = clean(msg.text).split('\n').filter(l => !/\b(posted|shared|commented) in\b/i.test(l)).join('\n').replace(gx || /^$/, '');
    if (!CALL.test((src.key === 'facebook' ? '' : subj) + ' ' + t.slice(0, 1500))) return { kind: 'ignore' };
    const body = sentences(t).filter(x => !/unsubscribe|notification settings|facebook, inc|receiving this|view on facebook|reply to this email|you are a member/i.test(x));
    const hit = body.findIndex(x => CALL.test(x));
    const blurb = body.slice(Math.max(0, hit), Math.max(0, hit) + 3).join(' ').slice(0, 280);
    const due = dueFrom(t, msg.date);
    const link = (msg.links || []).map(l => l.href).find(h => /facebook\.com\/(groups|story|permalink|photo)|backstage\.com\/(casting|apply|role)/i.test(h)) || '';
    return { kind: 'lead', item: { project: (group || subj).replace(/^(re|fw|fwd):\s*/i, '').slice(0, 90), source: src.name, platform: src.name, uploadUrl: link, due: due ? due.due : '', rateInfo: tidy((t.match(/\$\s?\d[\d,]*(?:\.\d\d)?[^\n.]{0,50}/) || [''])[0]), direction: blurb, role: 'Casting call', slate: 'head', slateText: '', takes: 1, maxMB: 100 }, flags: eligibility(t, profile), missing: [], roles: [] };
  }

  function parseEmail(msg, profile) {
    profile = profile || {};
    if (NOISE.test(msg.subject)) return { kind: 'ignore' };
    const src = sourceOf(msg, profile); if (!src) return { kind: 'ignore' };
    if (src.key === 'cn') return /media request|request updated/i.test(msg.subject) ? parseCN(msg, profile, src) : { kind: 'ignore' };
    const r0 = (() => {
    if (src.key === 'agent') return parseAgent(msg, profile, src);
    if (src.key === 'facebook') return parseLead(msg, profile, src);
    if (!src.subj.test(msg.subject + ' ' + (msg.text || '').slice(0, 400))) return { kind: 'ignore' };
    const r = parseAgent(msg, profile, src);
    return src.leads && r.kind === 'ignore' ? parseLead(msg, profile, src) : r;    // a Backstage job alert with no tape request is still worth a look
    })();
    if (r0 && r0.kind !== 'ignore') { r0.site = src.key !== 'agent'; r0.asap = /\b(asap|as soon as possible|right away|immediately)\b/i.test(msg.text || ''); }
    return r0;                          // Actors Access / Casting.com / Oncata: same rules work
  }

  // An agent's heads-up and the Casting Networks notice for the same job become ONE audition
  const key = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/(selftape|request|due.*)$/, '');
  function mergeKey(item) { return key(item.project); }
  function merge(a, b) {                                            // a = existing, b = new
    const out = Object.assign({}, a);
    for (const k in b) { if (b[k] && !out[k]) out[k] = b[k]; }
    if (a.due && b.due) out.due = a.due < b.due ? a.due : b.due;                 // two deadlines? plan for the earlier one
    if (a.platform === 'Casting Networks' || b.platform === 'Casting Networks') { out.platform = 'Casting Networks'; out.uploadUrl = /media-request/.test(a.uploadUrl) ? a.uploadUrl : /media-request/.test(b.uploadUrl) ? b.uploadUrl : out.uploadUrl; }
    return out;
  }

  const api = { parseEmail, dueFrom, dateOf, timeOf, mergeKey, merge, clean, SOURCES, SENDERS, DEFAULT_ON, isOn };
  if (typeof module !== 'undefined') module.exports = api; else root.RevParse = api;
})(typeof window !== 'undefined' ? window : globalThis);
