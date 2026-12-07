import { configured, ready, db, ref, onValue, push, set, serverTimestamp, serverNow, playSound, unlockAudio, audioReady, vibrate, notify, keepAwake } from './common.js';
import { arr, toList, esc, fmt, timerRemaining, timerExpired, standings, genCode } from './logic.js';

const $ = s => document.querySelector(s);

/* ================= decorations (work without the backend) ================= */
(function lights() { const l = $('.lights'); for (let i = 0; i < 24; i++) l.appendChild(document.createElement('i')); })();

(function countdown() {
  const start = new Date('2026-12-16T15:30:00+02:00').getTime();
  const end = new Date('2026-12-17T17:00:00+02:00').getTime();
  const p = n => String(n).padStart(2, '0');
  function tick() {
    const now = Date.now(); let diff = start - now;
    if (diff <= 0) { $('#countLabel').textContent = now < end ? 'Winter Showdown is happening now!' : 'Thanks for playing! See you next year.'; diff = 0; }
    const s = Math.floor(diff / 1000);
    $('#d').textContent = p(Math.floor(s / 86400)); $('#h').textContent = p(Math.floor(s % 86400 / 3600));
    $('#m').textContent = p(Math.floor(s % 3600 / 60)); $('#s').textContent = p(s % 60);
  }
  tick(); setInterval(tick, 1000);
})();

(function snow() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const c = $('#snow'), x = c.getContext('2d'); let W, H; const f = [];
  const size = () => { W = c.width = c.offsetWidth; H = c.height = c.offsetHeight; };
  size(); addEventListener('resize', size);
  for (let i = 0; i < 110; i++) f.push({ x: Math.random() * 2000, y: Math.random() * 1000, r: Math.random() * 3 + 1, v: Math.random() + .4, o: Math.random() * .6 + .3, p: Math.random() * 6 });
  (function draw() {
    x.clearRect(0, 0, W, H);
    f.forEach(s => { s.y += s.v; s.p += .01; s.x += Math.sin(s.p) * .5; if (s.y > H) { s.y = -5; s.x = Math.random() * W; } if (s.x > W) s.x = 0; x.beginPath(); x.arc(s.x, s.y, s.r, 0, 6.283); x.fillStyle = `rgba(255,255,255,${s.o})`; x.fill(); });
    requestAnimationFrame(draw);
  })();
})();

/* partner fields in the form */
function syncPartners() {
  const n = Number(document.querySelector('input[name=size]:checked').value);
  $('#partners').hidden = n < 2; $('#p2wrap').hidden = n < 3;
}
document.querySelectorAll('input[name=size]').forEach(r => r.addEventListener('change', syncPartners));

/* ================= live app ================= */


const S = { settings: {}, stations: {}, queue: {}, squads: {}, history: {}, bracket: null, prizes: null, announcement: null, entry: null };
const DUR = () => (Number(S.settings?.matchSeconds) || 120) * 1000;
const Q = () => toList(S.queue).sort((a, b) => (a.ts - b.ts) || (a.id < b.id ? -1 : 1));
const sqName = id => S.squads?.[id]?.name || 'TBD';
const myId = () => S.entry?.squadId || localStorage.ws_squad || null;

let pending = false;
const render = () => { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; renderAll(); }); };

function init() {
  ready().catch(e => showErr('Could not connect: ' + e.message + ' (organizers: enable Anonymous sign-in in Firebase).'));
  ['settings', 'stations', 'queue', 'squads', 'history', 'bracket', 'prizes', 'announcement'].forEach(k =>
    onValue(ref(db, k), s => { S[k] = s.val(); render(); }, err => console.warn(k, err.message)));
  watchEntry(localStorage.ws_entry);
  setInterval(tick, 250);
  $('#alertBtn').addEventListener('click', enableAlerts);
  $('#ovClose').addEventListener('click', closeOverlay);
  ['click', 'touchstart'].forEach(ev => document.addEventListener(ev, () => unlockAudio(), { passive: true }));
  if (localStorage.ws_alerts === '1') updateAlertBtn(true);
}

let unsubEntry = null;
function watchEntry(id) {
  if (unsubEntry) { unsubEntry(); unsubEntry = null; }
  if (!id) { S.entry = null; render(); return; }
  unsubEntry = onValue(ref(db, 'entries/' + id), s => { S.entry = s.val(); render(); }, () => { S.entry = null; render(); });
}

/* ---------- clocks ---------- */
function tick() {
  const now = serverNow();
  document.querySelectorAll('[data-clock]').forEach(el => {
    const st = S.stations?.[el.dataset.clock]; if (!st) return;
    el.textContent = fmt(timerRemaining(st.timer, now, DUR()));
    el.classList.toggle('run', st.timer?.state === 'running' && !timerExpired(st.timer, now));
    el.classList.toggle('end', timerExpired(st.timer, now));
  });
}

