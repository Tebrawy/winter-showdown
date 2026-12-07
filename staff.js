import { configured, ready, db, ref, onValue, set, update, push, remove, runTransaction, serverTimestamp, serverNow, playSound, unlockAudio } from './common.js';
import { arr, toList, esc, fmt, timerRemaining, timerExpired, standings, formSquads, genCode, squadName } from './logic.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const ROLE_NAMES = { registration: 'Registration', referee: 'Referee', queue: 'Queue', score: 'Scorekeeper', admin: 'Admin' };
const S = { settings: {}, stations: {}, entries: {}, squads: {}, queue: {}, history: {}, bracket: null, prizes: null, announcement: null };

let uid = null, roles = {}, subscribed = false, loginOpen = false, busy = false;
let tab = localStorage.ws_tab || '', curStation = localStorage.ws_station || 's1';

/* ---------------- helpers ---------------- */
function toast(msg, bad) {
  const t = document.createElement('div'); t.className = 'toast' + (bad ? ' bad' : ''); t.textContent = msg;
  $('#toasts').appendChild(t); setTimeout(() => t.remove(), 3200);
}
async function run(fn) {
  try { await fn(); } catch (e) {
    console.error(e);
    toast(/permission/i.test(e.message || '') ? 'Not allowed. Sign in again.' : (e.message || String(e)), true);
  }
}
const has = r => !!roles[r] || !!roles.admin;
const dur = () => (Number(S.settings?.matchSeconds) || 120) * 1000;
const step = () => Number(S.settings?.scoreStep) || 5;
const sName = id => S.squads?.[id]?.name || '-';
const sMembers = id => arr(S.squads?.[id]?.members).join(', ');
const stationIds = () => Object.keys(S.stations || {}).sort();
const sortedQueue = () => toList(S.queue).sort((a, b) => (a.ts - b.ts) || (a.id < b.id ? -1 : 1));
const busySquads = () => { const s = new Set(); Object.values(S.stations || {}).forEach(st => { if (st.match) { s.add(st.match.a); s.add(st.match.b); } }); return s; };
const newKey = path => push(ref(db, path)).key;

/* ---------------- auth ---------------- */
async function boot() {
  if (!configured) { $('#setupWarn').hidden = false; $('#login').hidden = true; return; }
  try { uid = (await ready()).uid; }
  catch (e) { $('#loginMsg').textContent = 'Could not sign in: ' + e.message + ' (enable Anonymous sign-in in Firebase).'; return; }
  onValue(ref(db, 'staff/' + uid), s => { roles = s.val() || {}; if (!busy) applyRoles(); });
  ['click', 'touchstart'].forEach(ev => document.addEventListener(ev, () => unlockAudio(), { passive: true }));
  setInterval(tick, 150);
}

const allowedTabs = () => roles.admin ? Object.keys(ROLE_NAMES) : Object.keys(ROLE_NAMES).filter(r => roles[r]);

function applyRoles() {
  const al = allowedTabs(), loggedIn = al.length > 0;
  $('#login').hidden = loggedIn && !loginOpen;
  $('#loginCancel').hidden = !loggedIn;
  $('#tabs').hidden = $('#panels').hidden = !loggedIn;
  $('#addRole').hidden = $('#logout').hidden = !loggedIn;
  if (!loggedIn) return;
  if (!subscribed) { subscribed = true; subscribeAll(); }
  if (!al.includes(tab)) tab = al[0];
  $('#tabs').innerHTML = al.map(r => `<button class="tab ${r === tab ? 'on' : ''}" data-act="tab" data-t="${r}">${ROLE_NAMES[r]}</button>`).join('');
  $$('.panel').forEach(p => p.hidden = p.id !== 'p-' + tab);
  schedule();
}

$('#loginForm').addEventListener('submit', e => {
  e.preventDefault();
  run(async () => {
    const role = $('#loginRole').value, pin = $('#loginPin').value.trim();
    if (!pin) return;
    busy = true;
    try { await set(ref(db, `staff/${uid}/${role}`), pin); }
    catch (err) { busy = false; $('#loginMsg').textContent = 'Wrong PIN.'; return; }
    busy = false; $('#loginPin').value = ''; $('#loginMsg').textContent = '';
    loginOpen = false; tab = role; localStorage.ws_tab = role; applyRoles();
  });
});
$('#loginCancel').onclick = () => { loginOpen = false; applyRoles(); };
$('#addRole').onclick = () => { loginOpen = true; applyRoles(); };
$('#logout').onclick = () => run(async () => {
  for (const r of Object.keys(roles)) await remove(ref(db, `staff/${uid}/${r}`));
  loginOpen = false; applyRoles();
});

