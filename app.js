/* ==========================================================================
   IEEE GUC — WINTER SHOWDOWN (DEC 16–17, 2026)
   Application Logic (Firebase Compat SDK + Local Fallback)
   ========================================================================== */

const LOCAL_STATE_KEY = "ws_clean_state_v4";
const FB_OVERRIDE_KEY = "ws_firebase_config";
const MY_SQUAD_KEY = "ws_my_squad_id";
const MY_IDENTITY_KEY = "ws_my_identity";

const DEFAULT_EVENT_INFO = {
  title: "WINTER SHOWDOWN",
  meta: "Social Hub · GUC Campus · Dec 16–17, 2026",
  about:
    "Team up in squads of 3 for a high-energy 120-second gauntlet across three fast-paced arena zones. Race the clock, outsmart rival squads, and climb the live leaderboard to qualify for the Top 4 Championship Finale!",
  z1Title: "Zone 1 · Trivia Blitz",
  z1Desc:
    "Rapid-fire general & tech trivia. Buzz in fast and answer accurately to build your early lead.",
  z2Title: "Zone 2 · Obstacle Sprint",
  z2Desc:
    "Physical precision & speed challenge. Clear the lane cleanly without faults.",
  z3Title: "Zone 3 · Code Cracker",
  z3Desc:
    "Decode the final lock before the 2:00 buzzer sounds to claim massive completion bonuses.",
  reward1: "To be announced soon — Champion Trophy + Grand Prize Pack",
  reward2: "To be announced soon — Silver Medals + Sponsor Vouchers",
  reward3: "To be announced soon — Bronze Medals + IEEE Merch",
  rewardBonus: "Special holiday giveaways throughout the event!"
};

const LEGACY_Z1_QUESTIONS = [
  { q: "What does CPU stand for?", a: "Central Processing Unit" },
  { q: "Which planet in our solar system has the most moons?", a: "Saturn" },
  { q: "In binary, what is the decimal number 10?", a: "1010" },
  { q: "What chemical element has the symbol 'Au'?", a: "Gold" },
  { q: "Who is considered the first computer programmer?", a: "Ada Lovelace" },
  { q: "What does HTTP stand for?", a: "HyperText Transfer Protocol" },
  { q: "Which layer of the OSI model handles IP routing?", a: "Network Layer (Layer 3)" },
  { q: "What is the speed of light in vacuum (approx. in km/s)?", a: "300,000 km/s" },
  { q: "Which company created the TypeScript programming language?", a: "Microsoft" },
  { q: "What is the powerhouse of the cell?", a: "Mitochondria" },
  { q: "In Git, which command creates a new branch and switches to it?", a: "git checkout -b (or git switch -c)" },
  { q: "What year was IEEE founded (after AIEE & IRE merger)?", a: "1963" },
  { q: "Which gas makes up ~78% of Earth's atmosphere?", a: "Nitrogen" },
  { q: "What does LED stand for?", a: "Light Emitting Diode" },
  { q: "How many bits are in 1 byte?", a: "8 bits" },
  { q: "What is the hardest natural substance on Earth?", a: "Diamond" },
  { q: "Which sorting algorithm has an average time complexity of O(n log n) and uses divide-and-conquer with a pivot?", a: "QuickSort" },
  { q: "What is the unit of electrical resistance?", a: "Ohm (Ω)" },
  { q: "Which continent has the most countries?", a: "Africa" },
  { q: "What does RAM stand for?", a: "Random Access Memory" }
];

// The shipped trivia bank (trivia-data.js). Falls back to the old 20 questions if that file is missing.
const DEFAULT_Z1_QUESTIONS =
  Array.isArray(window.TRIVIA_BANK) && window.TRIVIA_BANK.length
    ? window.TRIVIA_BANK.map((x) => ({ ...x }))
    : LEGACY_Z1_QUESTIONS;

/* ==========================================================================
   1. APPLICATION STATE
   ========================================================================== */
let db = null;
let auth = null;
let firebaseReady = false;
let serverTimeOffset = 0;
let selectedStaffRole = "queue";
let activeStaffRole = null;
let isAdminSession = false; // true only while an Admin hub session is active
let lastAlertedKey = "";
let lastBuzzHandledAt = 0;
let skEditOldMode = false;
let loadedSkSquadA = "";
let loadedSkSquadB = "";
let sharedAudioCtx = null;

let state = {
  eventInfo: { ...DEFAULT_EVENT_INFO },
  squads: {},
  timer: {
    durationSec: 120,
    remainingSec: 120,
    running: false,
    endTime: 0
  },
  zone1: {
    questions: DEFAULT_Z1_QUESTIONS.map((x) => ({ ...x })),
    questionsCustom: false,
    currentQIndex: 0,
    revealed: true,
    answerShown: false,
    hintShown: false,
    used: {},
    wrongs: {},
    confirm: {},
    edits: {},
    hidden: {},
    buzzer: {
      lockedSide: "",
      squadId: "",
      squadName: "",
      playerName: "",
      buzzedAtMs: 0
    }
  },
  zone1Images: {},
  playoff: {}
};

// Build zone1 state from a remote/local snapshot. The shipped bank is used unless the admin saved a custom one.
function buildZone1State(val) {
  const custom = val.questionsCustom === true && Array.isArray(val.questions) && val.questions.length;
  return {
    questions: custom ? val.questions : DEFAULT_Z1_QUESTIONS.map((x) => ({ ...x })),
    questionsCustom: !!custom,
    currentQIndex: typeof val.currentQIndex === "number" ? val.currentQIndex : 0,
    revealed: val.revealed !== false,
    answerShown: val.answerShown === true,
    hintShown: val.hintShown === true,
    used: val.used && typeof val.used === "object" ? val.used : {},
    wrongs: val.wrongs && typeof val.wrongs === "object" ? val.wrongs : {},
    confirm: val.confirm && typeof val.confirm === "object" ? val.confirm : {},
    edits: val.edits && typeof val.edits === "object" ? val.edits : {},
    hidden: val.hidden && typeof val.hidden === "object" ? val.hidden : {},
    buzzer: {
      lockedSide: "",
      squadId: "",
      squadName: "",
      playerName: "",
      buzzedAtMs: 0,
      ...(val.buzzer || {})
    }
  };
}

let mySquadId = localStorage.getItem(MY_SQUAD_KEY) || "";

/* ==========================================================================
   2. SAFE DOM HELPERS
   ========================================================================== */
function $(id) {
  return document.getElementById(id);
}

function setText(id, text) {
  const el = $(id);
  if (el) el.textContent = text;
}

function setVal(id, value) {
  const el = $(id);
  if (el) el.value = value;
}

function setDisplay(id, value) {
  const el = $(id);
  if (el) el.style.display = value;
}

/* ==========================================================================
   3. INITIALIZATION & FIREBASE COMPAT REAL-TIME SYNC
   ========================================================================== */
function spawnSnowflakes() {
  const layer = $("snowLayer");
  if (!layer || layer.children.length > 0) return;
  const glyphs = ["❄", "❅", "❆"];
  for (let i = 0; i < 16; i++) {
    const s = document.createElement("div");
    s.className = "snowflake";
    s.textContent = glyphs[i % glyphs.length];
    s.style.left = Math.random() * 100 + "vw";
    s.style.animationDuration = 11 + Math.random() * 12 + "s";
    s.style.animationDelay = -Math.random() * 15 + "s";
    s.style.fontSize = 11 + Math.random() * 8 + "px";
    layer.appendChild(s);
  }
}

function isValidFirebaseConfig(cfg) {
  return (
    cfg &&
    typeof cfg.apiKey === "string" &&
    cfg.apiKey.length > 5 &&
    !cfg.apiKey.includes("PASTE_YOUR") &&
    typeof cfg.databaseURL === "string" &&
    cfg.databaseURL.startsWith("https://") &&
    !cfg.databaseURL.includes("PASTE_YOUR")
  );
}

function resolveFirebaseConfig() {
  const saved = localStorage.getItem(FB_OVERRIDE_KEY);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (isValidFirebaseConfig(parsed)) return parsed;
    } catch {}
  }
  if (isValidFirebaseConfig(window.DEFAULT_FIREBASE_CONFIG)) {
    return window.DEFAULT_FIREBASE_CONFIG;
  }
  return null;
}

function updateSyncIndicator(live, text) {
  const badge = $("syncStatusBadge");
  const label = $("syncStatusText");
  if (badge) badge.classList.toggle("live", Boolean(live));
  if (label) label.textContent = text;
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem("ws_theme", theme);
  } catch {}
  syncThemeToggleUI(theme);
}

function syncThemeToggleUI(theme) {
  const current = theme || document.documentElement.getAttribute("data-theme") || "light";
  const isDark = current === "dark";
  const btn = $("themeToggleBtn");
  const icon = $("themeThumbIcon");
  const label = $("themeLabelText");
  if (btn) btn.setAttribute("aria-checked", isDark ? "true" : "false");
  if (icon) icon.textContent = isDark ? "🌙" : "☀️";
  if (label) label.textContent = isDark ? "Dark" : "Light";
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") || "light";
  applyTheme(current === "dark" ? "light" : "dark");
}

/* ---- Firebase connection state ---- */
let fbRunId = 0;
let fbRetryTimer = null;
let fbDetachers = [];
let fbLastErrorToastAt = 0;

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error((label || "Request") + " timed out — check your connection")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function waitForConnection(maxMs = 4000) {
  const started = Date.now();
  while (db && !firebaseReady && Date.now() - started < maxMs) {
    await new Promise((r) => setTimeout(r, 150));
  }
  return !db || firebaseReady;
}

function fbListen(path, onValue) {
  const ref = db.ref(path);
  const handler = ref.on("value", onValue, (err) => onFirebaseReadError(path, err));
  fbDetachers.push(() => ref.off("value", handler));
}

function onFirebaseReadError(path, err) {
  console.warn("Firebase read error on /" + path, err);
  const denied = /permission/i.test((err && (err.code || err.message)) || "");
  updateSyncIndicator(false, denied ? "⚠️ Firebase rules are blocking /" + path : "⚠️ Firebase read error");
  if (Date.now() - fbLastErrorToastAt > 8000) {
    fbLastErrorToastAt = Date.now();
    showToast(
      denied
        ? "⚠️ Firebase rules are blocking reads — publish database.rules.json in the Firebase console."
        : "⚠️ Firebase read error: " + ((err && err.message) || err)
    );
  }
}

function fallBackToLocalMode(label, retryMs) {
  db = null;
  auth = null;
  firebaseReady = false;
  updateSyncIndicator(false, label);
  if (retryMs) {
    clearTimeout(fbRetryTimer);
    fbRetryTimer = setTimeout(initFirebaseConnection, retryMs);
  }
}

async function initFirebaseConnection() {
  const runId = ++fbRunId;
  clearTimeout(fbRetryTimer);
  fbDetachers.forEach((off) => {
    try {
      off();
    } catch {}
  });
  fbDetachers = [];

  const cfg = resolveFirebaseConfig();
  if (!cfg) {
    fallBackToLocalMode("Local Mode (Single Device)");
    return;
  }
  if (typeof window.firebase === "undefined") {
    fallBackToLocalMode("Offline — Firebase failed to load (Local Mode)", 8000);
    return;
  }

  updateSyncIndicator(false, "Connecting to Firebase...");

  try {
    if (firebase.apps && firebase.apps.length) {
      await Promise.all(firebase.apps.map((app) => app.delete()));
    }
    if (runId !== fbRunId) return;
    firebase.initializeApp(cfg);
    const nextAuth = firebase.auth();
    const nextDb = firebase.database();

    // Wait for the persisted sign-in (if any) before deciding to sign in again.
    let user = await new Promise((resolve) => {
      const unsub = nextAuth.onAuthStateChanged((u) => {
        unsub();
        resolve(u);
      });
    });
    if (!user) {
      try {
        await nextAuth.signInAnonymously();
      } catch (err) {
        console.warn("Anonymous sign-in failed:", err);
        if (runId !== fbRunId) return;
        if (err && err.code === "auth/operation-not-allowed") {
          fallBackToLocalMode("⚠️ Enable Anonymous sign-in in Firebase → Authentication");
          showToast("⚠️ Firebase: turn ON Anonymous sign-in (Authentication → Sign-in method).");
        } else {
          fallBackToLocalMode("Can't reach Firebase — retrying…", 7000);
        }
        return;
      }
    }
    if (runId !== fbRunId) return;

    auth = nextAuth;
    db = nextDb;

    fbListen(".info/serverTimeOffset", (snap) => {
      serverTimeOffset = snap.val() || 0;
    });

    fbListen(".info/connected", (snap) => {
      const connected = Boolean(snap.val());
      firebaseReady = connected;
      updateSyncIndicator(connected, connected ? "Firebase Live Sync Active" : "Reconnecting to Firebase...");
    });

    fbListen("eventInfo", (snap) => {
      if (snap.exists()) {
        state.eventInfo = { ...DEFAULT_EVENT_INFO, ...snap.val() };
        saveLocalState();
        renderWelcomeContent();
      } else {
        db.ref("eventInfo").set(state.eventInfo).catch(() => {});
      }
    });

    fbListen("squads", (snap) => {
      state.squads = snap.val() || {};
      recoverMergedTicket();
      saveLocalState();
      refreshAllViews();
    });

    fbListen("timer", (snap) => {
      if (snap.exists()) {
        state.timer = { ...state.timer, ...snap.val() };
        saveLocalState();
        syncRefClockUI();
      } else {
        db.ref("timer").set(state.timer).catch(() => {});
      }
    });

    fbListen("playoff", (snap) => {
      state.playoff = snap.val() || {};
      saveLocalState();
      refreshAllViews();
    });

    fbListen("zone1", (snap) => {
      if (snap.exists()) {
        state.zone1 = buildZone1State(snap.val());
        saveLocalState();
        handleZone1BuzzerSideEffect();
        refreshAllViews();
      } else {
        // Seed only the live-game fields; the question bank ships with the site.
        const { currentQIndex, revealed, buzzer } = state.zone1;
        db.ref("zone1").set({ currentQIndex, revealed, buzzer }).catch(() => {});
      }
    });
  } catch (err) {
    console.warn("Firebase connection fallback to local mode:", err);
    if (runId === fbRunId) fallBackToLocalMode("Firebase Error — Local Mode (retrying…)", 10000);
  }
}

async function initApp() {
  initTvMode();
  syncThemeToggleUI();
  spawnSnowflakes();
  updateRegRosterFields();
  loadLocalState();
  renderWelcomeContent();
  updateMyTicketNav();
  await initFirebaseConnection();
}

function loadLocalState() {
  const raw =
    localStorage.getItem(LOCAL_STATE_KEY) ||
    localStorage.getItem("ws_clean_state_v3") ||
    localStorage.getItem("ws_clean_state_v2");
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      state.eventInfo = { ...DEFAULT_EVENT_INFO, ...(parsed.eventInfo || {}) };
      state.squads = parsed.squads || {};
      state.timer = { ...state.timer, ...(parsed.timer || {}) };
      state.playoff = parsed.playoff || {};
      if (parsed.zone1) {
        state.zone1 = buildZone1State(parsed.zone1);
      }
      try {
        state.zone1Images = JSON.parse(localStorage.getItem("ws_z1_images") || "{}") || {};
      } catch {}
    } catch {}
  }
  refreshAllViews();
}

function saveLocalState() {
  try {
    const { zone1Images, ...rest } = state;
    void zone1Images;
    localStorage.setItem(LOCAL_STATE_KEY, JSON.stringify(rest));
  } catch {}
}

window.addEventListener("storage", (e) => {
  if (e.key === LOCAL_STATE_KEY) {
    loadLocalState();
    renderWelcomeContent();
    handleZone1BuzzerSideEffect();
  }
});

function refreshAllViews() {
  updateMyTicketNav();
  renderMyTicket();
  renderBuzzerPadUI();
  renderStandings();
  renderPlayoffBracket();
  renderQueueMarshalList();
  updateActiveLanesUI();
  renderZone1RefereePanel();
  renderZone1LiveStation();
  renderZone2Station();
  renderTicketZ3Panel();
  renderQueueLineups();
  z3Refresh();
  populateScorekeeperDropdowns();
  renderAdminPanel();
  syncAdminHubFab();
}

/* ==========================================================================
   4. NAVIGATION HELPERS
   ========================================================================== */
function showScreen(screenId) {
  document.querySelectorAll(".screen").forEach((el) => el.classList.remove("active"));
  const target = $(screenId);
  if (target) target.classList.add("active");

  const container = $("mainContainer");
  if (container) {
    if (
      screenId === "station-scorekeeper" ||
      screenId === "station-zone1" ||
      screenId === "station-admin"
    ) {
      container.classList.add("wide-mode");
    } else {
      container.classList.remove("wide-mode");
    }
  }
  syncAdminHubFab();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function goHome() {
  showScreen("screen-welcome");
}

function openMyTicket() {
  if (mySquadId && state.squads[mySquadId]) {
    renderMyTicket();
    showScreen("screen-ticket");
  } else {
    showScreen("screen-checkin");
  }
}

function updateMyTicketNav() {
  const btn = $("navMyTicketBtn");
  if (!btn) return;
  if (mySquadId && state.squads[mySquadId]) {
    btn.style.display = "inline-flex";
    btn.textContent = `🎫 ${mySquadId}`;
  } else {
    btn.style.display = "none";
  }
}

/* ==========================================================================
   5. EDITABLE WELCOME PAGE CONTENT & ZONE 1 QUESTION BANK
   ========================================================================== */
function renderWelcomeContent() {
  const info = state.eventInfo;
  setText("navEventTitle", info.title);
  setText("welcomeTitle", info.title);
  setText("welcomeMeta", info.meta);
  setText("welcomeAbout", info.about);
  setText("zone1Title", info.z1Title);
  setText("zone1Desc", info.z1Desc);
  setText("zone2Title", info.z2Title);
  setText("zone2Desc", info.z2Desc);
  setText("zone3Title", info.z3Title);
  setText("zone3Desc", info.z3Desc);
  setText("reward1Desc", info.reward1);
  setText("reward2Desc", info.reward2);
  setText("reward3Desc", info.reward3);
  setText("rewardBonusDesc", info.rewardBonus);
}

function populateAdminEditor() {
  const info = state.eventInfo;
  setVal("edEventTitle", info.title);
  setVal("edEventMeta", info.meta);
  setVal("edEventAbout", info.about);
  setVal("edZ1Title", info.z1Title);
  setVal("edZ1Desc", info.z1Desc);
  setVal("edZ2Title", info.z2Title);
  setVal("edZ2Desc", info.z2Desc);
  setVal("edZ3Title", info.z3Title);
  setVal("edZ3Desc", info.z3Desc);
  setVal("edReward1", info.reward1);
  setVal("edReward2", info.reward2);
  setVal("edReward3", info.reward3);
  setVal("edRewardBonus", info.rewardBonus);

  const qLines = (state.zone1.questions || [])
    .map((item) =>
      [String(item.q).replace(/\n/g, "↵"), String(item.a).replace(/\n/g, "↵"), item.cat || "", item.img || ""]
        .join(" | ")
        .replace(/( \| )+$/, "")
    )
    .join("\n");
  setVal("edZ1QuestionsText", qLines);

  const currentCfg = resolveFirebaseConfig();
  if (currentCfg) {
    setVal("adminFirebaseJson", JSON.stringify(currentCfg, null, 2));
  }
}

async function saveEditableEventInfo() {
  const updated = {
    title: $("edEventTitle")?.value.trim() || DEFAULT_EVENT_INFO.title,
    meta: $("edEventMeta")?.value.trim() || DEFAULT_EVENT_INFO.meta,
    about: $("edEventAbout")?.value.trim() || DEFAULT_EVENT_INFO.about,
    z1Title: $("edZ1Title")?.value.trim() || DEFAULT_EVENT_INFO.z1Title,
    z1Desc: $("edZ1Desc")?.value.trim() || DEFAULT_EVENT_INFO.z1Desc,
    z2Title: $("edZ2Title")?.value.trim() || DEFAULT_EVENT_INFO.z2Title,
    z2Desc: $("edZ2Desc")?.value.trim() || DEFAULT_EVENT_INFO.z2Desc,
    z3Title: $("edZ3Title")?.value.trim() || DEFAULT_EVENT_INFO.z3Title,
    z3Desc: $("edZ3Desc")?.value.trim() || DEFAULT_EVENT_INFO.z3Desc,
    reward1: $("edReward1")?.value.trim() || DEFAULT_EVENT_INFO.reward1,
    reward2: $("edReward2")?.value.trim() || DEFAULT_EVENT_INFO.reward2,
    reward3: $("edReward3")?.value.trim() || DEFAULT_EVENT_INFO.reward3,
    rewardBonus: $("edRewardBonus")?.value.trim() || DEFAULT_EVENT_INFO.rewardBonus
  };
  state.eventInfo = updated;
  renderWelcomeContent();
  saveLocalState();
  if (db) {
    await db.ref("eventInfo").set(updated);
  }
  showToast("✅ Welcome page & rewards updated!");
}

async function saveZone1QuestionBank() {
  const raw = ($("edZ1QuestionsText")?.value || "").trim();
  const lines = raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  // Line format:  Question | Answer | Category (optional) | Image link (optional)   — use ↵ for a line break
  const parsed = lines
    .map((line) => {
      const parts = line.split("|").map((x) => x.trim());
      const item = { q: (parts[0] || "").replace(/↵/g, "\n"), a: (parts[1] || "—").replace(/↵/g, "\n") };
      if (parts[2]) item.cat = parts[2];
      if (parts[3] && /^https?:\/\//i.test(parts[3])) item.img = parts[3];
      return item;
    })
    .filter((item) => item.q);

  if (!parsed.length) {
    showToast("⚠️ Enter at least one question in 'Question | Answer | Category' format.");
    return;
  }
  state.zone1.questions = parsed;
  state.zone1.questionsCustom = true;
  state.zone1.currentQIndex = 0;
  state.zone1.used = {};
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("zone1").update({ questions: parsed, questionsCustom: true, currentQIndex: 0, used: null });
  }
  showToast(`✅ Saved ${parsed.length} Zone 1 trivia questions!`);
}

async function resetDefaultZone1Questions() {
  state.zone1.questions = DEFAULT_Z1_QUESTIONS.map((x) => ({ ...x }));
  state.zone1.questionsCustom = false;
  state.zone1.currentQIndex = 0;
  state.zone1.used = {};
  populateAdminEditor();
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("zone1").update({ questions: null, questionsCustom: false, currentQIndex: 0, used: null });
  }
  showToast(`↺ Default bank restored (${state.zone1.questions.length} questions).`);
}

/* ==========================================================================
   6. SQUAD REGISTRATION (SOLO / DUO / TRIO), AUTO-PAIRING & DIGITAL TICKET
   ========================================================================== */
function getNextSquadId() {
  const nums = Object.keys(state.squads || {})
    .map((id) => parseInt(id.replace(/\D/g, ""), 10))
    .filter((n) => !Number.isNaN(n));
  const maxNum = nums.length ? Math.max(...nums) : 100;
  return "WS-" + (maxNum + 1);
}

function updateRegRosterFields() {
  const sizeEl = $("regSize");
  if (!sizeEl) return;
  const size = sizeEl.value;
  const p2NameInput = $("regP2Name");

  if (size === "Solo") {
    setDisplay("regP2Box", "none");
    setDisplay("regP3Box", "none");
    if (p2NameInput) p2NameInput.required = false;
    setText("regP1Heading", "Solo Player Information");
    setDisplay("regFormatNotice", "block");
    setText(
      "regFormatNotice",
      "ℹ️ Solo Entry: You'll get your ticket immediately and be auto-paired into a 3-player Trio as soon as teammates join!"
    );
  } else if (size === "Duo") {
    setDisplay("regP2Box", "block");
    setDisplay("regP3Box", "none");
    if (p2NameInput) p2NameInput.required = true;
    setText("regP2NameLabel", "Full Name *");
    setText("regP1Heading", "Player 1 · Squad Captain");
    setDisplay("regFormatNotice", "block");
    setText(
      "regFormatNotice",
      "ℹ️ Duo Squad: Fill in both players' info below — we'll auto-pair a Solo player with your squad to complete your Trio!"
    );
  } else {
    setDisplay("regP2Box", "block");
    setDisplay("regP3Box", "block");
    if (p2NameInput) p2NameInput.required = false;
    setText("regP2NameLabel", "Full Name");
    setText("regP1Heading", "Player 1 · Squad Captain");
    setDisplay("regFormatNotice", "none");
  }
}

function nextSquadNumber() {
  const nums = Object.keys(state.squads || {})
    .map((id) => parseInt(id.replace(/\D/g, ""), 10))
    .filter((n) => !Number.isNaN(n));
  return (nums.length ? Math.max(...nums) : 100) + 1;
}

/**
 * Creates a squad with a UNIQUE id even when several phones register at the same
 * moment: each id is claimed with a Firebase transaction that only succeeds if
 * nobody else has already written that id.
 */
async function createSquadRecord(draft) {
  if (!db) {
    const id = getNextSquadId();
    const sq = { ...draft, id, createdAt: Date.now() };
    state.squads[id] = sq;
    return sq;
  }

  if (!(await waitForConnection(4000))) {
    throw new Error("You're offline — connect to Wi-Fi / data and try again.");
  }

  let n = nextSquadNumber();
  for (let attempt = 0; attempt < 30; attempt++, n++) {
    const id = "WS-" + n;
    const sq = { ...draft, id, createdAt: getNowMs() };
    const res = await withTimeout(
      db.ref("squads/" + id).transaction((cur) => (cur ? undefined : sq)),
      12000,
      "Registration"
    );
    if (res && res.committed) {
      state.squads[id] = sq;
      return sq;
    }
  }
  throw new Error("Could not reserve a squad ID — please try again.");
}

/** Pure function: merge waiting Duo+Solo and Solo+Solo+Solo into Trios. */
function slotsCompatible(a, b) {
  return !a.slotKey || !b.slotKey || a.slotKey === b.slotKey;
}

function computeSquadPairing(squads, preferredId, ignoreSlots) {
  const map = JSON.parse(JSON.stringify(squads || {}));
  const waiting = Object.values(map)
    .filter((s) => s && s.status === "Waiting")
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  const duos = waiting.filter((s) => s.size === "Duo");
  const solos = waiting.filter((s) => s.size === "Solo");
  let pairedCount = 0;
  let redirectTicketId = preferredId || "";

  const compat = (a, b) => ignoreSlots || slotsCompatible(a, b);
  for (;;) {
    let di = -1;
    let si = -1;
    for (let i = 0; i < duos.length && di < 0; i++) {
      const j = solos.findIndex((s) => compat(duos[i], s));
      if (j >= 0) {
        di = i;
        si = j;
      }
    }
    if (di < 0) break;
    const duo = duos.splice(di, 1)[0];
    const solo = solos.splice(si, 1)[0];
    duo.size = "Trio";
    if (!duo.slotKey && solo.slotKey) {
      duo.slotKey = solo.slotKey;
      duo.slotLabel = solo.slotLabel;
    }
    duo.teammate3 = { name: solo.captain, phone: solo.phone || "", id: solo.captainId || "" };
    duo.members = [duo.teammate2 && duo.teammate2.name, solo.captain].filter(Boolean).join(", ");
    duo.callNonce = (duo.callNonce || 0) + 1;
    if (redirectTicketId === solo.id) redirectTicketId = duo.id;
    delete map[solo.id];
    pairedCount += 1;
  }

  for (;;) {
    let trio = null;
    for (let i = 0; i < solos.length && !trio; i++) {
      const picked = [solos[i]];
      for (let j = 0; j < solos.length && picked.length < 3; j++) {
        if (j !== i && picked.every((p) => compat(p, solos[j]))) picked.push(solos[j]);
      }
      if (picked.length === 3) trio = picked;
    }
    if (!trio) break;
    trio.forEach((t) => solos.splice(solos.indexOf(t), 1));
    const [s1, s2, s3] = trio;
    s1.size = "Trio";
    if (!s1.slotKey) {
      const w = trio.find((t) => t.slotKey);
      if (w) {
        s1.slotKey = w.slotKey;
        s1.slotLabel = w.slotLabel;
      }
    }
    s1.teammate2 = { name: s2.captain, phone: s2.phone || "", id: s2.captainId || "" };
    s1.teammate3 = { name: s3.captain, phone: s3.phone || "", id: s3.captainId || "" };
    s1.members = [s2.captain, s3.captain].filter(Boolean).join(", ");
    s1.callNonce = (s1.callNonce || 0) + 1;
    if (redirectTicketId === s2.id || redirectTicketId === s3.id) redirectTicketId = s1.id;
    delete map[s2.id];
    delete map[s3.id];
    pairedCount += 1;
  }

  return { squads: map, pairedCount, redirectTicketId };
}

/**
 * Runs the pairing as ONE Firebase transaction on /squads so two phones registering
 * at the same time can never pair the same squads twice or lose one.
 */
// Pairing ignores time slots: any waiting Solos/Duos can be merged (organiser decision, Dec 16).
async function autoPairWaitingSolosAndDuos(preferredSquadId = "", ignoreSlots = true) {
  if (!db) {
    const r = computeSquadPairing(state.squads, preferredSquadId, ignoreSlots);
    if (r.pairedCount > 0) state.squads = r.squads;
    return { pairedCount: r.pairedCount, redirectTicketId: r.redirectTicketId };
  }

  let outcome = { pairedCount: 0, redirectTicketId: preferredSquadId };
  try {
    await withTimeout(
      db.ref("squads").transaction((curr) => {
        if (!curr) return curr;
        const r = computeSquadPairing(curr, preferredSquadId, ignoreSlots);
        outcome = { pairedCount: r.pairedCount, redirectTicketId: r.redirectTicketId };
        return r.pairedCount > 0 ? r.squads : undefined;
      }),
      12000,
      "Pairing"
    );
  } catch (err) {
    console.warn("Auto-pair skipped:", err);
    return { pairedCount: 0, redirectTicketId: preferredSquadId };
  }
  return outcome;
}