/* ---------- rendering ---------- */
function renderAll() {
  const a = S.announcement;
  $('#announce').hidden = !(a && a.text); if (a && a.text) $('#announce').textContent = '📢 ' + a.text;
  const open = S.settings?.registrationOpen !== false;
  $('#regForm').hidden = !open || !!S.entry; $('#regClosed').hidden = open || !!S.entry;
  renderTicket(); renderMy(); renderStations(); renderQueue(); renderBoard(); renderBracket(); renderPrizes();
  checkAlerts();
  tick();
}

function renderTicket() {
  const el = $('#ticket'), e = S.entry;
  el.hidden = !e;
  if (!e) return;
  const stat = e.status === 'squadded' ? `Squad assigned: <b>${esc(S.squads?.[e.squadId]?.name || '')}</b>. Watch the live queue below.`
    : e.status === 'checked_in' ? 'You are checked in. Your squad is being formed.'
    : e.status === 'cancelled' ? 'This registration was cancelled. Ask the desk for help.'
    : 'Show this code at the registration desk to check in.';
  el.innerHTML = `<div class="ticket"><div class="small">Registered: ${esc(arr(e.members).join(', '))}</div><div class="code">${esc(e.code)}</div><div class="small">${stat}</div><button class="btn" id="another" type="button">Register someone else</button></div>`;
  $('#another').onclick = () => { localStorage.removeItem('ws_entry'); watchEntry(null); };
}

function renderMy() {
  const id = myId(), el = $('#myCard');
  let cls = '', html = '';
  if (!id) {
    html = `<h3>Where is my squad?</h3><p class="mem">${S.entry ? 'Check in at the desk and your squad will show up here.' : 'Registered already? Find your squad by typing your name once you are checked in.'}</p>`;
  } else if (!S.squads?.[id]) {
    html = `<h3>Squad not found</h3>`;
  } else {
    const sq = S.squads[id]; const q = Q(); let big = '', sub = '';
    const hit = Object.entries(S.stations || {}).find(([, st]) => st.match && (st.match.a === id || st.match.b === id));
    if (hit) {
      const [, st] = hit, m = st.match, opp = m.a === id ? m.b : m.a;
      if (m.status === 'ondeck') { cls = 'deck'; big = `🔔 GO NOW: ${esc(st.name)}`; sub = `You're on deck vs ${esc(sqName(opp))}`; }
      else if (m.status === 'stage') { cls = 'deck'; big = `🎯 On stage: ${esc(st.name)}`; sub = `vs ${esc(sqName(opp))}. Get ready!`; }
      else if (m.status === 'live') { cls = 'deck'; big = `🔥 LIVE at ${esc(st.name)}`; sub = `vs ${esc(sqName(opp))}`; }
      else { big = `Counting points at ${esc(st.name)}`; sub = `vs ${esc(sqName(opp))}`; }
    } else {
      const i = q.findIndex(x => x.squadId === id);
      if (i >= 0) { cls = i < 2 ? 'soon' : ''; big = i < 2 ? `⏳ You're in the NEXT match (#${i + 1})` : `#${i + 1} in the queue`; sub = i < 2 ? 'Stay close to the Social Hub!' : `${i} squad${i > 1 ? 's' : ''} ahead of you`; }
      else { big = 'Resting / not in the queue right now'; sub = 'The queue team will call you when it is your turn.'; }
    }
    const rank = standings(S.squads, S.history).filter(r => r.played > 0).findIndex(r => r.id === id);
    html = `<h3>${esc(sq.name)}</h3><div class="mem">${esc(arr(sq.members).join(' • '))}</div><div class="big">${big}</div><div class="mem">${sub}</div>${rank >= 0 ? `<div class="mem">Leaderboard: #${rank + 1}</div>` : ''}`;
  }
  html += `<div class="find"><input id="findName" type="text" placeholder="Find my squad by name…" autocomplete="off"><div class="res" id="findRes"></div></div>`;
  const keep = document.activeElement?.id === 'findName' ? $('#findName').value : '';
  el.className = 'mycard ' + cls; el.innerHTML = html;
  const inp = $('#findName');
  if (keep) { inp.value = keep; inp.focus(); }
  const doFind = () => {
    const v = inp.value.trim().toLowerCase(); const res = $('#findRes');
    if (v.length < 2) { res.innerHTML = ''; return; }
    const hits = toList(S.squads).filter(s => arr(s.members).join(' ').toLowerCase().includes(v)).slice(0, 6);
    res.innerHTML = hits.length ? hits.map(s => `<button data-sq="${s.id}">${esc(s.name)}: ${esc(arr(s.members).join(', '))}</button>`).join('') : '<span class="mem">No match yet (squads appear after check-in)</span>';
    res.querySelectorAll('button').forEach(b => b.onclick = () => { localStorage.ws_squad = b.dataset.sq; render(); });
  };
  inp.oninput = doFind; if (keep) doFind();
}