/* ---------------- subscriptions ---------------- */
const firstLoad = {};
const onFirst = {
  settings: () => fillSettings(),
  stations: () => fillStations(),
  prizes: () => fillPrizes()
};
function subscribeAll() {
  ['settings', 'stations', 'entries', 'squads', 'queue', 'history', 'bracket', 'prizes', 'announcement'].forEach(k =>
    onValue(ref(db, k), s => {
      S[k] = s.val() ?? (['settings', 'stations', 'entries', 'squads', 'queue', 'history'].includes(k) ? {} : null);
      if (!firstLoad[k]) { firstLoad[k] = 1; onFirst[k]?.(); }
      schedule();
    }, err => console.warn(k, err.message)));
}

let pending = false;
function schedule() { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; renderAll(); }); }

function renderAll() {
  if (!allowedTabs().length) return;
  const fn = { registration: renderReg, queue: renderQueue, referee: renderRef, score: renderScore, admin: renderAdmin }[tab];
  fn && fn(); tick();
}

/* ---------------- clock loop ---------------- */
const ended = new Set();
function tick() {
  const now = serverNow();
  $$('[data-clock]').forEach(el => {
    const st = S.stations?.[el.dataset.clock]; if (!st) return;
    el.textContent = fmt(timerRemaining(st.timer, now, dur()));
    el.classList.toggle('run', st.timer?.state === 'running' && !timerExpired(st.timer, now));
    el.classList.toggle('end', timerExpired(st.timer, now));
  });
  if (!subscribed || !has('referee')) return;
  for (const sid of stationIds()) {
    const t = S.stations[sid].timer;
    if (t?.state === 'running' && (t.endsAt || 0) <= now) {
      const key = sid + ':' + t.endsAt; if (ended.has(key)) continue;
      ended.add(key);
      if (tab === 'referee' && sid === curStation) playSound('end');
      run(() => finishTimer(sid, t.endsAt));
    }
  }
}
async function finishTimer(sid, endsAt) {
  const st = S.stations[sid]; if (!st || st.timer?.endsAt !== endsAt || st.timer?.state !== 'running') return;
  const up = { [`stations/${sid}/timer/state`]: 'done', [`stations/${sid}/timer/remaining`]: 0 };
  if (st.match && st.match.status === 'live') up[`stations/${sid}/match/status`] = 'scoring';
  await update(ref(db), up);
}

/* ---------------- REGISTRATION ---------------- */
$('#regSearch').addEventListener('input', () => schedule());
$('#wiSize').addEventListener('change', () => { const n = Number($('#wiSize').value); $('#wiP1w').hidden = n < 2; $('#wiP2w').hidden = n < 3; });

$('#wiForm').addEventListener('submit', e => {
  e.preventDefault();
  run(async () => {
    const size = Number($('#wiSize').value), name = $('#wiName').value.trim();
    const partners = [$('#wiP1').value.trim(), $('#wiP2').value.trim()].slice(0, size - 1);
    if (!name) return;
    if (partners.some(p => !p)) return toast('Enter all teammate names', true);
    await set(ref(db, 'entries/' + newKey('entries')), {
      name, studentId: $('#wiId').value.trim(), phone: $('#wiPhone').value.trim(), size,
      members: [name, ...partners], status: 'checked_in', source: 'walkin', code: genCode(),
      createdAt: serverTimestamp(), checkedInAt: serverTimestamp()
    });
    e.target.reset(); $('#wiP1w').hidden = $('#wiP2w').hidden = true;
    toast(`${name} checked in`);
  });
});

