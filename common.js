// Shared Firebase setup, clock sync, sounds, alerts.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getDatabase, ref, onValue, set, update, push, remove, get, runTransaction, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { firebaseConfig } from "./firebase-config.js";

export { ref, onValue, set, update, push, remove, get, runTransaction, serverTimestamp };

const ok = v => !!v && !String(v).startsWith("PASTE");
export const configured = ok(firebaseConfig.apiKey) && ok(firebaseConfig.databaseURL);
export const app = configured ? initializeApp(firebaseConfig) : null;
export const db = configured ? getDatabase(app) : null;
export const auth = configured ? getAuth(app) : null;

// Server-synced clock: every phone/PC agrees on "now", so timers match everywhere.
let offset = 0;
if (configured) onValue(ref(db, ".info/serverTimeOffset"), s => { offset = s.val() || 0; });
export const serverNow = () => Date.now() + offset;

let userPromise = null;
export function ready() {
  if (!userPromise) userPromise = new Promise((resolve, reject) => {
    let signing = false;
    onAuthStateChanged(auth, async u => {
      if (u) return resolve(u);
      if (signing) return;
      signing = true;
      try { await signInAnonymously(auth); } catch (e) { userPromise = null; reject(e); }
    });
  });
  return userPromise;
}

// ---------- sound / alerts ----------
let actx = null;
export function unlockAudio() {
  try {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state !== "running") actx.resume();
  } catch (e) { /* ignore */ }
}
export const audioReady = () => !!actx && actx.state === "running";

function tone(f, t, d, type = "sine", v = 0.35) {
  const o = actx.createOscillator(), g = actx.createGain(), t0 = actx.currentTime + t;
  o.type = type; o.frequency.value = f;
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(v, t0 + 0.02);
  g.gain.linearRampToValueAtTime(0.0001, t0 + d);
  o.connect(g); g.connect(actx.destination);
  o.start(t0); o.stop(t0 + d + 0.05);
}

// kinds: 'deck' (loud jingle), 'next' (soft ding-dong), 'end' (buzzer)
export function playSound(kind) {
  unlockAudio();
  if (!actx) return;
  if (kind === "deck") {
    const E = 659, G = 784, C = 523, D = 587;
    [[E, 0, .2], [E, .25, .2], [E, .5, .45], [E, 1.05, .2], [E, 1.3, .2], [E, 1.55, .45],
     [E, 2.1, .2], [G, 2.35, .2], [C, 2.6, .3], [D, 2.9, .2], [E, 3.15, .6]].forEach(([f, t, d]) => tone(f, t, d, "triangle", 0.55));
  } else if (kind === "next") {
    tone(660, 0, .25, "sine", .4); tone(880, .3, .4, "sine", .4);
  } else if (kind === "end") {
    tone(200, 0, .8, "sawtooth", .45); tone(200, 1, .8, "sawtooth", .45);
  }
}

export function vibrate(p) { try { navigator.vibrate && navigator.vibrate(p); } catch (e) { /* ignore */ } }

export function notify(title, body) {
  try {
    if ("Notification" in window && Notification.permission === "granted") new Notification(title, { body, tag: "ws-alert" });
  } catch (e) { /* some mobile browsers only allow service-worker notifications */ }
}

let wl = null, wantAwake = false;
export async function keepAwake() {
  wantAwake = true;
  try { if ("wakeLock" in navigator) wl = await navigator.wakeLock.request("screen"); } catch (e) { /* ignore */ }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden && wantAwake) keepAwake(); });