/** If another phone merged my squad into a Trio, follow it so my ticket keeps working. */
function recoverMergedTicket() {
  if (!mySquadId || state.squads[mySquadId] || !Object.keys(state.squads || {}).length) return;
  let ident = null;
  try {
    ident = JSON.parse(localStorage.getItem(MY_IDENTITY_KEY) || "null");
  } catch {}
  if (!ident) return;
  const norm = (v) => String(v || "").replace(/\s+/g, "").toLowerCase();
  const found = Object.values(state.squads).find((s) =>
    [s.teammate2, s.teammate3].some(
      (t) =>
        t &&
        ((ident.phone && norm(t.phone) === norm(ident.phone)) ||
          (ident.captain && norm(t.name) === norm(ident.captain)))
    )
  );
  if (found) {
    mySquadId = found.id;
    try {
      localStorage.setItem(MY_SQUAD_KEY, found.id);
      if (ident.captain) localStorage.setItem(MY_PLAYER_KEY, ident.captain);
    } catch {}
    showToast(`🎉 You were matched into Trio ${found.id}!`);
  }
}

let registering = false;

async function handleSquadRegister(e) {
  e.preventDefault();
  if (registering) return;
  const name = ($("regSquadName")?.value || "").trim();
  const captain = ($("regCaptain")?.value || "").trim();
  const captainId = ($("regCaptainId")?.value || "").trim();
  const phone = ($("regPhone")?.value || "").trim();
  const size = $("regSize")?.value || "Trio";

  const p2Name = size !== "Solo" ? ($("regP2Name")?.value || "").trim() : "";
  const p2Phone = size !== "Solo" ? ($("regP2Phone")?.value || "").trim() : "";
  const p3Name = size === "Trio" ? ($("regP3Name")?.value || "").trim() : "";
  const p3Phone = size === "Trio" ? ($("regP3Phone")?.value || "").trim() : "";

  if (!name || !captain || !phone) return;
  if (size === "Duo" && !p2Name) {
    showToast("Please enter Player 2's name for a Duo squad.");
    return;
  }

  const form = e.target;
  const submitBtn = form.querySelector('button[type="submit"]');
  registering = true;
  if (submitBtn) submitBtn.disabled = true;

  try {
    const sq = await createSquadRecord({
      name,
      captain,
      captainId,
      phone,
      size,
      teammate2: { name: p2Name, phone: p2Phone },
      teammate3: { name: p3Name, phone: p3Phone },
      members: [p2Name, p3Name].filter(Boolean).join(", "),
      status: "Waiting",
      lane: "",
      lastLane: "",
      callNonce: 0,
      z1: 0,
      z2: 0,
      z3: 0,
      bonus: 0,
      total: 0,
      rawInputs: {}
    });

    let finalTicketId = sq.id;
    let autoMatched = false;
    if (size === "Solo" || size === "Duo") {
      const res = await autoPairWaitingSolosAndDuos(sq.id);
      if (res.pairedCount > 0 && res.redirectTicketId) {
        finalTicketId = res.redirectTicketId;
        autoMatched = finalTicketId !== sq.id || res.pairedCount > 0;
      }
    }

    saveLocalState();
    mySquadId = finalTicketId;
    try {
      localStorage.setItem(MY_SQUAD_KEY, finalTicketId);
      localStorage.setItem(MY_IDENTITY_KEY, JSON.stringify({ captain, phone }));
      localStorage.setItem(MY_PLAYER_KEY, captain);
    } catch {}
    form.reset();
    setVal("regSize", "Trio");
    updateRegRosterFields();
    refreshAllViews();
    showScreen("screen-ticket");
    showToast(
      autoMatched
        ? `🎉 Auto-matched into a 3-player Trio (${finalTicketId})!`
        : `🎫 Ticket ${finalTicketId} (${size}) created!`
    );
  } catch (err) {
    console.warn("Registration failed:", err);
    showToast("❌ " + ((err && err.message) || "Could not register — please try again."));
  } finally {
    registering = false;
    if (submitBtn) submitBtn.disabled = false;
  }
}


function handleSquadLogin(e) {
  e.preventDefault();
  const q = ($("loginSquadQuery")?.value || "").trim().toLowerCase();
  if (!q) return;

  const qCompact = q.replace(/\s+/g, "");
  const squads = Object.values(state.squads || {});
  const match = squads.find(
    (s) =>
      (s.id && s.id.toLowerCase() === q) ||
      (s.captainId && s.captainId.toLowerCase() === q) ||
      (s.name && s.name.toLowerCase() === q) ||
      (s.captain && s.captain.toLowerCase() === q) ||
      (s.phone && s.phone.replace(/\s+/g, "") === qCompact) ||
      (s.teammate2?.name && s.teammate2.name.toLowerCase() === q) ||
      (s.teammate3?.name && s.teammate3.name.toLowerCase() === q)
  );

  if (!match) {
    showToast("❌ Squad not found. Search by Squad ID, Captain ID, Name, or Phone.");
    return;
  }

  mySquadId = match.id;
  localStorage.setItem(MY_SQUAD_KEY, match.id);
  // If they searched by their own name / phone, remember who they are on this phone.
  const mine = rosterOf(match).find(
    (p) => p.name.toLowerCase() === q || ((p.key === "p1" ? match.phone : (match["teammate" + p.key.slice(1)] || {}).phone) || "").replace(/\s+/g, "") === qCompact
  );
  if (mine) setMyPlayerName(mine.name);
  setVal("loginSquadQuery", "");
  refreshAllViews();
  showScreen("screen-ticket");
  showToast(`✅ Checked in as ${match.name}!`);
}

function logoutSquadTicket() {
  mySquadId = "";
  localStorage.removeItem(MY_SQUAD_KEY);
  updateMyTicketNav();
  showScreen("screen-checkin");
}

/* ---- Team editing: players drop out / join, and short teams get auto-paired ---- */
const ROSTER_EDITABLE_STATUSES = ["Waiting", "OnDeck"];
function rosterEditable(sq) {
  return !!sq && ROSTER_EDITABLE_STATUSES.includes(sq.status || "Waiting");
}

/** The 3 player slots of a squad as {name, phone, id} (captain first). */
function squadPlayers(sq) {
  const t = (x) => ({ name: String((x && x.name) || "").trim(), phone: String((x && x.phone) || "").trim(), id: String((x && x.id) || "").trim() });
  return [
    t({ name: sq.captain, phone: sq.phone, id: sq.captainId }),
    t(sq.teammate2),
    t(sq.teammate3)
  ];
}

/**
 * Builds the squad patch for a new list of players: empty rows are dropped, the
 * first player left becomes captain, and the format (Solo/Duo/Trio) follows the
 * head count. Returns null when nobody is left.
 */
function rosterPatchFromPlayers(players) {
  const kept = players
    .map((p) => ({ name: String(p.name || "").trim(), phone: String(p.phone || "").trim(), id: String(p.id || "").trim() }))
    .filter((p) => p.name)
    .slice(0, 3);
  if (!kept.length) return null;
  const [c, p2 = { name: "", phone: "", id: "" }, p3 = { name: "", phone: "", id: "" }] = kept;
  return {
    captain: c.name,
    phone: c.phone,
    captainId: c.id,
    size: kept.length === 1 ? "Solo" : kept.length === 2 ? "Duo" : "Trio",
    teammate2: p2,
    teammate3: p3,
    members: [p2.name, p3.name].filter(Boolean).join(", ")
  };
}

function readTicketEditorPlayers() {
  const sq = mySquadId ? state.squads[mySquadId] : null;
  const old = sq ? squadPlayers(sq) : [];
  return [1, 2, 3].map((n, i) => {
    const out = !!$("editTicketP" + n + "Out")?.checked;
    const name = out ? "" : ($("editTicketP" + n + "Name")?.value || "").trim();
    const phone = ($("editTicketP" + n + "Phone")?.value || "").trim();
    // Keep the player's ID only if the same person is still in this row.
    const id = old[i] && old[i].name && old[i].name === name ? old[i].id : "";
    return { name, phone, id };
  });
}

function toggleTicketRosterEditor(forceState) {
  const box = $("ticketRosterEditBox");
  const sq = mySquadId ? state.squads[mySquadId] : null;
  if (!box || !sq) return;
  const show = typeof forceState === "boolean" ? forceState : box.style.display === "none";
  if (show && !rosterEditable(sq)) {
    showToast("🔒 Your team can't be edited once it has been called to play. Ask a staff member.");
    return;
  }
  box.style.display = show ? "block" : "none";
  if (show) {
    squadPlayers(sq).forEach((p, i) => {
      const n = i + 1;
      setVal("editTicketP" + n + "Name", p.name);
      setVal("editTicketP" + n + "Phone", p.phone);
      const cb = $("editTicketP" + n + "Out");
      if (cb) cb.checked = false;
    });
    syncTicketRosterEditorVisibility();
  }
}

function syncTicketRosterEditorVisibility() {
  [1, 2, 3].forEach((n) => {
    const out = !!$("editTicketP" + n + "Out")?.checked;
    const row = $("editTicketP" + n + "Row");
    if (row) row.style.opacity = out ? "0.35" : "1";
    ["Name", "Phone"].forEach((f) => {
      const el = $("editTicketP" + n + f);
      if (el) el.disabled = out;
    });
  });
  const patch = rosterPatchFromPlayers(readTicketEditorPlayers());
  const sum = $("editTicketSummary");
  if (sum) {
    sum.textContent = !patch
      ? "⚠️ At least one player has to stay. To withdraw the whole team, ask a staff member."
      : patch.size === "Trio"
      ? `✅ Trio · Captain: ${patch.captain}`
      : `${patch.size} · Captain: ${patch.captain} — we'll try to auto-pair you into a Trio.`;
  }
  const btn = $("editTicketSaveBtn");
  if (btn) btn.disabled = !patch;
}

/** After a team shrinks, merge waiting Solos/Duos into Trios. Returns the ticket to follow. */
async function autoPairAfterRosterChange(sq) {
  if (!sq || sq.size === "Trio" || (sq.status || "Waiting") !== "Waiting") return { paired: false, ticketId: sq && sq.id };
  const res = await autoPairWaitingSolosAndDuos(sq.id);
  return { paired: res.pairedCount > 0, ticketId: res.redirectTicketId || sq.id };
}

let savingRoster = false;
async function saveTicketRosterUpdate() {
  const sq = mySquadId ? state.squads[mySquadId] : null;
  if (!sq || savingRoster) return;
  if (!rosterEditable(sq)) {
    toggleTicketRosterEditor(false);
    showToast("🔒 Your team can't be edited once it has been called to play.");
    return;
  }
  const players = readTicketEditorPlayers();
  const patch = rosterPatchFromPlayers(players);
  if (!patch) {
    showToast("At least one player has to stay on the team.");
    return;
  }
  // Short teams can't play, so an On Deck team that loses players goes back to Waiting to be paired.
  if (patch.size !== "Trio" && sq.status === "OnDeck") patch.status = "Waiting";
  savingRoster = true;
  try {
    if (db) await withTimeout(db.ref("squads/" + sq.id).update(patch), 12000, "Saving team");
    Object.assign(sq, patch);

    // Remember who holds this phone: keep my player if still on the team, else the new captain.
    const names = [patch.captain, patch.teammate2.name, patch.teammate3.name].filter(Boolean);
    const me = getMyPlayerName();
    const stillMe = names.find((n) => n.toLowerCase() === String(me || "").toLowerCase());
    const meP = stillMe
      ? players.find((p) => p.name === stillMe) || { name: stillMe, phone: "" }
      : { name: patch.captain, phone: patch.phone };
    try {
      localStorage.setItem(MY_IDENTITY_KEY, JSON.stringify({ captain: meP.name, phone: meP.phone || "" }));
      if (!stillMe) setMyPlayerName("");
    } catch {}

    const pr = await autoPairAfterRosterChange(sq);
    if (pr.ticketId && pr.ticketId !== mySquadId) {
      mySquadId = pr.ticketId;
      try { localStorage.setItem(MY_SQUAD_KEY, pr.ticketId); } catch {}
    }
    saveLocalState();
    toggleTicketRosterEditor(false);
    refreshAllViews();
    const now = state.squads[mySquadId];
    showToast(
      pr.paired
        ? `🎉 Team saved and auto-paired into Trio ${mySquadId}${now && now.name ? " (" + now.name + ")" : ""}!`
        : patch.size === "Trio"
        ? "✅ Team updated!"
        : `✅ Team updated (${patch.size}). We'll auto-pair you as soon as other players are free.`
    );
  } catch (err) {
    console.warn("Roster save failed:", err);
    showToast("❌ " + ((err && err.message) || "Could not save the team — try again."));
  } finally {
    savingRoster = false;
  }
}

/* ---- Sponsor (1 Million Specialty Coffee): card on the ticket + a popup once a day per phone ---- */
const SPONSOR_POPUP_KEY = "ws_sponsor_popup_day";
function sponsorShowsFor(sq) {
  // Everyone registered sees it, except while their squad is on the lanes (don't distract the players).
  return !!sq && sq.status !== "Playing";
}
function renderSponsor(sq) {
  const card = $("ticketSponsorCard");
  if (card) card.style.display = sponsorShowsFor(sq) ? "block" : "none";
  if (!sponsorShowsFor(sq)) return;
  const pop = $("sponsorPopup");
  if (!pop || pop.classList.contains("open")) return;
  const today = new Date().toISOString().slice(0, 10);
  let seen = "";
  try { seen = localStorage.getItem(SPONSOR_POPUP_KEY) || ""; } catch {}
  if (seen === today || activeStaffRole) return;
  try { localStorage.setItem(SPONSOR_POPUP_KEY, today); } catch {}
  pop.classList.add("open");
}
function closeSponsorPopup() {
  $("sponsorPopup")?.classList.remove("open");
}

function renderMyTicket() {
  const sq = mySquadId ? state.squads[mySquadId] : null;
  renderSponsor(sq);
  if (!sq) return;

  setText("ticketIdText", sq.id);
  setText("ticketSquadName", sq.name);
  const fmtBadge = sq.size || "Trio";
  const idTag = sq.captainId ? ` (${sq.captainId})` : "";
  setText("ticketMetaText", `Captain: ${sq.captain}${idTag} · ${fmtBadge}`);
  setText(
    "ticketRosterText",
    sq.members ? `Teammates: ${sq.members}` : `${fmtBadge} Squad`
  );

  const waiting = Object.values(state.squads || {})
    .filter((s) => s.status === "Waiting" || s.status === "OnDeck")
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const posIdx = waiting.findIndex((s) => s.id === sq.id);
  setText(
    "ticketQueuePos",
    sq.status === "Playing"
      ? sq.lane || "ARENA"
      : sq.status === "Finished" || sq.status === "Scored"
      ? "DONE"
      : posIdx >= 0
      ? `#${posIdx + 1}`
      : "—"
  );

  renderTicketSlot(sq);
  const editBtn = $("ticketEditTeamBtn");
  if (editBtn) editBtn.style.display = rosterEditable(sq) ? "" : "none";
  if (!rosterEditable(sq) && $("ticketRosterEditBox")) $("ticketRosterEditBox").style.display = "none";
  const pill = $("ticketStatusPill");
  const banner = $("ticketCallBanner");
  const z1Panel = $("ticketZ1BuzzerPanel");
  const lockedNotice = $("ticketBuzzerLockedNotice");
  if (pill) pill.className = "ticket-status-pill";

  // Zone 1 Buzzer access restricted strictly to squads On Deck or Playing (Lane A / Lane B)
  if (sq.status === "Playing") {
    if (pill) {
      pill.classList.add("called");
      pill.textContent = `🚨 CALLED · ${sq.lane || "ARENA"}`;
    }
    if (banner) banner.classList.toggle("visible", !isCallAcked(sq));
    setText("callBannerHeadline", `YOUR SQUAD IS UP! (${sq.lane || "ARENA"})`);
    setText(
      "callBannerSub",
      `${sq.name} (${sq.id}), report to ${sq.lane || "the arena"}.`
    );
    if (z1Panel) z1Panel.style.display = "block";
    if (lockedNotice) lockedNotice.style.display = "none";
    renderTicketQPic();
    syncTicketBuzzerButton(sq);
  } else if (sq.status === "OnDeck") {
    if (pill) {
      pill.classList.add("ondeck");
      pill.textContent = "⏳ ON DECK — GET READY";
    }
    if (banner) banner.classList.toggle("visible", !isCallAcked(sq));
    setText("callBannerHeadline", "GET READY — YOU’RE ON DECK!");
    setText("callBannerSub", "Head toward the staging area. You'll be called to a lane soon.");
    if (z1Panel) z1Panel.style.display = "none";
    ticketPicUnwatch();
    if (lockedNotice) lockedNotice.style.display = "block";
  } else if (sq.status === "Finished" || sq.status === "Scored") {
    if (pill) {
      pill.classList.add("done");
      pill.textContent = "✅ Run Completed";
    }
    if (banner) banner.classList.remove("visible");
    if (z1Panel) z1Panel.style.display = "none";
    ticketPicUnwatch();
    if (lockedNotice) lockedNotice.style.display = "block";
  } else {
    if (pill) pill.textContent = "Waiting in Queue";
    if (banner) banner.classList.remove("visible");
    if (z1Panel) z1Panel.style.display = "none";
    ticketPicUnwatch();
    if (lockedNotice) lockedNotice.style.display = "block";
  }

  // The phone buzzes ONCE per call-up (remembered across refreshes), never again on buzzer activity.
  const alertKey = `${sq.id}_${sq.status}_${sq.callNonce || 0}`;
  let seen = lastAlertedKey;
  if (!seen) {
    try {
      seen = localStorage.getItem("ws_last_alert") || "";
    } catch {}
  }
  if ((sq.status === "Playing" || sq.status === "OnDeck") && alertKey !== seen) {
    lastAlertedKey = alertKey;
    try {
      localStorage.setItem("ws_last_alert", alertKey);
    } catch {}
    if (!isCallAcked(sq)) triggerDeviceBuzzAndChime();
  }
  renderTicketRoles(sq);
  renderTicketRank(sq);

  setText("tScoreZ1", sq.z1 || 0);
  setText("tScoreZ2", sq.z2 || 0);
  setText("tScoreZ3", sq.z3 || 0);
  setText("tScoreTotal", sq.total || 0);
}

/* Picture of the live Zone 1 question, shown above the buzzer to squads in Lane A / Lane B.
   Only the CURRENT question's picture is fetched, so player phones never download the whole picture set. */
let ticketPicWatch = { id: "", off: null };
function ticketPicUnwatch() {
  if (ticketPicWatch.off) {
    try {
      ticketPicWatch.off();
    } catch {}
  }
  ticketPicWatch = { id: "", off: null };
}

function renderTicketQPic() {
  const box = $("ticketQPic");
  const img = $("ticketQPicImg");
  if (!box || !img) return;
  const item = z1CurrentItem();
  const id = item ? z1Qid(item) : "";
  if (db && id && ticketPicWatch.id !== id) {
    ticketPicUnwatch();
    try {
      const ref = db.ref("zone1Images/" + id);
      const cb = (snap) => {
        state.zone1Images = state.zone1Images || {};
        if (snap.exists()) state.zone1Images[id] = snap.val();
        else delete state.zone1Images[id];
        renderTicketQPic();
      };
      ref.on("value", cb, () => {});
      ticketPicWatch = { id, off: () => ref.off("value", cb) };
    } catch {}
  }
  const shown = !!item && state.zone1.revealed !== false && z1RoundStarted();
  const qBox = $("ticketQText");
  if (qBox) {
    const parts = z1SplitHint(item);
    const hint = shown && state.zone1.hintShown && parts.hint ? "\n💡 " + parts.hint : "";
    qBox.textContent = shown
      ? parts.q + hint
      : z1RoundStarted()
      ? "Get ready… · استعدوا…"
      : "⏳ The question shows here when the round starts.\nالسؤال هيظهر هنا أول ما الجولة تبدأ.";
    setText("ticketQCat", shown && item.cat ? item.cat : "");
  }
  const pic = shown ? z1PicFor(item) : "";
  const vis = shown && item.vis ? String(item.vis) : "";
  const visEl = $("ticketQVis");
  if (visEl) {
    visEl.textContent = vis;
    visEl.style.display = vis ? "block" : "none";
  }
  if (pic) {
    if (img.getAttribute("src") !== pic) img.src = pic;
    img.style.display = "";
  } else {
    img.removeAttribute("src");
    img.style.display = "none";
  }
  box.style.display = pic || vis ? "block" : "none";
}

function syncTicketBuzzerButton(sq) {
  const btn = $("ticketBigBuzzerBtn");
  const note = $("ticketBuzzerStatusNote");
  if (!btn) return;
  const bz = state.zone1.buzzer || {};
  const mySide = sq.lane === "Lane B" ? "B" : "A";

  btn.classList.remove("won", "locked");
  const access = buzzAccess(sq);
  if (!bz.lockedSide && !access.ok) {
    btn.disabled = true;
    btn.classList.add("locked");
    btn.innerHTML = `<span>🔒 BUZZER LOCKED</span><span style="font-size:0.84rem;font-weight:600;">${escapeHtml(access.msg)}</span>`;
    if (note) note.textContent = access.msg;
  } else if (!bz.lockedSide) {
    btn.disabled = false;
    btn.innerHTML = `<span>🔔 BUZZ IN!</span><span style="font-size:0.82rem;font-weight:600;opacity:0.9;">Tap first to answer!</span>`;
    if (note) note.textContent = "🟢 Buzzer is OPEN — ready for next question!";
  } else if (bz.lockedSide === mySide || bz.squadId === sq.id) {
    btn.disabled = true;
    btn.classList.add("won");
    btn.innerHTML = `<span>✅ YOU BUZZED FIRST!</span><span style="font-size:0.84rem;font-weight:600;">Give your answer to the Referee now!</span>`;
    if (note) note.textContent = "🏆 Locked for your squad!";
  } else {
    btn.disabled = true;
    btn.classList.add("locked");
    btn.innerHTML = `<span>🔒 LOCKED</span><span style="font-size:0.84rem;font-weight:600;">${escapeHtml(buzzWhoLabel(bz))} buzzed first</span>`;
    if (note) note.textContent = "Wait for the Referee to reset the buzzer for the next question.";
  }
}

function triggerDeviceBuzzAndChime() {
  if (navigator.vibrate) {
    navigator.vibrate([450, 150, 450, 150, 800]);
  }
  playChime();
}

function enableAndTestBuzz() {
  triggerDeviceBuzzAndChime();
  setText("alertStatusText", "Alerts active! Your phone just buzzed.");
  showToast("📳 Phone buzz & chime active!");
}

function acknowledgeCallUp() {
  const banner = $("ticketCallBanner");
  if (banner) banner.classList.remove("visible");
  const sq = mySquadId ? state.squads[mySquadId] : null;
  if (sq) {
    try {
      localStorage.setItem(ackStorageKey(sq), "1");
    } catch {}
  }
  showToast("🙌 Good luck in the arena!");
}

/* ==========================================================================
   7. PUBLIC STANDINGS
   ========================================================================== */
function renderStandings() {
  const list = Object.values(state.squads || {})
    .map(qualView)
    .sort((a, b) => (b.total || 0) - (a.total || 0));
  const tbody = $("standingsBody");
  if (!tbody) return;
  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:20px;">No squads registered yet.</td></tr>`;
    return;
  }
  tbody.innerHTML = list
    .map(
      (s, idx) => `
    <tr>
      <td style="font-weight:800;color:${idx < 4 ? "var(--ieee-blue)" : "var(--text-muted)"};">#${idx + 1} ${idx < 4 ? "⭐" : ""}</td>
      <td>
        <strong>${escapeHtml(s.name)}</strong>
        <div style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(s.id)} · ${escapeHtml(s.size || "Trio")}</div>
      </td>
      <td style="font-family:'JetBrains Mono',monospace;">${s.z1 || 0}</td>
      <td style="font-family:'JetBrains Mono',monospace;">${s.z2 || 0}</td>
      <td style="font-family:'JetBrains Mono',monospace;">${s.z3 || 0}</td>
      <td style="font-family:'JetBrains Mono',monospace;font-weight:800;color:var(--ieee-blue-dark);">${s.total || 0}</td>
    </tr>
  `
    )
    .join("");
}

/* ==========================================================================
   8. ROLE-SEPARATED STAFF PORTAL
   ========================================================================== */
function openStaffLogin() {
  showScreen("screen-staff-login");
  setTimeout(() => $("staffPinInput")?.focus(), 60);
}

function selectStaffRole(role, cardEl) {
  selectedStaffRole = role;
  document.querySelectorAll(".role-card").forEach((c) => c.classList.remove("selected"));
  if (cardEl) cardEl.classList.add("selected");
}

/* ==========================================================================
   ADMIN HUB (access to every station) + roles
   ========================================================================== */
function syncAdminHubFab() {
  const fab = $("adminHubFab");
  if (!fab) return;
  const cur = document.querySelector(".screen.active");
  const id = cur ? cur.id : "";
  const onStation = id.indexOf("station-") === 0 && id !== "station-hub";
  fab.classList.toggle("show", Boolean(isAdminSession && onStation));
}

function renderAdminHubStats() {
  const el = $("hubStats");
  if (!el) return;
  const all = Object.values(state.squads || {});
  const c = (st) => all.filter((s) => s.status === st).length;
  el.textContent = `${all.length} squads · ${c("Waiting") + c("OnDeck")} in queue · ${c("Playing")} playing · ${c("Finished")} awaiting score · ${c("Scored")} scored`;
}

function openAdminHub() {
  isAdminSession = true;
  activeStaffRole = "superadmin";
  startSheetSync();
  renderAdminHubStats();
  showScreen("station-hub");
}

function adminOpenStation(role) {
  switchStaffStation(role, true);
}

function openZone1BuzzerPad() {
  renderBuzzerPadUI();
  showScreen("screen-buzzer-pad");
}

function switchStaffStation(role, fromHub) {
  if (role === "superadmin") {
    openAdminHub();
    return;
  }
  isAdminSession = fromHub === true;
  activeStaffRole = role;
  if (role === "queue") {
    startSheetSync();
    renderQueueMarshalList();
    updateActiveLanesUI();
    showScreen("station-queue");
  } else if (role === "referee") {
    updateActiveLanesUI();
    syncRefClockUI();
    ensureZ1ImagesListener();
    renderZone1RefereePanel();
    showScreen("station-referee");
  } else if (role === "zone2") {
    renderZone2Station();
    syncRefClockUI();
    showScreen("station-zone2");
  } else if (role === "zone1") {
    ensureZ1ImagesListener();
    renderZone1LiveStation();
    showScreen("station-zone1");
  } else if (role === "scorekeeper") {
    loadedSkSquadA = "";
    loadedSkSquadB = "";
    populateScorekeeperDropdowns();
    showScreen("station-scorekeeper");
  } else if (role === "admin") {
    populateAdminEditor();
    showScreen("station-admin");
    setAdminTab(adminTab);
  }
  syncRefClockUI();
}

async function unlockSelectedStation() {
  const pin = ($("staffPinInput")?.value || "").trim();
  const email = ($("staffEmailInput")?.value || "").trim();
  const P = window.STATION_PINS || {};
  const adminPin = String(P.admin || "ADMIN-2026");
  const rolePin = selectedStaffRole === "admin" || selectedStaffRole === "superadmin" ? adminPin : String(P[selectedStaffRole] || adminPin);
  const validPins = [rolePin, adminPin]; // the Admin PIN opens every station

  if (!pin) {
    showToast("Enter the Staff PIN.");
    return;
  }

  if (auth && email && !validPins.includes(pin)) {
    try {
      await auth.signInWithEmailAndPassword(email, pin);
    } catch (err) {
      showToast("⚠️ Auth error: " + err.message);
      return;
    }
  } else if (!validPins.includes(pin)) {
    showToast("❌ Incorrect PIN for this station.");
    return;
  }

  setVal("staffPinInput", "");
  switchStaffStation(selectedStaffRole);
}

/* Show a clear message when Firebase rules reject a write. */
let lastRulesToastAt = 0;
window.addEventListener("unhandledrejection", (ev) => {
  const r = ev.reason;
  const msg = String((r && (r.code || r.message)) || r || "");
  if (/permission[_ ]denied/i.test(msg)) {
    if (typeof ev.preventDefault === "function") ev.preventDefault();
    if (Date.now() - lastRulesToastAt > 6000) {
      lastRulesToastAt = Date.now();
      showToast("⚠️ Firebase rejected that change — publish the latest database.rules.json.");
    }
  }
});


function exitStaffStation() {
  if (!(typeof isAdminSession !== "undefined" && isAdminSession)) stopSheetSync();
  activeStaffRole = null;
  isAdminSession = false;
  syncAdminHubFab();
  goHome();
}

/* ==========================================================================
   9. STATION A: QUEUE MARSHAL
   ========================================================================== */
function updateActiveLanesUI() {
  const squads = Object.values(state.squads || {});
  const laneA = squads.find((s) => s.status === "Playing" && s.lane === "Lane A");
  const laneB = squads.find((s) => s.status === "Playing" && s.lane === "Lane B");

  const labelA = laneA ? `${laneA.id} · ${laneA.name}` : "Empty";
  const labelB = laneB ? `${laneB.id} · ${laneB.name}` : "Empty";

  setText("qmLaneA", labelA);
  setText("qmLaneB", labelB);
  setText("refLaneA", labelA);
  setText("refLaneB", labelB);
  document.querySelectorAll(".staff-timer-lanes").forEach((el) => {
    el.textContent = `Lane A: ${labelA} · Lane B: ${labelB}`;
  });

  const strip = $("liveArenaStrip");
  const stripMatch = $("liveStripMatchText");
  if (strip && stripMatch) {
    if (laneA || laneB || state.timer.running) {
      strip.classList.add("visible");
      stripMatch.textContent = `🏟️ Arena Live: ${labelA} vs ${labelB}`;
    } else {
      strip.classList.remove("visible");
    }
  }

  const cardA = $("qmLaneACard");
  const cardB = $("qmLaneBCard");
  const subA = $("qmLaneASub");
  const subB = $("qmLaneBSub");
  const actA = $("qmLaneAActions");
  const actB = $("qmLaneBActions");

  if (cardA && subA && actA) {
    if (laneA) {
      cardA.classList.add("occupied");
      subA.textContent = `${laneA.size || "Trio"} · Capt. ${laneA.captain} (${laneA.phone || ""})`;
      actA.style.display = "flex";
      actA.innerHTML = `
        <button class="btn btn-green btn-xs" onclick="finishLaneSquad('${laneA.id}', 'Lane A')">✅ Finish</button>
        <button class="btn btn-outline btn-xs" onclick="swapOrMoveActiveLane('${laneA.id}', 'Lane B')">⇄ Move to B</button>
        <button class="btn btn-ghost btn-xs" onclick="returnLaneSquadToQueue('${laneA.id}')">↩ Back to Queue</button>
      `;
    } else {
      cardA.classList.remove("occupied");
      subA.textContent = "Ready for next squad";
      actA.style.display = "none";
      actA.innerHTML = "";
    }
  }

  if (cardB && subB && actB) {
    if (laneB) {
      cardB.classList.add("occupied");
      subB.textContent = `${laneB.size || "Trio"} · Capt. ${laneB.captain} (${laneB.phone || ""})`;
      actB.style.display = "flex";
      actB.innerHTML = `
        <button class="btn btn-green btn-xs" onclick="finishLaneSquad('${laneB.id}', 'Lane B')">✅ Finish</button>
        <button class="btn btn-outline btn-xs" onclick="swapOrMoveActiveLane('${laneB.id}', 'Lane A')">⇄ Move to A</button>
        <button class="btn btn-ghost btn-xs" onclick="returnLaneSquadToQueue('${laneB.id}')">↩ Back to Queue</button>
      `;
    } else {
      cardB.classList.remove("occupied");
      subB.textContent = "Ready for next squad";
      actB.style.display = "none";
      actB.innerHTML = "";
    }
  }
}