function renderReg() {
  const list = toList(S.entries), q = $('#regSearch').value.trim().toLowerCase();
  const cnt = s => list.filter(e => e.status === s).length;
  const people = list.filter(e => e.status !== 'cancelled').reduce((n, e) => n + (arr(e.members).length || 1), 0);
  $('#regStats').innerHTML = `<span class="chip">Online, not checked in: <b>${cnt('registered')}</b></span><span class="chip">Checked in, no squad: <b>${cnt('checked_in')}</b></span><span class="chip">In squads: <b>${cnt('squadded')}</b></span><span class="chip">People total: <b>${people}</b></span>`;
  let rows = q ? list.filter(e => [e.name, e.studentId, e.code, ...arr(e.members)].join(' ').toLowerCase().includes(q)) : list.filter(e => e.status === 'registered');
  rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const lab = { registered: 'online', checked_in: 'checked in', squadded: 'in squad', cancelled: 'cancelled' };
  $('#regResults').innerHTML = rows.slice(0, 40).map(e => {
    let acts = '';
    if (e.status === 'registered') acts = `<button class="green" data-act="checkin" data-id="${e.id}">Check in</button><button class="danger" data-act="cancelEntry" data-id="${e.id}">No-show</button>`;
    else if (e.status === 'checked_in') acts = `<button data-act="undoCheckin" data-id="${e.id}">Undo</button>`;
    else if (e.status === 'squadded') acts = `<span class="sub">${esc(sName(e.squadId))}</span>`;
    else acts = `<button data-act="restoreEntry" data-id="${e.id}">Restore</button>`;
    return `<div class="item"><div><b>${esc(e.name)}</b> <span class="tag ${e.status}">${lab[e.status] || e.status}</span><div class="sub">${esc(arr(e.members).join(', '))} &middot; ID ${esc(e.studentId)} &middot; code <b>${esc(e.code)}</b> &middot; ${esc(e.source)}</div></div><div class="acts">${acts}</div></div>`;
  }).join('') || `<p class="muted">${q ? 'No match.' : 'No online registrations waiting.'}</p>`;

  const pool = list.filter(e => e.status === 'checked_in' && !e.squadId);
  const sz = e => Math.min(3, arr(e.members).length || e.size || 1);
  const t3 = pool.filter(e => sz(e) === 3).length, t2 = pool.filter(e => sz(e) === 2).length, t1 = pool.filter(e => sz(e) === 1).length;
  $('#formStats').innerHTML = pool.length ? `Waiting for a squad: <b>${t3}</b> trio(s), <b>${t2}</b> duo(s), <b>${t1}</b> solo(s) = <b>${t3 * 3 + t2 * 2 + t1}</b> players.` : 'Nobody is waiting for a squad.';

  const queued = new Set(sortedQueue().map(x => x.squadId)), onSt = busySquads();
  $('#squadList').innerHTML = toList(S.squads).sort((a, b) => a.n - b.n).map(s => {
    const where = onSt.has(s.id) ? 'playing' : queued.has(s.id) ? 'in queue' : 'idle';
    return `<div class="item"><div><b>${esc(s.name)}</b> <span class="tag">${where}</span><div class="sub">${esc(arr(s.members).join(', '))}</div></div><div class="acts"><button data-act="renameSquad" data-id="${s.id}">Rename</button><button class="danger" data-act="disband" data-id="${s.id}">Disband</button></div></div>`;
  }).join('') || '<p class="muted">No squads yet.</p>';
}

async function doForm(force) {
  const pool = toList(S.entries).filter(e => e.status === 'checked_in' && !e.squadId);
  const { groups, left } = formSquads(pool, force);
  if (!groups.length) return toast(left.length ? 'Not enough players for a full trio yet' : 'Nobody is waiting', true);
  const res = await runTransaction(ref(db, 'meta/squadCounter'), v => (v || 0) + groups.length);
  const base = res.snapshot.val() - groups.length, addQ = $('#formAddQueue').checked, up = {};
  groups.forEach((g, i) => {
    const n = base + i + 1, sid = newKey('squads');
    up[`squads/${sid}`] = { n, name: squadName(n), members: g.members, entryIds: g.entries.map(e => e.id), createdAt: serverTimestamp() };
    g.entries.forEach(e => { up[`entries/${e.id}/squadId`] = sid; up[`entries/${e.id}/status`] = 'squadded'; });
    if (addQ) up[`queue/${newKey('queue')}`] = { squadId: sid, ts: serverTimestamp() };
  });
  await update(ref(db), up);
  toast(`${groups.length} squad(s) formed` + (left.length ? `, ${left.length} entr${left.length > 1 ? 'ies' : 'y'} still waiting` : ''));
}

