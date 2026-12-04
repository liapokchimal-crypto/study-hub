// Study Hub — sign-in and saved quiz results (Firebase Authentication + Firestore).
//
// Loaded as a module on every page. It adds a sign-in link to the site header, saves every quiz attempt of a
// signed-in member (from the "study:answer" events of assets/study.js) to members/{uid}/attempts/{id}, and runs
// account.html: sign-in form, own results, and for the parent everyone's results plus a form to add a member.
// It also shows tasks the parent assigns to a member (members/{uid}/tasks/{id}): a badge on the header link, a dialog
// on the first page opened, and a list on account.html.
// Lessons stay public; only saving and viewing results needs an account. The Firestore rules (pasted in the
// Firebase console, see CLAUDE.md) decide who may read and write: the parent is the account whose UID is in them.

import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, createUserWithEmailAndPassword, sendPasswordResetEmail,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

// Public by design: these values only identify the project. Access is controlled by the Firestore rules.
const CONFIG = {
  apiKey: "AIzaSyAxI8pRCujl9uaLPKuM7lTRA6oVZljgRuQ",
  authDomain: "study-hub-70ec9.firebaseapp.com",
  projectId: "study-hub-70ec9",
  storageBucket: "study-hub-70ec9.firebasestorage.app",
  messagingSenderId: "256684598808",
  appId: "1:256684598808:web:33d3a13e845963f1a9056d",
};

const app = initializeApp(CONFIG);
const auth = getAuth(app);
// Local cache: attempts saved on a weak connection are kept and sent when the connection returns.
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });

const ROOT = new URL("../", import.meta.url).href;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const when = (ms) => new Date(ms).toLocaleString("sk-SK", { day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });

let user = null;
let member = null; // members/{uid} document data when the signed-in account is a member
const pending = new Map(); // attempt id -> latest event detail, waiting for the sign-in check

// ---------- header link ----------

const link = document.createElement("a");
link.className = "account-link";
link.href = ROOT + "account.html";
link.textContent = "👤 Prihlásiť sa";
document.querySelector(".site-header .wrap")?.append(link);

// ---------- active time ----------
// Time counts only while the page is on screen and the member did something (tap, key, scroll, mouse) in the last
// 2 minutes. Every 5 seconds the active share is logged, so the active time of any attempt can be summed from its start.

const IDLE_MS = 120000;
const ticks = []; // [time, active ms since the previous tick]
let lastTick = Date.now(), lastInput = Date.now(), visible = document.visibilityState === "visible";
function tick() {
  const now = Date.now();
  if (visible && now - lastInput < IDLE_MS && now > lastTick) ticks.push([now, now - lastTick]);
  lastTick = now;
}
setInterval(tick, 5000);
["pointerdown", "pointermove", "keydown", "scroll", "touchstart", "input"].forEach((t) =>
  window.addEventListener(t, () => { lastInput = Date.now(); }, { passive: true, capture: true }));
document.addEventListener("visibilitychange", () => {
  tick();
  visible = document.visibilityState === "visible";
  if (visible) lastInput = lastTick = Date.now();
});
const activeSince = (start) => { tick(); return Math.round(ticks.reduce((s, [t, ms]) => s + (t > start ? ms : 0), 0) / 1000); };

// ---------- saving attempts ----------

function save(d) {
  if (!user || !member) return;
  const data = {
    quiz: d.quiz, title: d.title, started: d.started, updated: Date.now(),
    seconds: Math.round((Date.now() - d.started) / 1000), active: activeSince(d.started),
    correct: d.correct, answered: d.answered, total: d.total, finished: d.finished, answers: d.answers,
    ...(d.game ? { game: d.game } : {}), ...(d.stars ? { stars: d.stars } : {}),
  };
  setDoc(doc(db, "members", user.uid, "attempts", d.attempt), data).catch((e) => console.warn("Výsledok sa neuložil:", e.code || e));
}

document.addEventListener("study:answer", (e) => {
  if (user && member) save(e.detail);
  else pending.set(e.detail.attempt, e.detail);
});

onAuthStateChanged(auth, async (u) => {
  user = u;
  member = null;
  if (u) {
    try {
      const snap = await getDoc(doc(db, "members", u.uid));
      if (snap.exists()) member = snap.data();
    } catch (e) { /* not a member, or offline before the first load */ }
  }
  showLink();
  if (member) { pending.forEach(save); pending.clear(); }
  await loadMyTasks();
  if (document.getElementById("daily") && !window.studyHistory) shareHistory();
  if (page) renderPage();
});

// ---------- tasks ----------
// The parent assigns tasks on account.html: members/{uid}/tasks/{id} = { text, due ("YYYY-MM-DD" or ""), created, done,
// doneAt }. A member (not the parent) sees open tasks as a badge on the header link and in the tab title, in a dialog
// on the first page opened (again when a new task arrives or REMIND_MS after "Pripomenúť neskôr"), and on account.html,
// where they are marked done. The rules let a member change only done/doneAt.

const REMIND_MS = 3 * 3600000;
const SEEN_KEY = "study-tasks-seen";
const baseTitle = document.title;
let myTasks = []; // the signed-in member's tasks
let myTaskBox = null; // the member's task list on account.html, when shown