/** Teams must be full Trios to play; Solos/Duos wait to be auto-paired. */
function isShortTeam(sq) {
  return !!sq && rosterOf(sq).length < 3;
}

async function assignSquadToLane(id, targetLane) {
  const sq = state.squads[id];
  if (!sq) return;
  if (isShortTeam(sq)) {
    showToast(`👥 ${sq.name} only has ${rosterOf(sq).length} player(s). Teams must be a full Trio to play — they'll be auto-paired.`);
    return;
  }

  const existing = Object.values(state.squads || {}).find(
    (s) => s.status === "Playing" && s.lane === targetLane && s.id !== id
  );
  if (existing) {
    const ok = confirm(
      `${targetLane} currently has ${existing.id} (${existing.name}). Return them to Waiting and put ${sq.name} in ${targetLane}?`
    );
    if (!ok) return;
    existing.status = "Waiting";
    existing.lane = "";
    if (db) {
      await db.ref("squads/" + existing.id).update({ status: "Waiting", lane: "" });
    }
  }

  const patch = {
    status: "Playing",
    lane: targetLane,
    lastLane: targetLane,
    callNonce: (sq.callNonce || 0) + 1
  };
  Object.assign(sq, patch);
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("squads/" + id).update(patch);
  }
  showToast(`📳 Buzz sent to ${sq.name} (${targetLane})!`);
}

async function swapOrMoveActiveLane(id, newLane) {
  const sq = state.squads[id];
  if (!sq) return;
  const oldLane = sq.lane || (newLane === "Lane A" ? "Lane B" : "Lane A");
  const otherSq = Object.values(state.squads || {}).find(
    (s) => s.status === "Playing" && s.lane === newLane && s.id !== id
  );

  sq.lane = newLane;
  sq.lastLane = newLane;
  sq.callNonce = (sq.callNonce || 0) + 1;

  if (otherSq) {
    otherSq.lane = oldLane;
    otherSq.lastLane = oldLane;
    otherSq.callNonce = (otherSq.callNonce || 0) + 1;
  }

  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("squads/" + sq.id).update({
      lane: sq.lane,
      lastLane: sq.lastLane,
      callNonce: sq.callNonce
    });
    if (otherSq) {
      await db.ref("squads/" + otherSq.id).update({
        lane: otherSq.lane,
        lastLane: otherSq.lastLane,
        callNonce: otherSq.callNonce
      });
    }
  }
  showToast(
    otherSq ? `⇄ Swapped ${sq.name} & ${otherSq.name}!` : `⇄ Moved ${sq.name} to ${newLane}!`
  );
}

async function returnLaneSquadToQueue(id) {
  const sq = state.squads[id];
  if (!sq) return;
  const patch = { status: "Waiting", lane: "" };
  Object.assign(sq, patch);
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("squads/" + id).update(patch);
  }
  showToast(`↩ Returned ${sq.name} to the waiting queue.`);
}

async function finishLaneSquad(id, laneName) {
  const sq = state.squads[id];
  if (!sq) return;
  const patch = {
    status: "Finished",
    lane: "",
    lastLane: laneName || sq.lastLane || sq.lane || ""
  };
  Object.assign(sq, patch);
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("squads/" + id).update(patch);
  }
  showToast(`✅ ${sq.name} finished & sent to Scorekeepers!`);
}

async function rebuzzLaneSquad(id) {
  const sq = state.squads[id];
  if (!sq) return;
  const nextNonce = (sq.callNonce || 0) + 1;
  sq.callNonce = nextNonce;
  saveLocalState();
  if (db) {
    await db.ref("squads/" + id).update({ callNonce: nextNonce });
  }
  showToast(`📳 Re-buzzed ${sq.name} (${sq.lane})!`);
}

async function deleteSquadFromQueue(id) {
  const sq = state.squads[id];
  if (!sq) return;
  if (!confirm(`Remove ${sq.id} (${sq.name}) from the queue?`)) return;
  delete state.squads[id];
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("squads/" + id).remove();
  }
  showToast(`🗑️ Removed ${sq.name}.`);
}

async function runManualAutoPair(ignoreSlots) {
  const res = await autoPairWaitingSolosAndDuos("", true);
  saveLocalState();
  refreshAllViews();
  showToast(
    res.pairedCount > 0
      ? `🎉 Paired ${res.pairedCount} Trio squad(s) from waiting Solos & Duos!`
      : "ℹ️ Not enough waiting Solos/Duos to form a full Trio yet."
  );
}

function renderQueueMarshalList() {
  const container = $("qmSquadList");
  if (!container) return;
  const query = ($("qmSearchInput")?.value || "").trim().toLowerCase();

  const allSquads = Object.values(state.squads || {});
  const playingCount = allSquads.filter((s) => s.status === "Playing").length;
  const completedCount = allSquads.filter(
    (s) => s.status === "Finished" || s.status === "Scored"
  ).length;

  const waitingSquads = allSquads
    .filter((s) => s.status === "Waiting" || s.status === "OnDeck")
    .filter(
      (s) =>
        !query ||
        s.name.toLowerCase().includes(query) ||
        s.id.toLowerCase().includes(query) ||
        s.captain.toLowerCase().includes(query) ||
        (s.captainId && s.captainId.toLowerCase().includes(query)) ||
        (s.phone && s.phone.includes(query))
    )
    .filter((s) => !qmSlotFilter || s.slotKey === qmSlotFilter)
    .sort((a, b) => (qmSortBySlot ? slotRank(a) - slotRank(b) : 0) || (a.createdAt || 0) - (b.createdAt || 0));

  renderQmSlotChips(allSquads.filter((s) => s.status === "Waiting" || s.status === "OnDeck"));
  setText(
    "qmQueueStats",
    `Waiting in Queue: ${waitingSquads.length} · In Active Lanes: ${playingCount} · Finished/Scored: ${completedCount}`
  );

  if (!waitingSquads.length) {
    container.innerHTML = `<div style="text-align:center;color:var(--text-muted);padding:20px;">No squads waiting in queue right now.</div>`;
    return;
  }

  container.innerHTML = waitingSquads
    .map((s) => {
      const isOnDeck = s.status === "OnDeck";
      const short = isShortTeam(s);
      const dis = short ? ' disabled title="Needs a full Trio to play"' : "";
      return `
        <div class="queue-item ${isOnDeck ? "on-deck" : ""}">
          <div>
            <div style="font-weight:800;color:var(--ieee-blue-dark);">
              ${escapeHtml(s.id)} · ${escapeHtml(s.name)}
              <span style="font-size:0.74rem;font-weight:700;padding:2px 8px;border-radius:999px;background:var(--bg-subtle);color:var(--text-secondary);margin-left:5px;">
                ${escapeHtml(s.size || "Trio")}
              </span>
              <span style="font-size:0.74rem;font-weight:700;padding:2px 8px;border-radius:999px;background:${
                isOnDeck ? "var(--xmas-gold)" : "var(--ieee-blue-light)"
              };color:${isOnDeck ? "#0f172a" : "var(--ieee-blue)"};margin-left:4px;">
                ${isOnDeck ? "⏳ On Deck" : "Waiting"}
              </span>${short ? `
              <span style="font-size:0.74rem;font-weight:700;padding:2px 8px;border-radius:999px;background:#fee2e2;color:#b91c1c;margin-left:4px;">👥 Needs teammates</span>` : ""}
            </div>
            <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:3px;">
              Capt. ${escapeHtml(s.captain)}${
                s.captainId ? " (" + escapeHtml(s.captainId) + ")" : ""
              } · ${escapeHtml(s.phone || "")}${
                s.members ? " · Team: " + escapeHtml(s.members) : ""
              }
            </div>
            ${s.slotLabel || s.zoneNote ? `<div style="margin-top:4px;">${slotBadgeHtml(s)}${s.zoneNote ? ` <small style="color:var(--text-muted)">${escapeHtml(s.zoneNote)}</small>` : ""}</div>` : ""}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn btn-outline btn-sm" onclick="toggleOnDeckState('${s.id}')"${isOnDeck ? "" : dis}>${
              isOnDeck ? "↩ Waiting" : "⏳ On Deck"
            }</button>
            <button class="btn btn-primary btn-sm" onclick="assignSquadToLane('${s.id}', 'Lane A')"${dis}>📳 Lane A</button>
            <button class="btn btn-primary btn-sm" onclick="assignSquadToLane('${s.id}', 'Lane B')"${dis}>📳 Lane B</button>
            <button class="btn btn-ghost btn-sm" onclick="deleteSquadFromQueue('${s.id}')" title="Remove Squad">✕</button>
          </div>
        </div>
      `;
    })
    .join("");
}

async function toggleOnDeckState(id) {
  const sq = state.squads[id];
  if (!sq) return;
  const nextStatus = sq.status === "OnDeck" ? "Waiting" : "OnDeck";
  if (nextStatus === "OnDeck" && isShortTeam(sq)) {
    showToast(`👥 ${sq.name} only has ${rosterOf(sq).length} player(s). Teams must be a full Trio to play — they'll be auto-paired.`);
    return;
  }
  const patch = {
    status: nextStatus,
    lane: "",
    callNonce: (sq.callNonce || 0) + 1
  };
  Object.assign(sq, patch);
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("squads/" + id).update(patch);
  }
  showToast(
    nextStatus === "OnDeck" ? `⏳ ${sq.name} called On Deck!` : `Returned ${sq.name} to Waiting.`
  );
}

/* ==========================================================================
   10. ZONE 1 LIVE BUZZER (RESTRICTED TO ACTIVE LANES & ON DECK) + Q&A
   ========================================================================== */
function handleZone1BuzzerSideEffect() {
  const bz = state.zone1.buzzer || {};
  if (bz.lockedSide && bz.buzzedAtMs && bz.buzzedAtMs !== lastBuzzHandledAt) {
    lastBuzzHandledAt = bz.buzzedAtMs;
    if (["referee", "zone1", "admin", "superadmin"].includes(activeStaffRole)) {
      playChime(bz.lockedSide === "A" ? 880 : 660, 0.35);
      showToast(`🔔 BUZZED FIRST: ${buzzWhoLabel(bz)}!`);
    }
  }
}

// Name of the squad's Zone 1 player (the one allowed to buzz), or "" if unknown.
function z1PlayerNameOf(sq) {
  if (!sq) return "";
  const n = playerName(sq, zonePlayersOf(sq).z1);
  return n && n !== "—" ? n : "";
}

// "LANE A · Team Name · Player Name" — who buzzed first, for every Zone 1 screen.
function buzzWhoLabel(bz) {
  if (!bz || !bz.lockedSide) return "";
  const sq = bz.squadId ? (state.squads || {})[bz.squadId] : null;
  const team = bz.squadName || (sq && sq.name) || "";
  const player = bz.playerName || z1PlayerNameOf(sq);
  return [`LANE ${bz.lockedSide}`, team && team !== "Lane " + bz.lockedSide ? team : "", player ? "👤 " + player : ""]
    .filter(Boolean)
    .join(" · ");
}

async function commitZone1Buzz(side, squadId, squadName) {
  if (state.zone1.buzzer && state.zone1.buzzer.lockedSide) return false;
  const buzzSq = squadId ? (state.squads || {})[squadId] : null;
  const buzzPayload = {
    lockedSide: side,
    squadId: squadId || "",
    squadName: squadName || "Lane " + side,
    playerName: z1PlayerNameOf(buzzSq),
    buzzedAtMs: getNowMs()
  };

  if (db) {
    let won = false;
    await db.ref("zone1/buzzer").transaction((curr) => {
      if (curr && curr.lockedSide) return;
      won = true;
      return buzzPayload;
    });
    return won;
  } else {
    state.zone1.buzzer = buzzPayload;
    saveLocalState();
    handleZone1BuzzerSideEffect();
    refreshAllViews();
    return true;
  }
}

async function triggerZone1BuzzFromTicket() {
  const sq = mySquadId ? state.squads[mySquadId] : null;
  const access = buzzAccess(sq);
  if (!access.ok) {
    showToast(access.msg);
    return;
  }
  const side = sq.lane === "Lane B" ? "B" : "A";
  const ok = await commitZone1Buzz(side, sq.id, sq.name);
  if (ok && navigator.vibrate) navigator.vibrate([250, 80, 250]);
}

async function triggerZone1BuzzFromPad() {
  const sel = $("padLaneSelect");
  if (!sel) return;
  if (!activeStaffRole) {
    showToast("🔒 Use the buzzer on your squad ticket — it's only for the Zone 1 player.");
    return;
  }
  const laneName = sel.value;
  const side = laneName === "Lane B" ? "B" : "A";
  const squads = Object.values(state.squads || {});
  const activeSq =
    squads.find((s) => s.status === "Playing" && s.lane === laneName) ||
    squads.find((s) => s.status === "OnDeck");

  if (!activeSq) {
    showToast("🔒 Buzzer locked until a squad is On Deck or assigned to Lane A / Lane B.");
    return;
  }

  const ok = await commitZone1Buzz(side, activeSq.id, activeSq.name);
  if (ok && navigator.vibrate) navigator.vibrate([250, 80, 250]);
}

function selectPadLane(laneName) {
  const sel = $("padLaneSelect");
  if (sel) sel.value = laneName;
  renderBuzzerPadUI();
}

function renderBuzzerPadUI() {
  const sel = $("padLaneSelect");
  const lbl = $("padSquadLabel");
  const btn = $("padBigBuzzerBtn");
  const info = $("padLockInfo");
  const gateBox = $("padAccessGate");
  const padActiveArea = $("padActiveArea");
  const matchListEl = $("padMatchChoices");
  if (!sel || !btn) return;

  const squads = Object.values(state.squads || {});
  const eligibleSquads = squads.filter(
    (s) => s.status === "Playing" || s.status === "OnDeck"
  );

  if (matchListEl) {
    if (eligibleSquads.length) {
      matchListEl.innerHTML = eligibleSquads
        .map(
          (s) => `
          <button type="button" class="match-choice-item" onclick="selectPadLane('${
            s.lane === "Lane B" ? "Lane B" : "Lane A"
          }')">
            <div>
              <strong>${escapeHtml(s.id)} · ${escapeHtml(s.name)}</strong>
              <div style="font-size:0.78rem;color:var(--text-secondary);">Capt. ${escapeHtml(s.captain)}</div>
            </div>
            <span style="font-weight:800;font-size:0.8rem;color:var(--ieee-blue);">${escapeHtml(
              s.lane || "On Deck"
            )}</span>
          </button>
        `
        )
        .join("");
    } else {
      matchListEl.innerHTML = "";
    }
  }

  if (!eligibleSquads.length) {
    if (gateBox) gateBox.style.display = "block";
    if (padActiveArea) padActiveArea.style.display = "none";
    return;
  }

  if (gateBox) gateBox.style.display = "none";
  if (padActiveArea) padActiveArea.style.display = "block";

  const laneName = sel.value;
  const side = laneName === "Lane B" ? "B" : "A";
  const activeSq =
    squads.find((s) => s.status === "Playing" && s.lane === laneName) ||
    squads.find((s) => s.status === "OnDeck");

  if (lbl) {
    lbl.textContent = activeSq
      ? `${laneName}: ${activeSq.id} · ${activeSq.name} (${activeSq.status})`
      : `${laneName} (Standby)`;
  }

  const bz = state.zone1.buzzer || {};
  btn.classList.remove("won", "locked");
  if (!bz.lockedSide) {
    btn.disabled = false;
    btn.innerHTML = `<span>🔔 BUZZ IN (${laneName.toUpperCase()})</span><span style="font-size:0.82rem;font-weight:600;opacity:0.9;">Tap first to answer!</span>`;
    if (info) info.textContent = "🟢 Buzzer Open";
  } else if (bz.lockedSide === side) {
    btn.disabled = true;
    btn.classList.add("won");
    btn.innerHTML = `<span>✅ ${laneName.toUpperCase()} BUZZED FIRST!</span><span style="font-size:0.84rem;font-weight:600;">Answer the question now!</span>`;
    if (info) info.textContent = "🏆 Locked for " + laneName;
  } else {
    btn.disabled = true;
    btn.classList.add("locked");
    btn.innerHTML = `<span>🔒 LOCKED</span><span style="font-size:0.84rem;font-weight:600;">${escapeHtml(buzzWhoLabel(bz))} buzzed first</span>`;
    if (info) info.textContent = "Wait for Referee reset";
  }
}

async function manualTriggerBuzz(side) {
  const laneName = side === "B" ? "Lane B" : "Lane A";
  const activeSq = Object.values(state.squads || {}).find(
    (s) => s.status === "Playing" && s.lane === laneName
  );
  await commitZone1Buzz(
    side,
    activeSq ? activeSq.id : "",
    activeSq ? activeSq.name : laneName
  );
}

async function resetZone1Buzzer() {
  const emptyBuzz = { lockedSide: "", squadId: "", squadName: "", playerName: "", buzzedAtMs: 0 };
  state.zone1.buzzer = emptyBuzz;
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("zone1/buzzer").set(emptyBuzz);
  }
  showToast("🔓 Zone 1 Buzzer reset & open!");
}

async function toggleZ1QuestionReveal() {
  const nextRev = !state.zone1.revealed;
  await z1PatchLive({ revealed: nextRev });
}

/* ---- Zone 1 TV controls: answer, hint, question countdown ---- */
async function z1PatchLive(patch) {
  Object.assign(state.zone1, patch);
  saveLocalState();
  refreshAllViews();
  if (db) await db.ref("zone1").update(patch);
}

function toggleZ1Answer() {
  return z1PatchLive({ answerShown: !state.zone1.answerShown });
}

function toggleZ1Hint() {
  if (!z1SplitHint(z1CurrentItem()).hint) {
    showToast("This question has no hint.");
    return;
  }
  return z1PatchLive({ hintShown: !state.zone1.hintShown });
}

// Hints are typed in the question as a line starting "Hint:" / "تلميح:"; they stay off the TV until the referee shows them.
function z1SplitHint(item) {
  if (!item) return { q: "", hint: "" };
  const keep = [];
  const hints = [];
  String(item.q || "")
    .split("\n")
    .forEach((line) => {
      if (/^\s*(hint|تلميح)\s*[:：]/i.test(line)) hints.push(line.trim());
      else keep.push(line);
    });
  if (item.hint) hints.push(String(item.hint));
  return { q: keep.join("\n").trim(), hint: hints.join("\n") };
}

function z1TvLink() {
  return location.origin + location.pathname + "?tv";
}

async function copyZ1TvLink() {
  const link = z1TvLink();
  try {
    await navigator.clipboard.writeText(link);
    showToast("📋 TV link copied: " + link);
  } catch {
    window.prompt("Open this link on the TV:", link);
  }
}

function renderZ1TvControls() {
  const z = state.zone1;
  const item = z1CurrentItem();
  const hasHint = !!z1SplitHint(item).hint;
  const setBtn = (id, on, onTxt, offTxt) => {
    const b = $(id);
    if (!b) return;
    b.textContent = on ? onTxt : offTxt;
    b.classList.toggle("on", !!on);
  };
  setBtn("tvBtnQuestion", z.revealed !== false, "🙈 Hide question", "📺 Show question");
  setBtn("tvBtnHint", z.hintShown, "🙈 Hide hint", hasHint ? "💡 Show hint" : "💡 No hint");
  setBtn("tvBtnAnswer", z.answerShown, "🙈 Hide answer", "✅ Reveal answer");
  const hb = $("tvBtnHint");
  if (hb) hb.disabled = !hasHint;
  const st = $("tvStatusLine");
  if (st) {
    const bits = [z.revealed !== false ? "Question ON TV" : "Question not on TV yet"];
    if (z.hintShown) bits.push("hint shown");
    if (z.answerShown) bits.push("answer shown");
    st.textContent = bits.join(" · ");
  }
}


function renderZone1RefereePanel() {
  const bzBar = $("refBuzzerBar");
  const bzText = $("refBuzzerText");
  const qBadge = $("refQBadge");
  const qBody = $("refQBody");
  const qHidden = $("refHiddenNotice");
  const qText = $("refQuestionText");
  const aBox = $("refAnswerBox");
  if (!bzBar || !qText) return;

  const bz = state.zone1.buzzer || {};
  if (bz.lockedSide) {
    bzBar.classList.add("locked");
    if (bzText) {
      bzText.textContent = `🚨 BUZZED FIRST: ${buzzWhoLabel(bz)}`;
    }
  } else {
    bzBar.classList.remove("locked");
    if (bzText) bzText.textContent = "🟢 Buzzer Open — Waiting for players...";
  }

  const list = z1List();
  const idx = z1CurIdx();
  const item = list[idx] || { q: "No questions loaded", a: "—" };

  if (qBadge) qBadge.textContent = `Question ${idx + 1} / ${list.length}${item.cat ? " · " + item.cat : ""}`;
  qText.textContent = item.q;
  if (aBox) aBox.textContent = `✅ Answer: ${item.a}` + (item.hint ? `\n💡 Hint: ${item.hint}` : "");

  // The referee always sees the question privately; the notice says whether the TV shows it yet.
  if (qBody) qBody.style.display = "block";
  if (qHidden) qHidden.style.display = state.zone1.revealed !== false ? "none" : "block";
  renderZ1TvControls();
  renderZ1Extras();
  renderZ1Lineup();
  renderProjector();
}

/* ==========================================================================
   10B. STATION C1: ZONE 1 FAST LIVE SCOREKEEPER
   ========================================================================== */
function renderZone1LiveStation() {
  const bzBar = $("z1SkBuzzerBar");
  const bzText = $("z1SkBuzzerText");
  const qBadge = $("z1SkQBadge");
  const qText = $("z1SkQuestionText");
  const aBox = $("z1SkAnswerBox");
  const selA = $("z1SelectA");
  const selB = $("z1SelectB");
  if (!selA || !selB) return;

  const list = z1List();
  const idx = z1CurIdx();
  const item = list[idx] || { q: "No questions loaded", a: "—" };
  if (qBadge) {
    qBadge.textContent = `Question ${idx + 1} / ${list.length}${item.cat ? " · " + item.cat : ""}${
      state.zone1.revealed === false ? " (not on TV yet)" : ""
    }`;
  }
  if (qText) qText.textContent = item.q;
  if (aBox) aBox.textContent = `✅ Answer: ${item.a}`;

  const bz = state.zone1.buzzer || {};
  const panelA = $("z1PanelA");
  const panelB = $("z1PanelB");
  if (panelA) panelA.classList.remove("buzzed-winner");
  if (panelB) panelB.classList.remove("buzzed-winner");

  if (bzBar && bzText) {
    if (bz.lockedSide) {
      bzBar.classList.add("locked");
      bzText.textContent = `🚨 BUZZED FIRST: ${buzzWhoLabel(bz)}`;
      if (bz.lockedSide === "A" && panelA) panelA.classList.add("buzzed-winner");
      if (bz.lockedSide === "B" && panelB) panelB.classList.add("buzzed-winner");
    } else {
      bzBar.classList.remove("locked");
      bzText.textContent = "🟢 Buzzer Open — Ready for next buzz";
    }
  }

  const eligible = Object.values(state.squads || {}).filter((s) => s.status !== "Scored");
  const laneASq = eligible.find((s) => s.status === "Playing" && s.lane === "Lane A");
  const laneBSq = eligible.find((s) => s.status === "Playing" && s.lane === "Lane B");

  const optsHtml =
    `<option value="">— Select Squad —</option>` +
    eligible
      .map(
        (s) =>
          `<option value="${s.id}">${s.id} · ${escapeHtml(s.name)} (${s.lane || s.status})</option>`
      )
      .join("");

  const prevA = selA.value;
  const prevB = selB.value;
  selA.innerHTML = optsHtml;
  selB.innerHTML = optsHtml;

  if (laneASq) selA.value = laneASq.id;
  else if (prevA && eligible.some((s) => s.id === prevA)) selA.value = prevA;

  if (laneBSq) selB.value = laneBSq.id;
  else if (prevB && eligible.some((s) => s.id === prevB)) selB.value = prevB;

  syncZ1PanelCounts("A", selA.value);
  syncZ1PanelCounts("B", selB.value);
}

function syncZ1PanelCounts(side, squadId) {
  const sq = squadId ? state.squads[squadId] : null;
  const raw = (sq && sq.rawInputs) || {};
  const c = raw.z1Correct || 0;
  const w = raw.z1Wrong || 0;
  const st = raw.z1Steal || 0;
  const pts = c * 15 - w * 5 + st * 10;

  setText(`z1Cnt${side}Correct`, c);
  setText(`z1Cnt${side}Wrong`, w);
  setText(`z1Cnt${side}Steal`, st);
  setText(`z1LivePts${side}`, `${pts} pts`);
}

async function applyZone1Tap(side, field, delta, advanceQuestion) {
  const squadId = $(`z1Select${side}`)?.value;
  const sq = squadId ? state.squads[squadId] : null;
  if (!sq) {
    showToast(`⚠️ Select a squad for Lane ${side} first.`);
    return;
  }

  // A steal is always paired: the stealing lane gets +10 and the other lane gets the -5 "wrong"
  // (unless that lane's Wrong was already pressed on this question, so nobody loses 5 twice).
  const other = side === "A" ? "B" : "A";
  const wrongs = state.zone1.wrongs || {};
  const changes = [{ sq, field, delta }];
  let victim = null;
  if (field === "steal") {
    const otherId = $(`z1Select${other}`)?.value;
    victim = otherId && otherId !== sq.id ? state.squads[otherId] : null;
    if (victim && !(delta > 0 && wrongs[other])) changes.push({ sq: victim, field: "wrong", delta });
  }
  // Wrong answers on the live question are remembered per lane; once BOTH lanes are wrong, move on.
  let bothWrong = false;
  if (field === "wrong") {
    const nextWrongs = { ...wrongs, [side]: delta > 0 ? true : null };
    if (!nextWrongs[side]) delete nextWrongs[side];
    bothWrong = !!(nextWrongs.A && nextWrongs.B);
    state.zone1.wrongs = nextWrongs;
    if (db) db.ref("zone1/wrongs/" + side).set(delta > 0 ? true : null).catch(() => {});
    if (bothWrong) advanceQuestion = true;
  }

  for (const ch of changes) {
    const raw = { ...(ch.sq.rawInputs || {}) };
    if (ch.field === "correct") raw.z1Correct = Math.max(0, (raw.z1Correct || 0) + ch.delta);
    if (ch.field === "wrong") raw.z1Wrong = Math.max(0, (raw.z1Wrong || 0) + ch.delta);
    if (ch.field === "steal") raw.z1Steal = Math.max(0, (raw.z1Steal || 0) + ch.delta);
    ch.sq.rawInputs = raw;
    ch.sq.z1 = (raw.z1Correct || 0) * 15 - (raw.z1Wrong || 0) * 5 + (raw.z1Steal || 0) * 10;
    ch.sq.total = (ch.sq.z1 || 0) + (ch.sq.z2 || 0) + (ch.sq.z3 || 0) + (ch.sq.bonus || 0);
  }
  saveLocalState();
  if (db) {
    for (const ch of changes) {
      const raw = ch.sq.rawInputs;
      await db.ref("squads/" + ch.sq.id).update({
        z1: ch.sq.z1,
        total: ch.sq.total,
        "rawInputs/z1Correct": raw.z1Correct || 0,
        "rawInputs/z1Wrong": raw.z1Wrong || 0,
        "rawInputs/z1Steal": raw.z1Steal || 0
      });
    }
  }

  if (advanceQuestion) {
    await nextRandomZ1Question();
  } else {
    refreshAllViews();
  }
  if (bothWrong) {
    showToast("❌ Both lanes wrong — next question!");
    return;
  }
  showToast(
    victim
      ? `⚡ ${sq.name} ${delta > 0 ? "steals +10" : "steal undone"} · ${victim.name} ${delta > 0 ? "−5" : "+5 back"}`
      : `⚡ ${sq.name}: Zone 1 = ${sq.z1} pts`
  );
}

/* ==========================================================================
   11. REFEREE TIMER CONTROL + VIEW-ONLY LIVE TIMER ACROSS ALL STATIONS
   ========================================================================== */
function getNowMs() {
  return Date.now() + serverTimeOffset;
}

function getRemainingSeconds() {
  const t = state.timer;
  if (!t.running) return Math.max(0, Math.ceil(t.remainingSec || 0));
  return Math.max(0, Math.ceil(((t.endTime || 0) - getNowMs()) / 1000));
}

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