/* ---------------- QUEUE ---------------- */
function renderQueue() {
  const q = sortedQueue(), ids = stationIds();
  $('#qCount').textContent = q.length;
  $('#stationCards').innerHTML = ids.length ? ids.map(sid => qStation(sid, q)).join('') : '<div class="card"><p class="muted">No stations yet. Ask the admin to run the default setup.</p></div>';
  $('#queueList').innerHTML = q.map((x, i) => `<div class="item"><div><b>${i + 1}. ${esc(sName(x.squadId))}</b><div class="sub">${esc(sMembers(x.squadId))}</div></div><div class="acts"><button data-act="qFront" data-id="${x.id}">&uarr; Front</button><button data-act="qBack" data-id="${x.id}">&darr; Back</button><button class="danger" data-act="qRemove" data-id="${x.id}">&times;</button></div></div>`).join('') || '<p class="muted">Queue is empty.</p>';
  const inQ = new Set(q.map(x => x.squadId)), onSt = busySquads();
  const idle = toList(S.squads).filter(s => !inQ.has(s.id) && !onSt.has(s.id)).sort((a, b) => a.n - b.n);
  $('#idleList').innerHTML = idle.map(s => `<div class="item"><div><b>${esc(s.name)}</b><div class="sub">${esc(arr(s.members).join(', '))}</div></div><button data-act="qAdd" data-id="${s.id}">Add</button></div>`).join('') || '<p class="muted">None.</p>';
}

function qStation(sid, q) {
  const st = S.stations[sid], m = st.match; let inner;
  if (!m) {
    inner = `<p class="muted">Free</p><button class="primary big" data-act="callPair" data-sid="${sid}" ${q.length < 2 ? 'disabled' : ''}>Call next 2 squads to deck</button>${q.length === 1 ? '<p class="hint">Only 1 squad in the queue.</p>' : ''}`;
  } else {
    const lab = { ondeck: 'On deck (alert sent)', stage: 'On stage', live: 'Live', scoring: 'Time up, waiting for scorekeeper' }[m.status] || m.status;
    inner = `<div class="vsr"><div><span class="lbl">A</span> <b>${esc(sName(m.a))}</b><div class="sub">${esc(sMembers(m.a))}</div></div><div><span class="lbl">B</span> <b>${esc(sName(m.b))}</b><div class="sub">${esc(sMembers(m.b))}</div></div></div><p><span class="tag">${lab}</span></p><div class="row" style="margin-top:8px">`
      + (m.status === 'ondeck' ? `<button class="green" data-act="onStage" data-sid="${sid}">Put on stage</button><button data-act="replace" data-sid="${sid}" data-side="a">A no-show</button><button data-act="replace" data-sid="${sid}" data-side="b">B no-show</button>` : '')
      + (m.status === 'ondeck' || m.status === 'stage' ? `<button class="danger" data-act="cancelMatch" data-sid="${sid}">Cancel match</button>` : '') + '</div>';
  }
  return `<div class="card"><div class="zone">${esc(st.name || sid)}</div><div class="clock sm" data-clock="${sid}"></div>${inner}</div>`;
}

const frontTs = i => ((sortedQueue()[0]?.ts) ?? serverNow()) - 1 - i;

async function callPair(sid) {
  const q = sortedQueue(); if (q.length < 2) return toast('Need 2 squads in the queue', true);
  if (S.stations[sid]?.match) return toast('Station is busy', true);
  const d = dur();
  await update(ref(db), {
    [`stations/${sid}/match`]: { id: newKey('history'), a: q[0].squadId, b: q[1].squadId, status: 'ondeck', scoreA: 0, scoreB: 0, calledAt: serverTimestamp() },
    [`stations/${sid}/timer`]: { state: 'idle', duration: d, remaining: d },
    [`queue/${q[0].id}`]: null, [`queue/${q[1].id}`]: null
  });
  toast('Squads called to deck');
}

/* ---------------- REFEREE ---------------- */
function renderRef() {
  const ids = stationIds(); if (!ids.includes(curStation)) curStation = ids[0] || 's1';
  $('#refPills').innerHTML = ids.map(id => `<button class="pill ${id === curStation ? 'on' : ''}" data-act="pickStation" data-sid="${id}">${esc(S.stations[id].name || id)}</button>`).join('');
  const st = S.stations[curStation];
  if (!st) { $('#refMatch').innerHTML = '<p class="muted">No stations yet. Ask the admin to run the default setup.</p>'; return; }
  const m = st.match;
  $('#refMatch').innerHTML = m
    ? `<div class="vsr big"><div><span class="lbl">Team A</span><b>${esc(sName(m.a))}</b><div class="sub">${esc(sMembers(m.a))}</div></div><div><b>VS</b></div><div><span class="lbl">Team B</span><b>${esc(sName(m.b))}</b><div class="sub">${esc(sMembers(m.b))}</div></div></div>`
    : '<p class="muted" style="text-align:center">No match on this station yet.</p>';
  $('#refClock').dataset.clock = curStation;
  const t = st.timer?.state || 'idle';
  $('#refState').textContent = { idle: 'Ready', running: 'Running', paused: 'Paused', done: "Time's up" }[t] || t;
  $('#bStart').disabled = t === 'running'; $('#bPause').disabled = t !== 'running';
}

