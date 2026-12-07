// Pure helper logic (no Firebase imports) so it can be tested on its own.

export const FESTIVE = ['Snowflake','Frostbite','Blizzard','Icicle','Jingle','Mistletoe','Snowdrift','Tinsel','Evergreen','Candy Cane','Polar','Avalanche','Glacier','Holly','Sleigh','Nutcracker','Reindeer','Gingerbread','Aurora','Yeti'];
export const squadName = n => `${FESTIVE[(n - 1) % FESTIVE.length]} ${n}`;

export const arr = x => Array.isArray(x) ? x.filter(v => v != null) : (x && typeof x === 'object' ? Object.values(x) : []);
export const toList = obj => obj ? Object.entries(obj).map(([id, v]) => ({ id, ...(v && typeof v === 'object' ? v : {}) })) : [];
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmt = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

// ---- timer (state lives in the database; every device computes the same clock) ----
// timer = { state: 'idle'|'running'|'paused'|'done', remaining, endsAt, duration }
export function timerRemaining(t, now, dur) {
  if (!t) return dur;
  if (t.state === 'running') return Math.max(0, (t.endsAt || 0) - now);
  if (t.state === 'done') return 0;
  return t.remaining ?? dur;
}
export const timerExpired = (t, now) => !!t && (t.state === 'done' || (t.state === 'running' && (t.endsAt || 0) - now <= 0));

// ---- standings from match history ----
export function standings(squads, history) {
  const m = {};
  Object.entries(squads || {}).forEach(([id, s]) => { m[id] = { id, name: s.name, members: arr(s.members), pts: 0, wins: 0, played: 0 }; });
  Object.values(history || {}).forEach(h => {
    [['a', 'scoreA', 'scoreB'], ['b', 'scoreB', 'scoreA']].forEach(([k, mine, theirs]) => {
      const r = m[h[k]]; if (!r) return;
      const my = Number(h[mine]) || 0, op = Number(h[theirs]) || 0;
      r.played++; r.pts += my; if (my > op) r.wins++;
    });
  });
  return Object.values(m).sort((x, y) => y.pts - x.pts || y.wins - x.wins || x.played - y.played || String(x.name).localeCompare(String(y.name)));
}

// ---- random squad formation ----
export function shuffle(a) {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// pool: checked-in entries without a squad. Each entry = a person, a duo or a trio that wants to stay together.
// Returns { groups: [{entries, members}], left: [entries still waiting] }.
export function formSquads(pool, force = false) {
  const size = e => Math.min(3, Math.max(1, arr(e.members).length || Number(e.size) || 1));
  const trios = [], duos = [], solos = [], groups = [];
  shuffle(pool).forEach(e => { const n = size(e); (n === 3 ? trios : n === 2 ? duos : solos).push(e); });
  const mk = es => groups.push({ entries: es, members: es.flatMap(e => arr(e.members)) });
  trios.forEach(e => mk([e]));
  while (duos.length && solos.length) mk([duos.pop(), solos.pop()]);
  while (solos.length >= 3) mk([solos.pop(), solos.pop(), solos.pop()]);
  if (force) {
    duos.splice(0).forEach(d => mk([d]));
    if (solos.length) mk(solos.splice(0));
    return { groups, left: [] };
  }
  return { groups, left: [...duos, ...solos] };
}

export const genCode = () => {
  const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = '';
  for (let i = 0; i < 4; i++) s += c[Math.floor(Math.random() * c.length)];
  return s;
};