let lastClockBeepRem = null;
function syncRefClockUI() {
  const rem = getRemainingSeconds();
  const str = formatTime(rem);
  const mainClock = $("refClockDisplay");
  const stageClock = $("stageClockHuge");
  const stripClock = $("liveStripClock");
  const statusLbl = $("refStatusLabel");

  if (mainClock) {
    mainClock.textContent = str;
    mainClock.classList.remove("warning", "danger");
    if (rem <= 10 && rem > 0) mainClock.classList.add("danger");
    else if (rem <= 30 && rem > 0) mainClock.classList.add("warning");
  }
  if (stageClock) stageClock.textContent = str;
  if (stripClock) stripClock.textContent = str;
  if (statusLbl) statusLbl.textContent = state.timer.running ? "🔴 RUNNING" : "⏸ PAUSED / READY";

  // Sync View-Only Arena Timer Bars across Queue, Zone 1, Scorekeeper & Admin stations
  const z3Tm = $("z3Tm");
  if (z3Tm) z3Tm.textContent = str;
  onTimerLiveMaybeChanged();
  const projClock = $("projClock");
  if (projClock) projClock.textContent = str;
  updateZ2Live();
  document.querySelectorAll(".staff-timer-readout").forEach((el) => {
    el.textContent = str;
  });
  document.querySelectorAll(".staff-timer-state").forEach((el) => {
    el.textContent = state.timer.running ? "🔴 LIVE RUNNING (View-Only)" : "⏸ PAUSED / READY (View-Only)";
  });
  document.querySelectorAll(".staff-live-timer-bar").forEach((bar) => {
    bar.classList.remove("running", "warning", "danger");
    if (state.timer.running) {
      if (rem <= 10 && rem > 0) bar.classList.add("danger");
      else if (rem <= 30 && rem > 0) bar.classList.add("warning");
      else bar.classList.add("running");
    }
  });

  // Every screen of the site beeps once a second for the last 10 seconds of the central clock.
  if (state.timer.running && rem !== lastClockBeepRem) {
    if (rem >= 1 && rem <= 10 && lastClockBeepRem !== null) playChime(rem <= 3 ? 1100 : 880, 0.12);
  }
  lastClockBeepRem = state.timer.running ? rem : null;
  if (state.timer.running && rem === 0) {
    state.timer.running = false;
    state.timer.remainingSec = 0;
    playChime(440, 0.6);
    saveLocalState();
    if (db && ["referee", "admin", "superadmin"].includes(activeStaffRole)) {
      db.ref("timer").update({ running: false, remainingSec: 0 });
    }
  }
}

setInterval(syncRefClockUI, 200);
setInterval(() => {
  // When the round clock starts or is reset, the TV and the players' pictures switch on / off.
  const started = z1RoundStarted();
  if (started !== z1WasStarted) {
    z1WasStarted = started;
    renderProjector();
    renderTicketQPic();
  }
  tickProjector();
}, 200);

async function updateTimerState(patch) {
  state.timer = { ...state.timer, ...patch };
  syncRefClockUI();
  saveLocalState();
  if (db) {
    await db.ref("timer").set(state.timer);
  }
}

function setRefPreset(sec) {
  updateTimerState({ durationSec: sec, remainingSec: sec, running: false, endTime: 0 });
  showToast(`⏱️ Timer set to ${formatTime(sec)}`);
}

async function startRefTimer() {
  if (state.timer.running) return;
  const dur = state.timer.durationSec || 120;
  const left = getRemainingSeconds();
  const freshRound = left === 0 || left >= dur;
  const rem = left || dur;
  await updateTimerState({ running: true, remainingSec: rem, endTime: getNowMs() + rem * 1000 });
  // A new round (not a resume after pause) opens with a random unused Zone 1 question on the TV.
  if (freshRound) await randomZ1Question();
}

function pauseRefTimer() {
  if (!state.timer.running) return;
  updateTimerState({ running: false, remainingSec: getRemainingSeconds(), endTime: 0 });
}

function resetRefTimer() {
  const dur = state.timer.durationSec || 120;
  updateTimerState({ running: false, remainingSec: dur, endTime: 0 });
}

function openStageClock() {
  $("stageOverlay")?.classList.add("open");
}

function closeStageClock() {
  $("stageOverlay")?.classList.remove("open");
}

async function finishActiveMatch() {
  pauseRefTimer();
  const active = Object.values(state.squads || {}).filter((s) => s.status === "Playing");
  if (!active.length) {
    showToast("No squads currently marked as Playing in Lane A/B.");
    return;
  }
  for (const s of active) {
    const prevLane = s.lane || s.lastLane || "";
    s.status = "Finished";
    s.lastLane = prevLane;
    s.lane = "";
    if (db) {
      await db.ref("squads/" + s.id).update({
        status: "Finished",
        lane: "",
        lastLane: prevLane
      });
    }
  }
  saveLocalState();
  refreshAllViews();
  showToast(`✅ Moved ${active.length} squad(s) to Scorekeepers!`);
}

/* ==========================================================================
   12. STATION C2: MATCH SCOREKEEPER (SIDE-BY-SIDE LANE A & B + EDIT OLD SCORE)
   ========================================================================== */
function toggleScorekeeperMode(forceOldMode) {
  skEditOldMode = typeof forceOldMode === "boolean" ? forceOldMode : !skEditOldMode;
  setDisplay("skDualModeWrap", skEditOldMode ? "none" : "block");
  setDisplay("skEditOldWrap", skEditOldMode ? "block" : "none");
  setText(
    "skToggleModeBtn",
    skEditOldMode ? "↩ Back to Unscored Matches" : "✏️ Edit an Old Score"
  );
  setText(
    "skModeHeading",
    skEditOldMode ? "Edit an Already-Scored Squad" : "Finished Squads Awaiting Score"
  );
  setText(
    "skModeDesc",
    skEditOldMode
      ? "Correction mode: only squads that already have saved scores appear here."
      : "Score Lane A and Lane B side-by-side at the same time. Once saved, squads are removed from this list so you never double-score a team."
  );
  populateScorekeeperDropdowns();
}

function populateScorekeeperDropdowns() {
  const selA = $("skSelectA");
  const selB = $("skSelectB");
  if (!selA || !selB) return;

  const unscoredFinished = Object.values(state.squads || {}).filter((s) => s.status === "Finished");

  if (!unscoredFinished.length) {
    setDisplay("skEmptyNotice", "block");
    setDisplay("skDualFormWrap", "none");
    loadedSkSquadA = "";
    loadedSkSquadB = "";
  } else {
    setDisplay("skEmptyNotice", "none");
    setDisplay("skDualFormWrap", "block");

    const prevA = selA.value;
    const prevB = selB.value;

    const buildOpts = (excludeId) =>
      `<option value="">— None / Empty Lane —</option>` +
      unscoredFinished
        .filter((s) => !excludeId || s.id !== excludeId)
        .map(
          (s) =>
            `<option value="${s.id}">${s.id} · ${escapeHtml(s.name)}${
              s.lastLane ? " (" + s.lastLane + ")" : ""
            }</option>`
        )
        .join("");

    const laneASq = unscoredFinished.find((s) => s.lastLane === "Lane A");
    const laneBSq = unscoredFinished.find((s) => s.lastLane === "Lane B");

    const chosenA =
      prevA && unscoredFinished.some((s) => s.id === prevA)
        ? prevA
        : laneASq
        ? laneASq.id
        : unscoredFinished[0].id;
    const chosenB =
      prevB && unscoredFinished.some((s) => s.id === prevB) && prevB !== chosenA
        ? prevB
        : laneBSq && laneBSq.id !== chosenA
        ? laneBSq.id
        : unscoredFinished.find((s) => s.id !== chosenA)?.id || "";

    selA.innerHTML = buildOpts("");
    selA.value = chosenA;
    selB.innerHTML = buildOpts(chosenA);
    selB.value = chosenB;

    if (loadedSkSquadA !== chosenA) {
      loadDualSquadIntoCol("A");
    } else if (chosenA && state.squads[chosenA]) {
      const rawA = state.squads[chosenA].rawInputs || {};
      setVal("skA_Z1Correct", rawA.z1Correct || 0);
      setVal("skA_Z1Wrong", rawA.z1Wrong || 0);
      setVal("skA_Z1Steal", rawA.z1Steal || 0);
      recalcDualPreview("A");
    }

    if (loadedSkSquadB !== chosenB) {
      loadDualSquadIntoCol("B");
    } else if (chosenB && state.squads[chosenB]) {
      const rawB = state.squads[chosenB].rawInputs || {};
      setVal("skB_Z1Correct", rawB.z1Correct || 0);
      setVal("skB_Z1Wrong", rawB.z1Wrong || 0);
      setVal("skB_Z1Steal", rawB.z1Steal || 0);
      recalcDualPreview("B");
    }
  }

  const oldSel = $("skOldSelect");
  if (oldSel) {
    const scoredSquads = Object.values(state.squads || {}).filter((s) => s.status === "Scored");
    if (!scoredSquads.length) {
      setDisplay("skNoScoredNotice", "block");
      setDisplay("skEditOldForm", "none");
    } else {
      setDisplay("skNoScoredNotice", "none");
      setDisplay("skEditOldForm", "block");
      const prevOld = oldSel.value;
      oldSel.innerHTML = scoredSquads
        .map(
          (s) =>
            `<option value="${s.id}">${s.id} · ${escapeHtml(s.name)} [Saved: ${
              s.total || 0
            } pts]</option>`
        )
        .join("");
      if (prevOld && scoredSquads.some((s) => s.id === prevOld)) oldSel.value = prevOld;
      if (!skEditOldMode) loadOldSquadIntoEditor();
    }
  }
}

function loadDualSquadIntoCol(side) {
  const sel = $(`skSelect${side}`);
  const fieldsWrap = $(`skColFields${side}`);
  if (!sel || !fieldsWrap) return;

  if (side === "A") {
    loadedSkSquadA = sel.value;
    const selB = $("skSelectB");
    const unscoredFinished = Object.values(state.squads || {}).filter(
      (s) => s.status === "Finished"
    );
    const prevB = selB ? selB.value : "";
    if (selB) {
      selB.innerHTML =
        `<option value="">— None / Empty Lane —</option>` +
        unscoredFinished
          .filter((s) => !sel.value || s.id !== sel.value)
          .map(
            (s) =>
              `<option value="${s.id}">${s.id} · ${escapeHtml(s.name)}${
                s.lastLane ? " (" + s.lastLane + ")" : ""
              }</option>`
          )
          .join("");
      if (prevB && prevB !== sel.value && unscoredFinished.some((s) => s.id === prevB)) {
        selB.value = prevB;
      }
    }
  } else {
    loadedSkSquadB = sel.value;
  }

  const id = sel.value;
  const sq = id ? state.squads[id] : null;
  if (!sq) {
    fieldsWrap.style.opacity = "0.45";
    fieldsWrap.style.pointerEvents = "none";
    return;
  }
  fieldsWrap.style.opacity = "1";
  fieldsWrap.style.pointerEvents = "auto";

  const raw = sq.rawInputs || {};
  setVal(`sk${side}_Z1Correct`, raw.z1Correct || 0);
  setVal(`sk${side}_Z1Wrong`, raw.z1Wrong || 0);
  setVal(`sk${side}_Z1Steal`, raw.z1Steal || 0);
  setVal(`sk${side}_Z2Sec`, raw.z2Sec || 0);
  setVal(`sk${side}_Z2Faults`, raw.z2Faults || 0);
  const z2DoneEl = $(`sk${side}_Z2Done`);
  const z2FirstEl = $(`sk${side}_Z2First`);
  if (z2DoneEl) z2DoneEl.checked = raw.z2Done !== false;
  if (z2FirstEl) z2FirstEl.checked = !!raw.z2First;

  setVal(`sk${side}_Z3Sec`, raw.z3Sec || 0);
  setVal(`sk${side}_Z3Digits`, raw.z3Digits || 0);
  setVal(`sk${side}_Z3Wrong`, raw.z3Wrong || 0);
  const z3UnlEl = $(`sk${side}_Z3Unlocked`);
  const z3FirstEl = $(`sk${side}_Z3First`);
  if (z3UnlEl) z3UnlEl.checked = !!raw.z3Unlocked;
  if (z3FirstEl) z3FirstEl.checked = !!raw.z3First;
  showZ3Report(`sk${side}`, sq);

  setVal(`sk${side}_MatchWin`, String(raw.matchWin || 0));
  recalcDualPreview(side);
}

function handleMutualExclusiveCheck(side, key) {
  const other = side === "A" ? "B" : "A";
  const meEl = $(`sk${side}_${key}`);
  const otherEl = $(`sk${other}_${key}`);
  if (meEl && meEl.checked && otherEl && otherEl.checked) {
    otherEl.checked = false;
    recalcDualPreview(other);
  }
  recalcDualPreview(side);
}

function handleMutualExclusiveWin(side) {
  const other = side === "A" ? "B" : "A";
  const meVal = $(`sk${side}_MatchWin`)?.value;
  const otherEl = $(`sk${other}_MatchWin`);
  if (meVal === "25" && otherEl && otherEl.value === "25") {
    otherEl.value = "0";
    recalcDualPreview(other);
  }
  recalcDualPreview(side);
}

function readScoreInputsByPrefix(prefix) {
  const z1Correct = Math.max(0, parseInt($(`${prefix}_Z1Correct`)?.value || "0", 10));
  const z1Wrong = Math.max(0, parseInt($(`${prefix}_Z1Wrong`)?.value || "0", 10));
  const z1Steal = Math.max(0, parseInt($(`${prefix}_Z1Steal`)?.value || "0", 10));

  const z2Sec = Math.max(0, parseInt($(`${prefix}_Z2Sec`)?.value || "0", 10));
  const z2Faults = Math.max(0, parseInt($(`${prefix}_Z2Faults`)?.value || "0", 10));
  const z2Done = Boolean($(`${prefix}_Z2Done`)?.checked);
  const z2First = Boolean($(`${prefix}_Z2First`)?.checked);

  const z3Sec = Math.max(0, parseInt($(`${prefix}_Z3Sec`)?.value || "0", 10));
  const z3Digits = Math.max(0, parseInt($(`${prefix}_Z3Digits`)?.value || "0", 10));
  const z3Wrong = Math.max(0, parseInt($(`${prefix}_Z3Wrong`)?.value || "0", 10));
  const z3Unlocked = z3Digits >= Z3_TOTAL;
  const z3First = Boolean($(`${prefix}_Z3First`)?.checked);

  const matchWin = parseInt($(`${prefix}_MatchWin`)?.value || "0", 10);

  const z1 = z1Correct * 15 - z1Wrong * 5 + z1Steal * 10;

  // Zone 2: +2s penalty per fault, speed bonus + first-finish bonus
  const z2 = calcZ2({ sec: z2Sec, faults: z2Faults, done: z2Done, first: z2First });

  // Zone 3: Code Cracker
  const z3 = calcZ3({ solved: z3Digits, wrong: z3Wrong, all: z3Unlocked, first: z3First });

  const bonus = matchWin;
  const total = z1 + z2 + z3 + bonus;

  return {
    z1,
    z2,
    z3,
    bonus,
    total,
    rawInputs: {
      z1Correct,
      z1Wrong,
      z1Steal,
      z2Sec,
      z2Faults,
      z2Done,
      z2First,
      z3Sec,
      z3Digits,
      z3Wrong,
      z3Unlocked,
      z3First,
      matchWin
    }
  };
}

function recalcDualPreview(side) {
  const res = readScoreInputsByPrefix(`sk${side}`);
  setText(
    `sk${side}_Breakdown`,
    `Z1: ${res.z1} · Z2: ${res.z2} · Z3: ${res.z3} · Bonus: ${res.bonus}`
  );
  setText(`sk${side}_Total`, res.total);
}

async function submitDualCalculatedScores() {
  const idA = $("skSelectA")?.value;
  const idB = $("skSelectB")?.value;
  const targets = [
    { id: idA, prefix: "skA" },
    { id: idB, prefix: "skB" }
  ].filter((t) => t.id && state.squads[t.id]);

  if (!targets.length) {
    showToast("⚠️ Select at least one finished squad to score.");
    return;
  }

  const savedSummaries = [];
  for (const t of targets) {
    const sq = state.squads[t.id];
    const calc = readScoreInputsByPrefix(t.prefix);
    const patch = {
      z1: calc.z1,
      z2: calc.z2,
      z3: calc.z3,
      bonus: calc.bonus,
      total: calc.total,
      rawInputs: calc.rawInputs,
      status: "Scored"
    };
    Object.assign(sq, patch);
    savedSummaries.push(`${sq.name} (${calc.total} pts)`);
    if (db) {
      await db.ref("squads/" + sq.id).update(patch);
    }
  }

  loadedSkSquadA = "";
  loadedSkSquadB = "";
  saveLocalState();
  refreshAllViews();
  showToast(`🏆 Published: ${savedSummaries.join(" & ")}!`);
}

function loadOldSquadIntoEditor() {
  const id = $("skOldSelect")?.value;
  const sq = id ? state.squads[id] : null;
  if (!sq) return;
  const raw = sq.rawInputs || {};
  setVal("skOld_Z1Correct", raw.z1Correct || 0);
  setVal("skOld_Z1Wrong", raw.z1Wrong || 0);
  setVal("skOld_Z1Steal", raw.z1Steal || 0);
  setVal("skOld_Z2Sec", raw.z2Sec || 0);
  setVal("skOld_Z2Faults", raw.z2Faults || 0);
  const z2DoneEl = $("skOld_Z2Done");
  const z2FirstEl = $("skOld_Z2First");
  if (z2DoneEl) z2DoneEl.checked = raw.z2Done !== false;
  if (z2FirstEl) z2FirstEl.checked = !!raw.z2First;

  setVal("skOld_Z3Sec", raw.z3Sec || 0);
  setVal("skOld_Z3Digits", raw.z3Digits || 0);
  setVal("skOld_Z3Wrong", raw.z3Wrong || 0);
  const z3UnlEl = $("skOld_Z3Unlocked");
  const z3FirstEl = $("skOld_Z3First");
  if (z3UnlEl) z3UnlEl.checked = !!raw.z3Unlocked;
  if (z3FirstEl) z3FirstEl.checked = !!raw.z3First;
  showZ3Report("skOld", sq);

  setVal("skOld_MatchWin", String(raw.matchWin || 0));
  recalcOldPreview();
}

function recalcOldPreview() {
  const res = readScoreInputsByPrefix("skOld");
  setText(
    "skOld_Breakdown",
    `Z1: ${res.z1} · Z2: ${res.z2} · Z3: ${res.z3} · Bonus: ${res.bonus}`
  );
  setText("skOld_Total", res.total);
}

async function submitEditedOldScore() {
  const id = $("skOldSelect")?.value;
  const sq = id ? state.squads[id] : null;
  if (!sq) return;

  const calc = readScoreInputsByPrefix("skOld");
  const patch = {
    z1: calc.z1,
    z2: calc.z2,
    z3: calc.z3,
    bonus: calc.bonus,
    total: calc.total,
    rawInputs: calc.rawInputs,
    status: "Scored"
  };
  Object.assign(sq, patch);
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("squads/" + sq.id).update(patch);
  }
  showToast(`💾 Updated score for ${sq.name}: ${calc.total} pts!`);
  toggleScorekeeperMode(false);
}

/* ==========================================================================
   13. ADMIN PANEL (TABS, STATS, ROSTER OVERRIDES, FIREBASE, DEMO & BACKUP)
   ========================================================================== */
/* ==========================================================================
   13. ADMIN PANEL (EVENT LEAD): OVERVIEW, QUEUE CONTROL, ARENA, SQUADS, DATA
   ========================================================================== */
let adminTab = "overview";
let adminQueueFilter = "all";
let adminEditingId = "";

const ADMIN_STATUS_ORDER = { Playing: 0, OnDeck: 1, Waiting: 2, Finished: 3, Scored: 4 };

function setAdminTab(tab) {
  adminTab = tab;
  document.querySelectorAll(".admin-tab").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
  document.querySelectorAll(".admin-pane").forEach(p => p.classList.toggle("active", p.id === "adminPane-" + tab));
  if (tab === "trivia") renderAdminTrivia();
  if (tab === "playoff") renderAdminPlayoff();
  if (tab === "data" || tab === "queue") renderSheetSync();
  renderAdminPanel();
}

function adminPlayerCount(s) {
  return s.size === "Solo" ? 1 : (s.size === "Duo" ? 2 : 3);
}

function getAdminWaitingSorted() {
  return Object.values(state.squads || {})
    .filter(s => s.status === "Waiting" || s.status === "OnDeck")
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

function adminMatches(s, query) {
  if (!query) return true;
  const hay = [s.id, s.name, s.captain, s.captainId, s.phone, s.members].join(" ").toLowerCase();
  return hay.includes(query);
}

function adminBadge(s) {
  const map = {
    Playing: ["playing", "🟢 Playing " + (s.lane || "")],
    OnDeck: ["ondeck", "⏳ On Deck"],
    Waiting: ["waiting", "Waiting"],
    Finished: ["", "✅ Finished"],
    Scored: ["", "🏅 Scored"]
  };
  const [cls, label] = map[s.status] || ["", s.status || "—"];
  return `<span class="admin-badge ${cls}">${escapeHtml(label.trim())}</span>`;
}

async function adminPatchSquad(id, patch) {
  const sq = state.squads[id];
  if (!sq) return;
  Object.assign(sq, patch);
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("squads/" + id).update(patch);
  }
}

function renderAdminPanel() {
  const hub = $("station-hub");
  if (hub && hub.classList.contains("active")) renderAdminHubStats();
  const sec = $("station-admin");
  if (!sec || !sec.classList.contains("active")) return;
  renderAdminOverview();
  renderAdminQueue();
  renderAdminArena();
  renderAdminSquads();
  renderAdminPlayoff();
}

function renderAdminOverview() {
  const el = document.getElementById("adminStats");
  if (!el) return;
  const all = Object.values(state.squads || {});
  const count = st => all.filter(s => s.status === st).length;
  const players = all.reduce((n, s) => n + adminPlayerCount(s), 0);
  const tiles = [
    ["Squads", all.length],
    ["Players", players],
    ["Waiting", count("Waiting")],
    ["On Deck", count("OnDeck")],
    ["Playing", count("Playing")],
    ["Finished", count("Finished")],
    ["Scored", count("Scored")]
  ];
  el.innerHTML = tiles.map(([l, n]) => `<div class="admin-stat"><div class="n">${n}</div><div class="l">${l}</div></div>`).join("");
  const sync = document.getElementById("adminSyncLine");
  if (sync) {
    sync.textContent = !db
      ? "🟠 Local-only mode (this browser only). Connect Firebase in Data & Backend for live multi-device sync."
      : firebaseReady
      ? "🟢 Live sync is ON — every device shares this data."
      : "🟡 Firebase connected but offline — changes will sync when the connection returns.";
  }
}

function renderAdminQueue() {
  const list = document.getElementById("adminQueueList");
  const filtersEl = document.getElementById("adminQueueFilters");
  if (!list || !filtersEl) return;

  const all = Object.values(state.squads || {});
  const filters = [
    ["all", "All", all.length],
    ["Waiting", "Waiting", all.filter(s => s.status === "Waiting").length],
    ["OnDeck", "On Deck", all.filter(s => s.status === "OnDeck").length],
    ["Playing", "Playing", all.filter(s => s.status === "Playing").length],
    ["done", "Finished/Scored", all.filter(s => s.status === "Finished" || s.status === "Scored").length]
  ];
  filtersEl.innerHTML = filters.map(([key, label, n]) =>
    `<button class="admin-chip ${adminQueueFilter === key ? "active" : ""}" onclick="adminSetQueueFilter('${key}')">${label} (${n})</button>`
  ).join("");

  const query = (document.getElementById("adminQueueSearch")?.value || "").trim().toLowerCase();
  const waitingOrder = getAdminWaitingSorted().map(s => s.id);

  const rows = all
    .filter(s => {
      if (adminQueueFilter === "all") return true;
      if (adminQueueFilter === "done") return s.status === "Finished" || s.status === "Scored";
      return s.status === adminQueueFilter;
    })
    .filter(s => adminMatches(s, query))
    .sort((a, b) => {
      const d = (ADMIN_STATUS_ORDER[a.status] ?? 9) - (ADMIN_STATUS_ORDER[b.status] ?? 9);
      return d !== 0 ? d : (a.createdAt || 0) - (b.createdAt || 0);
    });

  if (!rows.length) {
    list.innerHTML = `<div style="text-align:center;color:var(--text-muted);padding:20px;">No squads match.</div>`;
    return;
  }

  list.innerHTML = rows.map(s => {
    const pos = waitingOrder.indexOf(s.id);
    const posLabel = pos >= 0 ? `<span class="admin-badge">#${pos + 1} in line</span>` : "";
    let actions = "";
    if (s.status === "Waiting" || s.status === "OnDeck") {
      actions = `
        <button class="btn btn-ghost btn-xs" onclick="adminMoveInQueue('${s.id}','front')" title="Send to front">⏫</button>
        <button class="btn btn-ghost btn-xs" onclick="adminMoveInQueue('${s.id}','up')" title="Move up">⬆</button>
        <button class="btn btn-ghost btn-xs" onclick="adminMoveInQueue('${s.id}','down')" title="Move down">⬇</button>
        <button class="btn btn-ghost btn-xs" onclick="adminMoveInQueue('${s.id}','back')" title="Send to back">⏬</button>
        <button class="btn btn-outline btn-xs" onclick="toggleOnDeckState('${s.id}')">${s.status === "OnDeck" ? "↩ Waiting" : "⏳ On Deck"}</button>
        <button class="btn btn-primary btn-xs" onclick="assignSquadToLane('${s.id}','Lane A')">📳 Lane A</button>
        <button class="btn btn-primary btn-xs" onclick="assignSquadToLane('${s.id}','Lane B')">📳 Lane B</button>`;
    } else if (s.status === "Playing") {
      const other = s.lane === "Lane A" ? "Lane B" : "Lane A";
      actions = `
        <button class="btn btn-green btn-xs" onclick="finishLaneSquad('${s.id}','${s.lane}')">✅ Finish</button>
        <button class="btn btn-outline btn-xs" onclick="swapOrMoveActiveLane('${s.id}','${other}')">⇄ Move to ${other.slice(-1)}</button>
        <button class="btn btn-ghost btn-xs" onclick="returnLaneSquadToQueue('${s.id}')">↩ Back to Queue</button>`;
    } else {
      actions = `<button class="btn btn-outline btn-xs" onclick="adminRequeue('${s.id}')">↩ Re-queue (back of line)</button>`;
    }
    actions += `
      <button class="btn btn-ghost btn-xs" onclick="adminOpenEdit('${s.id}')" title="Edit">✏️</button>
      <button class="btn btn-ghost btn-xs" onclick="adminDeleteSquad('${s.id}')" title="Delete">✕</button>`;

    return `
      <div class="queue-item ${s.status === "OnDeck" ? "on-deck" : ""}">
        <div>
          <div style="font-weight:800;color:var(--ieee-blue-dark);">
            ${escapeHtml(s.id)} · ${escapeHtml(s.name)}
            <span class="admin-badge">${escapeHtml(s.size || "Trio")}</span>
            ${adminBadge(s)} ${posLabel}
          </div>
          <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:3px;">
            Capt. ${escapeHtml(s.captain || "")} · ${escapeHtml(s.phone || "")}${s.members ? " · Team: " + escapeHtml(s.members) : ""}${s.total ? " · " + s.total + " pts" : ""}
          </div>
        </div>
        <div class="admin-actions">${actions}</div>
      </div>`;
  }).join("");
}

function adminSetQueueFilter(key) {
  adminQueueFilter = key;
  renderAdminQueue();
}

async function adminMoveInQueue(id, dir) {
  const list = getAdminWaitingSorted();
  const i = list.findIndex(s => s.id === id);
  if (i < 0) return;
  const me = list[i];

  if (dir === "front") {
    if (i === 0) return;
    await adminPatchSquad(id, { createdAt: (list[0].createdAt || 0) - 1 });
    return;
  }
  if (dir === "back") {
    if (i === list.length - 1) return;
    await adminPatchSquad(id, { createdAt: (list[list.length - 1].createdAt || 0) + 1 });
    return;
  }

  const j = dir === "up" ? i - 1 : i + 1;
  if (j < 0 || j >= list.length) return;
  const other = list[j];
  const a = me.createdAt || 0;
  const b = other.createdAt || 0;
  if (a === b) {
    await adminPatchSquad(id, { createdAt: dir === "up" ? a - 1 : a + 1 });
  } else {
    await adminPatchSquad(id, { createdAt: b });
    await adminPatchSquad(other.id, { createdAt: a });
  }
}

async function adminCallNext() {
  const squads = Object.values(state.squads || {});
  const busy = lane => squads.some(s => s.status === "Playing" && s.lane === lane);
  const lane = !busy("Lane A") ? "Lane A" : (!busy("Lane B") ? "Lane B" : "");
  if (!lane) {
    showToast("Both lanes are busy — finish a lane first.");
    return;
  }
  const waiting = getAdminWaitingSorted();
  const next = waiting.find(s => s.status === "OnDeck") || waiting[0];
  if (!next) {
    showToast("The queue is empty.");
    return;
  }
  await assignSquadToLane(next.id, lane);
}

async function adminRequeue(id) {
  const sq = state.squads[id];
  if (!sq) return;
  await adminPatchSquad(id, { status: "Waiting", lane: "", createdAt: Date.now() });
  showToast(`↩ ${sq.name} re-queued at the back of the line.`);
}

async function adminDeleteSquad(id) {
  const sq = state.squads[id];
  if (!sq) return;
  if (!confirm(`Delete ${sq.id} (${sq.name}) permanently? This also removes their ticket and scores.`)) return;
  delete state.squads[id];
  if (adminEditingId === id) adminCancelEdit();
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("squads/" + id).remove();
  }
  showToast(`🗑️ Deleted ${sq.name}.`);
}

function renderAdminArena() {
  const el = document.getElementById("adminLaneCards");
  if (!el) return;
  const squads = Object.values(state.squads || {});
  el.innerHTML = ["Lane A", "Lane B"].map(lane => {
    const s = squads.find(x => x.status === "Playing" && x.lane === lane);
    if (!s) {
      return `<div class="admin-lane-card"><div style="font-weight:800;">${lane}</div><div style="color:var(--text-muted);margin:6px 0;">Empty</div></div>`;
    }
    const other = lane === "Lane A" ? "Lane B" : "Lane A";
    return `
      <div class="admin-lane-card">
        <div style="font-weight:800;">${lane}</div>
        <div style="font-weight:800;color:var(--ieee-blue-dark);margin:6px 0 2px;">${escapeHtml(s.id)} · ${escapeHtml(s.name)}</div>
        <div style="font-size:0.8rem;color:var(--text-secondary);margin-bottom:8px;">Capt. ${escapeHtml(s.captain || "")} · ${escapeHtml(s.phone || "")}</div>
        <div class="admin-actions">
          <button class="btn btn-green btn-xs" onclick="finishLaneSquad('${s.id}','${lane}')">✅ Finish</button>
          <button class="btn btn-outline btn-xs" onclick="swapOrMoveActiveLane('${s.id}','${other}')">⇄ Move</button>
          <button class="btn btn-ghost btn-xs" onclick="returnLaneSquadToQueue('${s.id}')">↩ Queue</button>
        </div>
      </div>`;
  }).join("");
}

