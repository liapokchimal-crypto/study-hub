// Study Hub — sign-in and saved quiz results (Firebase Authentication + Firestore).
//
// Loaded as a module on every page. It adds a sign-in link to the site header, saves every quiz attempt of a
// signed-in member (from the "study:answer" events of assets/study.js) to members/{uid}/attempts/{id}, and runs
// account.html: sign-in form, own results, and for the parent everyone's results plus a form to add a member.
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
const mins = (ms) => Math.max(1, Math.round(ms / 60000));

let user = null;
let member = null; // members/{uid} document data when the signed-in account is a member
const pending = new Map(); // attempt id -> latest event detail, waiting for the sign-in check

// ---------- header link ----------

const link = document.createElement("a");
link.className = "account-link";
link.href = ROOT + "account.html";
link.textContent = "👤 Prihlásiť sa";
document.querySelector(".site-header .wrap")?.append(link);

// ---------- saving attempts ----------

function save(d) {
  if (!user || !member) return;
  const data = {
    quiz: d.quiz, title: d.title, started: d.started, updated: Date.now(),
    seconds: Math.round((Date.now() - d.started) / 1000),
    correct: d.correct, answered: d.answered, total: d.total, finished: d.finished, answers: d.answers,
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
  link.textContent = u ? `👤 ${member?.name || "Môj účet"}` : "👤 Prihlásiť sa";
  if (member) { pending.forEach(save); pending.clear(); }
  if (document.getElementById("daily") && !window.studyHistory) shareHistory();
  if (page) renderPage();
});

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
        <details class="account-manage"><summary>⚙️ Upraviť člena</summary></details><div>Načítavam…</div>`;
      manageMember(m, box.querySelector(".account-manage"));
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
  body.innerHTML = `<h2>Moje výsledky</h2><div></div>`;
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
    box.innerHTML = `<p>Zatiaľ žiadne výsledky. Vyskúšaj niektorý test.</p>`;
    return;
  }
  const byQuiz = new Map();
  attempts.sort((a, b) => b.started - a.started).forEach((a) => {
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
          · ${when(a.started)} · ${mins(a.seconds * 1000)} min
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
    ${self ? "" : `<p><button type="button" class="account-out account-danger" data-act="remove">Odstrániť člena a jeho výsledky</button></p>`}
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
    if (!confirm(`Naozaj odstrániť člena ${m.name}? Jeho uložené výsledky sa natrvalo vymažú a jeho nové výsledky sa už nebudú ukladať. Vrátiť sa to nedá.`)) return;
    msg.textContent = "Odstraňujem…";
    try {
      const attempts = await getDocs(collection(db, "members", m.uid, "attempts"));
      await Promise.all(attempts.docs.map((d) => deleteDoc(d.ref)));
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