const T = {
  async start(sid) {
    const st = S.stations[sid]; if (!st) return; const t = st.timer || {}; if (t.state === 'running') return;
    const d = dur(); let rem = (t.state === 'paused' || t.state === 'idle') ? (t.remaining ?? d) : d;
    if (!(rem > 0)) rem = d;
    const up = { [`stations/${sid}/timer`]: { state: 'running', duration: d, remaining: rem, endsAt: serverNow() + rem } };
    if (st.match && st.match.status !== 'live') up[`stations/${sid}/match/status`] = 'live';
    await update(ref(db), up);
  },
  async pause(sid) {
    const st = S.stations[sid]; if (!st || st.timer?.state !== 'running') return;
    const d = dur();
    await update(ref(db), { [`stations/${sid}/timer`]: { state: 'paused', duration: d, remaining: timerRemaining(st.timer, serverNow(), d) } });
  },
  async reset(sid) {
    const st = S.stations[sid]; if (!st) return;
    if (st.timer?.state === 'running' && !confirm('Reset the running timer?')) return;
    const d = dur(), up = { [`stations/${sid}/timer`]: { state: 'idle', duration: d, remaining: d } };
    if (st.match && (st.match.status === 'live' || st.match.status === 'scoring')) up[`stations/${sid}/match/status`] = 'stage';
    await update(ref(db), up);
  },
  async adj(sid, delta) {
    const st = S.stations[sid]; if (!st) return; const t = st.timer || {}, d = dur(), now = serverNow();
    if (t.state === 'running') return update(ref(db), { [`stations/${sid}/timer/endsAt`]: Math.max(now + 1000, t.endsAt + delta) });
    const base = t.state === 'done' ? 0 : (t.remaining ?? d);
    const rem = Math.max(0, Math.min(3600000, base + delta));
    await update(ref(db), { [`stations/${sid}/timer`]: { state: t.state === 'done' ? 'paused' : (t.state || 'idle'), duration: d, remaining: rem } });
  }
};