function renderAdminSquads() {
  const list = document.getElementById("adminSquadList");
  if (!list) return;
  const query = (document.getElementById("adminSquadSearch")?.value || "").trim().toLowerCase();
  const rows = Object.values(state.squads || {})
    .filter(s => adminMatches(s, query))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  if (!rows.length) {
    list.innerHTML = `<div style="text-align:center;color:var(--text-muted);padding:20px;">No squads yet.</div>`;
    return;
  }
  list.innerHTML = rows.map(s => `
    <div class="queue-item">
      <div>
        <div style="font-weight:800;color:var(--ieee-blue-dark);">
          ${escapeHtml(s.id)} · ${escapeHtml(s.name)}
          <span class="admin-badge">${escapeHtml(s.size || "Trio")}</span> ${adminBadge(s)}${s.source === "sheet" ? ' <span class="admin-badge">📥 sheet</span>' : ""} ${slotBadgeHtml(s)}
        </div>
        <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:3px;">
          Capt. ${escapeHtml(s.captain || "")} (${escapeHtml(s.captainId || "no ID")}) · ${escapeHtml(s.phone || "")}${s.members ? " · Team: " + escapeHtml(s.members) : ""}
        </div>
        <div style="font-size:0.78rem;color:var(--text-muted);margin-top:2px;">
          Z1 ${s.z1 || 0} · Z2 ${s.z2 || 0} · Z3 ${s.z3 || 0} · Bonus ${s.bonus || 0} · Total ${s.total || 0}
        </div>
      </div>
      <div class="admin-actions">
        <button class="btn btn-outline btn-xs" onclick="adminOpenEdit('${s.id}')">✏️ Edit</button>
        <button class="btn btn-ghost btn-xs" onclick="adminResetSquadScore('${s.id}')">↺ Score</button>
        <button class="btn btn-ghost btn-xs" onclick="adminDeleteSquad('${s.id}')">✕</button>
      </div>
    </div>`).join("");
}

function adminOpenEdit(id) {
  const s = state.squads[id];
  if (!s) return;
  adminEditingId = id;
  const set = (k, v) => { document.getElementById(k).value = v || ""; };
  set("adminEdName", s.name);
  set("adminEdSize", s.size || "Trio");
  set("adminEdCaptain", s.captain);
  set("adminEdCaptainId", s.captainId);
  set("adminEdPhone", s.phone);
  set("adminEdP2Name", s.teammate2 && s.teammate2.name);
  set("adminEdP2Phone", s.teammate2 && s.teammate2.phone);
  set("adminEdP3Name", s.teammate3 && s.teammate3.name);
  set("adminEdP3Phone", s.teammate3 && s.teammate3.phone);
  set("adminEdStatus", s.status || "Waiting");
  set("adminEdLane", s.lane);
  document.getElementById("adminEditTitle").textContent = `✏️ Edit ${s.id}`;
  document.getElementById("adminEditCard").style.display = "block";
  setAdminTab("squads");
  document.getElementById("adminEditCard").scrollIntoView({ behavior: "smooth", block: "start" });
}

function adminCancelEdit() {
  adminEditingId = "";
  const card = document.getElementById("adminEditCard");
  if (card) card.style.display = "none";
}

async function adminSaveEdit() {
  const id = adminEditingId;
  const s = state.squads[id];
  if (!s) { adminCancelEdit(); return; }
  const v = k => document.getElementById(k).value.trim();

  const name = v("adminEdName");
  const captain = v("adminEdCaptain");
  const phone = v("adminEdPhone");
  if (!name || !captain || !phone) {
    showToast("Squad name, captain and phone are required.");
    return;
  }

  const size = document.getElementById("adminEdSize").value;
  const status = document.getElementById("adminEdStatus").value;
  const lane = document.getElementById("adminEdLane").value;

  if (status === "Playing") {
    if (!lane) { showToast("Pick a lane for a Playing squad."); return; }
    const clash = Object.values(state.squads).find(x => x.id !== id && x.status === "Playing" && x.lane === lane);
    if (clash) { showToast(`${lane} is already used by ${clash.name}.`); return; }
  }

  const p2 = size === "Solo" ? { name: "", phone: "" } : { name: v("adminEdP2Name"), phone: v("adminEdP2Phone") };
  const p3 = size === "Trio" ? { name: v("adminEdP3Name"), phone: v("adminEdP3Phone") } : { name: "", phone: "" };
  if (size === "Duo" && !p2.name) {
    showToast("A Duo needs Player 2's name.");
    return;
  }

  const patch = {
    name,
    captain,
    captainId: v("adminEdCaptainId"),
    phone,
    size,
    teammate2: p2,
    teammate3: p3,
    members: [p2.name, p3.name].filter(Boolean).join(", "),
    status,
    lane: status === "Playing" ? lane : ""
  };
  if (status === "Playing") patch.lastLane = lane;

  await adminPatchSquad(id, patch);
  adminCancelEdit();
  const pr = await autoPairAfterRosterChange(state.squads[id]);
  if (pr.paired) {
    saveLocalState();
    refreshAllViews();
    showToast(`💾 Saved ${name} and auto-paired into Trio ${pr.ticketId}.`);
    return;
  }
  showToast(`💾 Saved ${name}.`);
}

async function adminResetSquadScore(id) {
  const s = state.squads[id];
  if (!s) return;
  if (!confirm(`Reset all scores for ${s.name} to 0?`)) return;
  await adminPatchSquad(id, {
    z1: 0, z2: 0, z3: 0, bonus: 0, total: 0, rawInputs: {},
    status: s.status === "Scored" ? "Finished" : s.status
  });
  showToast(`↺ Reset scores for ${s.name}.`);
}

/* ---- Data & Backend tools ---- */
async function adminResetScores() {
  if (!confirm("Reset ALL squad scores to 0? Squads stay registered.")) return;
  for (const s of Object.values(state.squads || {})) {
    await adminPatchSquad(s.id, {
      z1: 0, z2: 0, z3: 0, bonus: 0, total: 0, rawInputs: {},
      status: s.status === "Scored" ? "Finished" : s.status
    });
  }
  showToast("↺ All scores reset.");
}

async function adminClearFinished() {
  const doomed = Object.values(state.squads || {}).filter(s => s.status === "Finished" || s.status === "Scored");
  if (!doomed.length) { showToast("No finished or scored squads to delete."); return; }
  if (!confirm(`Delete ${doomed.length} finished/scored squad(s)? Their scores leave the leaderboard. Export a backup first if unsure.`)) return;
  for (const s of doomed) {
    delete state.squads[s.id];
    if (db) await db.ref("squads/" + s.id).remove();
  }
  adminCancelEdit();
  saveLocalState();
  refreshAllViews();
  showToast(`🧹 Deleted ${doomed.length} squad(s).`);
}


function adminImportBackup(input) {
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const data = JSON.parse(reader.result);
      if (!data || typeof data !== "object" || !data.squads || typeof data.squads !== "object" || Array.isArray(data.squads)) {
        throw new Error("Not a Winter Showdown backup file");
      }
      const incoming = data.squads;
      const bad = Object.values(incoming).find((s) => !s || !s.id || !s.name || !s.captain || !s.status);
      if (bad) throw new Error("Backup has a squad missing id / name / captain / status");
      if (!confirm(`Import ${Object.keys(incoming).length} squad(s) and REPLACE all current data for everyone?`)) return;

      state.squads = incoming;
      if (data.eventInfo) state.eventInfo = { ...DEFAULT_EVENT_INFO, ...data.eventInfo };
      if (data.timer) state.timer = { ...state.timer, ...data.timer };
      if (data.zone1) state.zone1 = { ...state.zone1, ...data.zone1 };
      if (data.playoff) state.playoff = data.playoff;
      saveLocalState();

      if (db) {
        await db.ref("squads").set(incoming);
        if (data.eventInfo) await db.ref("eventInfo").set(state.eventInfo);
        if (data.timer) await db.ref("timer").set(state.timer);
        if (data.zone1) await db.ref("zone1").set(state.zone1);
        if (data.playoff) await db.ref("playoff").set(data.playoff);
      }
      adminCancelEdit();
      renderWelcomeContent();
      refreshAllViews();
      showToast("✅ Backup imported.");
    } catch (e) {
      showToast("❌ Import failed: " + e.message);
    }
  };
  reader.readAsText(file);
}


async function saveAdminFirebaseConfig() {
  const raw = ($("adminFirebaseJson")?.value || "").trim();
  try {
    const normalized = raw
      .replace(/window\.[a-zA-Z0-9_]+\s*=\s*/gi, "")
      .replace(/export\s+const\s+[a-zA-Z0-9_]+\s*=\s*/i, "")
      .replace(/const\s+[a-zA-Z0-9_]+\s*=\s*/i, "")
      .replace(/;$/, "")
      .replace(/([{,]\s*)([a-zA-Z0-9_]+)\s*:/g, '$1"$2":');
    const parsed = JSON.parse(normalized);
    if (!parsed.apiKey || !parsed.databaseURL) {
      throw new Error("Missing apiKey or databaseURL");
    }
    localStorage.setItem(FB_OVERRIDE_KEY, JSON.stringify(parsed));
    await initFirebaseConnection();
    showToast("✅ Firebase connected live across devices!");
  } catch (e) {
    showToast("❌ Invalid config: " + e.message);
  }
}

async function clearAdminFirebaseConfig() {
  localStorage.removeItem(FB_OVERRIDE_KEY);
  setVal("adminFirebaseJson", "");
  await initFirebaseConnection();
  showToast("↺ Cleared browser Firebase override.");
}

async function loadDemoSquads() {
  const samples = [
    { name: "Volt Vikings", captain: "Omar Khaled", captainId: "64-10111", phone: "01011112222",
      teammate2: { name: "Nourhan Tarek", phone: "01011112223" }, teammate3: { name: "Youssef Adel", phone: "01011112224" } },
    { name: "Cache Money", captain: "Salma Hany", captainId: "64-10222", phone: "01033334444",
      teammate2: { name: "Karim Ashraf", phone: "01033334445" }, teammate3: { name: "Mariam Nabil", phone: "01033334446" } },
    { name: "Binary Blizzard", captain: "Ziad Mahmoud", captainId: "64-10333", phone: "01055556666",
      teammate2: { name: "Farida Sherif", phone: "01055556667" }, teammate3: { name: "Ali Mostafa", phone: "01055556668" } }
  ];
  let added = 0;
  try {
    for (const s of samples) {
      await createSquadRecord({
        ...s,
        size: "Trio",
        members: [s.teammate2.name, s.teammate3.name].join(", "),
        status: "Waiting", lane: "", lastLane: "", callNonce: 0,
        z1: 0, z2: 0, z3: 0, bonus: 0, total: 0, rawInputs: {}
      });
      added += 1;
    }
  } catch (err) {
    showToast("❌ " + ((err && err.message) || "Could not add sample squads"));
  }
  saveLocalState();
  refreshAllViews();
  if (added) showToast(`✅ Added ${added} sample Trio squads to the queue!`);
}

async function resetAllEventData() {
  const n = Object.keys(state.squads || {}).length;
  const typed = prompt(
    `This permanently deletes ALL ${n} squad(s) for everyone and resets the timer & buzzer.\nExport a backup first!\n\nType RESET to confirm:`
  );
  if (typed !== "RESET") {
    showToast("Cancelled — nothing was deleted.");
    return;
  }
  state.squads = {};
  state.sheetImports = {};
  sheetLocalImports = {};
  try {
    localStorage.removeItem("ws_sheet_imports");
  } catch {}
  state.timer = { durationSec: 120, remainingSec: 120, running: false, endTime: 0 };
  state.zone1.currentQIndex = 0;
  state.zone1.buzzer = { lockedSide: "", squadId: "", squadName: "", playerName: "", buzzedAtMs: 0 };
  adminCancelEdit();
  saveLocalState();
  refreshAllViews();
  if (db) {
    await db.ref("squads").remove();
    await db.ref("sheetImports").remove();
    await db.ref("timer").set(state.timer);
    await db.ref("zone1").update({
      currentQIndex: 0,
      buzzer: state.zone1.buzzer
    });
  }
  showToast("🧹 Event squads, timer & buzzer cleared.");
}

function exportEventBackup() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `ieee-guc-winter-showdown-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
}

function playChime(freq = 784, duration = 0.25) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === "suspended") {
      sharedAudioCtx.resume().catch(() => {});
    }
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, sharedAudioCtx.currentTime);
    osc.frequency.setValueAtTime(freq * 1.25, sharedAudioCtx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.22, sharedAudioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, sharedAudioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start();
    osc.stop(sharedAudioCtx.currentTime + duration);
  } catch {}
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(msg) {
  const t = $("toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

// Expose handlers globally for inline HTML onclick/oninput attributes

/* ==========================================================================
   ZONE 1 TRIVIA BANK: categories, random-unused, pictures, projector view
   ========================================================================== */
let z1CatFilter = ""; // per-device filter chosen by the referee
let z1ImgListenRun = -1;

function hashStr(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

let z1Memo = { src: null, edits: null, hidden: null, out: null };
function z1List() {
  const l = state.zone1.questions;
  const src = Array.isArray(l) && l.length ? l : DEFAULT_Z1_QUESTIONS;
  const edits = state.zone1.edits || {};
  const hidden = state.zone1.hidden || {};
  if (z1Memo.src === src && z1Memo.edits === edits && z1Memo.hidden === hidden && z1Memo.out) return z1Memo.out;
  const baked = window.TRIVIA_BAKED_EDITS || {};
  const out = src.map((it) => {
    const id = z1Qid(it);
    let e = edits[id];
    // An online edit that is already built into trivia-data.js is skipped, so the newer bank text shows.
    // A later edit made on the site (different text) still wins.
    if (e && typeof e === "object" && baked[id] && sameEdit(e, baked[id])) e = null;
    const o = e && typeof e === "object" ? { ...it, q: e.q || it.q, a: e.a != null ? e.a : it.a, cat: e.cat != null ? e.cat : it.cat, vis: e.vis != null ? e.vis : it.vis } : { ...it };
    o.hidden = !!hidden[id];
    return o;
  });
  z1Memo = { src, edits, hidden, out };
  return out;
}

function sameEdit(x, y) {
  const f = (o, k) => String((o && o[k]) || "");
  return ["q", "a", "cat", "vis"].every((k) => f(x, k) === f(y, k));
}

function z1Qid(item) {
  return item && item.id ? String(item.id) : "h" + hashStr(String((item && item.q) || ""));
}

function z1CurIdx() {
  const list = z1List();
  return Math.min(Math.max(0, state.zone1.currentQIndex || 0), list.length - 1);
}

function z1Categories() {
  const map = new Map();
  z1List().forEach((it) => {
    if (it.cat && !it.hidden) map.set(it.cat, (map.get(it.cat) || 0) + 1);
  });
  return [...map.entries()].map(([name, count]) => ({ name, count }));
}

function z1PicFor(item) {
  const over = state.zone1Images && state.zone1Images[z1Qid(item)];
  if (over === "-") return "";
  return over || (item && item.img) || "";
}

function ensureZ1ImagesListener() {
  if (!db || z1ImgListenRun === fbRunId) return;
  z1ImgListenRun = fbRunId;
  fbListen("zone1Images", (snap) => {
    state.zone1Images = snap.val() || {};
    renderZone1RefereePanel();
    renderZone1LiveStation();
    renderProjector();
  });
}

async function z1GoTo(idx, alsoResetBuzzer) {
  const list = z1List();
  const item = list[idx];
  state.zone1.currentQIndex = idx;
  // A new question shows on the TV straight away; the hint and the answer wait for the referee.
  state.zone1.revealed = true;
  state.zone1.answerShown = false;
  state.zone1.hintShown = false;
  state.zone1.used = state.zone1.used || {};
  state.zone1.wrongs = {};
  const patch = { currentQIndex: idx, revealed: true, answerShown: false, hintShown: false, wrongs: null };
  if (item) {
    const id = z1Qid(item);
    state.zone1.used[id] = true;
    patch["used/" + id] = true;
  }
  if (alsoResetBuzzer) {
    state.zone1.buzzer = { lockedSide: "", squadId: "", squadName: "", playerName: "", buzzedAtMs: 0 };
    patch.buzzer = state.zone1.buzzer;
  }
  saveLocalState();
  refreshAllViews();
  if (db) await db.ref("zone1").update(patch);
}

async function stepZ1Question(delta, alsoResetBuzzer = false) {
  const list = z1List();
  const total = list.length || 1;
  const cur = z1CurIdx();
  let next = -1;
  for (let k = 1; k <= total; k++) {
    const i = (((cur + delta * k) % total) + total) % total;
    if (!list[i].hidden && (!z1CatFilter || list[i].cat === z1CatFilter)) {
      next = i;
      break;
    }
  }
  if (next < 0) {
    showToast("No questions in that category.");
    return;
  }
  await z1GoTo(next, alsoResetBuzzer);
}

async function randomZ1Question() {
  const list = z1List();
  const used = state.zone1.used || {};
  const cur = z1CurIdx();
  const pool = [];
  list.forEach((it, i) => {
    if (i !== cur && !it.hidden && (!z1CatFilter || it.cat === z1CatFilter) && !used[z1Qid(it)]) pool.push(i);
  });
  if (!pool.length) {
    showToast(`All ${z1CatFilter || "questions"} have been used — tap “Reset used” to start over.`);
    return;
  }
  await z1GoTo(pool[Math.floor(Math.random() * pool.length)], true);
}

// After a scored answer: a random unused question; once every question is used, any random question.
async function nextRandomZ1Question() {
  const list = z1List();
  const used = state.zone1.used || {};
  const cur = z1CurIdx();
  const inScope = [];
  list.forEach((it, i) => {
    if (i !== cur && !it.hidden && (!z1CatFilter || it.cat === z1CatFilter)) inScope.push(i);
  });
  let pool = inScope.filter((i) => !used[z1Qid(list[i])]);
  if (!pool.length) pool = inScope;
  if (!pool.length) list.forEach((it, i) => { if (i !== cur && !it.hidden) pool.push(i); });
  if (!pool.length) return;
  await z1GoTo(pool[Math.floor(Math.random() * pool.length)], true);
}

async function resetZ1Used() {
  state.zone1.used = {};
  saveLocalState();
  refreshAllViews();
  if (db) await db.ref("zone1/used").remove();
  showToast("↺ Used-question history cleared.");
}

function setZ1CatIdx(i) {
  const cats = z1Categories();
  const name = i >= 0 && cats[i] ? cats[i].name : "";
  z1CatFilter = z1CatFilter === name ? "" : name;
  renderZone1RefereePanel();
}

function saveZ1ImagesLocal() {
  try {
    localStorage.setItem("ws_z1_images", JSON.stringify(state.zone1Images || {}));
  } catch {}
}

async function setZ1Image(id, value) {
  state.zone1Images = state.zone1Images || {};
  if (value === null) delete state.zone1Images[id];
  else state.zone1Images[id] = value;
  saveZ1ImagesLocal();
  renderZone1RefereePanel();
  renderZone1LiveStation();
  renderProjector();
  if (db) {
    if (value === null) await db.ref("zone1Images/" + id).remove();
    else await db.ref("zone1Images/" + id).set(value);
  }
}

function z1CurrentItem() {
  return z1List()[z1CurIdx()];
}

async function setZ1PicFromUrl() {
  const url = ($("refPicUrl")?.value || "").trim();
  if (!/^https?:\/\//i.test(url)) {
    showToast("⚠️ Paste a full image link starting with http(s)://");
    return;
  }
  await setZ1Image(z1Qid(z1CurrentItem()), url);
  setVal("refPicUrl", "");
  showToast("🖼️ Picture set for this question.");
}

async function clearZ1Pic() {
  const item = z1CurrentItem();
  const id = z1Qid(item);
  // A built-in picture (e.g. a flag) is hidden with "-"; an uploaded one is simply removed.
  await setZ1Image(id, item && item.img && !(state.zone1Images || {})[id] ? "-" : null);
  showToast("🗑 Picture removed for this question.");
}

function handleZ1PicFile(input) {
  const file = input && input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onerror = () => showToast("⚠️ Couldn't read that file.");
  reader.onload = () => {
    const img = new Image();
    img.onerror = () => showToast("⚠️ That doesn't look like an image.");
    img.onload = async () => {
      let max = 1100;
      let quality = 0.78;
      let out = "";
      for (let tries = 0; tries < 6; tries++) {
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.width * scale));
        c.height = Math.max(1, Math.round(img.height * scale));
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        out = c.toDataURL("image/jpeg", quality);
        if (out.length < 350000) break;
        max = Math.round(max * 0.78);
        quality = Math.max(0.5, quality - 0.08);
      }
      input.value = "";
      try {
        await setZ1Image(z1Qid(z1CurrentItem()), out);
        showToast("🖼️ Picture saved for this question.");
      } catch (err) {
        showToast("⚠️ Couldn't save the picture: " + ((err && err.message) || err));
      }
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

function renderZ1Extras() {
  const list = z1List();
  const idx = z1CurIdx();
  const item = list[idx] || {};

  const chips = $("refCatChips");
  if (chips) {
    const cats = z1Categories();
    chips.style.display = cats.length ? "flex" : "none";
    chips.innerHTML =
      `<button type="button" class="cat-chip ${z1CatFilter ? "" : "active"}" onclick="setZ1CatIdx(-1)">All <small>${list.length}</small></button>` +
      cats
        .map(
          (c, i) =>
            `<button type="button" class="cat-chip ${z1CatFilter === c.name ? "active" : ""}" onclick="setZ1CatIdx(${i})">${escapeHtml(c.name)} <small>${c.count}</small></button>`
        )
        .join("");
  }

  const used = state.zone1.used || {};
  const inScope = list.filter((it) => !z1CatFilter || it.cat === z1CatFilter);
  const usedCount = inScope.filter((it) => used[z1Qid(it)]).length;
  const info = $("refUsedInfo");
  if (info) {
    info.innerHTML = `${item.cat ? escapeHtml(item.cat) + " · " : ""}Used ${usedCount} / ${inScope.length}${
      z1CatFilter ? " in " + escapeHtml(z1CatFilter) : ""
    }<button type="button" onclick="resetZ1Used()">Reset used</button>`;
  }

  const pic = z1PicFor(item);
  [["refPic", 260], ["z1SkPic", 150]].forEach(([id]) => {
    const el = $(id);
    if (!el) return;
    if (pic) {
      if (el.getAttribute("src") !== pic) el.src = pic;
      el.style.display = "block";
    } else {
      el.removeAttribute("src");
      el.style.display = "none";
    }
  });
}

const TV_MODE = /[?&]tv\b/.test(location.search) || location.hash === "#tv";
let projLastBuzzAt = null;
let projLastBeep = null;

function openProjector() {
  ensureZ1ImagesListener();
  $("projectorOverlay")?.classList.add("open");
  renderProjector();
}

function closeProjector() {
  if (TV_MODE) return;
  $("projectorOverlay")?.classList.remove("open");
}

// TV page (open the site with ?tv): the question screen fills the TV and follows the referee live.
function initTvMode() {
  if (!TV_MODE) return;
  document.body.classList.add("tv-mode");
  openProjector();
  const unlock = () => {
    playChime(660, 0.08); // browsers only allow sound after one click on the page
    const el = document.documentElement;
    if (!document.fullscreenElement && el.requestFullscreen) el.requestFullscreen().catch(() => {});
    $("projTapHint")?.remove();
  };
  document.addEventListener("click", unlock, { once: true });
  document.addEventListener("keydown", unlock, { once: true });
}

function projLaneHtml(side) {
  const sq = Object.values(state.squads || {}).find((s) => s.status === "Playing" && s.lane === "Lane " + side);
  if (!sq) return `<div class="proj-lane-name">Lane ${side}</div><div class="proj-lane-pts">—</div>`;
  return `<div class="proj-lane-tag">Lane ${side}</div><div class="proj-lane-name">${escapeHtml(sq.name)}</div><div class="proj-lane-pts">${sq.z1 || 0} pts</div>`;
}

function renderProjector() {
  const ov = $("projectorOverlay");
  if (!ov || !ov.classList.contains("open")) return;
  ensureZ1ImagesListener();
  const list = z1List();
  const item = z1CurrentItem() || { q: "—", a: "" };
  const z = state.zone1;
  const started = z1RoundStarted();
  const shown = z.revealed !== false && started;
  const parts = z1SplitHint(item);
  setText("projCat", started ? item.cat || "Zone 1 · Trivia" : "Zone 1 · Trivia");
  setText("projQNum", started && list.length ? `Q ${z1CurIdx() + 1}` : "");
  ov.classList.toggle("waiting", !started);
  const qEl = $("projQuestion");
  const pEl = $("projPic");
  if (qEl) {
    qEl.textContent = shown ? parts.q : started ? "Get ready… · استعدوا…" : "⏳ Waiting for the round to start…\nفي انتظار بداية الجولة…";
    qEl.classList.toggle("proj-hidden", !shown);
  }
  const pic = shown ? z1PicFor(item) : "";
  if (pEl) {
    if (pic) {
      if (pEl.getAttribute("src") !== pic) pEl.src = pic;
      pEl.style.display = "block";
    } else {
      pEl.removeAttribute("src");
      pEl.style.display = "none";
    }
  }
  ov.classList.toggle("has-pic", !!pic);
  const hEl = $("projHint");
  if (hEl) {
    const on = shown && z.hintShown && parts.hint;
    hEl.textContent = on ? "💡 " + parts.hint : "";
    hEl.style.display = on ? "block" : "none";
  }
  const aEl = $("projAnswer");
  if (aEl) {
    const on = started && z.answerShown && item.a;
    aEl.textContent = on ? "✅ " + item.a : "";
    aEl.style.display = on ? "block" : "none";
  }
  const bz = z.buzzer || {};
  const bEl = $("projBuzz");
  if (bEl) {
    bEl.textContent = bz.lockedSide ? `🚨 ${buzzWhoLabel(bz)}` : "";
    bEl.classList.toggle("on", !!bz.lockedSide);
  }
  const la = $("projLaneA");
  const lb = $("projLaneB");
  if (la) {
    la.innerHTML = projLaneHtml("A");
    la.classList.toggle("buzzed", bz.lockedSide === "A");
  }
  if (lb) {
    lb.innerHTML = projLaneHtml("B");
    lb.classList.toggle("buzzed", bz.lockedSide === "B");
  }
  // Chime on the TV when a new buzz comes in (not for one that was already there when the page opened).
  const buzzAt = bz.lockedSide ? bz.buzzedAtMs || 0 : 0;
  if (projLastBuzzAt !== null && buzzAt && buzzAt !== projLastBuzzAt) playChime(bz.lockedSide === "A" ? 880 : 660, 0.4);
  projLastBuzzAt = buzzAt;
  tickProjector();
}

// A round has started once the central clock runs (or has run and is paused / at 0:00). Until then nothing is shown.
let z1WasStarted = null;
function z1RoundStarted() {
  const dur = state.timer.durationSec || 120;
  return !!state.timer.running || getRemainingSeconds() < dur;
}

// Runs 5x a second: the big central clock ring on the TV.
function tickProjector() {
  const ov = $("projectorOverlay");
  if (!ov || !ov.classList.contains("open")) return;
  const el = $("projQTimer");
  if (!el) return;
  const rem = getRemainingSeconds();
  const dur = state.timer.durationSec || 120;
  el.style.display = "flex";
  setText("projQTimerNum", rem === 0 && !state.timer.running && dur ? "0:00" : formatTime(rem).replace(/^0/, ""));
  el.style.setProperty("--pct", String(Math.max(0, Math.min(1, rem / dur))));
  el.classList.toggle("warn", rem <= 10 && rem > 0);
  el.classList.toggle("done", rem === 0);
  el.classList.toggle("paused", !state.timer.running && rem > 0);
}

/* ==========================================================================
   ZONE 2 REFEREE: one station, referee picks lane; stop = auto time + points
   ========================================================================== */
let z2Lane = (() => {
  try {
    return localStorage.getItem("ws_z2_lane") || "A";
  } catch {
    return "A";
  }
})();

function calcZ2({ sec, faults, done, first }) {
  // Zone 2: +2s penalty per fault, speed bonus + first-finish bonus
  const eff = (sec || 0) + (faults || 0) * 2;
  const speed = done && eff > 0 ? Math.max(0, Math.floor((120 - eff) / 2)) : 0;
  return (done ? 60 : 0) + speed + (first ? 15 : 0);
}

function z2LaneSquad(side) {
  return Object.values(state.squads || {}).find(
    (s) => s.status === "Playing" && s.lane === "Lane " + side
  );
}

function z2Elapsed() {
  const dur = state.timer.durationSec || 120;
  return Math.max(0, dur - getRemainingSeconds());
}

function setZ2Lane(l) {
  z2Lane = l === "B" || l === "AB" ? l : "A";
  try {
    localStorage.setItem("ws_z2_lane", z2Lane);
  } catch {}
  renderZone2Station();
}

async function z2Patch(sq, rawPatch, z2) {
  return zPatch(sq, rawPatch, typeof z2 === "number" ? "z2" : null, z2);
}

async function z2StopLane(side) {
  const sq = z2LaneSquad(side);
  if (!sq) {
    showToast(`No squad is playing in Lane ${side}.`);
    return;
  }
  const raw = sq.rawInputs || {};
  if (raw.z2StoppedAt) {
    showToast(`Lane ${side} is already stopped — use “Undo stop” to redo it.`);
    return;
  }
  const dur = state.timer.durationSec || 120;
  const rem = getRemainingSeconds();
  const elapsed = Math.max(0, dur - rem);
  if (!timerLive()) {
    showToast(timerGateMsg() || "⏳ Waiting for the 2:00 clock to start.");
    return;
  }
  if (elapsed <= 0) {
    showToast("⏱ The clock just started — try again in a second.");
    return;
  }
  const other = z2LaneSquad(side === "A" ? "B" : "A");
  const first = !!other && !(other.rawInputs && other.rawInputs.z2StoppedAt);
  const faults = raw.z2Faults || 0;
  const z2 = calcZ2({ sec: elapsed, faults, done: true, first });
  await z2Patch(
    sq,
    { z2Sec: elapsed, z2Done: true, z2First: first, z2Remaining: rem, z2StoppedAt: getNowMs() },
    z2
  );
  playChime(660, 0.3);
  showToast(`⏹ Lane ${side} stopped at ${formatTime(elapsed)} → Zone 2 = ${z2} pts`);
}

async function z2Faults(side, delta) {
  const sq = z2LaneSquad(side);
  if (!sq) {
    showToast(`No squad is playing in Lane ${side}.`);
    return;
  }
  const raw = sq.rawInputs || {};
  const faults = Math.max(0, (raw.z2Faults || 0) + delta);
  const stopped = !!raw.z2StoppedAt;
  await z2Patch(
    sq,
    { z2Faults: faults },
    stopped ? calcZ2({ sec: raw.z2Sec, faults, done: true, first: !!raw.z2First }) : undefined
  );
}

async function z2UndoStop(side) {
  const sq = z2LaneSquad(side);
  if (!sq || !(sq.rawInputs && sq.rawInputs.z2StoppedAt)) return;
  await z2Patch(
    sq,
    { z2Sec: 0, z2First: false, z2Done: false, z2StoppedAt: null, z2Remaining: null },
    0
  );
  showToast(`↩ Lane ${side} stop undone — clock is live for that lane again.`);
}

function renderZone2Station() {
  if (!$("station-zone2")) return;
  ["A", "B"].forEach((x) => {
    const panel = $("z2Panel_" + x);
    if (panel) panel.classList.toggle("hidden-lane", !(z2Lane === "AB" || z2Lane === x));
    const sq = z2LaneSquad(x);
    const raw = (sq && sq.rawInputs) || {};
    const stopped = !!raw.z2StoppedAt;
    const stateEl = $("z2State_" + x);
    const stopBtn = $("z2Stop_" + x);
    const res = $("z2Result_" + x);
    setText(
      "z2Squad_" + x,
      sq
        ? `${sq.id} · ${sq.name} — Zone 2 player: ${playerName(sq, zonePlayersOf(sq).z2)}${lineupOk(sq) ? "" : " (lineup not confirmed)"}`
        : `No squad is playing in Lane ${x}.`
    );
    setText("z2FaultCount_" + x, raw.z2Faults || 0);
    if (stateEl) {
      stateEl.textContent = !sq ? "No squad" : stopped ? "✅ Stopped" : "🔴 Running";
      stateEl.style.background = !sq ? "var(--bg-subtle)" : stopped ? "var(--xmas-green)" : "var(--xmas-red)";
      stateEl.style.color = !sq ? "var(--text-secondary)" : "#fff";
    }
    if (stopBtn) {
      stopBtn.disabled = !sq || stopped || !timerLive();
      stopBtn.classList.toggle("stopped", stopped);
      stopBtn.firstElementChild.textContent = stopped ? `✅ Lane ${x} stopped` : `⏹ STOP — Lane ${x} finished`;
    }
    const undo = $("z2Undo_" + x);
    if (undo) undo.disabled = !stopped;
    if (res) {
      if (stopped) {
        res.style.display = "block";
        const left = typeof raw.z2Remaining === "number" ? raw.z2Remaining : Math.max(0, (state.timer.durationSec || 120) - (raw.z2Sec || 0));
        res.innerHTML =
          `⏱ ${formatTime(raw.z2Sec || 0)} elapsed · ${formatTime(left)} left<br>` +
          `🎯 Zone 2 = <b>${sq.z2 || 0} pts</b>` +
          (raw.z2First ? " · 🥇 first to finish (+15)" : "") +
          ((raw.z2Faults || 0) ? ` · ${raw.z2Faults} fault(s)` : "");
      } else {
        res.style.display = "none";
      }
    }
  });
  updateZ2Live();
}

function updateZ2Live() {
  ["A", "B"].forEach((x) => {
    const sub = $("z2StopSub_" + x);
    if (!sub) return;
    const sq = z2LaneSquad(x);
    const stopped = !!(sq && sq.rawInputs && sq.rawInputs.z2StoppedAt);
    sub.textContent = stopped
      ? "Use “Undo stop” below if that was a mistake"
      : sq && !timerLive()
      ? timerGateMsg()
      : sq
      ? `Stops the clock for this squad at ${formatTime(z2Elapsed())} elapsed`
      : "Waiting for a squad in this lane";
  });
}

/* ==========================================================================
   ROSTER, WHO-AM-I, QUEUE LINEUP CONFIRMATION, ZONE 1 TEAM CONFIRMATION, GATES
   ========================================================================== */
const MY_PLAYER_KEY = "ws_my_player";
let timerWasLive = null;

function timerLive() {
  return !!state.timer.running && getRemainingSeconds() > 0;
}

function timerGateMsg() {
  if (state.timer.running && getRemainingSeconds() > 0) return "";
  const full = state.timer.durationSec || 120;
  if (!state.timer.running && getRemainingSeconds() <= 0) return "⏱ Time's up — this zone is closed.";
  if (!state.timer.running && getRemainingSeconds() < full) return "⏸ The clock is paused.";
  return "⏳ Waiting for the 2:00 clock to start.";
}

function rosterOf(sq) {
  if (!sq) return [];
  const list = [
    { key: "p1", name: String(sq.captain || "").trim() },
    { key: "p2", name: String((sq.teammate2 && sq.teammate2.name) || "").trim() },
    { key: "p3", name: String((sq.teammate3 && sq.teammate3.name) || "").trim() }
  ];
  return list.filter((p) => p.name);
}

function playerName(sq, key) {
  const p = rosterOf(sq).find((x) => x.key === key);
  return p ? p.name : "—";
}

function getMyPlayerName() {
  try {
    return localStorage.getItem(MY_PLAYER_KEY) || "";
  } catch {
    return "";
  }
}

function myPlayerKey(sq) {
  const roster = rosterOf(sq);
  if (!roster.length) return "";
  if (roster.length === 1) return roster[0].key; // solo
  const saved = getMyPlayerName().trim().toLowerCase();
  const hit = roster.find((p) => p.name.toLowerCase() === saved);
  return hit ? hit.key : "";
}

function setMyPlayerName(name) {
  try {
    localStorage.setItem(MY_PLAYER_KEY, name || "");
  } catch {}
}

function chooseMyPlayer(i) {
  const sq = mySquadId ? state.squads[mySquadId] : null;
  const p = rosterOf(sq)[i];
  if (!p) return;
  setMyPlayerName(p.name);
  refreshAllViews();
  showToast(`👤 You are ${p.name}.`);
}

function changeMyPlayer() {
  setMyPlayerName("");
  refreshAllViews();
}

function defaultZonePlayers(sq) {
  const r = rosterOf(sq).map((p) => p.key);
  const d = { z1: r[0] || "p1", z2: r[1] || r[0] || "p1", z3: r[2] || r[1] || r[0] || "p1" };
  const pr = (sq && sq.zonePrefs) || {};
  ["z1", "z2", "z3"].forEach((k) => {
    if (r.includes(pr[k])) d[k] = pr[k];
  });
  return d;
}

function zonePlayersOf(sq) {
  const d = defaultZonePlayers(sq);
  const zp = (sq && sq.zonePlayers) || {};
  const keys = rosterOf(sq).map((p) => p.key);
  const pick = (k, def) => (keys.includes(zp[k]) ? zp[k] : def);
  return { z1: pick("z1", d.z1), z2: pick("z2", d.z2), z3: pick("z3", d.z3) };
}

function lineupSig(sq) {
  const zp = zonePlayersOf(sq);
  return `${sq.callNonce || 0}|${zp.z1}|${zp.z2}|${zp.z3}`;
}

function lineupOk(sq) {
  return !!sq && !!sq.zonePlayers && sq.lineupConfirmed === lineupSig(sq);
}

function z1Confirmed(sq) {
  if (!sq || !lineupOk(sq)) return false;
  const side = sq.lane === "Lane B" ? "B" : "A";
  const c = state.zone1.confirm || {};
  return c[side] === sq.id + "#" + lineupSig(sq);
}

/* ---- Who may buzz (Zone 1 player only, after both confirmations, only while the clock runs) ---- */
function buzzAccess(sq) {
  if (!sq || sq.status !== "Playing" || !sq.lane) {
    return { ok: false, msg: "🔒 The buzzer is only for the squad playing in Lane A / Lane B." };
  }
  if (!lineupOk(sq)) return { ok: false, msg: "⏳ Waiting for the Queue Marshal to confirm your lineup." };
  if (!z1Confirmed(sq)) return { ok: false, msg: "⏳ Waiting for the Zone 1 referee to confirm the teams." };
  const key = myPlayerKey(sq);
  if (!key) return { ok: false, msg: "👆 Pick who you are on your ticket first." };
  const zp = zonePlayersOf(sq);
  if (key !== zp.z1) return { ok: false, msg: `🔒 The Zone 1 buzzer is for ${playerName(sq, zp.z1)}.` };
  if (!timerLive()) return { ok: false, msg: timerGateMsg() };
  return { ok: true, msg: "" };
}

/* ---- Ticket: who am I + zone assignments ---- */
function leaderboardRank(sq) {
  sq = qualView(sq);
  const all = Object.values(state.squads || {}).map(qualView);
  const better = all.filter((s) => (s.total || 0) > (sq.total || 0)).length;
  const tied = all.filter((s) => s.id !== sq.id && (s.total || 0) === (sq.total || 0)).length;
  return { rank: better + 1, of: all.length, tied: tied > 0 };
}

function renderTicketRank(sq) {
  const box = $("ticketRankBox");
  if (!box) return;
  if (!sq || ((sq.status !== "Finished" && sq.status !== "Scored") && !playoffFinalRanks()[sq.id])) {
    box.style.display = "none";
    return;
  }
  const r = leaderboardRank(sq);
  const pr = playoffFinalRanks()[sq.id];
  if (pr) {
    const pm = pr === 1 ? "🥇" : pr === 2 ? "🥈" : pr === 3 ? "🥉" : "🏅";
    box.style.display = "block";
    box.innerHTML = `<div class="rank-label">Top 4 Playoff — final rank</div>
    <div class="rank-num">${pm} #${pr}<small> of 4</small></div>
    <div class="rank-sub">Decided by the playoff matches.</div>`;
    return;
  }
  const medal = r.rank === 1 ? "🥇" : r.rank === 2 ? "🥈" : r.rank === 3 ? "🥉" : "🏁";
  box.style.display = "block";
  box.innerHTML = `<div class="rank-label">Your leaderboard position</div>
    <div class="rank-num">${medal} #${r.rank}<small> of ${r.of}</small></div>
    <div class="rank-sub">${sq.total || 0} pts${r.tied ? " · tied on points" : ""}${r.rank <= 4 ? " · ⭐ inside the Top 4 right now" : ""}${
      sq.status === "Finished" ? "<br>Final scores are still being confirmed — this updates live." : "<br>Updates live as other squads finish."
    }</div>`;
}

function renderTicketRoles(sq) {
  const box = $("ticketRolesBox");
  if (!box) return;
  const roster = rosterOf(sq);
  if (roster.length <= 1) {
    box.style.display = "none";
    return;
  }
  box.style.display = "block";
  const key = myPlayerKey(sq);
  const zp = zonePlayersOf(sq);
  const assigned = !!sq.zonePlayers;
  let html = "";
  if (!key) {
    html += `<div class="roles-title">👤 Who are you on this phone?</div><div class="roles-pick">${roster
      .map((p, i) => `<button type="button" class="btn btn-outline btn-sm" onclick="chooseMyPlayer(${i})">${escapeHtml(p.name)}</button>`)
      .join("")}</div>`;
  } else {
    const mine = ["z1", "z2", "z3"].filter((z) => zp[z] === key).map((z) => "Zone " + z.slice(1));
    html += `<div class="roles-title">👤 You are <b>${escapeHtml(playerName(sq, key))}</b> <button type="button" class="linkish" onclick="changeMyPlayer()">not you?</button></div>`;
    html += assigned
      ? `<div class="roles-line">${
          mine.length ? "🎯 You play: <b>" + mine.join(" + ") + "</b>" : "You're cheering from the sidelines this round."
        }</div>`
      : `<div class="roles-line">The Queue Marshal will assign who plays each zone.</div>`;
  }
  if (assigned) {
    html += `<div class="roles-grid">${["z1", "z2", "z3"]
      .map(
        (z) =>
          `<div class="${key && zp[z] === key ? "me" : ""}"><small>${z === "z1" ? "⚡ Zone 1" : z === "z2" ? "🎯 Zone 2" : "🔐 Zone 3"}</small><b>${escapeHtml(playerName(sq, zp[z]))}</b></div>`
      )
      .join("")}</div>`;
  }
  box.innerHTML = html;
}

/* ---- Call-up banner: shown once per call, "Got it" sticks ---- */
function ackStorageKey(sq) {
  return `ws_ack_${sq.id}_${sq.status}_${sq.callNonce || 0}`;
}
function isCallAcked(sq) {
  try {
    return localStorage.getItem(ackStorageKey(sq)) === "1";
  } catch {
    return false;
  }
}

/* ---- Queue Marshal: assign zone players + confirm lane lineup ---- */
function renderQueueLineups() {
  ["A", "B"].forEach((side) => {
    const el = $("qmLane" + side + "Lineup");
    if (!el) return;
    const sq = z2LaneSquad(side);
    if (!sq) {
      el.style.display = "none";
      el.innerHTML = "";
      el.dataset.sig = "";
      return;
    }
    const ok = lineupOk(sq);
    const sig = [sq.id, lineupSig(sq), ok, rosterOf(sq).map((p) => p.name).join(",")].join("§");
    el.style.display = "block";
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    const roster = rosterOf(sq);
    const zp = zonePlayersOf(sq);
    const opts = (cur) => roster.map((p) => `<option value="${p.key}" ${p.key === cur ? "selected" : ""}>${escapeHtml(p.name)}</option>`).join("");
    el.innerHTML = `<div class="lineup-box ${ok ? "ok" : ""}">
      <div class="lineup-title">Who plays which zone?</div>
      <div class="lineup-rows">
        <label>⚡ Zone 1 <select id="qmZ1_${side}" class="form-control">${opts(zp.z1)}</select></label>
        <label>🎯 Zone 2 <select id="qmZ2_${side}" class="form-control">${opts(zp.z2)}</select></label>
        <label>🔐 Zone 3 <select id="qmZ3_${side}" class="form-control">${opts(zp.z3)}</select></label>
      </div>
      <button type="button" class="btn ${ok ? "btn-outline" : "btn-green"} btn-sm" style="width:100%;" onclick="qmConfirmLineup('${side}')">${
        ok ? "✅ Lineup confirmed — tap to update" : `✅ Confirm: ${escapeHtml(sq.name)} is on Lane ${side}`
      }</button>
    </div>`;
  });
}

async function qmConfirmLineup(side) {
  const sq = z2LaneSquad(side);
  if (!sq) return;
  const zp = {
    z1: $("qmZ1_" + side)?.value || zonePlayersOf(sq).z1,
    z2: $("qmZ2_" + side)?.value || zonePlayersOf(sq).z2,
    z3: $("qmZ3_" + side)?.value || zonePlayersOf(sq).z3
  };
  sq.zonePlayers = zp;
  sq.lineupConfirmed = lineupSig(sq);
  saveLocalState();
  refreshAllViews();
  if (db) await db.ref("squads/" + sq.id).update({ zonePlayers: zp, lineupConfirmed: sq.lineupConfirmed });
  showToast(`✅ Lane ${side}: ${sq.name} confirmed (Z1 ${playerName(sq, zp.z1)}, Z2 ${playerName(sq, zp.z2)}, Z3 ${playerName(sq, zp.z3)}).`);
}

/* ---- Zone 1 referee: confirm the teams, which opens the buzzer ---- */
function renderZ1Lineup() {
  const box = $("refLineupBox");
  if (!box) return;
  const rows = ["A", "B"].map((side) => {
    const sq = z2LaneSquad(side);
    if (!sq) return `<div class="z1l-row"><b>Lane ${side}</b><span class="muted">No squad</span></div>`;
    const zp = zonePlayersOf(sq);
    const q = lineupOk(sq);
    const c = z1Confirmed(sq);
    return `<div class="z1l-row"><b>Lane ${side}</b><span>${escapeHtml(sq.id)} · ${escapeHtml(sq.name)}<br><small>⚡ Zone 1 player: <b>${escapeHtml(playerName(sq, zp.z1))}</b></small></span>
      <span class="z1l-badge ${c ? "ok" : q ? "wait" : "no"}">${c ? "🟢 Buzzer open" : q ? "Queue ✅ · needs your OK" : "⏳ Queue not confirmed"}</span></div>`;
  });
  box.innerHTML =
    `<div class="z1l-title">Teams in Zone 1 <small>(confirm these match the Queue Marshal's lineup)</small></div>${rows.join("")}
    <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
      <button type="button" class="btn btn-green btn-sm" style="flex:1;" onclick="confirmZ1Teams()">✅ Yes, these are the right teams — open the buzzer</button>
      <button type="button" class="btn btn-ghost btn-sm" onclick="lockZ1Teams()">🔒 Close buzzer</button>
    </div>`;
}

async function confirmZ1Teams() {
  const conf = {};
  const problems = [];
  ["A", "B"].forEach((side) => {
    const sq = z2LaneSquad(side);
    if (!sq) return;
    if (!lineupOk(sq)) problems.push(`Lane ${side} isn't confirmed by the Queue Marshal yet`);
    else conf[side] = sq.id + "#" + lineupSig(sq);
  });
  if (!Object.keys(conf).length) {
    showToast(problems.length ? "⚠️ " + problems.join(" · ") : "No squads are playing in Lane A / B.");
    return;
  }
  state.zone1.confirm = conf;
  saveLocalState();
  refreshAllViews();
  if (db) await db.ref("zone1/confirm").set(conf);
  showToast(
    problems.length
      ? `🟢 Buzzer open for ${Object.keys(conf).map((s) => "Lane " + s).join(" & ")} — ⚠️ ${problems.join(" · ")}`
      : "🟢 Teams confirmed — Zone 1 buzzer is open for the Zone 1 players."
  );
}