const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const isoText = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("sk-SK", { day: "numeric", month: "numeric", year: "numeric" }); };
const openOf = (list) => list.filter((t) => !t.done);
const tasksOf = (uid) => getDocs(collection(db, "members", uid, "tasks"))
  .then((snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.created || 0) - (b.created || 0)));
const openText = (n) => (n === 1 ? "1 nesplnenú úlohu" : n <= 4 ? `${n} nesplnené úlohy` : `${n} nesplnených úloh`);

function taskMeta(t) {
  const late = !t.done && t.due && t.due < isoToday();
  const due = t.due ? ` · <span class="${late ? "bad" : ""}">termín ${isoText(t.due)}${late ? " (po termíne)" : t.due === isoToday() ? " (dnes)" : ""}</span>` : "";
  return `zadané ${new Date(t.created).toLocaleDateString("sk-SK", { day: "numeric", month: "numeric" })}${due}${t.done && t.doneAt ? ` · splnené ${when(t.doneAt)}` : ""}`;
}
const taskLi = (t, buttons) => `<li data-id="${esc(t.id)}" class="${t.done ? "done" : ""}"><div><strong>${esc(t.text)}</strong><span class="meta">${taskMeta(t)}</span></div>${buttons}</li>`;

function showLink() {
  const n = member && !member.parent ? openOf(myTasks).length : 0;
  link.textContent = user ? `👤 ${member?.name || "Môj účet"}` : "👤 Prihlásiť sa";
  if (n) link.insertAdjacentHTML("afterbegin", `<span class="task-badge">📋 ${n}</span> `);
  link.title = n ? "Nesplnené úlohy: " + n : "";
  document.title = (n ? `(${n}) ` : "") + baseTitle;
}

async function loadMyTasks() {
  myTasks = [];
  if (user && member && !member.parent) {
    try { myTasks = await tasksOf(user.uid); } catch (e) { /* offline, or rules without tasks yet */ }
  }
  showLink();
  if (openOf(myTasks).length) splash();
}

async function setDone(uid, t, done) {
  const data = done ? { done: true, doneAt: Date.now() } : { done: false, doneAt: null };
  await updateDoc(doc(db, "members", uid, "tasks", t.id), data);
  Object.assign(t, data);
}

function afterMyTasks() {
  showLink();
  if (myTaskBox?.isConnected) renderMyTasks(myTaskBox);
}

// The attention dialog: a native <dialog> (all current browsers), shown over the page with a dimmed background.
function splash() {
  const open = openOf(myTasks);
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem(SEEN_KEY)) || {}; } catch (e) { /* storage blocked */ }
  const known = new Set(seen.ids || []);
  if (open.every((t) => known.has(t.id)) && Date.now() - (seen.at || 0) < REMIND_MS) return;
  const remember = () => {
    try { localStorage.setItem(SEEN_KEY, JSON.stringify({ at: Date.now(), ids: myTasks.map((t) => t.id) })); } catch (e) { /* storage blocked */ }
  };

  const dlg = document.createElement("dialog");
  dlg.className = "task-splash";
  dlg.lang = "sk";
  dlg.setAttribute("aria-labelledby", "task-splash-title");
  dlg.innerHTML = `<div class="task-splash-icon" aria-hidden="true">📋</div>
    <h2 id="task-splash-title" tabindex="-1" autofocus>Máš ${openText(open.length)}</h2>
    <p class="meta">Úlohy od rodiča. Keď niektorú splníš, ťukni na <strong>Hotovo</strong>.</p>
    <ul class="task-list">${open.map((t) => taskLi(t, `<button type="button" class="task-btn task-done">✅ Hotovo</button>`)).join("")}</ul>
    <button type="button" class="task-later">Pripomenúť neskôr</button>`;
  // Closing by button cleans up at once; the "close" event (sent later, e.g. after Esc) is only the fallback.
  let closed = false;
  const finish = () => { if (closed) return; closed = true; remember(); dlg.remove(); };
  const close = () => { if (dlg.open && dlg.close) dlg.close(); finish(); };
  dlg.addEventListener("close", finish);
  dlg.querySelector(".task-later").addEventListener("click", close);
  dlg.querySelectorAll(".task-done").forEach((b) => b.addEventListener("click", async () => {
    const li = b.closest("li");
    const t = myTasks.find((x) => x.id === li.dataset.id);
    b.disabled = true;
    b.textContent = "Ukladám…";
    try {
      await setDone(user.uid, t, true);
      li.classList.add("done");
      b.textContent = "👍 Splnené";
      afterMyTasks();
      if (!openOf(myTasks).length) {
        dlg.querySelector("h2").textContent = "Výborne, všetko splnené! 🎉";
        setTimeout(close, 1800);
      }
    } catch (e) {
      b.disabled = false;
      b.textContent = "✅ Hotovo";
    }
  }));
  document.body.append(dlg);
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", "");
}