function renderStations() {
  const ids = Object.keys(S.stations || {}).sort(), me = myId(), el = $('#stationGrid');
  if (!ids.length) { el.innerHTML = '<p class="empty" style="grid-column:1/-1">Stations open on event day. Check back soon!</p>'; return; }
  el.innerHTML = ids.map(id => {
    const st = S.stations[id], m = st.match; let status = 'Open: waiting for the next squads', cls = '', vs = '';
    if (m) {
      const map = { ondeck: ['ON DECK: squads called', 'deck'], stage: ['On stage: get ready', 'stage'], live: ['LIVE', 'live'], scoring: ["Time's up: counting points", 'score'] };
      [status, cls] = map[m.status] || ['', ''];
      if (m.status === 'live' && st.timer?.state === 'paused') status = 'PAUSED';
      const showSc = m.status === 'live' || m.status === 'scoring';
      const side = (sid, sc) => `<div class="side ${sid === me ? 'me' : ''}"><b>${esc(sqName(sid))}</b>${showSc ? `<span class="sc">${sc || 0}</span>` : ''}</div>`;
      vs = `<div class="vs">${side(m.a, m.scoreA)}<div class="x">VS</div>${side(m.b, m.scoreB)}</div>`;
    }
    return `<div class="st ${cls}"><div class="zone">${esc(st.name || id)}</div><div class="clock" data-clock="${id}">${fmt(DUR())}</div>${vs}<div class="stat">${status}</div></div>`;
  }).join('');
}

function renderQueue() {
  const q = Q(), me = myId(), el = $('#queueBox');
  if (!q.length) { el.innerHTML = '<p class="empty">Queue is empty.</p>'; return; }
  el.innerHTML = q.slice(0, 12).map((x, i) => `<div class="qrow ${x.squadId === me ? 'me' : ''}"><div class="n">${i + 1}</div><div>${esc(sqName(x.squadId))}${x.squadId === me ? ' (you)' : ''}<small>${esc(arr(S.squads?.[x.squadId]?.members).join(', '))}</small></div></div>`).join('')
    + (q.length > 12 ? `<p class="empty">+ ${q.length - 12} more squads waiting</p>` : '');
}

function renderBoard() {
  const rows = standings(S.squads, S.history).filter(r => r.played > 0), me = myId(), el = $('#board');
  if (!rows.length) { el.innerHTML = '<p class="empty">Scores will appear here once matches start.</p>'; return; }
  el.innerHTML = `<table><tr><th class="num">#</th><th>Squad</th><th class="num">Played</th><th class="num">Wins</th><th class="num">Points</th></tr>${rows.slice(0, 20).map((r, i) =>
    `<tr class="${r.id === me ? 'me' : i < 4 ? 'top' : ''}"><td class="num">${i + 1}</td><td>${esc(r.name)}<br><small>${esc(r.members.join(', '))}</small></td><td class="num">${r.played}</td><td class="num">${r.wins}</td><td class="num">${r.pts}</td></tr>`).join('')}</table>`;
}

function renderBracket() {
  const b = S.bracket, el = $('#bracketBox');
  if (!b || !b.sf1) { el.innerHTML = '<p class="sub" style="margin-top:10px">The Top 4 bracket appears after the qualifiers.</p>'; return; }
  const row = (id, w) => `<div class="${w && w === id ? 'w' : ''} ${id ? '' : 'tbd'}">${id ? esc(sqName(id)) : 'TBD'}</div>`;
  const mt = m => `<div class="match">${row(m?.a, m?.winner)}${row(m?.b, m?.winner)}</div>`;
  el.innerHTML = `<div class="bracket"><div class="col"><h4>Semi-finals</h4>${mt(b.sf1)}${mt(b.sf2)}</div><div class="col"><h4>Final</h4>${mt(b.final)}</div><div class="champ"><small>Champions</small>🏆 ${b.final?.winner ? esc(sqName(b.final.winner)) : 'TBD'}</div></div>`;
}