async function lockZ1Teams() {
  state.zone1.confirm = {};
  saveLocalState();
  refreshAllViews();
  if (db) await db.ref("zone1/confirm").remove();
  showToast("🔒 Zone 1 buzzer closed.");
}

/* ---- Timer live / paused transitions re-evaluate every gate ---- */
function onTimerLiveMaybeChanged() {
  const live = timerLive();
  if (live === timerWasLive) return;
  timerWasLive = live;
  renderMyTicket();
  renderZone2Station();
  z3Refresh();
}

/* ==========================================================================
   ZONE 3: CODE-LOCK PUZZLES — only for the Zone 3 player, only while the clock runs,
   scored automatically after every puzzle.
   ========================================================================== */
const Z3_TOTAL = 5;
// Locks 1-2 are the "full" Zone 3 score (2 × 45 = 90, in line with a good Zone 1 or Zone 2 run);
// locks 3-5 are bonuses (+10 each) for very fast players -> max 120 before the first-finish bonus.
const Z3_LOCK_PTS = [45, 45, 10, 10, 10];
const Z3_WRONG = 3; // per wrong guess
const Z3_ALL = (() => {
  const all = [];
  for (let a = 0; a < 10; a++)
    for (let b = 0; b < 10; b++)
      for (let c = 0; c < 10; c++) if (a !== b && b !== c && a !== c) all.push("" + a + b + c);
  return all;
})();
let z3 = { mode: "", squadId: "", puzzles: [], pr: { idx: 0, solved: 0, wrong: 0 }, deniedMsg: "", renderedIdx: -1, renderedLive: false, busy: false };
let z3Prev = "screen-welcome";

function calcZ3({ solved, wrong, first }) {
  const n = Math.max(0, Math.min(Z3_LOCK_PTS.length, solved || 0));
  const cracked = Z3_LOCK_PTS.slice(0, n).reduce((a, b) => a + b, 0);
  return Math.max(0, cracked - (wrong || 0) * Z3_WRONG + (first ? 15 : 0));
}

function z3Feedback(g, s) {
  let r = 0;
  let w = 0;
  for (let i = 0; i < 3; i++) {
    if (g[i] === s[i]) r++;
    else if (s.includes(g[i])) w++;
  }
  return [r, w];
}

function z3Rng(seed) {
  let a = 2166136261;
  for (let i = 0; i < seed.length; i++) a = Math.imul(a ^ seed.charCodeAt(i), 16777619);
  a >>>= 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function z3MakePuzzle(rnd) {
  const pick = () => Z3_ALL[Math.floor(rnd() * Z3_ALL.length)];
  for (let tries = 0; tries < 300; tries++) {
    const secret = pick();
    let cands = Z3_ALL;
    const clues = [];
    while (cands.length > 1 && clues.length < 6) {
      const g = pick();
      if (g === secret) continue;
      const f = z3Feedback(g, secret);
      const next = cands.filter((c) => {
        const x = z3Feedback(g, c);
        return x[0] === f[0] && x[1] === f[1];
      });
      if (next.length < cands.length) {
        clues.push({ g, r: f[0], w: f[1] });
        cands = next;
      }
    }
    if (cands.length === 1 && clues.length >= 4) return { secret, clues };
  }
  return { secret: "042", clues: [{ g: "682", r: 1, w: 0 }, { g: "614", r: 0, w: 1 }, { g: "206", r: 0, w: 2 }, { g: "738", r: 0, w: 0 }, { g: "780", r: 0, w: 1 }] };
}

function z3ClueText(c) {
  if (!c.r && !c.w) return "No digit is correct.";
  const p = [];
  if (c.r) p.push(c.r + (c.r > 1 ? " digits are" : " digit is") + " correct and in the right place");
  if (c.w) p.push(c.w + (c.w > 1 ? " digits are" : " digit is") + " correct but in the wrong place");
  return p.join(", and ") + ".";
}

function z3Denied(sq) {
  if (!sq || sq.status !== "Playing") return "Zone 3 opens when your squad is called to a lane.";
  if (!lineupOk(sq)) return "Waiting for the Queue Marshal to confirm your lineup.";
  const key = myPlayerKey(sq);
  if (!key) return "Pick who you are on your ticket first.";
  const zp = zonePlayersOf(sq);
  if (key !== zp.z3) return `Zone 3 is played by ${playerName(sq, zp.z3)} — hand the challenge to them.`;
  return "";
}

function z3Progress() {
  if (z3.mode === "squad") {
    const raw = (state.squads[z3.squadId] && state.squads[z3.squadId].rawInputs) || {};
    return { idx: raw.z3Idx || 0, solved: raw.z3Digits || 0, wrong: raw.z3Wrong || 0 };
  }
  return z3.pr;
}

function z3Gate() {
  if (z3.mode === "practice") return "";
  return timerGateMsg();
}

function openZone3(fromHub) {
  const cur = document.querySelector(".screen.active");
  z3Prev = fromHub === true ? "station-hub" : cur && cur.id !== "screen-zone3" ? cur.id : "screen-welcome";
  z3.renderedIdx = -1;
  if (fromHub === true) {
    z3.mode = "practice";
    z3.squadId = "";
    z3.puzzles = (() => {
      const rnd = z3Rng("practice:" + Math.random());
      return Array.from({ length: Z3_TOTAL }, () => z3MakePuzzle(rnd));
    })();
    z3.pr = { idx: 0, solved: 0, wrong: 0 };
  } else {
    const sq = mySquadId ? state.squads[mySquadId] : null;
    const why = z3Denied(sq);
    z3.squadId = sq ? sq.id : "";
    if (why) {
      z3.mode = "denied";
      z3.deniedMsg = why;
    } else {
      z3.mode = "squad";
      const rnd = z3Rng("z3:" + sq.id);
      z3.puzzles = Array.from({ length: Z3_TOTAL }, () => z3MakePuzzle(rnd));
    }
  }
  showScreen("screen-zone3");
  z3Render();
}

function closeZone3() {
  if (isAdminSession && z3Prev === "station-hub") openAdminHub();
  else showScreen(z3Prev && z3Prev !== "screen-zone3" ? z3Prev : "screen-welcome");
}

function z3Refresh() {
  const scr = $("screen-zone3");
  if (!scr || !scr.classList.contains("active")) return;
  if (z3.mode === "practice") {
    z3ApplyGate();
    return;
  }
  const sq = mySquadId ? state.squads[mySquadId] : null;
  const why = z3Denied(sq);
  const prevMode = z3.mode;
  if (why) {
    if (prevMode !== "denied" || z3.deniedMsg !== why) {
      z3.mode = "denied";
      z3.deniedMsg = why;
      z3Render();
    }
    return;
  }
  if (prevMode !== "squad") {
    z3.mode = "squad";
    z3.squadId = sq.id;
    const rnd = z3Rng("z3:" + sq.id);
    z3.puzzles = Array.from({ length: Z3_TOTAL }, () => z3MakePuzzle(rnd));
    z3Render();
    return;
  }
  if (z3Progress().idx !== z3.renderedIdx || !z3Gate() !== z3.renderedLive) z3Render();
  else z3ApplyGate();
}

function z3ApplyGate() {
  const msg = z3Gate();
  const gm = $("z3GateMsg");
  if (gm) {
    gm.textContent = msg;
    gm.style.display = msg ? "block" : "none";
  }
  ["z3d0", "z3d1", "z3d2", "z3Go", "z3Skip"].forEach((id) => {
    const el = $(id);
    if (el) el.disabled = !!msg;
  });
  const pt = $("z3PtsLive");
  if (pt) {
    const pr = z3Progress();
    pt.textContent = `${pr.solved}/${Z3_TOTAL} cracked · ${z3.mode === "squad" ? (state.squads[z3.squadId] || {}).z3 || 0 : calcZ3({ solved: pr.solved, wrong: pr.wrong, all: pr.solved >= Z3_TOTAL })} pts`;
  }
}

function z3Render() {
  const app = $("z3App");
  const note = $("z3ModeNote");
  if (!app) return;
  if (z3.mode === "denied") {
    if (note) {
      note.className = "z3-mode-note";
      note.textContent = "🔒 Zone 3 is locked for you right now";
    }
    app.innerHTML = `<div class="z3-gate-msg" style="display:block;">${escapeHtml(z3.deniedMsg)}</div>`;
    z3.renderedIdx = -1;
    return;
  }
  const sq = z3.mode === "squad" ? state.squads[z3.squadId] : null;
  if (note) {
    note.className = "z3-mode-note" + (z3.mode === "squad" ? " squad" : "");
    note.textContent =
      z3.mode === "squad"
        ? `✅ ${sq ? sq.name : "Your squad"} · every puzzle you crack scores automatically while the clock is running.`
        : "🧪 Practice mode (staff) — no scoring, no clock needed.";
  }
  const pr = z3Progress();
  z3.renderedIdx = pr.idx;
  if (pr.idx >= Z3_TOTAL) {
    const pts = z3.mode === "squad" ? (sq && sq.z3) || 0 : calcZ3({ solved: pr.solved, wrong: pr.wrong, all: pr.solved >= Z3_TOTAL });
    app.innerHTML = `<p class="z3-grade">${pr.solved >= Z3_TOTAL ? "🔓 5 / 5" : pr.solved + " / " + Z3_TOTAL}</p>
      <p class="z3-score">${pr.solved >= Z3_TOTAL ? "Maximum score — every lock cracked!" : "Zone 3 finished."} · <b>${pts} pts</b> · ${pr.wrong} wrong guess(es)</p>
      ${z3.mode === "practice" ? `<button type="button" class="btn btn-primary" style="width:100%;" onclick="openZone3(true)">Practice again</button>` : ""}`;
    return;
  }
  const lockedMsg = z3Gate();
  z3.renderedLive = !lockedMsg;
  if (lockedMsg) {
    // Nothing about the challenge is put on the page until the shared clock is running.
    app.innerHTML = `<div class="z3-bar"><span>Puzzle ${pr.idx + 1} of ${Z3_TOTAL}</span><span class="z3-timer" id="z3Tm">${formatTime(getRemainingSeconds())}</span></div>
    <div class="z3-pts" id="z3PtsLive"></div>
    <div id="z3GateMsg" class="z3-gate-msg" style="display:block;"></div>
    <div class="z3-sealed">🔐 The clues appear the moment the clock starts — the same instant for everyone.</div>`;
    z3ApplyGate();
    return;
  }
  const p = z3.puzzles[pr.idx];
  app.innerHTML = `<div class="z3-bar"><span>Puzzle ${pr.idx + 1} of ${Z3_TOTAL}</span><span class="z3-timer" id="z3Tm">${formatTime(getRemainingSeconds())}</span></div>
  <div class="z3-pts" id="z3PtsLive"></div>
  <ul class="z3-clues">${p.clues.map((c) => `<li><span class="z3-g">${c.g}</span><span class="z3-t">${z3ClueText(c)}</span></li>`).join("")}</ul>
  <div class="z3-dials">${[0, 1, 2].map((i) => `<input id="z3d${i}" inputmode="numeric" maxlength="1" autocomplete="off" aria-label="Digit ${i + 1}">`).join("")}</div>
  <div id="z3GateMsg" class="z3-gate-msg"></div>
  <p class="z3-msg" id="z3Msg"></p>
  <div class="z3-row"><button type="button" class="btn btn-ghost" id="z3Skip">Skip</button><button type="button" class="btn btn-primary" id="z3Go">Unlock</button></div>`;
  const ds = [0, 1, 2].map((i) => $("z3d" + i));
  ds.forEach((d, i) => {
    d.addEventListener("input", () => {
      d.value = d.value.replace(/\D/g, "").slice(0, 1);
      if (d.value && ds[i + 1]) ds[i + 1].focus();
    });
    d.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !d.value && ds[i - 1]) ds[i - 1].focus();
      if (e.key === "Enter") z3Check();
    });
  });
  $("z3Go").onclick = z3Check;
  $("z3Skip").onclick = () => z3Record({ skip: true });
  z3ApplyGate();
  if (!z3Gate()) ds[0].focus();
}

