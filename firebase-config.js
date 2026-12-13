// ============================================================
// IEEE GUC — WINTER SHOWDOWN (DEC 16–17, 2026)
// Firebase Realtime Database Configuration
//
// HOW TO CONNECT YOUR FIREBASE PROJECT:
// 1. Go to https://console.firebase.google.com/ -> Your Project
// 2. Project Settings (gear icon) -> General -> Your Apps -> Web App
// 3. Copy the firebaseConfig values and paste them below (or paste
//    the JSON directly inside the website's "Configure Firebase" modal).
// ============================================================

window.DEFAULT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyAM_flcB4aVPFnwUdJxAhPnGQ-XaQmzZrE",
  authDomain: "winter-showdown.firebaseapp.com",
  databaseURL: "https://winter-showdown-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "winter-showdown",
  storageBucket: "winter-showdown.firebasestorage.app",
  messagingSenderId: "844508421256",
  appId: "1:844508421256:web:5f613ba337afdf1bbc533d",
};

// One PIN per station. The ADMIN PIN opens EVERY station (and the Admin Hub / Event Lead Panel).
// Change these values, then upload this file. Keep them secret from players.
window.STATION_PINS = {
  admin: "T#226306",   // opens everything
  queue: "QUEUE-26",     // Queue Marshal
  referee: "REF-26",     // Referee / MC
  zone1: "ZONE1-26",     // Zone 1 Live Scorer
  zone2: "ZONE2-26",     // Zone 2 Referee
  scorekeeper: "SCORE-26" // Match Scorekeeper
};
