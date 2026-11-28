// Study Hub — "Dnešná úloha": a new set of 30 questions every day (3 rounds of 10), built from the question banks already on the site.
//
// Banks (see COURSES): the train-game questions in spanish/viaje-preguntas.html, the detective-game questions
// (window.STUDY_DETECTIVE from assets/detective.js), the Slovak tests, and generated verb-form questions.
// The day picks the set: each bank is shuffled once per "cycle" and every day takes the next slice, so no question
// repeats until the whole bank has been used, and the next cycle comes in a different order. The same day gives the
// same set on every device. Question ids match those saved by the train and detective games and the test pages.
// For a signed-in member, questions whose last answer (before today) was wrong come back
// as "opakovanie" (window.studyHistory from assets/account.js). Each question carries a stable data-id for that.
// Page: <div id="daily">; ?kurz=es-4 picks the course, ?den=2026-11-28 shows the set of another day.

(() => {
  "use strict";

  const root = document.getElementById("daily");
  if (!root) return;

  const ROUND = 10, ROUNDS = 3;
  const PER_DAY = ROUND * ROUNDS;
  const MAX_REVIEW = 6;

  const VERBS = {
    ser: ["soy", "eres", "es", "somos", "sois", "son"],
    estar: ["estoy", "estás", "está", "estamos", "estáis", "están"],
    tener: ["tengo", "tienes", "tiene", "tenemos", "tenéis", "tienen"],
    hacer: ["hago", "haces", "hace", "hacemos", "hacéis", "hacen"],
  };
  const ENDINGS = {
    ar: ["o", "as", "a", "amos", "áis", "an"],
    er: ["o", "es", "e", "emos", "éis", "en"],
    ir: ["o", "es", "e", "imos", "ís", "en"],
  };
  const MEANING = {
    ser: "byť", estar: "byť, nachádzať sa", tener: "mať", hacer: "robiť", estudiar: "študovať", hablar: "hovoriť",
    necesitar: "potrebovať", leer: "čítať", aprender: "učiť sa", escribir: "písať", vivir: "bývať, žiť",
  };
  const PERSONS = [["yo"], ["tú"], ["él", "ella"], ["nosotros", "nosotras"], ["vosotros", "vosotras"], ["ellos", "ellas"]];
  const PERSON_SK = ["1. osoba jednotného čísla", "2. osoba jednotného čísla", "3. osoba jednotného čísla",
    "1. osoba množného čísla", "2. osoba množného čísla", "3. osoba množného čísla"];
  const conj = (v) => VERBS[v] || ENDINGS[v.slice(-2)].map((e) => v.slice(0, -2) + e);

  const range = (prefix, from, to) => Array.from({ length: to - from + 1 }, (_, i) => prefix + (from + i));
  const SLOVAK_TESTS = ["1-prozodia", "2-melodia", "3-hlasky"].flatMap((t) => [`zvukova-rovina-${t}`, `zvukova-rovina-${t}-b`]);

  const COURSES = {
    "es-3": { name: "Španielčina · Lección 3", body: "spanish", viaje: range("parte-", 2, 7), det: ["leccion-3"], verbs: ["ser", "estar", "tener"] },
    "es-4": { name: "Španielčina · Lección 4", body: "spanish", viaje: range("parte-4-", 1, 6), det: ["leccion-4"],
      verbs: ["estudiar", "hablar", "necesitar", "leer", "aprender", "escribir", "hacer"] },
    "es-5": { name: "Španielčina · Lección 5", body: "spanish", viaje: range("parte-5-", 1, 6), det: ["leccion-5"], verbs: ["vivir", "estar", "ser"] },
    "es-all": { name: "Španielčina · všetky lekcie", body: "spanish",
      viaje: [...range("parte-", 2, 7), ...range("parte-4-", 1, 6), ...range("parte-5-", 1, 6)],
      det: ["leccion-3", "leccion-4", "leccion-5"], verbs: ["ser", "estar", "tener", "estudiar", "leer", "escribir", "hacer", "vivir"] },
    "sk-zvuk": { name: "Slovenčina · Zvuková rovina jazyka", body: "slovak", slovak: SLOVAK_TESTS, inputLang: "sk" },
  };
  const GENERATED_PER_DAY = 6; // only for courses with verbs

  // ---------- small helpers ----------

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const hash = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.codePointAt(0), 16777619); return h >>> 0; };
  const rng = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const shuffle = (list, rand) => {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const skDay = (d) => d.toLocaleDateString("sk-SK", { weekday: "long", day: "numeric", month: "numeric", year: "numeric" });

  const params = new URLSearchParams(location.search);
  let courseKey = params.get("kurz");
  if (!COURSES[courseKey]) {
    try { courseKey = localStorage.getItem("daily-kurz"); } catch (e) { courseKey = null; }
    if (!COURSES[courseKey]) courseKey = "es-5";
  }
  const asked = /^\d{4}-\d{2}-\d{2}$/.test(params.get("den") || "") ? new Date(params.get("den") + "T12:00:00") : null;
  const today = asked && !isNaN(asked) ? asked : new Date();
  const isToday = isoDay(today) === isoDay(new Date());
  const dayNo = Math.round((new Date(isoDay(today) + "T12:00:00") - new Date("2026-01-01T12:00:00")) / 86400000);
  const dayStart = new Date(isoDay(today) + "T00:00:00").getTime();

  // ---------- loading the banks ----------

  const pageCache = new Map();
  const fetchPage = (url) => {
    if (!pageCache.has(url)) {
      pageCache.set(url, fetch(url).then((r) => { if (!r.ok) throw new Error(url); return r.text(); })
        .then((html) => new DOMParser().parseFromString(html, "text/html")));
    }
    return pageCache.get(url);
  };
  const BASE = new URL("./", document.currentScript ? new URL("../", document.currentScript.src) : location.href).href;

  // Every bank item: { id, html } where html is a complete .quiz-q element.
  const fromQuizQ = (el, id) => {
    const q = el.cloneNode(true);
    const p = q.querySelector("p");
    if (p) p.innerHTML = p.innerHTML.replace(/^\s*\d+\.\s*/, "");
    q.dataset.id = id;
    return q.outerHTML;
  };

  async function loadBank(c) {
    const items = [];
    if (c.viaje) {
      const docu = await fetchPage(BASE + "spanish/viaje-preguntas.html");
      for (const part of c.viaje) {
        docu.querySelectorAll(`#${part} .quiz-q`).forEach((el, i) => items.push({ id: `viaje:${part}:${i + 1}`, html: fromQuizQ(el, `viaje:${part}:${i + 1}`) }));
      }
    }
    if (c.slovak) {
      for (const name of c.slovak) {
        const docu = await fetchPage(BASE + `slovak/${name}.html`);
        // Same id as on the test page itself (assets/study.js), so mistakes made there come back here too.
        docu.querySelectorAll(".quiz-q").forEach((el, i) => {
          const id = `/slovak/${name}.html:${i + 1}`;
          items.push({ id, html: fromQuizQ(el, id) });
        });
      }
    }
    for (const kit of c.det || []) {
      (window.STUDY_DETECTIVE?.[kit] || []).forEach((cs, ci) => cs.questions.forEach((q, qi) => {
        const id = `det:${kit}:${ci + 1}:${qi + 1}`;
        items.push({ id, html: `<div class="quiz-q" data-id="${id}" data-accept="${esc(q.accept.join("|"))}" data-explain="${esc(q.explain)}">
          <p>Doplň po španielsky${q.hint ? ` (${esc(q.hint)})` : ""}: „${esc(q.sk)}“ → <span lang="es">${esc(q.es)}</span></p></div>` });
      }));
    }
    return items;
  }

  // Generated question id: gen:<verb>:<person 0-5>:<pronoun index>
  function verbQuestion(id) {
    const [, verb, p, k] = id.split(":");
    const forms = conj(verb);
    const pron = PERSONS[p][k] || PERSONS[p][0];
    return `<div class="quiz-q" data-id="${esc(id)}" data-accept="${forms[p]}|${pron} ${forms[p]}"
      data-explain="${esc(`${verb} (${MEANING[verb]}), ${PERSON_SK[p]}: ${pron} ${forms[p]}.`)}">
      <p>Napíš správny tvar slovesa <span lang="es">${verb}</span> (${esc(MEANING[verb])}): <span lang="es">${pron} ___</span></p></div>`;
  }
  function verbIds(c, rand, n) {
    const ids = new Set();
    while (ids.size < n) {
      const v = c.verbs[Math.floor(rand() * c.verbs.length)];
      const p = Math.floor(rand() * 6);
      ids.add(`gen:${v}:${p}:${Math.floor(rand() * PERSONS[p].length)}`);
    }
    return [...ids];
  }

  // ---------- the set of the day ----------

  function pickSet(c, bank, history) {
    const nGen = c.verbs ? GENERATED_PER_DAY : 0;
    const n = PER_DAY - nGen;
    const sorted = bank.slice().sort((a, b) => (a.id < b.id ? -1 : 1));
    const perCycle = Math.max(1, Math.floor(sorted.length / n));
    const cycle = Math.floor(dayNo / perCycle), pos = ((dayNo % perCycle) + perCycle) % perCycle;
    const order = shuffle(sorted, rng(hash(courseKey + ":" + cycle)));
    let picked = order.slice(pos * n, pos * n + n).map((x) => ({ ...x, review: false }));
    const gen = nGen ? verbIds(c, rng(hash(courseKey + ":gen:" + dayNo)), nGen) : [];

    // Review: questions of this course whose latest answer before this day was wrong, the longest-waiting first.
    if (history) {
      const inBank = new Map(bank.map((x) => [x.id, x]));
      const taken = new Set([...picked.map((x) => x.id), ...gen]);
      const wrong = [...history.entries()]
        .filter(([id, h]) => !h.right && !taken.has(id) && (inBank.has(id) || (id.startsWith("gen:") && c.verbs?.includes(id.split(":")[1]))))
        .sort((a, b) => a[1].when - b[1].when).slice(0, MAX_REVIEW)
        .map(([id]) => ({ id, html: inBank.get(id)?.html || verbQuestion(id), review: true }));
      picked = [...wrong, ...picked.slice(0, n - wrong.length)];
    }
    const list = [...picked, ...gen.map((id) => ({ id, html: verbQuestion(id), review: false }))];
    return shuffle(list, rng(hash(courseKey + ":order:" + dayNo)));
  }

  // Latest result per question id from answers given before this day (the set stays the same all day).
  function historyBefore(attempts) {
    if (!attempts) return null;
    const last = new Map();
    attempts.slice().sort((a, b) => a.started - b.started).forEach((a) => {
      if (a.started >= dayStart) return;
      (a.answers || []).forEach((x) => { if (x.id) last.set(x.id, { right: x.right, when: a.started }); });
    });
    return last;
  }

  function waitForHistory() {
    const got = window.studyHistory || new Promise((resolve) => document.addEventListener("study:history", () => resolve(window.studyHistory), { once: true }));
    return Promise.race([Promise.resolve(got).then((p) => p), new Promise((r) => setTimeout(() => r(null), 5000))]).catch(() => null);
  }

  // ---------- page ----------

  function chooser() {
    const opts = Object.entries(COURSES).map(([k, c]) => `<option value="${k}"${k === courseKey ? " selected" : ""}>${esc(c.name)}</option>`).join("");
    return `<label class="daily-course">Predmet a lekcia: <select>${opts}</select></label>`;
  }

  async function render() {
    const c = COURSES[courseKey];
    document.body.className = c.body;
    root.innerHTML = `${chooser()}<p class="daily-date">${esc(skDay(today))}${isToday ? "" : ` · <a href="?kurz=${courseKey}">späť na dnešok</a>`}</p>
      <div class="daily-set"><p>Pripravujem otázky…</p></div>`;
    root.querySelector("select").addEventListener("change", (e) => {
      courseKey = e.target.value;
      try { localStorage.setItem("daily-kurz", courseKey); } catch (err) { /* private mode */ }
      history.replaceState(null, "", "?kurz=" + courseKey + (isToday ? "" : "&den=" + isoDay(today)));
      render();
    });
    const box = root.querySelector(".daily-set");

    let bank, hist;
    try {
      [bank, hist] = await Promise.all([loadBank(c), waitForHistory()]);
    } catch (e) {
      box.innerHTML = `<p>Otázky sa nepodarilo načítať. Skontroluj pripojenie na internet a obnov stránku.</p>`;
      return;
    }
    if (COURSES[courseKey] !== c) return; // the course was changed while loading
    const set = pickSet(c, bank, historyBefore(hist));
    const reviews = set.filter((x) => x.review).length;

    const quiz = document.createElement("div");
    quiz.className = "quiz";
    if (c.inputLang) quiz.dataset.inputLang = c.inputLang;
    quiz.dataset.quizId = `daily.html?kurz=${courseKey}&den=${isoDay(today)}`;
    quiz.dataset.title = `Dnešná úloha · ${c.name} · ${today.toLocaleDateString("sk-SK")}`;
    quiz.innerHTML = set.map((x) => x.html).join("");
    quiz.querySelectorAll(".quiz-q").forEach((q, i) => {
      const p = q.querySelector("p");
      const item = set[i];
      if (p) p.insertAdjacentHTML("afterbegin", `${i + 1}. ${item.review ? '<span class="daily-review">🔁 opakovanie</span> ' : ""}`);
    });
    box.innerHTML = `<p class="meta">Otázky z banky s ${bank.length} otázkami${c.verbs ? ` a ${GENERATED_PER_DAY} nových tvarov slovies` : ""}.
      ${hist === null ? "Prihlás sa, aby sa výsledky ukladali a chybné otázky sa ti neskôr vrátili na zopakovanie."
        : reviews === 1 ? "Vracia sa 1 otázka, ktorá ti naposledy nevyšla."
        : reviews ? `${reviews <= 4 ? "Vracajú sa" : "Vracia sa"} ${reviews} ${reviews <= 4 ? "otázky" : "otázok"}, ktoré ti naposledy nevyšli.` : ""}</p>`;
    box.append(quiz);
    window.studyHub.setupQuiz(quiz);
    if ("speechSynthesis" in window) quiz.querySelectorAll(".say").forEach(window.studyHub.setupSay);
    setupRounds(quiz);
  }

  // ---------- rounds of 10 with a checkpoint card after each ----------

  const PRAISE = [
    [10, ["Bez jedinej chyby, výborne!", "Desať z desiatich, si hviezda!", "Perfektné kolo!"]],
    [8, ["Výborne, skoro bez chyby!", "Veľmi pekné kolo!", "Super, len tak ďalej!"]],
    [6, ["Dobrá práca!", "Pekne, väčšina je správne.", "Ide ti to, pokračuj!"]],
    [0, ["Nevzdávaj sa, ďalšie kolo pôjde lepšie.", "Chyby k učeniu patria. Pozri si vysvetlenia a ide sa ďalej!", "Každá odpoveď ťa niečo naučí. Skús ďalšie kolo!"]],
  ];
  const ORDINAL = ["Prvé", "Druhé", "Tretie"];
  let onAnswer = null;

  function setupRounds(quiz) {
    const qs = [...quiz.querySelectorAll(".quiz-q")];
    const rounds = Math.ceil(qs.length / ROUND);
    const cards = [];
    const roundOf = (n) => Math.floor((n - 1) / ROUND); // n = 1-based question number
    const show = (r) => qs.forEach((q, i) => { if (roundOf(i + 1) === r) q.hidden = false; });
    const reset = () => {
      qs.forEach((q, i) => { q.hidden = roundOf(i + 1) > 0; });
      cards.forEach((c) => c.remove());
      cards.length = 0;
    };
    reset();

    if (onAnswer) document.removeEventListener("study:answer", onAnswer);
    onAnswer = (e) => {
      const d = e.detail;
      if (d.quiz !== quiz.dataset.quizId) return;
      const last = d.answers[d.answers.length - 1];
      if (!last) return;
      const r = roundOf(last.q);
      const inRound = d.answers.filter((x) => roundOf(x.q) === r);
      const size = Math.min(ROUND, qs.length - r * ROUND);
      if (inRound.length !== size || cards[r]) return;
      const right = inRound.filter((x) => x.right).length;
      const options = PRAISE.find(([min]) => Math.round((10 * right) / size) >= min)[1];
      const praise = options[Math.floor(Math.random() * options.length)];
      const finished = r === rounds - 1;
      const pctDone = Math.round((100 * (r + 1)) / rounds);
      const card = document.createElement("div");
      card.className = "daily-checkpoint";
      card.setAttribute("role", "status");
      card.innerHTML = `<p class="daily-cp-title">${finished ? "🏆 Dnešná úloha je hotová!" : `🎉 ${ORDINAL[r] || r + 1 + "."} kolo hotové!`}</p>
        <p><strong>${right} / ${size} správne</strong> – ${esc(praise)}</p>
        <div class="daily-cp-bar" aria-hidden="true"><span style="width:${pctDone}%"></span></div>
        <p class="meta">${(r + 1) * ROUND > qs.length ? qs.length : (r + 1) * ROUND} / ${qs.length} otázok${finished
          ? ` · spolu ${d.correct} / ${d.total} správne. Zajtra ťa čaká nová sada.`
          : rounds - r - 1 === 1 ? " · ešte posledné kolo do cieľa." : ` · ešte ${rounds - r - 1} kolá do cieľa.`}</p>
        ${finished ? "" : `<button type="button" class="daily-cp-btn">Pokračovať na ${ORDINAL[r + 1]?.toLowerCase() || r + 2 + "."} kolo →</button>
          <p class="meta">Na dnes stačí? Aj to je v poriadku, výsledok sa uloží.</p>`}`;
      qs[Math.min(qs.length, (r + 1) * ROUND) - 1].after(card);
      cards[r] = card;
      card.querySelector("button")?.addEventListener("click", (ev) => {
        ev.target.remove();
        card.querySelector(".meta:last-child")?.remove();
        show(r + 1);
        qs[(r + 1) * ROUND]?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      card.scrollIntoView({ behavior: "smooth", block: "center" });
    };
    document.addEventListener("study:answer", onAnswer);
    quiz.querySelector(".quiz-reset")?.addEventListener("click", reset);
  }

  const start = () => (window.studyHub ? render() : document.addEventListener("DOMContentLoaded", render, { once: true }));
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