async function z3Record({ solved, wrong, skip }) {
  if (z3.busy) return;
  z3.busy = true;
  try {
    const pr = z3Progress();
    const next = {
      idx: pr.idx + (solved || skip ? 1 : 0),
      solved: pr.solved + (solved ? 1 : 0),
      wrong: pr.wrong + (wrong ? 1 : 0)
    };
    if (z3.mode === "squad") {
      const sq = state.squads[z3.squadId];
      if (!sq) return;
      const all = next.solved >= Z3_TOTAL;
      const pts = calcZ3({ solved: next.solved, wrong: next.wrong, all, first: !!(sq.rawInputs && sq.rawInputs.z3First) });
      await zPatch(sq, { z3Idx: next.idx, z3Digits: next.solved, z3Wrong: next.wrong, z3Unlocked: all }, "z3", pts);
      if (solved) showToast(all ? `🔓 All 5 cracked! Zone 3 = ${pts} pts` : `🔓 Cracked! Zone 3 = ${pts} pts`);
    } else {
      z3.pr = next;
    }
  } finally {
    z3.busy = false;
  }
  z3Render();
}

function z3Check() {
  if (z3.busy || z3Gate()) return;
  const code = [0, 1, 2].map((i) => $("z3d" + i)?.value || "").join("");
  const msg = $("z3Msg");
  if (!msg) return;
  if (code.length < 3) {
    msg.className = "z3-msg bad";
    msg.textContent = "Enter all three digits.";
    return;
  }
  const pr = z3Progress();
  const secret = z3.puzzles[pr.idx].secret;
  if (code === secret) {
    z3Record({ solved: true });
    return;
  }
  const [r, w] = z3Feedback(code, secret);
  msg.className = "z3-msg bad";
  msg.textContent = `${code}: ${r + w} of 3 digits correct (${r} in the right place, ${w} in the wrong place). −${Z3_WRONG} pts`;
  [0, 1, 2].forEach((i) => ($("z3d" + i).value = ""));
  $("z3d0").focus();
  z3Record({ wrong: true }).then(() => {
    // keep the hint visible after the re-render
    const m = $("z3Msg");
    if (m && z3.mode !== "denied") {
      m.className = "z3-msg bad";
      m.textContent = `${code}: ${r + w} of 3 digits correct (${r} in the right place, ${w} in the wrong place). −${Z3_WRONG} pts`;
    }
  });
}

function renderTicketZ3Panel() {
  const panel = $("ticketZ3Panel");
  if (!panel) return;
  const sq = mySquadId ? state.squads[mySquadId] : null;
  const show = !!sq && sq.status === "Playing";
  panel.style.display = show ? "block" : "none";
  if (show) {
    const zp = zonePlayersOf(sq);
    setText("ticketZ3Who", lineupOk(sq) ? `Zone 3 player: ${playerName(sq, zp.z3)}` : "Lineup not confirmed yet");
  }
}

/* One helper for every automatic score write (Zone 2 stop, Zone 3 puzzles). */
async function zPatch(sq, rawPatch, key, pts) {
  sq.rawInputs = { ...(sq.rawInputs || {}) };
  const upd = {};
  Object.keys(rawPatch).forEach((k) => {
    if (rawPatch[k] === null) delete sq.rawInputs[k];
    else sq.rawInputs[k] = rawPatch[k];
    upd["rawInputs/" + k] = rawPatch[k];
  });
  if (key && typeof pts === "number") {
    sq[key] = pts;
    upd[key] = pts;
    sq.total = (sq.z1 || 0) + (sq.z2 || 0) + (sq.z3 || 0) + (sq.bonus || 0);
    upd.total = sq.total;
  }
  saveLocalState();
  refreshAllViews();
  if (db) await db.ref("squads/" + sq.id).update(upd);
}

function showZ3Report(prefix, sq) {
  const el = $(prefix + "_Z3Report");
  if (!el) return;
  const raw = (sq && sq.rawInputs) || {};
  el.textContent =
    typeof raw.z3Idx === "number"
      ? `📲 Auto-scored from the Zone 3 player's phone: ${raw.z3Digits || 0}/${Z3_TOTAL} cracked · ${raw.z3Wrong || 0} wrong guess(es)`
      : "";
}


/* ==========================================================================
   PREFERRED SLOTS (from the sign-up sheet)
   ========================================================================== */
const EVENT_DATE = "2026-12-16";
const SLOT_ORDER = ["early", "mid", "late"];
let qmSlotFilter = "";
let qmSortBySlot = false;

function parseSlot(label) {
  const text = String(label || "").trim();
  if (!text) return { slotKey: "", slotLabel: "" };
  const m = /^([A-Za-z]+)/.exec(text);
  return { slotKey: m ? m[1].toLowerCase() : "other", slotLabel: text };
}

function slotRank(sq) {
  if (!sq || !sq.slotKey) return 99;
  const i = SLOT_ORDER.indexOf(sq.slotKey);
  return i < 0 ? 50 : i;
}

function slotWindow(sq) {
  const m = /(\d{1,2}):(\d{2})\s*([AP]M)\s*[–\-—to]+\s*(\d{1,2}):(\d{2})\s*([AP]M)/i.exec((sq && sq.slotLabel) || "");
  if (!m) return null;
  const toMin = (h, mi, ap) => ((Number(h) % 12) + (/p/i.test(ap) ? 12 : 0)) * 60 + Number(mi);
  return { start: toMin(m[1], m[2], m[3]), end: toMin(m[4], m[5], m[6]) };
}

function slotShort(sq) {
  if (!sq || !sq.slotLabel) return "";
  const m = /\(([^)]*)\)/.exec(sq.slotLabel);
  const name = sq.slotKey ? sq.slotKey.charAt(0).toUpperCase() + sq.slotKey.slice(1) : "";
  return m ? `${name} · ${m[1]}` : sq.slotLabel;
}

function slotCue(sq) {
  const w = slotWindow(sq);
  if (!w) return "";
  const now = new Date();
  const p = (n) => String(n).padStart(2, "0");
  if (`${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}` !== EVENT_DATE) return "";
  const mins = now.getHours() * 60 + now.getMinutes();
  if (mins < w.start - 15) return "";
  if (mins < w.start) return "⏰ starts soon";
  if (mins <= w.end) return "🟢 slot open now";
  return "⚠️ slot ended";
}

function slotBadgeHtml(sq) {
  if (!sq || !sq.slotLabel) return "";
  const cue = slotCue(sq);
  return `<span class="slot-badge ${cue.startsWith("🟢") ? "open" : cue.startsWith("⚠") ? "late" : ""}">🕒 ${escapeHtml(slotShort(sq))}${
    cue ? " · " + cue : ""
  }</span>`;
}

function renderTicketSlot(sq) {
  const box = $("ticketSlotBox");
  if (!box) return;
  if (!sq || !sq.slotLabel || (sq.status !== "Waiting" && sq.status !== "OnDeck")) {
    box.style.display = "none";
    return;
  }
  box.style.display = "block";
  box.innerHTML = `🕒 Your preferred slot: <b>${escapeHtml(slotShort(sq))}</b><br><small>Staff will try to call you up around this window — keep this page open for the call-up.</small>`;
}

function setQmSlotFilter(key) {
  qmSlotFilter = qmSlotFilter === key ? "" : key;
  renderQueueMarshalList();
}

function toggleQmSlotSort() {
  qmSortBySlot = !qmSortBySlot;
  renderQueueMarshalList();
}

function renderQmSlotChips(waiting) {
  const el = $("qmSlotChips");
  if (!el) return;
  const keys = [...new Set(waiting.map((s) => s.slotKey).filter(Boolean))].sort(
    (a, b) => (SLOT_ORDER.indexOf(a) < 0 ? 50 : SLOT_ORDER.indexOf(a)) - (SLOT_ORDER.indexOf(b) < 0 ? 50 : SLOT_ORDER.indexOf(b))
  );
  if (!keys.length) {
    el.style.display = "none";
    return;
  }
  el.style.display = "flex";
  el.innerHTML =
    keys
      .map((k) => {
        const sample = waiting.find((s) => s.slotKey === k);
        const n = waiting.filter((s) => s.slotKey === k).length;
        return `<button type="button" class="cat-chip ${qmSlotFilter === k ? "active" : ""}" onclick="setQmSlotFilter('${k}')">🕒 ${escapeHtml(slotShort(sample))} <small>${n}</small></button>`;
      })
      .join("") +
    `<button type="button" class="cat-chip ${qmSortBySlot ? "active" : ""}" onclick="toggleQmSlotSort()">↕ Sort by slot</button>`;
}

/* ==========================================================================
   GOOGLE SHEET SIGN-UPS -> SQUAD DATABASE (runs on Queue Marshal / Admin screens)
   ========================================================================== */
const SHEET_DEFAULT_ID = "1lCT3CnEGCxLqKeC8eljURWXadr3EJV2qW-8XFd7Uw7s";
const sheetDeviceId = "d" + Math.random().toString(36).slice(2, 9);
let sheetTimer = null;
let sheetBusy = false;
let sheetImportsListenRun = -1;
let sheetImportsLoaded = false;
let sheetLocalImports = (() => {
  try {
    return JSON.parse(localStorage.getItem("ws_sheet_imports") || "{}") || {};
  } catch {
    return {};
  }
})();
const sheetStatus = { last: 0, rows: 0, newCount: 0, error: "", skipped: [] };

function sheetCfg() {
  const c = window.SHEET_SYNC || {};
  let ov = {};
  try {
    ov = JSON.parse(localStorage.getItem("ws_sheet_cfg") || "{}") || {};
  } catch {}
  return { id: ov.id || c.id || SHEET_DEFAULT_ID, gid: ov.gid || c.gid || "", intervalSec: Math.max(10, c.intervalSec || 20) };
}

function sheetSyncEnabled() {
  try {
    return localStorage.getItem("ws_sheet_sync") === "on";
  } catch {
    return false;
  }
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(cur);
      cur = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cur);
      cur = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

async function fetchSheetCsv() {
  const { id, gid } = sheetCfg();
  const g = gid ? `&gid=${encodeURIComponent(gid)}` : "";
  const urls = [
    `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv${g}&headers=1&_=${Date.now()}`,
    `https://docs.google.com/spreadsheets/d/${id}/export?format=csv${g}&_=${Date.now()}`
  ];
  for (const u of urls) {
    try {
      const r = await withTimeout(fetch(u, { cache: "no-store" }), 12000, "Sheet");
      if (!r.ok) continue;
      const t = await r.text();
      if (t && !/^\s*<(!doctype|html)/i.test(t)) return t;
    } catch {}
  }
  throw new Error("Can't read the sheet — share it as “Anyone with the link: Viewer”.");
}

const sheetClean = (v, max = 120) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
const sheetDigits = (v) => String(v || "").replace(/\D/g, "").slice(-10);
const sheetId = (v) => String(v || "").toLowerCase().replace(/\s+/g, "");

function specialistKey(v) {
  const t = String(v || "").toLowerCase();
  if (t.includes("player 1") || t.includes("captain")) return "p1";
  if (t.includes("player 2")) return "p2";
  if (t.includes("player 3")) return "p3";
  return "";
}

function rowsToRegistrations(csvText) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) return [];
  const H = rows[0].map((h) => String(h).toLowerCase().replace(/\s+/g, " ").trim());
  const f = (pred) => H.findIndex(pred);
  const C = {
    ts: f((h) => h === "timestamp"),
    email: f((h) => h.startsWith("email")),
    type: f((h) => h.startsWith("how are you registering")),
    sqName: f((h) => h.startsWith("squad name")),
    capName: f((h) => h.startsWith("captain full name")),
    capId: f((h) => h.startsWith("captain guc")),
    capPhone: f((h) => h.startsWith("captain whatsapp")),
    capFac: f((h) => h.startsWith("captain faculty")),
    p2n: f((h) => h.startsWith("player 2 full")),
    p2i: f((h) => h.startsWith("player 2 guc")),
    p2p: f((h) => h.startsWith("player 2 whatsapp")),
    p3n: f((h) => h.startsWith("player 3 full")),
    p3i: f((h) => h.startsWith("player 3 guc")),
    p3p: f((h) => h.startsWith("player 3 whatsapp")),
    z1: f((h) => h.startsWith("zone 1 specialist")),
    z2: f((h) => h.startsWith("zone 2 specialist")),
    z3: f((h) => h.startsWith("zone 3 specialist")),
    slot: f((h) => h.startsWith("preferred qualifying window")),
    prefName: f((h) => h.startsWith("preferred squad name")),
    d1n: f((h) => h.startsWith("duo player 1 full")),
    d1i: f((h) => h.startsWith("duo player 1 guc")),
    d1p: f((h) => h.startsWith("duo player 1 whatsapp")),
    d1z: f((h) => h.startsWith("duo player 1 preferred zone")),
    d2n: f((h) => h.startsWith("duo player 2 full")),
    d2i: f((h) => h.startsWith("duo player 2 guc")),
    d2p: f((h) => h.startsWith("duo player 2 whatsapp")),
    d2z: f((h) => h.startsWith("duo player 2 preferred zone")),
    dSlot: f((h) => h.startsWith("duo preferred qualifying")),
    sn: f((h) => h.startsWith("solo player full")),
    si: f((h) => h.startsWith("solo player guc")),
    sp: f((h) => h.startsWith("solo player whatsapp")),
    sf: f((h) => h.startsWith("solo player faculty")),
    sz: f((h) => h.startsWith("which zone fits")),
    sSlot: f((h) => h.startsWith("solo preferred qualifying"))
  };
  const out = [];
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const g = (k, max) => (C[k] >= 0 ? sheetClean(row[C[k]], max) : "");
    const typeText = g("type", 200).toLowerCase();
    const kind = typeText.startsWith("trio") ? "Trio" : typeText.startsWith("duo") ? "Duo" : typeText.startsWith("solo") ? "Solo" : "";
    if (!kind) continue;
    const base = {
      status: "Waiting",
      lane: "",
      lastLane: "",
      callNonce: 0,
      z1: 0,
      z2: 0,
      z3: 0,
      bonus: 0,
      total: 0,
      rawInputs: {},
      source: "sheet",
      email: g("email"),
      sheetRegisteredAt: g("ts")
    };
    let draft;
    if (kind === "Trio") {
      const captain = g("capName");
      const p2 = g("p2n");
      const p3 = g("p3n");
      if (!captain) continue;
      const prefs = {};
      [["z1", "z1"], ["z2", "z2"], ["z3", "z3"]].forEach(([k, col]) => {
        const v = specialistKey(g(col));
        if (v) prefs[k] = v;
      });
      draft = {
        ...base,
        name: g("sqName") || `${captain}'s squad`,
        captain,
        captainId: g("capId", 40),
        phone: g("capPhone", 40),
        faculty: g("capFac"),
        size: "Trio",
        teammate2: { name: p2, phone: g("p2p", 40), id: g("p2i", 40) },
        teammate3: { name: p3, phone: g("p3p", 40), id: g("p3i", 40) },
        members: [p2, p3].filter(Boolean).join(", "),
        ...parseSlot(g("slot")),
        ...(Object.keys(prefs).length ? { zonePrefs: prefs } : {})
      };
    } else if (kind === "Duo") {
      const captain = g("d1n");
      const p2 = g("d2n");
      if (!captain) continue;
      draft = {
        ...base,
        name: g("prefName") || `${captain.split(" ")[0]} & ${(p2 || "partner").split(" ")[0]}`,
        captain,
        captainId: g("d1i", 40),
        phone: g("d1p", 40),
        size: "Duo",
        teammate2: { name: p2, phone: g("d2p", 40), id: g("d2i", 40) },
        teammate3: { name: "", phone: "" },
        members: p2,
        zoneNote: [g("d1z") && `${captain.split(" ")[0]}: ${g("d1z")}`, g("d2z") && `${(p2 || "P2").split(" ")[0]}: ${g("d2z")}`].filter(Boolean).join(" · "),
        ...parseSlot(g("dSlot"))
      };
    } else {
      const captain = g("sn");
      if (!captain) continue;
      draft = {
        ...base,
        name: `${captain} (Solo)`,
        captain,
        captainId: g("si", 40),
        phone: g("sp", 40),
        faculty: g("sf"),
        size: "Solo",
        teammate2: { name: "", phone: "" },
        teammate3: { name: "", phone: "" },
        members: "",
        zoneNote: g("sz"),
        ...parseSlot(g("sSlot"))
      };
    }
    draft.name = sheetClean(draft.name, 100) || draft.captain;
    const key = "r" + hashStr([g("ts"), g("email"), kind, draft.captain, draft.phone].join("|"));
    draft.sheetKey = key;
    out.push({ key, kind, draft });
  }
  return out;
}

function sheetFindDuplicate(draft) {
  const ids = new Set();
  const phones = new Set();
  [draft.captainId, draft.teammate2 && draft.teammate2.id, draft.teammate3 && draft.teammate3.id].forEach((v) => sheetId(v) && ids.add(sheetId(v)));
  [draft.phone, draft.teammate2 && draft.teammate2.phone, draft.teammate3 && draft.teammate3.phone].forEach((v) => sheetDigits(v).length >= 8 && phones.add(sheetDigits(v)));
  return Object.values(state.squads || {}).find((s) => {
    const sid = [s.captainId, s.teammate2 && s.teammate2.id, s.teammate3 && s.teammate3.id].map(sheetId).filter(Boolean);
    const sph = [s.phone, s.teammate2 && s.teammate2.phone, s.teammate3 && s.teammate3.phone].map(sheetDigits).filter((x) => x.length >= 8);
    return sid.some((x) => ids.has(x)) || sph.some((x) => phones.has(x));
  });
}

function ensureSheetImportsListener() {
  if (!db || sheetImportsListenRun === fbRunId) return;
  sheetImportsListenRun = fbRunId;
  sheetImportsLoaded = false;
  fbListen("sheetImports", (snap) => {
    state.sheetImports = snap.val() || {};
    sheetImportsLoaded = true;
    renderSheetSync();
  });
}

function sheetKnown(key) {
  return db ? (state.sheetImports || {})[key] : sheetLocalImports[key];
}

async function syncSheetNow(manual) {
  if (sheetBusy) return;
  if (db && !sheetImportsLoaded) {
    ensureSheetImportsListener();
    if (!manual) return;
  }
  sheetBusy = true;
  sheetStatus.error = "";
  renderSheetSync();
  let created = 0;
  try {
    const csv = await fetchSheetCsv();
    const regs = rowsToRegistrations(csv);
    sheetStatus.rows = regs.length;
    for (const reg of regs) {
      const known = sheetKnown(reg.key);
      if (known && !(known.state === "claimed" && getNowMs() - (known.at || 0) > 90000)) continue;

      if (db) {
        const claim = { state: "claimed", at: getNowMs(), by: sheetDeviceId };
        const res = await db.ref("sheetImports/" + reg.key).transaction((cur) =>
          !cur || (cur.state === "claimed" && getNowMs() - (cur.at || 0) > 90000) ? claim : undefined
        );
        if (!res.committed) continue;
      }
      const dup = sheetFindDuplicate(reg.draft);
      if (dup) {
        const rec = { state: "duplicate", of: dup.id, name: reg.draft.name, at: getNowMs() };
        sheetStatus.skipped.unshift(`${reg.draft.name} — already registered as ${dup.id} (${dup.name})`);
        if (db) await db.ref("sheetImports/" + reg.key).set(rec);
        else sheetLocalImports[reg.key] = rec;
        continue;
      }
      try {
        const sq = await createSquadRecord(reg.draft);
        const rec = { state: "done", squadId: sq.id, name: reg.draft.name, at: getNowMs() };
        if (db) await db.ref("sheetImports/" + reg.key).set(rec);
        else sheetLocalImports[reg.key] = rec;
        created++;
      } catch (err) {
        if (db) await db.ref("sheetImports/" + reg.key).remove().catch(() => {});
        throw err;
      }
    }
    if (!db) {
      try {
        localStorage.setItem("ws_sheet_imports", JSON.stringify(sheetLocalImports));
      } catch {}
    }
    sheetStatus.last = Date.now();
    sheetStatus.newCount += created;
    if (created > 0) {
      await autoPairWaitingSolosAndDuos();
      saveLocalState();
      refreshAllViews();
      showToast(`📥 ${created} new sign-up${created > 1 ? "s" : ""} added from the Google Sheet`);
    }
  } catch (err) {
    sheetStatus.error = (err && err.message) || String(err);
  } finally {
    sheetBusy = false;
    renderSheetSync();
  }
}

function startSheetSync() {
  if (sheetTimer || !sheetSyncEnabled()) return;
  ensureSheetImportsListener();
  syncSheetNow();
  sheetTimer = setInterval(() => syncSheetNow(), sheetCfg().intervalSec * 1000);
  renderSheetSync();
}

function stopSheetSync() {
  clearInterval(sheetTimer);
  sheetTimer = null;
  renderSheetSync();
}

function toggleSheetSync() {
  const on = sheetSyncEnabled();
  try {
    localStorage.setItem("ws_sheet_sync", on ? "off" : "on");
  } catch {}
  if (on) stopSheetSync();
  else startSheetSync();
  renderSheetSync();
}

async function forgetSheetImports() {
  if (!confirm("Forget which sheet rows were already imported?\nThe next import will add EVERY row from the sheet again (duplicates of squads already here are still skipped).")) return;
  sheetLocalImports = {};
  try {
    localStorage.removeItem("ws_sheet_imports");
  } catch {}
  state.sheetImports = {};
  sheetStatus.skipped = [];
  if (db) await db.ref("sheetImports").remove();
  renderSheetSync();
  showToast("↺ Import history cleared.");
}