// The member's own list on account.html.
function renderMyTasks(box) {
  myTaskBox = box;
  const open = openOf(myTasks);
  const done = myTasks.filter((t) => t.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  box.innerHTML = (open.length
    ? `<ul class="task-list">${open.map((t) => taskLi(t, `<button type="button" class="task-btn task-done">✅ Hotovo</button>`)).join("")}</ul>`
    : "<p>Žiadne nesplnené úlohy. 👍</p>") +
    (done.length ? `<details><summary>Splnené (${done.length})</summary><ul class="task-list">${done.map((t) => taskLi(t, "")).join("")}</ul></details>` : "");
  box.querySelectorAll(".task-done").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try { await setDone(user.uid, myTasks.find((x) => x.id === b.closest("li").dataset.id), true); afterMyTasks(); }
    catch (e) { b.disabled = false; }
  }));
}

// The parent's task list and form for one member.
function parentTasks(m, box, summary) {
  box.innerHTML = `<h3>📋 Úlohy</h3><ul class="task-list"><li class="meta">Načítavam…</li></ul>
    <form class="account-form task-form">
      <label>Nová úloha <input name="text" required maxlength="200" placeholder="napr. vypýtať od spolužiakov materiály k lekcii 5"></label>
      <label>Termín (nepovinné) <input type="date" name="due"></label>
      <button type="submit">Zadať úlohu</button>
      <p class="account-msg" aria-live="polite"></p>
    </form>`;
  const list = box.querySelector(".task-list");
  const form = box.querySelector("form");
  const msg = form.querySelector(".account-msg");
  const badge = document.createElement("span");
  badge.className = "task-badge";
  summary.append(badge);
  let tasks = [];
  const draw = () => {
    const open = openOf(tasks);
    badge.textContent = open.length ? "📋 " + open.length : "";
    badge.hidden = !open.length;
    const done = tasks.filter((t) => t.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
    const del = `<button type="button" class="task-btn task-del" aria-label="Zmazať úlohu">🗑️</button>`;
    list.innerHTML = tasks.length
      ? open.map((t) => taskLi(t, del)).join("") +
        done.map((t) => taskLi(t, `<button type="button" class="task-btn task-reopen">↩️ Znova otvoriť</button>${del}`)).join("")
      : `<li class="meta">Zatiaľ žiadne úlohy.</li>`;
    list.querySelectorAll("li[data-id]").forEach((li) => {
      const t = tasks.find((x) => x.id === li.dataset.id);
      li.querySelector(".task-reopen")?.addEventListener("click", async () => {
        try { await setDone(m.uid, t, false); draw(); } catch (e) { msg.textContent = "Zmena sa nepodarila: " + (e.code || e.message); }
      });
      li.querySelector(".task-del").addEventListener("click", async () => {
        if (!confirm(`Zmazať úlohu „${t.text}“?`)) return;
        try { await deleteDoc(doc(db, "members", m.uid, "tasks", t.id)); tasks = tasks.filter((x) => x !== t); draw(); }
        catch (e) { msg.textContent = "Zmazanie sa nepodarilo: " + (e.code || e.message); }
      });
    });
  };
  tasksOf(m.uid).then((t) => { tasks = t; draw(); }).catch(() => {
    list.innerHTML = `<li class="bad">Úlohy sa nepodarilo načítať. Sú vo Firebase už nové pravidlá z firestore.rules?</li>`;
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = form.text.value.trim();
    if (!text) return;
    msg.textContent = "Ukladám…";
    const ref = doc(collection(db, "members", m.uid, "tasks"));
    const t = { text, due: form.due.value || "", created: Date.now(), done: false, doneAt: null };
    try {
      await setDoc(ref, t);
      tasks.push({ id: ref.id, ...t });
      draw();
      form.reset();
      msg.textContent = "Úloha je zadaná. Uvidí ju hneď, ako otvorí stránku prihlásený.";
    } catch (err) { msg.textContent = "Zadanie sa nepodarilo: " + (err.code || err.message); }
  });
}

// For daily.html (assets/daily.js): the member's saved attempts, so wrongly answered questions can come back.
// Resolves to null when nobody is signed in or the account is not a member.
function shareHistory() {
  window.studyHistory = !user || !member ? Promise.resolve(null)
    : getDocs(collection(db, "members", user.uid, "attempts")).then((s) => s.docs.map((d) => d.data())).catch(() => null);
  document.dispatchEvent(new CustomEvent("study:history"));
}

// ---------- account.html ----------

const page = document.getElementById("account");

async function renderPage() {
  if (!user) {
    page.innerHTML = `
      <p>Prihlás sa, aby sa tvoje výsledky z testov ukladali. Lekcie a hry fungujú aj bez prihlásenia, len sa nič neuloží.</p>
      <form class="account-form" id="signin">
        <label>E-mail <input type="email" name="email" autocomplete="username" required></label>
        <label>Heslo <input type="password" name="password" autocomplete="current-password" required></label>
        <button type="submit">Prihlásiť sa</button>
        <p class="account-msg" aria-live="polite"></p>
      </form>`;
    const form = page.querySelector("#signin");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = form.querySelector(".account-msg");
      msg.textContent = "Prihlasujem…";
      try {
        await signInWithEmailAndPassword(auth, form.email.value.trim(), form.password.value);
      } catch (err) {
        msg.textContent = err.code === "auth/invalid-credential" || err.code === "auth/wrong-password" || err.code === "auth/user-not-found"
          ? "Nesprávny e-mail alebo heslo."
          : err.code === "auth/too-many-requests" ? "Priveľa pokusov. Skús to o chvíľu znova."
          : "Prihlásenie sa nepodarilo. Skontroluj pripojenie na internet.";
      }
    });
    return;
  }

  page.innerHTML = `<p>Prihlásený účet: <strong>${esc(member?.name || user.email)}</strong>
    <button type="button" class="account-out">Odhlásiť sa</button></p><div class="account-body"><p>Načítavam…</p></div>`;
  page.querySelector(".account-out").addEventListener("click", () => signOut(auth));
  const body = page.querySelector(".account-body");

  // Only the parent may list all members; for everyone else the rules refuse this read.
  let members = null;
  try {
    members = (await getDocs(collection(db, "members"))).docs.map((d) => ({ uid: d.id, ...d.data() }));
  } catch (e) { /* not the parent */ }

  if (members) {
    if (!members.some((m) => m.uid === user.uid)) {
      member = { name: "Rodič", email: user.email, parent: true, created: Date.now() };
      await setDoc(doc(db, "members", user.uid), member).catch(() => {});
      members.push({ uid: user.uid, ...member });
      link.textContent = `👤 ${member.name}`;
    }
    body.innerHTML = `<h2>Členovia a ich výsledky</h2><div class="account-members"></div>
      <h2>Pridať člena</h2>
      <form class="account-form" id="add">
        <label>Meno <input name="name" required maxlength="40"></label>
        <label>E-mail <input type="email" name="email" required></label>
        <label>Prvé heslo (aspoň 6 znakov) <input name="password" required minlength="6" autocomplete="new-password"></label>
        <button type="submit">Pridať</button>
        <p class="account-msg" aria-live="polite"></p>
      </form>`;
    const list = body.querySelector(".account-members");
    for (const m of members.filter((x) => !x.parent).concat(members.filter((x) => x.parent))) {
      const box = document.createElement("details");
      box.innerHTML = `<summary>${esc(m.name)} <span class="meta">${esc(m.email)}</span></summary>
        <details class="account-manage"><summary>⚙️ Upraviť člena</summary></details>${m.parent ? "" : '<div class="task-box"></div>'}<div>Načítavam…</div>`;
      manageMember(m, box.querySelector(".account-manage"));
      if (!m.parent) parentTasks(m, box.querySelector(".task-box"), box.querySelector(":scope > summary"));
      box.addEventListener("toggle", () => { if (box.open) showResults(m.uid, box.lastElementChild); }, { once: true });
      list.append(box);
    }
    body.querySelector("#add").addEventListener("submit", addMember);
    return;
  }

  if (!member) {
    body.innerHTML = `<p>Tento účet zatiaľ nemá povolené ukladanie výsledkov. Požiadaj rodiča, aby ťa pridal.</p>`;
    return;
  }
  body.innerHTML = `<h2>📋 Moje úlohy</h2><div class="task-box"></div><h2>Môj prehľad</h2><div></div>`;
  renderMyTasks(body.querySelector(".task-box"));
  showResults(user.uid, body.lastElementChild);
}