function renderPrizes() {
  let list = arr(S.prizes);
  if (!list.length) list = [
    { place: '1st Place', title: 'Grand prize (to be announced)', desc: 'Details coming soon.' },
    { place: '2nd Place', title: 'Runner-up prize (to be announced)', desc: 'Details coming soon.' },
    { place: '3rd Place', title: 'Third prize (to be announced)', desc: 'Details coming soon.' },
    { place: 'Everyone', title: 'Goodies for all players', desc: 'Details coming soon.' }];
  $('#prizeGrid').innerHTML = list.map(p => `<div class="prize"><div class="pl">${esc(p.place)}</div><h3>${esc(p.title)}</h3><p>${esc(p.desc)}</p></div>`).join('');
}

/* ---------- alerts ---------- */
const alerted = new Set();
let repeater = null;

function checkAlerts() {
  const id = myId(); if (!id) return;
  for (const [sid, st] of Object.entries(S.stations || {})) {
    const m = st.match;
    if (!m || (m.a !== id && m.b !== id) || m.status !== 'ondeck') continue;
    const k = `deck:${sid}:${m.id}:${id}`; if (alerted.has(k)) continue;
    alerted.add(k);
    fire('deck', "🔔 YOUR SQUAD IS ON DECK!", `Go to ${st.name || 'your station'} now. You're playing ${sqName(m.a === id ? m.b : m.a)}.`);
  }
  const q = Q(), i = q.findIndex(x => x.squadId === id);
  if (i >= 0 && i < 2) {
    const k = 'next:' + q[i].id;
    if (!alerted.has(k)) { alerted.add(k); fire('next', "⏳ You're up next!", 'Head to the Social Hub and get ready. You will be called to deck soon.'); }
  }
}

function fire(kind, title, body) {
  $('#ovTitle').textContent = title; $('#ovBody').textContent = body;
  $('#overlay').className = 'overlay' + (kind === 'deck' ? '' : ' soft'); $('#overlay').hidden = false;
  playSound(kind); vibrate(kind === 'deck' ? [400, 150, 400, 150, 800] : [200, 100, 200]); notify(title, body);
  clearInterval(repeater);
  if (kind === 'deck') { let n = 0; repeater = setInterval(() => { if ($('#overlay').hidden || ++n > 4) return clearInterval(repeater); playSound('deck'); vibrate([300, 150, 300]); }, 6000); }
}
function closeOverlay() { $('#overlay').hidden = true; clearInterval(repeater); }

async function enableAlerts() {
  unlockAudio(); playSound('next'); keepAwake();
  try { if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission(); } catch (e) { /* ignore */ }
  localStorage.ws_alerts = '1'; updateAlertBtn(true);
}
function updateAlertBtn(on) {
  $('#alertBtn').textContent = on ? '🔔 Alerts on (tap to test)' : '🔔 Enable alerts';
  $('#alertHint').textContent = on ? 'Keep this page open and your screen on. If you hear nothing, check your phone is not on silent.' : 'Sound + vibration when you are on deck. Keep this page open.';
}

/* ---------- registration ---------- */
function showErr(msg) { const e = $('#regErr'); e.textContent = msg; e.hidden = !msg; }

$('#regForm').addEventListener('submit', async ev => {
  ev.preventDefault(); showErr('');
  if (!configured) return;
  const size = Number(document.querySelector('input[name=size]:checked').value);
  const name = $('#fName').value.trim(), studentId = $('#fId').value.trim(), phone = $('#fPhone').value.trim();
  const partners = [$('#fP1').value.trim(), $('#fP2').value.trim()].slice(0, size - 1);
  if (!name || !studentId) return showErr('Please enter your name and student ID.');
  if (partners.some(p => !p)) return showErr('Please enter your teammates\' names (or choose Solo).');
  const code = genCode();
  $('#regBtn').disabled = true;
  try {
    await ready();
    const r = push(ref(db, 'entries'));
    await set(r, { name, studentId, phone, size, members: [name, ...partners], status: 'registered', source: 'online', code, createdAt: serverTimestamp() });
    localStorage.ws_entry = r.key; watchEntry(r.key);
    $('#regForm').reset(); syncPartners();
    $('#ticket').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) {
    showErr(/permission/i.test(e.message) ? 'Registration is closed or temporarily unavailable. Please register at the desk.' : 'Could not register: ' + e.message);
  } finally { $('#regBtn').disabled = false; }
});

/* ---------- start ---------- */
if (!configured) {
  $('#setupWarn').hidden = false;
  $('#myCard').innerHTML = '<p class="empty">Live queue is not connected yet.</p>';
  $('#regForm').hidden = true;
  $('#board').innerHTML = '<p class="empty">Coming soon.</p>';
  $('#bracketBox').innerHTML = '<p class="empty">Appears after the qualifiers.</p>';
  renderPrizes();
} else init();