function saveSheetUrl() {
  const v = ($("sheetUrlInput")?.value || "").trim();
  const m = /\/d\/([A-Za-z0-9_-]+)/.exec(v) || /^([A-Za-z0-9_-]{25,})$/.exec(v);
  if (!m) {
    showToast("⚠️ Paste the full Google Sheet link.");
    return;
  }
  const gid = (/[#&?]gid=(\d+)/.exec(v) || [])[1] || "";
  try {
    localStorage.setItem("ws_sheet_cfg", JSON.stringify({ id: m[1], gid }));
  } catch {}
  showToast("✅ Sheet link saved — syncing…");
  syncSheetNow(true);
}

function renderSheetSync() {
  const imports = db ? state.sheetImports || {} : sheetLocalImports;
  const done = Object.values(imports).filter((x) => x && x.state === "done").length;
  const dups = Object.values(imports).filter((x) => x && x.state === "duplicate").length;
  const on = sheetSyncEnabled();
  const t = sheetStatus.last ? new Date(sheetStatus.last).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—";
  const line = sheetStatus.error
    ? `⚠️ ${sheetStatus.error}`
    : !on
    ? "⏸ Auto-sync is OFF — nothing is imported until you press “Import from sheet”"
    : sheetBusy
    ? "🔄 Checking the sign-up sheet…"
    : `📥 Sheet sync live · last check ${t} · ${done} imported${dups ? " · " + dups + " duplicate(s) skipped" : ""}`;
  const badge = $("sheetSyncBadge");
  if (badge) {
    badge.textContent = line;
    badge.className = "sheet-badge" + (sheetStatus.error ? " err" : on ? " live" : "");
  }
  const panel = $("sheetSyncPanel");
  if (panel) {
    const cfg = sheetCfg();
    panel.innerHTML = `<div class="sheet-line ${sheetStatus.error ? "err" : ""}">${escapeHtml(line)}</div>
      <div class="admin-actions" style="margin:8px 0;">
        <button class="btn btn-primary btn-sm" onclick="syncSheetNow(true)">📥 Import from sheet</button>
        <button class="btn btn-outline btn-sm" onclick="toggleSheetSync()">${on ? "⏸ Turn auto-sync off" : "▶ Turn auto-sync on"}</button>
        <button class="btn btn-ghost btn-sm" onclick="forgetSheetImports()">↺ Forget imports</button>
        <a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="https://docs.google.com/spreadsheets/d/${encodeURIComponent(cfg.id)}/edit">Open sheet ↗</a>
      </div>
      <div style="display:flex;gap:8px;"><input id="sheetUrlInput" class="form-control" placeholder="Paste a different sheet link…" style="flex:1;padding:7px 10px;font-size:0.82rem;" /><button class="btn btn-outline btn-sm" onclick="saveSheetUrl()">Use</button></div>
      ${
        sheetStatus.skipped.length
          ? `<div class="sheet-skipped"><b>Skipped duplicates (this session):</b><br>${sheetStatus.skipped.slice(0, 8).map(escapeHtml).join("<br>")}</div>`
          : ""
      }`;
  }
}

/* ==========================================================================
   TRIVIA MANAGER (Admin → Trivia): review, edit, hide, add pictures
   ========================================================================== */
const TM_PAGE = 12;
let tm = { q: "", cat: "", show: "all", page: 0 };
let tmFiltered = [];

function z1ImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Couldn't read that file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("That doesn't look like an image."));
      img.onload = () => {
        let max = 1100;
        let quality = 0.78;
        let out = "";
        for (let tries = 0; tries < 6; tries++) {
          const scale = Math.min(1, max / Math.max(img.width, img.height));
          const c = document.createElement("canvas");
          c.width = Math.max(1, Math.round(img.width * scale));
          c.height = Math.max(1, Math.round(img.height * scale));
          const ctx = c.getContext("2d");
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.drawImage(img, 0, 0, c.width, c.height);
          out = c.toDataURL("image/jpeg", quality);
          if (out.length < 350000) break;
          max = Math.round(max * 0.78);
          quality = Math.max(0.5, quality - 0.08);
        }
        resolve(out);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function z1SaveImageFile(id, file) {
  try {
    const url = await z1ImageFromFile(file);
    await setZ1Image(id, url);
    showToast("🖼️ Picture saved.");
    return true;
  } catch (err) {
    showToast("⚠️ " + ((err && err.message) || err));
    return false;
  }
}

function tmFilterList() {
  const list = z1List();
  const q = tm.q.trim().toLowerCase();
  tmFiltered = [];
  list.forEach((it, idx) => {
    const id = z1Qid(it);
    if (tm.cat && it.cat !== tm.cat) return;
    if (q && !(String(it.q) + " " + String(it.a)).toLowerCase().includes(q)) return;
    const pic = z1PicFor(it);
    if (tm.show === "hidden" && !it.hidden) return;
    if (tm.show === "visible" && it.hidden) return;
    if (tm.show === "nopic" && pic) return;
    if (tm.show === "pic" && !pic) return;
    if (tm.show === "edited" && !((state.zone1.edits || {})[id] || (state.zone1Images || {})[id])) return;
    tmFiltered.push({ it, idx, id });
  });
}

function tmSet(key, val) {
  tm[key] = val;
  tm.page = 0;
  renderAdminTrivia();
}

function tmPage(d) {
  const pages = Math.max(1, Math.ceil(tmFiltered.length / TM_PAGE));
  tm.page = Math.min(pages - 1, Math.max(0, tm.page + d));
  renderAdminTrivia();
  $("adminPane-trivia")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderAdminTrivia() {
  const host = $("tmList");
  if (!host) return;
  ensureZ1ImagesListener();
  tmFilterList();
  const list = z1List();
  const cats = z1CategoriesAll();
  const hiddenCount = list.filter((x) => x.hidden).length;
  const picCount = list.filter((x) => z1PicFor(x)).length;
  setText("tmStats", `${list.length} questions · ${list.length - hiddenCount} in play · ${hiddenCount} hidden · ${picCount} with pictures · showing ${tmFiltered.length}`);
  const sel = $("tmCat");
  if (sel) {
    sel.innerHTML = `<option value="">All categories</option>` + cats.map((c) => `<option value="${escapeHtml(c)}" ${tm.cat === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("");
  }
  const sh = $("tmShow");
  if (sh) sh.value = tm.show;
  const pages = Math.max(1, Math.ceil(tmFiltered.length / TM_PAGE));
  tm.page = Math.min(tm.page, pages - 1);
  const slice = tmFiltered.slice(tm.page * TM_PAGE, tm.page * TM_PAGE + TM_PAGE);
  host.innerHTML = slice.length
    ? slice
        .map(({ it, idx, id }) => {
          const pic = z1PicFor(it);
          const edited = !!(state.zone1.edits || {})[id];
          return `<div class="tm-row ${it.hidden ? "is-hidden" : ""}" id="tmRow_${id}">
        <div class="tm-top">
          <span class="admin-badge">#${idx + 1}</span>
          <span class="tm-cat">${escapeHtml(it.cat || "No category")}</span>
          ${it.hidden ? '<span class="tm-flag">Hidden — won\'t be asked</span>' : ""}${edited ? '<span class="tm-flag ed">edited</span>' : ""}
        </div>
        <div class="tm-body">
          <div class="tm-text">
            <textarea id="tmQ_${id}" class="form-control" rows="3" dir="auto" onchange="tmSave('${id}')" placeholder="Question">${escapeHtml(it.q)}</textarea>
            <input id="tmA_${id}" class="form-control" dir="auto" onchange="tmSave('${id}')" placeholder="Answer" value="${escapeHtml(it.a)}" />
            <input id="tmC_${id}" class="form-control" list="tmCatList" onchange="tmSave('${id}')" placeholder="Category" value="${escapeHtml(it.cat || "")}" />
            <input id="tmV_${id}" class="form-control" dir="auto" onchange="tmSave('${id}')" placeholder="📱 Text to show on players' phones (letters, a word…) — optional" value="${escapeHtml(it.vis || "")}" />
          </div>
          <div class="tm-pic">
            <div class="tm-drop" tabindex="0" id="tmDrop_${id}" onclick="document.getElementById('tmF_${id}').click()"
                 ondragover="event.preventDefault();this.classList.add('over')" ondragleave="this.classList.remove('over')"
                 ondrop="tmDrop(event,'${id}')" onpaste="tmPaste(event,'${id}')">
              ${pic ? `<img src="${escapeHtml(pic)}" alt="" />` : `<div class="tm-drop-hint">📷<br>Click, drop or paste<br>a picture</div>`}
            </div>
            <input type="file" id="tmF_${id}" accept="image/*" style="display:none;" onchange="tmUpload('${id}', this)" />
            <div class="tm-url"><input id="tmU_${id}" class="form-control" placeholder="…or image link" /><button class="btn btn-outline btn-xs" onclick="tmSetUrl('${id}')">Set</button></div>
            ${pic ? `<button class="btn btn-ghost btn-xs" onclick="tmRemovePic('${id}')">🗑 Remove picture</button>` : ""}
          </div>
        </div>
        <div class="tm-actions">
          <button class="btn ${it.hidden ? "btn-green" : "btn-outline"} btn-xs" onclick="tmToggleHide('${id}')">${it.hidden ? "👁 Put back in play" : "🚫 Hide question"}</button>
          <button class="btn btn-outline btn-xs" onclick="tmUseNow('${id}')">▶ Ask this now</button>
          ${edited ? `<button class="btn btn-ghost btn-xs" onclick="tmResetEdit('${id}')">↺ Undo my edits</button>` : ""}
        </div>
      </div>`;
        })
        .join("") + `<datalist id="tmCatList">${cats.map((c) => `<option value="${escapeHtml(c)}">`).join("")}</datalist>`
    : `<div style="text-align:center;color:var(--text-muted);padding:24px;">No questions match these filters.</div>`;
  const pager = $("tmPager");
  if (pager) {
    pager.innerHTML = `<button class="btn btn-outline btn-sm" onclick="tmPage(-1)" ${tm.page === 0 ? "disabled" : ""}>← Prev</button>
      <span>Page ${tm.page + 1} / ${pages}</span>
      <button class="btn btn-outline btn-sm" onclick="tmPage(1)" ${tm.page >= pages - 1 ? "disabled" : ""}>Next →</button>`;
  }
}

function z1CategoriesAll() {
  return [...new Set(z1List().map((x) => x.cat).filter(Boolean))];
}

function tmBase(id) {
  const base = state.zone1.questionsCustom && Array.isArray(state.zone1.questions) && state.zone1.questions.length ? state.zone1.questions : DEFAULT_Z1_QUESTIONS;
  return base.find((x) => z1Qid(x) === id) || {};
}

async function tmSave(id) {
  const q = ($("tmQ_" + id)?.value || "").trim();
  const a = ($("tmA_" + id)?.value || "").trim();
  const cat = ($("tmC_" + id)?.value || "").trim();
  const vis = ($("tmV_" + id)?.value || "").trim();
  if (!q) {
    showToast("⚠️ A question can't be empty.");
    return;
  }
  const b = tmBase(id);
  state.zone1.edits = state.zone1.edits || {};
  const same = q === (b.q || "") && a === (b.a || "") && cat === (b.cat || "") && vis === (b.vis || "");
  if (same) {
    delete state.zone1.edits[id];
    if (db) await db.ref("zone1/edits/" + id).remove();
  } else {
    state.zone1.edits[id] = { q, a, cat, vis };
    if (db) await db.ref("zone1/edits/" + id).set({ q, a, cat, vis });
  }
  state.zone1.edits = { ...state.zone1.edits }; // new reference refreshes the cached list
  saveLocalState();
  showToast("✅ Saved");
  renderAdminTrivia();
  renderZone1RefereePanel();
}

async function tmResetEdit(id) {
  state.zone1.edits = { ...(state.zone1.edits || {}) };
  delete state.zone1.edits[id];
  if (db) await db.ref("zone1/edits/" + id).remove();
  saveLocalState();
  renderAdminTrivia();
  renderZone1RefereePanel();
}

async function tmToggleHide(id) {
  const hidden = { ...(state.zone1.hidden || {}) };
  if (hidden[id]) delete hidden[id];
  else hidden[id] = true;
  state.zone1.hidden = hidden;
  saveLocalState();
  if (db) {
    if (hidden[id]) await db.ref("zone1/hidden/" + id).set(true);
    else await db.ref("zone1/hidden/" + id).remove();
  }
  renderAdminTrivia();
  renderZone1RefereePanel();
}

async function tmBulkHide(hide) {
  if (!tmFiltered.length) return;
  if (!confirm(`${hide ? "Hide" : "Put back"} all ${tmFiltered.length} questions in the current filter?`)) return;
  const hidden = { ...(state.zone1.hidden || {}) };
  const upd = {};
  tmFiltered.forEach(({ id }) => {
    if (hide) hidden[id] = true;
    else delete hidden[id];
    upd[id] = hide ? true : null;
  });
  state.zone1.hidden = hidden;
  saveLocalState();
  if (db) await db.ref("zone1/hidden").update(upd);
  renderAdminTrivia();
  renderZone1RefereePanel();
}

async function tmUseNow(id) {
  const idx = z1List().findIndex((x) => z1Qid(x) === id);
  if (idx < 0) return;
  await z1GoTo(idx, true);
  showToast("▶ That question is now live on the Zone 1 screens.");
}

async function tmUpload(id, input) {
  const f = input.files && input.files[0];
  if (!f) return;
  await z1SaveImageFile(id, f);
  input.value = "";
  renderAdminTrivia();
}

async function tmDrop(ev, id) {
  ev.preventDefault();
  ev.currentTarget.classList.remove("over");
  const f = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
  if (f && /^image\//.test(f.type)) {
    await z1SaveImageFile(id, f);
    renderAdminTrivia();
  }
}

async function tmPaste(ev, id) {
  const items = (ev.clipboardData && ev.clipboardData.items) || [];
  for (const it of items) {
    if (it.type && it.type.startsWith("image/")) {
      ev.preventDefault();
      await z1SaveImageFile(id, it.getAsFile());
      renderAdminTrivia();
      return;
    }
  }
}

async function tmSetUrl(id) {
  const url = ($("tmU_" + id)?.value || "").trim();
  if (!/^https?:\/\//i.test(url)) {
    showToast("⚠️ Paste a full image link starting with http(s)://");
    return;
  }
  await setZ1Image(id, url);
  renderAdminTrivia();
}

async function tmRemovePic(id) {
  const it = tmBase(id);
  await setZ1Image(id, it && it.img && !(state.zone1Images || {})[id] ? "-" : null);
  renderAdminTrivia();
}

// Paste a screenshot / copied image straight onto the live Zone 1 question (referee or scorer screen).
document.addEventListener("paste", async (ev) => {
  const active = document.querySelector(".screen.active");
  if (!active || !["station-referee", "station-zone1"].includes(active.id)) return;
  if (/^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || "")) return;
  const items = (ev.clipboardData && ev.clipboardData.items) || [];
  for (const it of items) {
    if (it.type && it.type.startsWith("image/")) {
      ev.preventDefault();
      await z1SaveImageFile(z1Qid(z1CurrentItem()), it.getAsFile());
      return;
    }
  }
});


Object.assign(window, {
  setQmSlotFilter,
  toggleQmSlotSort,
  syncSheetNow,
  toggleSheetSync,
  forgetSheetImports,
  saveSheetUrl,
  tmSet,
  tmPage,
  tmSave,
  tmResetEdit,
  tmToggleHide,
  closeSponsorPopup,
  tmBulkHide,
  tmUseNow,
  tmUpload,
  tmDrop,
  tmPaste,
  tmSetUrl,
  tmRemovePic,
  renderAdminTrivia,
  renderSheetSync,
  goHome,
  showScreen,
  openMyTicket,
  toggleTheme,
  updateRegRosterFields,
  handleSquadRegister,
  handleSquadLogin,
  logoutSquadTicket,
  toggleTicketRosterEditor,
  syncTicketRosterEditorVisibility,
  saveTicketRosterUpdate,
  enableAndTestBuzz,
  acknowledgeCallUp,
  selectPadLane,
  renderBuzzerPadUI,
  triggerZone1BuzzFromPad,
  triggerZone1BuzzFromTicket,
  openStaffLogin,
  selectStaffRole,
  switchStaffStation,
  unlockSelectedStation,
  exitStaffStation,
  renderQueueMarshalList,
  toggleOnDeckState,
  assignSquadToLane,
  swapOrMoveActiveLane,
  returnLaneSquadToQueue,
  finishLaneSquad,
  rebuzzLaneSquad,
  deleteSquadFromQueue,
  runManualAutoPair,
  setRefPreset,
  startRefTimer,
  pauseRefTimer,
  resetRefTimer,
  openStageClock,
  closeStageClock,
  finishActiveMatch,
  manualTriggerBuzz,
  resetZone1Buzzer,
  toggleZ1QuestionReveal,
  stepZ1Question,
  renderZone1LiveStation,
  applyZone1Tap,
  toggleScorekeeperMode,
  loadDualSquadIntoCol,
  handleMutualExclusiveCheck,
  handleMutualExclusiveWin,
  recalcDualPreview,
  submitDualCalculatedScores,
  loadOldSquadIntoEditor,
  recalcOldPreview,
  submitEditedOldScore,
  renderAdminPanel,
  openZone1BuzzerPad,
  openAdminHub,
  adminOpenStation,
  setAdminTab,
  adminSetQueueFilter,
  adminMoveInQueue,
  adminCallNext,
  adminRequeue,
  adminDeleteSquad,
  renderAdminQueue,
  renderAdminSquads,
  adminOpenEdit,
  adminCancelEdit,
  adminSaveEdit,
  adminResetSquadScore,
  adminResetScores,
  adminClearFinished,
  adminImportBackup,
  saveEditableEventInfo,
  saveZone1QuestionBank,
  resetDefaultZone1Questions,
  randomZ1Question,
  resetZ1Used,
  setZ1CatIdx,
  setZ1PicFromUrl,
  clearZ1Pic,
  handleZ1PicFile,
  openProjector,
  closeProjector,
  toggleZ1Answer,
  toggleZ1Hint,
  copyZ1TvLink,
  setZ2Lane,
  z2StopLane,
  z2Faults,
  z2UndoStop,
  openZone3,
  closeZone3,
  chooseMyPlayer,
  changeMyPlayer,
  qmConfirmLineup,
  confirmZ1Teams,
  lockZ1Teams,
  saveAdminFirebaseConfig,
  clearAdminFirebaseConfig,
  loadDemoSquads,
  resetAllEventData,
  exportEventBackup
});

window.addEventListener("DOMContentLoaded", initApp);

/* ==========================================================================
   TOP 4 PLAYOFF: semi-finals (#1 v #4, #2 v #3), then a Final for 1st/2nd
   and a 3rd-place match for 3rd/4th. Every top-4 team plays exactly 2 matches.
   Stored in Firebase /playoff:
     seeds:   [id1, id2, id3, id4]           (locked from the standings)
     matches: { sf1|sf2|third|final: { a, b, scoreA, scoreB, winner, loser } }
     saved:   { squadId: qualifying scores } (kept while a team plays a playoff match)
     active:  match key currently in the arena, or ""
   A playoff match runs through the normal arena (lanes, buzzer, stations, scorekeeper):
   "Send to arena" parks the team's qualifying scores in saved/ and zeroes them,
   "Record result" reads the match totals and puts the qualifying scores back.
   ========================================================================== */
const PLAYOFF_ORDER = ["sf1", "sf2", "third", "final"];
const PLAYOFF_LABEL = {
  sf1: "Semi-final 1 · #1 vs #4",
  sf2: "Semi-final 2 · #2 vs #3",
  third: "3rd-place match",
  final: "Final"
};
const QUAL_FIELDS = ["z1", "z2", "z3", "bonus", "total"];

function playoffState() {
  const p = state.playoff || {};
  return {
    seeds: Array.isArray(p.seeds) ? p.seeds : p.seeds ? Object.values(p.seeds) : [],
    matches: p.matches || {},
    saved: p.saved || {},
    active: p.active || ""
  };
}

// Squad as it stands on the qualifying leaderboard (its saved scores while it plays a playoff match).
function qualView(sq) {
  const saved = sq && (state.playoff || {}).saved && state.playoff.saved[sq.id];
  return saved ? { ...sq, ...saved } : sq;
}

function qualifyingTop4() {
  return Object.values(state.squads || {})
    .map(qualView)
    .filter((s) => s.status === "Scored" || s.status === "Finished" || (state.playoff.saved || {})[s.id])
    .sort((a, b) => (b.total || 0) - (a.total || 0))
    .slice(0, 4);
}

// Who plays in each match (null until the semi-finals that feed it are decided).
function playoffPairings(p) {
  p = p || playoffState();
  const [s1, s2, s3, s4] = p.seeds;
  const m = p.matches;
  return {
    sf1: s1 && s4 ? [s1, s4] : null,
    sf2: s2 && s3 ? [s2, s3] : null,
    final: m.sf1 && m.sf1.winner && m.sf2 && m.sf2.winner ? [m.sf1.winner, m.sf2.winner] : null,
    third: m.sf1 && m.sf1.loser && m.sf2 && m.sf2.loser ? [m.sf1.loser, m.sf2.loser] : null
  };
}

function playoffFinalRanks() {
  const m = playoffState().matches;
  const out = {};
  if (m.final && m.final.winner) {
    out[m.final.winner] = 1;
    out[m.final.loser] = 2;
  }
  if (m.third && m.third.winner) {
    out[m.third.winner] = 3;
    out[m.third.loser] = 4;
  }
  return out;
}

function playoffSquadName(id) {
  const sq = state.squads[id];
  return sq ? sq.name : id || "TBD";
}

function playoffSeedOf(id) {
  const i = playoffState().seeds.indexOf(id);
  return i >= 0 ? `#${i + 1}` : "";
}

async function playoffWrite(path, value) {
  // Mirror locally first so the screen updates even if Firebase is slow.
  const parts = path.split("/").filter(Boolean);
  state.playoff = state.playoff || {};
  let node = state.playoff;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof node[parts[i]] !== "object" || node[parts[i]] === null) node[parts[i]] = {};
    node = node[parts[i]];
  }
  if (parts.length) {
    if (value === null) delete node[parts[parts.length - 1]];
    else node[parts[parts.length - 1]] = value;
  } else {
    state.playoff = value || {};
  }
  saveLocalState();
  refreshAllViews();
  if (db) {
    try {
      await db.ref("playoff" + (path ? "/" + path : "")).set(value);
    } catch (e) {
      showToast(
        /permission/i.test(String((e && (e.code || e.message)) || ""))
          ? "⚠️ Firebase blocked /playoff — publish the new database.rules.json in the Firebase console."
          : "⚠️ Playoff not saved: " + ((e && e.message) || e)
      );
      throw e;
    }
  }
}

async function playoffLockTop4() {
  const p = playoffState();
  if (Object.keys(p.matches).length || p.active) {
    showToast("⚠️ The playoff already started. Reset it first to re-seed.");
    return;
  }
  const top = qualifyingTop4();
  if (top.length < 4) {
    showToast("⚠️ Need at least 4 scored squads to lock the Top 4.");
    return;
  }
  const all = Object.values(state.squads || {}).map(qualView);
  const fifth = all.filter((s) => !top.includes(s)).sort((a, b) => (b.total || 0) - (a.total || 0))[0];
  const tieNote =
    fifth && (fifth.total || 0) === (top[3].total || 0)
      ? `\n\n⚠️ ${fifth.name} is TIED with #4 ${top[3].name} on ${top[3].total} pts. Fix the seeds with the dropdowns after locking if needed.`
      : "";
  const lines = top.map((s, i) => `#${i + 1} ${s.name} (${s.total || 0} pts)`).join("\n");
  if (!confirm(`Lock these 4 squads into the playoff?\n\n${lines}${tieNote}`)) return;
  await playoffWrite("", { seeds: top.map((s) => s.id), lockedAt: Date.now() });
  showToast("🔒 Top 4 locked. Semi-final 1: #1 vs #4, Semi-final 2: #2 vs #3.");
}

async function playoffSetSeed(idx, id) {
  const p = playoffState();
  if (Object.keys(p.matches).length || p.active) {
    showToast("⚠️ Seeds can't change once a playoff match started.");
    renderAdminPlayoff();
    return;
  }
  const seeds = p.seeds.slice();
  const other = seeds.indexOf(id);
  if (other >= 0) seeds[other] = seeds[idx]; // picking a team already seeded swaps the two
  seeds[idx] = id;
  await playoffWrite("seeds", seeds);
}

async function playoffSendToArena(key) {
  const p = playoffState();
  const pair = playoffPairings(p)[key];
  if (!pair) return;
  if (p.active && p.active !== key) {
    showToast(`⚠️ ${PLAYOFF_LABEL[p.active]} is still in the arena. Record its result first.`);
    return;
  }
  const squads = Object.values(state.squads || {});
  const busy = squads.filter((s) => s.status === "Playing" && !pair.includes(s.id));
  if (busy.length) {
    showToast(`⚠️ ${busy.map((s) => s.name).join(" & ")} still in a lane. Finish them first.`);
    return;
  }
  const missing = pair.filter((id) => !state.squads[id]);
  if (missing.length) {
    showToast("⚠️ A playoff squad was deleted: " + missing.join(", "));
    return;
  }
  if (!confirm(`Send ${PLAYOFF_LABEL[key]} to the arena?\n\nLane A: ${playoffSquadName(pair[0])}\nLane B: ${playoffSquadName(pair[1])}\n\nTheir leaderboard scores are kept aside and their match scores start from 0.`)) return;

  const saved = { ...p.saved };
  const lanes = ["Lane A", "Lane B"];
  for (let i = 0; i < 2; i++) {
    const sq = state.squads[pair[i]];
    if (!saved[sq.id]) {
      const snap = { rawInputs: sq.rawInputs || {}, status: sq.status === "Playing" ? "Scored" : sq.status };
      QUAL_FIELDS.forEach((f) => (snap[f] = sq[f] || 0));
      saved[sq.id] = snap;
    }
  }
  await playoffWrite("saved", saved);
  await playoffWrite("active", key);
  for (let i = 0; i < 2; i++) {
    const sq = state.squads[pair[i]];
    const patch = { z1: 0, z2: 0, z3: 0, bonus: 0, total: 0, rawInputs: {}, status: "Playing", lane: lanes[i], callNonce: (sq.callNonce || 0) + 1 };
    Object.assign(sq, patch);
    if (db) await db.ref("squads/" + sq.id).update(patch);
  }
  saveLocalState();
  refreshAllViews();
  showToast(`🏟️ ${PLAYOFF_LABEL[key]} is in the arena. Run the round as usual, then Record result.`);
}

// Live (or typed) match score of one side.
function playoffInputScore(key, side) {
  const el = $(`po_${key}_${side}`);
  const v = el ? parseInt(el.value, 10) : NaN;
  return Number.isFinite(v) ? v : null;
}

async function playoffRecordResult(key, forcedWinnerSide) {
  const p = playoffState();
  const pair = playoffPairings(p)[key];
  if (!pair) return;
  const scoreA = playoffInputScore(key, "A");
  const scoreB = playoffInputScore(key, "B");
  if (scoreA === null || scoreB === null) {
    showToast("⚠️ Enter both match scores.");
    return;
  }
  let side = forcedWinnerSide;
  if (!side) {
    if (scoreA === scoreB) {
      showToast("🤝 Tied — pick the winner with the tie-break buttons.");
      renderAdminPlayoff(key);
      return;
    }
    side = scoreA > scoreB ? "A" : "B";
  }
  const winner = side === "A" ? pair[0] : pair[1];
  const loser = side === "A" ? pair[1] : pair[0];
  const nameW = playoffSquadName(winner);
  if (!confirm(`${PLAYOFF_LABEL[key]} result:\n\n${playoffSquadName(pair[0])} ${scoreA} — ${scoreB} ${playoffSquadName(pair[1])}\n\nWinner: ${nameW}${scoreA === scoreB ? " (tie-break)" : ""}`)) return;

  const breakdown = (id) => {
    const sq = state.squads[id] || {};
    return { z1: sq.z1 || 0, z2: sq.z2 || 0, z3: sq.z3 || 0, bonus: sq.bonus || 0 };
  };
  const result = {
    a: pair[0],
    b: pair[1],
    scoreA,
    scoreB,
    winner,
    loser,
    tieBreak: scoreA === scoreB,
    zonesA: breakdown(pair[0]),
    zonesB: breakdown(pair[1]),
    at: Date.now()
  };
  delete playoffDraft[key + "A"];
  delete playoffDraft[key + "B"];
  if (playoffTieKey === key) playoffTieKey = "";
  await playoffWrite("matches/" + key, result);
  if (p.active === key) await playoffRestore(pair);
  const ranks = playoffFinalRanks();
  showToast(
    Object.keys(ranks).length === 4
      ? `🏆 Playoff complete! Champions: ${playoffSquadName(Object.keys(ranks).find((id) => ranks[id] === 1))}`
      : `✅ ${nameW} wins ${PLAYOFF_LABEL[key]}.`
  );
}

// Give the squads back their qualifying scores and take them out of the lanes.
async function playoffRestore(ids) {
  const p = playoffState();
  const saved = { ...p.saved };
  for (const id of ids) {
    const sq = state.squads[id];
    const snap = saved[id];
    if (sq && snap) {
      const patch = { rawInputs: snap.rawInputs || {}, status: snap.status || "Scored", lane: "" };
      QUAL_FIELDS.forEach((f) => (patch[f] = snap[f] || 0));
      Object.assign(sq, patch);
      if (db) await db.ref("squads/" + id).update(patch);
    }
    delete saved[id];
  }
  await playoffWrite("saved", Object.keys(saved).length ? saved : null);
  await playoffWrite("active", null);
}

async function playoffCancelActive() {
  const p = playoffState();
  if (!p.active) return;
  if (!confirm(`Stop ${PLAYOFF_LABEL[p.active]} without a result? Both teams get their leaderboard scores back and leave the lanes.`)) return;
  const pair = playoffPairings(p)[p.active] || Object.keys(p.saved);
  await playoffRestore(pair);
  showToast("↩ Playoff match cancelled.");
}

async function playoffUndoResult(key) {
  const p = playoffState();
  const later = key === "sf1" || key === "sf2" ? ["third", "final"].filter((k) => p.matches[k]) : [];
  if (later.length || p.active === "third" || p.active === "final") {
    showToast("⚠️ Undo the Final / 3rd-place result first.");
    return;
  }
  if (!confirm(`Clear the result of ${PLAYOFF_LABEL[key]}?`)) return;
  await playoffWrite("matches/" + key, null);
}

async function playoffReset() {
  const p = playoffState();
  if (!confirm("Reset the whole Top 4 playoff? All playoff results are cleared (leaderboard scores are kept).")) return;
  if (Object.keys(p.saved).length) await playoffRestore(Object.keys(p.saved));
  await playoffWrite("", null);
  showToast("↺ Playoff reset.");
}

/* ---- Admin tab ---- */
let playoffTieKey = "";
const playoffDraft = {}; // score boxes staff typed in, kept across re-renders
function renderAdminPlayoff(tieKey) {
  if (typeof tieKey === "string") playoffTieKey = tieKey;
  const el = $("adminPlayoffPanel");
  if (!el) return;
  const pane = $("adminPane-playoff");
  if (pane && !pane.classList.contains("active")) return;
  // Don't wipe score boxes while staff are typing in them.
  if (el.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;

  const p = playoffState();
  if (p.seeds.length < 4) {
    const top = qualifyingTop4();
    el.innerHTML = `
      <p style="font-size:0.85rem;color:var(--text-secondary);margin-bottom:10px;">When qualifying is over, lock the Top 4 from the standings. Semi-finals are <b>#1 vs #4</b> and <b>#2 vs #3</b>; the winners play the <b>Final</b> (1st/2nd) and the losers play the <b>3rd-place match</b> (3rd/4th). Every team plays 2 matches.</p>
      <div style="margin-bottom:10px;">${
        top.length
          ? top.map((s, i) => `<div style="font-weight:700;">#${i + 1} ${escapeHtml(s.name)} <small style="color:var(--text-muted)">${s.total || 0} pts</small></div>`).join("")
          : `<div style="color:var(--text-muted)">No scored squads yet.</div>`
      }</div>
      <button class="btn btn-primary btn-sm" onclick="playoffLockTop4()" ${top.length < 4 ? "disabled" : ""}>🔒 Lock Top 4 &amp; start playoff</button>`;
    return;
  }

  const started = Object.keys(p.matches).length || p.active;
  const allIds = Object.values(state.squads || {})
    .map(qualView)
    .sort((a, b) => (b.total || 0) - (a.total || 0));
  const seedRow = p.seeds
    .map(
      (id, i) => `<div class="form-group" style="margin-bottom:6px;"><label class="form-label">Seed #${i + 1}</label>
        <select class="form-control" ${started ? "disabled" : ""} onchange="playoffSetSeed(${i}, this.value)">${allIds
          .map((s) => `<option value="${escapeHtml(s.id)}" ${s.id === id ? "selected" : ""}>${escapeHtml(s.name)} · ${s.total || 0} pts</option>`)
          .join("")}</select></div>`
    )
    .join("");

  const pairs = playoffPairings(p);
  const cards = PLAYOFF_ORDER.map((key) => {
    const pair = pairs[key];
    const res = p.matches[key];
    const head = `<div style="font-weight:800;margin-bottom:6px;">${PLAYOFF_LABEL[key]}</div>`;
    if (!pair) {
      return `<div class="admin-lane-card playoff-card">${head}<div style="color:var(--text-muted)">Waiting for both semi-finals.</div></div>`;
    }
    const nm = (id) => `${playoffSeedOf(id)} ${escapeHtml(playoffSquadName(id))}`;
    if (res) {
      const w = (id) => (id === res.winner ? "font-weight:800;color:var(--ieee-blue-dark);" : "color:var(--text-secondary);");
      return `<div class="admin-lane-card playoff-card done">${head}
        <div style="${w(res.a)}">${res.a === res.winner ? "🏆 " : ""}${nm(res.a)} — ${res.scoreA}</div>
        <div style="${w(res.b)}">${res.b === res.winner ? "🏆 " : ""}${nm(res.b)} — ${res.scoreB}</div>
        ${res.tieBreak ? `<div style="font-size:0.75rem;color:var(--text-muted)">Decided by tie-break</div>` : ""}
        <div class="admin-actions" style="margin-top:8px;"><button class="btn btn-ghost btn-xs" onclick="playoffUndoResult('${key}')">↺ Undo result</button></div>
      </div>`;
    }
    const live = p.active === key;
    const sqA = state.squads[pair[0]] || {};
    const sqB = state.squads[pair[1]] || {};
    const statusLine = live
      ? `🟢 In the arena · ${[sqA, sqB].every((s) => s.status === "Scored") ? "both scored ✅" : "scores update live from the stations"}`
      : p.active
      ? "Waiting for the match in the arena to finish."
      : "Not started.";
    const draft = (side, sq) => (playoffDraft[key + side] !== undefined ? playoffDraft[key + side] : live ? sq.total || 0 : "");
    const valA = draft("A", sqA);
    const valB = draft("B", sqB);
    const tie = playoffTieKey === key;
    return `<div class="admin-lane-card playoff-card ${live ? "live" : ""}">${head}
      <div style="font-size:0.78rem;color:var(--text-secondary);margin-bottom:8px;">${statusLine}</div>
      <div class="playoff-score-row"><span>Lane A · ${nm(pair[0])}</span><input type="number" class="form-control" id="po_${key}_A" value="${valA}" placeholder="pts" oninput="playoffDraft['${key}A']=this.value" /></div>
      <div class="playoff-score-row"><span>Lane B · ${nm(pair[1])}</span><input type="number" class="form-control" id="po_${key}_B" value="${valB}" placeholder="pts" oninput="playoffDraft['${key}B']=this.value" /></div>
      <div class="admin-actions" style="margin-top:8px;">
        ${!live && !p.active ? `<button class="btn btn-primary btn-xs" onclick="playoffSendToArena('${key}')">🏟️ Send to arena</button>` : ""}
        <button class="btn btn-green btn-xs" onclick="playoffRecordResult('${key}')">✅ Record result</button>
        ${live ? `<button class="btn btn-ghost btn-xs" onclick="playoffCancelActive()">✖ Cancel match</button>` : ""}
      </div>
      ${
        tie
          ? `<div style="margin-top:8px;font-size:0.8rem;font-weight:700;">🤝 Tied — who wins the tie-break?</div>
        <div class="admin-actions"><button class="btn btn-outline btn-xs" onclick="playoffRecordResult('${key}','A')">${escapeHtml(playoffSquadName(pair[0]))}</button>
        <button class="btn btn-outline btn-xs" onclick="playoffRecordResult('${key}','B')">${escapeHtml(playoffSquadName(pair[1]))}</button></div>`
          : ""
      }
    </div>`;
  }).join("");

  el.innerHTML = `
    <div class="form-row-2" style="margin-bottom:10px;">${seedRow}</div>
    ${started ? `<div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:10px;">Seeds are locked because a playoff match started.</div>` : ""}
    <div class="playoff-grid">${cards}</div>
    ${playoffPodiumHtml()}
    <div class="admin-actions" style="margin-top:12px;"><button class="btn btn-ghost btn-sm" onclick="playoffReset()">↺ Reset playoff</button></div>`;
}

function playoffPodiumHtml() {
  const ranks = playoffFinalRanks();
  const ids = Object.keys(ranks).sort((a, b) => ranks[a] - ranks[b]);
  if (!ids.length) return "";
  const medal = ["", "🥇", "🥈", "🥉", "🏅"];
  return `<div class="playoff-podium">${ids
    .map((id) => `<div class="playoff-podium-row"><span>${medal[ranks[id]]} ${ranks[id]}${["", "st", "nd", "rd", "th"][ranks[id]]}</span><b>${escapeHtml(playoffSquadName(id))}</b></div>`)
    .join("")}</div>`;
}

/* ---- Public bracket on the Standings screen ---- */
function renderPlayoffBracket() {
  const el = $("playoffBracket");
  if (!el) return;
  const p = playoffState();
  if (p.seeds.length < 4) {
    el.style.display = "none";
    return;
  }
  el.style.display = "block";
  const pairs = playoffPairings(p);
  const box = (key) => {
    const pair = pairs[key];
    const res = p.matches[key];
    const live = p.active === key;
    const row = (id, score) => {
      const cls = res ? (id === res.winner ? "win" : "lose") : "";
      return `<div class="pb-team ${cls}"><span>${id ? `<small>${playoffSeedOf(id)}</small> ${escapeHtml(playoffSquadName(id))}` : "TBD"}</span><b>${
        res ? score : live && id ? (state.squads[id] || {}).total || 0 : ""
      }</b></div>`;
    };
    return `<div class="pb-match ${live ? "live" : ""}"><div class="pb-label">${PLAYOFF_LABEL[key]}${live ? " · 🟢 LIVE" : ""}</div>${row(
      pair && pair[0],
      res && res.scoreA
    )}${row(pair && pair[1], res && res.scoreB)}</div>`;
  };
  el.innerHTML = `
    <div class="section-head"><h2 class="section-title">🏆 Top 4 Playoff</h2></div>
    ${playoffPodiumHtml()}
    <div class="pb-grid">
      <div class="pb-col"><div class="pb-col-title">Semi-finals</div>${box("sf1")}${box("sf2")}</div>
      <div class="pb-col"><div class="pb-col-title">Placement</div>${box("final")}${box("third")}</div>
    </div>`;
}
