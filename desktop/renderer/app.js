// Summer 데스크메이트: reads and writes the same Supabase rows as the planner (public.items).
// Kinds it uses: tasks (no kind / "task"), exams (read only), "dday" and one "deskmate" row (memo, motto).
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

  const K = { items: "desk.items.v1", outbox: "desk.outbox.v1", pulled: "desk.pulled.v1", settings: "desk.psettings.v1", prefs: "desk.prefs.v1" };
  const DESK_ID = "deskmate";
  const keep = (d) => d && !d.purged && (!d.kind || d.kind === "task" || d.kind === "exam" || d.kind === "dday" || d.kind === "deskmate");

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
        const d = s.data.data, next = { dayStart: d.dayStart, categories: Array.isArray(d.categories) ? d.categories : [] };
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
    return { time: pad(h % 24) + ":" + pad(min), title: title || raw.trim() };
  }
  const cmpTask = (a, b) => {
    const ka = (sortTime(a.time) || "99:99"), kb = (sortTime(b.time) || "99:99");
    if (ka !== kb) return ka < kb ? -1 : 1;
    const oa = typeof a.order === "number" ? a.order : a.createdAt || 0, ob = typeof b.order === "number" ? b.order : b.createdAt || 0;
    return oa - ob;
  };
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
    const nowAdj = now.getHours() < dayStartH() ? String(now.getHours() + 24) + ":" + pad(now.getMinutes()) : hm(now);
    const next = all(isTask).filter((d) => d.date === t && !d.done && d.time && sortTime(d.time) >= nowAdj).sort(cmpTask)[0];
    let b;
    if (next) {
      const [hh, mm] = next.time.split(":").map(Number);
      const base = parse(t); base.setHours(hh + (isEarly(next.time) ? 24 : 0), mm, 0, 0);
      b = '<div class="chip"><small>' + esc(next.time + " " + (next.title || "")) + "</small><b>" + untilText(base - now) + "</b></div>";
    } else {
      const left = all(isTask).filter((d) => d.date === t && !d.done).length;
      b = '<div class="chip' + (left ? "" : " empty") + '"><small>오늘</small><b>' + (left ? "남은 일 " + left + "개" : "남은 일 없음") + "</b></div>";
    }
    $("#chips").innerHTML = a + b;
  }
  $("#chips").addEventListener("click", (e) => { const b = e.target.closest("[data-go]"); if (b) showTab(b.dataset.go); });

  const CHECK = '<svg viewBox="0 0 24 24"><path d="M5.5 12.5l4 4 9-9"/></svg>';
  const I_TMR = '<svg viewBox="0 0 24 24"><path d="M6 7l5 5-5 5M13 7l5 5-5 5"/></svg>';
  const I_EDIT = '<svg viewBox="0 0 24 24"><path d="M15 5l4 4L9 19H5v-4z"/></svg>';
  const I_DEL = '<svg viewBox="0 0 24 24"><path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7"/></svg>';
  let editing = null;
  function drawTodo() {
    const t = today(), d = shownDay(), dt = parse(d);
    $("#dayLabel").textContent = (dt.getMonth() + 1) + "월 " + dt.getDate() + "일 (" + WD[dt.getDay()] + ")";
    const rel = diffDays(d, t);
    const badge = $("#todayBadge");
    badge.hidden = Math.abs(rel) > 1;
    badge.textContent = rel === 0 ? "오늘" : rel === 1 ? "내일" : "어제";
    const list = all(isTask).filter((x) => x.date === d);
    const open = list.filter((x) => !x.done).sort(cmpTask);
    const done = list.filter((x) => x.done).sort((a, b) => (a.doneAt || 0) - (b.doneAt || 0));
    const n = list.length, k = done.length;
    $("#progTxt").textContent = n ? n + "개 중 " + k + "개 완료" : "할 일을 적어 보세요";
    $("#progBar").style.width = n ? Math.round((k / n) * 100) + "%" : "0";
    const row = (x) => {
      if (editing === x.id) return '<li class="task editing" data-id="' + esc(x.id) + '"><input class="edit" data-edit value="' + esc((x.time ? x.time + " " : "") + (x.title || "")) + '" maxlength="200">' +
        (cats().length ? '<select class="catsel" data-editcat aria-label="과목">' + catOptions(x.categoryId || "") + "</select>" : "") + "</li>";
      return '<li class="task' + (x.done ? " done" : "") + '" data-id="' + esc(x.id) + '">' +
        '<button type="button" class="check" data-act="toggle" aria-label="' + (x.done ? "완료 취소" : "완료") + '">' + CHECK + "</button>" +
        (x.time && !x.done ? '<span class="tm">' + esc(x.time) + "</span>" : "") +
        '<span class="ttl">' + esc(x.title || "(제목 없음)") + "</span>" +
        catTag(x) +
        '<span class="acts">' +
        (x.done ? "" : '<button type="button" class="ic" data-act="tmr" title="다음 날로" aria-label="다음 날로">' + I_TMR + "</button>") +
        '<button type="button" class="ic" data-act="edit" title="고치기" aria-label="고치기">' + I_EDIT + "</button>" +
        '<button type="button" class="ic" data-act="del" title="지우기" aria-label="지우기">' + I_DEL + "</button></span></li>";
    };
    $("#tasks").innerHTML = n ? open.concat(done).map(row).join("") : '<li class="emptymsg">' + (rel === 0 ? "오늘은 아직 할 일이 없어요" : "이 날은 할 일이 없어요") + "</li>";
    const inp = $("[data-edit]");
    if (inp && document.activeElement !== inp && !(document.activeElement && document.activeElement.matches("[data-editcat]"))) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    drawAddCat();
    const motto = $("#motto");
    if (document.activeElement !== motto) motto.value = deskRow().motto || "";
  }
  $("#tasks").addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]"); if (!b) return;
    const id = b.closest("[data-id]").dataset.id, cur = items.get(id); if (!cur) return;
    const act = b.dataset.act;
    if (act === "toggle") {
      const done = !cur.done;
      commit(id, Object.assign({}, cur, { done, doneAt: done ? Date.now() : null }));
      if (done) { const m = $("#mascot"); m.classList.remove("bounce"); void m.offsetWidth; m.classList.add("bounce"); }
    } else if (act === "tmr") {
      const prev = cur.date;
      commit(id, Object.assign({}, cur, { date: addDays(shownDay(), 1) }));
      toast("다음 날로 옮겼어요", "되돌리기", () => { const c = items.get(id); if (c) { commit(id, Object.assign({}, c, { date: prev })); render(); } });
    } else if (act === "edit") { editing = id; }
    else if (act === "del") {
      commit(id, Object.assign({}, cur, { deleted: true }));
      toast("지웠어요 (플래너 휴지통)", "되돌리기", () => { const c = items.get(id); if (c) { commit(id, Object.assign({}, c, { deleted: false })); render(); } });
    }
    render();
  });
  function finishEdit(save) {
    const inp = $("[data-edit]"), cs = $("[data-editcat]"); const id = editing; editing = null;
    if (save && inp && id && items.get(id)) {
      const raw = inp.value.trim();
      if (raw) {
        const p = parseTime(raw), cur = items.get(id);
        const patch = { title: p ? p.title : raw, time: p ? p.time : "", remind: p ? (cur.remind == null ? 0 : cur.remind) : null };
        if (cs) patch.categoryId = cs.value || null;
        commit(id, Object.assign({}, cur, patch));
      }
    }
    render();
  }
  $("#tasks").addEventListener("keydown", (e) => {
    if (!e.target.matches("[data-edit], [data-editcat]")) return;
    if (e.key === "Enter") { e.preventDefault(); finishEdit(true); }
    else if (e.key === "Escape") finishEdit(false);
  });
  // leaving the row (not just moving between the text box and the 과목 list) saves
  $("#tasks").addEventListener("focusout", (e) => {
    if (!editing || !e.target.matches("[data-edit], [data-editcat]")) return;
    const li = e.target.closest("li");
    if (e.relatedTarget && li && li.contains(e.relatedTarget)) return;
    finishEdit(true);
  });
  $("#tasks").addEventListener("change", (e) => { if (e.target.matches("[data-editcat]")) { const i = $("[data-edit]"); if (i) i.focus(); } });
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
    const rows = marks.filter((x) => x.date === calSel).map((x) => '<li><span class="tag">' + esc(x.kind === "dday" ? "D-day" : EXAM[x.examType] || "시험") + '</span><span class="nm">' + esc(x.title || "") + "</span>" + catTag(x) + (x.time ? '<span class="muted sm">' + esc(x.time) + "</span>" : "") + "</li>")
      .concat(tasks.filter((x) => x.date === calSel).sort(cmpTask).map((x) => '<li class="' + (x.done ? "done" : "") + '"><span class="tag pink">' + (x.done ? "완료" : x.time ? esc(x.time) : "할 일") + '</span><span class="nm">' + esc(x.title || "") + "</span>" + catTag(x) + "</li>"));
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
  setInterval(() => { if (today() !== lastDay) { lastDay = today(); sel = null; } if (uid) { drawChips(); drawHeader(); if (curTab() === "dday") drawDday(); } updateStatus(); }, 30000);
})();
