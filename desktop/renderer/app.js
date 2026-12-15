// Summer 데스크메이트: reads and writes the same Supabase rows as the planner (public.items).
// Kinds it uses: tasks (no kind / "task"), routines and 할 것 ("routine", "later"), exams (read only),
// "dday" and one "deskmate" row (memo, motto). Task timers, routine logs and 할 것 checks are written
// exactly the way the planner writes them, so both apps can be used side by side.
(function () {
  "use strict";
  const CFG = window.PLANNER_CONFIG;
  const desk = window.desk || { get: async () => ({ pinned: true, opacity: 1, autostart: false, version: "dev" }), pin() {}, opacity() {}, minimize() {}, close() {}, autostart() {}, open: (u) => window.open(u) };
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
  const diffDays = (a, b) => Math.round((parse(a) - parse(b)) / 86400000);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const newId = (p) => (p || "t") + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const WD = "일월화수목금토";
  const hm = (d) => pad(d.getHours()) + ":" + pad(d.getMinutes());
  function lsGet(k, def) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  const K = { items: "desk.items.v1", outbox: "desk.outbox.v1", pulled: "desk.pulled.v2", settings: "desk.psettings.v1", prefs: "desk.prefs.v1" };
  const DESK_ID = "deskmate";
  const KINDS = ["task", "exam", "dday", "deskmate", "routine", "later"];
  const keep = (d) => d && !d.purged && (!d.kind || KINDS.includes(d.kind));

  // ================= state =================
  let items = new Map(Object.entries(lsGet(K.items, {})));
  let outbox = lsGet(K.outbox, {});
  for (const [id, d] of Object.entries(outbox)) items.set(id, d);
  let psettings = lsGet(K.settings, {});           // the planner's settings (read only here)
  let prefs = Object.assign({ theme: "strawberry", cheer: true, tab: "todo" }, lsGet(K.prefs, {}));
  let sb = null, uid = null, email = "";
  let lastSaved = null, lastError = null, flushing = false, pulling = false, pullAgain = false;
  let flushTimer = null, pullTimer = null;

  const dayStartH = () => { const v = psettings && psettings.dayStart; return typeof v === "number" && v >= 0 && v <= 8 ? v : 0; };
  const today = () => ymd(new Date(Date.now() - dayStartH() * 3600000));
  const isEarly = (t) => !!t && Number(t.slice(0, 2)) < dayStartH();
  const sortTime = (t) => isEarly(t) ? String(Number(t.slice(0, 2)) + 24) + t.slice(2) : t;
  const cats = () => (psettings.categories || []).filter((c) => c && c.id);
  const catOf = (it) => (it && it.categoryId && cats().find((x) => x.id === it.categoryId)) || null;
  // the planner's 과목/category as a small coloured label; falls back to a dot when it has no name
  const catTag = (it) => {
    const c = catOf(it); if (!c) return "";
    const col = /^#[0-9a-fA-F]{6}$/.test(c.color) ? c.color : "#c9a3b0";
    return c.name ? '<span class="cat" style="--c:' + col + '">' + esc(c.name) + "</span>" : '<span class="dot" style="background:' + col + '"></span>';
  };
  const catOptions = (selId) => '<option value="">과목 없음</option>' + cats().map((c) => '<option value="' + esc(c.id) + '"' + (c.id === selId ? " selected" : "") + ">" + esc(c.name || "(이름 없음)") + "</option>").join("");
  const isTask = (d) => !d.kind || d.kind === "task";
  const live = (d) => !d.deleted && !d.purged;
  const all = (pred) => [...items.entries()].filter(([, d]) => live(d) && pred(d)).map(([id, d]) => Object.assign({ id }, d));
  const deskRow = () => items.get(DESK_ID) || { kind: "deskmate", memo: "", motto: "", featured: "", createdAt: Date.now(), deleted: false };

  function savePrefs() { lsSet(K.prefs, prefs); }
  function persist() { lsSet(K.items, Object.fromEntries(items)); lsSet(K.outbox, outbox); updateStatus(); }

  // ================= saving =================
  function commit(id, data) {
    data.updatedAt = Date.now();
    items.set(id, data);
    outbox[id] = data;
    persist();
    scheduleFlush();
  }
  function scheduleFlush(d) { clearTimeout(flushTimer); flushTimer = setTimeout(flush, d == null ? 500 : d); }
  const isNetErr = (e) => !navigator.onLine || /fetch|network|load failed|timeout/i.test(String(e && (e.message || e)));
  async function flush() {
    if (!sb || !uid || flushing || !navigator.onLine) { updateStatus(); return; }
    const snap = Object.entries(outbox);
    if (!snap.length) { updateStatus(); return; }
    flushing = true; updateStatus();
    let failed = false;
    try {
      const rows = snap.map(([id, data]) => ({ user_id: uid, id, data, updated_at: Math.round(data.updatedAt || Date.now()) }));
      const { error } = await sb.from("items").upsert(rows);
      if (error) throw error;
      for (const [id, d] of snap) if (outbox[id] === d) delete outbox[id];
      lsSet(K.outbox, outbox);
      lastError = null; lastSaved = new Date();
    } catch (e) {
      failed = true;
      lastError = isNetErr(e) ? "offline" : "server";
      console.warn("flush", e);
    }
    flushing = false;
    updateStatus();
    if (Object.keys(outbox).length) scheduleFlush(failed ? 10000 : 600);
  }

  // ================= loading =================
  function schedulePull(d) { clearTimeout(pullTimer); pullTimer = setTimeout(pull, d == null ? 300 : d); }
  async function pull() {
    if (!sb || !uid || !navigator.onLine) { updateStatus(); return; }
    if (pulling) { pullAgain = true; return; }
    pulling = true;
    try {
      const mark = lsGet(K.pulled, null);
      // re-read a few seconds of overlap so a late commit is never skipped
      let since = mark && mark.uid === uid ? new Date(Date.parse(mark.ts) - 5000).toISOString() : "1970-01-01T00:00:00.000Z";
      let changed = false;
      for (;;) {
        const { data, error } = await sb.from("items").select("id,data,server_ts").gt("server_ts", since).order("server_ts", { ascending: true }).limit(1000);
        if (error) throw error;
        for (const r of data) {
          since = r.server_ts;
          if (outbox[r.id]) continue;
          if (!keep(r.data)) { if (items.delete(r.id)) changed = true; continue; }
          const cur = items.get(r.id);
          if (!cur || JSON.stringify(cur) !== JSON.stringify(r.data)) { items.set(r.id, r.data); changed = true; }
        }
        if (data.length < 1000) break;
      }
      const s = await sb.from("settings").select("data").maybeSingle();
      if (!s.error && s.data && s.data.data) {
        const d = s.data.data, arr = (x) => (Array.isArray(x) ? x : []);
        // only what the desk mate shows; it never writes the planner's settings
        const next = {
          dayStart: d.dayStart, categories: arr(d.categories), sort: d.sort || "datetime",
          classes: arr(d.classes).filter((c) => c && c.id).map((c) => ({ id: String(c.id), name: String(c.name || ""), place: String(c.place || ""), categoryId: String(c.categoryId || ""),
            slots: arr(c.slots).filter((x) => x && x.day >= 0 && x.day <= 6 && /^\d\d:\d\d$/.test(x.start) && /^\d\d:\d\d$/.test(x.end)).map((x) => ({ day: Number(x.day), start: x.start, end: x.end })) })),
          terms: (arr(d.terms).length ? arr(d.terms) : d.term && (d.term.start || d.term.end) ? [{ id: "t1", start: d.term.start, end: d.term.end }] : [])
            .filter((t) => t && t.id).map((t) => ({ start: /^\d{4}-\d\d-\d\d$/.test(t.start) ? t.start : "", end: /^\d{4}-\d\d-\d\d$/.test(t.end) ? t.end : "" })),
          focus: d.focus && typeof d.focus.start === "number" ? { categoryId: String(d.focus.categoryId || ""), start: d.focus.start } : null,
        };
        if (JSON.stringify(next) !== JSON.stringify(psettings)) { psettings = next; lsSet(K.settings, psettings); changed = true; }
      }
      lsSet(K.pulled, { uid, ts: since });
      if (lastError === "offline") lastError = null;
      if (!lastSaved) lastSaved = new Date();
      if (changed) { lsSet(K.items, Object.fromEntries(items)); render(); }
    } catch (e) {
      if (isNetErr(e)) lastError = "offline";
      console.warn("pull", e);
    }
    pulling = false;
    updateStatus();
    if (pullAgain) { pullAgain = false; schedulePull(200); }
  }

  function updateStatus() {
    const el = $("#status"), n = Object.keys(outbox).length;
    let cls = "", txt;
    if (!uid) txt = "로그인 필요";
    else if (!navigator.onLine || lastError === "offline") { cls = "warn"; txt = n ? "오프라인 · " + n + "건 대기" : "오프라인"; }
    else if (lastError === "server") { cls = "bad"; txt = "저장 실패 · 다시 시도 중"; }
    else if (n || flushing) txt = "저장 중…";
    else { cls = "ok"; txt = lastSaved ? "저장됨 · " + hm(lastSaved) : "연결됨"; }
    el.className = "status " + cls;
    el.lastElementChild.textContent = txt;
  }

  // ================= toast =================
  let toastT = null;
  function toast(msg, act, fn) {
    $("#toastMsg").textContent = msg;
    const b = $("#toastAct");
    b.textContent = act || ""; b.hidden = !act;
    b.onclick = () => { $("#toast").hidden = true; if (fn) fn(); };
    $("#toast").hidden = false;
    clearTimeout(toastT);
    toastT = setTimeout(() => { $("#toast").hidden = true; }, 5000);
  }

  // ================= header: mascot + cheer =================
  const CHEERS = [
    "작은 일도 해낸 거야, 대단해!", "오늘도 천천히, 하나씩", "한 개 했으면 칭찬받아야지!", "조금 느려도 꼭 도착해",
    "물 한 잔 마시고 하자~", "지금 하는 거, 충분히 잘하고 있어", "어깨 한 번 쭉 펴 볼까?", "끝까지 안 해도 시작하면 반이야",
    "오늘의 나도 응원해", "쉬는 것도 할 일이야", "딱 5분만 해 보자!", "멋진 하루 만드는 중",
  ];
  let cheerI = Math.floor(Date.now() / 3600000) % CHEERS.length;
  function drawHeader() {
    const t = today(), list = all(isTask).filter((d) => d.date === t);
    const allDone = list.length > 0 && list.every((d) => d.done);
    const h = new Date().getHours();
    const sleepy = h >= 1 && h < 5;
    const mood = allDone ? "happy" : sleepy ? "sleepy" : "idle";
    const m = $("#mascot");
    if (m.dataset.mood !== mood) { m.innerHTML = window.mascotSVG(mood); m.dataset.mood = mood; }
    let line;
    if (!prefs.cheer) { const d = new Date(); line = (d.getMonth() + 1) + "월 " + d.getDate() + "일 " + WD[d.getDay()] + "요일"; }
    else if (allDone) line = "오늘 할 일 끝! 정말 대단해";
    else if (sleepy) line = "이제 그만 자러 가자…";
    else line = CHEERS[cheerI];
    $("#cheer").innerHTML = esc(line) + (prefs.cheer ? ' <span class="star">★</span>' : "");
  }
  $("#mascot").addEventListener("click", () => {
    cheerI = (cheerI + 1) % CHEERS.length;
    const m = $("#mascot"); m.classList.remove("bounce"); void m.offsetWidth; m.classList.add("bounce");
    drawHeader();
  });

  // ================= tabs =================
  function showTab(tab) {
    if (!uid) tab = "login";
    prefs.tab = tab === "login" ? prefs.tab : tab; savePrefs();
    $$(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    $$(".pane").forEach((p) => { p.hidden = p.id !== (tab === "login" ? "login" : "p-" + tab); });
    $("#body").scrollTop = 0;
    if (tab === "set") drawSettings();
  }
  $("#tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) showTab(b.dataset.tab); });
  const curTab = () => { const p = $$(".pane").find((x) => !x.hidden); return p ? p.id.replace(/^p-/, "") : ""; };

  // ================= to-dos =================
  let sel = null; // shown day; null = today
  const shownDay = () => sel || today();
  // "3시 회의", "오후 3시 30분 회의", "15:00 회의", "회의 2시 반"
  function parseTime(raw) {
    const m = raw.match(/(오전|오후|아침|저녁|밤|새벽)?\s*(?<!\d)(\d{1,2})(?:\s*:\s*(\d{2})|\s*시(?:\s*(\d{1,2})\s*분|\s*(반))?)(?!\d)/);
    if (!m) return null;
    let h = Number(m[2]);
    const min = m[3] != null ? Number(m[3]) : m[4] != null ? Number(m[4]) : m[5] ? 30 : 0;
    if (h > 29 || min > 59) return null;
    const ap = m[1];
    if (ap === "오후" || ap === "저녁" || ap === "밤") { if (h < 12) h += 12; }
    else if (ap === "오전" || ap === "아침" || ap === "새벽") { if (h === 12) h = 0; }
    else if (m[3] == null && h >= 1 && h <= 7) h += 12;   // "3시" means the afternoon
    const title = (raw.slice(0, m.index) + raw.slice(m.index + m[0].length)).replace(/\s+/g, " ").trim();
    // 24:00-29:59 stay as written: "25:00" = 1 a.m. at the end of that day, like the planner
    return { time: pad(h) + ":" + pad(min), title: title || raw.trim() };
  }
  function upcoming() {
    const t = today();
    const dd = all((d) => d.kind === "dday" && d.date && d.date >= t).map((d) => Object.assign({ src: "dday" }, d));
    const ex = all((d) => d.kind === "exam" && d.date && d.date >= t).map((d) => Object.assign({ src: "exam" }, d));
    return dd.concat(ex).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : (a.time || "") < (b.time || "") ? -1 : 1));
  }
  const EXAM = { exam: "시험", assignment: "과제", quiz: "퀴즈", presentation: "발표" };
  const ddTitle = (x) => x.src === "exam" || x.kind === "exam" ? (EXAM[x.examType] || "시험") + " · " + (x.title || "") : x.title || "";
  const ddLabel = (date) => { const n = diffDays(date, today()); return n === 0 ? "D-DAY" : n > 0 ? "D-" + n : "D+" + -n; };
  function featuredDD() {
    const up = upcoming(), f = deskRow().featured;
    return up.find((x) => x.id === f) || up[0] || null;
  }
  function untilText(ms) {
    const m = Math.max(0, Math.round(ms / 60000));
    if (m < 60) return m + "분 남음";
    return Math.floor(m / 60) + "시간" + (m % 60 ? " " + (m % 60) + "분" : "") + " 남음";
  }
  function drawChips() {
    const f = featuredDD();
    let a = f ? '<button type="button" class="chip" data-go="dday"><small>' + esc(ddTitle(f)) + "</small><b>" + ddLabel(f.date) + "</b></button>"
      : '<button type="button" class="chip empty" data-go="dday"><small>D-day</small><b>기다리는 날 추가</b></button>';
    const t = today(), now = new Date();
    // today's open to-dos, including last night's 24:00+ ones that are still ahead (e.g. 25:00 after midnight)
    const open = buckets(t).open;
    const next = open.filter((d) => d.time && whenTs(d) >= now.getTime()).sort((x, y) => whenTs(x) - whenTs(y))[0];
    let b;
    if (next) {
      b = '<div class="chip"><small>' + esc(next.time + " " + (next.title || "")) + "</small><b>" + untilText(whenTs(next) - now.getTime()) + "</b></div>";
    } else {
      const left = open.length;
      b = '<div class="chip' + (left ? "" : " empty") + '"><small>오늘</small><b>' + (left ? "남은 일 " + left + "개" : "남은 일 없음") + "</b></div>";
    }
    $("#chips").innerHTML = a + b;
  }
  $("#chips").addEventListener("click", (e) => { const b = e.target.closest("[data-go]"); if (b) showTab(b.dataset.go); });

  // ---- the planner's helpers, same rules (index.html) ----
  const toMin = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  const dayMin = (t) => { const [h, m] = t.split(":").map(Number); return (h < dayStartH() ? h + 24 : h) * 60 + m; };
  const nowDayMin = () => { const n = new Date(); return (n.getHours() < dayStartH() ? n.getHours() + 24 : n.getHours()) * 60 + n.getMinutes(); };
  const weekStart = (s) => { const d = parse(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return ymd(d); };
  const monthEnd = (y, m) => ymd(new Date(y, m, 0));
  const shortD = (d) => Number(d.slice(5, 7)) + "/" + Number(d.slice(8, 10));
  const dayOf = (ts) => ymd(new Date(ts - dayStartH() * 3600000));
  const fmtDur = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return h ? h + ":" + pad(m) + ":" + pad(x) : m + ":" + pad(x); };
  const fmtMin = (ms) => { const m = Math.round(ms / 60000); if (m < 1) return "1분 미만"; return m >= 60 ? Math.floor(m / 60) + "시간" + (m % 60 ? " " + (m % 60) + "분" : "") : m + "분"; };
  const validTerms = () => (psettings.terms || []).filter((t) => t.start || t.end);
  const inTerm = (d) => { const ts = validTerms(); return !ts.length || ts.some((t) => (!t.start || d >= t.start) && (!t.end || d <= t.end)); };
  function whenTs(it) {
    if (!it.date || !it.time) return null;
    const [y, m, d] = it.date.split("-").map(Number), [hh, mm] = it.time.split(":").map(Number);
    return new Date(y, m - 1, d + (isEarly(it.time) ? 1 : 0), hh, mm).getTime();
  }
  // planner sort setting: 날짜·시간순 / 마감 임박순 / 등록순 / 직접 정렬
  const ord = (it) => (typeof it.order === "number" ? it.order : it.createdAt || 0);
  const cmpTask = (a, b) => {
    const s = psettings.sort;
    if (s === "created") return (a.createdAt || 0) - (b.createdAt || 0);
    if (s === "manual") return ord(a) - ord(b);
    if (s === "due") { const x = a.due || "9999-12-31", y = b.due || "9999-12-31"; if (x !== y) return x < y ? -1 : 1; }
    const ka = (a.date || "9999-12-31") + " " + (sortTime(a.time) || "99:99"), kb = (b.date || "9999-12-31") + " " + (sortTime(b.time) || "99:99");
    if (ka !== kb) return ka < kb ? -1 : 1;
    return (a.createdAt || 0) - (b.createdAt || 0);
  };
  const doneOn = (it) => (it.doneAt ? dayOf(it.doneAt) : "");
  // last night's 24:00+ to-dos (e.g. 27:00) stay in today until a few hours after their time
  const tonight = (i, t) => i.date === addDays(t, -1) && i.time && i.time >= "24:00" && Date.now() < whenTs(i) + 3 * 3600000;
  function buckets(d) {
    const t = today(), list = all(isTask);
    if (d !== t) return { late: [], open: list.filter((i) => !i.done && i.date === d).sort(cmpTask), done: list.filter((i) => i.done && i.date === d).sort((a, b) => (a.doneAt || 0) - (b.doneAt || 0)) };
    return {
      late: list.filter((i) => !i.done && i.date && i.date < t && !tonight(i, t)).sort(cmpTask),
      open: list.filter((i) => !i.done && (i.date === t || tonight(i, t))).sort(cmpTask),
      done: list.filter((i) => i.done && doneOn(i) === t).sort((a, b) => (a.doneAt || 0) - (b.doneAt || 0)),
    };
  }
  function dueChip(it) {
    if (!it.due) return "";
    if (it.done) return '<span class="due">마감 ' + shortD(it.due) + "</span>";
    const n = diffDays(it.due, today());
    if (n < 0) return '<span class="due alert">마감 ' + -n + "일 지남</span>";
    if (n === 0) return '<span class="due alert">오늘 마감</span>';
    if (n === 1) return '<span class="due alert">내일 마감</span>';
    return '<span class="due">마감 D-' + n + "</span>";
  }

  // ---- 수업 (timetable from the planner's settings) ----
  function classesOn(d) {
    if (!inTerm(d)) return [];
    const wd = parse(d).getDay(), out = [];
    for (const c of psettings.classes || []) for (const sl of c.slots) if (sl.day === wd) out.push({ c, sl });
    return out.sort((a, b) => (a.sl.start < b.sl.start ? -1 : 1));
  }
  const courseColor = (c) => { const cat = catOf(c); return cat && /^#[0-9a-fA-F]{6}$/.test(cat.color) ? cat.color : "#d6d6d6"; };
  function drawClasses() {
    const d = shownDay(), list = classesOn(d), el = $("#classes");
    el.hidden = !list.length;
    if (!list.length) return;
    const nowM = nowDayMin(), isT = d === today();
    el.innerHTML = '<div class="sechead"><b>' + (isT ? "오늘 수업" : "수업") + "</b><span>" + list.length + "</span></div>" +
      '<div class="cls">' + list.map(({ c, sl }) => {
        const st = isT ? (toMin(sl.end) < nowM ? " past" : toMin(sl.start) <= nowM ? " now" : "") : "";
        return '<span class="cl' + st + '" style="--c:' + courseColor(c) + '"><b>' + sl.start + "</b>" + esc(c.name || "수업") + (c.place ? '<small> · ' + esc(c.place) + "</small>" : "") + "</span>";
      }).join("") + "</div>";
  }

  // ---- 루틴 (kind "routine": log[day] = "full" | "min") ----
  const ANCHORS = [
    { k: "wake", name: "일어나서", from: 4, to: 10 }, { k: "leave", name: "나가기 전", from: 6, to: 12 },
    { k: "lunch", name: "점심 먹고", from: 11, to: 15 }, { k: "desk", name: "책상에 앉으면", from: 9, to: 24 },
    { k: "afterclass", name: "수업 끝나고", from: 12, to: 20 }, { k: "evening", name: "저녁에", from: 17, to: 23 },
    { k: "bed", name: "자기 전", from: 21, to: 28 }, { k: "time", name: "시간 정해서" },
  ];
  function anchorOrder(r) {
    if (r.anchor === "time" && r.time) return toMin(r.time);
    const a = ANCHORS.find((x) => x.k === r.anchor) || ANCHORS[3];
    return a.from * 60;
  }
  const anchorLabel = (r) => (r.anchor === "time" ? r.time || "시간 미정" : (ANCHORS.find((x) => x.k === r.anchor) || {}).name || "");
  const routines = () => all((d) => d.kind === "routine").sort((a, b) => anchorOrder(a) - anchorOrder(b) || (a.createdAt || 0) - (b.createdAt || 0));
  function scheduledOn(r, d) {
    if (r.paused) return false;
    if (!(r.days || [0, 1, 2, 3, 4, 5, 6]).includes(parse(d).getDay())) return false;
    if (r.season === "term") return inTerm(d);
    if (r.season === "break") return validTerms().length > 0 && !inTerm(d);
    return true;
  }
  const doneOnDay = (r, d) => (r.log || {})[d] || "";
  function isNow(r) {
    const now = new Date(), h = now.getHours() + (now.getHours() < dayStartH() ? 24 : 0), m = nowDayMin();
    if (r.anchor === "time") { if (!r.time) return false; const t = dayMin(r.time); return m >= t - 30 && m <= t + 90; }
    const a = ANCHORS.find((x) => x.k === r.anchor); return !!a && h >= a.from && h < a.to;
  }
  function setRoutineDone(id, d, val) {
    const r = items.get(id); if (!r) return;
    const log = Object.assign({}, r.log || {});
    if (val) log[d] = val; else delete log[d];
    const keys = Object.keys(log).sort(); while (keys.length > 400) delete log[keys.shift()];
    commit(id, Object.assign({}, r, { log }));
  }
  function drawRoutines() {
    const t = today(), el = $("#routines");
    const list = shownDay() === t ? routines().filter((r) => scheduledOn(r, t)) : [];
    el.hidden = !list.length;
    if (!list.length) return;
    const done = list.filter((r) => doneOnDay(r, t)).length;
    const firstNow = list.find((r) => !doneOnDay(r, t) && isNow(r));
    el.innerHTML = '<div class="sechead"><b>오늘 루틴</b><span>' + done + " / " + list.length + "</span></div>" +
      '<ul class="mini-list">' + list.map((r) => {
        const st = doneOnDay(r, t), now = firstNow && firstNow.id === r.id;
        return '<li class="mi' + (st ? " " + st : "") + (now ? " now" : "") + '" data-rt="' + esc(r.id) + '">' +
          '<button type="button" class="check" data-rc="full" aria-label="' + esc(r.title) + (st === "full" ? " 체크 해제" : " 했음") + '">' + CHECK + "</button>" +
          '<span class="mt"><span class="ttl">' + esc(r.title) + '</span><small>' + (now ? '<em>지금</em>' : "") + esc(anchorLabel(r)) + (r.min ? " · 최소: " + esc(r.min) : "") + "</small></span>" +
          (r.min ? '<button type="button" class="minbtn" data-rc="min" aria-pressed="' + (st === "min") + '">최소만</button>' : "") + "</li>";
      }).join("") + "</ul>" + (done === list.length ? '<p class="alldone">오늘 루틴 다 했어요 ✓</p>' : "");
  }
  $("#routines").addEventListener("click", (e) => {
    const b = e.target.closest("[data-rc]"); if (!b) return;
    const id = b.closest("[data-rt]").dataset.rt, t = today(), r = items.get(id); if (!r) return;
    const cur = (r.log || {})[t] || "";
    if (b.dataset.rc === "full") { setRoutineDone(id, t, cur === "full" ? "" : "full"); if (cur !== "full") bounce(); }
    else setRoutineDone(id, t, cur === "min" ? "" : "min");
    render();
  });

  // ---- 할 것 (kind "later": something to do within a period) ----
  function termRange(t, which) {
    const ts = validTerms().filter((x) => x.start && x.end).sort((a, b) => a.start.localeCompare(b.start));
    if (!ts.length) return null;
    const cur = ts.find((x) => t >= x.start && t <= x.end), next = ts.find((x) => x.start > t);
    if (which === "term") { const x = cur || next; return x ? { start: x.start, end: x.end } : null; }
    if (cur) { const after = ts.find((x) => x.start > cur.end); return { start: addDays(cur.end, 1), end: after ? addDays(after.start, -1) : "" }; }
    const prev = ts.filter((x) => x.end < t).pop();
    return { start: prev ? addDays(prev.end, 1) : t, end: next ? addDays(next.start, -1) : "" };
  }
  function laterRange(x) {
    const p = x.period || {};
    if ((p.type === "break" || p.type === "term") && !p.start && !p.end) {
      const r = termRange(dayOf(x.createdAt || Date.now()), p.type) || termRange(today(), p.type);
      if (r) return r;
    }
    return { start: p.start || "", end: p.end || "" };
  }
  function laterState(x, t) {
    t = t || today();
    const r = laterRange(x);
    if (!r.start && !r.end) return "someday";
    if (r.end && r.end < t) return "late";
    if (r.start && r.start > t) return "soon";
    return "now";
  }
  function periodLabel(p) {
    if (!p) return "언젠가";
    const t = today();
    if (p.type === "week" && p.start) { const ws = weekStart(t); return p.start === ws ? "이번 주" : p.start === addDays(ws, 7) ? "다음 주" : shortD(p.start) + " 주"; }
    if (p.type === "month" && p.start && p.end && p.start.slice(0, 7) === t.slice(0, 7) && p.start.slice(8) === "01" && p.end === monthEnd(Number(t.slice(0, 4)), Number(t.slice(5, 7)))) return "이번 달";
    if (p.label) return p.label;
    if (p.start && p.end) return (p.start === t ? "" : shortD(p.start)) + "~" + shortD(p.end);
    return p.end ? "~" + shortD(p.end) : p.start ? shortD(p.start) + "~" : "언젠가";
  }
  function laterTag(x) {
    const st = laterState(x), r = laterRange(x), lbl = esc(periodLabel(x.period));
    if (st === "late") return '<span class="due alert">' + lbl + " · 기간 지남</span>";
    if (st === "now" && r.end) { const n = diffDays(r.end, today()); if (n <= 7) return '<span class="due' + (n <= 1 ? " alert" : "") + '">' + lbl + " · " + (n === 0 ? "오늘까지" : "D-" + n) + "</span>"; }
    return '<span class="due">' + lbl + "</span>";
  }
  let laterOpen = false;
  function drawLater() {
    const t = today(), el = $("#later");
    const byCreated = (a, b) => (a.createdAt || 0) - (b.createdAt || 0);
    const laterSort = (a, b) => { const ra = laterRange(a), rb = laterRange(b); return (ra.end || "9999").localeCompare(rb.end || "9999") || (ra.start || "").localeCompare(rb.start || "") || byCreated(a, b); };
    const late = (x) => (laterState(x, t) === "late" ? 0 : 1);
    const l = shownDay() === t ? all((d) => d.kind === "later" && !d.done).filter((x) => { const s = laterState(x, t); return s === "now" || s === "late"; }).sort((a, b) => late(a) - late(b) || laterSort(a, b)) : [];
    el.hidden = !l.length;
    if (!l.length) return;
    const show = laterOpen ? l : l.slice(0, 3);
    el.innerHTML = '<div class="sechead"><b>기간 안에 할 것</b><span>' + l.length + "</span></div>" +
      '<ul class="mini-list">' + show.map((x) => '<li class="mi" data-lt="' + esc(x.id) + '"><button type="button" class="check" data-ltp="chk" aria-label="' + esc(x.title) + ' 완료">' + CHECK + '</button><span class="mt"><span class="ttl">' + esc(x.title) + "</span></span>" + laterTag(x) + "</li>").join("") + "</ul>" +
      (l.length > 3 ? '<button type="button" class="more" data-ltp="more">' + (laterOpen ? "접기" : "+" + (l.length - 3) + "개 더") + "</button>" : "");
  }
  $("#later").addEventListener("click", (e) => {
    const b = e.target.closest("[data-ltp]"); if (!b) return;
    if (b.dataset.ltp === "more") { laterOpen = !laterOpen; drawLater(); return; }
    const id = b.closest("[data-lt]").dataset.lt, x = items.get(id); if (!x) return;
    commit(id, Object.assign({}, x, { done: true, doneAt: Date.now() }));
    bounce();
    toast("완료", "되돌리기", () => { commit(id, Object.assign({}, items.get(id) || x, { done: false, doneAt: null })); render(); });
    render();
  });

  // ---- task timer (same fields as the planner: timerStart, timerActive, spent, sessions) ----
  function activeItem() {
    let best = null;
    for (const [id, d] of items) {
      if (d.deleted || d.done || !(d.timerActive || d.timerStart)) continue;
      const k = d.timerStart || d.timerActiveAt || 0;
      if (!best || k > best.k) best = Object.assign({ id, k }, d);
    }
    return best;
  }
  const elapsed = (it) => (it.spent || 0) + (it.timerStart ? Math.max(0, Date.now() - it.timerStart) : 0);
  function closeRun(d, now) {
    if (!d.timerStart) return {};
    const sessions = (Array.isArray(d.sessions) ? d.sessions : []).concat([{ s: d.timerStart, e: now }]).slice(-400);
    return { spent: (d.spent || 0) + now - d.timerStart, timerStart: null, sessions };
  }
  function startTimer(id) {
    if (psettings.focus) { toast("플래너에서 과목 집중 타이머가 돌아가고 있어요. 그걸 먼저 멈춰 주세요"); return; }
    const now = Date.now();
    for (const [oid, d] of items) {
      if (oid === id || !(d.timerStart || d.timerActive)) continue;
      commit(oid, Object.assign({}, d, closeRun(d, now), { timerStart: null, timerActive: false }));
    }
    commit(id, Object.assign({}, items.get(id), { timerStart: now, timerActive: true, timerActiveAt: now }));
  }
  const pauseTimer = (id) => { const d = items.get(id); if (d && d.timerStart) commit(id, Object.assign({}, d, closeRun(d, Date.now()))); };
  const stopTimer = (id) => { const d = items.get(id); if (d) commit(id, Object.assign({}, d, closeRun(d, Date.now()), { timerStart: null, timerActive: false })); };
  function finishTimer(id) {
    const d = items.get(id); if (!d) return;
    const now = Date.now(), run = closeRun(d, now), spent = run.spent != null ? run.spent : d.spent || 0;
    commit(id, Object.assign({}, d, run, { timerStart: null, timerActive: false, done: true, doneAt: now }));
    bounce();
    toast("완료 · " + fmtMin(spent));
  }
  function drawTimer() {
    const a = activeItem(), el = $("#timerbar");
    el.hidden = !a;
    if (!a) return;
    const goal = a.timerGoal ? a.timerGoal * 60000 : 0, ms = elapsed(a);
    el.classList.toggle("paused", !a.timerStart);
    el.innerHTML = '<div class="tb-top"><span class="tb-st">' + (a.timerStart ? "집중하는 중" : "잠깐 멈춤") + '</span><span class="tb-title">' + esc(a.title || "") + "</span></div>" +
      '<div class="tb-row"><b class="tb-time" data-elapsed="' + esc(a.id) + '">' + fmtDur(ms) + "</b>" +
      (goal ? '<span class="tb-goal">/ 목표 ' + a.timerGoal + "분</span>" : "") +
      '<span class="tb-btns"><button type="button" class="btn soft sm" data-tb="' + (a.timerStart ? "pause" : "resume") + '">' + (a.timerStart ? "멈춤" : "계속") + "</button>" +
      '<button type="button" class="btn primary sm" data-tb="finish">완료</button><button type="button" class="ic" data-tb="stop" title="타이머 끄기" aria-label="타이머 끄기">' + I_X + "</button></span></div>" +
      (goal ? '<div class="bar"><i data-goalbar="' + esc(a.id) + '" style="width:' + Math.min(100, Math.round((ms / goal) * 100)) + '%"></i></div>' : "");
  }
  $("#timerbar").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tb]"), a = activeItem(); if (!b || !a) return;
    const k = b.dataset.tb;
    if (k === "pause") pauseTimer(a.id);
    else if (k === "resume") startTimer(a.id);
    else if (k === "finish") finishTimer(a.id);
    else if (k === "stop") stopTimer(a.id);
    render();
  });
  // tick the running clock without redrawing everything
  setInterval(() => {
    const a = activeItem(); if (!a || !a.timerStart) return;
    const ms = elapsed(a);
    $$('[data-elapsed="' + CSS.escape(a.id) + '"]').forEach((x) => { x.textContent = fmtDur(ms); });
    const g = $('[data-goalbar="' + CSS.escape(a.id) + '"]'); if (g && a.timerGoal) g.style.width = Math.min(100, Math.round((ms / (a.timerGoal * 60000)) * 100)) + "%";
  }, 1000);

  // ---- 할 일 list ----
  const CHECK = '<svg viewBox="0 0 24 24"><path d="M5.5 12.5l4 4 9-9"/></svg>';
  const I_TMR = '<svg viewBox="0 0 24 24"><path d="M6 7l5 5-5 5M13 7l5 5-5 5"/></svg>';
  const I_EDIT = '<svg viewBox="0 0 24 24"><path d="M15 5l4 4L9 19H5v-4z"/></svg>';
  const I_DEL = '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7"/></svg>';
  const I_PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10-6.5z"/></svg>';
  const I_TODAY = '<svg viewBox="0 0 24 24"><rect x="4" y="5.5" width="16" height="14.5" rx="3"/><path d="M4 10h16M12 13v4M10 15h4"/></svg>';
  const I_X = '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>';
  const REMIND = [["", "알림 없음"], ["0", "정각 알림"], ["5", "5분 전"], ["10", "10분 전"], ["30", "30분 전"], ["60", "1시간 전"], ["1440", "하루 전"]];
  const GOALS = [["", "목표 없음"], ["25", "25분"], ["50", "50분"], ["90", "90분"]];
  const bounce = () => { const m = $("#mascot"); m.classList.remove("bounce"); void m.offsetWidth; m.classList.add("bounce"); };
  let editing = null;
  function taskRow(x, late) {
    if (editing === x.id) {
      const opt = (list, v) => list.map(([k, l]) => '<option value="' + k + '"' + (k === v ? " selected" : "") + ">" + l + "</option>").join("");
      return '<li class="task editing" data-id="' + esc(x.id) + '"><div class="ed">' +
        '<input class="edit" data-edit value="' + esc((x.time ? x.time + " " : "") + (x.title || "")) + '" maxlength="200" aria-label="할 일">' +
        '<div class="ed-row">' +
        (cats().length ? '<select class="catsel" data-ef="categoryId" aria-label="과목">' + catOptions(x.categoryId || "") + "</select>" : "") +
        '<select class="catsel" data-ef="remind" aria-label="알림">' + opt(REMIND, x.remind == null ? "" : String(x.remind)) + "</select>" +
        '<select class="catsel" data-ef="timerGoal" aria-label="타이머 목표">' + opt(GOALS, x.timerGoal ? String(x.timerGoal) : "") + "</select>" +
        '<label class="duein">마감<input type="date" data-ef="due" value="' + esc(x.due || "") + '"></label></div>' +
        '<textarea data-ef="note" rows="2" maxlength="2000" placeholder="메모">' + esc(x.note || "") + "</textarea>" +
        '<div class="ed-row end"><button type="button" class="btn soft sm" data-act="cancel">취소</button><button type="button" class="btn primary sm" data-act="save">저장</button></div>' +
        "</div></li>";
    }
    const active = !x.done && (x.timerActive || x.timerStart);
    const spent = elapsed(x);
    const meta = (!x.done && tonight(x, today()) ? '<span class="due">어젯밤</span>' : "") + dueChip(x) + (late && x.date ? '<span class="due">' + shortD(x.date) + "</span>" : "") +
      (active ? '<span class="due run" data-elapsed="' + esc(x.id) + '">' + fmtDur(spent) + "</span>" : spent >= 60000 ? '<span class="due">⏱ ' + fmtMin(spent) + "</span>" : "") +
      (x.remind != null && x.time && !x.done ? '<span class="bell" title="알림 켜짐">🔔</span>' : "");
    const note = (x.note || "").trim();
    return '<li class="task' + (x.done ? " done" : "") + (active ? " active" : "") + '" data-id="' + esc(x.id) + '">' +
      '<button type="button" class="check" data-act="toggle" aria-label="' + (x.done ? "완료 취소" : "완료") + '">' + CHECK + "</button>" +
      (x.time && !x.done ? '<span class="tm">' + esc(x.time) + "</span>" : "") +
      '<span class="tt"><span class="ttl">' + esc(x.title || "(제목 없음)") + "</span>" +
      (meta || note ? '<span class="tmeta">' + meta + (note ? '<span class="note" title="' + esc(note) + '">' + esc(note.split("\n")[0]) + "</span>" : "") + "</span>" : "") + "</span>" +
      catTag(x) +
      '<span class="acts">' +
      (x.done ? "" : '<button type="button" class="ic" data-act="timer" title="타이머" aria-label="타이머">' + I_PLAY + "</button>") +
      (late ? '<button type="button" class="ic" data-act="today" title="오늘로" aria-label="오늘로">' + I_TODAY + "</button>"
        : x.done ? "" : '<button type="button" class="ic" data-act="tmr" title="다음 날로" aria-label="다음 날로">' + I_TMR + "</button>") +
      '<button type="button" class="ic" data-act="edit" title="고치기" aria-label="고치기">' + I_EDIT + "</button>" +
      '<button type="button" class="ic" data-act="del" title="지우기" aria-label="지우기">' + I_DEL + "</button></span></li>";
  }
  function drawTodo() {
    const t = today(), d = shownDay(), dt = parse(d);
    $("#dayLabel").textContent = (dt.getMonth() + 1) + "월 " + dt.getDate() + "일 (" + WD[dt.getDay()] + ")";
    const rel = diffDays(d, t);
    const badge = $("#todayBadge");
    badge.hidden = Math.abs(rel) > 1;
    badge.textContent = rel === 0 ? "오늘" : rel === 1 ? "내일" : "어제";
    const b = buckets(d);
    const n = b.open.length + b.done.length, k = b.done.length;
    $("#progTxt").textContent = n ? n + "개 중 " + k + "개 완료" : "할 일을 적어 보세요";
    $("#progBar").style.width = n ? Math.round((k / n) * 100) + "%" : "0";
    let h = "";
    if (b.late.length) h += '<li class="grp late">지난 일 ' + b.late.length + "</li>" + b.late.map((x) => taskRow(x, true)).join("") + (b.open.length || b.done.length ? '<li class="grp">' + (rel === 0 ? "오늘" : "") + "</li>" : "");
    h += b.open.concat(b.done).map((x) => taskRow(x, false)).join("");
    if (!h) h = '<li class="emptymsg">' + (rel === 0 ? "오늘은 아직 할 일이 없어요" : "이 날은 할 일이 없어요") + "</li>";
    $("#tasks").innerHTML = h;
    const inp = $("[data-edit]");
    if (inp && !(document.activeElement && document.activeElement.closest(".task.editing"))) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    const motto = $("#motto");
    if (document.activeElement !== motto) motto.value = deskRow().motto || "";
    drawAddCat();
    drawTimer(); drawClasses(); drawRoutines(); drawLater();
  }
  $("#tasks").addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]"); if (!b) return;
    const id = b.closest("[data-id]").dataset.id, cur = items.get(id); if (!cur) return;
    const act = b.dataset.act;
    if (act === "toggle") {
      const done = !cur.done, now = Date.now(), next = Object.assign({}, cur);
      if (done && next.timerStart) Object.assign(next, closeRun(next, now));
      if (done) next.timerActive = false;
      next.done = done; next.doneAt = done ? now : null;
      commit(id, next);
      if (done) bounce();
    } else if (act === "timer") {
      if (cur.timerStart) pauseTimer(id); else startTimer(id);
    } else if (act === "tmr" || act === "today") {
      const prev = cur.date;
      commit(id, Object.assign({}, cur, { date: act === "today" ? today() : addDays(shownDay(), 1) }));
      toast(act === "today" ? "오늘로 옮겼어요" : "다음 날로 옮겼어요", "되돌리기", () => { const c = items.get(id); if (c) { commit(id, Object.assign({}, c, { date: prev })); render(); } });
    } else if (act === "edit") { editing = id; }
    else if (act === "save") { finishEdit(true); return; }
    else if (act === "cancel") { finishEdit(false); return; }
    else if (act === "del") {
      const next = Object.assign({}, cur, closeRun(cur, Date.now()), { deleted: true });
      if (cur.timerActive || cur.timerStart) next.timerActive = false;
      commit(id, next);
      toast("지웠어요 (플래너 휴지통)", "되돌리기", () => { const c = items.get(id); if (c) { commit(id, Object.assign({}, c, { deleted: false })); render(); } });
    }
    render();
  });
  function finishEdit(save) {
    const row = $(".task.editing"), id = editing; editing = null;
    if (save && row && id && items.get(id)) {
      const raw = row.querySelector("[data-edit]").value.trim(), cur = items.get(id);
      if (raw) {
        const p = parseTime(raw), f = (k) => row.querySelector('[data-ef="' + k + '"]');
        const patch = { title: p ? p.title : raw, time: p ? p.time : "" };
        if (f("categoryId")) patch.categoryId = f("categoryId").value || null;
        const rv = f("remind").value;
        patch.remind = !patch.time ? null : rv === "" ? null : Number(rv);
        patch.timerGoal = f("timerGoal").value ? Number(f("timerGoal").value) : null;
        patch.due = f("due").value || "";
        patch.note = f("note").value;
        commit(id, Object.assign({}, cur, patch));
      }
    }
    render();
  }
  $("#tasks").addEventListener("keydown", (e) => {
    if (!e.target.closest(".task.editing")) return;
    if (e.key === "Enter" && e.target.matches("[data-edit]")) { e.preventDefault(); finishEdit(true); }
    else if (e.key === "Escape") finishEdit(false);
  });
  // 과목 for new to-dos: remembers the last one picked
  function drawAddCat() {
    const s = $("#addCat"), list = cats();
    s.hidden = !list.length;
    if (!list.length) return;
    if (prefs.addCat && !list.some((c) => c.id === prefs.addCat)) prefs.addCat = "";
    const html = catOptions(prefs.addCat || "");
    if (s.dataset.html !== html) { s.innerHTML = html; s.dataset.html = html; }
    s.value = prefs.addCat || "";
    const c = catOf({ categoryId: prefs.addCat });
    s.style.setProperty("--c", c && /^#[0-9a-fA-F]{6}$/.test(c.color) ? c.color : "transparent");
    s.classList.toggle("has", !!c);
  }
  $("#addCat").addEventListener("change", (e) => { prefs.addCat = e.target.value; savePrefs(); drawAddCat(); $("#addTitle").focus(); });
  $("#addForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const raw = $("#addTitle").value.trim(); if (!raw) return;
    const p = parseTime(raw), now = Date.now();
    commit(newId(), {
      kind: "task", title: p ? p.title : raw, note: "", date: shownDay(), time: p ? p.time : "", due: "",
      categoryId: (prefs.addCat && catOf({ categoryId: prefs.addCat })) ? prefs.addCat : null, remind: p ? 0 : null, done: false, doneAt: null, deleted: false,
      createdAt: now, order: now, spent: 0, timerStart: null, timerGoal: null,
    });
    $("#addTitle").value = "";
    render();
  });

  // ---- desktop reminders: same rules as the planner's (task remind, routine time) ----
  let fired = lsGet("desk.fired.v1", {});
  function notify(head, body) {
    if (prefs.notify === false) return;
    try { new Notification(head, { body: body || "", silent: false }); } catch (e) {}
    toast(head + (body ? " · " + body : ""));
  }
  function checkReminders() {
    if (!uid) return;
    const now = Date.now();
    const fire = (key, head, body) => { if (fired[key]) return; fired[key] = now; lsSet("desk.fired.v1", fired); notify(head, body); };
    for (const [id, d] of items) {
      if (!isTask(d) || d.done || d.deleted || d.remind == null) continue;
      const w = whenTs(d); if (w == null) continue;
      const at = w - d.remind * 60000;
      if (now < at || now - at > 10 * 60000) continue;  // the planner pops these too; only nudge when it's due now
      fire(id + "|" + at, d.remind ? (REMIND.find(([k]) => k === String(d.remind)) || ["", ""])[1] + " 알림" : "지금 할 일", (d.title || "") + " · " + d.time);
    }
    const td = today(), nm = nowDayMin();
    for (const r of routines()) {
      if (r.anchor !== "time" || !r.time || !scheduledOn(r, td) || doneOnDay(r, td)) continue;
      const tm = dayMin(r.time); if (nm < tm || nm - tm > 10) continue;
      fire("rt|" + r.id + "|" + td, "루틴 시간이에요", r.title + (r.min ? " (최소: " + r.min + ")" : ""));
    }
    const a = activeItem();
    if (a && a.timerStart && a.timerGoal && elapsed(a) >= a.timerGoal * 60000) fire(a.id + "|goal|" + a.timerGoal + "|" + a.timerStart, "목표 " + a.timerGoal + "분 끝", a.title || "");
    const cutoff = now - 3 * 86400000;
    let pruned = false;
    for (const k of Object.keys(fired)) if (fired[k] < cutoff) { delete fired[k]; pruned = true; }
    if (pruned) lsSet("desk.fired.v1", fired);
  }
  setInterval(checkReminders, 15000);
  $("#prevDay").onclick = () => { sel = addDays(shownDay(), -1); if (sel === today()) sel = null; render(); };
  $("#nextDay").onclick = () => { sel = addDays(shownDay(), 1); if (sel === today()) sel = null; render(); };
  $("#goToday").onclick = () => { sel = null; render(); };
  let mottoT = null;
  $("#motto").addEventListener("input", () => {
    clearTimeout(mottoT);
    mottoT = setTimeout(() => commit(DESK_ID, Object.assign({}, deskRow(), { motto: $("#motto").value.trim() })), 700);
  });

  // ================= calendar =================
  let calMonth = null, calSel = null;
  function drawCal() {
    const t = today();
    if (!calMonth) calMonth = t.slice(0, 7);
    if (!calSel) calSel = t;
    const [y, m] = calMonth.split("-").map(Number);
    $("#calLabel").textContent = y + "년 " + m + "월";
    const first = new Date(y, m - 1, 1), start = new Date(first); start.setDate(1 - first.getDay());
    const tasks = all(isTask), marks = all((d) => d.kind === "exam" || d.kind === "dday");
    const byDay = {};
    for (const x of tasks) if (x.date) (byDay[x.date] = byDay[x.date] || { t: 0, x: 0 }).t++;
    for (const x of marks) if (x.date) (byDay[x.date] = byDay[x.date] || { t: 0, x: 0 }).x++;
    let h = "";
    for (let i = 0; i < 7; i++) h += '<div class="wd' + (i === 0 ? " sun" : i === 6 ? " sat" : "") + '">' + WD[i] + "</div>";
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const s = ymd(d), c = byDay[s];
      if (i >= 35 && d.getMonth() !== m - 1) break;
      const dots = c ? '<i></i>'.repeat(Math.min(3, c.t)) + '<i class="x"></i>'.repeat(Math.min(2, c.x)) : "";
      h += '<button type="button" class="d' + (d.getMonth() !== m - 1 ? " out" : "") + (s === t ? " today" : "") + (s === calSel ? " sel" : "") +
        (d.getDay() === 0 ? " sun" : d.getDay() === 6 ? " sat" : "") + '" data-day="' + s + '"><span class="n">' + d.getDate() + '</span><span class="dots">' + dots + "</span></button>";
    }
    $("#cal").innerHTML = h;
    const sd = parse(calSel);
    $("#calDayLabel").textContent = (sd.getMonth() + 1) + "월 " + sd.getDate() + "일 (" + WD[sd.getDay()] + ")";
    const clsRows = classesOn(calSel).map(({ c, sl }) => '<li><span class="tag cls" style="--c:' + courseColor(c) + '">' + sl.start + '</span><span class="nm">' + esc(c.name || "수업") + "</span>" + (c.place ? '<span class="muted sm">' + esc(c.place) + "</span>" : "") + "</li>");
    const dueRows = tasks.filter((x) => !x.done && x.due === calSel && x.date !== calSel).map((x) => '<li><span class="tag due">마감</span><span class="nm">' + esc(x.title || "") + "</span>" + catTag(x) + "</li>");
    const rows = clsRows.concat(dueRows).concat(marks.filter((x) => x.date === calSel).map((x) => '<li><span class="tag">' + esc(x.kind === "dday" ? "D-day" : EXAM[x.examType] || "시험") + '</span><span class="nm">' + esc(x.title || "") + "</span>" + catTag(x) + (x.time ? '<span class="muted sm">' + esc(x.time) + "</span>" : "") + "</li>")
      .concat(tasks.filter((x) => x.date === calSel).sort(cmpTask).map((x) => '<li class="' + (x.done ? "done" : "") + '"><span class="tag pink">' + (x.done ? "완료" : x.time ? esc(x.time) : "할 일") + '</span><span class="nm">' + esc(x.title || "") + "</span>" + catTag(x) + "</li>")));
    $("#calList").innerHTML = rows.length ? rows.join("") : '<li class="emptymsg" style="justify-content:center">일정이 없어요</li>';
  }
  $("#cal").addEventListener("click", (e) => { const b = e.target.closest("[data-day]"); if (!b) return; calSel = b.dataset.day; drawCal(); });
  $("#cal").addEventListener("dblclick", (e) => { const b = e.target.closest("[data-day]"); if (!b) return; sel = b.dataset.day === today() ? null : b.dataset.day; showTab("todo"); render(); });
  const shiftMonth = (n) => { const [y, m] = calMonth.split("-").map(Number); const d = new Date(y, m - 1 + n, 1); calMonth = ymd(d).slice(0, 7); drawCal(); };
  $("#calPrev").onclick = () => shiftMonth(-1);
  $("#calNext").onclick = () => shiftMonth(1);
  $("#calToday").onclick = () => { calMonth = today().slice(0, 7); calSel = today(); drawCal(); };
  $("#calOpen").onclick = () => { sel = calSel === today() ? null : calSel; showTab("todo"); render(); };

  // ================= memo =================
  let memoT = null;
  function drawMemo() {
    const ta = $("#memo"), r = deskRow();
    if (document.activeElement !== ta && memoT == null) ta.value = r.memo || "";
    $("#memoCount").textContent = ta.value.length + "자";
    $("#memoAt").textContent = r.updatedAt ? "마지막 저장 " + new Date(r.updatedAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
  }
  $("#memo").addEventListener("input", () => {
    $("#memoCount").textContent = $("#memo").value.length + "자";
    clearTimeout(memoT);
    memoT = setTimeout(() => { memoT = null; commit(DESK_ID, Object.assign({}, deskRow(), { memo: $("#memo").value })); drawMemo(); }, 700);
  });

  // ================= d-day =================
  function drawDday() {
    const f = featuredDD();
    $("#ddHero").innerHTML = f
      ? "<small>" + esc(ddTitle(f)) + "</small><b>" + ddLabel(f.date) + "</b><span>" + esc(f.date.replace(/-/g, ". ")) + "</span>"
      : "<small>기다리는 날을 적어 보세요</small><b>D-?</b>";
    const t = today();
    const own = all((d) => d.kind === "dday").map((d) => Object.assign({ src: "dday" }, d));
    const ex = all((d) => d.kind === "exam" && d.date && d.date >= t).map((d) => Object.assign({ src: "exam" }, d));
    const list = own.concat(ex).sort((a, b) => {
      const pa = a.date < t, pb = b.date < t;           // past ones go to the bottom
      if (pa !== pb) return pa ? 1 : -1;
      return pa ? (a.date < b.date ? 1 : -1) : a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    });
    $("#ddList").innerHTML = list.length ? list.map((x) =>
      '<li data-dd="' + esc(x.id) + '" class="' + (f && f.id === x.id ? "feat" : "") + '"><span class="ddn">' + ddLabel(x.date) + '</span><span class="nm">' + esc(ddTitle(x)) + "</span>" + catTag(x) +
      (x.src === "exam" ? '<span class="tag">플래너</span>' : '<button type="button" class="ic" data-dddel="' + esc(x.id) + '" aria-label="지우기" title="지우기">' + I_DEL + "</button>") + "</li>").join("")
      : '<li class="emptymsg" style="justify-content:center">아직 없어요</li>';
  }
  $("#ddList").addEventListener("click", (e) => {
    const del = e.target.closest("[data-dddel]");
    if (del) {
      const id = del.dataset.dddel, cur = items.get(id); if (!cur) return;
      commit(id, Object.assign({}, cur, { deleted: true }));
      toast("D-day를 지웠어요", "되돌리기", () => { const c = items.get(id); if (c) { commit(id, Object.assign({}, c, { deleted: false })); render(); } });
      render(); return;
    }
    const li = e.target.closest("[data-dd]"); if (!li) return;
    commit(DESK_ID, Object.assign({}, deskRow(), { featured: li.dataset.dd }));
    render();
  });
  $("#ddForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements, id = newId("dd");
    commit(id, { kind: "dday", title: f.title.value.trim(), date: f.date.value, deleted: false, createdAt: Date.now() });
    commit(DESK_ID, Object.assign({}, deskRow(), { featured: id }));
    e.target.reset();
    render();
  });

  // ================= calculator =================
  let expr = "", hist = lsGet("desk.calc.hist", []);
  function drawCalc() {
    $("#calcExpr").textContent = expr ? Calc.pretty(expr) : "0";
    let pv = "";
    if (expr && /[-+*/%(]/.test(expr.replace(/^-/, ""))) { try { pv = "= " + Calc.fmtNum(Calc.evaluate(expr)); } catch (e) {} }
    $("#calcPrev").textContent = pv;
    $("#calcHist").innerHTML = hist.map((h, i) => '<li data-h="' + i + '">' + esc(Calc.pretty(h.e)) + " = " + esc(Calc.fmtNum(h.v)) + "</li>").join("");
  }
  function key(k) {
    if (k === "C") expr = "";
    else if (k === "BS") expr = expr.slice(0, -1);
    else if (k === "()") {
      const open = (expr.match(/\(/g) || []).length - (expr.match(/\)/g) || []).length;
      expr += open > 0 && /[\d)%]$/.test(expr) ? ")" : "(";
    } else if (k === "=") {
      if (!expr) return;
      try {
        const v = Calc.evaluate(expr);
        hist.unshift({ e: expr, v }); hist = hist.slice(0, 4); lsSet("desk.calc.hist", hist);
        expr = String(v);
      } catch (e) { $("#calcPrev").textContent = "식을 확인해 주세요"; return; }
    } else if ("+-*/".includes(k)) {
      if (!expr && k !== "-") expr = "0";
      expr = /[-+*/]$/.test(expr) ? expr.slice(0, -1) + k : expr + k;
    } else if (k === "%") { if (/[\d)]$/.test(expr)) expr += "%"; }
    else if (k === ".") { const last = expr.split(/[-+*/()%]/).pop(); if (!last.includes(".")) expr += last ? "." : "0."; }
    else if (/^\d$/.test(k)) expr += k;
    if (expr.length > 60) expr = expr.slice(0, 60);
    drawCalc();
  }
  $("#keys").addEventListener("click", (e) => { const b = e.target.closest("[data-k]"); if (b) key(b.dataset.k); });
  $("#calcHist").addEventListener("click", (e) => { const li = e.target.closest("[data-h]"); if (li) { expr = String(hist[li.dataset.h].v); drawCalc(); } });
  $("#calcCopy").onclick = async () => {
    let v = expr; try { v = expr ? String(Calc.evaluate(expr)) : "0"; } catch (e) {}
    try { await navigator.clipboard.writeText(v); toast("복사했어요: " + v); } catch (e) {}
  };
  document.addEventListener("keydown", (e) => {
    if (curTab() !== "calc" || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    let m = null;
    if (/^[0-9]$/.test(k) || "+-*/%.".includes(k) && k.length === 1) m = k;
    else if (k === "(" || k === ")") { expr += k; drawCalc(); e.preventDefault(); return; }
    else if (k === "x" || k === "X") m = "*";
    else if (k === "Enter" || k === "=") m = "=";
    else if (k === "Backspace") m = "BS";
    else if (k === "Escape" || k === "Delete") m = "C";
    if (m) { e.preventDefault(); key(m); }
  });

  // ================= settings =================
  function applyTheme() { document.documentElement.dataset.theme = prefs.theme; }
  async function drawSettings() {
    $$("#themes button").forEach((b) => b.classList.toggle("on", b.dataset.theme === prefs.theme));
    $("#optCheer").checked = !!prefs.cheer;
    $("#optNotify").checked = prefs.notify !== false;
    $("#acct").textContent = email || "로그인 안 됨";
    const w = await desk.get();
    $("#optPin").checked = w.pinned;
    $("#pinBtn").classList.toggle("on", w.pinned);
    $("#optAuto").checked = w.autostart;
    $("#opacity").value = Math.round(w.opacity * 100);
    $("#opVal").textContent = Math.round(w.opacity * 100) + "%";
    $("#ver").textContent = "버전 " + w.version + (w.portable ? " · 바로실행" : "");
  }
  $("#themes").addEventListener("click", (e) => { const b = e.target.closest("[data-theme]"); if (!b) return; prefs.theme = b.dataset.theme; savePrefs(); applyTheme(); drawSettings(); });
  $("#opacity").addEventListener("input", (e) => { $("#opVal").textContent = e.target.value + "%"; desk.opacity(e.target.value / 100); });
  $("#optPin").addEventListener("change", (e) => { desk.pin(e.target.checked); $("#pinBtn").classList.toggle("on", e.target.checked); });
  $("#optAuto").addEventListener("change", (e) => desk.autostart(e.target.checked));
  $("#optCheer").addEventListener("change", (e) => { prefs.cheer = e.target.checked; savePrefs(); drawHeader(); });
  $("#optNotify").addEventListener("change", (e) => { prefs.notify = e.target.checked; savePrefs(); if (e.target.checked) notify("알림을 켰어요", "할 일 시간이 되면 이렇게 알려 줄게요"); });
  $("#openPlanner").onclick = () => desk.open(CFG.app);
  $("#logout").onclick = async () => {
    if (Object.keys(outbox).length) await flush();
    try { await sb.auth.signOut(); } catch (e) {}
    signedOut();
  };

  // window buttons
  $("#pinBtn").onclick = async () => { const w = await desk.get(); desk.pin(!w.pinned); $("#pinBtn").classList.toggle("on", !w.pinned); if (curTab() === "set") drawSettings(); };
  $("#minBtn").onclick = () => desk.minimize();
  $("#closeBtn").onclick = async () => { if (Object.keys(outbox).length) { clearTimeout(flushTimer); await flush(); } desk.close(); };

  // ================= render =================
  function render() {
    drawHeader();
    if (!uid) return;
    drawChips(); drawTodo(); drawCal(); drawMemo(); drawDday(); drawCalc();
    updateStatus();
  }

  // ================= account =================
  function signedIn(session) {
    const nu = session.user.id;
    const prevUid = lsGet("desk.uid", null);
    if (prevUid && prevUid !== nu) { items = new Map(); outbox = {}; psettings = {}; localStorage.removeItem(K.pulled); persist(); }
    lsSet("desk.uid", nu);
    uid = nu; email = session.user.email || "";
    showTab(prefs.tab || "todo");
    render();
    schedulePull(0);
    scheduleFlush(300);
  }
  function signedOut() {
    uid = null; email = ""; items = new Map(); outbox = {}; psettings = {};
    for (const k of Object.values(K)) if (k !== K.prefs) localStorage.removeItem(k);
    localStorage.removeItem("desk.uid");
    showTab("login");
    render();
    updateStatus();
  }
  $("#loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target.elements, err = $("#loginErr");
    err.hidden = true;
    const btn = e.target.querySelector("button"); btn.disabled = true; btn.textContent = "로그인 중…";
    try {
      const { data, error } = await sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.password.value });
      if (error) throw error;
      f.password.value = "";
      signedIn(data.session);
    } catch (ex) {
      err.textContent = /invalid/i.test(String(ex.message)) ? "이메일이나 비밀번호가 맞지 않아요" : isNetErr(ex) ? "인터넷 연결을 확인해 주세요" : "로그인하지 못했어요: " + ex.message;
      err.hidden = false;
    }
    btn.disabled = false; btn.textContent = "로그인";
  });

  // ================= start =================
  applyTheme();
  drawHeader();
  desk.get().then((w) => $("#pinBtn").classList.toggle("on", w.pinned));
  sb = window.supabase.createClient(CFG.url, CFG.anonKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: "desk.auth" } });
  sb.auth.getSession().then(({ data }) => {
    if (data && data.session) signedIn(data.session);
    else if (lsGet("desk.uid", null) && !navigator.onLine) { uid = lsGet("desk.uid", null); showTab(prefs.tab); render(); } // offline: show what we have
    else showTab("login");
    updateStatus();
  });
  sb.auth.onAuthStateChange((ev, session) => {
    if (ev === "SIGNED_OUT" && uid) signedOut();
    if (ev === "TOKEN_REFRESHED" && session && !uid) signedIn(session);
  });
  // live updates from the phone / the big planner
  sb.channel("desk-items").on("postgres_changes", { event: "*", schema: "public", table: "items" }, () => schedulePull(400)).subscribe();
  setInterval(() => schedulePull(0), 60000);
  window.addEventListener("focus", () => schedulePull(0));
  window.addEventListener("online", () => { lastError = null; scheduleFlush(100); schedulePull(200); });
  window.addEventListener("offline", updateStatus);
  // the clock moves: D-day, "n분 남음" and the day change
  let lastDay = today();
  setInterval(() => { if (today() !== lastDay) { lastDay = today(); sel = null; } if (uid) { drawChips(); drawHeader(); drawClasses(); if (!document.activeElement || !document.activeElement.closest(".task.editing")) drawRoutines(); if (curTab() === "dday") drawDday(); } updateStatus(); }, 30000);
})();