/* ---------------- SCOREKEEPER ---------------- */
function renderScore() {
  const ids = stationIds();
  $('#scoreCards').innerHTML = ids.length ? ids.map(sid => {
    const st = S.stations[sid], m = st.match;
    const head = `<div class="zone">${esc(st.name || sid)}</div><div class="clock sm" data-clock="${sid}"></div>`;
    if (!m) return `<div class="card">${head}<p class="muted" style="text-align:center">No match</p></div>`;
    const box = (side, id, sc) => `<div class="scorebox"><b>${esc(sName(id))}</b><div class="n">${sc || 0}</div><div class="row"><button data-act="score" data-sid="${sid}" data-side="${side}" data-d="-1">-1</button><button data-act="score" data-sid="${sid}" data-side="${side}" data-d="1">+1</button><button class="primary" data-act="score" data-sid="${sid}" data-side="${side}" data-d="${step()}">+${step()}</button></div></div>`;
    const lab = { ondeck: 'On deck', stage: 'On stage', live: 'Live', scoring: "Time's up" }[m.status] || '';
    return `<div class="card">${head}<p style="text-align:center"><span class="tag">${lab}</span></p><div class="vsr">${box('A', m.a, m.scoreA)}${box('B', m.b, m.scoreB)}</div><button class="green big" data-act="submitResult" data-sid="${sid}">Submit final result</button></div>`;
  }).join('') : '<div class="card"><p class="muted">No stations yet.</p></div>';

  const rows = standings(S.squads, S.history).filter(r => r.played > 0);
  $('#boardBox').innerHTML = rows.length ? `<table><tr><th>#</th><th>Squad</th><th>P</th><th>W</th><th>Pts</th></tr>${rows.slice(0, 12).map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.name)}</td><td>${r.played}</td><td>${r.wins}</td><td><b>${r.pts}</b></td></tr>`).join('')}</table>` : '<p class="muted">No results yet.</p>';

  const b = S.bracket;
  if (!b || !b.sf1) {
    $('#bracketAdmin').innerHTML = `<p class="muted">Create the finals bracket from the current top 4.</p><button class="primary big" data-act="bracketCreate" ${rows.length < 4 ? 'disabled' : ''}>Create bracket from Top 4</button>`;
  } else {
    const line = (key, label) => {
      const m = b[key] || {};
      return `<div class="bm"><b style="min-width:80px">${label}</b>${m.a ? `<button class="${m.winner === m.a ? 'green' : ''}" data-act="bracketWin" data-m="${key}" data-side="a">${esc(sName(m.a))}</button>` : '<span class="muted">TBD</span>'}<span>vs</span>${m.b ? `<button class="${m.winner === m.b ? 'green' : ''}" data-act="bracketWin" data-m="${key}" data-side="b">${esc(sName(m.b))}</button>` : '<span class="muted">TBD</span>'}${m.winner ? `<button class="danger" data-act="bracketClear" data-m="${key}">Clear</button>` : ''}</div>`;
    };
    $('#bracketAdmin').innerHTML = `<p class="hint" style="margin:0 0 6px">Tap the winner of each match.</p>${line('sf1', 'Semi 1')}${line('sf2', 'Semi 2')}${line('final', 'Final')}`;
  }

  const hist = toList(S.history).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  $('#histList').innerHTML = hist.map(h => `<div class="item"><div><b>${esc(h.aName)} ${h.scoreA} - ${h.scoreB} ${esc(h.bName)}</b><div class="sub">${esc(h.zone)} &middot; ${esc(h.phase || '')} &middot; ${h.ts ? new Date(h.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</div></div><div class="acts"><button data-act="histEdit" data-id="${h.id}">Edit</button><button class="danger" data-act="histDel" data-id="${h.id}">Delete</button></div></div>`).join('') || '<p class="muted">No matches recorded yet.</p>';
}

async function submitResult(sid) {
  const st = S.stations[sid], m = st?.match; if (!m) return;
  const sa = m.scoreA || 0, sb = m.scoreB || 0;
  if (!confirm(`Submit ${sName(m.a)} ${sa} - ${sb} ${sName(m.b)}?`)) return;
  const d = dur(), up = {};
  up[`history/${newKey('history')}`] = { station: sid, zone: st.name || sid, a: m.a, b: m.b, aName: sName(m.a), bName: sName(m.b), scoreA: sa, scoreB: sb, phase: S.settings.phase || 'qualifiers', ts: serverTimestamp() };
  up[`stations/${sid}/match`] = null;
  up[`stations/${sid}/timer`] = { state: 'idle', duration: d, remaining: d };
  if (S.settings.autoRequeue !== false) {
    const inQ = new Set(sortedQueue().map(x => x.squadId));
    [m.a, m.b].forEach(id => { if (!inQ.has(id)) up[`queue/${newKey('queue')}`] = { squadId: id, ts: serverTimestamp() }; });
  }
  await update(ref(db), up);
  toast('Result saved');
}

/* ---------------- ADMIN ---------------- */
function renderAdmin() { $('#adminNote').hidden = stationIds().length > 0 && !!S.settings.matchSeconds; }
function fillSettings() {
  const s = S.settings || {};
  $('#setSec').value = s.matchSeconds || 120; $('#setStep').value = s.scoreStep || 5;
  $('#setPhase').value = s.phase || 'qualifiers'; $('#setAuto').checked = s.autoRequeue !== false; $('#setReg').checked = s.registrationOpen !== false;
}
function fillStations() {
  const def = { s1: 'Buzzer Blitz', s2: 'Agility Sprint', s3: 'The IEEE Vault' };
  ['s1', 's2', 's3'].forEach(id => $('#stn_' + id).value = S.stations?.[id]?.name || def[id]);
}
function fillPrizes() {
  const list = arr(S.prizes);
  $('#prizeText').value = (list.length ? list : [
    { place: '1st Place', title: 'Grand prize (placeholder)', desc: 'To be announced' },
    { place: '2nd Place', title: 'Runner-up prize (placeholder)', desc: 'To be announced' },
    { place: '3rd Place', title: 'Third prize (placeholder)', desc: 'To be announced' },
    { place: 'Everyone', title: 'Goodies for all players', desc: 'To be announced' }
  ]).map(p => `${p.place} | ${p.title} | ${p.desc}`).join('\n');
}

function exportCsv() {
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const rows = [['Name', 'Student ID', 'Phone', 'Group size', 'Members', 'Source', 'Status', 'Code', 'Squad']];
  toList(S.entries).forEach(e => rows.push([e.name, e.studentId, e.phone, e.size, arr(e.members).join('; '), e.source, e.status, e.code, sName(e.squadId)]));
  const blob = new Blob(['﻿' + rows.map(r => r.map(q).join(',')).join('\n')], { type: 'text/csv' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'winter-showdown-registrations.csv'; a.click();
}

/* ---------------- click handlers ---------------- */
const H = {
  tab: d => { tab = d.t; localStorage.ws_tab = tab; applyRoles(); },
  checkin: d => update(ref(db, 'entries/' + d.id), { status: 'checked_in', checkedInAt: serverTimestamp() }),
  undoCheckin: d => update(ref(db, 'entries/' + d.id), { status: 'registered', checkedInAt: null }),
  cancelEntry: d => update(ref(db, 'entries/' + d.id), { status: 'cancelled' }),
  restoreEntry: d => update(ref(db, 'entries/' + d.id), { status: 'registered' }),
  form: () => doForm(false),
  formForce: () => doForm(true),
  renameSquad: d => { const n = prompt('Squad name', sName(d.id)); if (n && n.trim()) return update(ref(db, 'squads/' + d.id), { name: n.trim().slice(0, 40) }); },
  disband: d => {
    if (busySquads().has(d.id)) return toast('Squad is on a station right now', true);
    if (!confirm(`Disband ${sName(d.id)}? Players return to the check-in pool.`)) return;
    const up = { [`squads/${d.id}`]: null };
    arr(S.squads[d.id]?.entryIds).forEach(eid => { up[`entries/${eid}/squadId`] = null; up[`entries/${eid}/status`] = 'checked_in'; });
    sortedQueue().filter(x => x.squadId === d.id).forEach(x => up[`queue/${x.id}`] = null);
    return update(ref(db), up);
  },
  qAdd: d => { if (sortedQueue().some(x => x.squadId === d.id)) return; return set(ref(db, 'queue/' + newKey('queue')), { squadId: d.id, ts: serverTimestamp() }); },
  qAddAll: () => {
    const inQ = new Set(sortedQueue().map(x => x.squadId)), onSt = busySquads(), up = {};
    toList(S.squads).sort((a, b) => a.n - b.n).forEach(s => { if (!inQ.has(s.id) && !onSt.has(s.id)) up[`queue/${newKey('queue')}`] = { squadId: s.id, ts: serverTimestamp() }; });
    if (!Object.keys(up).length) return toast('No idle squads');
    return update(ref(db), up);
  },
  qFront: d => update(ref(db, 'queue/' + d.id), { ts: frontTs(0) }),
  qBack: d => update(ref(db, 'queue/' + d.id), { ts: serverNow() }),
  qRemove: d => { if (confirm('Remove this squad from the queue?')) return remove(ref(db, 'queue/' + d.id)); },
  callPair: d => callPair(d.sid),
  onStage: d => update(ref(db), { [`stations/${d.sid}/match/status`]: 'stage' }),
  replace: d => {
    const q = sortedQueue(), m = S.stations[d.sid]?.match; if (!m) return;
    if (!q.length) return toast('Queue is empty, nobody to swap in', true);
    const next = q[0], old = m[d.side];
    return update(ref(db), {
      [`stations/${d.sid}/match/${d.side}`]: next.squadId, [`stations/${d.sid}/match/calledAt`]: serverTimestamp(),
      [`queue/${next.id}`]: null, [`queue/${newKey('queue')}`]: { squadId: old, ts: serverTimestamp() }
    });
  },
  cancelMatch: d => {
    const m = S.stations[d.sid]?.match; if (!m) return;
    if (!confirm('Cancel this match and return both squads to the front of the queue?')) return;
    const dd = dur();
    return update(ref(db), {
      [`stations/${d.sid}/match`]: null, [`stations/${d.sid}/timer`]: { state: 'idle', duration: dd, remaining: dd },
      [`queue/${newKey('queue')}`]: { squadId: m.a, ts: frontTs(0) }, [`queue/${newKey('queue')}`]: { squadId: m.b, ts: frontTs(1) }
    });
  },
  pickStation: d => { curStation = d.sid; localStorage.ws_station = d.sid; schedule(); },
  refStart: () => T.start(curStation),
  refPause: () => T.pause(curStation),
  refReset: () => T.reset(curStation),
  refAdj: d => T.adj(curStation, Number(d.d)),
  score: d => {
    const m = S.stations[d.sid]?.match; if (!m) return;
    const k = 'score' + d.side;
    return update(ref(db), { [`stations/${d.sid}/match/${k}`]: Math.max(0, (m[k] || 0) + Number(d.d)) });
  },
  submitResult: d => submitResult(d.sid),
  histEdit: d => {
    const h = S.history[d.id]; if (!h) return;
    const a = prompt(`${h.aName} score`, h.scoreA); if (a === null) return;
    const b = prompt(`${h.bName} score`, h.scoreB); if (b === null) return;
    if (isNaN(Number(a)) || isNaN(Number(b))) return toast('Scores must be numbers', true);
    return update(ref(db, 'history/' + d.id), { scoreA: Number(a), scoreB: Number(b) });
  },
  histDel: d => { if (confirm('Delete this match result?')) return remove(ref(db, 'history/' + d.id)); },
  bracketCreate: () => {
    const top = standings(S.squads, S.history).filter(r => r.played > 0).slice(0, 4);
    if (top.length < 4) return toast('Need at least 4 squads with results', true);
    return update(ref(db), { 'bracket/sf1': { a: top[0].id, b: top[3].id }, 'bracket/sf2': { a: top[1].id, b: top[2].id }, 'bracket/final': { a: null, b: null } });
  },
  bracketWin: d => {
    const id = S.bracket?.[d.m]?.[d.side]; if (!id) return;
    const up = { [`bracket/${d.m}/winner`]: id };
    if (d.m === 'sf1') up['bracket/final/a'] = id; if (d.m === 'sf2') up['bracket/final/b'] = id;
    return update(ref(db), up);
  },
  bracketClear: d => {
    const up = { [`bracket/${d.m}/winner`]: null };
    if (d.m === 'sf1') up['bracket/final/a'] = null; if (d.m === 'sf2') up['bracket/final/b'] = null;
    if (d.m !== 'final') up['bracket/final/winner'] = null;
    return update(ref(db), up);
  },
  initDefaults: () => {
    const up = {};
    if (!S.settings.matchSeconds) up.settings = { matchSeconds: 120, scoreStep: 5, autoRequeue: true, registrationOpen: true, phase: 'qualifiers' };
    const names = { s1: 'Buzzer Blitz', s2: 'Agility Sprint', s3: 'The IEEE Vault' };
    Object.entries(names).forEach(([id, n]) => { if (!S.stations[id]) up[`stations/${id}/name`] = n; });
    if (!S.prizes) up.prizes = [
      { place: '1st Place', title: 'Grand prize (placeholder)', desc: 'To be announced' },
      { place: '2nd Place', title: 'Runner-up prize (placeholder)', desc: 'To be announced' },
      { place: '3rd Place', title: 'Third prize (placeholder)', desc: 'To be announced' },
      { place: 'Everyone', title: 'Goodies for all players', desc: 'To be announced' }];
    if (!Object.keys(up).length) return toast('Already set up');
    return update(ref(db), up).then(() => toast('Default setup created'));
  },
  saveSettings: () => set(ref(db, 'settings'), {
    matchSeconds: Math.max(10, Number($('#setSec').value) || 120), scoreStep: Math.max(1, Number($('#setStep').value) || 5),
    phase: $('#setPhase').value, autoRequeue: $('#setAuto').checked, registrationOpen: $('#setReg').checked
  }).then(() => toast('Settings saved')),
  saveStations: () => {
    const up = {}; ['s1', 's2', 's3'].forEach(id => { const v = $('#stn_' + id).value.trim(); if (v) up[`stations/${id}/name`] = v; });
    return update(ref(db), up).then(() => toast('Names saved'));
  },
  publishAnn: () => { const t = $('#annText').value.trim(); if (!t) return; return set(ref(db, 'announcement'), { text: t.slice(0, 200), ts: serverTimestamp() }).then(() => toast('Published')); },
  clearAnn: () => remove(ref(db, 'announcement')).then(() => { $('#annText').value = ''; toast('Cleared'); }),
  savePrizes: () => {
    const list = $('#prizeText').value.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const [place = '', title = '', ...d] = l.split('|').map(x => x.trim()); return { place, title, desc: d.join(' | ') }; });
    return set(ref(db, 'prizes'), list.length ? list : null).then(() => toast('Prizes saved'));
  },
  exportCsv: () => exportCsv(),
  resetAll: () => {
    if ($('#resetConfirm').value.trim() !== 'RESET') return toast('Type RESET first', true);
    if (!confirm('This deletes ALL event data. Continue?')) return;
    const up = { entries: null, squads: null, queue: null, history: null, bracket: null, announcement: null, meta: null };
    stationIds().forEach(id => { up[`stations/${id}/match`] = null; up[`stations/${id}/timer`] = null; });
    return update(ref(db), up).then(() => { $('#resetConfirm').value = ''; toast('Event data reset'); });
  }
};

document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
  const fn = H[b.dataset.act]; if (!fn) return;
  run(async () => { await fn(b.dataset); });
});

boot();