async function showResults(uid, box) {
  let attempts;
  try {
    attempts = (await getDocs(collection(db, "members", uid, "attempts"))).docs.map((d) => d.data());
  } catch (e) {
    box.innerHTML = `<p>Výsledky sa nepodarilo načítať.</p>`;
    return;
  }
  if (!attempts.length) {
    box.innerHTML = `<p>Zatiaľ žiadne výsledky. Vyskúšaj niektorý test, hru alebo dnešnú úlohu.</p>`;
    return;
  }
  renderOverview(attempts, box);
}

// ---------- study overview: calendar, sessions, weekly summary, weak spots ----------

const DAY = 86400000;
const SESSION_GAP = 30 * 60000; // a pause longer than this starts a new session
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const midnight = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const monday = (t) => { const d = new Date(midnight(t)); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
const addDays = (t, n) => { const d = new Date(t); d.setDate(d.getDate() + n); return d.getTime(); };
const hm = (t) => new Date(t).toLocaleTimeString("sk-SK", { hour: "2-digit", minute: "2-digit" });
const dm = (t) => new Date(t).toLocaleDateString("sk-SK", { day: "numeric", month: "numeric" });
const minText = (sec) => (sec < 30 ? "< 1 min" : `${Math.round(sec / 60)} min`);
const pct = (r, n) => (n ? Math.round((100 * r) / n) : null);
// Active seconds of an attempt. Older records have no "active": estimate from the elapsed time, at most 2 min per answer.
const activeOf = (a) => (typeof a.active === "number" ? a.active : Math.min(a.seconds || 0, (a.answered || 0) * 120));
const firstTries = (a) => (a.answers || []).filter((x) => !x.retry);

// Signs of guessing. An answer is "fast" when it came less than 3 s after the question appeared (games save ms) or after
// the previous answer (quizzes). An attempt is flagged with 3+ fast wrong answers, or with 5+ answers averaging under
// 4 s and fewer than 60 % right. Answers saved before timing existed (no t) are skipped.
const FAST_MS = 3000;
function speedOf(a) {
  const xs = (a.answers || []).filter((x) => x.t).sort((p, q) => p.t - q.t);
  if (!xs.length) return null;
  let prev = a.started, n = 0, total = 0, right = 0, fast = 0, fastWrong = 0;
  xs.forEach((x) => {
    const ms = typeof x.ms === "number" ? x.ms : x.t - prev;
    prev = x.t;
    if (x.retry) return;
    n++; total += ms; if (x.right) right++;
    if (ms < FAST_MS) { fast++; if (!x.right) fastWrong++; }
  });
  if (!n) return null;
  const avg = total / n;
  return { n, avg, fast, fastWrong, flagged: fastWrong >= 3 || (n >= 5 && avg < 4000 && right / n < 0.6) };
}
const isDaily = (a) => String(a.quiz || "").startsWith("daily.html");

const LEG_TOPICS = {
  "parte-1": "L3 · La familia", "parte-2": "L3 · Los posesivos", "parte-3": "L3 · Estar y estado civil", "parte-4": "L3 · ¿Cómo es?",
  "parte-5": "L3 · El pelo y los ojos", "parte-6": "L3 · El carácter", "parte-7": "L3 · Preguntas y datos",
  "parte-4-1": "L4 · El material escolar", "parte-4-2": "L4 · Hay, cuántos, muchos", "parte-4-3": "L4 · Los colores",
  "parte-4-4": "L4 · El instituto", "parte-4-5": "L4 · Los verbos", "parte-4-6": "L4 · Asignaturas y notas", "parte-4-7": "L4 · Colores, formas y el cuerpo",
  "parte-5-1": "L5 · ¿Dónde vives?", "parte-5-2": "L5 · Las habitaciones", "parte-5-3": "L5 · Muebles y electrodomésticos",
  "parte-5-4": "L5 · ¿Dónde está?", "parte-5-5": "L5 · Hay o está", "parte-5-6": "L5 · Ser, estar, hay",
};
const DET_TOPICS = { "leccion-3": "L3 · Opis osôb (detektív)", "leccion-4": "L4 · Škola (detektív)", "leccion-5": "L5 · Dom (detektív)" };
const SK_TOPICS = {
  "zvukova-rovina-1": "Prozodické vlastnosti reči", "zvukova-rovina-2": "Melódia, pauza a dôraz vo vete",
  "zvukova-rovina-3": "Hlásky, spodobovanie a rytmický zákon",
};
// Topic of one answer, from its question id; answers without a known id fall back to the quiz title.
function topicOf(a, x) {
  const id = x.id || "";
  let m;
  if ((m = id.match(/^viaje:(parte-[\d-]+):/))) return "Španielčina " + (LEG_TOPICS[m[1]] || "vlak");
  if ((m = id.match(/^det:(leccion-\d)/))) return "Španielčina " + (DET_TOPICS[m[1]] || "detektív");
  if ((m = id.match(/^gen:([a-z]+):/))) return `Španielčina · tvary slovesa ${m[1]}`;
  if ((m = id.match(/^\/slovak\/(zvukova-rovina-\d)/))) return "Slovenčina · " + (SK_TOPICS[m[1]] || "zvuková rovina");
  return (a.title || a.quiz || "Iné").replace(/^Verzia [AB], /, "");
}
const shortTitle = (t) => String(t || "").replace(/^Dnešná úloha · (.*) · [\d. ]+$/, "📅 Dnešná úloha · $1").replace(/^El viaje · /, "🚆 ")
  .replace(/^El detective/, "🕵️ El detective").replace(/^Verzia ([AB]), časť (\d) z \d: /, "📝 $2$1: ");

// Group attempts (sorted by start) into sessions: a new session starts after a pause longer than SESSION_GAP.
function sessionsOf(attempts) {
  const out = [];
  for (const a of attempts) {
    const end = a.updated || a.started;
    const s = out[out.length - 1];
    if (s && a.started - s.end <= SESSION_GAP && dayKey(a.started) === dayKey(s.start)) {
      s.items.push(a); s.end = Math.max(s.end, end);
    } else out.push({ start: a.started, end, items: [a] });
  }
  // Active time can't exceed the session's own length (two quizzes open at once would otherwise count twice).
  out.forEach((s) => { s.active = Math.min(s.items.reduce((n, a) => n + activeOf(a), 0), Math.max(60, (s.end - s.start) / 1000)); });
  return out;
}

function renderOverview(all, box) {
  const attempts = all.filter((a) => a.started && (a.answered || 0) > 0).sort((a, b) => a.started - b.started);
  const sessions = sessionsOf(attempts);
  const byDay = new Map();
  sessions.forEach((s) => {
    const k = dayKey(s.start);
    if (!byDay.has(k)) byDay.set(k, { sessions: [], active: 0, answered: 0, right: 0, guess: 0, flagged: 0 });
    const d = byDay.get(k);
    d.sessions.push(s); d.active += s.active;
    s.items.forEach((a) => {
      const f = firstTries(a);
      d.answered += f.length || a.answered; d.right += f.length ? f.filter((x) => x.right).length : a.correct;
      const sp = speedOf(a);
      if (sp) { d.guess += sp.fastWrong; if (sp.flagged) d.flagged++; }
    });
  });

  const now = Date.now(), today = midnight(now);
  // Streak: consecutive days with study, ending today (or yesterday, if today is still open).
  let streak = 0;
  for (let t = byDay.has(dayKey(today)) ? today : addDays(today, -1); byDay.has(dayKey(t)); t = addDays(t, -1)) streak++;

  const weekStats = (from) => {
    let days = 0, active = 0, answered = 0, right = 0, guess = 0;
    for (let k = 0; k < 7; k++) {
      const d = byDay.get(dayKey(addDays(from, k)));
      if (d) { days++; active += d.active; answered += d.answered; right += d.right; guess += d.guess; }
    }
    return { from, days, active, answered, right, guess };
  };
  const weeks = Array.from({ length: 8 }, (_, i) => weekStats(addDays(monday(now), -7 * i)));
  const [thisW, lastW] = weeks;
  const last = attempts[attempts.length - 1];
  const trend = (a, b) => (b == null || a == null ? "" : a > b ? " ↑" : a < b ? " ↓" : " =");

  const level = (sec) => (!sec ? 0 : sec < 600 ? 1 : sec < 1200 ? 2 : sec < 2400 ? 3 : 4);
  const calStart = addDays(monday(now), -7 * 7);
  let cal = `<div class="rep-cal" role="grid">${["Po", "Ut", "St", "Št", "Pi", "So", "Ne"].map((d) => `<span class="rep-dow">${d}</span>`).join("")}`;
  for (let t = calStart; t < addDays(monday(now), 7); t = addDays(t, 1)) {
    const d = byDay.get(dayKey(t));
    const future = t > today;
    cal += `<button type="button" class="rep-cell l${level(d?.active)}${t === today ? " today" : ""}" data-day="${dayKey(t)}"
      ${future ? "disabled" : ""} aria-label="${dm(t)}: ${d ? minText(d.active) : "bez učenia"}">
      <span>${new Date(t).getDate()}</span>${d ? `<small>${Math.max(1, Math.round(d.active / 60))}′${d.flagged ? "⚡" : ""}</small>` : ""}</button>`;
  }
  cal += `</div><p class="rep-legend">Menej <i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i> viac
    (0, do 10, do 20, do 40, nad 40 minút)</p>`;

  // Weak spots over the last 4 weeks (all time if that is too little): first tries only.
  const recent = attempts.filter((a) => a.started > now - 28 * DAY);
  const pool = recent.reduce((n, a) => n + firstTries(a).length, 0) >= 20 ? recent : attempts;
  const topics = new Map(), questions = new Map();
  pool.forEach((a) => firstTries(a).forEach((x) => {
    const tp = topicOf(a, x);
    if (!topics.has(tp)) topics.set(tp, { n: 0, r: 0 });
    const t = topics.get(tp); t.n++; if (x.right) t.r++;
    const key = x.id || x.text;
    if (!questions.has(key)) questions.set(key, { text: x.text, n: 0, wrong: 0, given: "" });
    const q = questions.get(key); q.n++; if (!x.right) { q.wrong++; q.given = x.given; }
  }));
  const weakTopics = [...topics.entries()].filter(([, t]) => t.n >= 5).sort((a, b) => a[1].r / a[1].n - b[1].r / b[1].n);
  const missed = [...questions.values()].filter((q) => q.wrong).sort((a, b) => b.wrong - a.wrong || b.wrong / b.n - a.wrong / a.n).slice(0, 10);
  const bar = (p) => `<span class="rep-bar"><span class="${p < 60 ? "bad" : p < 80 ? "mid" : "good"}" style="width:${p}%"></span></span>`;

  box.innerHTML = `<div class="rep">
    <div class="rep-tiles">
      <div><strong>${streak} ${streak === 1 ? "deň" : streak >= 2 && streak <= 4 ? "dni" : "dní"}</strong><span>séria za sebou</span></div>
      <div><strong>${thisW.days} / 7 dní</strong><span>tento týždeň (minulý ${lastW.days})</span></div>
      <div><strong>${minText(thisW.active)}</strong><span>tento týždeň${trend(thisW.active, lastW.active)} (minulý ${minText(lastW.active)})</span></div>
      <div><strong>${pct(thisW.right, thisW.answered) ?? "–"} %</strong><span>úspešnosť tento týždeň${trend(pct(thisW.right, thisW.answered), pct(lastW.right, lastW.answered))}</span></div>
      <div><strong>⚡ ${thisW.guess}</strong><span>rýchlych chýb (pod 3 s) tento týždeň (minulý ${lastW.guess})</span></div>
    </div>
    <p class="meta">Naposledy: ${last ? `${when(last.started)} · ${esc(shortTitle(last.title))}` : "–"}</p>

    <h3>Kalendár učenia (8 týždňov)</h3>
    ${cal}
    <div class="rep-day" aria-live="polite"></div>

    <h3>Týždenný prehľad</h3>
    <div class="table-scroll"><table class="rep-weeks"><thead><tr><th>Týždeň</th><th>Dni</th><th>Čas</th><th>Otázky</th><th>Správne</th><th>⚡</th></tr></thead>
      <tbody>${weeks.map((w) => `<tr><td>${dm(w.from)} – ${dm(addDays(w.from, 6))}</td><td>${w.days}</td><td>${w.active ? minText(w.active) : "–"}</td>
        <td>${w.answered || "–"}</td><td>${pct(w.right, w.answered) == null ? "–" : pct(w.right, w.answered) + " %"}</td><td>${w.guess || "–"}</td></tr>`).join("")}</tbody></table></div>

    <h3>Slabé miesta</h3>
    <p class="meta">Úspešnosť pri prvom pokuse ${pool === recent ? "za posledné 4 týždne" : "za celý čas"}, od najslabšej témy (témy s aspoň 5 odpoveďami).</p>
    ${weakTopics.length ? `<ul class="rep-topics">${weakTopics.map(([name, t]) => {
      const p = pct(t.r, t.n);
      return `<li><span class="rep-topic">${esc(name)}</span>${bar(p)}<span class="rep-num">${p} % <small>(${t.r}/${t.n})</small></span></li>`;
    }).join("")}</ul>` : "<p>Zatiaľ málo odpovedí.</p>"}
    ${missed.length ? `<h4>Najčastejšie chyby</h4><ul class="account-wrong">${missed.map((q) =>
      `<li>${esc(q.text)} <span class="meta">zle ${q.wrong}× z ${q.n} · naposledy odpoveď: <span class="bad">${esc(q.given)}</span></span></li>`).join("")}</ul>` : ""}

    <details class="rep-all"><summary>Všetky výsledky podľa testov a hier</summary><div></div></details>
    <p class="meta">Čas = aktívny čas: stránka je na obrazovke a dieťa s ňou pracuje (ťuká, píše, posúva). Pauzy dlhšie ako
      2 minúty sa nerátajú. ⚡ = rýchla chyba: zlá odpoveď daná do 3 sekúnd (pri teste od predchádzajúcej odpovede,
      v hre od zobrazenia otázky). „Možno tipoval“ sa ukáže pri 3 a viac rýchlych chybách alebo pri veľmi rýchlom a slabom pokuse. Pri záznamoch spred tejto funkcie je čas len odhadnutý. Hry sa ukladajú až od tejto verzie.</p>
  </div>`;

  const dayBox = box.querySelector(".rep-day");
  const showDay = (key) => {
    box.querySelectorAll(".rep-cell").forEach((c) => c.classList.toggle("sel", c.dataset.day === key));
    const d = byDay.get(key);
    const [y, mo, da] = key.split("-").map(Number);
    const label = new Date(y, mo - 1, da).toLocaleDateString("sk-SK", { weekday: "long", day: "numeric", month: "numeric" });
    if (!d) { dayBox.innerHTML = `<p><strong>${label}</strong>: bez učenia.</p>`; return; }
    dayBox.innerHTML = `<p><strong>${label}</strong> · ${minText(d.active)} · ${d.sessions.length} ${d.sessions.length === 1 ? "blok" : d.sessions.length <= 4 ? "bloky" : "blokov"}
      · ${d.answered} otázok · ${pct(d.right, d.answered)} % správne${d.guess ? ` · <span class="rep-flag">⚡ ${d.guess} rýchlych chýb</span>` : ""}</p>
      ${d.sessions.map((s) => `<div class="rep-session"><p><strong>${hm(s.start)} – ${hm(s.end)}</strong> · ${minText(s.active)} aktívne</p>
        <ul>${s.items.map((a) => {
          const wrong = firstTries(a).filter((x) => !x.right);
          const sp = speedOf(a);
          return `<li>${esc(shortTitle(a.title))}: <strong>${a.correct} / ${a.total}</strong>${a.stars ? " " + "★".repeat(a.stars) : ""}
            ${a.finished ? "" : isDaily(a) ? ` <em>(kolá: ${Math.floor(a.answered / 10)} z ${Math.ceil(a.total / 10)})</em>` : " <em>(nedokončené)</em>"}
            <span class="meta">${minText(activeOf(a))}${sp ? ` · priemerne ${Math.round(sp.avg / 1000)} s na otázku` : ""}</span>
            ${sp && (sp.flagged || sp.fastWrong) ? `<br><span class="rep-flag">⚡ ${sp.fast} ${sp.fast === 1 ? "odpoveď" : sp.fast <= 4 ? "odpovede" : "odpovedí"} pod 3 s, z toho ${sp.fastWrong} zle${sp.flagged ? " – možno tipoval" : ""}</span>` : ""}
            ${wrong.length ? `<ul class="account-wrong">${wrong.slice(0, 6).map((x) => `<li>${esc(x.text)} → <span class="bad">${esc(x.given)}</span></li>`).join("")}
              ${wrong.length > 6 ? `<li>… a ďalšie (${wrong.length - 6})</li>` : ""}</ul>` : ""}</li>`;
        }).join("")}</ul></div>`).join("")}`;
  };
  box.querySelectorAll(".rep-cell:not([disabled])").forEach((c) => c.addEventListener("click", () => showDay(c.dataset.day)));
  showDay(last ? dayKey(last.started) : dayKey(today));

  const allBox = box.querySelector(".rep-all");
  allBox.addEventListener("toggle", () => { if (allBox.open) renderQuizList(all, allBox.lastElementChild); }, { once: true });
}

function renderQuizList(attempts, box) {
  const byQuiz = new Map();
  attempts.slice().sort((a, b) => b.started - a.started).forEach((a) => {
    if (!byQuiz.has(a.quiz)) byQuiz.set(a.quiz, []);
    byQuiz.get(a.quiz).push(a);
  });
  box.innerHTML = [...byQuiz.values()].map((list) => {
    const best = Math.max(...list.filter((a) => a.finished).map((a) => a.correct), -1);
    const total = list[0].total;
    return `<details class="account-quiz">
      <summary><a href="${esc(ROOT + list[0].quiz.replace(/^\//, "").replace(/#.*$/, ""))}">${esc(list[0].title)}</a>
        <span class="meta">pokusy: ${list.length} · najlepšie: ${best < 0 ? "nedokončené" : `${best} / ${total}`} · naposledy ${when(list[0].started)}</span></summary>
      <ul>${list.map((a) => {
        const wrong = (a.answers || []).filter((x) => !x.right);
        return `<li><strong>${a.correct} / ${a.total}</strong>${a.finished ? "" : ` <em>(nedokončené, odpovedí: ${a.answered})</em>`}
          · ${when(a.started)} · ${minText(activeOf(a))}
          ${wrong.length ? `<ul class="account-wrong">${wrong.map((x) => `<li>${esc(x.text)} → <span class="bad">${esc(x.given)}</span></li>`).join("")}</ul>` : ""}</li>`;
      }).join("")}</ul></details>`;
  }).join("");
}

// Parent tools for one member: rename, send a password-reset e-mail, remove. The login e-mail itself can only be
// changed by the member (or in the Firebase console), because the website has no admin rights over other accounts.
function manageMember(m, box) {
  const self = m.uid === user.uid;
  box.insertAdjacentHTML("beforeend", `
    <form class="account-form">
      <label>Meno <input name="name" required maxlength="40" value="${esc(m.name)}"></label>
      <button type="submit">Uložiť meno</button>
    </form>
    <p><button type="button" class="account-out" data-act="reset">Poslať e-mail na zmenu hesla</button></p>
    ${self ? "" : `<p><button type="button" class="account-out account-danger" data-act="remove">Odstrániť člena, jeho výsledky a úlohy</button></p>`}
    <p class="account-msg" aria-live="polite"></p>
    <p class="meta">Prihlasovací e-mail (${esc(m.email)}) sa tu meniť nedá. Ak treba iný, odstráň člena a pridaj ho znova s novým e-mailom.</p>`);
  const msg = box.querySelector(".account-msg");
  const form = box.querySelector("form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = form.name.value.trim();
    if (!name) return;
    msg.textContent = "Ukladám…";
    try {
      await updateDoc(doc(db, "members", m.uid), { name });
      m.name = name;
      box.parentElement.querySelector(":scope > summary").firstChild.textContent = name + " ";
      if (self) { member.name = name; link.textContent = "👤 " + name; }
      msg.textContent = "Meno je uložené.";
    } catch (err) { msg.textContent = "Uloženie sa nepodarilo: " + (err.code || err.message); }
  });
  box.querySelector("[data-act=reset]").addEventListener("click", async () => {
    if (!confirm(`Poslať na ${m.email} e-mail s odkazom na nastavenie nového hesla?`)) return;
    msg.textContent = "Posielam…";
    try {
      await sendPasswordResetEmail(auth, m.email);
      msg.textContent = `E-mail je odoslaný na ${m.email}. Ak nepríde, nech pozrie aj priečinok so spamom.`;
    } catch (err) { msg.textContent = "Odoslanie sa nepodarilo: " + (err.code || err.message); }
  });
  box.querySelector("[data-act=remove]")?.addEventListener("click", async () => {
    if (!confirm(`Naozaj odstrániť člena ${m.name}? Jeho uložené výsledky a úlohy sa natrvalo vymažú a jeho nové výsledky sa už nebudú ukladať. Vrátiť sa to nedá.`)) return;
    msg.textContent = "Odstraňujem…";
    try {
      const attempts = await getDocs(collection(db, "members", m.uid, "attempts"));
      const tasks = await getDocs(collection(db, "members", m.uid, "tasks")).catch(() => ({ docs: [] }));
      await Promise.all(attempts.docs.concat(tasks.docs).map((d) => deleteDoc(d.ref)));
      await deleteDoc(doc(db, "members", m.uid));
      box.parentElement.remove();
    } catch (err) { msg.textContent = "Odstránenie sa nepodarilo: " + (err.code || err.message); }
  });
}

async function addMember(e) {
  e.preventDefault();
  const form = e.target;
  const msg = form.querySelector(".account-msg");
  msg.textContent = "Pridávam…";
  // A second app instance creates the account, so the parent stays signed in here.
  const helper = initializeApp(CONFIG, "add-" + Date.now());
  const helperAuth = getAuth(helper);
  try {
    const cred = await createUserWithEmailAndPassword(helperAuth, form.email.value.trim(), form.password.value);
    await setDoc(doc(db, "members", cred.user.uid), { name: form.name.value.trim(), email: form.email.value.trim(), created: Date.now() });
    await signOut(helperAuth);
    msg.textContent = `Hotovo. ${form.name.value.trim()} sa môže prihlásiť týmto e-mailom a heslom.`;
    form.reset();
    setTimeout(renderPage, 2500);
  } catch (err) {
    msg.textContent = err.code === "auth/email-already-in-use" ? "Tento e-mail už má účet."
      : err.code === "auth/weak-password" ? "Heslo je príliš krátke."
      : err.code === "auth/invalid-email" ? "E-mail nie je platný."
      : "Pridanie sa nepodarilo: " + (err.code || err.message);
  }
}
