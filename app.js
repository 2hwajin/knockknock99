(() => {
"use strict";
const CFG = window.KK_CONFIG || {};
const $ = (s, r = document) => r.querySelector(s);
const view = $("#view");
const TAB_ID = Math.random().toString(36).slice(2);
const K = { REC: "kk_records", DRAFT: "kk_draft", HIST: "kk_draft_history" };
const CAT_ICON = { 공예: 1, 미술: 1, 사진: 1, 음악: 1, 공연: 1, 운동: 1, 아웃도어: 1, 요리: 1, 식물: 1, 독서: 1, 학습: 1, 게임: 1, 라이프: 1, 여행: 1, 마음: 1, 기타: 1 };   // 앱 카테고리 목록(키만 사용)
const CAT_WORDS = {
  공예: ["도자기", "물레", "뜨개", "자수", "가죽", "목공", "캔들", "비누", "공방"],
  운동: ["러닝", "달리기", "요가", "필라테스", "수영", "등산", "클라이밍", "헬스", "자전거", "운동"],
  요리: ["요리", "베이킹", "쿠키", "빵", "파스타", "레시피", "커피", "케이크"],
  미술: ["그림", "드로잉", "수채화", "유화", "스케치", "일러스트", "캘리"],
  음악: ["기타", "피아노", "노래", "드럼", "바이올린", "작곡", "연주"],
  독서: ["독서", "책", "소설", "에세이", "필사"],
  사진: ["사진", "필름", "촬영", "카메라"],
  식물: ["식물", "화분", "정원", "가드닝", "다육"],
};

/* ---------- utils ---------- */
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(16).slice(2));
const jget = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const jset = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function toast(msg, ms = 2600) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, ms); }
function parseKeywords(s) { return s.split(/[\s,]+/).map(x => x.trim()).filter(Boolean); }
function validKeywords(s) { const w = parseKeywords(s); return w.length >= 1 && s.replace(/\s/g, "").length >= 2; }

/* ---------- storage layer (Supabase or local) ---------- */
let sb = null, session = null;
async function initSupabase() {
  if (!CFG.SUPABASE_URL || !CFG.SUPABASE_ANON_KEY) return;
  try {
    await new Promise((res, rej) => { const s = document.createElement("script"); s.src = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
    sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
    const { data } = await sb.auth.getSession(); session = data.session;
  } catch { sb = null; }
}
const BUCKET = "photos";
const Store = {
  cache: jget(K.REC, []), photoTs: 0,
  persist() {                              // 클라우드 사진은 경로만 캐시하고, 표시용 signed URL은 메모리에만 둔다
    const slim = this.cache.map(r => r.photo_path ? { ...r, photo: null } : r);
    if (!jset(K.REC, slim)) { jset(K.REC, slim.map(r => ({ ...r, photo: null }))); toast("저장 공간이 부족해 사진은 이 기기 캐시에서 제외했어요"); }
  },
  async resolvePhotos() {                  // 비공개 버킷 사진 -> 6시간짜리 signed URL
    if (!(sb && session)) return;
    this.photoTs = Date.now();
    const paths = [...new Set(this.cache.filter(r => r.photo_path).map(r => r.photo_path))];
    if (!paths.length) return;
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrls(paths, 6 * 3600);
    if (error || !data) return;
    const map = Object.fromEntries(data.filter(d => d.signedUrl).map(d => [d.path, d.signedUrl]));
    this.cache.forEach(r => { if (r.photo_path && map[r.photo_path]) r.photo = map[r.photo_path]; });
  },
  async load() {
    if (sb && session) {
      const { data, error } = await sb.from("records").select("*").order("activity_date", { ascending: false });
      if (!error && data) {
        this.cache = data.map(r => ({ ...r, date: r.activity_date, photo: r.photo_path ? null : (r.photo_url || null) }));   // photo_url은 구버전 data URL
        await this.resolvePhotos(); this.persist();
      }
    }
    return this.cache;
  },
  async upsert(rec) {                      // UPSERT by client_record_id -> idempotent
    const i = this.cache.findIndex(r => r.client_record_id === rec.client_record_id);
    if (i >= 0) this.cache[i] = rec; else this.cache.unshift(rec);
    this.persist();                        // 네트워크 전에 먼저 로컬 반영 (실패해도 같은 id로 재시도하면 중복 없음)
    if (sb && session) {
      if (rec.photo && rec.photo.startsWith("data:") && !rec.photo_path) {          // 사진은 Storage로 (이미 올렸으면 건너뜀)
        const path = `${session.user.id}/${rec.client_record_id}.jpg`;
        const blob = await (await fetch(rec.photo)).blob();
        const { error: ue } = await sb.storage.from(BUCKET).upload(path, blob, { upsert: true, contentType: "image/jpeg" });
        if (ue) throw ue;
        rec.photo_path = path; this.persist();
      }
      const base = {
        client_record_id: rec.client_record_id, activity_date: rec.date, keywords: rec.keywords, memo: rec.memo,
        category: rec.category, tags: rec.tags, journal: rec.journal, photo_path: rec.photo_path || null, photo_url: null, updated_at: new Date().toISOString()
      };
      const extra = { hobby: rec.hobby || null, subcategory: rec.subcategory || null, minutes: rec.minutes ?? null, cost: rec.cost ?? null, companions: rec.companions || [] };
      let { error } = await sb.from("records").upsert({ ...base, ...extra }, { onConflict: "client_record_id" });
      if (error && (error.code === "42703" || error.code === "PGRST204")) {        // 아직 새 컬럼(supabase.sql 재실행 전)이 없으면 기본 항목만 저장
        ({ error } = await sb.from("records").upsert(base, { onConflict: "client_record_id" }));
      }
      if (error) throw error;
    }
    if (typeof Mate !== "undefined") Mate.sync();
    return rec;
  },
  async remove(id) {
    const rec = this.cache.find(r => r.client_record_id === id);
    this.cache = this.cache.filter(r => r.client_record_id !== id); this.persist();
    if (sb && session) {
      await sb.from("records").delete().eq("client_record_id", id);
      if (rec?.photo_path) await sb.storage.from(BUCKET).remove([rec.photo_path]);   // 사진 파일도 함께 정리
    }
    if (typeof Mate !== "undefined") Mate.sync();
  },
};

/* ---------- AUTH ---------- */
const redirectUrl = () => location.origin + location.pathname;
async function onSessionChange() {
  if (sb && session) {
    const uid = session.user.id, owner = localStorage.getItem("kk_owner");
    if (owner && owner !== uid) { Store.cache = []; jset(K.REC, []); localStorage.removeItem(K.DRAFT); draft = newDraft(); }   // 다른 계정 데이터 섞임 방지
    const local = !owner ? Store.cache.slice() : [];                                                                       // 비로그인 때 쌓은 기록은 첫 로그인 시 계정으로 이동
    localStorage.setItem("kk_owner", uid);
    for (const r of local) { try { await Store.upsert(r); } catch {} }
    try { await Store.load(); backfillHobby(); } catch {}
    try { await Hobby.load(); } catch {}
    try { await Profile.hydrate(); } catch {}
    let moved = 0;                                       // 예전 data URL 사진 -> Storage 이관
    for (const r of Store.cache.filter(x => x.photo && x.photo.startsWith("data:") && !x.photo_path)) { try { await Store.upsert(r); moved++; } catch {} }
    if (moved) { try { await Store.resolvePhotos(); } catch {} toast(`사진 ${moved}장을 안전한 저장소로 옮겼어요`); }
    if (local.length) toast(`이 기기의 기록 ${local.length}개를 계정에 옮겼어요`);
  }
  render();
  if (sb ? session : guestOn()) Notif.start();
}
const guestOn = () => { try { return sessionStorage.getItem("kk_guest") === "1"; } catch { return window.__guest === true; } };
const guestSet = v => { try { v ? sessionStorage.setItem("kk_guest", "1") : sessionStorage.removeItem("kk_guest"); } catch { window.__guest = v; } };
async function signOut() {
  if (!sb) { guestSet(false); Notif.stop(); tab = "home"; render(); return; }          // 체험 모드: 이 기기 데이터는 지우지 않고 로그인 화면으로만 복귀
  try { await sb.auth.signOut(); } catch {}
  session = null; Store.cache = [];
  ["kk_records", "kk_favcats", "kk_interests", "kk_onboarded", "kk_avatar_orig", "kk_draft", "kk_draft_history", "kk_owner", "kk_name", "kk_mate_profile", "kk_mate_links", "kk_groups_db", "kk_blocks", "kk_reports", "kk_notifs", "kk_recprefs", "kk_dm", "kk_admin_demo", "kk_hobbies", "kk_avatar", "kk_bio", "kk_tone"].forEach(k => localStorage.removeItem(k)); Hobby.custom = []; Profile.remote = "";
  Mod.blocks = new Map(); Mod.reported = new Set(); Mod.loaded = false;
  Notif.stop(); draft = newDraft(); tab = "home"; render();
}
function renderAuth() {
  const demo = !sb;
  view.innerHTML = `<div class="soon"><h2>낙낙, 똑똑!</h2><p class="muted">${demo ? "체험 모드예요. 계정 없이 이 기기에만 저장돼요" : "로그인하면 기록이 내 계정에 안전하게 저장돼요"}</p></div>
    <div class="card">
      <label for="a-email">이메일</label><input type="email" id="a-email" autocomplete="email" placeholder="you@example.com">
      <label for="a-pw">비밀번호 <small>(6자 이상)</small></label><input type="password" id="a-pw" autocomplete="current-password">
      <div id="a-msg" class="inline-warn"></div>
      <div style="height:12px"></div>
      <button class="btn" id="a-login">로그인</button>
      <div style="height:8px"></div>
      <button class="btn ghost" id="a-signup">회원가입</button>
    </div>
    <div class="row2"><button class="btn ghost small" id="a-magic" style="flex:1">이메일 링크로 로그인</button><button class="btn ghost small" id="a-google" style="flex:1">Google로 계속</button></div>`;
  const msg = (t, ok) => { const m = $("#a-msg"); m.textContent = t; m.style.color = ok ? "var(--ink)" : "var(--warn)"; };
  const val = () => ({ email: $("#a-email").value.trim(), pw: $("#a-pw").value });
  if (demo) {                                          // Supabase 미연결: 로그인 화면은 보여주되 누르면 체험 모드로 입장
    const enter = () => { guestSet(true); Notif.start(); tab = "home"; render(); };
    ["#a-login", "#a-signup", "#a-magic", "#a-google"].forEach(id => $(id).onclick = enter);
    $("#a-login").textContent = "체험 모드로 시작하기"; $("#a-msg").textContent = "※ config.js에 Supabase를 연결하면 실제 로그인·회원가입이 동작해요."; $("#a-msg").style.color = "var(--sub)";
    return;
  }
  const busy = async fn => { const bs = view.querySelectorAll("button"); bs.forEach(b => b.disabled = true); try { await fn(); } finally { bs.forEach(b => b.disabled = false); } };
  $("#a-login").onclick = () => busy(async () => {
    const { email, pw } = val(); if (!email || !pw) return msg("이메일과 비밀번호를 입력해 주세요.");
    const { error } = await sb.auth.signInWithPassword({ email, password: pw });
    if (error) msg("로그인에 실패했어요: " + error.message);
  });
  $("#a-signup").onclick = () => busy(async () => {
    const { email, pw } = val(); if (!email || pw.length < 6) return msg("이메일과 6자 이상의 비밀번호를 입력해 주세요.");
    const { data, error } = await sb.auth.signUp({ email, password: pw, options: { emailRedirectTo: redirectUrl() } });
    if (error) return msg("가입에 실패했어요: " + error.message);
    if (!data.session) msg("인증 메일을 보냈어요. 메일의 링크를 누르면 가입이 완료돼요.", true);
  });
  $("#a-magic").onclick = () => busy(async () => {
    const { email } = val(); if (!email) return msg("이메일을 입력해 주세요.");
    const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectUrl() } });
    if (error) msg("메일 발송에 실패했어요: " + error.message); else msg("로그인 링크를 메일로 보냈어요.", true);
  });
  $("#a-google").onclick = () => sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: redirectUrl() } });
}
function normalizeAI(j) {
  j = j || {};
  const tags = [...new Set((j.tags || []).map(t => String(t).replace(/^#/, "").trim()).filter(Boolean))].slice(0, 5);
  return { category: j.category || "기타", hobby: String(j.hobby || "").slice(0, 20), tags, journal: j.journal || "", partial: !!j.partial || !j.category || tags.length < 3 || !j.journal };
}

/* ---------- 취미 사전 (취미 DB 시드 + 내가 등록한 취미) ---------- */
const DBCATS = window.KK_DBCATS || [];
const hnorm = s => String(s ?? "").toLowerCase().replace(/[\s·\-_.,]+/g, "");
const HB_BASE = (() => { const seen = new Set(); return (window.KK_HOBBIES || []).filter(h => !seen.has(h[0]) && seen.add(h[0])).map(([name, cat, sub, db]) => ({ name, cat, sub, db, key: hnorm(name) })); })();
const dbToApp = (db, sub = "") => {                    // 대분류(+소분류) -> 앱 카테고리 (직접 등록한 취미용)
  const hit = HB_BASE.find(h => h.db === db && (!sub || h.sub === sub)) || HB_BASE.find(h => h.db === db);
  if (db === "미술·예술·공예") return /회화|드로잉|그림|페인팅|수채|유화/.test(sub) ? "미술" : "공예";
  return hit ? hit.cat : "기타";
};
const SUBS = (() => { const m = {}; for (const h of HB_BASE) if (h.sub) (m[h.cat] = m[h.cat] || new Set()).add(h.sub); return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, [...v]])); })();
/* 소분류 = 그 분야의 구체적인 취미 이름(물레 도예, 핸드빌딩, 뜨개질 …). 사전의 세부 묶음이 2개 이상이면 묶음별로 나눠 보여 줍니다. */
function subOptions(cat, extra) {
  const groups = new Map();
  for (const h of Hobby.all()) if (h.cat === cat) { const g = h.mine ? "내가 등록한 취미" : (h.sub || ""); (groups.get(g) || groups.set(g, []).get(g)).push(h.name); }
  if (extra && ![...groups.values()].some(a => a.includes(extra))) { const g = groups.get("이전 기록") || groups.set("이전 기록", []).get("이전 기록"); g.push(extra); }
  return [...groups.entries()].map(([g, names]) => ({ g, names: [...new Set(names)] }));
}
function subSelectHTML(id, cat, cur, firstLabel) {
  const gs = subOptions(cat, cur), multi = gs.length > 1;
  return `<select id="${id}" aria-label="소분류" ${cat && gs.length ? "" : "disabled"}><option value="">${firstLabel}</option>${gs.map(({ g, names }) => { const o = names.map(n => `<option ${n === cur ? "selected" : ""}>${esc(n)}</option>`).join(""); return multi && g ? `<optgroup label="${esc(g)}">${o}</optgroup>` : o; }).join("")}</select>`;
}
const FavCats = {                                       // 즐겨찾기 카테고리 (이 기기 + 로그인 시 계정 메타데이터)
  get() { return jget("kk_favcats", []).filter(c => c in CAT_ICON); },
  set(list) { jset("kk_favcats", list); if (sb && session) { try { sb.auth.updateUser({ data: { favcats: list } }); } catch {} } },
  toggle(c) { const l = this.get(); const i = l.indexOf(c); if (i >= 0) l.splice(i, 1); else l.push(c); this.set(l); return i < 0; }
};
const Interests = {                                    // 관심 취미 (취미 이름 목록)
  get() { return jget("kk_interests", []).filter(n => typeof n === "string").slice(0, 60); },
  set(list) { jset("kk_interests", list); if (sb && session) { try { sb.auth.updateUser({ data: { interests: list } }); } catch {} } }
};
async function backfillHobby() {                       // 이번 달 기록 중 취미 이름이 비어 있는 것을 채워 "이달의 취미" 집계에 반영
  if (!(sb && session)) return;
  const ym = today().slice(0, 7), todo = Store.cache.filter(r => "hobby" in r && !r.hobby && r.date.startsWith(ym)).slice(0, 40);
  for (const r of todo) {
    const h = matchHobbies(r.keywords || "", 1)[0]; if (!h) continue;
    r.hobby = h.name; try { await sb.from("records").update({ hobby: h.name }).eq("client_record_id", r.client_record_id); } catch {}
  }
}
const fmtWon = n => Number(n).toLocaleString("ko-KR") + "원";
const fmtMin = m => m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? " " + (m % 60) + "분" : ""}` : `${m}분`;
const parseWith = s => [...new Set(String(s || "").split(/[,，、\n]/).map(x => x.trim().replace(/^@/, "")).filter(Boolean).map(x => x.slice(0, 20)))].slice(0, 5);
const detailLine = r => [r.minutes != null && r.minutes !== "" ? fmtMin(+r.minutes) : "", r.cost != null && r.cost !== "" ? fmtWon(r.cost) : "", (r.companions || []).length ? `함께 ${r.companions.join(", ")}` : ""].filter(Boolean).join(" · ");
const Hobby = {
  MAX: 50,
  custom: jget("kk_hobbies", []),
  cloud: () => !!(sb && session),
  all() { return HB_BASE.concat(this.custom.map(c => ({ ...c, key: hnorm(c.name), mine: true }))); },
  persist() { jset("kk_hobbies", this.custom); },
  async load() {                                       // 로그인 시 서버의 내 취미를 가져옴
    if (!this.cloud()) return;
    const { data, error } = await sb.from("user_hobbies").select("name,db_category,subcategory").order("created_at", { ascending: true }).limit(200);
    if (!error && data) { this.custom = data.map(r => ({ name: r.name, db: r.db_category, sub: r.subcategory || "", cat: dbToApp(r.db_category, r.subcategory || "") })); this.persist(); }
  },
  check(name, db) {                                    // 클라이언트 사전 검사 (서버 트리거가 최종 검사)
    const n = String(name || "").trim().replace(/\s+/g, " ");
    if (n.length < 2 || n.length > 30) return { err: "취미 이름은 2~30자로 적어 주세요." };
    if (bannedHit(n)) return { err: BAN_MSG };
    if (!DBCATS.includes(db)) return { err: "대분류를 골라 주세요." };
    const dup = this.all().find(h => h.key === hnorm(n));
    if (dup) return { err: `이미 사전에 있는 취미예요: ${dup.name}`, dup };
    if (this.custom.length >= this.MAX) return { err: `직접 등록은 ${this.MAX}개까지 가능해요.` };
    return { n };
  },
  async add(name, db, sub) {
    const c = this.check(name, db); if (c.err) throw { code: "client", message: c.err };
    sub = String(sub || "").trim().slice(0, 20); if (bannedHit(sub)) throw { code: "client", message: BAN_MSG };
    if (this.cloud()) { const { error } = await sb.from("user_hobbies").insert({ name: c.n, db_category: db, subcategory: sub || null }); if (error && error.code !== "23505") throw error; }
    if (!this.custom.some(h => hnorm(h.name) === hnorm(c.n))) this.custom.push({ name: c.n, db, sub, cat: dbToApp(db, sub) });
    this.persist(); return c.n;
  },
  async remove(name) {
    if (this.cloud()) { const { error } = await sb.from("user_hobbies").delete().eq("name", name); if (error) throw error; }
    this.custom = this.custom.filter(h => h.name !== name); this.persist();
  },
};
function matchHobbies(text, limit = 3) {               // 입력(키워드+메모)에서 가장 가까운 취미를 사전에서 찾음
  const t = hnorm(text); if (!t) return [];
  const toks = String(text).toLowerCase().split(/[\s,]+/).map(hnorm).filter(x => x.length >= 2);
  const out = [];
  for (const h of Hobby.all()) {
    let sc = 0;
    if (h.key.length >= 2 && t.includes(h.key)) sc = 10 + h.key.length;                     // 취미명이 그대로 들어 있음
    else {
      for (const w of toks) if (h.key.includes(w)) sc = Math.max(sc, 3 + w.length - (h.key.length - w.length) * 0.05);
      for (const part of h.name.split(/[\s·]/).map(hnorm).filter(x => x.length >= 2)) if (t.includes(part)) sc = Math.max(sc, 3 + part.length);
    }
    if (sc) out.push({ h, sc });
  }
  return out.sort((a, b) => b.sc - a.sc || a.h.key.length - b.h.key.length).slice(0, limit).map(x => ({ ...x.h, sc: x.sc }));
}

const unknownHobby = kw => {                           // 사전에 전혀 없는 첫 키워드만 새 취미 후보로 제안
  const ws = parseKeywords(kw).filter(w => w.length >= 2); if (!ws.length || !validKeywords(kw)) return null;
  const w = ws[0], k = hnorm(w); if (bannedHit(w)) return null;
  if (Hobby.all().some(h => h.key.includes(k) || (h.key.length >= 3 && k.includes(h.key)))) return null;          // 사전의 취미(또는 그 일부)와 겹침
  if (Object.values(CAT_WORDS).some(l => l.some(x => hnorm(x) === k || k.includes(hnorm(x))))) return null;       // 앱이 이미 아는 단어
  return w;
};
function openHobbyForm(prefill, done) {
  const subs = [...new Set(HB_BASE.map(h => h.sub))];
  modal(`<h2>새 취미 등록</h2><p class="muted">사전에 없는 취미를 내 사전에 추가해요. 기록 분석과 추천에 함께 쓰여요.</p>
    <label for="hf-name">취미 이름 <small>(2~30자)</small></label><input type="text" id="hf-name" maxlength="30" value="${esc(prefill || "")}" placeholder="예: 보태니컬 아트">
    <label for="hf-db">대분류</label><select id="hf-db"><option value="">선택해 주세요</option>${DBCATS.map(c => `<option>${esc(c)}</option>`).join("")}</select>
    <label for="hf-sub">소분류 <small>(선택)</small></label><input type="text" id="hf-sub" maxlength="20" list="hf-subs" placeholder="예: 드로잉·회화"><datalist id="hf-subs">${subs.map(x => `<option value="${esc(x)}">`).join("")}</datalist>
    <div id="hf-msg" class="inline-warn"></div>
    <div class="stack"><button class="btn" id="hf-save">등록하기</button><button class="btn ghost" id="hf-cancel">취소</button></div>`, (r, close) => {
    $("#hf-cancel", r).onclick = close;
    $("#hf-save", r).onclick = async () => {
      const name = $("#hf-name", r).value, db = $("#hf-db", r).value, sub = $("#hf-sub", r).value, msg = $("#hf-msg", r);
      const c = Hobby.check(name, db); if (c.err) { msg.textContent = c.err; return; }
      const btn = $("#hf-save", r); btn.disabled = true;
      try { const n = await Hobby.add(name, db, sub); close(); toast(`‘${n}’을(를) 내 취미 사전에 등록했어요`); done && done(n); }
      catch (e) { btn.disabled = false; msg.textContent = e?.code === "client" ? e.message : e?.code === "P0451" ? BAN_MSG : e?.code === "42501" ? "등록 한도(50개)에 도달했어요." : "등록하지 못했어요. 다시 시도해 주세요."; }
    };
  });
}

/* ---------- 일기 문장 (말투 3종) ---------- */
const TONES = { emotional: "감성적", plain: "담백한", funny: "유머러스" };
const TONE_EX = {
  emotional: "물레 위에서 천천히 돌아가는 흙처럼, 오늘의 마음도 둥글게 빚어졌다.",
  plain: "물레 도예를 했다. 손에 흙이 익어서 처음보다 한결 편했다.",
  funny: "물레가 나를 돌리는 건지 내가 돌리는 건지 모르겠지만, 일단 컵은 완성했다.",
};
const toneExHTML = k => `<div class="tone-ex" id="tone-ex"><span class="muted">예시 · ${esc(TONES[k])} 말투</span><div>“${esc(TONE_EX[k])}”</div></div>`;
const getTone = () => { const t = localStorage.getItem("kk_tone"); return TONES[t] ? t : "emotional"; };
const hsh = s => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const hasBatchim = w => { const c = String(w).charCodeAt(String(w).length - 1); return c >= 0xAC00 && c <= 0xD7A3 && (c - 0xAC00) % 28 !== 0; };
const jo = (w, a, b) => w + (hasBatchim(w) ? a : b);   // jo(w,"이","가")
const CAT_LINES = {
  공예: t => [`손끝으로 빚은 ${t}, 서툰 결마저 내 것이 되어 간다.`, `${t}에 몰입하는 동안 잡생각이 조용히 내려앉았다.`],
  운동: t => [`${t}에 쏟은 땀만큼 마음도 가벼워진 하루.`, `${t}, 숨이 차오를수록 머릿속은 맑아졌다.`],
  요리: t => [`${t}의 향이 번진 따뜻한 한때, 맛보다 마음이 먼저 익었다.`, `${t}, 부엌에 퍼진 냄새가 오늘을 다정하게 만들었다.`],
  미술: t => [`${t}의 한 획 한 획에 오늘의 온도를 담았다.`, `${t}, 번지고 겹치는 색 속에서 마음이 풀렸다.`],
  음악: t => [`${t}의 선율이 하루의 끝을 부드럽게 감쌌다.`, `${t}, 한 음 한 음에 오늘의 숨을 얹었다.`],
  독서: t => [`${t}, 문장 사이를 천천히 걸어 들어간 시간.`, `${t}의 한 구절이 오래도록 마음에 머물렀다.`],
  사진: t => [`${t}의 프레임 속에 오늘의 빛을 가만히 담았다.`, `${t}, 셔터 소리만큼 또렷한 순간이 남았다.`],
  식물: t => [`${t}${/[가-힣]$/.test(t) && hasBatchim(t) ? "과" : "와"} 함께 천천히 자라는 하루.`, `${t}, 잎 하나 새로 돋은 것만으로 충분했다.`],
  공연: t => [`${t}에 몸을 맡기니 어느새 리듬이 나를 이끌었다.`, `${t}, 무대 위가 아니어도 오늘은 주인공이었다.`],
  아웃도어: t => [`바람과 햇살 속 ${t}, 걸음마다 마음이 트였다.`, `${t}, 멀리 나갈수록 생각은 가까워졌다.`],
  학습: t => [`${t}, 모르던 세계의 문이 또 하나 열렸다.`, `${t}, 어제보다 한 뼘 더 아는 내가 되었다.`],
  게임: t => [`${t}에 빠져 시간 가는 줄 몰랐던 즐거운 몰입.`, `${t}, 한 판 한 판이 오늘의 작은 모험이었다.`],
  라이프: t => [`${t}, 일상의 한 귀퉁이가 나를 닮아 갔다.`, `${t}로 채운 작은 시간이 하루를 단정하게 했다.`.replace("로 채운", "에 쓴")],
  여행: t => [`${t}의 길 위에서 오늘의 풍경이 마음에 새겨졌다.`, `${t}, 낯선 곳의 공기가 오래 남을 것 같다.`],
  마음: t => [`${t}, 고요하게 나를 들여다본 시간.`, `${t}, 복잡하던 마음이 한 겹 얇아졌다.`],
};
function composeJournal({ words, memo, category, tone, seedKey }) {
  const wg = w => hasBatchim(w) ? "과" : "와";
  const top2 = words.slice(0, 2), t = top2.length === 2 ? `${top2[0]}${wg(top2[0])} ${top2[1]}` : (top2[0] || "오늘의 취미");
  const m = memo || "";
  const mood = /힘들|어려|피곤|지쳤|땀/.test(m) ? "hard" : /뿌듯|해냈|성공|완성/.test(m) ? "proud" : /아쉬|실패|망했|서툴/.test(m) ? "sad" : /즐거|행복|좋|신나|재밌|웃/.test(m) ? "joy" : "calm";
  const feel = { hard: "땀 맺힌", proud: "뿌듯한", sad: "아쉬움이 남은", joy: "설레는", calm: "차분한" }[mood];
  const word = { hard: "힘들었지만 해냈다", proud: "뿌듯했다", sad: "조금 아쉬웠다", joy: "즐거웠다", calm: "괜찮았다" }[mood];
  const h = hsh(seedKey + "|" + tone), pick = arr => arr[h % arr.length];
  const clause = m.trim().split(/[.!?\n]/)[0].trim().replace(/[~…]+$/, "").slice(0, 30), memoTail = clause.length >= 4 && h % 3 === 0 ? ` ‘${clause}’` : "";
  if (clause.length >= 2) {                           // 활동 메모가 있으면 항상 그 내용을 문장에 담는다
    const mi = h % 2;
    if (tone === "plain") return [`${clause}. ${jo(t, "을", "를")} 하며 ${word}.`, `${t}에 쓴 시간. ${clause}. ${word}.`][mi];
    if (tone === "funny") return [`${clause}. ${jo(t, "이", "가")} 나를 키우는 중이다.`, `${t} 하다 보니 ${clause}. 이 맛에 취미한다.`][mi];
    return [`${clause} — ${t}${wg(t)} 함께한 ${feel} 시간이 오래 남는다.`, `${t}${wg(t)} 보낸 ${feel} 하루, ${clause}.`][mi];
  }
  let list;
  if (tone === "plain") list = [
    `오늘은 ${t}에 시간을 썼다. ${word}.`, `${t}, 오늘의 기록. ${word}.${memoTail}`, `${jo(t, "을", "를")} 했다. 생각보다 ${word}.`,
    `하루 중 얼마간을 ${t}에 썼다. ${word}.${memoTail}`, `${t}에 집중한 하루. ${word}.${memoTail}`, `${t}. 오늘도 해냈다. ${word}.`];
  else if (tone === "funny") list = [
    `${t} 하다 보니 시간이 증발했다. 취미의 블랙홀 인정.${memoTail}`, `${t}, 오늘도 퇴근 후의 나를 구해냈다.`, `${t}에 진심인 내 모습에 나도 놀랐다.`,
    `내일의 나야, 오늘 ${t} 한 거 칭찬해 줘.`, `${t} 한 판에 하루치 스트레스 반납 완료.${memoTail}`, `${t}, 이쯤 되면 취미가 나를 키우는 중.`];
  else list = [
    `${t}${wg(t)} 함께한 ${feel} 하루, 취향의 문이 한 뼘 더 열렸다.`, `${t}에 마음을 포갠 ${feel} 시간, 오늘의 조각 하나가 서랍에 꽂혔다.`,
    `${jo(t, "이", "가")} 천천히 스며든 ${feel} 하루였다.`, `${feel} 마음으로 ${jo(t, "을", "를")} 만난 날, 나다운 취향이 또렷해진다.`,
    `${t}, 오늘도 나만의 속도로 한 걸음 더.`, `별것 아닌 ${jo(t, "이", "가")} 오늘의 가장 반짝이는 순간이 되었다.`,
    ...(CAT_LINES[category] ? CAT_LINES[category](t) : []), ...(CAT_LINES[category] ? CAT_LINES[category](t) : [])];   // 분야별 문장은 두 배 가중
  return pick(list);
}

/* ---------- AI ---------- */
async function quotaKind(err) {                       // 429의 이유: 내 하루 한도("user") vs 서비스 전체 상한("service")
  try { const j = await err.context.clone().json(); return j?.reason === "service_limit" ? "service" : "user"; } catch { return "user"; }
}
let aiRemaining = null;                                // 서버가 알려주는 오늘 남은 횟수
async function analyze({ keywords, memo, photo }) {
  if (!navigator.onLine) throw new Error("offline");
  if (sb && session && CFG.AI_FUNCTION) {              // Supabase Edge Function -> Claude
    const { data, error } = await sb.functions.invoke(CFG.AI_FUNCTION, { body: { keywords, memo, photo, tone: getTone(), hints: matchHobbies(keywords + " " + memo, 5).map(h => ({ name: h.name, cat: h.cat })) } });
    if (error) {
      if (error.context?.status === 429) return { ...localAnalyze({ keywords, memo }), quota: await quotaKind(error) };   // 일일 한도 초과 -> 간이 분석으로 대체
      // 네트워크가 아닌 서버 오류(함수 미배포·API 키·모델 오류 등)는 기록을 막지 않고 간이 분석으로 대체하고 원인을 보여 줍니다
      let why = ""; try { const j = await error.context.clone().json(); why = [j?.error || j?.message || "", j?.detail || ""].filter(Boolean).join(" / "); } catch { try { why = await error.context.clone().text(); } catch {} }
      const st = error.context?.status; console.warn("AI function error", st, why, error);
      return { ...localAnalyze({ keywords, memo }), fallback: `${st ? "상태 " + st : error.name || "연결 실패"}${why ? " · " + String(why).slice(0, 220) : ""}` };
    }
    aiRemaining = typeof data?.remaining === "number" ? data.remaining : null;
    return normalizeAI(data);
  }
  if (CFG.AI_ENDPOINT) {
    const r = await fetch(CFG.AI_ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keywords, memo, photo, tone: getTone() }) });
    if (!r.ok) throw new Error("http " + r.status);
    const j = await r.json();
    return { category: j.category || "기타", tags: (j.tags || []).slice(0, 5), journal: j.journal || "", partial: !j.category || !j.tags?.length || !j.journal };
  }
  await sleep(700);
  return localAnalyze({ keywords, memo });
}
function localAnalyze({ keywords, memo, tone }) {       // 내장 분석 (데모/한도 초과 대체용): 취미 사전 매칭 + 말투별 문장
  tone = tone || getTone();
  const words = parseKeywords(keywords), text = (keywords + " " + memo).toLowerCase();
  const hits = matchHobbies(keywords + " " + memo, 3), top = hits[0], strong = top && top.sc >= 6;
  let category = "기타", best = 0;
  for (const [c, ws] of Object.entries(CAT_WORDS)) { const n = ws.filter(w => text.includes(w)).length; if (n > best) { best = n; category = c; } }
  if (strong && (best === 0 || top.sc >= 10)) category = top.cat; else if (!best && top) category = top.cat;
  const exact = top && top.sc >= 10 ? top.name.replace(/\s+/g, "") : null;
  const tags = [...new Set([...words, ...(memo ? parseKeywords(memo).filter(w => w.length >= 2).slice(0, 2) : []), exact && !words.some(w => hnorm(w) === hnorm(exact)) ? exact : null, category !== "기타" ? category : null].filter(Boolean))].slice(0, 5);
  const journal = composeJournal({ words, memo, category, tone, seedKey: keywords + "|" + memo });
  return { category, hobby: top ? top.name : "", tags, journal, partial: (best === 0 && !top) || tags.length < 3 };
}

/* ---------- draft state ---------- */
let tab = "home";
let draft = newDraft();
function newDraft() {
  return { client_record_id: uuid(), date: today(), keywords: "", memo: "", photo: null, cat: "", sub: "", minutes: "", cost: "", with: "",
    preview: null, dirty: { category: false, journal: false }, analyzedKeywords: "", suggestTags: [], pendingJournal: null,
    status: "idle", error: null, saving: false, manual: false, updatedAt: 0 };
}
function hasContent(d = draft) { return !!(d.keywords.trim() || d.memo.trim() || d.photo || d.preview); }
function backup() {
  if (!hasContent()) { localStorage.removeItem(K.DRAFT); return; }
  draft.updatedAt = Date.now();
  jset(K.DRAFT, { ...draft, tabId: TAB_ID, photo: draft.photo && draft.photo.length < 300000 ? draft.photo : null });
}
function pushHistory(d) { const h = jget(K.HIST, []); h.unshift({ at: Date.now(), keywords: d.keywords, memo: d.memo, journal: d.preview?.journal || "" }); jset(K.HIST, h.slice(0, 10)); }

/* ---------- modal helper ---------- */
function modal(html, bind) {
  const root = $("#modal-root"); root.innerHTML = `<div class="modal-bg"><div class="modal">${html}</div></div>`;
  const close = () => root.innerHTML = "";
  bind && bind(root, close);
  return close;
}

/* ---------- routing ---------- */
function go(t) {
  if (tab === "record" && t !== "record" && hasContent() && draft.status !== "saved") return guardLeave(() => { tab = t; render(); });
  tab = t; render();
}
function render() {
  stopGroupLive();
  const gated = sb ? !session : !guestOn();             // Supabase 설정 시 로그인 필수 / 미설정(체험 모드)도 로그인 화면부터
  const ob = !gated && !Onboard.done();                // 첫 로그인: 프로필 → 관심 카테고리 → 기능 소개 → 홈
  $("#tabbar").hidden = gated || ob; $("#btn-bell").hidden = gated || ob;
  if (gated) { renderAuth(); window.scrollTo(0, 0); return; }
  if (ob) { renderOnboard(); window.scrollTo(0, 0); return; }
  if (sb && session && Date.now() - Store.photoTs > 30 * 60 * 1000 && Store.cache.some(r => r.photo_path)) {   // signed URL 만료 전에 갱신
    Store.resolvePhotos().then(() => { if (tab === "home" || tab === "mypage") render(); }).catch(() => {});
  }
  document.querySelectorAll(".tabbar button").forEach(b => b.classList.toggle("on", b.dataset.tab === tab));
  ({ home: renderHome, record: renderRecord, recommend: renderRecommend, mate: renderMate, mypage: renderMyPage }[tab])();
  window.scrollTo(0, 0);
}
function guardLeave(next) {
  modal(`<h2>작성 중인 기록이 있어요</h2><p class="muted">어떻게 할까요?</p>
    <div class="stack">
      <button class="btn" id="g-save">임시저장하고 닫기</button>
      <button class="btn ghost" id="g-keep">계속 작성</button>
      <button class="btn ghost" id="g-del">삭제하고 나가기</button></div>`, (r, close) => {
    $("#g-save", r).onclick = () => { backup(); close(); toast("임시저장했어요"); next(); };
    $("#g-keep", r).onclick = close;
    $("#g-del", r).onclick = () => { localStorage.removeItem(K.DRAFT); draft = newDraft(); close(); next(); };
  });
}

/* ---------- diary card ---------- */
function cardHTML(r, extra = "") {
  const dl = detailLine(r);
  return `<article class="diary ${r.photo ? "" : "nopic"}" ${extra}>${r.photo ? `<div class="pic"><img src="${r.photo}" alt=""></div>` : ""}<div class="body">
    <div class="meta"><span>${esc(r.date)}</span><span>${esc(r.category)}${r.subcategory ? " · " + esc(r.subcategory) : ""}</span></div>
    <div class="jr">${esc(r.journal)}</div>${dl ? `<div class="dline">${esc(dl)}</div>` : ""}
    <div class="chips">${(r.tags || []).map(t => `<span class="chip">#${esc(t)}</span>`).join("")}</div></div></article>`;
}

/* ---------- HOME ---------- */
function renderHome() {
  const recs = Store.cache; const ym = today().slice(0, 7);
  const month = recs.filter(r => r.date.startsWith(ym));
  const days = new Set(month.map(r => r.date)).size;
  const top = Object.entries(month.reduce((a, r) => (a[r.category] = (a[r.category] || 0) + 1, a), {})).sort((a, b) => b[1] - a[1])[0];
  const name = localStorage.getItem("kk_name") || "";
  view.innerHTML = `<h2>${name ? esc(name) + "님, " : ""}안녕하세요</h2><p class="muted">취향의 문을 열다</p>
    <div class="card"><b>오늘의 취미, 한 조각 남겨볼까요?</b><div style="height:10px"></div><button class="btn" id="cta">오늘의 기록</button></div>
    <h3>최근 기록</h3>
    ${recs.length ? `<div class="carousel">${recs.slice(0, 6).map(r => cardHTML(r, `data-id="${esc(r.client_record_id)}"`)).join("")}</div>`
      : `<div class="empty">아직 기록이 없어요.<br>첫 번째 조각을 꽂아보세요.</div>`}
    <h3>이번 달 활동</h3>
    <div class="stats"><div class="stat"><b>${month.length}</b>기록</div><div class="stat"><b>${days}</b>활동일</div><div class="stat"><b>${top ? esc(top[0]) : "-"}</b>대표 취미</div></div>`;
  $("#cta").onclick = () => go("record");
  view.querySelectorAll(".diary[data-id]").forEach(el => el.onclick = () => openDetail(el.dataset.id));
}

/* ---------- RECORD ---------- */
function renderRecord() {
  const saved = jget(K.DRAFT, null);
  const showRestore = saved && saved.tabId && !hasContent() && saved.status !== "saved";
  view.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center"><h2>오늘의 기록</h2><button class="icon-btn" id="close" aria-label="닫기">✕</button></div>
    ${showRestore ? `<div class="banner">이어서 쓸까요? 작성하던 기록이 있어요.<div class="row"><button class="btn small" id="restore">이어서 쓰기</button><button class="btn ghost small" id="discard">삭제</button></div></div>` : ""}
    <div id="net"></div>
    <div class="two"><div class="col">
    <label for="f-date">활동 날짜</label><input type="date" id="f-date" value="${esc(draft.date)}">
    <label for="f-kw">핵심 키워드 <small>(필수 · 공백으로 구분)</small></label>
    <input type="text" id="f-kw" placeholder="예: 도자기 물레 첫작품" value="${esc(draft.keywords)}" autocomplete="off">
    <div id="kw-msg"></div>
    <label>분류 <small>(선택 · 비워 두면 AI가 골라요)</small></label>
    <div class="chips" id="fav-chips">${FavCats.get().map(c => `<span class="chip ${draft.cat === c ? "sel" : ""}" data-fav="${esc(c)}">★ ${esc(c)}</span>`).join("") || `<span class="muted">대분류 옆 ★ 버튼으로 즐겨찾기를 만들 수 있어요</span>`}</div>
    <div class="row2 catrow"><select id="f-cat" aria-label="대분류"><option value="">대분류</option>${Object.keys(CAT_ICON).map(c => `<option ${c === draft.cat ? "selected" : ""}>${c}</option>`).join("")}</select>
      ${subSelectHTML("f-sub", draft.cat, draft.sub, "소분류 (구체적인 취미)")}
      <button class="icon-btn sm" id="fav-toggle" type="button" aria-label="즐겨찾기 카테고리 추가/해제" ${draft.cat ? "" : "disabled"}>${FavCats.get().includes(draft.cat) ? "★" : "☆"}</button></div>
    <details class="more" ${draft.minutes || draft.cost || draft.with ? "open" : ""}><summary>시간 · 금액 · 함께한 사람 <small>(선택)</small></summary>
      <div class="row2"><div><label for="f-min">시간(분)</label><input type="number" id="f-min" inputmode="numeric" min="0" max="1440" placeholder="예: 90" value="${esc(draft.minutes)}"></div>
        <div><label for="f-cost">금액(원)</label><input type="number" id="f-cost" inputmode="numeric" min="0" max="100000000" placeholder="예: 25000" value="${esc(draft.cost)}"></div></div>
      <label for="f-with">함께한 사람 <small>(쉼표로 구분, 5명까지)</small></label><input type="text" id="f-with" maxlength="120" placeholder="예: 민지, 준호" value="${esc(draft.with)}" autocomplete="off"></details>
    </div><div class="col">
    <label>활동 사진 <small>(선택)</small></label>
    <div class="photo-box ${draft.photo ? "" : "empty"}" id="photo-box">${draft.photo ? `<img src="${draft.photo}" alt="">` : "탭해서 사진 추가<br><small>사진 없이 글로만 남겨도 괜찮아요</small>"}</div>
    <input type="file" id="f-photo" accept="image/*" hidden>
    ${draft.photo ? `<button class="btn ghost small" id="photo-del" style="margin-top:6px">사진 지우기</button>` : ""}
    <label for="f-memo">활동 메모 <small>(선택)</small></label>
    <textarea id="f-memo" placeholder="그날의 분위기나 감정을 적어보세요">${esc(draft.memo)}</textarea>
    <label>일지 말투</label>
    <div class="chips" id="tone-chips">${Object.entries(TONES).map(([k, l]) => `<span class="chip ${getTone() === k ? "sel" : ""}" data-tone="${k}">${l}</span>`).join("")}</div>${toneExHTML(getTone())}
    <details class="more"><summary>말투별 예시 모두 보기</summary>${Object.keys(TONES).map(k => `<div class="tone-ex"><span class="muted">${esc(TONES[k])}</span><div>“${esc(TONE_EX[k])}”</div></div>`).join("")}</details>
    </div></div>
    <div style="height:14px"></div>
    <button class="btn" id="analyze" ${draft.status === "loading" ? "disabled" : ""}>${draft.status === "loading" ? "분석 중…" : draft.preview ? "다시 분석하기" : "AI로 일지 만들기"}</button>
    <div id="preview-area"></div>`;
  $("#close").onclick = () => hasContent() ? guardLeave(() => go("home")) : go("home");
  if (showRestore) {
    $("#restore").onclick = () => { draft = { ...newDraft(), ...saved, status: "idle", saving: false }; delete draft.tabId; renderRecord(); };
    $("#discard").onclick = () => { localStorage.removeItem(K.DRAFT); renderRecord(); };
  }
  $("#f-date").onchange = e => { draft.date = e.target.value; backup(); };
  $("#f-kw").oninput = e => { draft.keywords = e.target.value; e.target.classList.remove("invalid"); backup(); updateKwHint(); };
  $("#f-memo").oninput = e => { draft.memo = e.target.value; backup(); };
  $("#f-cat").onchange = e => { draft.cat = e.target.value; draft.sub = ""; if (draft.preview) { draft.preview.category = draft.cat || draft.preview.category; draft.dirty.category = !!draft.cat; } backup(); renderRecord(); };
  $("#f-sub").onchange = e => { draft.sub = e.target.value; if (draft.sub && !draft.keywords.trim()) { draft.keywords = draft.sub; $("#f-kw").value = draft.sub; updateKwHint(); } backup(); };
  $("#fav-toggle").onclick = () => { if (!draft.cat) return; const on = FavCats.toggle(draft.cat); toast(on ? `${draft.cat} 즐겨찾기에 추가했어요` : `${draft.cat} 즐겨찾기에서 뺐어요`); renderRecord(); };
  document.querySelectorAll("#fav-chips [data-fav]").forEach(c => c.onclick = () => { draft.cat = draft.cat === c.dataset.fav ? "" : c.dataset.fav; draft.sub = ""; if (draft.preview && draft.cat) { draft.preview.category = draft.cat; draft.dirty.category = true; } backup(); renderRecord(); });
  $("#f-min").oninput = e => { draft.minutes = e.target.value; backup(); };
  $("#f-cost").oninput = e => { draft.cost = e.target.value; backup(); };
  $("#f-with").oninput = e => { draft.with = e.target.value; backup(); };
  $("#photo-box").onclick = () => $("#f-photo").click();
  $("#f-photo").onchange = async e => { const f = e.target.files[0]; if (f) { draft.photo = await downscale(f); backup(); renderRecord(); } };
  const pd = $("#photo-del"); if (pd) pd.onclick = () => { draft.photo = null; backup(); renderRecord(); };
  $("#analyze").onclick = runAnalyze;
  document.querySelectorAll("#tone-chips [data-tone]").forEach(c => c.onclick = () => {
    localStorage.setItem("kk_tone", c.dataset.tone); document.querySelectorAll("#tone-chips .chip").forEach(x => x.classList.toggle("sel", x === c)); $("#tone-ex").outerHTML = toneExHTML(c.dataset.tone);
    if (draft.preview && !draft.dirty.journal) toast("말투를 바꿨어요. ‘다시 분석하기’를 누르면 반영돼요", 2800);
  });
  updateKwHint(); renderPreview(); renderNet();
}
function downscale(file, m = 720, q = 0.7) {
  return new Promise(res => {
    const img = new Image(), fr = new FileReader();
    fr.onload = () => { img.onload = () => { const s = Math.min(1, m / Math.max(img.width, img.height)); const c = document.createElement("canvas"); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s); const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(img, 0, 0, c.width, c.height); res(c.toDataURL("image/jpeg", q)); }; img.src = fr.result; };
    fr.readAsDataURL(file);
  });
}
function updateKwHint() {
  const box = $("#kw-msg"); if (!box) return;
  const changed = draft.preview && draft.keywords.trim() !== draft.analyzedKeywords.trim() && validKeywords(draft.keywords);
  const unk = unknownHobby(draft.keywords);
  box.innerHTML = (changed ? `<div class="chips"><span class="chip guide" id="reanalyze-chip">새 키워드로 재분석할까요?</span></div>` : "")
    + (unk ? `<div class="chips"><span class="chip sug" id="reg-chip">‘${esc(unk)}’ 새 취미로 등록할까요?</span></div>` : "");
  const c = $("#reanalyze-chip"); if (c) c.onclick = runAnalyze;
  const rg = $("#reg-chip"); if (rg) rg.onclick = () => openHobbyForm(unk, () => updateKwHint());
}
function renderNet() {
  const n = $("#net"); if (!n) return;
  if (draft.status === "error") {
    n.innerHTML = `<div class="err"><b>인터넷에 연결되어 있지 않아요</b><div class="muted">연결을 확인한 뒤 다시 시도하거나, 직접 작성할 수 있어요.</div>
      <div class="row"><button class="btn small" id="retry">다시 시도</button><button class="btn ghost small" id="manual">직접 작성으로 전환</button></div></div>`;
    $("#retry").onclick = runAnalyze;
    $("#manual").onclick = () => { draft.manual = true; draft.status = "idle"; draft.preview = draft.preview || { category: "기타", tags: parseKeywords(draft.keywords).slice(0, 5), journal: "" }; draft.analyzedKeywords = draft.keywords; backup(); renderRecord(); };
  } else n.innerHTML = "";
}

async function runAnalyze() {
  const kwEl = $("#f-kw");
  if (!validKeywords(draft.keywords)) {
    kwEl.classList.add("invalid"); $("#kw-msg").innerHTML = `<div class="inline-warn">키워드를 1개 이상(2자 이상) 입력해 주세요.</div>`; kwEl.focus(); return;
  }
  draft.status = "loading"; draft.error = null; renderRecord();
  try {
    const ai = await analyze({ keywords: draft.keywords, memo: draft.memo, photo: draft.photo });
    mergeAI(ai); draft.status = "ready"; draft.partial = ai.partial;
    draft.aiNote = ai.fallback || "";
    if (ai.fallback) toast("AI 서버에서 답을 받지 못해 간이 분석으로 만들었어요. 직접 고쳐 쓸 수 있어요.", 4500);
    else if (ai.quota) toast(ai.quota === "service" ? "지금 AI 이용자가 많아 잠시 쉬고 있어요. 간이 분석으로 만들었어요(내 한도는 그대로예요)" : "오늘의 AI 분석 한도를 모두 써서 간이 분석으로 만들었어요", 4500);
    else if (aiRemaining != null && aiRemaining <= 3) toast(`오늘 AI 분석이 ${aiRemaining}번 남았어요`, 3000);
  } catch { draft.status = "error"; }
  backup(); renderRecord();
}
// Dirty check: 사용자 수정 필드는 보호, 나머지는 자동 갱신
function mergeAI(ai) {
  if (draft.cat) ai = { ...ai, category: draft.cat };         // 직접 고른 대분류가 우선
  if (!draft.preview) { draft.preview = { category: ai.category, tags: ai.tags, journal: ai.journal }; draft.dirty = { category: false, journal: false }; draft.suggestTags = []; draft.pendingJournal = null; }
  else {
    const p = draft.preview;
    if (draft.dirty.category) { /* 보호 */ } else p.category = ai.category;
    if (draft.dirty.journal) { if (ai.journal && ai.journal !== p.journal) draft.pendingJournal = ai.journal; } else { p.journal = ai.journal; draft.pendingJournal = null; }
    draft.suggestTags = ai.tags.filter(t => !p.tags.includes(t));      // 기존 확정 태그 유지, 새 태그는 제안
  }
  draft.analyzedKeywords = draft.keywords;
}

function renderPreview() {
  const a = $("#preview-area"); if (!a || !draft.preview) return;
  const p = draft.preview;
  const preview = { ...p, date: draft.date, photo: draft.photo };
  a.innerHTML = `<h3>다이어리 미리보기</h3>
    ${draft.aiNote ? `<div class="tip">AI 연결 문제: ${esc(draft.aiNote)} — 간이 분석 결과예요.</div>` : ""}
    ${draft.partial ? `<div class="tip">일부만 인식했어요. 키워드를 조금 더 구체적으로 추가하면 더 정확해져요.</div>` : ""}
    <div class="diary ${draft.photo ? "" : "nopic"}">${draft.photo ? `<div class="pic"><img src="${draft.photo}" alt=""></div>` : ""}
      <div class="body"><div class="meta"><span>${esc(draft.date)}</span>
        <span><select id="p-cat" style="width:auto;padding:4px 8px">${Object.keys(CAT_ICON).map(c => `<option ${c === p.category ? "selected" : ""}>${c}</option>`).join("")}</select>${draft.dirty.category ? `<span class="dirty-mark">수정됨</span>` : ""}</span></div>
        <div class="jr edit-field" id="p-journal" contenteditable="true" data-ph="일지를 입력하세요">${esc(p.journal)}</div>${draft.dirty.journal ? `<span class="dirty-mark">수정됨</span>` : ""}
        <div class="chips" id="p-tags">${p.tags.map((t, i) => `<span class="chip sel" data-i="${i}">#${esc(t)}<span class="tag-x">✕</span></span>`).join("")}
          <input type="text" id="p-newtag" placeholder="+ 태그" style="width:90px;padding:4px 10px;border-radius:999px"></div></div></div>
    ${draft.pendingJournal ? `<div class="banner">새 AI 일지 제안: “${esc(draft.pendingJournal)}”<div class="row"><button class="btn small" id="swap-j">새 AI 일지로 교체하기</button><button class="btn ghost small" id="keep-j">내 글 유지</button></div></div>` : ""}
    ${draft.suggestTags.length ? `<div class="muted">추천 태그</div><div class="chips">${draft.suggestTags.map((t, i) => `<span class="chip sug" data-s="${i}">+ ${esc(t)}</span>`).join("")}</div>` : ""}
    <div style="height:10px"></div>
    <button class="btn" id="save" ${draft.saving ? "disabled" : ""}>${draft.saving ? "저장 중…" : "다이어리에 꽂기"}</button>`;
  $("#p-cat").onchange = e => { p.category = e.target.value; draft.dirty.category = true; if (draft.cat !== p.category) { draft.cat = p.category; draft.sub = ""; } backup(); renderPreview(); };
  $("#p-journal").oninput = e => { p.journal = e.target.textContent.trim(); draft.dirty.journal = true; backup(); };
  $("#p-journal").onblur = () => renderPreview();
  a.querySelectorAll("#p-tags .chip").forEach(c => c.onclick = () => { p.tags.splice(+c.dataset.i, 1); backup(); renderPreview(); });
  $("#p-newtag").onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); const v = e.target.value.trim().replace(/^#/, ""); if (v && !p.tags.includes(v) && p.tags.length < 8) { p.tags.push(v); backup(); renderPreview(); } } };
  a.querySelectorAll("[data-s]").forEach(c => c.onclick = () => { const t = draft.suggestTags[+c.dataset.s]; if (!p.tags.includes(t)) p.tags.push(t); draft.suggestTags.splice(+c.dataset.s, 1); backup(); renderPreview(); });
  const sj = $("#swap-j"); if (sj) { sj.onclick = () => { pushHistory(draft); p.journal = draft.pendingJournal; draft.pendingJournal = null; draft.dirty.journal = false; backup(); renderPreview(); }; $("#keep-j").onclick = () => { draft.pendingJournal = null; renderPreview(); }; }
  $("#save").onclick = saveRecord;
}

async function saveRecord() {
  if (draft.saving) return;                          // 잠금 (디바운스)
  if (!validKeywords(draft.keywords)) return $("#f-kw").focus();
  if (!draft.preview?.journal?.trim()) { toast("일지를 한 줄 입력해 주세요"); return $("#p-journal").focus(); }
  draft.saving = true; const btn = $("#save"); if (btn) { btn.disabled = true; btn.textContent = "저장 중…"; }
  const mins = String(draft.minutes).trim(), cost = String(draft.cost).trim(), comp = parseWith(draft.with);
  if (mins !== "" && !(+mins >= 0 && +mins <= 1440)) { draft.saving = false; toast("시간은 0~1440분 사이로 입력해 주세요"); return renderPreview(); }
  if (cost !== "" && !(+cost >= 0 && +cost <= 100000000)) { draft.saving = false; toast("금액은 0~1억 원 사이로 입력해 주세요"); return renderPreview(); }
  if (bannedHit(comp)) { draft.saving = false; toast(BAN_MSG); return renderPreview(); }
  const picked = draft.sub && Hobby.all().some(h => h.name === draft.sub) ? draft.sub : "";          // 고른 소분류(구체적인 취미)가 곧 취미 이름
  const autoSub = draft.sub || (() => { const h = matchHobbies(draft.keywords + " " + draft.memo, 1)[0]; return h && h.cat === draft.preview.category ? h.name : ""; })();
  const rec = { client_record_id: draft.client_record_id, date: draft.date, keywords: draft.keywords, memo: draft.memo, photo: draft.photo, category: draft.preview.category, tags: draft.preview.tags, journal: draft.preview.journal,
    hobby: picked || (matchHobbies(draft.keywords || "", 1)[0] || {}).name || null, subcategory: autoSub || null, minutes: mins === "" ? null : Math.round(+mins), cost: cost === "" ? null : Math.round(+cost), companions: comp };
  try {
    await Store.upsert(rec);                          // 응답 유실 후 재시도해도 같은 id -> 중복 없음
    draft.status = "saved"; localStorage.removeItem(K.DRAFT);
    stampAnim(); toast("오늘의 취미 한 조각이 다이어리에 잘 꽂혔어요!");
    setTimeout(() => { draft = newDraft(); archiveState.sort = "desc"; archiveState.cat = "전체"; archiveState.q = ""; myState.seg = "feed"; myState.shown = 30; tab = "mypage"; render(); }, 1100);
  } catch { draft.saving = false; toast("저장에 실패했어요. 다시 눌러도 중복 저장되지 않아요."); backup(); renderPreview(); }
}
function stampAnim() { const d = document.createElement("div"); d.className = "stamp"; d.innerHTML = "<span>✓</span>"; document.body.appendChild(d); setTimeout(() => d.remove(), 1000); }

/* ---------- ARCHIVE ---------- */
const archiveState = { cat: "전체", q: "", sort: "desc" };
function openDetail(id) {
  const r = Store.cache.find(x => x.client_record_id === id); if (!r) return;
  modal(`${cardHTML(r)}<div class="stack"><button class="btn" id="d-edit">수정</button><button class="btn ghost" id="d-del">삭제</button><button class="btn ghost" id="d-close">닫기</button></div>`, (root, close) => {
    $("#d-close", root).onclick = close;
    $("#d-del", root).onclick = () => { if (confirm("이 기록을 삭제할까요?")) { Store.remove(id).then(() => { close(); toast("삭제했어요"); render(); }); } };
    $("#d-edit", root).onclick = () => {
      close();
      modal(`<h2>기록 수정</h2><label>카테고리</label><select id="e-cat">${Object.keys(CAT_ICON).map(c => `<option ${c === r.category ? "selected" : ""}>${c}</option>`).join("")}</select>
        <label>소분류</label>${subSelectHTML("e-sub", r.category, r.subcategory, "없음")}
        <label>일지</label><textarea id="e-j">${esc(r.journal)}</textarea>
        <div class="row2"><div><label for="e-min">시간(분)</label><input type="number" id="e-min" min="0" max="1440" value="${r.minutes ?? ""}"></div><div><label for="e-cost">금액(원)</label><input type="number" id="e-cost" min="0" max="100000000" value="${r.cost ?? ""}"></div></div>
        <label for="e-with">함께한 사람 <small>(쉼표로 구분)</small></label><input type="text" id="e-with" maxlength="120" value="${esc((r.companions || []).join(", "))}">
        <label>태그 <small>(쉼표로 구분)</small></label><input type="text" id="e-t" value="${esc((r.tags || []).join(", "))}">
        <div class="stack"><button class="btn" id="e-save">저장</button><button class="btn ghost" id="e-cancel">취소</button></div>`, (rt, c2) => {
        $("#e-cancel", rt).onclick = c2;
        $("#e-cat", rt).onchange = () => { $("#e-sub", rt).outerHTML = subSelectHTML("e-sub", $("#e-cat", rt).value, "", "없음"); };
        $("#e-save", rt).onclick = async () => {
          const j = $("#e-j", rt).value.trim(); if (!j) return toast("일지를 입력해 주세요");
          const em = $("#e-min", rt).value.trim(), ec = $("#e-cost", rt).value.trim(), ew = parseWith($("#e-with", rt).value);
          if ((em !== "" && !(+em >= 0 && +em <= 1440)) || (ec !== "" && !(+ec >= 0 && +ec <= 100000000))) return toast("시간·금액 범위를 확인해 주세요");
          if (bannedHit(ew)) return toast(BAN_MSG);
          const esub = $("#e-sub", rt).value || null;
          await Store.upsert({ ...r, category: $("#e-cat", rt).value, subcategory: esub, hobby: esub && Hobby.all().some(h => h.name === esub) ? esub : r.hobby, minutes: em === "" ? null : Math.round(+em), cost: ec === "" ? null : Math.round(+ec), companions: ew, journal: j, tags: $("#e-t", rt).value.split(",").map(s => s.trim().replace(/^#/, "")).filter(Boolean) });
          c2(); toast("수정했어요"); render();
        };
      });
    };
  });
}

/* ---------- P1: GROWTH REPORT & RECOMMEND ---------- */
const PALETTE = ["#6F4E37", "#D47E30", "#6D3B07", "#E8B77A", "#A8805F", "#F5F5DC"];      // 스파이스 모카 (#6F4E37 #D47E30 #F5F5DC #6D3B07) + 중간 톤
/* 추천 조건(취향 설문): 이 기기에 저장돼서 다음에 다시 열어도 유지됩니다 */
const BUDGET_STEPS = [0, 10000, 20000, 30000, 50000, 70000, 100000, 150000, 200000, 300000, null];         // null = 상관없음
const HOURS_STEPS = [1, 2, 3, 5, 7, 10, null];
const ENERGY_LABEL = ["아주 정적인 편", "조금 정적인 편", "상관없어요 (중간)", "조금 활동적인 편", "아주 활동적인 편"];
const PEOPLE_OPTS = [["any", "상관없어요"], ["solo", "혼자"], ["duo", "둘이서"], ["small", "3~5명"], ["group", "6명 이상"]];
const SESS_OPTS = [["any", "상관없어요"], ["short", "30분 이내"], ["mid", "1~2시간"], ["long", "반나절 이상"]];
const TIME_OPTS = ["아침", "낮", "저녁", "밤", "주말"];
const PLACE_OPTS = [["any", "상관없어요"], ["in", "실내"], ["out", "실외"]];
const GOAL_OPTS = ["스트레스 해소", "새로운 사람 만나기", "실력 키우기", "작품 만들기", "건강·체력", "혼자만의 시간"];
const PREF_DEFAULT = { people: "any", budget: 10, hours: 6, sess: "any", times: [], energy: 2, place: "any", goals: [] };
const Prefs = {
  get() { const p = jget("kk_recprefs", {}); return { ...PREF_DEFAULT, ...p, times: Array.isArray(p.times) ? p.times : [], goals: Array.isArray(p.goals) ? p.goals : [] }; },
  set(p) { jset("kk_recprefs", p); },
};
const recState = { sub: "month", p: Prefs.get(), results: null, loading: false, note: "", mateRes: {} };
const budgetText = i => BUDGET_STEPS[i] == null ? "상관없어요" : BUDGET_STEPS[i] === 0 ? "거의 무료" : `${fmtBudget(BUDGET_STEPS[i]).replace(" 내외", "")} 이하`;
const hoursText = i => HOURS_STEPS[i] == null ? "상관없어요" : `주 ${HOURS_STEPS[i]}시간 이하`;
const prefsActive = p => p.people !== "any" || p.budget !== 10 || p.hours !== 6 || p.sess !== "any" || p.times.length || p.energy !== 2 || p.place !== "any" || p.goals.length;
/* 취미별 성향(활동성·인원·장소)은 사전에 없어서 분야 기본값 + 이름 키워드로 가늠한 값이에요 */
const CAT_ATTR = { 공예: [1, "s", "in"], 미술: [1, "s", "in"], 사진: [2, "sd", "out"], 음악: [1, "sg", "in"], 공연: [3, "g", "in"], 운동: [4, "sdg", "out"], 아웃도어: [4, "dg", "out"], 요리: [1, "sdg", "in"], 식물: [1, "s", "in"], 독서: [0, "sg", "in"], 학습: [0, "sg", "in"], 게임: [1, "dg", "in"], 라이프: [1, "sd", "in"], 여행: [3, "dg", "out"], 마음: [0, "s", "in"], 기타: [1, "sd", "in"] };
function attrOf(name, cat, sub) {
  let [act, ppl, place] = CAT_ATTR[cat] || CAT_ATTR.기타; const n = name + " " + (sub || "");
  if (/축구|풋살|농구|야구|배구|럭비|하키|핸드볼|족구|피구|줄다리기/.test(n)) { act = 4; ppl = "g"; place = "out"; }
  else if (/테니스|배드민턴|탁구|스쿼시|볼링|당구|펜싱|복싱|킥복싱|태권|유도|주짓수/.test(n)) { act = 3; ppl = "dg"; place = "in"; }
  else if (/러닝|달리기|마라톤|자전거|사이클|등산|트레킹|하이킹|클라이밍|서핑|스키|스노보드|수영|카약|패들/.test(n)) { act = 4; ppl = "sdg"; place = "out"; }
  else if (/요가|필라테스|스트레칭|명상|태극|기공/.test(n)) { act = Math.min(act, 2); ppl = "sg"; place = "in"; }
  else if (/합주|밴드|합창|오케스트라|연극|뮤지컬|댄스|춤|방탈출|보드게임|동호회|모임|스터디|독서 ?모임/.test(n)) { ppl = "g"; if (/방탈출|보드게임/.test(n)) ppl = "dg"; }
  else if (/뜨개|자수|십자수|캘리|필사|일기|드로잉|수채|유화|일러스트|감상|퍼즐|조립|프라모델|수집|바둑|체스/.test(n)) { act = Math.min(act, 1); ppl = /바둑|체스/.test(n) ? "sd" : "s"; place = "in"; }
  else if (/낚시|캠핑|산책|탐조|별|천체|출사|텃밭|가드닝/.test(n)) { place = "out"; if (act < 2) act = 2; }
  return { act, ppl: new Set(ppl.split("")), place };
}
const PEOPLE_KEY = { solo: "s", duo: "d", small: "g", group: "g" };
const GOAL_CATS = { "스트레스 해소": ["마음", "운동", "음악", "미술", "식물"], "실력 키우기": ["학습", "음악", "운동", "미술"], "작품 만들기": ["공예", "미술", "사진", "요리", "라이프"], "건강·체력": ["운동", "아웃도어", "마음", "요리"] };
/* 조건과 맞지 않는 취미는 제외(인원·활동성 차이가 큰 경우), 나머지는 점수로 반영. d = 점수 가감, fit = 카드에 보여 줄 맞는 이유 */
function prefFit(h, p) {
  if (!p) return { ok: true, d: 0, fit: [] };
  const a = attrOf(h.name, h.cat, h.sub), fit = []; let d = 0;
  if (p.people !== "any") {
    if (!a.ppl.has(PEOPLE_KEY[p.people])) return { ok: false };
    d += 1.2; fit.push({ solo: "혼자 하기 좋아요", duo: "둘이서 하기 좋아요", small: "소규모로 즐겨요", group: "여럿이 함께해요" }[p.people]);
  }
  if (p.energy !== 2) {
    const diff = Math.abs(a.act - p.energy); if (diff >= 3) return { ok: false };
    d += diff === 0 ? 1.2 : diff === 1 ? 0.3 : -1.5; if (diff <= 1) fit.push(p.energy > 2 ? "활동적인 취미" : "차분한 취미");
  }
  if (p.place !== "any") { if (a.place === p.place) { d += 0.8; fit.push(p.place === "in" ? "실내 활동" : "야외 활동"); } else d -= 2; }
  if (p.sess === "short" && h.hours > 3) d -= 1.5; else if (p.sess === "short" && h.hours <= 2) { d += 0.5; fit.push("짧게 즐겨요"); }
  if (p.sess === "long" && h.hours >= 4) { d += 0.8; fit.push("시간을 넉넉히 써요"); } else if (p.sess === "long" && h.hours <= 1) d -= 0.8;
  if (p.times.includes("밤") && a.act >= 3 && a.place === "out") d -= 1;
  if (p.times.includes("아침") && ["운동", "아웃도어", "마음", "식물"].includes(h.cat)) d += 0.5;
  if (p.times.includes("주말") && (["아웃도어", "여행"].includes(h.cat) || h.hours >= 4)) d += 0.6;
  p.goals.forEach(g => {
    if ((GOAL_CATS[g] || []).includes(h.cat)) { d += 0.8; fit.push(g); }
    else if (g === "새로운 사람 만나기" && a.ppl.has("g")) { d += 1; fit.push(g); }
    else if (g === "혼자만의 시간" && a.ppl.has("s")) { d += 0.8; fit.push(g); }
  });
  return { ok: true, d, fit: [...new Set(fit)].slice(0, 3) };
}
function renderRecommend() {
  view.innerHTML = `<h2>추천</h2><div class="chips">
    <span class="chip ${recState.sub === "month" ? "sel" : ""}" data-s="month">이달의 취미</span>
    <span class="chip ${recState.sub === "rec" ? "sel" : ""}" data-s="rec">나에게 맞는 취미</span></div><div id="rec-body"></div>`;
  view.querySelectorAll("[data-s]").forEach(c => c.onclick = () => { recState.sub = c.dataset.s; renderRecommend(); });
  recState.sub === "month" ? drawMonth() : drawRec();
}
function barChart(items) {
  const W = 320, H = 150, pad = 22, max = Math.max(1, ...items.map(i => i.value)), bw = W / items.length, dense = items.length > 14;
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="활동 횟수 막대 그래프">` + items.map((it, i) => {
    const h = (H - pad - 20) * it.value / max, w = bw * (dense ? 0.7 : 0.6), x = i * bw + (bw - w) / 2, y = H - pad - h;
    return `<rect x="${x}" y="${y}" width="${w}" height="${Math.max(h, 2)}" rx="${dense ? 2.5 : 7}" fill="${it.cur ? "#6D3B07" : it.value ? "#D47E30" : "#EFE6CF"}"/>
      ${it.value && (!dense || h > 0) ? `<text x="${x + w / 2}" y="${y - 4}" text-anchor="middle" font-size="${dense ? 9 : 12}" fill="#4a3526">${it.value}</text>` : ""}
      ${it.label !== "" ? `<text x="${x + w / 2}" y="${H - 6}" text-anchor="middle" font-size="${dense ? 10 : 11}" fill="#79624c">${it.label}</text>` : ""}`;
  }).join("") + `</svg>`;
}
const MONTH_SAMPLE = [   // 체험 모드용 예시 데이터 (실제 집계가 아님)
  { hobby: "달리기", category: "운동", users: 128, records: 402, prev_users: 96 }, { hobby: "독서", category: "독서", users: 114, records: 305, prev_users: 110 },
  { hobby: "캠핑", category: "여행", users: 87, records: 140, prev_users: 31 }, { hobby: "요가", category: "운동", users: 76, records: 233, prev_users: 70 },
  { hobby: "도자기 제작", category: "공예", users: 64, records: 150, prev_users: 22 }, { hobby: "등산", category: "운동", users: 59, records: 120, prev_users: 61 },
  { hobby: "수채화", category: "미술", users: 41, records: 98, prev_users: 15 }, { hobby: "필라테스", category: "운동", users: 38, records: 120, prev_users: 35 },
];
const MonthApi = {
  async load() {
    if (sb && session) { const { data, error } = await sb.rpc("monthly_hobbies", { p_min_users: 3, p_limit: 30 }); if (error) throw error; return { rows: data || [], sample: false }; }
    return { rows: MONTH_SAMPLE, sample: true };
  },
};
let monthState = { data: null, err: false };
async function drawMonth() {
  const body = $("#rec-body"), m = +today().split("-")[1]; body.className = "grid2";
  const head = sample => `<div class="card"><b>${m}월의 취미는?</b><div class="muted">이번 달 낙낙 사용자들이 많이 즐기고 있는 취미예요${sample ? " (체험 모드 예시 데이터)" : ""}</div></div>`;
  if (!monthState.data) {
    body.innerHTML = head(false) + `<div class="skeleton"></div>`;
    try { monthState = { data: await MonthApi.load(), err: false }; } catch { monthState = { data: null, err: true }; }
    if (tab !== "recommend" || recState.sub !== "month") return;
  }
  if (monthState.err) { body.innerHTML = `<div class="err">이달의 취미를 불러오지 못했어요.<div class="row"><button class="btn small" id="mo-retry">다시 시도</button></div></div>`; $("#mo-retry").onclick = () => { monthState = { data: null, err: false }; drawMonth(); }; return; }
  const { rows, sample } = monthState.data, mine = new Set(Store.cache.map(hobbyOf)), want = new Set(Interests.get());
  if (!rows.length) { body.innerHTML = head(sample) + `<div class="empty">아직 집계할 만큼 모이지 않았어요.<br><span class="muted">개인정보 보호를 위해 서로 다른 3명 이상이 즐긴 취미만 보여드려요.</span></div>`; return; }
  const top = [...rows].sort((x, y) => y.users - x.users || y.records - x.records).slice(0, 5), mx = top[0].users;
  const hot = rows.filter(r => r.users > r.prev_users).sort((x, y) => (y.users - y.prev_users) - (x.users - x.prev_users) || y.users - x.users).slice(0, 5);
  const badge = h => mine.has(h) ? `<span class="chip tiny sel">하는 중</span>` : want.has(h) ? `<span class="chip tiny">관심</span>` : "";
  const row = (r, i, right, w) => `<button type="button" class="mrow" data-rec-go="${esc(r.hobby)}" aria-label="${esc(r.hobby)} 기록하기"><span class="rk-n">${i + 1}</span>
      <span class="mr-main"><span class="mr-name">${esc(r.hobby)} ${badge(r.hobby)}</span><small>${esc(r.category || "")}</small></span><i style="width:${w}%"></i><em>${right}</em></button>`;
  body.innerHTML = head(sample) +
    `<div class="card"><b>가장 많이 즐기는 취미 TOP ${top.length}</b><div class="muted">즐긴 사람 수 기준이에요</div><div class="mrows">${top.map((r, i) => row(r, i, `${r.users}명`, Math.max(10, r.users / mx * 100))).join("")}</div></div>` +
    (hot.length ? `<div class="card"><b>요즘 뜨는 취미</b><div class="muted">지난달보다 즐기는 사람이 늘어난 취미예요</div><div class="mrows">${hot.map((r, i) => row(r, i, r.prev_users ? `+${r.users - r.prev_users}명` : "새로 인기", Math.max(10, (r.users - r.prev_users) / (hot[0].users - hot[0].prev_users) * 100))).join("")}</div></div>` : "") +
    `<p class="muted" style="text-align:center;font-size:15px">서로 다른 3명 이상이 즐긴 취미만 익명으로 집계해요. 취미를 누르면 바로 기록할 수 있어요</p>`;
  body.querySelectorAll("[data-rec-go]").forEach(b => b.onclick = () => startRecordWith(b.dataset.recGo));
}
const CATALOG = [
  { name: "수채화 드로잉", cat: "미술", level: "입문", budget: 30000, hours: 2, items: ["수채 물감 12색", "수채화 용지", "붓 2자루"], rel: ["그림", "드로잉", "스케치", "일러스트"], near: ["사진", "식물"] },
  { name: "핸드드립 커피", cat: "요리", level: "입문", budget: 50000, hours: 1, items: ["드리퍼", "서버", "원두", "핸드밀(선택)"], rel: ["커피", "카페"], near: ["독서"] },
  { name: "러닝 5K 도전", cat: "운동", level: "입문", budget: 80000, hours: 3, items: ["러닝화", "러닝 양말", "러닝 기록 앱"], rel: ["러닝", "달리기", "운동"], near: ["사진"] },
  { name: "코바늘 뜨개 소품", cat: "공예", level: "입문", budget: 20000, hours: 2, items: ["코바늘", "면사 3볼", "돗바늘"], rel: ["뜨개", "자수", "공예"], near: ["독서", "음악"] },
  { name: "캘리그라피 필사", cat: "미술", level: "입문", budget: 15000, hours: 1, items: ["붓펜", "연습 노트", "좋아하는 문장"], rel: ["캘리", "필사"], near: ["독서"] },
  { name: "필름카메라 산책", cat: "사진", level: "초급", budget: 100000, hours: 2, items: ["필름카메라", "필름 2롤"], rel: ["사진", "필름", "촬영"], near: ["식물", "미술"] },
  { name: "반려식물 키우기", cat: "식물", level: "입문", budget: 25000, hours: 1, items: ["화분", "배양토", "초보용 식물 1개"], rel: ["식물", "화분", "가드닝"], near: ["요리", "사진"] },
  { name: "우쿨렐레 입문", cat: "음악", level: "초급", budget: 70000, hours: 3, items: ["우쿨렐레", "튜너", "코드표"], rel: ["기타", "노래", "연주"], near: ["독서", "공예"] },
  { name: "홈 베이킹 쿠키", cat: "요리", level: "입문", budget: 30000, hours: 2, items: ["계량 저울", "오븐 팬", "기본 재료"], rel: ["베이킹", "쿠키", "빵"], near: ["공예"] },
  { name: "요가 홈트레이닝", cat: "운동", level: "입문", budget: 30000, hours: 3, items: ["요가 매트", "편한 복장", "영상 루틴"], rel: ["요가", "필라테스", "스트레칭"], near: ["식물", "독서"] },
  { name: "도자기 원데이 클래스", cat: "공예", level: "입문", budget: 60000, hours: 2, items: ["공방 예약", "앞치마"], rel: ["도자기", "물레", "공방"], near: ["미술", "요리"] },
  { name: "독서 모임 참여", cat: "독서", level: "입문", budget: 15000, hours: 3, items: ["읽을 책 1권", "독서 노트"], rel: ["책", "에세이", "소설"], near: ["음악", "미술", "사진"] },
  { name: "등산·트레킹", cat: "운동", level: "초급", budget: 100000, hours: 5, items: ["등산화", "배낭", "물통"], rel: ["등산", "산책"], near: ["사진", "식물"] },
  { name: "디지털 일러스트", cat: "미술", level: "초급", budget: 100000, hours: 3, items: ["태블릿", "드로잉 앱", "펜"], rel: ["그림", "일러스트"], near: ["음악", "사진"] },
];
function buildProfile() {
  const recs = Store.cache, catCount = {}, tagCount = {};
  recs.forEach(r => { catCount[r.category] = (catCount[r.category] || 0) + 1; (r.tags || []).forEach(t => tagCount[t] = (tagCount[t] || 0) + 1); parseKeywords(r.keywords || "").forEach(t => tagCount[t] = (tagCount[t] || 0) + 1); });
  return {
    total: recs.length,
    cats: Object.entries(catCount).sort((a, b) => b[1] - a[1]),
    tags: Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 15).map(e => e[0]),
    journals: recs.slice(0, 5).map(r => r.journal),
    subs: (() => { const c = {}; recs.forEach(r => { const m = matchHobbies(r.keywords || "", 1)[0]; if (m && m.sc >= 6 && m.sub) c[m.sub] = (c[m.sub] || 0) + 1; }); return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v / Math.max(recs.length, 1)])); })(),
    keywords: recs.map(r => r.keywords || "").join(" "),
  };
}
function withInterests(p) {                            // 관심 취미의 소분류를 취향 신호로 약하게 반영
  Interests.get().forEach(n => { const h = HB_BASE.find(x => x.name === n); if (h && h.sub) p.subs[h.sub] = Math.max(p.subs[h.sub] || 0, 0.5); });
  return p;
}
/* ---------- 취미 추천 엔진 (취미 사전 기반) ---------- */
const CAT_DEFAULT = {
  공예: [40000, 2, ["기본 재료 세트", "작업 매트", "튜토리얼 영상"]], 미술: [30000, 2, ["기본 도구 세트", "스케치북", "따라 그릴 참고 이미지"]],
  사진: [50000, 2, ["카메라 또는 스마트폰", "보정 앱", "촬영할 산책 코스"]], 음악: [70000, 3, ["입문용 악기 또는 앱", "튜너·메트로놈", "연습 영상"]],
  공연: [50000, 3, ["편한 복장", "원데이 클래스", "연습용 거울"]], 운동: [50000, 3, ["운동복", "운동화", "기록 앱"]],
  아웃도어: [80000, 4, ["편한 신발", "물과 간식", "날씨 앱"]], 요리: [30000, 2, ["기본 조리도구", "계량 도구", "따라 할 레시피 1개"]],
  식물: [25000, 1, ["화분과 흙", "입문용 식물", "물조리개"]], 독서: [15000, 3, ["읽을 책 1권", "독서 노트", "조용한 시간"]],
  학습: [30000, 3, ["입문 강의 1개", "노트", "작은 연습 과제"]], 게임: [30000, 3, ["기본 구성품", "함께할 사람", "규칙 요약"]],
  라이프: [30000, 2, ["기본 재료·도구", "참고 자료", "작은 작업 공간"]], 여행: [50000, 4, ["이동 수단", "지도 앱", "기록용 노트"]],
  마음: [10000, 2, ["조용한 공간", "타이머", "기록 노트"]], 기타: [30000, 2, ["기본 준비물", "체험 후기 확인", "여유 시간"]],
};
function estimate(h) {                                 // 사전에는 예산·시간이 없어 분야/이름으로 가늠한 값(예상)
  let [budget, hours, items] = CAT_DEFAULT[h.cat] || CAT_DEFAULT.기타; const n = h.name + " " + (h.sub || "");
  if (/승마|스쿠버|서핑|요트|스키|스노보드|골프|드론|모터|자동차|카트|항공|세일링|제트|웨이크|패러|조종/.test(n)) { budget = 200000; hours = 4; }
  else if (/감상|관람|읽기|명상|일기|필사|듣기|리뷰|방문|탐방/.test(n)) budget = Math.min(budget, 15000);
  else if (/수집/.test(n)) budget = 50000;
  return { budget, hours, items: items.slice(), level: "입문", est: true };
}
function recPool() {
  const pool = Hobby.all().map(h => ({ name: h.name, cat: h.cat, sub: h.sub || "", mine: !!h.mine, key: h.key, ...estimate(h) }));
  CATALOG.forEach(c => {
    const row = { name: c.name, cat: c.cat, key: hnorm(c.name), level: c.level, budget: c.budget, hours: c.hours, items: c.items, est: false, curated: true, rel: c.rel };
    const i = pool.findIndex(p => p.key === row.key); if (i >= 0) pool[i] = { ...pool[i], ...row }; else pool.push({ sub: "", mine: false, ...row });
  });
  return pool;
}
const rnd = (seed, key) => (hsh(seed + "#" + key) % 1000) / 1000;
function rankHobbies(profile, budget, hours, seed, pf) {
  const total = profile.total, share = Object.fromEntries(profile.cats.map(([c, n]) => [c, n / Math.max(total, 1)]));
  const tagKeys = profile.tags.map(hnorm).filter(k => k.length >= 2), textKey = hnorm(profile.tags.join(" ") + " " + (profile.keywords || ""));
  const subShare = profile.subs || {};
  const GENERIC = new Set(["산책", "연습", "기록", "하루", "오늘", "첫작품", "수업", "클래스", "운동", "공부", "만들기", "활동", "감상", "읽기", "취미", "공예", "미술", "독서", "사진", "음악", "요리", "식물", "여행", "게임", "라이프", "마음", "학습", "공연", "아웃도어", "기타"]);
  const done = [...new Set(parseKeywords(profile.keywords || "").map(hnorm).filter(k => k.length >= 2 && !GENERIC.has(k)))];   // 내가 기록한 키워드
  const out = [];
  for (const h of recPool()) {
    if ((budget != null && h.budget > budget) || (hours != null && h.hours > hours)) continue;
    if (h.key.length >= 2 && textKey.includes(h.key)) continue;                           // 이미 기록에 적은 취미는 제외
    if (done.some(k => h.key.includes(k))) continue;                                      // 같은 계열(도자기 → 도자기 제작·물레 도예)도 제외
    if (h.curated && h.rel && h.rel.filter(w => profile.tags.some(t => t.includes(w) || w.includes(t))).length >= 2) continue;
    const pfit = prefFit(h, pf); if (!pfit.ok) continue;
    const tagHit = profile.tags.find((t, i) => tagKeys[i] && tagKeys[i].length >= 2 && (h.key.includes(tagKeys[i]) || (h.rel || []).some(w => w.includes(t) || t.includes(w))));
    const sAff = h.sub ? (subShare[h.sub] || 0) : 0, cAff = share[h.cat] || 0;
    const cont = !!tagHit || sAff > 0 || cAff > 0;
    const s = cAff * 2 + sAff * 2.5 + (tagHit ? 1.8 : 0) + (cont ? 0 : 0.8) + (h.curated ? 0.5 : 0) + (h.mine ? 0.6 : 0) + rnd(seed, h.key) * 1.4 + pfit.d;
    out.push({ ...h, s, cont, tagHit, fit: pfit.fit });
  }
  return out.sort((a, b) => b.s - a.s);
}
function reasonFor(h, profile, seed) {
  const v = hsh(seed + h.key) % 3, area = h.sub || h.cat, pre = h.mine ? "내가 등록한 취미 · " : "";
  if (h.tagHit) return pre + [`‘${h.tagHit}’ 기록과 이어지는 ${area} 취미예요`, `‘${h.tagHit}’에 끌렸다면 ${h.name}도 잘 맞을 거예요`, `‘${h.tagHit}’ 취향을 한 걸음 넓혀 줘요`][v];
  if (h.cont) return pre + [`${h.cat} 쪽 기록이 많아서 이어가기 좋아요`, `${area} 취향을 자연스럽게 넓혀 줘요`, `지금 즐기는 ${h.cat} 활동과 결이 비슷해요`][v];
  return pre + (profile.total ? [`아직 ${h.cat} 분야는 안 해봤어요. 새로운 문이 될 수 있어요`, `평소와 다른 결의 ${area} 취미로 환기해 보세요`, `취향 지도를 ${h.cat} 쪽으로 넓혀 볼 기회예요`][v]
    : [`처음 시작하기에 부담 없는 ${h.cat} 취미예요`, `가볍게 맛보기 좋은 ${area} 취미예요`, `${h.cat} 분야의 입문으로 어울려요`][v]);
}
function pickDiverse(list, n, perCat = 2, used = new Set()) {
  const out = [], cnt = {};
  for (const h of list) { if (out.length >= n) break; if (used.has(h.key) || (cnt[h.cat] || 0) >= perCat) continue; cnt[h.cat] = (cnt[h.cat] || 0) + 1; out.push(h); used.add(h.key); }
  return out;
}
function localRecommend(profile, budget, hours, seed = 0, n = 6, pf = null) {
  const ranked = rankHobbies(profile, budget, hours, seed, pf), used = new Set();
  const cont = pickDiverse(ranked.filter(h => h.cont), Math.ceil(n / 2), 2, used);
  const fresh = pickDiverse(ranked.filter(h => !h.cont), n - cont.length, 1, used);                  // 새 분야는 분야마다 1개씩
  let res = cont.concat(fresh); if (res.length < n) res = res.concat(pickDiverse(ranked, n - res.length, 3, used));
  return res.map(h => ({ name: h.name, category: h.cat, sub: h.sub, level: h.level, budget: h.budget, hours: h.hours, items: h.items, est: h.est, mine: h.mine, fit: h.fit || [], reason: reasonFor(h, profile, seed) }));
}
function aiCandidates(profile, budget, hours, seed, pf = null) {   // 실제 AI에게 줄 후보(사전에서 추린 36개)
  const ranked = rankHobbies(profile, budget, hours, seed, pf), used = new Set();
  return pickDiverse(ranked.filter(h => h.cont), 18, 3, used).concat(pickDiverse(ranked.filter(h => !h.cont), 18, 2, used))
    .map(h => ({ name: h.name, category: h.cat, sub: h.sub, budget: h.budget, hours: h.hours }));
}
function startRecordWith(name) {
  if (draft.status !== "saved" && hasContent()) toast("작성 중인 기록이 있어요. 이어서 작성해 주세요.");
  else { draft = newDraft(); draft.keywords = name; backup(); }
  go("record");
}

function normalizeRec(items) {
  return (Array.isArray(items) ? items : []).filter(i => i && i.name).slice(0, 6).map(i => ({
    name: String(i.name), category: i.category || "기타", level: i.level || "입문", budget: i.budget, hours: i.hours,
    items: Array.isArray(i.items) ? i.items.map(String) : [], reason: String(i.reason || ""),
  }));
}
/* 추천 결과 → 이 취미를 즐기는 메이트 찾기 (최대 3명) / 없으면 시작 가이드 */
const HOWTO = {
  공예: { where: "공방 원데이 클래스, 입문 키트, 유튜브 기초 영상", steps: ["1주차: 키트나 원데이 클래스로 기본 도구와 재료의 느낌을 익혀요", "2주차: 가장 작은 소품 하나를 끝까지 완성해 봐요", "3주차: 완성작을 사진으로 남기고 색·모양을 바꿔 다시 만들어 봐요"] },
  미술: { where: "유튜브 드로잉 강의, 원데이 클래스, 미술 앱", steps: ["1주차: 선 긋기·색 칠하기 같은 기본 연습을 하루 15분씩 해요", "2주차: 좋아하는 사진이나 물건을 따라 그려 봐요", "3주차: 한 장을 완성해서 기록으로 남기고 변화를 비교해 봐요"] },
  사진: { where: "스마트폰 카메라, 사진 산책 모임, 보정 앱 튜토리얼", steps: ["1주차: 같은 장소를 구도만 바꿔서 10장 찍어 봐요", "2주차: 빛이 좋은 시간(아침·해 질 녘)에 산책하며 찍어 봐요", "3주차: 마음에 드는 3장을 골라 간단히 보정하고 기록해 봐요"] },
  음악: { where: "악기 입문 앱, 유튜브 기초 강습, 동네 음악 교습소", steps: ["1주차: 악기의 이름·자세·기본 소리 내기를 익혀요", "2주차: 쉬운 곡의 한 소절을 천천히 반복해요", "3주차: 한 곡을 끝까지 쳐 보고 녹음해 기록으로 남겨요"] },
  공연: { where: "동네 문화센터, 원데이 클래스, 소규모 동호회", steps: ["1주차: 관람이나 체험 수업 한 번으로 분위기를 느껴 봐요", "2주차: 기초 동작·발성을 영상으로 따라 해 봐요", "3주차: 짧은 구간을 완성해 보고 영상으로 남겨 봐요"] },
  운동: { where: "공원·동네 체육시설, 운동 앱, 입문 클래스", steps: ["1주차: 10~20분 가볍게 시작하고 주 2회만 해요", "2주차: 시간이나 횟수를 조금 늘리고 몸 상태를 기록해요", "3주차: 목표를 하나 정해 도전해 보고 변화를 비교해요"] },
  아웃도어: { where: "가까운 둘레길·공원, 초보 코스 안내, 지역 동호회", steps: ["1주차: 가까운 초보 코스를 짧게 다녀와요(날씨·안전 먼저)", "2주차: 시간을 늘리거나 새로운 장소를 골라 봐요", "3주차: 풍경과 느낀 점을 기록하고 다음 코스를 정해요"] },
  요리: { where: "쉬운 레시피 영상, 원데이 쿠킹 클래스, 키트", steps: ["1주차: 재료가 적은 쉬운 레시피 하나를 따라 해요", "2주차: 같은 요리를 양념·재료를 바꿔 다시 만들어 봐요", "3주차: 완성 사진과 맛 평가를 기록해 나만의 레시피로 만들어요"] },
  식물: { where: "동네 꽃집·화원, 식물 키우기 앱, 입문 가이드", steps: ["1주차: 키우기 쉬운 식물 하나를 골라 두고 물 주기 규칙을 정해요", "2주차: 햇빛·통풍 위치를 바꿔 보며 반응을 관찰해요", "3주차: 성장 사진을 남기고 분갈이·번식에 도전해 봐요"] },
  독서: { where: "도서관, 전자책, 독서 모임", steps: ["1주차: 얇고 가벼운 책 한 권을 골라 하루 20분씩 읽어요", "2주차: 마음에 든 문장을 3개 옮겨 적어 봐요", "3주차: 짧은 감상을 남기고 다음 책을 정해요"] },
  학습: { where: "무료 온라인 강의, 앱, 스터디 모임", steps: ["1주차: 입문 강의 1개를 골라 목차만 훑어봐요", "2주차: 하루 20분씩 따라 하며 작은 과제를 만들어요", "3주차: 배운 내용을 짧게 정리해 기록으로 남겨요"] },
  게임: { where: "보드게임 카페, 온라인 커뮤니티, 규칙 요약 영상", steps: ["1주차: 규칙이 쉬운 게임 하나를 골라 규칙을 익혀요", "2주차: 한두 명과 가볍게 한 판 해 봐요", "3주차: 전략을 바꿔 다시 해 보고 결과를 기록해요"] },
  라이프: { where: "생활용품점·문구점, 유튜브 입문 영상, 클래스", steps: ["1주차: 필요한 기본 도구만 최소로 준비해요", "2주차: 가장 쉬운 작업 하나를 끝까지 해 봐요", "3주차: 결과를 기록하고 다음 작업을 골라요"] },
  여행: { where: "지도 앱, 당일치기 코스, 지역 관광 안내", steps: ["1주차: 가까운 곳 하나를 정해 반나절 코스를 짜 봐요", "2주차: 다녀와서 사진·메모를 남겨요", "3주차: 다음 장소를 정하고 예산·시간을 비교해요"] },
  마음: { where: "명상 앱, 가이드 음성, 조용한 공간 한 곳", steps: ["1주차: 하루 5분, 같은 시간에 해 봐요", "2주차: 10분으로 늘리고 느낌을 한 줄 적어요", "3주차: 힘든 날에도 쓸 나만의 루틴을 정해요"] },
  기타: { where: "유튜브 입문 영상, 지역 문화센터, 온라인 커뮤니티", steps: ["1주차: 체험이나 입문 영상으로 감을 잡아요", "2주차: 아주 작은 결과물을 하나 만들어 봐요", "3주차: 기록하고 이어갈지 정해요"] },
};
function howToHTML(r) {
  const h = HOWTO[r.category] || HOWTO.기타, lv = r.level || "입문";
  return `<div class="howto"><b>내가 먼저 즐겨 보기</b>
    <div class="muted">${esc(r.name)}은(는) ${esc(lv)} 수준이에요. 처음엔 ${fmtBudget(r.budget)}, 주 ${esc(r.hours ?? "1~3")}시간 정도면 충분해요.</div>
    <div class="how-sec"><b>① 어디서 시작할까요</b><div class="muted">${esc(h.where)}</div></div>
    ${(r.items || []).length ? `<div class="how-sec"><b>② 준비물</b><div class="muted">${esc(r.items.join(", "))}</div></div>` : ""}
    <div class="how-sec"><b>③ 첫 3주 플랜</b><ol class="how-ol">${h.steps.map(x => `<li>${esc(x)}</li>`).join("")}</ol></div>
    <div class="how-sec"><b>④ 이어가는 팁</b><div class="muted">‘${esc(r.name)}’을(를) 키워드로 기록을 남기고 프로필을 공개하면, 같은 취미를 찾는 메이트가 나를 먼저 찾아올 수 있어요.</div></div>
    <div class="row2" style="margin-top:8px"><button class="btn small" data-rec-go="${esc(r.name)}">이 취미로 첫 기록 남기기</button></div></div>`;
}
const MATE_STOP = new Set(["원데이", "클래스", "입문", "체험", "모임", "도전", "만들기", "하기", "배우기", "동호회", "수업", "운동", "공예", "미술", "독서", "사진", "음악", "요리", "식물", "여행", "게임", "취미", "연습", "라이프", "마음", "학습", "공연", "아웃도어", "기타"]);
function hobbyTokens(r) {
  const cur = recPool().find(h => h.name === r.name), cat = hnorm(r.category);
  const base = String(r.name).split(/[\s·,()/]+/).map(hnorm), rel = ((cur && cur.rel) || []).map(hnorm);
  return [...new Set([...base, ...rel, hnorm(r.name)])].filter(t => t.length >= 2 && t !== cat && !MATE_STOP.has(t));
}
async function findMatesFor(r) {
  const key = r.name; recState.mateRes[key] = { state: "loading" }; redrawRecOut();
  try {
    await Mod.ensure(); try { await Mod.load(); } catch {}
    mateState.me = await MateApi.getMe(); mateState.links = await MateApi.links();
    const me = MateApi.myId(), pool = Mod.vis(await MateApi.pool([r.category]), "user_id", "profile").filter(c => c.user_id !== me);
    pool.forEach(c => { mateState.profMap[c.user_id] = c; if (!mateState.cands.some(x => x.user_id === c.user_id)) mateState.cands.push(c); });
    const toks = hobbyTokens(r), mine = mySummary(), strong = [], weak = [];
    pool.forEach(c => {
      const hit = tagList(c).find(t => { const n = hnorm(t); return n.length >= 2 && toks.some(k => n.includes(k) || k.includes(n)); });
      const { pct, shared } = similarity(mine, c), n = Number(c.cats && c.cats[r.category]) || 0;
      if (hit) strong.push({ c, pct, shared, note: `‘${hit}’ 기록을 남겼어요`, w: Number(c.record_count) || 0 });
      else if (n >= 3) weak.push({ c, pct, shared, note: `같은 ${r.category} 분야 기록이 ${n}개 있어요`, w: n });
    });
    const list = strong.sort((a, b) => b.w - a.w).concat(weak.sort((a, b) => b.w - a.w)).slice(0, 3);
    recState.mateRes[key] = list.length ? { state: "ok", list } : { state: "none" };
  } catch { recState.mateRes[key] = { state: "err" }; }
  redrawRecOut();
}
function recMatesHTML(r) {
  const m = recState.mateRes[r.name]; if (!m) return "";
  if (m.state === "loading") return `<div class="rec-mates"><div class="skeleton"></div></div>`;
  if (m.state === "ok") return `<div class="rec-mates"><b>‘${esc(r.name)}’을(를) 즐기는 메이트</b><div class="muted" style="margin-bottom:6px">공개 프로필 중 비슷한 기록을 남긴 분이에요 (최대 3명)</div>${m.list.map(x => mateCard(x.c, x.pct, x.shared, `<div class="row2" style="margin-top:8px"><button class="btn small" data-act="view">프로필 보기</button></div>`, x.note)).join("")}</div>`;
  return `<div class="rec-mates"><div class="tip">${m.state === "err" ? "메이트를 불러오지 못했어요. 잠시 뒤 다시 눌러 주세요. 그동안 먼저 시작해 볼 수 있게 안내해 드릴게요." : `아직 ‘${esc(r.name)}’을(를) 즐기는 공개 메이트가 없어요. 내가 먼저 시작해 볼까요?`}</div>${howToHTML(r)}</div>`;
}
function redrawRecOut() { const o = $("#r-out"); if (!o || tab !== "recommend") return; o.innerHTML = recOutHTML(); bindRecOut(); }
function bindRecOut() {
  const o = $("#r-out"); if (!o) return;
  o.querySelectorAll("[data-rec-go]").forEach(b => b.onclick = () => startRecordWith(b.dataset.recGo));
  o.querySelectorAll("[data-rec-mate]").forEach(b => b.onclick = () => { const r = (recState.results || []).find(x => x.name === b.dataset.recMate); if (r) findMatesFor(r); });
  bindMate(o);
}
const fmtBudget = b => typeof b === "number" ? (b >= 10000 ? `${+(b / 10000).toFixed(1)}만원` : `${b}원`) + " 내외" : esc(b ?? "-");
function recOutHTML() {
  const note = recState.note ? `<div class="tip">${esc(recState.note)}</div>` : "";
  if (!recState.results) return `<div class="tip">기록 ${Store.cache.length}개를 바탕으로 추천해요. 조건을 고르고 버튼을 눌러 보세요.</div>`;
  if (!recState.results.length) return note + `<div class="empty">조건에 맞는 취미가 없어요.<br>인원·활동성·예산을 조금 넓혀 보세요.</div>`;
  return note + recState.results.map(r => `<div class="card"><div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(r.name)}</b><span class="lvl">${esc(r.level)}</span></div>
    <div class="muted" style="margin-top:4px">${esc(r.reason)}</div>
    <div class="rec-meta"><span class="chip">예산 ${fmtBudget(r.budget)}</span><span class="chip">주 ${esc(r.hours ?? "-")}시간</span>${(r.fit || []).map(f => `<span class="chip fitc">${esc(f)}</span>`).join("")}</div>
    <div style="font-size:15px"><b>준비물</b> <span class="muted">${esc((r.items || []).join(", "))}</span></div>
    <div class="row2" style="margin-top:10px"><button class="btn ghost small" data-rec-mate="${esc(r.name)}">이 취미를 즐기는 메이트 찾기</button></div>${recMatesHTML(r)}</div>`).join("") + `<div class="muted" style="font-size:15px;margin-top:6px">예산·시간은 분야별로 가늠한 예상값이에요.</div>`;
}
function drawRec() {
  const body = $("#rec-body"), p = recState.p; body.className = "";
  const one = (key, opts) => `<div class="chips" data-one="${key}">${opts.map(([v, l]) => `<span class="chip ${p[key] === v ? "sel" : ""}" data-v="${v}" role="button" tabindex="0">${l}</span>`).join("")}</div>`;
  const multi = (key, opts) => `<div class="chips" data-multi="${key}">${opts.map(l => `<span class="chip ${p[key].includes(l) ? "sel" : ""}" data-v="${esc(l)}" role="button" tabindex="0">${esc(l)}</span>`).join("")}</div>`;
  const bar = (id, min, max, val, a, b2, txt) => `<div class="pbar"><input type="range" id="${id}" min="${min}" max="${max}" step="1" value="${val}" aria-valuetext="${esc(txt)}"><div class="pbar-l"><span>${a}</span><span>${b2}</span></div><div class="pbar-v" id="${id}-v">${esc(txt)}</div></div>`;
  body.innerHTML = `<div class="card"><b>나에게 맞는 새 취미 찾기</b><div class="muted">${Store.cache.length ? "내 기록" : "기록이 없어서 관심 취미"}${Store.cache.length && Interests.get().length ? "과 관심 취미" : ""}에 아래 조건을 더해 골라 드려요. 모르는 건 ‘상관없어요’로 두세요.</div>
    <label>누구와 즐기고 싶나요?</label>${one("people", PEOPLE_OPTS)}
    <label for="r-budget">시작 예산 (처음에 쓸 수 있는 금액)</label>${bar("r-budget", 0, BUDGET_STEPS.length - 1, p.budget, "거의 무료", "상관없음", budgetText(p.budget))}
    <label for="r-time">쓸 수 있는 시간 (일주일 기준)</label>${bar("r-time", 0, HOURS_STEPS.length - 1, p.hours, "주 1시간", "상관없음", hoursText(p.hours))}
    <label>한 번 할 때 얼마나?</label>${one("sess", SESS_OPTS)}
    <label>주로 언제 하고 싶나요? <span class="muted">(여러 개 선택)</span></label>${multi("times", TIME_OPTS)}
    <label for="r-energy">활동 성향</label>${bar("r-energy", 0, 4, p.energy, "정적", "활동적", ENERGY_LABEL[p.energy])}
    <label>어디서 하고 싶나요?</label>${one("place", PLACE_OPTS)}
    <label>취미로 얻고 싶은 것 <span class="muted">(여러 개 선택)</span></label>${multi("goals", GOAL_OPTS)}
    <div style="height:12px"></div><button class="btn" id="r-go" ${recState.loading ? "disabled" : ""}>${recState.loading ? "찾는 중…" : "추천 받기"}</button>
    ${prefsActive(p) ? `<button class="btn ghost small" id="r-reset" style="margin-top:8px">조건 초기화</button>` : ""}</div>
    <div id="r-out">${recOutHTML()}</div>`;
  const save = () => Prefs.set(p);
  body.querySelectorAll("[data-one] .chip").forEach(c => { const f = () => { p[c.parentElement.dataset.one] = c.dataset.v; save(); drawRec(); }; c.onclick = f; c.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); f(); } }; });
  body.querySelectorAll("[data-multi] .chip").forEach(c => { const f = () => { const k = c.parentElement.dataset.multi, i = p[k].indexOf(c.dataset.v); if (i >= 0) p[k].splice(i, 1); else p[k].push(c.dataset.v); save(); drawRec(); }; c.onclick = f; c.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); f(); } }; });
  const slide = (id, key, textFn) => { const el = $("#" + id); el.oninput = () => { p[key] = +el.value; const t = textFn(p[key]); $("#" + id + "-v").textContent = t; el.setAttribute("aria-valuetext", t); save(); }; };
  slide("r-budget", "budget", budgetText); slide("r-time", "hours", hoursText); slide("r-energy", "energy", i => ENERGY_LABEL[i]);
  $("#r-go").onclick = runRecommend;
  const rs = $("#r-reset"); if (rs) rs.onclick = () => { recState.p = { ...PREF_DEFAULT, times: [], goals: [] }; Prefs.set(recState.p); drawRec(); };
  bindRecOut();
}
async function runRecommend() {
  recState.loading = true; recState.note = ""; drawRec();
  const pf = recState.p, budget = BUDGET_STEPS[pf.budget], hours = HOURS_STEPS[pf.hours], profile = withInterests(buildProfile());
  let res = null;
  if (sb && session && CFG.RECOMMEND_FUNCTION && navigator.onLine) {
    let quota = "", left = null;
    try { const { data, error } = await sb.functions.invoke(CFG.RECOMMEND_FUNCTION, { body: { profile, budget, hours, candidates: aiCandidates(profile, budget, hours, Date.now() % 997, pf) } }); if (error) throw error; left = typeof data?.remaining === "number" ? data.remaining : null; res = normalizeRec(data?.items).map(r => ({ ...r, fit: prefFit({ name: r.name, cat: r.category, sub: "", hours: r.hours || 0 }, pf).fit || [] })); }
    catch (e) { res = null; quota = e?.context?.status === 429 ? await quotaKind(e) : ""; }
    if (!res || !res.length) recState.note = quota === "service" ? "지금 AI 이용자가 많아 잠시 쉬고 있어요. 기본 추천으로 보여드려요(내 한도는 그대로예요)." : quota ? "오늘의 AI 추천 한도를 모두 써서 기본 추천으로 보여드려요." : "AI 추천을 불러오지 못해 기본 추천으로 보여드려요.";
    else if (left != null && left <= 2) recState.note = `오늘 AI 추천이 ${left}번 남았어요.`;
  }
  if (!res || !res.length) res = localRecommend(profile, budget, hours, 0, 6, pf);
  recState.results = res; recState.mateRes = {}; recState.loading = false;
  if (tab === "recommend" && recState.sub === "rec") drawRec();
}

/* ---------- 신고 · 차단 · 금칙어 ---------- */
// 서버(DB 트리거)가 최종 차단하고, 앱은 같은 목록으로 미리 안내합니다. 목록을 바꾸면 supabase.sql의 blocked_words도 맞춰주세요.
const BANNED = ["시발", "씨발", "병신", "개새끼", "지랄", "좆", "섹스", "카지노", "토토사이트", "대출문의", "불법도박"];
const normText = t => String(t ?? "").toLowerCase().replace(/[\s.\-_·,!?~*^]+/g, "");
const bannedHit = (...texts) => texts.flat().some(t => { const n = normText(t); return n && BANNED.some(w => n.includes(w)); });
const BAN_MSG = "사용할 수 없는 표현이 포함되어 있어요. 다른 말로 바꿔 주세요.";
const REPORT_REASONS = [["spam", "광고·스팸"], ["abuse", "욕설·비방·괴롭힘"], ["sexual", "선정적·불쾌한 내용"], ["privacy", "개인정보 노출"], ["other", "기타"]];
const Mod = {
  blocks: new Map(), reported: new Set(), loaded: false,
  cloud: () => !!(sb && session),
  has(uid) { return this.blocks.has(uid); },
  isReported(type, id) { return this.reported.has(type + ":" + id); },
  async load() {
    if (this.cloud()) {
      const [b, r] = await Promise.all([sb.from("user_blocks").select("blocked,nickname"), sb.from("reports").select("target_type,target_id").limit(500)]);
      if (b.error) throw b.error; if (r.error) throw r.error;
      this.blocks = new Map((b.data || []).map(x => [x.blocked, x.nickname || "차단한 사용자"]));
      this.reported = new Set((r.data || []).map(x => x.target_type + ":" + x.target_id));
    } else {
      this.blocks = new Map(jget("kk_blocks", []).map(x => [x.id, x.nickname]));
      this.reported = new Set(jget("kk_reports", []).map(x => x.type + ":" + x.id));
    }
    this.loaded = true;
  },
  async ensure() { if (!this.loaded) { try { await this.load(); } catch {} } },
  async block(uid, nickname) {
    nickname = String(nickname || "").slice(0, 20);
    if (this.cloud()) { const { error } = await sb.from("user_blocks").insert({ blocker: session.user.id, blocked: uid, nickname }); if (error && error.code !== "23505") throw error; }
    else jset("kk_blocks", [...jget("kk_blocks", []).filter(x => x.id !== uid), { id: uid, nickname }]);
    this.blocks.set(uid, nickname || "차단한 사용자");
  },
  async unblock(uid) {
    if (this.cloud()) { const { error } = await sb.from("user_blocks").delete().eq("blocker", session.user.id).eq("blocked", uid); if (error) throw error; }
    else jset("kk_blocks", jget("kk_blocks", []).filter(x => x.id !== uid));
    this.blocks.delete(uid);
  },
  async report(type, id, reason, detail) {
    if (this.cloud()) { const { error } = await sb.from("reports").insert({ target_type: type, target_id: String(id), reason, detail }); if (error && error.code !== "23505") throw error; }
    else jset("kk_reports", [...jget("kk_reports", []), { type, id: String(id), reason, detail, at: Date.now() }]);
    this.reported.add(type + ":" + id);
  },
  // 차단한 사람과 내가 신고한 콘텐츠를 목록에서 뺀다 (서버 RLS도 같은 걸 거르지만, 데모 모드와 멤버·제안 목록을 위해 앱에서도 거른다)
  vis(arr, userKey, type, idKey) { return arr.filter(x => !this.blocks.has(x[userKey]) && !(type && this.reported.has(type + ":" + x[idKey || "id"]))); },
};
const modErr = e => e?.code === "P0451" ? BAN_MSG : null;
async function afterModChange() {                      // 신고/차단 직후 현재 화면을 다시 그린다
  $("#modal-root").innerHTML = "";
  if (tab !== "mate") return;
  if (mateState.sub === "dm" && mateState.dmPeer) { stopDm(); if (Mod.has(mateState.dmPeer)) { mateState.dmPeer = null; toast("차단해서 대화를 닫았어요"); return renderMate(); } return drawDmRoom(); }
  if (groupState.openId) {
    const g = groupState.detail?.g;
    if (g && (Mod.has(g.owner_id) || Mod.isReported("group", g.id))) { toast("이 모임은 목록에서 숨겼어요"); return closeGroup(); }   // 차단/신고한 모임은 닫는다
    return reloadGroup();
  }
  if (mateState.sub === "group") return drawGroups();
  return renderMate();
}
function openReport({ type, id, user, nick }) {
  modal(`<h2>신고하기</h2><p class="muted">${esc(nick || "")} 님의 ${{ group: "모임", message: "메시지", comment: "의견", profile: "프로필", dm: "1:1 메시지" }[type]}을(를) 신고해요.${type === "dm" ? " 신고한 메시지 내용은 관리자가 확인해요." : ""} 신고한 내용은 내 화면에서 바로 가려지고, 여러 명이 신고하면 모두에게 가려져요.</p>
    <div class="legend" style="gap:10px">${REPORT_REASONS.map(([k, l], i) => `<label class="check" style="margin:0"><input type="radio" name="rr" value="${k}" ${i === 0 ? "checked" : ""}> ${l}</label>`).join("")}</div>
    <label for="rr-d">자세한 내용 <small>(선택, 200자 이하)</small></label><textarea id="rr-d" maxlength="200"></textarea>
    ${user && !Mod.has(user) ? `<label class="check"><input type="checkbox" id="rr-b"> 이 사용자도 차단할래요</label>` : ""}
    <div id="rr-msg" class="inline-warn"></div>
    <div class="stack"><button class="btn" id="rr-ok">신고하기</button><button class="btn ghost" id="rr-no">취소</button></div>`, (r, close) => {
    $("#rr-no", r).onclick = close;
    $("#rr-ok", r).onclick = async e => {
      e.target.disabled = true;
      try {
        await Mod.report(type, id, r.querySelector("input[name=rr]:checked").value, $("#rr-d", r).value.trim());
        if ($("#rr-b", r)?.checked) await Mod.block(user, nick);
        toast("신고했어요. 검토에 참고할게요"); await afterModChange();
      } catch (er) { e.target.disabled = false; $("#rr-msg", r).textContent = er?.code === "42501" ? "신고할 수 없어요. 하루 신고 한도(20건)를 넘었거나 권한이 없어요." : er?.code === "P0403" ? "내 글은 신고할 수 없어요." : er?.code === "P0404" ? "신고할 수 없는 대상이에요(삭제됐거나 공개 프로필이 없어요). 차단은 할 수 있어요." : "신고하지 못했어요. 다시 시도해 주세요."; }
    };
  });
}
function openUserSheet({ type, id, user, nick }) {     // 상대 글/프로필의 ⋯ 메뉴: 신고 · 차단
  if (!user || user === MateApi.myId()) return;
  modal(`<h2>${esc(nick || "사용자")}</h2><div class="stack"><button class="btn ghost" id="us-rep">신고하기</button>
    <button class="btn ghost" id="us-blk">${Mod.has(user) ? "차단 해제" : "차단하기"}</button><button class="btn ghost" id="us-x">닫기</button></div>
    <p class="muted" style="margin-top:12px">차단하면 이 사람의 글·프로필·모임이 내 화면에서 사라지고, 이 사람은 나에게 메이트 신청이나 모임 참여를 할 수 없어요. 상대에게 알리지 않아요.</p>`, (r, close) => {
    $("#us-x", r).onclick = close;
    $("#us-rep", r).onclick = () => { close(); openReport({ type, id, user, nick }); };
    $("#us-blk", r).onclick = async e => {
      e.target.disabled = true;
      try { if (Mod.has(user)) { await Mod.unblock(user); toast("차단을 풀었어요"); } else { await Mod.block(user, nick); toast("차단했어요"); } await afterModChange(); }
      catch { e.target.disabled = false; toast("처리하지 못했어요. 다시 시도해 주세요."); }
    };
  });
}
function openBlockList() {
  const rows = [...Mod.blocks.entries()];
  modal(`<h2>차단 목록</h2>${rows.length ? rows.map(([id, n]) => `<div class="card" data-b="${esc(id)}" style="display:flex;justify-content:space-between;align-items:center"><b>${esc(n)}</b><button class="btn ghost small">차단 해제</button></div>`).join("") : `<div class="empty">차단한 사용자가 없어요.</div>`}
    <div class="stack"><button class="btn ghost" id="bl-x">닫기</button></div>`, (r, close) => {
    $("#bl-x", r).onclick = close;
    r.querySelectorAll("[data-b] button").forEach(b => b.onclick = async () => {
      b.disabled = true; try { await Mod.unblock(b.closest("[data-b]").dataset.b); toast("차단을 풀었어요"); await afterModChange(); openBlockList(); } catch { b.disabled = false; toast("처리하지 못했어요."); }
    });
  });
}

/* ---------- P2: TASTE MATES ---------- */
const MATE_SAMPLES = [   // 데모 모드(Supabase 미연결)용 샘플 사용자
  { user_id: "s1", nickname: "도예하는 곰", bio: "주말마다 물레 앞에 앉아요. 손으로 만드는 게 좋아요.", cats: { 공예: 14, 요리: 3, 식물: 2 }, tags: ["도자기", "물레", "공방", "유약", "뜨개", "첫작품"], record_count: 19 },
  { user_id: "s2", nickname: "새벽러너", bio: "한강 5K에서 시작해 하프까지. 아침 공기 덕후.", cats: { 운동: 22, 사진: 4 }, tags: ["러닝", "한강", "5K", "아침", "10K", "요가"], record_count: 26 },
  { user_id: "s3", nickname: "쿠키굽는밤", bio: "퇴근 후 오븐 앞이 제일 평화로워요.", cats: { 요리: 17, 공예: 5, 독서: 2 }, tags: ["베이킹", "쿠키", "커피", "선물", "핸드드립", "겨울"], record_count: 24 },
  { user_id: "s4", nickname: "수채화산책", bio: "산책길 풍경을 작은 스케치북에 담아요.", cats: { 미술: 12, 사진: 9, 식물: 3 }, tags: ["수채화", "스케치", "노을", "필름", "산책", "그림"], record_count: 24 },
  { user_id: "s5", nickname: "기타치는고양이", bio: "코드 세 개로 시작한 밤연주.", cats: { 음악: 15, 독서: 4 }, tags: ["기타", "연주", "작곡", "책", "에세이"], record_count: 19 },
  { user_id: "s6", nickname: "책갈피", bio: "읽고, 필사하고, 가끔 그려요.", cats: { 독서: 13, 미술: 6 }, tags: ["독서", "필사", "캘리", "붓펜", "에세이", "소설"], record_count: 19 },
];
const catEntries = cats => Object.entries(cats && typeof cats === "object" ? cats : {}).map(([k, v]) => [String(k), Number(v)]).filter(([, v]) => Number.isFinite(v) && v > 0);
const tagList = c => Array.isArray(c?.tags) ? c.tags.map(String).slice(0, 20) : [];
function mySummary() { const p = buildProfile(); return { cats: Object.fromEntries(p.cats), tags: p.tags.slice(0, 15), record_count: p.total }; }
// 취향 유사도(%): 카테고리 분포 코사인 55% + 태그 자카드 25% + 태그 겹침률 20%
function similarity(mine, other) {
  const va = Object.fromEntries(catEntries(mine.cats)), vb = Object.fromEntries(catEntries(other.cats));
  let dot = 0, na = 0, nb = 0;
  new Set([...Object.keys(va), ...Object.keys(vb)]).forEach(k => { const a = va[k] || 0, b = vb[k] || 0; dot += a * b; na += a * a; nb += b * b; });
  const cos = na && nb ? dot / Math.sqrt(na * nb) : 0;
  const ta = new Set(tagList(mine).map(t => t.toLowerCase())), tb = new Set(tagList(other).map(t => t.toLowerCase()));
  const shared = [...ta].filter(t => tb.has(t)), uni = ta.size + tb.size - shared.length, small = Math.min(ta.size, tb.size);
  return { pct: Math.round(100 * (0.55 * cos + 0.25 * (uni ? shared.length / uni : 0) + 0.2 * (small ? shared.length / small : 0))), shared: tagList(other).filter(t => ta.has(t.toLowerCase())) };   // 표시는 상대 태그의 원래 대소문자로
}
const MateApi = {                                      // Supabase 또는 로컬 데모 저장소
  cloud: () => !!(sb && session),
  myId: () => (sb && session ? session.user.id : "me"),
  async getMe() {
    if (this.cloud()) { const { data, error } = await sb.from("profiles").select("*").eq("user_id", session.user.id).maybeSingle(); if (error) throw error; return data; }
    return jget("kk_mate_profile", null);
  },
  async saveMe(p) {
    const row = { nickname: p.nickname, bio: p.bio, is_public: p.is_public, ...mySummary(), updated_at: new Date().toISOString() };
    if (this.cloud()) {                                 // upsert는 user_id까지 UPDATE하려 해서 권한 오류가 나므로, 수정 → 없으면 추가 순서로 저장
      const uid = session.user.id, { data, error } = await sb.from("profiles").update(row).eq("user_id", uid).select("user_id");
      if (error) throw error;
      if (!data || !data.length) { const { error: e2 } = await sb.from("profiles").insert({ user_id: uid, ...row }); if (e2) throw e2; }
    }
    else jset("kk_mate_profile", { user_id: "me", ...row });
    return { user_id: this.myId(), ...row };
  },
  async candidates() {
    if (this.cloud()) { const { data, error } = await sb.from("profiles").select("*").eq("is_public", true).neq("user_id", session.user.id).order("updated_at", { ascending: false }).limit(100); if (error) throw error; return data || []; }
    return MATE_SAMPLES;
  },
  async pool(cats) {                                   // 유사 메이트 후보 (내가 가진 카테고리를 공유하는 공개 프로필)
    if (this.cloud() && cats.length) { try { const { data, error } = await sb.rpc("similar_pool", { p_cats: cats, p_limit: 100 }); if (!error && data) return data; } catch {} }
    return this.candidates();
  },
  async popular(cat) {                                 // 카테고리별 인기 메이트: 해당 카테고리 기록이 많은 순
    if (this.cloud()) { const { data, error } = await sb.rpc("popular_mates", { p_category: cat, p_limit: 20 }); if (error) throw error; return data || []; }
    return MATE_SAMPLES.filter(s => Number(s.cats && s.cats[cat]) > 0).sort((x, y) => y.cats[cat] - x.cats[cat] || y.record_count - x.record_count).slice(0, 20);
  },
  async search(q) {                                    // 닉네임 검색
    q = q.trim(); if (!q) return [];
    if (this.cloud()) { const { data, error } = await sb.rpc("search_mates", { p_q: q, p_limit: 30 }); if (error) throw error; return data || []; }
    const k = q.toLowerCase(); return MATE_SAMPLES.filter(s => s.nickname.toLowerCase().includes(k)).sort((x, y) => (y.nickname.toLowerCase() === k) - (x.nickname.toLowerCase() === k));
  },
  async profiles(ids) {
    if (this.cloud()) { const { data, error } = await sb.from("profiles").select("*").in("user_id", ids); if (error) throw error; return data || []; }
    return MATE_SAMPLES.filter(s => ids.includes(s.user_id));
  },
  async links() {
    if (this.cloud()) { const { data, error } = await sb.from("mate_links").select("*"); if (error) throw error; return data || []; }
    const ls = jget("kk_mate_links", [{ from_user: "s4", to_user: "me", kind: "request", status: "pending" }]);
    let changed = false;                               // 데모: 일부 샘플 사용자는 몇 초 뒤 신청을 수락
    ls.forEach(l => { if (l.from_user === "me" && l.kind === "request" && l.status === "pending" && ["s1", "s3"].includes(l.to_user) && Date.now() - (l.at || 0) > 4000) { l.status = "accepted"; changed = true; } });
    if (changed) jset("kk_mate_links", ls);
    return ls;
  },
  async add(to, kind) {
    if (this.cloud()) { const { error } = await sb.from("mate_links").upsert({ from_user: session.user.id, to_user: to, kind, status: "pending" }, { onConflict: "from_user,to_user,kind", ignoreDuplicates: true }); if (error) throw error; return; }
    const ls = await this.links();
    if (kind === "request" && ls.filter(l => l.from_user === "me" && l.kind === "request" && l.status === "pending").length >= 10) throw { code: "42501" };
    if (!ls.some(l => l.from_user === "me" && l.to_user === to && l.kind === kind)) ls.push({ from_user: "me", to_user: to, kind, status: "pending", at: Date.now() });
    jset("kk_mate_links", ls);
  },
  async del(to, kind) {
    if (this.cloud()) { const { error } = await sb.from("mate_links").delete().eq("from_user", session.user.id).eq("to_user", to).eq("kind", kind); if (error) throw error; return; }
    jset("kk_mate_links", (await this.links()).filter(l => !(l.from_user === "me" && l.to_user === to && l.kind === kind)));
  },
  async respond(from, status) {
    if (this.cloud()) { const { error } = await sb.from("mate_links").update({ status }).eq("from_user", from).eq("to_user", session.user.id).eq("kind", "request"); if (error) throw error; return; }
    const ls = await this.links(); ls.forEach(l => { if (l.from_user === from && l.to_user === "me" && l.kind === "request") l.status = status; }); jset("kk_mate_links", ls);
  },
};
const Mate = {                                          // 기록이 바뀌면 공개 요약(카테고리 비율, 태그)을 갱신
  t: null,
  sync() {
    if (!MateApi.cloud()) { const me = jget("kk_mate_profile", null); if (me) jset("kk_mate_profile", { ...me, ...mySummary() }); return; }
    clearTimeout(this.t);
    this.t = setTimeout(() => { sb.from("profiles").update({ ...mySummary(), updated_at: new Date().toISOString() }).eq("user_id", session.user.id).then(() => {}, () => {}); }, 1500);
  },
};
const mateState = { sub: "find", me: undefined, cands: [], links: [], profMap: {}, err: "", q: "", sres: null, popCat: "", popCache: {}, simAll: false };
async function renderMate() {
  mateState.popCache = {}; mateState.sres = null;
  view.innerHTML = `<h2>취향 메이트</h2><div class="skeleton"></div>`;
  try {
    await Mod.ensure(); try { await Mod.load(); } catch {}
    mateState.me = await MateApi.getMe();
    if (mateState.me) {
      const [cands0, links0] = await Promise.all([MateApi.pool(Object.keys(mySummary().cats)), MateApi.links()]);
      const cands = Mod.vis(cands0, "user_id", "profile"), links = links0.filter(l => !Mod.has(l.from_user === MateApi.myId() ? l.to_user : l.from_user));
      mateState.cands = cands; mateState.links = links;
      const known = Object.fromEntries(cands.map(c => [c.user_id, c]));
      const missing = [...new Set(links.flatMap(l => [l.from_user, l.to_user]).filter(id => id !== MateApi.myId() && !known[id]))];
      const extra = missing.length ? await MateApi.profiles(missing) : [];
      mateState.profMap = { ...known, ...Object.fromEntries(extra.map(c => [c.user_id, c])) };
      loadThreads().then(() => { if (tab === "mate" && !mateState.dmPeer) { const ch = $("#m-dmchip"); if (ch) ch.textContent = dmChipText(); } });
    }
    mateState.err = ""; mateState.errDetail = "";
  } catch (e) { mateState.err = "불러오지 못했어요. 잠시 후 다시 시도해 주세요."; mateState.errDetail = [e?.code || e?.status, e?.message || String(e || "")].filter(Boolean).join(" · ").slice(0, 160); }
  drawMate();
}
function linkState(uid) {
  const me = MateApi.myId(), L = mateState.links;
  const out = L.find(l => l.kind === "request" && l.from_user === me && l.to_user === uid);
  const inn = L.find(l => l.kind === "request" && l.from_user === uid && l.to_user === me);
  const fav = L.some(l => l.kind === "interest" && l.from_user === me && l.to_user === uid);
  let rel = "none";
  if ((out && out.status === "accepted") || (inn && inn.status === "accepted")) rel = "mate";
  else if (out) rel = "sent";                          // 거절 여부는 보낸 사람에게 드러내지 않음
  else if (inn && inn.status === "pending") rel = "incoming";
  return { rel, fav };
}
function mateActions(uid) {
  const { rel, fav } = linkState(uid);
  const main = rel === "none" ? `<button class="btn small" data-act="req">매칭 신청</button>` : rel === "incoming" ? `<button class="btn small" data-act="accept">수락하기</button>`
    : rel === "sent" ? `<button class="btn ghost small" disabled>신청함</button>` : `<button class="btn small" data-act="chat">대화하기</button>`;
  return `<div class="row2" style="flex-wrap:wrap;margin-top:8px"><button class="btn ghost small" data-act="view">프로필</button><button class="btn ghost small" data-act="fav">${fav ? "♥ 관심" : "♡ 관심"}</button>${main}<button class="btn ghost small" data-act="more" aria-label="신고·차단">⋯</button></div>`;
}
function mateCard(c, pct, shared, extra, note) {
  const cats = catEntries(c.cats).sort((a, b) => b[1] - a[1]).slice(0, 3);
  return `<div class="card mate" data-u="${esc(c.user_id)}">
    <div style="display:flex;justify-content:space-between;align-items:center"><b>${esc(c.nickname)}</b><span class="pct">${pct}%</span></div>
    <div class="bar"><i style="width:${pct}%"></i></div>
    <div class="muted" style="margin-top:6px">${esc(c.bio || "")}</div>${note ? `<div class="muted note">${esc(note)}</div>` : ""}
    <div class="chips">${cats.map(([k]) => `<span class="chip">${esc(k)}</span>`).join("")}${shared.slice(0, 4).map(t => `<span class="chip sel">#${esc(t)}</span>`).join("")}</div>
    ${extra || mateActions(c.user_id)}</div>`;
}
function bindMate(root) {
  root.querySelectorAll("[data-act]").forEach(b => b.onclick = async () => {
    const uid = b.closest("[data-u]").dataset.u, act = b.dataset.act;
    if (act === "view") return openMateProfile(uid);
    if (act === "chat") { $("#modal-root").innerHTML = ""; return openDm(uid); }
    if (act === "more") { const c = mateState.profMap[uid] || mateState.cands.find(x => x.user_id === uid); return openUserSheet({ type: "profile", id: uid, user: uid, nick: c?.nickname }); }
    b.disabled = true;
    try {
      if (act === "fav") { linkState(uid).fav ? await MateApi.del(uid, "interest") : await MateApi.add(uid, "interest"); }
      if (act === "req") { await MateApi.add(uid, "request"); toast("매칭 신청을 보냈어요"); }
      if (act === "accept") { await MateApi.respond(uid, "accepted"); toast("메이트가 됐어요!"); }
      if (act === "decline") { await MateApi.respond(uid, "declined"); }
      if (act === "cancel") { await MateApi.del(uid, "request"); toast("신청을 취소했어요"); }
      mateState.links = await MateApi.links();
      $("#modal-root").innerHTML = "";
      if (tab === "mate") drawMate(); else redrawRecOut();
    } catch (e) { b.disabled = false; toast(e?.code === "42501" ? "지금은 신청할 수 없어요. 대기 중 신청은 10개까지, 상대와 나 모두 공개 프로필이어야 해요." : "처리하지 못했어요. 다시 시도해 주세요.", 3500); }
  });
}
function openMateProfile(uid) {
  const c = mateState.profMap[uid] || mateState.cands.find(x => x.user_id === uid);
  if (!c) return toast("프로필을 볼 수 없어요");
  const { pct, shared } = similarity(mySummary(), c);
  const cats = catEntries(c.cats).sort((a, b) => b[1] - a[1]), total = cats.reduce((s, e) => s + e[1], 0) || 1;
  modal(`<div data-u="${esc(uid)}"><h2>${esc(c.nickname)}</h2><div class="muted">${esc(c.bio || "")}</div>
    <div class="card"><b>취향 유사도 ${pct}%</b><div class="bar"><i style="width:${pct}%"></i></div>
      <div class="muted" style="margin-top:6px">${shared.length ? "겹치는 태그: " + shared.map(t => "#" + esc(t)).join(" ") : "겹치는 태그가 아직 없어요"}</div></div>
    <b>활동 카테고리</b><div class="legend">${cats.map(([k, n], i) => `<div><span class="dot" style="background:${PALETTE[i % PALETTE.length]}"></span>${esc(k)} <span class="muted">${Math.round(n / total * 100)}%</span></div>`).join("")}</div>
    <div style="height:10px"></div><b>자주 쓰는 태그</b><div class="chips">${tagList(c).slice(0, 15).map(t => `<span class="chip">#${esc(t)}</span>`).join("")}</div>
    <div class="muted">기록 ${Number(c.record_count) || 0}개</div>
    ${mateActions(uid)}<div class="stack"><button class="btn ghost" id="mp-close">닫기</button></div></div>`, (r, close) => { $("#mp-close", r).onclick = close; bindMate(r); });
}
function openProfileForm(done) {
  const me = mateState.me || {};
  modal(`<h2>${me.user_id ? "프로필 편집" : "메이트 프로필 만들기"}</h2>
    <p class="muted">공개되는 정보: 닉네임, 소개, 카테고리 비율, 자주 쓰는 태그(상위 15개), 기록 수. 기록 원문·사진·날짜는 공개되지 않아요.</p>
    <label for="m-nick">닉네임 <small>(20자 이하)</small></label><input type="text" id="m-nick" maxlength="20" value="${esc(me.nickname || localStorage.getItem("kk_name") || "")}">
    <label for="m-bio">한 줄 소개 <small>(80자 이하)</small></label><textarea id="m-bio" maxlength="80">${esc(me.bio || "")}</textarea>
    <label class="check"><input type="checkbox" id="m-pub" ${me.is_public ? "checked" : ""}> 위 정보를 다른 낙낙 사용자에게 공개하는 데 동의해요</label>
    <div id="m-msg" class="inline-warn"></div>
    <div class="stack"><button class="btn" id="m-save">저장</button><button class="btn ghost" id="m-cancel">취소</button></div>`, (r, close) => {
    $("#m-cancel", r).onclick = close;
    $("#m-save", r).onclick = async () => {
      const nickname = $("#m-nick", r).value.trim(), bio = $("#m-bio", r).value.trim(), is_public = $("#m-pub", r).checked, msg = $("#m-msg", r);
      if (!nickname) { msg.textContent = "닉네임을 입력해 주세요."; return; }
      if (bannedHit(nickname, bio)) { msg.textContent = BAN_MSG; return; }
      if (!me.user_id && !is_public) { msg.textContent = "프로필 공개에 동의해야 메이트 기능을 쓸 수 있어요."; return; }
      const btn = $("#m-save", r); btn.disabled = true;
      try { mateState.me = await MateApi.saveMe({ nickname, bio, is_public }); close(); toast("프로필을 저장했어요"); typeof done === "function" ? done() : renderMate(); }
      catch (e) { btn.disabled = false; msg.textContent = modErr(e) || ("저장하지 못했어요. 다시 시도해 주세요." + (e?.message ? ` (${[e.code, e.message].filter(Boolean).join(" · ").slice(0, 100)})` : "")); }
    };
  });
}
function drawIntro() {
  $("#m-body").innerHTML = `<div class="soon"><h3>취향이 닮은 사람을 만나보세요</h3>
    <p class="muted">내 기록의 카테고리와 태그로 취향 유사도(%)를 계산해 비슷한 메이트를 보여드려요. 프로필을 공개해야 사용할 수 있어요.</p>
    <button class="btn" id="m-new">메이트 프로필 만들기</button></div>`;
  $("#m-new").onclick = openProfileForm;
}
const dmChipText = () => { const u = (mateState.threads || []).reduce((s, t) => s + (t.unread || 0), 0); return "대화" + (u ? ` · ${u}` : ""); };
function drawMate() {
  if (tab !== "mate") return;
  const S = mateState, me = S.me;
  if (S.sub === "group" && groupState.openId) return drawGroupDetail();
  if (S.sub === "dm" && S.dmPeer && me) return drawDmRoom();
  if (S.err) { view.innerHTML = `<h2>취향 메이트</h2><div class="err">${esc(S.err)}${S.errDetail ? `<div class="muted" style="font-size:13px;margin-top:6px;word-break:break-all">원인: ${esc(S.errDetail)}</div>` : ""}<div class="row"><button class="btn small" id="m-retry">다시 시도</button></div></div>`; $("#m-retry").onclick = renderMate; return; }
  const demo = !MateApi.cloud() ? `<div class="tip">데모 모드예요. 샘플 사용자와 이 기기에만 저장되는 신청·모임으로 체험할 수 있어요.</div>` : "";
  const incoming = S.links.filter(l => l.kind === "request" && l.to_user === MateApi.myId() && l.status === "pending").length;
  const profileCard = me ? `<div class="card" style="display:flex;justify-content:space-between;gap:10px;align-items:center"><div><b>${esc(me.nickname)}</b><div class="muted">${esc(me.bio || "소개를 적어보세요")}</div>
      <div class="muted">${me.is_public ? "공개 중" : "비공개 · 다른 사람에게 보이지 않아요"}</div></div><button class="btn ghost small" id="m-edit">편집</button></div>` : "";
  view.innerHTML = `<h2>취향 메이트</h2>${demo}${profileCard}
    <div class="chips"><span class="chip ${S.sub === "find" ? "sel" : ""}" data-ms="find">메이트 찾기</span><span class="chip ${S.sub === "mine" ? "sel" : ""}" data-ms="mine">내 메이트${incoming ? ` · 신청 ${incoming}` : ""}</span><span class="chip ${S.sub === "dm" ? "sel" : ""}" data-ms="dm" id="m-dmchip">${dmChipText()}</span><span class="chip ${S.sub === "group" ? "sel" : ""}" data-ms="group">모임</span><span class="chip" id="m-blocks" role="button" tabindex="0">차단 목록${Mod.blocks.size ? " " + Mod.blocks.size : ""}</span></div>
    <div id="m-body"></div>`;
  $("#m-blocks").onclick = openBlockList; $("#m-blocks").onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openBlockList(); } };
  if (me) $("#m-edit").onclick = openProfileForm;
  view.querySelectorAll("[data-ms]").forEach(c => c.onclick = () => {
    S.sub = c.dataset.ms; groupState.openId = null; S.dmPeer = null; stopDm();
    if (S.sub === "mine" && me) MateApi.links().then(l => { S.links = l; drawMate(); }, () => drawMate());   // 상대가 수락했을 수 있으니 전환 때마다 상태 새로고침
    else drawMate();
  });
  if (S.sub === "group") drawGroups();
  else if (!me) drawIntro();
  else if (S.sub === "dm") drawDmList();
  else S.sub === "find" ? drawFind() : drawMine();
}
const remember = list => list.forEach(c => { mateState.profMap[c.user_id] = c; });
let searchSeq = 0;
function drawFind() {
  const body = $("#m-body"), S = mateState;
  if (!S.me.is_public) { body.innerHTML = `<div class="tip">프로필이 비공개라 메이트를 찾을 수 없어요. 공개로 바꾸면 비슷한 취향의 사람을 볼 수 있어요.</div><button class="btn small" id="m-pub-on">프로필 편집</button>`; $("#m-pub-on").onclick = openProfileForm; return; }
  body.innerHTML = `<input type="search" id="m-q" class="ob-q" placeholder="닉네임으로 메이트 검색" value="${esc(S.q)}" aria-label="닉네임으로 메이트 검색" autocomplete="off" enterkeyhint="search"><div id="m-find"></div>`;
  let t = 0;
  $("#m-q").oninput = e => { S.q = e.target.value; clearTimeout(t); S.sres = null; searchSeq++; drawFindBody(); if (S.q.trim()) t = setTimeout(runSearch, 300); };
  drawFindBody(); if (S.q.trim() && S.sres === null) runSearch();
}
async function runSearch() {
  const S = mateState, q = S.q.trim(), my = ++searchSeq; if (!q) return;
  try { const r = Mod.vis(await MateApi.search(q), "user_id", "profile"); if (my !== searchSeq) return; S.sres = r; remember(r); }
  catch { if (my !== searchSeq) return; S.sres = "err"; }
  drawFindBody();
}
function drawFindBody() {
  const S = mateState, host = $("#m-find"); if (!host) return;
  const mine = mySummary(), q = S.q.trim();
  if (q) {
    host.innerHTML = S.sres === null ? `<div class="muted" style="margin:14px 4px">검색 중…</div>` : S.sres === "err" ? `<div class="err">검색하지 못했어요. 잠시 후 다시 시도해 주세요.</div>`
      : `<h3>“${esc(q)}” 검색 결과 ${S.sres.length}명</h3>` + (S.sres.length ? S.sres.map(c => { const s = similarity(mine, c); return mateCard(c, s.pct, s.shared); }).join("") : `<div class="empty">일치하는 공개 프로필이 없어요.<br><span class="muted">공개로 설정한 사용자만 검색돼요.</span></div>`);
    bindMate(host); return;
  }
  const sim = S.cands.map(c => ({ c, ...similarity(mine, c) })).filter(x => x.pct > 0).sort((x, y) => y.pct - x.pct), shown = S.simAll ? sim.slice(0, 20) : sim.slice(0, 5);
  const simHTML = `<h3>나와 취향이 닮은 메이트</h3>` + (Store.cache.length
    ? `<div class="muted" style="margin:-4px 0 8px">내 기록 ${Store.cache.length}개를 분석해 닮은 순서로 보여드려요</div>` + (shown.length ? shown.map(x => mateCard(x.c, x.pct, x.shared)).join("") + (sim.length > 5 ? `<button class="btn ghost small" id="m-simmore">${S.simAll ? "접기" : `더 보기 (${Math.min(sim.length, 20) - 5}명)`}</button>` : "") : `<div class="empty">아직 취향이 닮은 공개 프로필이 없어요.</div>`)
    : `<div class="tip">기록을 남기면 내 기록을 분석해 취향이 닮은 메이트를 추천해 드려요.</div>`);
  const cats = Object.keys(CAT_ICON);
  if (!S.popCat) S.popCat = (Object.entries(mine.cats).sort((x, y) => y[1] - x[1])[0] || [])[0] || FavCats.get()[0] || cats[0];
  host.innerHTML = simHTML + `<h3>취미 카테고리별 인기 메이트</h3><div class="ob-tabs" id="m-pop-tabs" role="tablist" aria-label="카테고리">${cats.map(c => `<button type="button" role="tab" aria-selected="${c === S.popCat}" class="tb ${c === S.popCat ? "on" : ""}" data-pc="${esc(c)}">${esc(c)}</button>`).join("")}</div><div id="m-pop"></div>`;
  bindMate(host);
  const more = $("#m-simmore"); if (more) more.onclick = () => { S.simAll = !S.simAll; drawFindBody(); };
  $("#m-pop-tabs").onclick = e => { const b = e.target.closest("[data-pc]"); if (!b) return; S.popCat = b.dataset.pc; host.querySelectorAll("#m-pop-tabs .tb").forEach(x => { x.classList.toggle("on", x === b); x.setAttribute("aria-selected", x === b); }); drawPop(); };
  const on = $("#m-pop-tabs .on"); if (on) on.scrollIntoView({ block: "nearest", inline: "center" });
  drawPop();
}
async function drawPop() {
  const S = mateState, cat = S.popCat;
  if (!$("#m-pop")) return;
  if (!S.popCache[cat]) {
    $("#m-pop").innerHTML = `<div class="muted" style="margin:10px 4px">불러오는 중…</div>`;
    try { const r = Mod.vis(await MateApi.popular(cat), "user_id", "profile"); S.popCache[cat] = r; remember(r); }
    catch { if (S.popCat === cat && $("#m-pop")) $("#m-pop").innerHTML = `<div class="err">불러오지 못했어요. 잠시 후 다시 시도해 주세요.</div>`; return; }
  }
  if (S.popCat !== cat || !$("#m-pop")) return;
  const list = S.popCache[cat], mine = mySummary();
  $("#m-pop").innerHTML = list.length ? list.slice(0, 10).map(c => { const s = similarity(mine, c); return mateCard(c, s.pct, s.shared, null, `${cat} 기록 ${c.cats[cat]}개`); }).join("") : `<div class="empty">${esc(cat)} 분야의 공개 메이트가 아직 없어요.</div>`;
  bindMate($("#m-pop"));
}
function drawMine() {
  const body = $("#m-body"), S = mateState, me = MateApi.myId(), mine = mySummary();
  const card = (id, extra) => {
    const c = S.profMap[id];
    if (!c) return `<div class="card muted" data-u="${esc(id)}">알 수 없는 사용자예요${extra}</div>`;
    const s = similarity(mine, c); return mateCard(c, s.pct, s.shared, extra);
  };
  const sec = (title, items, fn) => items.length ? `<h3>${title}</h3>${items.map(fn).join("")}` : "";
  const inc = S.links.filter(l => l.kind === "request" && l.to_user === me && l.status === "pending");
  const mates = [...new Set(S.links.filter(l => l.kind === "request" && l.status === "accepted").map(l => l.from_user === me ? l.to_user : l.from_user))];
  const sent = S.links.filter(l => l.kind === "request" && l.from_user === me && l.status !== "accepted");
  const favs = S.links.filter(l => l.kind === "interest" && l.from_user === me);
  const html =
    sec("받은 신청", inc, l => card(l.from_user, `<div class="row2" style="margin-top:8px"><button class="btn small" data-act="accept">수락</button><button class="btn ghost small" data-act="decline">거절</button><button class="btn ghost small" data-act="view">프로필</button><button class="btn ghost small" data-act="more">⋯</button></div>`)) +
    sec("내 메이트", mates, id => card(id, `<div class="row2" style="margin-top:8px"><button class="btn small" data-act="chat">대화하기</button><button class="btn ghost small" data-act="view">프로필</button><button class="btn ghost small" data-act="more" aria-label="신고·차단">⋯</button></div>`)) +
    sec("보낸 신청", sent, l => card(l.to_user, `<div class="row2" style="margin-top:8px"><button class="btn ghost small" data-act="cancel">신청 취소</button><button class="btn ghost small" data-act="view">프로필</button></div>`)) +
    sec("관심 목록", favs, l => card(l.to_user, mateActions(l.to_user)));
  body.innerHTML = html || `<div class="empty">아직 메이트 활동이 없어요.<br>‘메이트 찾기’에서 관심이나 매칭 신청을 눌러보세요.</div>`;
  bindMate(body);
}

/* ---------- P2+: GROUPS (모임) — 0/0으로 열고, 신청한 사람들이 안에서 함께 만들어간다 ---------- */
// 카드의 n/m = 참여자 수(개설자 제외) / 최소 성사 인원(0 = 미정)
const GK = "kk_groups_db";
function seedGroups() {
  const now = Date.now(), H = 3600e3, iso = ms => new Date(ms).toISOString();
  return { seq: 100,
    groups: [
      { id: "g1", owner_id: "s2", owner_nickname: "새벽러너", title: "한강 새벽 러닝 같이 뛰어요", description: "주 2회 아침 6시에 반포에서 가볍게 5K를 뛰어요. 페이스와 요일은 함께 정해요.", category: "운동", tags: ["러닝", "한강", "5K"], min_members: 3, status: "open", notice: "첫 모임 전까지 가능한 요일을 일정 제안에 올려주세요!", notice_at: iso(now - 5 * H), confirmed_proposal_id: null, created_at: iso(now - 30 * H) },
      { id: "g2", owner_id: "s1", owner_nickname: "도예하는 곰", title: "주말 도자기 원데이 같이 가요", description: "공방 원데이 클래스를 함께 듣고 싶어요. 일정과 공방은 모이면 같이 정해요.", category: "공예", tags: ["도자기", "물레", "공방"], min_members: 0, status: "open", notice: "", notice_at: null, confirmed_proposal_id: null, created_at: iso(now - 3 * H) },
      { id: "g3", owner_id: "s4", owner_nickname: "수채화산책", title: "필름카메라 출사 모임", description: "필름 한 롤씩 들고 근교로 산책 겸 출사 가요.", category: "사진", tags: ["필름", "사진", "산책"], min_members: 4, status: "open", notice: "", notice_at: null, confirmed_proposal_id: "p3", created_at: iso(now - 50 * H) },
      { id: "g4", owner_id: "s6", owner_nickname: "책갈피", title: "조용한 필사 모임", description: "카페에서 각자 좋아하는 문장을 필사하고 한 줄씩 나눠요.", category: "독서", tags: ["필사", "독서", "캘리"], min_members: 2, status: "open", notice: "", notice_at: null, confirmed_proposal_id: null, created_at: iso(now - 10 * H) },
    ],
    members: [
      { group_id: "g1", user_id: "s3", nickname: "쿠키굽는밤" }, { group_id: "g1", user_id: "s5", nickname: "기타치는고양이" },
      { group_id: "g3", user_id: "s1", nickname: "도예하는 곰" }, { group_id: "g3", user_id: "s2", nickname: "새벽러너" }, { group_id: "g3", user_id: "s3", nickname: "쿠키굽는밤" }, { group_id: "g3", user_id: "s6", nickname: "책갈피" },
      { group_id: "g4", user_id: "s5", nickname: "기타치는고양이" },
    ],
    proposals: [
      { id: "p1", group_id: "g1", author_id: "s3", nickname: "쿠키굽는밤", starts_at: iso(now + 3 * 24 * H), place: "반포한강공원 달빛광장", note: "토요일 아침이 좋아요", created_at: iso(now - 4 * H) },
      { id: "p2", group_id: "g1", author_id: "s5", nickname: "기타치는고양이", starts_at: iso(now + 4 * 24 * H), place: "여의나루역 1번 출구", note: "일요일도 괜찮아요", created_at: iso(now - 3 * H) },
      { id: "p3", group_id: "g3", author_id: "s4", nickname: "수채화산책", starts_at: iso(now + 6 * 24 * H), place: "서울숲 정문", note: "필름 한 롤 챙겨오세요", created_at: iso(now - 20 * H) },
    ],
    votes: [{ proposal_id: "p1", user_id: "s3" }, { proposal_id: "p1", user_id: "s5" }, { proposal_id: "p2", user_id: "s5" }],
    comments: [
      { id: "c1", group_id: "g1", author_id: "s3", nickname: "쿠키굽는밤", body: "러닝 처음인데 괜찮을까요?", created_at: iso(now - 4 * H) },
      { id: "c2", group_id: "g1", author_id: "s2", nickname: "새벽러너", body: "물론이죠! 걷다 뛰다 하면서 천천히 늘려가요.", created_at: iso(now - 3.5 * H) },
    ],
    messages: [
      { id: 1, group_id: "g1", author_id: "s2", nickname: "새벽러너", body: "다들 반가워요 :)", created_at: iso(now - 2 * H) },
      { id: 2, group_id: "g1", author_id: "s3", nickname: "쿠키굽는밤", body: "토요일이 제일 좋아요!", created_at: iso(now - 1.5 * H) },
    ] };
}
const ldb = () => { let d = jget(GK, null); if (!d) { d = seedGroups(); jset(GK, d); } return d; };
const lsave = d => jset(GK, d);
const myNick = () => (mateState.me && mateState.me.nickname) || localStorage.getItem("kk_name") || "";
function ensureNickname() {                           // 모임에서 보일 이름이 없으면 한 번만 물어봄
  const n = myNick(); if (n) return Promise.resolve(n);
  return new Promise(res => {
    let done = false; const fin = v => { if (!done) { done = true; res(v); } };
    modal(`<h2>모임에서 쓸 이름</h2><p class="muted">모임 안에서 다른 사람에게 보여요.</p>
      <label for="gn">닉네임 <small>(20자 이하)</small></label><input type="text" id="gn" maxlength="20">
      <div class="stack"><button class="btn" id="gn-ok">확인</button><button class="btn ghost" id="gn-no">취소</button></div>`, (r, close) => {
      $("#gn-no", r).onclick = () => { close(); fin(null); };
      $("#gn-ok", r).onclick = () => { const v = $("#gn", r).value.trim(); if (!v) return $("#gn", r).focus(); if (bannedHit(v)) return toast(BAN_MSG); localStorage.setItem("kk_name", v); close(); fin(v); };
    });
  });
}
const GroupApi = {                                    // Supabase 또는 로컬 데모 저장소
  cloud: () => !!(sb && session),
  uid: () => MateApi.myId(),
  async list() {
    if (this.cloud()) { const { data, error } = await sb.from("groups").select("*").order("created_at", { ascending: false }).limit(100); if (error) throw error; return data || []; }
    const d = ldb(); return d.groups.map(g => ({ ...g, member_count: d.members.filter(m => m.group_id === g.id).length })).sort((a, b) => b.created_at.localeCompare(a.created_at));
  },
  PAGE: 20,
  async page({ q = "", scope = "all", before = null } = {}) {          // 서버 검색 + 키셋 페이지네이션 (다음 페이지는 마지막 행의 created_at/id)
    if (this.cloud()) {
      const { data, error } = await sb.rpc("search_groups", { p_q: q, p_scope: scope, p_before: before?.created_at || null, p_before_id: before?.id || null, p_limit: this.PAGE + 1 });
      if (error) throw error; const rows = data || []; return { rows: rows.slice(0, this.PAGE), more: rows.length > this.PAGE };
    }
    const uid = this.uid(), ql = q.trim().toLowerCase(), mine = new Set(ldb().members.filter(m => m.user_id === "me").map(m => m.group_id));
    let all = (await this.list()).filter(g => (scope === "all" || (scope === "mine" ? mine.has(g.id) || g.owner_id === uid : g.owner_id === uid))
      && (!ql || g.title.toLowerCase().includes(ql) || g.category === q.trim() || (g.tags || []).some(t => String(t).toLowerCase().includes(ql))));
    if (before) all = all.filter(g => g.created_at < before.created_at || (g.created_at === before.created_at && g.id < before.id));
    return { rows: all.slice(0, this.PAGE), more: all.length > this.PAGE };
  },
  async get(id) {
    if (this.cloud()) { const { data, error } = await sb.from("groups").select("*").eq("id", id).maybeSingle(); if (error) throw error; return data; }
    return (await this.list()).find(g => g.id === id) || null;
  },
  async myGroupIds() {
    if (this.cloud()) { const { data, error } = await sb.from("group_members").select("group_id").eq("user_id", session.user.id); if (error) throw error; return (data || []).map(r => r.group_id); }
    return ldb().members.filter(m => m.user_id === "me").map(m => m.group_id);
  },
  async create(g) {
    if (this.cloud()) { const { data, error } = await sb.from("groups").insert(g).select().single(); if (error) throw error; return data; }
    const d = ldb(); if (d.groups.filter(x => x.owner_id === "me" && x.status === "open").length >= 5) throw { code: "42501" };
    const row = { id: "g" + (++d.seq), owner_id: "me", status: "open", notice: "", notice_at: null, confirmed_proposal_id: null, created_at: new Date().toISOString(), ...g };
    d.groups.push(row); lsave(d); return { ...row, member_count: 0 };
  },
  async update(id, patch) {
    if (this.cloud()) { const { error } = await sb.from("groups").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id); if (error) throw error; return; }
    const d = ldb(), g = d.groups.find(x => x.id === id); if (g) Object.assign(g, patch); lsave(d);
  },
  async remove(id) {
    if (this.cloud()) { const { error } = await sb.from("groups").delete().eq("id", id); if (error) throw error; return; }
    const d = ldb(); const pids = d.proposals.filter(p => p.group_id === id).map(p => p.id);
    d.groups = d.groups.filter(g => g.id !== id); ["members", "proposals", "comments", "messages"].forEach(k => d[k] = d[k].filter(x => x.group_id !== id));
    d.votes = d.votes.filter(v => !pids.includes(v.proposal_id)); lsave(d);
  },
  async join(id, nickname) {
    if (this.cloud()) { const { error } = await sb.from("group_members").insert({ group_id: id, user_id: session.user.id, nickname }); if (error && error.code !== "23505") throw error; return; }
    const d = ldb(); if (d.members.some(m => m.group_id === id && m.user_id === "me")) return;
    if (d.members.filter(m => m.user_id === "me").length >= 20) throw { code: "42501" };
    const gg = d.groups.find(x => x.id === id); if (gg && gg.max_members > 0 && d.members.filter(m => m.group_id === id).length >= gg.max_members) throw { code: "P0409" };
    d.members.push({ group_id: id, user_id: "me", nickname }); lsave(d);
  },
  async leave(id) { return this.kick(id, this.uid()); },
  async kick(id, uid) {
    if (this.cloud()) { const { error } = await sb.from("group_members").delete().eq("group_id", id).eq("user_id", uid); if (error) throw error; return; }
    const d = ldb(); d.members = d.members.filter(m => !(m.group_id === id && m.user_id === uid)); lsave(d);
  },
  async members(id) {
    if (this.cloud()) { const { data, error } = await sb.from("group_members").select("*").eq("group_id", id).order("joined_at", { ascending: true }); if (error) throw error; return data || []; }
    return ldb().members.filter(m => m.group_id === id);
  },
  async proposals(id) {
    if (this.cloud()) {
      const { data, error } = await sb.from("group_proposals").select("*").eq("group_id", id).order("created_at", { ascending: true }); if (error) throw error;
      const ids = (data || []).map(p => p.id); let votes = [];
      if (ids.length) { const r = await sb.from("group_votes").select("*").in("proposal_id", ids); if (r.error) throw r.error; votes = r.data || []; }
      return (data || []).map(p => ({ ...p, votes: votes.filter(v => v.proposal_id === p.id).map(v => v.user_id) }));
    }
    const d = ldb(); return d.proposals.filter(p => p.group_id === id).map(p => ({ ...p, votes: d.votes.filter(v => v.proposal_id === p.id).map(v => v.user_id) }));
  },
  async addProposal(id, p) {
    if (this.cloud()) { const { error } = await sb.from("group_proposals").insert({ group_id: id, author_id: session.user.id, ...p }); if (error) throw error; return; }
    const d = ldb(); if (d.proposals.filter(x => x.group_id === id && x.author_id === "me").length >= 5) throw { code: "42501" };
    d.proposals.push({ id: "p" + (++d.seq), group_id: id, author_id: "me", created_at: new Date().toISOString(), ...p }); lsave(d);
  },
  async delProposal(pid) {
    if (this.cloud()) { const { error } = await sb.from("group_proposals").delete().eq("id", pid); if (error) throw error; return; }
    const d = ldb(); d.proposals = d.proposals.filter(p => p.id !== pid); d.votes = d.votes.filter(v => v.proposal_id !== pid); lsave(d);
  },
  async vote(pid, on) {
    if (this.cloud()) {
      if (on) { const { error } = await sb.from("group_votes").insert({ proposal_id: pid, user_id: session.user.id }); if (error && error.code !== "23505") throw error; }
      else { const { error } = await sb.from("group_votes").delete().eq("proposal_id", pid).eq("user_id", session.user.id); if (error) throw error; }
      return;
    }
    const d = ldb(); d.votes = d.votes.filter(v => !(v.proposal_id === pid && v.user_id === "me")); if (on) d.votes.push({ proposal_id: pid, user_id: "me" }); lsave(d);
  },
  async comments(id) {
    if (this.cloud()) { const { data, error } = await sb.from("group_comments").select("*").eq("group_id", id).order("created_at", { ascending: true }).limit(200); if (error) throw error; return data || []; }
    return ldb().comments.filter(c => c.group_id === id);
  },
  async addComment(id, body, nickname) {
    if (this.cloud()) { const { error } = await sb.from("group_comments").insert({ group_id: id, author_id: session.user.id, nickname, body }); if (error) throw error; return; }
    const d = ldb(); d.comments.push({ id: "c" + (++d.seq), group_id: id, author_id: "me", nickname, body, created_at: new Date().toISOString() }); lsave(d);
  },
  async delComment(cid) {
    if (this.cloud()) { const { error } = await sb.from("group_comments").delete().eq("id", cid); if (error) throw error; return; }
    const d = ldb(); d.comments = d.comments.filter(c => c.id !== cid); lsave(d);
  },
  async messages(id) {
    if (this.cloud()) { const { data, error } = await sb.from("group_messages").select("*").eq("group_id", id).order("id", { ascending: false }).limit(100); if (error) throw error; return (data || []).reverse(); }
    return ldb().messages.filter(m => m.group_id === id).slice(-100);
  },
  async sendMessage(id, body, nickname) {
    if (this.cloud()) { const { error } = await sb.from("group_messages").insert({ group_id: id, author_id: session.user.id, nickname, body }); if (error) throw error; return; }
    const d = ldb(); d.messages.push({ id: ++d.seq, group_id: id, author_id: "me", nickname, body, created_at: new Date().toISOString() }); lsave(d);
    setTimeout(() => {                                 // 데모: 샘플 멤버가 답장
      const d2 = ldb(), g = d2.groups.find(x => x.id === id); if (!g) return;
      const others = [{ user_id: g.owner_id, nickname: g.owner_nickname }, ...d2.members.filter(m => m.group_id === id)].filter(o => o.user_id !== "me");
      if (!others.length) return;
      const o = others[Math.floor(Math.random() * others.length)], replies = ["좋아요! 저도 그때 괜찮아요 :)", "일정 제안에 투표 한번 부탁해요!", "오 반가워요, 같이 해봐요!", "그럼 그렇게 정해볼까요?"];
      const text = replies[Math.floor(Math.random() * replies.length)];
      d2.messages.push({ id: ++d2.seq, group_id: id, author_id: o.user_id, nickname: o.nickname, body: text, created_at: new Date().toISOString() }); lsave(d2);
      demoNotify("chat", id, g.title, `${o.nickname}: ${text.slice(0, 40)}`);
    }, 1800);
  },
  subscribe(id, cb) {                                  // 클라우드: Realtime 이벤트 → 새로고침 / 데모: 짧은 폴링
    if (!this.cloud()) { const t = setInterval(cb, 1200); return () => clearInterval(t); }
    const ch = sb.channel("gm-" + id).on("postgres_changes", { event: "INSERT", schema: "public", table: "group_messages", filter: `group_id=eq.${id}` }, () => cb()).subscribe();
    return () => { try { sb.removeChannel(ch); } catch {} };
  },
};

const groupState = { filter: "all", q: "", list: [], mine: new Set(), err: "", openId: null, inTab: "plan", unsub: null, poll: null, detail: null, more: false, busy: false };
function stopGroupLive() { try { groupState.unsub && groupState.unsub(); } catch {} groupState.unsub = null; clearInterval(groupState.poll); groupState.poll = null; }
const fmtWhen = iso => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("ko-KR", { month: "long", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" }); };
const fmtAgo = iso => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }); };
const gErr = e => toast(e?.code === "42501" ? "지금은 할 수 없어요. 한도(내가 연 모임 5개·참여 20개·제안 5개)나 모임 상태를 확인해 주세요." : e?.code === "P0429" ? "너무 빨라요. 잠깐 뒤에 다시 보내주세요." : e?.code === "P0451" ? BAN_MSG : e?.code === "P0409" ? "정원이 가득 찼어요." : "처리하지 못했어요. 다시 시도해 주세요.", 3500);
function groupBadge(g) {
  const min = g.min_members || 0, n = g.member_count || 0;
  return { text: `${n}/${min}`, formed: g.status === "open" && min > 0 && n >= min, closed: g.status === "closed", pct: min > 0 ? Math.min(100, Math.round(n / min * 100)) : 0 };
}
const groupFull = g => g.max_members > 0 && (g.member_count || 0) >= g.max_members;
function groupCard(g) {
  const G = groupState, b = groupBadge(g), uid = GroupApi.uid(), host = g.owner_id === uid, mine = G.mine.has(g.id);
  const label = b.closed ? "종료" : b.formed ? "성사 ✓" : "모집 중";
  const action = host ? `<button class="btn ghost small" disabled>내가 연 모임</button>` : mine ? `<button class="btn ghost small" disabled>참여 중</button>` : g.status === "open" ? (groupFull(g) ? `<button class="btn ghost small" disabled>정원 마감</button>` : `<button class="btn small" data-ga="join">참여 신청</button>`) : "";
  const desc = (g.description || "").length > 80 ? g.description.slice(0, 80) + "…" : (g.description || "");
  return `<div class="card grp" data-g="${esc(g.id)}">
    <div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><b>${esc(g.title)}</b><span class="pct">${b.text}</span></div>
    ${g.min_members > 0 ? `<div class="bar"><i style="width:${b.pct}%"></i></div>` : ""}
    <div class="muted" style="margin-top:6px">${esc(g.owner_nickname)}${host ? " (나)" : ""} · ${label}${g.max_members > 0 ? ` · 정원 ${g.max_members}명` : ""}</div>
    <div class="muted">${esc(desc)}</div>
    <div class="chips">${(Array.isArray(g.tags) ? g.tags : []).slice(0, 5).map(t => `<span class="chip">#${esc(t)}</span>`).join("")}</div>
    <div class="row2" style="margin-top:8px"><button class="btn ghost small" data-ga="open">자세히</button>${action}</div></div>`;
}
function groupFeedHTML() {
  const G = groupState, list = G.list;
  const empty = `<div class="empty">${G.q || G.filter !== "all" ? "조건에 맞는 모임이 없어요." : "아직 모임이 없어요.<br>이런 모임이 있었으면 하는 걸 먼저 열어보세요!"}</div>`;
  return (list.length ? list.map(groupCard).join("") : empty) + (G.more ? `<button class="btn ghost" id="g-more" style="margin-top:10px" ${G.busy ? "disabled" : ""}>${G.busy ? "불러오는 중…" : "더 보기"}</button>` : "");
}
function bindGroupFeed(root) {
  root.querySelectorAll("[data-g]").forEach(card => { const id = card.dataset.g;
    card.querySelectorAll("[data-ga]").forEach(b => b.onclick = async () => {
      if (b.dataset.ga === "open") return openGroup(id);
      try { const nick = await ensureNickname(); if (!nick) return; b.disabled = true; await GroupApi.join(id, nick); groupState.mine.add(id); toast("참여했어요! 모임 안에서 함께 만들어가요"); openGroup(id); }
      catch (e) { b.disabled = false; gErr(e); }
    });
  });
}
async function loadGroupPage(reset) {                  // reset: 처음부터 / 아니면 다음 페이지를 이어 붙임
  const G = groupState; if (G.busy) return; G.busy = true; const seq = G.seq = (G.seq || 0) + (reset ? 1 : 0);
  try {
    await Mod.ensure();
    const last = reset ? null : G.list[G.list.length - 1];
    const [pg, ids] = await Promise.all([GroupApi.page({ q: G.q.trim(), scope: G.filter, before: last ? { created_at: last.created_at, id: last.id } : null }), reset ? GroupApi.myGroupIds() : null]);
    if (seq !== G.seq) return;
    const rows = Mod.vis(pg.rows, "owner_id", "group"); G.list = reset ? rows : G.list.concat(rows); G.more = pg.more; if (ids) G.mine = new Set(ids); G.err = "";
    if (!reset && pg.rows.length && !rows.length && pg.more) { G.busy = false; return loadGroupPage(false); }      // 한 페이지가 전부 가려졌으면 다음 페이지로
  } catch { G.err = "모임을 불러오지 못했어요. 잠시 후 다시 시도해 주세요."; }
  G.busy = false;
}
function paintGroupFeed() {
  const feed = $("#g-feed"); if (!feed || tab !== "mate" || mateState.sub !== "group" || groupState.openId) return;
  feed.innerHTML = groupFeedHTML(); bindGroupFeed(feed);
  const more = $("#g-more"); if (more) more.onclick = async () => { groupState.busy = false; const m = $("#g-more"); m.disabled = true; m.textContent = "불러오는 중…"; await loadGroupPage(false); paintGroupFeed(); };
  const e = $("#g-err"); if (e) e.hidden = !groupState.err;
}
async function drawGroups() {
  const G = groupState; let body = $("#m-body");
  body.innerHTML = `<button class="btn" id="g-new">+ 모임 만들기</button><div style="height:10px"></div><div class="skeleton"></div>`;
  $("#g-new").onclick = () => openGroupForm();
  G.busy = false; await loadGroupPage(true);
  body = $("#m-body"); if (tab !== "mate" || mateState.sub !== "group" || G.openId || !body || !$("#g-new")) return;   // 로딩 중 화면을 옮겼으면 중단
  body.innerHTML = `<button class="btn" id="g-new">+ 모임 만들기</button>
    <input type="text" id="g-q" placeholder="모임 이름·태그 검색" value="${esc(G.q)}" style="margin-top:10px">
    <div class="chips">${[["all", "전체"], ["mine", "내 모임"], ["owned", "내가 연 모임"]].map(([k, l]) => `<span class="chip ${G.filter === k ? "sel" : ""}" data-gf="${k}">${l}</span>`).join("")}</div>
    <div class="err" id="g-err" ${G.err ? "" : "hidden"}>${esc(G.err)}</div><div id="g-feed"></div>`;
  $("#g-new").onclick = () => openGroupForm();
  let t; $("#g-q").oninput = e => { G.q = e.target.value; clearTimeout(t); t = setTimeout(async () => { G.busy = false; await loadGroupPage(true); paintGroupFeed(); }, 300); };
  body.querySelectorAll("[data-gf]").forEach(c => c.onclick = () => { G.filter = c.dataset.gf; drawGroups(); });
  paintGroupFeed();
}
function openGroup(id) { groupState.openId = id; groupState.inTab = "plan"; drawGroupDetail(); }
function closeGroup() { stopGroupLive(); groupState.openId = null; groupState.detail = null; drawMate(); }

async function openGroupForm(g) {
  const edit = !!(g && g.id); let nick = null;
  if (!edit) { nick = await ensureNickname(); if (!nick) return; }
  g = g || {};
  modal(`<h2>${edit ? "모임 수정" : "모임 만들기"}</h2>
    ${edit ? "" : `<p class="muted">처음엔 0/0으로 열려요. 이런 모임이 있었으면 하는 사람들이 신청하면, 그 안에서 일정과 장소를 함께 정해가요.</p>`}
    <label for="gf-title">모임 이름 <small>(40자 이하)</small></label><input type="text" id="gf-title" maxlength="40" value="${esc(g.title || "")}" placeholder="예: 주말 도자기 원데이 같이 가요">
    <label for="gf-desc">어떤 모임이면 좋을까요? <small>(300자 이하)</small></label><textarea id="gf-desc" maxlength="300">${esc(g.description || "")}</textarea>
    <label for="gf-cat">카테고리</label><select id="gf-cat">${Object.keys(CAT_ICON).map(c => `<option ${c === (g.category || "기타") ? "selected" : ""}>${c}</option>`).join("")}</select>
    <label for="gf-tags">태그 <small>(쉼표로 구분, 최대 5개)</small></label><input type="text" id="gf-tags" value="${esc((g.tags || []).join(", "))}" placeholder="도자기, 물레, 공방">
    <label for="gf-min">최소 성사 인원 <small>(0 = 아직 정하지 않음)</small></label><input type="number" id="gf-min" min="0" max="50" value="${Number(g.min_members) || 0}">
    <label for="gf-max">정원 <small>(0 = 제한 없음, 정원이 차면 신청이 닫혀요)</small></label><input type="number" id="gf-max" min="0" max="200" value="${Number(g.max_members) || 0}">
    <div id="gf-msg" class="inline-warn"></div>
    <div class="stack"><button class="btn" id="gf-save">${edit ? "저장" : "0/0으로 모임 열기"}</button><button class="btn ghost" id="gf-cancel">취소</button></div>`, (r, close) => {
    $("#gf-cancel", r).onclick = close;
    $("#gf-save", r).onclick = async () => {
      const title = $("#gf-title", r).value.trim(), description = $("#gf-desc", r).value.trim(), category = $("#gf-cat", r).value, msg = $("#gf-msg", r);
      const tags = [...new Set($("#gf-tags", r).value.split(",").map(s => s.trim().replace(/^#/, "")).filter(Boolean))].slice(0, 5);
      const min = Math.max(0, Math.min(50, parseInt($("#gf-min", r).value, 10) || 0));
      const max = Math.max(0, Math.min(200, parseInt($("#gf-max", r).value, 10) || 0));
      if (!title) { msg.textContent = "모임 이름을 입력해 주세요."; return; }
      if (max > 0 && max < min) { msg.textContent = "정원은 최소 성사 인원보다 작을 수 없어요."; return; }
      if (edit && max > 0 && max < (g.member_count || 0)) { msg.textContent = `지금 참여자가 ${g.member_count}명이라 그보다 작게 줄일 수 없어요.`; return; }
      if (bannedHit(title, description, tags)) { msg.textContent = BAN_MSG; return; }
      const btn = $("#gf-save", r); btn.disabled = true;
      try {
        if (edit) { await GroupApi.update(g.id, { title, description, category, tags, min_members: min, max_members: max }); close(); toast("모임을 수정했어요"); await reloadGroup(); }
        else { const row = await GroupApi.create({ title, description, category, tags, min_members: min, max_members: max, owner_nickname: nick }); close(); toast(`모임을 열었어요 (${row.member_count || 0}/${min})`); openGroup(row.id); }
      } catch (e) { btn.disabled = false; msg.textContent = modErr(e) || (e?.code === "P0409" ? "정원은 현재 참여자 수보다 작게 줄일 수 없어요." : e?.code === "42501" ? "열어둔 모임은 5개까지예요. 기존 모임을 종료한 뒤 만들어 주세요." : "저장하지 못했어요. 다시 시도해 주세요."); }
    };
  });
}
function openProposalForm() {
  modal(`<h2>일정·장소 제안</h2>
    <label for="pf-when">언제 만나면 좋을까요?</label><input type="datetime-local" id="pf-when">
    <label for="pf-place">어디서? <small>(40자 이하)</small></label><input type="text" id="pf-place" maxlength="40" placeholder="예: 서울숲 정문">
    <label for="pf-note">한마디 <small>(선택, 100자 이하)</small></label><input type="text" id="pf-note" maxlength="100">
    <div id="pf-msg" class="inline-warn"></div>
    <div class="stack"><button class="btn" id="pf-save">제안하기</button><button class="btn ghost" id="pf-cancel">취소</button></div>`, (r, close) => {
    $("#pf-cancel", r).onclick = close;
    $("#pf-save", r).onclick = async () => {
      const when = $("#pf-when", r).value, place = $("#pf-place", r).value.trim(), note = $("#pf-note", r).value.trim(), msg = $("#pf-msg", r);
      const d = new Date(when); if (!when || isNaN(d)) { msg.textContent = "날짜와 시간을 골라 주세요."; return; }
      if (!place) { msg.textContent = "장소를 입력해 주세요."; return; }
      if (bannedHit(place, note)) { msg.textContent = BAN_MSG; return; }
      const btn = $("#pf-save", r); btn.disabled = true;
      try { await GroupApi.addProposal(groupState.openId, { nickname: myGroupNick(groupState.detail), starts_at: d.toISOString(), place, note }); close(); toast("제안을 올렸어요"); await reloadGroup(); }
      catch (e) { btn.disabled = false; msg.textContent = modErr(e) || (e?.code === "42501" ? "제안은 모임당 5개까지 올릴 수 있어요." : "올리지 못했어요. 다시 시도해 주세요."); }
    };
  });
}
function openNoticeForm() {
  const g = groupState.detail.g;
  modal(`<h2>공지</h2><textarea id="nf" maxlength="300" placeholder="멤버에게 알릴 내용을 적어주세요">${esc(g.notice || "")}</textarea>
    <div class="stack"><button class="btn" id="nf-save">저장</button><button class="btn ghost" id="nf-cancel">취소</button></div>`, (r, close) => {
    $("#nf-cancel", r).onclick = close;
    $("#nf-save", r).onclick = async () => {
      const v = $("#nf", r).value.trim(); if (bannedHit(v)) return toast(BAN_MSG); const btn = $("#nf-save", r); btn.disabled = true;
      try { await GroupApi.update(g.id, { notice: v, notice_at: v ? new Date().toISOString() : null }); close(); toast("공지를 저장했어요"); await reloadGroup(); } catch (e) { btn.disabled = false; gErr(e); }
    };
  });
}

const myGroupNick = d => d.isHost ? d.g.owner_nickname : ((d.members.find(m => m.user_id === GroupApi.uid()) || {}).nickname || myNick() || "익명");
async function loadGroupDetail() {
  const id = groupState.openId, g = await GroupApi.get(id); if (!g) return null;
  const ids = await GroupApi.myGroupIds(), isHost = g.owner_id === GroupApi.uid(), isMember = isHost || ids.includes(id);
  const d = { g, isHost, isMember, members: [], proposals: [], comments: [], messages: [] };
  if (isMember) {
    await Mod.ensure();
    const [m, p, c, ms] = await Promise.all([GroupApi.members(id), GroupApi.proposals(id), GroupApi.comments(id), GroupApi.messages(id)]);
    d.members = Mod.vis(m, "user_id"); d.proposals = Mod.vis(p, "author_id"); d.comments = Mod.vis(c, "author_id", "comment"); d.messages = Mod.vis(ms, "author_id", "message");
  }
  return d;
}
async function reloadGroup() {
  try { groupState.detail = await loadGroupDetail(); } catch { toast("새로고침하지 못했어요"); }
  if (groupState.detail && tab === "mate" && groupState.openId) renderGroupDetail();
}
async function drawGroupDetail() {
  const G = groupState; stopGroupLive();
  view.innerHTML = `<button class="btn ghost small" id="gd-back">← 모임 목록</button><div class="skeleton" style="margin-top:10px"></div>`;
  $("#gd-back").onclick = closeGroup;
  try { G.detail = await loadGroupDetail(); } catch { toast("모임을 불러오지 못했어요"); return closeGroup(); }
  if (!G.detail) { toast("모임을 찾을 수 없어요"); return closeGroup(); }
  if (tab !== "mate" || !G.openId) return;
  renderGroupDetail();
}
function renderGroupDetail() {
  const G = groupState, d = G.detail, g = d.g, b = groupBadge(g);
  const status = b.closed ? "종료된 모임" : b.formed ? "성사됐어요 ✓" : "모집 중";
  const minTxt = g.min_members > 0 ? `${g.min_members}명이 모이면 성사돼요 · 지금 ${g.member_count}명 참여 중` : "최소 인원 미정 (0/0) · 개설자가 정할 수 있어요" + (g.max_members > 0 ? ` · 정원 ${g.max_members}명${groupFull(g) ? " (마감)" : ""}` : "");
  const actions = d.isHost ? `<div class="row2" style="flex-wrap:wrap;margin-top:8px"><button class="btn ghost small" data-gh="edit">수정</button><button class="btn ghost small" data-gh="toggle">${g.status === "open" ? "모집 종료" : "다시 열기"}</button><button class="btn ghost small" data-gh="delete">삭제</button></div>`
    : d.isMember ? `<button class="btn ghost small" data-gh="leave" style="margin-top:8px">모임 나가기</button>`
    : g.status === "open" ? `<button class="btn" data-gh="join" style="margin-top:8px">참여 신청</button>` : "";
  const modBtn = d.isHost ? "" : `<button class="btn ghost small" data-gh="more" style="margin-top:8px" aria-label="신고·차단">⋯ 신고·차단</button>`;
  const tabs = d.isMember ? `<div class="chips">${[["plan", "공지·일정"], ["talk", "의견"], ["chat", "채팅"], ["people", `멤버 ${d.members.length + 1}`]].map(([k, l]) => `<span class="chip ${G.inTab === k ? "sel" : ""}" data-gt="${k}">${l}</span>`).join("")}</div><div id="gd-body"></div>`
    : `<div class="tip">참여하면 모임 안의 일정·장소 제안과 투표, 의견 보드, 채팅을 함께 쓸 수 있어요. 신청하면 바로 참여돼요.</div>`;
  view.innerHTML = `<button class="btn ghost small" id="gd-back">← 모임 목록</button>
    <div class="card" style="margin-top:10px"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><b style="font-size:18px">${esc(g.title)}</b><span class="pct">${b.text}</span></div>
      ${g.min_members > 0 ? `<div class="bar"><i style="width:${b.pct}%"></i></div>` : ""}
      <div class="muted" style="margin-top:6px">${esc(g.owner_nickname)}${d.isHost ? " (나)" : ""} · ${status}</div>
      <p style="white-space:pre-wrap">${esc(g.description || "")}</p>
      <div class="chips">${(Array.isArray(g.tags) ? g.tags : []).map(t => `<span class="chip">#${esc(t)}</span>`).join("")}</div>
      <div class="muted">${esc(minTxt)}</div>${g.hidden ? `<div class="inline-warn">신고가 접수돼 다른 사람에게는 가려진 상태예요(검토 중).</div>` : ""}<div class="row2" style="flex-wrap:wrap">${actions}${modBtn}</div></div>${tabs}`;
  $("#gd-back").onclick = closeGroup;
  view.querySelectorAll("[data-gh]").forEach(btn => btn.onclick = async () => {
    const act = btn.dataset.gh;
    try {
      if (act === "join") { const nick = await ensureNickname(); if (!nick) return; btn.disabled = true; await GroupApi.join(g.id, nick); toast("참여했어요! 모임 안에서 함께 만들어가요"); return await reloadGroup(); }
      if (act === "leave") { if (!confirm("이 모임에서 나갈까요?")) return; await GroupApi.leave(g.id); toast("모임에서 나왔어요"); return closeGroup(); }
      if (act === "more") return openUserSheet({ type: "group", id: g.id, user: g.owner_id, nick: g.owner_nickname });
      if (act === "edit") return openGroupForm(g);
      if (act === "toggle") { await GroupApi.update(g.id, { status: g.status === "open" ? "closed" : "open" }); toast(g.status === "open" ? "모집을 종료했어요" : "다시 열었어요"); return await reloadGroup(); }
      if (act === "delete") { if (!confirm("모임을 삭제할까요? 일정·의견·채팅이 모두 사라져요.")) return; await GroupApi.remove(g.id); toast("모임을 삭제했어요"); return closeGroup(); }
    } catch (e) { btn.disabled = false; gErr(e); }
  });
  view.querySelectorAll("[data-gt]").forEach(c => c.onclick = () => { G.inTab = c.dataset.gt; renderGroupDetail(); });
  if (d.isMember) drawGroupTab();
}
function drawGroupTab() {
  const G = groupState, d = G.detail, body = $("#gd-body"); stopGroupLive();
  if (!body) return;
  ({ plan: drawPlan, talk: drawTalk, chat: drawChat, people: drawPeople }[G.inTab] || drawPlan)(body, d);
}
function drawPlan(body, d) {
  const g = d.g, uid = GroupApi.uid(), conf = d.proposals.find(p => p.id === g.confirmed_proposal_id);
  const props = [...d.proposals].sort((a, b) => b.votes.length - a.votes.length || a.created_at.localeCompare(b.created_at));
  body.innerHTML =
    `<div class="card"><div style="display:flex;justify-content:space-between;align-items:center"><b>공지</b>${d.isHost ? `<button class="btn ghost small" id="gp-notice">${g.notice ? "수정" : "작성"}</button>` : ""}</div>
      <div style="margin-top:6px;white-space:pre-wrap">${g.notice ? esc(g.notice) : `<span class="muted">${d.isHost ? "멤버에게 알릴 공지를 남겨보세요." : "아직 공지가 없어요."}</span>`}</div>${g.notice ? `<div class="muted">${esc(fmtAgo(g.notice_at))}</div>` : ""}</div>` +
    (conf ? `<div class="card" style="background:#eef6ee"><b>확정된 일정</b><div>${esc(fmtWhen(conf.starts_at))} · ${esc(conf.place)}</div></div>` : "") +
    `<div style="display:flex;justify-content:space-between;align-items:center"><h3>일정·장소 제안</h3>${g.status === "open" ? `<button class="btn small" id="gp-add">+ 제안하기</button>` : ""}</div>` +
    (props.length ? props.map(p => { const voted = p.votes.includes(uid), isConf = p.id === g.confirmed_proposal_id;
      return `<div class="card" data-p="${esc(p.id)}"><div><b>${esc(fmtWhen(p.starts_at))}</b> · ${esc(p.place)} ${isConf ? '<span class="lvl">확정</span>' : ""}</div>
        ${p.note ? `<div class="muted">${esc(p.note)}</div>` : ""}<div class="muted">제안 ${esc(p.nickname)}</div>
        <div class="row2" style="flex-wrap:wrap;margin-top:8px"><button class="btn ${voted ? "" : "ghost"} small" data-pa="vote">투표 ${p.votes.length}</button>
          ${d.isHost ? `<button class="btn ghost small" data-pa="confirm">${isConf ? "확정 해제" : "이 일정으로 확정"}</button>` : ""}
          ${d.isHost || p.author_id === uid ? `<button class="btn ghost small" data-pa="del">삭제</button>` : ""}</div></div>`; }).join("")
      : `<div class="empty">아직 제안이 없어요.<br>하고 싶은 날짜와 장소를 올려보세요.</div>`);
  const nb = $("#gp-notice"); if (nb) nb.onclick = openNoticeForm;
  const ab = $("#gp-add"); if (ab) ab.onclick = openProposalForm;
  body.querySelectorAll("[data-p]").forEach(card => { const pid = card.dataset.p, p = d.proposals.find(x => x.id === pid);
    card.querySelectorAll("[data-pa]").forEach(btn => btn.onclick = async () => {
      btn.disabled = true;
      try {
        if (btn.dataset.pa === "vote") await GroupApi.vote(pid, !p.votes.includes(uid));
        if (btn.dataset.pa === "confirm") await GroupApi.update(g.id, { confirmed_proposal_id: g.confirmed_proposal_id === pid ? null : pid });
        if (btn.dataset.pa === "del") { if (!confirm("이 제안을 삭제할까요?")) { btn.disabled = false; return; } await GroupApi.delProposal(pid); }
        await reloadGroup();
      } catch (e) { btn.disabled = false; gErr(e); }
    });
  });
}
function drawTalk(body, d) {
  const uid = GroupApi.uid();
  body.innerHTML = `<div class="card"><textarea id="gc-in" maxlength="300" placeholder="하고 싶은 활동이나 의견을 남겨보세요" style="min-height:64px"></textarea><div style="height:8px"></div><button class="btn small" id="gc-send" ${d.g.status === "open" ? "" : "disabled"}>등록</button></div>` +
    (d.comments.length ? [...d.comments].reverse().map(c => `<div class="card" data-c="${esc(c.id)}"><div style="display:flex;justify-content:space-between"><b>${esc(c.nickname)}</b><span class="muted">${esc(fmtAgo(c.created_at))}</span></div>
      <div style="margin-top:4px;white-space:pre-wrap">${esc(c.body)}</div>${c.hidden ? `<div class="inline-warn">신고로 가려진 글이에요(나에게만 보여요).</div>` : ""}<div class="row2" style="margin-top:8px">${d.isHost || c.author_id === uid ? `<button class="btn ghost small" data-ca="del">삭제</button>` : ""}${c.author_id !== uid ? `<button class="btn ghost small" data-ca="more">⋯</button>` : ""}</div></div>`).join("")
      : `<div class="empty">첫 의견을 남겨보세요.</div>`);
  $("#gc-send").onclick = async e => {
    const v = $("#gc-in").value.trim(); if (!v) return $("#gc-in").focus(); if (bannedHit(v)) return toast(BAN_MSG);
    e.target.disabled = true;
    try { await GroupApi.addComment(d.g.id, v, myGroupNick(d)); await reloadGroup(); } catch (er) { e.target.disabled = false; gErr(er); }
  };
  body.querySelectorAll("[data-c] [data-ca]").forEach(btn => btn.onclick = async () => {
    if (btn.dataset.ca === "more") { const c = d.comments.find(x => x.id === btn.closest("[data-c]").dataset.c); return c && openUserSheet({ type: "comment", id: c.id, user: c.author_id, nick: c.nickname }); }
    btn.disabled = true; try { await GroupApi.delComment(btn.closest("[data-c]").dataset.c); await reloadGroup(); } catch (er) { btn.disabled = false; gErr(er); }
  });
}
function chatHTML(d) {
  const uid = GroupApi.uid();
  return d.messages.map(m => `<div class="msg ${m.author_id === uid ? "me" : ""}"><div class="muted nick">${esc(m.nickname)} · ${esc(fmtAgo(m.created_at))}</div><div class="bubble">${esc(m.body)}</div>${m.hidden ? `<span class="muted nick">신고로 가려짐 · 나에게만 보여요</span>` : m.author_id !== uid ? `<button class="msg-more" data-mm="${esc(m.id)}" aria-label="신고·차단">⋯</button>` : ""}</div>`).join("") || `<div class="empty">첫 메시지를 보내보세요</div>`;
}
function drawChat(body, d) {
  const G = groupState, id = G.openId;
  body.innerHTML = `<div class="chat" id="chat-list">${chatHTML(d)}</div>
    <div class="row2" style="margin-top:8px"><input type="text" id="chat-in" maxlength="500" placeholder="메시지 입력" autocomplete="off" ${d.g.status === "open" ? "" : "disabled"}><button class="btn small" id="chat-send" ${d.g.status === "open" ? "" : "disabled"}>전송</button></div>
    <div class="muted" style="margin-top:6px">${GroupApi.cloud() ? "실시간으로 주고받아요" : "데모: 샘플 멤버가 답장해요"}</div>`;
  const list = $("#chat-list"); list.scrollTop = list.scrollHeight;
  list.onclick = e => { const b = e.target.closest("[data-mm]"); if (!b) return; const m = G.detail.messages.find(x => String(x.id) === b.dataset.mm); if (m) openUserSheet({ type: "message", id: m.id, user: m.author_id, nick: m.nickname }); };
  const refresh = async () => {
    try {
      const msgs = Mod.vis(await GroupApi.messages(id), "author_id", "message"), dd = G.detail;
      if (!dd || G.inTab !== "chat" || G.openId !== id) return;
      if (msgs.length !== dd.messages.length || (msgs.length && msgs[msgs.length - 1].id !== dd.messages[dd.messages.length - 1].id)) {
        dd.messages = msgs; const l = $("#chat-list");
        if (l) { const near = l.scrollHeight - l.scrollTop - l.clientHeight < 80; l.innerHTML = chatHTML(dd); if (near) l.scrollTop = l.scrollHeight; }
      }
    } catch {}
  };
  let last = 0;
  const send = async () => {
    const input = $("#chat-in"), v = input.value.trim(); if (!v || Date.now() - last < 800) return;
    if (bannedHit(v)) return toast(BAN_MSG);
    last = Date.now(); input.value = "";
    try { await GroupApi.sendMessage(id, v, myGroupNick(d)); await refresh(); } catch (e) { input.value = v; gErr(e); }
  };
  $("#chat-send").onclick = send;
  $("#chat-in").onkeydown = e => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); send(); } };
  G.unsub = GroupApi.subscribe(id, refresh); G.poll = setInterval(refresh, 8000);       // Realtime이 꺼져 있어도 8초마다 보강
}
function drawPeople(body, d) {
  const g = d.g, uid = GroupApi.uid();
  body.innerHTML = `<div class="card" style="display:flex;justify-content:space-between;align-items:center"><span><b>${esc(g.owner_nickname)}</b> <span class="lvl">개설자</span></span>${d.isHost ? "" : `<button class="btn ghost small" data-ma="more-owner">⋯</button>`}</div>` +
    (d.members.length ? d.members.map(m => `<div class="card" data-m="${esc(m.user_id)}" style="display:flex;justify-content:space-between;align-items:center"><span><b>${esc(m.nickname)}</b>${m.user_id === uid ? " (나)" : ""}</span><span class="row2">${m.user_id !== uid ? `<button class="btn ghost small" data-ma="more">⋯</button>` : ""}${d.isHost ? `<button class="btn ghost small" data-ma="kick">내보내기</button>` : ""}</span></div>`).join("")
      : `<div class="empty">아직 신청한 사람이 없어요. (0/${g.min_members})</div>`);
  body.querySelectorAll("[data-ma]").forEach(btn => btn.onclick = async () => {
    if (btn.dataset.ma === "more-owner") return openUserSheet({ type: "group", id: g.id, user: g.owner_id, nick: g.owner_nickname });
    if (btn.dataset.ma === "more") { const m = d.members.find(x => x.user_id === btn.closest("[data-m]").dataset.m); return m && openUserSheet({ type: "profile", id: m.user_id, user: m.user_id, nick: m.nickname }); }
    if (!confirm("이 멤버를 내보낼까요?")) return;
    btn.disabled = true; try { await GroupApi.kick(g.id, btn.closest("[data-m]").dataset.m); toast("내보냈어요"); await reloadGroup(); } catch (e) { btn.disabled = false; gErr(e); }
  });
}

/* ---------- 알림 (벨 배지 + 알림 센터, 클라우드는 Realtime + 30초 폴링) ---------- */
const Notif = {
  items: [], seen: null, timer: null, ch: null, busy: false,
  cloud: () => !!(sb && session),
  unread() { return this.items.filter(n => !n.read_at).length; },
  async fetch() {
    if (this.cloud()) { const { data, error } = await sb.from("notifications").select("*").order("created_at", { ascending: false }).limit(50); if (error) throw error; return data || []; }
    const l = jget("kk_notifs", []);                    // 체험 모드: 처음엔 비어 있음
    return l.slice().sort((a, b) => b.created_at.localeCompare(a.created_at));
  },
  async refresh() {
    if (this.busy || document.hidden) return; this.busy = true;
    try {
      let list = await this.fetch();
      const chatOpen = tab === "mate" && groupState.openId && groupState.inTab === "chat";
      const dmOpen = tab === "mate" && mateState.sub === "dm" && mateState.dmPeer;
      const auto = (chatOpen ? list.filter(n => !n.read_at && n.kind === "chat" && n.group_id === groupState.openId) : []).concat(dmOpen ? list.filter(n => !n.read_at && n.kind === "dm" && n.peer === mateState.dmPeer) : []);   // 지금 보고 있는 채팅은 바로 읽음 처리
      if (auto.length) { await this.markRead(auto.map(n => n.id), false); list = await this.fetch(); }
      if (this.seen) { const fresh = list.find(n => !n.read_at && !this.seen.has(n.id) && !($("#modal-root").querySelector("#nc-list"))); if (fresh) toast(`${fresh.title}: ${fresh.body}`.slice(0, 60), 3500); }
      this.seen = new Set(list.map(n => n.id)); this.items = list;
    } catch {} finally { this.busy = false; }
    this.paint();
  },
  paint() {
    const b = $("#bell-n"); if (!b) return; const n = this.unread();
    b.hidden = !n; b.textContent = n > 9 ? "9+" : String(n);
    $("#btn-bell").setAttribute("aria-label", n ? `알림 ${n}개 안 읽음` : "알림");
  },
  async markRead(ids, repaint = true) {
    if (!ids.length) return; const at = new Date().toISOString();
    if (this.cloud()) { const { error } = await sb.from("notifications").update({ read_at: at }).in("id", ids); if (error) throw error; }
    else jset("kk_notifs", jget("kk_notifs", []).map(n => ids.includes(n.id) ? { ...n, read_at: at } : n));
    this.items.forEach(n => { if (ids.includes(n.id)) n.read_at = at; });
    if (repaint) this.paint();
  },
  start() {
    this.stop(); this.seen = null;
    this.refresh();
    this.timer = setInterval(() => this.refresh(), this.cloud() ? 30000 : 5000);
    if (this.cloud()) {
      try { this.ch = sb.channel("notif-" + session.user.id).on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${session.user.id}` }, () => this.refresh()).subscribe(); } catch {}
    }
  },
  stop() { clearInterval(this.timer); this.timer = null; if (this.ch) { try { sb.removeChannel(this.ch); } catch {} this.ch = null; } this.items = []; this.paint(); },
};
function demoNotify(kind, group_id, title, body, peer) {      // 데모 모드: 서버 트리거 대신 로컬에서 알림을 만든다 (채팅은 안 읽은 알림 1개에 묶음)
  const l = jget("kk_notifs", []), ex = (kind === "chat" || kind === "dm") && l.find(n => n.kind === kind && (kind === "dm" ? n.peer === peer : n.group_id === group_id) && !n.read_at);
  if (ex) { ex.count = (ex.count || 1) + 1; ex.body = body; ex.created_at = new Date().toISOString(); }
  else l.push({ id: "n" + Date.now(), kind, group_id, peer: peer || null, title, body, count: 1, created_at: new Date().toISOString(), read_at: null });
  jset("kk_notifs", l);
}
function openNotifTarget(n) {
  Notif.markRead([n.id]).catch(() => {});
  $("#modal-root").innerHTML = "";
  if (n.kind === "dm" && n.peer) { openDm(n.peer); return; }
  if (n.group_id) { groupState.openId = n.group_id; groupState.inTab = n.kind === "chat" ? "chat" : n.kind === "join" ? "people" : "plan"; mateState.sub = "group"; go("mate"); }
  else { groupState.openId = null; mateState.sub = "mine"; go("mate"); }
}
function openNotifCenter() {
  const draw = () => {
    const items = Notif.items, un = Notif.unread();
    $("#nc-body").innerHTML = items.length ? items.map(n => `<div class="card nc ${n.read_at ? "" : "unread"}" data-n="${esc(n.id)}" role="button" tabindex="0">
        <div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(n.title)}</b><span class="muted">${esc(fmtAgo(n.created_at))}</span></div>
        <div class="muted" style="margin-top:4px">${(n.kind === "chat" || n.kind === "dm") && n.count > 1 ? `새 메시지 ${n.count}개 · ` : ""}${esc(n.body)}</div></div>`).join("")
      : `<div class="empty">아직 알림이 없어요.<br>모임 소식과 매칭 신청이 여기에 모여요.</div>`;
    $("#nc-all").disabled = !un;
    $("#nc-body").querySelectorAll("[data-n]").forEach(c => { const go_ = () => { const n = Notif.items.find(x => String(x.id) === c.dataset.n); if (n) openNotifTarget(n); }; c.onclick = go_; c.onkeydown = e => { if (e.key === "Enter") go_(); }; });
  };
  modal(`<div id="nc-list"><div style="display:flex;justify-content:space-between;align-items:center"><h2 style="margin:0">알림</h2><button class="btn ghost small" id="nc-all">모두 읽음</button></div>
    <div id="nc-body" style="margin-top:8px"></div><div class="stack"><button class="btn ghost" id="nc-x">닫기</button></div></div>`, (r, close) => {
    $("#nc-x", r).onclick = close;
    $("#nc-all", r).onclick = async () => { try { await Notif.markRead(Notif.items.filter(n => !n.read_at).map(n => n.id)); draw(); } catch { toast("처리하지 못했어요"); } };
    draw();
  });
  Notif.refresh().then(() => { if ($("#nc-body")) draw(); });
}

/* ---------- 1:1 채팅 · 신고 관리 · 계정 삭제 ---------- */
const DM_REPLIES = ["안녕하세요! 반가워요 :)", "저도 그 취미 좋아해요. 언제 같이 해봐요!", "오 그거 재밌겠다. 자세히 알려주세요!", "이번 주말에 시간 되세요?", "기록 잘 보고 있어요 ✨"];
const DmApi = {
  cloud: () => !!(sb && session),
  me() { return session ? session.user.id : "me"; },
  store() { return jget("kk_dm", {}); },
  async threads() {
    if (this.cloud()) { const { data, error } = await sb.rpc("dm_threads", { p_limit: 50 }); if (error) throw error; return data || []; }
    return Object.entries(this.store()).filter(([, a]) => a.length).map(([peer, a]) => { const l = a[a.length - 1]; return { peer, last_body: l.body, last_at: l.created_at, last_from: l.from_user, unread: a.filter(m => m.to_user === "me" && !m.read_at).length }; })
      .sort((x, y) => y.last_at.localeCompare(x.last_at));
  },
  async messages(peer) {
    if (this.cloud()) {
      const me = this.me(), { data, error } = await sb.from("dm_messages").select("*").in("from_user", [me, peer]).in("to_user", [me, peer]).order("id", { ascending: false }).limit(100);
      if (error) throw error; return (data || []).reverse();
    }
    return (this.store()[peer] || []).slice(-100);
  },
  async send(peer, body) {
    if (this.cloud()) { const { error } = await sb.from("dm_messages").insert({ to_user: peer, body }); if (error) throw error; return; }
    const st = this.store(), a = st[peer] || (st[peer] = []), id = (a.reduce((m, x) => Math.max(m, x.id), 0) || 0) + 1;
    a.push({ id, from_user: "me", to_user: peer, body, created_at: new Date().toISOString(), read_at: null }); jset("kk_dm", st);
    setTimeout(() => {                                   // 데모: 샘플 메이트가 답장
      const s2 = this.store(), b = s2[peer] || (s2[peer] = []), text = DM_REPLIES[Math.floor(Math.random() * DM_REPLIES.length)];
      b.push({ id: b.reduce((m, x) => Math.max(m, x.id), 0) + 1, from_user: peer, to_user: "me", body: text, created_at: new Date().toISOString(), read_at: null }); jset("kk_dm", s2);
      const nick = (mateState.profMap[peer] || MATE_SAMPLES.find(x => x.user_id === peer) || {}).nickname || "메이트";
      demoNotify("dm", null, nick, text.slice(0, 40), peer);
    }, 1800);
  },
  async markRead(peer) {
    const at = new Date().toISOString();
    if (this.cloud()) { const { error } = await sb.from("dm_messages").update({ read_at: at }).eq("from_user", peer).eq("to_user", this.me()).is("read_at", null); if (error) throw error; return; }
    const st = this.store(); (st[peer] || []).forEach(m => { if (m.to_user === "me" && !m.read_at) m.read_at = at; }); jset("kk_dm", st);
  },
  async remove(peer, id) {
    if (this.cloud()) { const { error } = await sb.from("dm_messages").delete().eq("id", id); if (error) throw error; return; }
    const st = this.store(); st[peer] = (st[peer] || []).filter(m => m.id !== id); jset("kk_dm", st);
  },
  subscribe(cb) {
    if (!this.cloud()) { const t = setInterval(cb, 1200); return () => clearInterval(t); }
    let ch = null; try { ch = sb.channel("dm-" + this.me()).on("postgres_changes", { event: "INSERT", schema: "public", table: "dm_messages", filter: `to_user=eq.${this.me()}` }, () => cb()).subscribe(); } catch {}
    const t = setInterval(cb, 6000);                     // Realtime이 꺼져 있어도 6초마다 보강 (읽음 표시 반영 포함)
    return () => { clearInterval(t); try { ch && sb.removeChannel(ch); } catch {} };
  },
};
let dmStop = null;
const stopDm = () => { try { dmStop && dmStop(); } catch {} dmStop = null; };
const dmErr = e => toast(e?.code === "P0451" ? BAN_MSG : e?.code === "P0429" ? "너무 빨라요. 잠시 뒤에 다시 보내 주세요." : e?.code === "42501" ? "지금은 메시지를 보낼 수 없어요. 서로 메이트인 사이에서만 대화할 수 있어요." : "보내지 못했어요. 다시 시도해 주세요.", 3500);
const dmNick = peer => (mateState.profMap[peer] || MATE_SAMPLES.find(x => x.user_id === peer) || {}).nickname || "메이트";
function openDm(peer) { mateState.sub = "dm"; mateState.dmPeer = peer; groupState.openId = null; if (tab !== "mate") go("mate"); else drawMate(); }
async function loadThreads() {                          // 대화 목록 + 상대 프로필
  const S = mateState; let th = [];
  try { th = (await DmApi.threads()).filter(t => !Mod.has(t.peer)); } catch { th = []; }
  const missing = th.map(t => t.peer).filter(id => !S.profMap[id]);
  if (missing.length) { try { remember(await MateApi.profiles(missing)); } catch {} }
  S.threads = th; return th;
}
async function drawDmList() {
  const body = $("#m-body"), S = mateState;
  body.innerHTML = `<div class="skeleton"></div>`;
  const th = await loadThreads(); if (S.sub !== "dm" || S.dmPeer) return;
  const mates = [...new Set(S.links.filter(l => l.kind === "request" && l.status === "accepted").map(l => l.from_user === DmApi.me() || l.from_user === MateApi.myId() ? l.to_user : l.from_user))].filter(id => !Mod.has(id) && !th.some(t => t.peer === id));
  body.innerHTML = (th.length ? th.map(t => `<div class="card nc ${t.unread ? "unread" : ""}" data-dm="${esc(t.peer)}" role="button" tabindex="0"><div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(dmNick(t.peer))}${t.unread ? ` <span class="badge-n">${t.unread}</span>` : ""}</b><span class="muted">${esc(fmtAgo(t.last_at))}</span></div>
      <div class="muted dm-last">${t.last_from === MateApi.myId() || t.last_from === "me" ? "나: " : ""}${esc(t.last_body)}</div></div>`).join("") : `<div class="empty">아직 대화가 없어요.<br>메이트가 되면 여기서 1:1로 이야기할 수 있어요.</div>`)
    + (mates.length ? `<h3>대화 시작하기</h3>${mates.map(id => `<div class="card" data-dm="${esc(id)}" role="button" tabindex="0" style="display:flex;justify-content:space-between;align-items:center"><b>${esc(dmNick(id))}</b><span class="muted">대화하기 ›</span></div>`).join("")}` : "");
  body.querySelectorAll("[data-dm]").forEach(c => { const go_ = () => openDm(c.dataset.dm); c.onclick = go_; c.onkeydown = e => { if (e.key === "Enter") go_(); }; });
}
function dmHTML(msgs, me) {
  return msgs.length ? msgs.map((m, i) => { const mine = m.from_user === me, last = i === msgs.length - 1 || msgs.slice(i + 1).every(x => x.from_user !== me);
    return `<div class="msg ${mine ? "me" : ""}"><div class="bubble">${esc(m.body)}</div><div class="muted nick">${esc(fmtAgo(m.created_at))}${mine && m.read_at && last ? " · 읽음" : ""}${mine ? ` <button class="msg-more" data-dd="${esc(m.id)}" aria-label="내 메시지 삭제">삭제</button>` : ` <button class="msg-more" data-dr="${esc(m.id)}" aria-label="신고·차단">⋯</button>`}</div></div>`; }).join("")
    : `<div class="empty" style="padding:20px 0">첫 인사를 건네 보세요 👋</div>`;
}
async function drawDmRoom() {
  const S = mateState, peer = S.dmPeer, me = DmApi.me(); stopDm();
  const nick = dmNick(peer), isMate = linkState(peer).rel === "mate";
  view.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><button class="btn ghost small" id="dm-back">‹ 대화 목록</button><b>${esc(nick)}</b><button class="btn ghost small" id="dm-more" aria-label="신고·차단">⋯</button></div>
    <div class="chat dm-chat" id="dm-list" style="margin-top:10px"><div class="skeleton"></div></div>
    <div class="row2" style="margin-top:8px"><input type="text" id="dm-in" maxlength="500" placeholder="${isMate ? "메시지 입력" : "메이트가 아니라 보낼 수 없어요"}" autocomplete="off" ${isMate ? "" : "disabled"}><button class="btn small" id="dm-send" ${isMate ? "" : "disabled"}>전송</button></div>
    <div class="muted" style="margin-top:6px">서로 메이트인 사이에서만 대화해요. 불쾌한 메시지는 ⋯ 로 신고·차단할 수 있어요.${DmApi.cloud() ? "" : " (데모: 샘플 메이트가 답장해요)"}</div>`;
  $("#dm-back").onclick = () => { stopDm(); S.dmPeer = null; drawMate(); };
  $("#dm-more").onclick = () => openUserSheet({ type: "profile", id: peer, user: peer, nick });
  let msgs = [];
  const paint = (stick) => { const l = $("#dm-list"); if (!l) return; const near = l.scrollHeight - l.scrollTop - l.clientHeight < 80; l.innerHTML = dmHTML(msgs, me); if (stick || near) l.scrollTop = l.scrollHeight; };
  const refresh = async (stick) => {
    try {
      const m = Mod.vis(await DmApi.messages(peer), "from_user", "dm"); if (S.sub !== "dm" || S.dmPeer !== peer) return;
      const sig = x => x.map(y => y.id + ":" + (y.read_at ? 1 : 0)).join(",");
      if (stick || sig(m) !== sig(msgs)) { msgs = m; paint(stick); }
      if (m.some(x => x.to_user === me && !x.read_at)) { await DmApi.markRead(peer); const ids = Notif.items.filter(n => n.kind === "dm" && n.peer === peer && !n.read_at).map(n => n.id); if (ids.length) Notif.markRead(ids).catch(() => {}); }
    } catch { const l = $("#dm-list"); if (l && !msgs.length) l.innerHTML = `<div class="err">불러오지 못했어요.</div>`; }
  };
  $("#dm-list").onclick = e => {
    const r = e.target.closest("[data-dr]"), d = e.target.closest("[data-dd]");
    if (r) openUserSheet({ type: "dm", id: r.dataset.dr, user: peer, nick });
    if (d) DmApi.remove(peer, isNaN(d.dataset.dd) ? d.dataset.dd : Number(d.dataset.dd)).then(() => refresh(false), () => toast("삭제하지 못했어요"));
  };
  let last = 0;
  const send = async () => {
    const input = $("#dm-in"), v = input.value.trim(); if (!v || Date.now() - last < 600) return;
    if (bannedHit(v)) return toast(BAN_MSG);
    last = Date.now(); input.value = "";
    try { await DmApi.send(peer, v); await refresh(true); } catch (e) { input.value = v; dmErr(e); }
  };
  $("#dm-send").onclick = send;
  $("#dm-in").onkeydown = e => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); send(); } };
  await refresh(true);
  dmStop = DmApi.subscribe(() => refresh(false));
}

/* 신고 관리 (관리자) */
const ADMIN_SAMPLE = [
  { target_type: "group", target_id: "s-g1", target_nick: "도예하는 곰", preview: "무료 강의 모집 — 지금 링크 눌러 신청하세요 http://…", n: 3, reasons: ["spam"], details: ["광고예요", "링크 스팸"], last_at: new Date(Date.now() - 3600e3).toISOString(), status: "open", hidden: true },
  { target_type: "message", target_id: "s-m1", target_nick: "새벽러너", preview: "(욕설이 담긴 메시지 예시)", n: 1, reasons: ["abuse"], details: [], last_at: new Date(Date.now() - 5 * 3600e3).toISOString(), status: "open", hidden: false },
  { target_type: "dm", target_id: "s-d1", target_nick: "쿠키굽는밤", preview: "(받은 1:1 메시지 예시) 연락처 알려주세요", n: 1, reasons: ["privacy", "other"], details: ["개인정보를 계속 물어봐요"], last_at: new Date(Date.now() - 26 * 3600e3).toISOString(), status: "open", hidden: true },
  { target_type: "profile", target_id: "s-p1", target_nick: "수채화산책", preview: "수채화산책 — 소개글 예시", n: 2, reasons: ["other"], details: [], last_at: new Date(Date.now() - 50 * 3600e3).toISOString(), status: "resolved", hidden: true },
];
const REPORT_TYPE_LABEL = { group: "모임", message: "모임 메시지", comment: "모임 의견", profile: "프로필", dm: "1:1 메시지" };
const Admin = {
  is: false, list: [],
  async check() {
    if (!sb || !session) { this.is = true; return true; }                // 체험 모드: 예시 데이터로 화면만 미리 보기
    try { const { data, error } = await sb.rpc("is_admin"); this.is = !error && data === true; } catch { this.is = false; }
    return this.is;
  },
  demo: () => !(sb && session),
  async load(status) {
    if (this.demo()) { const d = jget("kk_admin_demo", ADMIN_SAMPLE); return d.filter(x => (status === "open") === (x.status === "open")); }
    const { data, error } = await sb.rpc("admin_reports", { p_status: status, p_limit: 100 }); if (error) throw error; return data || [];
  },
  async act(r, action) {
    if (this.demo()) {
      const d = jget("kk_admin_demo", ADMIN_SAMPLE), x = d.find(y => y.target_type === r.target_type && y.target_id === r.target_id); if (!x) return;
      if (action !== "dismiss" && action !== "restore") x.hidden = true; if (action === "restore") x.hidden = false;
      x.status = action === "hide" || action === "hide_user" ? "resolved" : "dismissed"; jset("kk_admin_demo", d); return;
    }
    const { error } = await sb.rpc("admin_resolve", { p_type: r.target_type, p_id: r.target_id, p_action: action }); if (error) throw error;
  },
};
function openAdminReports() {
  let status = "open";
  const reasonL = Object.fromEntries(REPORT_REASONS);
  const draw = async (host) => {
    host.innerHTML = `<div class="skeleton"></div>`;
    let rows = []; try { rows = await Admin.load(status); } catch (e) { host.innerHTML = `<div class="err">${e?.code === "42501" ? "관리자 권한이 없어요." : "불러오지 못했어요."}</div>`; return; }
    host.innerHTML = rows.length ? rows.map((r, i) => `<div class="card rp" data-i="${i}">
      <div style="display:flex;justify-content:space-between;gap:8px"><b>${esc(REPORT_TYPE_LABEL[r.target_type] || r.target_type)} · ${esc(r.target_nick)}</b><span class="muted">${esc(fmtAgo(r.last_at))}</span></div>
      <div class="rp-prev">${esc(r.preview)}</div>
      <div class="chips"><span class="chip tiny">신고 ${Number(r.n)}명</span>${(r.reasons || []).map(k => `<span class="chip tiny">${esc(reasonL[k] || k)}</span>`).join("")}<span class="chip tiny ${r.hidden ? "sel" : ""}">${r.hidden ? "가려짐" : "보이는 중"}</span></div>
      ${(r.details || []).length ? `<div class="muted" style="margin-top:6px">“${(r.details || []).map(esc).join("” “")}”</div>` : ""}
      ${status === "open" ? `<div class="row2" style="flex-wrap:wrap;margin-top:8px">${r.hidden ? `<button class="btn small" data-a="restore">복구(문제 없음)</button>` : `<button class="btn small" data-a="hide">가리기</button><button class="btn ghost small" data-a="dismiss">문제 없음</button>`}<button class="btn ghost small" data-a="hide_user" style="color:var(--warn)">작성자까지 가리기</button></div>`
        : `<div class="muted" style="margin-top:6px">${r.status === "resolved" ? "처리함 (가림)" : "문제 없음으로 닫음"}</div>${r.hidden ? `<div class="row2" style="margin-top:8px"><button class="btn ghost small" data-a="restore">복구</button></div>` : ""}`}</div>`).join("")
      : `<div class="empty">${status === "open" ? "처리할 신고가 없어요 🎉" : "처리한 신고가 아직 없어요."}</div>`;
    host.querySelectorAll("[data-a]").forEach(b => b.onclick = async () => {
      const r = rows[Number(b.closest("[data-i]").dataset.i)], a = b.dataset.a;
      const go_ = async () => { b.disabled = true; try { await Admin.act(r, a); toast(a === "restore" ? "복구했어요" : a === "dismiss" ? "문제 없음으로 닫았어요" : "가렸어요"); draw(host); } catch { b.disabled = false; toast("처리하지 못했어요. 관리자 권한을 확인해 주세요."); } };
      if (a === "hide_user") modal(`<h2>작성자까지 가릴까요?</h2><p class="muted">${esc(r.target_nick)} 님의 프로필과 만든 모임이 모두에게 보이지 않게 돼요. 이 신고 건은 ‘처리함’으로 닫혀요.</p><div class="stack"><button class="btn" id="hu-y" style="background:var(--warn)">가리기</button><button class="btn ghost" id="hu-n">취소</button></div>`, (m, close) => { $("#hu-n", m).onclick = () => { close(); openAdminReports(); }; $("#hu-y", m).onclick = async () => { close(); await go_(); openAdminReports(); }; });
      else go_();
    });
  };
  modal(`<div style="display:flex;justify-content:space-between;align-items:center"><h2 style="margin:0">신고 관리</h2><span class="chip tiny">관리자</span></div>
    ${Admin.demo() ? `<div class="tip">체험 모드의 예시 데이터예요. 실제 서비스에서는 관리자로 지정된 계정에게만 보여요.</div>` : ""}
    <div class="chips"><span class="chip sel" data-st="open">처리 대기</span><span class="chip" data-st="done">처리 완료</span></div>
    <div id="ar-body" class="ar-body"></div><div class="stack"><button class="btn ghost" id="ar-x">닫기</button></div>`, (r, close) => {
    $("#ar-x", r).onclick = close;
    r.querySelectorAll("[data-st]").forEach(c => c.onclick = () => { status = c.dataset.st; r.querySelectorAll("[data-st]").forEach(x => x.classList.toggle("sel", x === c)); draw($("#ar-body", r)); });
    draw($("#ar-body", r));
  });
}

/* 계정 삭제 */
async function wipePhotos() {                           // 내 사진 폴더(<내 id>/…)를 Storage에서 지운다
  const uid = session.user.id;
  for (let i = 0; i < 20; i++) {
    const { data, error } = await sb.storage.from(BUCKET).list(uid, { limit: 1000 }); if (error) throw error;
    if (!data || !data.length) return;
    const { error: e2 } = await sb.storage.from(BUCKET).remove(data.map(f => uid + "/" + f.name)); if (e2) throw e2;
  }
}
function openDeleteAccount() {
  modal(`<h2>계정을 삭제할까요?</h2>
    <p class="muted">삭제하면 아래 내용이 <b>즉시, 영구적으로</b> 지워지고 되돌릴 수 없어요.</p>
    <ul class="del-list"><li>내 기록과 사진, 프로필</li><li>메이트 신청·관심, 1:1 대화</li><li>내가 만든 모임(참여자의 대화·일정 포함)과 모임에서 쓴 글</li><li>알림, 차단 목록, 신고 내역</li></ul>
    <label for="da-t">확인을 위해 <b>삭제</b> 라고 입력해 주세요</label><input type="text" id="da-t" autocomplete="off" placeholder="삭제">
    <div id="da-msg" class="inline-warn"></div>
    <div class="stack"><button class="btn" id="da-yes" style="background:var(--warn)" disabled>계정 영구 삭제</button><button class="btn ghost" id="da-no">취소</button></div>`, (r, close) => {
    const yes = $("#da-yes", r); $("#da-no", r).onclick = close;
    $("#da-t", r).oninput = e => { yes.disabled = e.target.value.trim() !== "삭제"; };
    yes.onclick = async () => {
      yes.disabled = true; $("#da-no", r).disabled = true; $("#da-msg", r).textContent = "삭제하는 중이에요…";
      try {
        await wipePhotos();
        const { error } = await sb.rpc("delete_my_account"); if (error) throw error;
        close(); await signOut(); toast("계정을 삭제했어요. 그동안 고마웠어요.", 4000);
      } catch { yes.disabled = false; $("#da-no", r).disabled = false; $("#da-msg", r).textContent = "삭제하지 못했어요. 네트워크를 확인하고 다시 시도해 주세요. (supabase.sql을 최신으로 다시 실행했는지도 확인해 주세요)"; }
    };
  });
}

/* ---------- multi-tab conflict ---------- */
window.addEventListener("storage", e => {
  if (e.key !== K.DRAFT || !e.newValue || tab !== "record") return;
  const other = JSON.parse(e.newValue);
  if (other.tabId === TAB_ID || !hasContent() || other.updatedAt <= draft.updatedAt) return;
  if (other.keywords === draft.keywords && other.memo === draft.memo && other.preview?.journal === draft.preview?.journal) return;
  pushHistory(draft);                                  // 기존 텍스트 히스토리 보존
  modal(`<h2>다른 탭에서 더 최근에 수정했어요</h2>
    <div class="card"><b>이 탭</b><div class="muted">${esc(draft.keywords)} / ${esc(draft.memo).slice(0, 40)}</div></div>
    <div class="card"><b>최신 수정본</b><div class="muted">${esc(other.keywords)} / ${esc(other.memo || "").slice(0, 40)}</div></div>
    <div class="stack"><button class="btn" id="c-new">최신 수정본 사용</button><button class="btn ghost" id="c-old">이 탭 내용 유지</button></div>`, (r, close) => {
    $("#c-new", r).onclick = () => { draft = { ...newDraft(), ...other, status: "idle", saving: false }; delete draft.tabId; close(); renderRecord(); };
    $("#c-old", r).onclick = () => { backup(); close(); };
  });
});
window.addEventListener("beforeunload", e => { if (tab === "record" && hasContent() && draft.status !== "saved") { backup(); e.preventDefault(); e.returnValue = ""; } });
window.addEventListener("online", () => { if (draft.status === "error") toast("네트워크가 다시 연결됐어요"); });

/* ---------- 마이페이지: 프로필 · 내 기록 피드 · 리포트 요약 · 설정 ---------- */
const Profile = {
  remote: "",
  name: () => localStorage.getItem("kk_name") || "",
  bio: () => localStorage.getItem("kk_bio") || "",
  avatar: () => localStorage.getItem("kk_avatar") || Profile.remote || "",
  async hydrate() {                                    // 다른 기기에서 정한 프로필을 가져옴 (이 기기에 값이 없을 때만)
    if (!sb || !session) return; const m = session.user.user_metadata || {};
    if (m.onboarded || m.nickname) localStorage.setItem("kk_onboarded", "1");
    if (Array.isArray(m.favcats) && !localStorage.getItem("kk_favcats")) jset("kk_favcats", m.favcats.filter(c => c in CAT_ICON));
    if (Array.isArray(m.interests) && !localStorage.getItem("kk_interests")) jset("kk_interests", m.interests.filter(n => typeof n === "string").slice(0, 60));
    if (m.nickname && !localStorage.getItem("kk_name")) localStorage.setItem("kk_name", m.nickname);
    if (m.bio && !localStorage.getItem("kk_bio")) localStorage.setItem("kk_bio", m.bio);
    if (m.avatar && !localStorage.getItem("kk_avatar")) {
      try { const { data } = await sb.storage.from(BUCKET).createSignedUrl(session.user.id + "/avatar.jpg", 21600); if (data?.signedUrl) Profile.remote = data.signedUrl; } catch {}
    }
  },
  async save({ name, bio, avatar, orig }) {                  // avatar: undefined=그대로, null=삭제, "data:…"=새 사진
    localStorage.setItem("kk_name", name); localStorage.setItem("kk_bio", bio);
    if (avatar === null) { localStorage.removeItem("kk_avatar"); localStorage.removeItem("kk_avatar_orig"); Profile.remote = ""; }
    else if (avatar) { try { localStorage.setItem("kk_avatar", avatar); if (orig) localStorage.setItem("kk_avatar_orig", orig); } catch {} Profile.remote = ""; }
    if (!sb || !session) return;
    let hasAv = !!(session.user.user_metadata || {}).avatar;
    try {
      if (avatar) { const blob = await (await fetch(avatar)).blob(); const { error } = await sb.storage.from(BUCKET).upload(session.user.id + "/avatar.jpg", blob, { upsert: true, contentType: "image/jpeg" }); if (error) throw error; hasAv = true; }
      else if (avatar === null && hasAv) { await sb.storage.from(BUCKET).remove([session.user.id + "/avatar.jpg"]); hasAv = false; }
      const { data, error } = await sb.auth.updateUser({ data: { nickname: name, bio, avatar: hasAv } }); if (error) throw error;
      if (data?.user) session = { ...session, user: data.user };
    } catch { throw { code: "sync" }; }
  },
};
function avatarHTML(cls = "") {
  const src = Profile.avatar(), ini = (Profile.name() || "낙").trim().slice(0, 1);
  return `<span class="avatar ${cls}">${src ? `<img src="${src}" alt="프로필 사진">` : `<b>${esc(ini)}</b>`}</span>`;
}
function paintAvatarBtn() {}
function avatarFromFile(file) {                        // 정사각형으로 가운데를 잘라 512px
  return new Promise((res, rej) => {
    const img = new Image(), fr = new FileReader(); fr.onerror = rej;
    fr.onload = () => { img.onload = () => { const side = Math.min(img.width, img.height), c = document.createElement("canvas"); c.width = c.height = 512;
      const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 512, 512); res(c.toDataURL("image/jpeg", 0.92)); }; img.onerror = rej; img.src = fr.result; };
    fr.readAsDataURL(file);
  });
}
const pad2 = n => String(n).padStart(2, "0"), ymd = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
function streakDays(recs) {                            // 오늘(없으면 어제)부터 거꾸로 이어진 기록일 수
  const set = new Set(recs.map(r => r.date)); const d = new Date(); if (!set.has(ymd(d))) d.setDate(d.getDate() - 1);
  let n = 0; while (set.has(ymd(d))) { n++; d.setDate(d.getDate() - 1); } return n;
}
const myState = { seg: "feed", range: "month", off: 0, shown: 30 };
function renderMyPage() {
  const recs = Store.cache, hobbies = new Set(recs.map(r => r.category)).size, name = Profile.name() || "낙낙이", bio = Profile.bio();
  view.innerHTML = `<div class="two my2"><div class="col side"><div class="my-head">${avatarHTML("big")}
      <div class="my-stats"><div><b>${recs.length}</b><span>기록</span></div><div><b>${hobbies}</b><span>취미 분야</span></div><div><b>${streakDays(recs)}</b><span>연속 기록일</span></div></div></div>
    <div class="my-name"><b>${esc(name)}</b>${bio ? `<p>${esc(bio)}</p>` : `<p class="muted">소개를 적어 보세요</p>`}</div>
    <div class="row2"><button class="btn ghost small" id="my-edit">프로필 편집</button><button class="btn ghost small" id="my-new">+ 오늘의 기록</button></div>
    <button class="btn taste" id="my-taste">취향 결산 리포트 보기</button>
    </div><div class="col main2"><div class="seg" role="tablist"><button class="${myState.seg === "feed" ? "on" : ""}" data-seg="feed" role="tab">내 기록</button><button class="${myState.seg === "set" ? "on" : ""}" data-seg="set" role="tab">설정</button></div>
    <div id="my-body"></div></div></div>`;
  $("#my-edit").onclick = openProfileEdit; $("#my-new").onclick = () => go("record"); $("#my-taste").onclick = openYearReport;
  view.querySelectorAll("[data-seg]").forEach(b => b.onclick = () => { myState.seg = b.dataset.seg; renderMyPage(); });
  myState.seg === "feed" ? drawMyFeed() : drawMySettings();
}
function drawMyFeed() {
  const body = $("#my-body"), A = archiveState;
  if (!Store.cache.length) { body.innerHTML = `<div class="empty">아직 기록이 없어요.<br>첫 번째 조각을 꽂아보세요.<div style="height:12px"></div><button class="btn small" id="my-first">첫 기록 남기기</button></div>`; $("#my-first").onclick = () => go("record"); return; }
  const cats = ["전체", ...new Set(Store.cache.map(r => r.category))];
  body.innerHTML = `<input type="text" id="q" placeholder="#태그 또는 키워드 검색" value="${esc(A.q)}" aria-label="기록 검색">
    <div class="chips">${cats.map(c => `<span class="chip ${c === A.cat ? "sel" : ""}" data-c="${esc(c)}" role="button" tabindex="0">${esc(c)}</span>`).join("")}<span class="chip" id="sort" role="button" tabindex="0">${A.sort === "desc" ? "최신순 ↓" : "오래된순 ↑"}</span></div>
    <div id="my-grid"></div>`;
  $("#q").oninput = e => { A.q = e.target.value; myState.shown = 30; drawMyGrid(); };
  body.querySelectorAll("[data-c]").forEach(c => c.onclick = () => { A.cat = c.dataset.c; myState.shown = 30; drawMyFeed(); });
  $("#sort").onclick = () => { A.sort = A.sort === "desc" ? "asc" : "desc"; drawMyFeed(); };
  body.querySelectorAll(".chip[role=button]").forEach(c => c.onkeydown = e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); c.click(); } });
  drawMyGrid();
}
function drawMyGrid() {                                // 검색 입력 중에는 격자만 다시 그려 입력창 포커스를 유지
  const A = archiveState, q = A.q.trim().replace(/^#/, "").toLowerCase(), box = $("#my-grid"); if (!box) return;
  const list = Store.cache.filter(r => (A.cat === "전체" || r.category === A.cat) &&
    (!q || (r.tags || []).some(t => t.toLowerCase().includes(q)) || r.keywords?.toLowerCase().includes(q) || r.journal?.toLowerCase().includes(q)));
  list.sort((a, b) => A.sort === "desc" ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date));
  const filtered = q || A.cat !== "전체", shown = list.slice(0, myState.shown);
  const tile = r => { const h = hsh(r.category || "") % PALETTE_TILE.length;
    return `<button class="tile" data-id="${esc(r.client_record_id)}" aria-label="${esc(r.date)} ${esc(r.category || "")} 기록 보기" style="${r.photo ? "" : `background:${PALETTE_TILE[h]}`}">${r.photo ? `<img src="${r.photo}" alt="" loading="lazy">` : `<span class="t-cat">${esc(r.category || "기타")}</span><span class="t-j">${esc((r.journal || "").slice(0, 36))}</span>`}<span class="t-d">${esc(r.date.slice(5).replace("-", "."))}</span></button>`; };
  box.innerHTML = `<h3 class="grid-h">${filtered ? "검색 결과" : "기록"} ${list.length}</h3>` + (list.length ? `<div class="grid3">${shown.map(tile).join("")}</div>${list.length > shown.length ? `<button class="btn ghost" id="my-more" style="margin-top:12px">더 보기</button>` : ""}` : `<div class="empty">조건에 맞는 기록이 없어요.</div>`);
  box.querySelectorAll(".tile").forEach(t => t.onclick = () => openDetail(t.dataset.id));
  const mo = $("#my-more"); if (mo) mo.onclick = () => { myState.shown += 30; drawMyGrid(); };
}
const PALETTE_TILE = ["#f3e0c8", "#ead2b5", "#f0dccb", "#e8d9bf", "#f1e3cf", "#e6cdb0"];
/* ---------- 취향 결산 리포트 ---------- */
const reportState = { year: new Date().getFullYear() };
const hobbyOf = r => { if (r.hobby) return r.hobby; const h = matchHobbies(r.keywords || "", 1)[0]; return h ? h.name : (r.subcategory || r.category || "기타"); };
function buildReport(recs, year) {
  const ys = String(year), rs = recs.filter(r => r.date.startsWith(ys)), H = new Map();
  rs.forEach(r => {
    const k = hobbyOf(r), o = H.get(k) || { name: k, n: 0, min: 0, cost: 0, withN: 0, first: r.date, last: r.date, len: 0 };
    o.n++; o.min += +r.minutes || 0; o.cost += +r.cost || 0; if ((r.companions || []).length) o.withN++; o.len += (r.memo || "").length + (r.journal || "").length;
    if (r.date < o.first) o.first = r.date; if (r.date > o.last) o.last = r.date; H.set(k, o);
  });
  const list = [...H.values()], days = new Set(rs.map(r => r.date)), comp = {};
  rs.forEach(r => (r.companions || []).forEach(c => comp[c] = (comp[c] || 0) + 1));
  const before = new Set(recs.filter(r => r.date < ys + "-01-01").map(hobbyOf));
  const span = o => Math.round((new Date(o.last) - new Date(o.first)) / 864e5) + 1;
  const top = (arr, key, text) => arr.filter(o => key(o) > 0).sort((x, y) => key(y) - key(x)).slice(0, 3).map(o => ({ name: o.name, val: key(o), text: text(o) }));
  const monthly = Array.from({ length: 12 }, (_, m) => ({ label: m + 1, value: rs.filter(r => +r.date.slice(5, 7) === m + 1).length, cur: false }));
  return {
    total: rs.length, active: days.size, hobbies: list.length, monthly,
    cards: [
      { q: `${year}년 가장 많이 한 취미는?`, rows: top(list, o => o.n, o => `${o.n}번`) },
      { q: "가장 많은 시간을 투자한 취미는?", rows: top(list, o => o.min, o => fmtMin(o.min)), hint: "기록할 때 시간을 적으면 보여요" },
      { q: "가장 많은 금액을 쓴 취미는?", rows: top(list, o => o.cost, o => fmtWon(o.cost)), hint: "기록할 때 금액을 적으면 보여요" },
      { q: "함께 즐긴 취미는?", rows: top(list, o => o.withN, o => `함께한 기록 ${o.withN}번`), extra: Object.entries(comp).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], "ko"))[0], hint: "기록할 때 함께한 사람을 적으면 보여요" },
      { q: "가장 오래 이어간 취미는?", rows: top(list.filter(o => o.n >= 2), span, o => `${span(o)}일 동안 · ${o.n}번`) },
      { q: "기록을 가장 길게 남긴 취미는?", rows: top(list, o => o.len, o => `${Math.round(o.len / o.n)}자씩 평균`) },
      { q: "올해 새로 시작한 취미는?", rows: before.size ? list.filter(o => !before.has(o.name)).sort((x, y) => x.first < y.first ? -1 : 1).slice(0, 3).map(o => ({ name: o.name, val: 1, text: `${o.first.slice(5).replace("-", "월 ")}일 첫 기록` })) : [] },
    ],
  };
}
function openYearReport() {
  const years = [...new Set([new Date().getFullYear(), ...Store.cache.map(r => +r.date.slice(0, 4))])].sort((a, b) => b - a);
  if (!years.includes(reportState.year)) reportState.year = years[0];
  const draw = r => {
    const y = reportState.year, R = buildReport(Store.cache, y), i = years.indexOf(y), box = $("#rp-body", r);
    const cards = R.cards.filter(c => c.rows.length), miss = R.cards.filter(c => !c.rows.length && c.hint);
    box.innerHTML = R.total ? `<div class="rp-sum"><div><b>${R.total}</b><span>기록</span></div><div><b>${R.active}</b><span>활동한 날</span></div><div><b>${R.hobbies}</b><span>즐긴 취미</span></div></div>
      <div class="card"><b>월별 기록</b>${barChart(R.monthly)}</div>
      ${cards.map(c => `<div class="card rc"><div class="rq">${esc(c.q)}</div><div class="ra">${esc(c.rows[0].name)}</div><div class="rd">${esc(c.rows[0].text)}</div>
        ${c.extra ? `<div class="rd">가장 자주 함께한 사람 · ${esc(c.extra[0])} (${c.extra[1]}번)</div>` : ""}
        ${c.rows.length > 1 ? `<div class="rks">${c.rows.map((x, n) => `<div class="rk"><span>${n + 1}</span><em>${esc(x.name)}</em><i style="width:${Math.max(8, x.val / c.rows[0].val * 100)}%"></i><small>${esc(x.text)}</small></div>`).join("")}</div>` : ""}</div>`).join("")}
      ${miss.length ? `<p class="muted rp-hint">${miss.map(c => c.hint).join(" · ")}. 입력하면 더 많은 결산이 채워져요.</p>` : ""}`
      : `<div class="empty">${y}년 기록이 아직 없어요.<br>기록이 쌓이면 취향 결산이 만들어져요.</div>`;
    $("#rp-year", r).textContent = `${y}년`; $("#rp-prev", r).disabled = i >= years.length - 1; $("#rp-next", r).disabled = i <= 0;
  };
  modal(`<div class="rp-head"><h2>취향 결산 리포트</h2><div class="rp-yr"><button class="icon-btn sm" id="rp-prev" aria-label="이전 해">‹</button><b id="rp-year"></b><button class="icon-btn sm" id="rp-next" aria-label="다음 해">›</button></div></div>
    <p class="muted">내 기록으로 한 해의 취미를 돌아봐요</p><div id="rp-body"></div><div class="stack"><button class="btn ghost" id="rp-close">닫기</button></div>`, (r, close) => {
    draw(r); $("#rp-close", r).onclick = close;
    $("#rp-prev", r).onclick = () => { reportState.year = years[years.indexOf(reportState.year) + 1] ?? reportState.year; draw(r); };
    $("#rp-next", r).onclick = () => { reportState.year = years[years.indexOf(reportState.year) - 1] ?? reportState.year; draw(r); };
  });
}
/* ---------- 설정 (이동 없이 그 자리에서 변경) ---------- */
const switchHTML = (id, on, label) => `<button type="button" role="switch" id="${id}" class="switch ${on ? "on" : ""}" aria-checked="${on}" aria-label="${esc(label)}"><i></i></button>`;
async function drawMateSetting(host) {
  host.innerHTML = `<b>메이트 프로필 · 공개 설정</b><div class="muted">불러오는 중…</div>`;
  let me; try { me = await MateApi.getMe(); mateState.me = me; } catch { host.innerHTML = `<b>메이트 프로필 · 공개 설정</b><div class="muted">불러오지 못했어요. 잠시 후 다시 시도해 주세요.</div>`; return; }
  const on = !!(me && me.is_public);
  host.innerHTML = `<div class="set-row"><div><b>메이트 프로필 공개</b><div class="muted" id="st-pub-t">${me ? (on ? "공개 중이에요. 취향이 비슷한 사람에게 보여요" : "비공개예요. 다른 사람에게 보이지 않아요") : "아직 프로필이 없어요. 켜면 만들어져요"}</div></div>${switchHTML("st-pub", on, "메이트 프로필 공개")}</div>
    <div class="muted" style="font-size:15px;margin-top:8px">공개되는 정보: 닉네임, 소개, 카테고리 비율, 자주 쓰는 태그, 기록 수 (기록 원문·사진·날짜는 공개되지 않아요)</div>
    ${me ? `<div style="height:10px"></div><button class="btn ghost small" id="st-mate-edit">닉네임·소개 편집</button>` : ""}`;
  const save = async (p, msg) => { const sw = $("#st-pub"); sw.disabled = true; try { mateState.me = await MateApi.saveMe(p); toast(msg); } catch (e) { toast(modErr(e) || "저장하지 못했어요"); } drawMateSetting(host); };
  $("#st-pub").onclick = () => {
    if (me) return save({ nickname: me.nickname, bio: me.bio, is_public: !on }, on ? "프로필을 비공개로 바꿨어요" : "프로필을 공개했어요");
    modal(`<h2>메이트 프로필을 공개할까요?</h2><p class="muted">닉네임 “${esc(Profile.name() || "낙낙이")}”, 소개, 카테고리 비율, 자주 쓰는 태그(상위 15개), 기록 수가 다른 낙낙 사용자에게 보여요. 기록 원문·사진·날짜는 공개되지 않아요. 언제든 끌 수 있어요.</p>
      <div class="stack"><button class="btn" id="pb-yes">공개하기</button><button class="btn ghost" id="pb-no">취소</button></div>`, (r, close) => {
      $("#pb-no", r).onclick = close; $("#pb-yes", r).onclick = () => { close(); save({ nickname: Profile.name() || "낙낙이", bio: Profile.bio(), is_public: true }, "프로필을 공개했어요"); };
    });
  };
  const ed = $("#st-mate-edit"); if (ed) ed.onclick = () => openProfileForm(() => drawMateSetting(host));
}
function drawInterestSetting(host) {
  const list = Interests.get();
  host.innerHTML = `<b>관심 취미</b><div class="muted">${list.length ? "고른 취미가 추천과 메이트 찾기에 쓰여요" : "아직 고른 관심 취미가 없어요"}</div>
    ${list.length ? `<div class="chips" style="margin-top:8px">${list.map(n => `<span class="chip sel">${esc(n)}</span>`).join("")}</div>` : ""}
    <div style="height:10px"></div><button class="btn ghost small" id="st-int-edit">관심 취미 수정</button>`;
  $("#st-int-edit").onclick = () => {
    const s = { picks: new Set(list), none: false, tab: "", q: "" };
    modal(`<h2>관심 취미 수정</h2>${pickerHTML()}<div class="stack"><button class="btn" id="in-save">저장</button><button class="btn ghost" id="in-cancel">취소</button></div>`, (r, close) => {
      bindPicker(s, () => { $("#in-save", r).textContent = s.picks.size ? `저장 · ${s.picks.size}개 선택` : "저장"; });
      $("#in-cancel", r).onclick = close; $("#in-save", r).onclick = () => { saveInterests(s); close(); toast("관심 취미를 저장했어요"); drawInterestSetting(host); };
    });
  };
}
function drawHobbyDictSetting(host) {
  host.innerHTML = `<b>내 취미 사전 관리</b><div class="muted">사전 ${HB_BASE.length}개 + 내가 등록한 ${Hobby.custom.length}개</div>
    ${Hobby.custom.length ? `<div class="chips" style="margin-top:8px">${Hobby.custom.map(h => `<span class="chip sel">${esc(h.name)}<span class="tag-x" role="button" tabindex="0" aria-label="${esc(h.name)} 삭제" data-hb-del="${esc(h.name)}">✕</span></span>`).join("")}</div>` : `<div class="muted" style="margin-top:6px">직접 등록한 취미가 없어요</div>`}
    <div style="height:10px"></div><button class="btn ghost small" id="st-hb-reg">+ 새 취미 등록</button>`;
  $("#st-hb-reg").onclick = () => openHobbyForm("", () => drawHobbyDictSetting(host));
  host.querySelectorAll("[data-hb-del]").forEach(b => b.onclick = async () => { try { await Hobby.remove(b.dataset.hbDel); toast("삭제했어요"); drawHobbyDictSetting(host); } catch { toast("삭제하지 못했어요"); } });
}
function drawMySettings() {
  const body = $("#my-body"), cloud = !!(sb && session), tone = getTone();
  body.innerHTML = `<div class="card"><b>계정</b><div class="muted">${cloud ? esc(session.user.email || "") + " 계정으로 클라우드에 저장 중" : "체험 모드예요. 이 기기에만 저장돼요 (config.js에서 Supabase 연결 가능)"}</div>
      <div style="height:10px"></div><button class="btn ghost small" id="st-logout">${cloud ? "로그아웃" : "체험 모드 종료"}</button></div>
    <div class="card" id="st-mate-card"></div>
    <div class="card" id="st-int-card"></div>
    <div class="card" id="st-hb-card"></div>
    <div class="card"><b>일기 말투</b><div class="muted">AI·내장 분석이 일기를 쓸 때 기본으로 쓰는 말투예요</div>
      <div class="chips" id="st-tone">${Object.entries(TONES).map(([k, v]) => `<span class="chip ${k === tone ? "sel" : ""}" data-tone="${k}">${v}</span>`).join("")}</div><div id="st-tone-ex">${toneExHTML(tone)}</div></div>
    <div class="card"><b>취향 결산 리포트</b><div class="muted">한 해의 취미를 한눈에 돌아봐요</div>
      <div style="height:10px"></div><button class="btn ghost small" id="st-report">취향 결산 리포트 보기</button></div>
    <div class="card"><b>바로가기</b><div class="list">
      <button class="li" id="st-notif">알림 센터<i>›</i></button>
      <button class="li" id="st-block">차단 목록<i>›</i></button>
      <button class="li" id="st-admin" hidden>신고 관리<i>›</i></button></div></div>
    ${cloud ? `<div class="card"><b>계정 삭제</b><div class="muted">기록·사진·프로필·메이트·대화·모임을 모두 지우고 탈퇴해요. 되돌릴 수 없어요.</div><div style="height:10px"></div><button class="btn ghost small" id="st-del" style="color:var(--warn)">계정 삭제</button></div>` : ""}
    ${cloud ? "" : `<div class="card"><b>내 데이터</b><div class="muted">이 기기에만 저장된 기록을 지울 수 있어요.</div><div style="height:10px"></div><button class="btn ghost small" id="st-wipe" style="color:var(--warn)">이 기기의 기록 모두 삭제</button></div>`}
    <p class="muted" style="text-align:center">KNOCKKNOCK · 온글잎 박다현체</p>`;
  $("#st-logout").onclick = () => signOut();
  drawMateSetting($("#st-mate-card")); drawInterestSetting($("#st-int-card")); drawHobbyDictSetting($("#st-hb-card"));
  body.querySelectorAll("#st-tone [data-tone]").forEach(c => c.onclick = () => { localStorage.setItem("kk_tone", c.dataset.tone); $("#st-tone-ex").innerHTML = toneExHTML(c.dataset.tone); body.querySelectorAll("#st-tone .chip").forEach(x => x.classList.toggle("sel", x === c)); toast("말투를 바꿨어요"); });
  $("#st-report").onclick = openYearReport; $("#st-notif").onclick = openNotifCenter; $("#st-block").onclick = openBlockList;
  $("#st-admin").onclick = openAdminReports; Admin.check().then(ok => { const b = $("#st-admin"); if (b) b.hidden = !ok; });
  const dl = $("#st-del"); if (dl) dl.onclick = openDeleteAccount;
  const w = $("#st-wipe"); if (w) w.onclick = () => modal(`<h2>모든 기록을 삭제할까요?</h2><p class="muted">이 기기에 저장된 기록·초안·프로필이 모두 지워지고 되돌릴 수 없어요.</p>
    <div class="stack"><button class="btn" id="wp-yes" style="background:var(--warn)">삭제</button><button class="btn ghost" id="wp-no">취소</button></div>`, (r, close) => {
    $("#wp-no", r).onclick = close;
    $("#wp-yes", r).onclick = () => { ["kk_records", "kk_favcats", "kk_interests", "kk_avatar_orig", "kk_draft", "kk_draft_history", "kk_name", "kk_bio", "kk_avatar", "kk_mate_profile", "kk_mate_links", "kk_groups_db", "kk_blocks", "kk_reports", "kk_notifs", "kk_recprefs", "kk_dm", "kk_admin_demo", "kk_hobbies", "kk_tone"].forEach(k => localStorage.removeItem(k));
      Store.cache = []; Hobby.custom = []; draft = newDraft(); Mod.blocks = new Map(); close(); toast("삭제했어요"); render(); };
  });
}
/* ---------- 사진 위치·크기 조절 ---------- */
function openCropper(src) {                            // -> 512px 정사각 JPEG dataURL 또는 null(취소)
  return new Promise(res => {
    const S = 260, ov = document.createElement("div"); ov.className = "crop-ov"; ov.setAttribute("role", "dialog"); ov.setAttribute("aria-label", "사진 위치·크기 조절");
    ov.innerHTML = `<div class="crop-box"><h3>사진 위치·크기 조절</h3><p class="muted">끌어서 위치를, 슬라이더로 크기를 맞춰 보세요</p>
      <div class="crop-stage" id="cs" tabindex="0" aria-label="사진 위치 (방향키로 이동)"><img id="ci" alt="" draggable="false"><div class="crop-mask"></div></div>
      <input type="range" id="cz" min="100" max="400" value="100" aria-label="사진 크기">
      <div class="stack"><button class="btn" id="c-ok">적용</button><button class="btn ghost" id="c-no">취소</button></div></div>`;
    document.body.appendChild(ov);
    const img = $("#ci", ov), st = $("#cs", ov), z = $("#cz", ov); let w = 0, h = 0, ox = 0, oy = 0, base = 1;
    const sc = () => base * z.value / 100;
    const clamp = () => { const mx = Math.max(0, (w * sc() - S) / 2), my = Math.max(0, (h * sc() - S) / 2); ox = Math.min(mx, Math.max(-mx, ox)); oy = Math.min(my, Math.max(-my, oy)); };
    const paint = () => { clamp(); const s = sc(); img.style.width = w * s + "px"; img.style.height = h * s + "px"; img.style.left = S / 2 - w * s / 2 + ox + "px"; img.style.top = S / 2 - h * s / 2 + oy + "px"; };
    const done = v => { ov.remove(); res(v); };
    img.onload = () => { w = img.naturalWidth; h = img.naturalHeight; base = Math.max(S / w, S / h); paint(); };
    img.onerror = () => done(null); img.src = src;
    let drag = null;
    st.onpointerdown = e => { drag = { x: e.clientX, y: e.clientY, ox, oy }; st.setPointerCapture(e.pointerId); };
    st.onpointermove = e => { if (!drag) return; ox = drag.ox + e.clientX - drag.x; oy = drag.oy + e.clientY - drag.y; paint(); };
    st.onpointerup = st.onpointercancel = () => { drag = null; };
    st.onwheel = e => { e.preventDefault(); z.value = Math.min(400, Math.max(100, +z.value - Math.sign(e.deltaY) * 10)); paint(); };
    st.onkeydown = e => { const d = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }[e.key]; if (d) { e.preventDefault(); ox += d[0]; oy += d[1]; paint(); } };
    z.oninput = paint;
    $("#c-no", ov).onclick = () => done(null);
    $("#c-ok", ov).onclick = () => {
      const s = sc(), left = S / 2 - w * s / 2 + ox, top = S / 2 - h * s / 2 + oy, c = document.createElement("canvas"); c.width = c.height = 512;
      const x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(img, -left / s, -top / s, S / s, S / s, 0, 0, 512, 512); done(c.toDataURL("image/jpeg", 0.92));
    };
    $("#c-ok", ov).focus();
  });
}
function bindAvatarEditor(r, st, onChange) {          // st: {avatar: undefined|null|dataURL, orig}. 프로필 편집·온보딩에서 공용
  const cur = () => st.avatar === undefined ? Profile.avatar() : (st.avatar || "");
  const paint = () => {
    const src = cur(), ini = (($("#pf-name", r) || {}).value || Profile.name() || "낙").trim().slice(0, 1);
    $("#pf-av", r).innerHTML = `<span class="avatar big">${src ? `<img src="${src}" alt="">` : `<b>${esc(ini)}</b>`}</span>`;
    $("#pf-adj", r).hidden = !src; $("#pf-rm", r).hidden = !src; onChange && onChange();
  };
  paint(); $("#pf-name", r).oninput = () => { if (!cur()) paint(); };
  $("#pf-pick", r).onclick = () => $("#pf-file", r).click();
  $("#pf-file", r).onchange = async e => {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    try { const orig = await downscale(f, 1280, 0.9); const out = await openCropper(orig); if (out) { st.avatar = out; st.orig = orig; paint(); } }
    catch { $("#pf-msg", r).textContent = "사진을 불러오지 못했어요."; }
  };
  $("#pf-adj", r).onclick = async () => { const src = st.orig || localStorage.getItem("kk_avatar_orig") || cur(); if (!src) return; const out = await openCropper(src); if (out) { st.avatar = out; if (!st.orig && src !== cur()) st.orig = src; paint(); } };
  $("#pf-rm", r).onclick = () => { st.avatar = null; st.orig = undefined; paint(); };
}
const avEditHTML = () => `<div class="av-edit"><span id="pf-av"></span><div class="stack-h"><button class="btn ghost small" id="pf-pick" type="button">사진 선택</button><button class="btn ghost small" id="pf-adj" type="button">위치·크기 조절</button><button class="btn ghost small" id="pf-rm" type="button">사진 삭제</button></div></div><input type="file" id="pf-file" accept="image/*" hidden>`;

/* ---------- 첫 로그인 온보딩 ---------- */
const Onboard = {
  done: () => localStorage.getItem("kk_onboarded") === "1" || Store.cache.length > 0 || !!localStorage.getItem("kk_name"),
  finish() { localStorage.setItem("kk_onboarded", "1"); if (sb && session) { try { sb.auth.updateUser({ data: { onboarded: true } }); } catch {} } },
};
const OB_SLIDES = [
  { t: "오늘의 취미, 한 조각", d: "키워드만 적으면 AI가 일지를 써 줘요. 사진은 없어도 괜찮고, 시간·금액·함께한 사람도 남길 수 있어요.", ic: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>' },
  { t: "나에게 맞는 취미 찾기", d: "기록이 쌓이면 성장 리포트와 함께, 지금 인기 있는 취미와 나에게 맞는 취미를 추천해 드려요.", ic: '<path d="M12 3l2.2 5.3 5.3 2.2-5.3 2.2L12 18l-2.2-5.3L4.5 10.5l5.3-2.2z"/>' },
  { t: "취향이 닮은 메이트, 모임", d: "프로필을 공개하면 비슷한 취향의 메이트를 만나고, 모임을 열거나 참여해 함께 즐길 수 있어요.", ic: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>' },
  { t: "나만의 취향 기록", d: "마이 탭에서 내 기록을 모아 보고, 취향 결산으로 한 해의 취미를 돌아봐요.", ic: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-4 3.2-6 7-6s7 2 7 6"/>' },
];
let obState = { step: 0, slide: 0, picks: null, none: false, name: "", bio: "", av: { avatar: undefined, orig: undefined } };
function saveInterests(s) { const names = s.none ? [] : [...s.picks]; Interests.set(names); FavCats.set([...new Set(names.map(n => (HB_BASE.find(h => h.name === n) || {}).cat).filter(Boolean))]); }
const pickerHTML = () => `<div class="ob-sticky"><input type="search" id="ob-q" class="ob-q" placeholder="취미 검색 · ${HB_BASE.length}개" aria-label="취미 검색" autocomplete="off" enterkeyhint="search"><div class="ob-tray" id="ob-tray" aria-live="polite"></div></div>
  <div class="ob-tabs" id="ob-tabs" role="tablist" aria-label="분류"></div><div id="ob-body"></div>`;
function bindPicker(s, onChange) {                     // 관심 취미 선택기 (온보딩·설정 공용). s: {picks:Set, none, tab, q}
  const cats = Object.keys(CAT_ICON); s.tab = s.tab || cats[0]; s.q = s.q || ""; $("#ob-q").value = s.q;
  const drawTray = () => {
    const chips = [...s.picks].map(n => `<button type="button" class="chip hc sel" data-rm="${esc(n)}" aria-label="${esc(n)} 선택 해제">${esc(n)} ✕</button>`).join("");
    $("#ob-tray").innerHTML = chips + (s.picks.size ? "" : `${s.none ? "" : `<span class="muted">고른 취미가 여기에 모여요</span>`}<button type="button" class="chip hc none ${s.none ? "sel" : ""}" id="ob-none" aria-pressed="${s.none}">아직 없음</button>`);
    onChange && onChange();
  };
  const drawTabs = () => {
    $("#ob-tabs").hidden = !!s.q.trim();
    $("#ob-tabs").innerHTML = cats.map(c => { const n = HB_BASE.filter(h => h.cat === c).length, p = HB_BASE.filter(h => h.cat === c && s.picks.has(h.name)).length;
      return `<button type="button" role="tab" aria-selected="${c === s.tab}" class="tb ${c === s.tab ? "on" : ""}" data-t="${esc(c)}">${esc(c)}<small>${p ? p + "/" : ""}${n}</small></button>`; }).join("");
  };
  const chip = h => `<button type="button" class="chip hc ${s.picks.has(h.name) ? "sel" : ""}" data-h="${esc(h.name)}" aria-pressed="${s.picks.has(h.name)}">${esc(h.name)}</button>`;
  const drawBody = () => {
    const q = hnorm(s.q.trim());
    if (q) {
      const res = HB_BASE.filter(h => h.key.includes(q) || h.name.includes(s.q.trim()) || (h.sub || "").includes(s.q.trim()) || h.cat === s.q.trim());
      $("#ob-body").innerHTML = `<h4>“${esc(s.q.trim())}” 검색 결과 ${res.length}개</h4>` + (res.length ? `<div class="hcs">${res.slice(0, 120).map(chip).join("")}</div>${res.length > 120 ? `<p class="muted">더 정확한 단어로 검색하면 좁혀져요</p>` : ""}` : `<p class="muted">찾는 취미가 없어요. 비슷한 단어로 검색해 보세요</p>`);
      return;
    }
    const groups = new Map(); HB_BASE.filter(h => h.cat === s.tab).forEach(h => { const k = h.sub || "기타"; (groups.get(k) || groups.set(k, []).get(k)).push(h); });
    $("#ob-body").innerHTML = [...groups].map(([k, l]) => `<h4>${esc(k)}</h4><div class="hcs">${l.map(chip).join("")}</div>`).join("");
  };
  drawTray(); drawTabs(); drawBody();
  $("#ob-q").oninput = e => { s.q = e.target.value; drawTabs(); drawBody(); };
  $("#ob-tabs").onclick = e => { const b = e.target.closest("[data-t]"); if (!b) return; s.tab = b.dataset.t; drawTabs(); drawBody(); const nb = $("#ob-tabs [aria-selected=true]"); nb && nb.scrollIntoView({ block: "nearest", inline: "center" }); };
  $("#ob-body").onclick = e => { const b = e.target.closest("[data-h]"); if (!b) return; const n = b.dataset.h; s.picks.has(n) ? s.picks.delete(n) : s.picks.add(n); s.none = false; drawTray(); drawTabs(); b.classList.toggle("sel", s.picks.has(n)); b.setAttribute("aria-pressed", s.picks.has(n)); };
  $("#ob-tray").onclick = e => {
    const r = e.target.closest("[data-rm]"); if (r) { s.picks.delete(r.dataset.rm); drawTray(); drawTabs(); drawBody(); return; }
    if (e.target.closest("#ob-none")) { s.none = !s.none; s.picks.clear(); drawTray(); drawTabs(); drawBody(); }
  };
}
function renderOnboard() {
  const s = obState, total = 3, dots = `<div class="ob-steps" aria-label="진행 단계 ${s.step + 1}/${total}">${[0, 1, 2].map(i => `<i class="${i === s.step ? "on" : i < s.step ? "past" : ""}"></i>`).join("")}</div>`;
  const next = () => { s.step++; s.slide = 0; renderOnboard(); window.scrollTo(0, 0); };
  const finish = () => { Onboard.finish(); obState = { step: 0, slide: 0, picks: null, none: false, name: "", bio: "", av: { avatar: undefined, orig: undefined } }; tab = "home"; render(); toast("낙낙에 오신 걸 환영해요"); };
  if (s.picks === null) s.picks = new Set(Interests.get());
  if (s.step === 0) {
    view.innerHTML = `<div class="ob">${dots}<h2>프로필을 만들어요</h2><p class="muted">나중에 마이 탭에서 언제든 바꿀 수 있어요</p>
      ${avEditHTML()}
      <label for="pf-name">닉네임 <small>(20자 이하)</small></label><input type="text" id="pf-name" maxlength="20" value="${esc(s.name)}" placeholder="낙낙이" autocomplete="off">
      <label for="pf-bio">소개 <small>(80자 이하)</small></label><textarea id="pf-bio" maxlength="80" rows="3" placeholder="나를 한 줄로 소개해 보세요">${esc(s.bio)}</textarea>
      <div class="inline-warn" id="pf-msg"></div>
      <div class="ob-actions"><button class="btn" id="ob-next">다음</button><button class="btn ghost" id="ob-skip">건너뛰기</button></div></div>`;
    bindAvatarEditor(view, s.av);
    $("#pf-name").addEventListener("input", e => s.name = e.target.value); $("#pf-bio").addEventListener("input", e => s.bio = e.target.value);
    $("#ob-skip").onclick = next;
    $("#ob-next").onclick = async () => {
      const name = $("#pf-name").value.trim(), bio = $("#pf-bio").value.trim();
      if (bannedHit(name) || bannedHit(bio)) { $("#pf-msg").textContent = BAN_MSG; return; }
      if (name || bio || s.av.avatar) { const b = $("#ob-next"); b.disabled = true; try { await Profile.save({ name, bio, avatar: s.av.avatar, orig: s.av.orig }); } catch { toast("이 기기에는 저장했지만 계정 동기화에 실패했어요"); } }
      next();
    };
  } else if (s.step === 1) {
    view.innerHTML = `<div class="ob ob-pick">${dots}<h2>관심 있는 취미를 골라요</h2><p class="muted">검색하거나 분류별로 여러 개 골라 보세요. 아직 없으면 “아직 없음”을 눌러 주세요</p>${pickerHTML()}
      <div class="ob-actions stick"><button class="btn" id="ob-next">다음</button><button class="btn ghost" id="ob-skip">건너뛰기</button></div></div>`;
    bindPicker(s, () => { $("#ob-next").textContent = s.picks.size ? `다음 · ${s.picks.size}개 선택` : "다음"; });
    $("#ob-skip").onclick = next;
    $("#ob-next").onclick = () => { saveInterests(s); next(); };
  } else {
    const L = OB_SLIDES, sl = L[s.slide], last = s.slide === L.length - 1;
    view.innerHTML = `<div class="ob">${dots}<div class="ob-slide" id="ob-slide"><svg width="76" height="76" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${sl.ic}</svg>
      <h2>${esc(sl.t)}</h2><p>${esc(sl.d)}</p>
      <div class="ob-dots" role="tablist">${L.map((_, i) => `<button type="button" class="${i === s.slide ? "on" : ""}" data-i="${i}" aria-label="${i + 1}번째 소개"></button>`).join("")}</div></div>
      <div class="ob-actions"><button class="btn" id="ob-next">${last ? "낙낙 시작하기" : "다음"}</button>${last ? "" : `<button class="btn ghost" id="ob-skip">건너뛰기</button>`}</div></div>`;
    view.querySelectorAll(".ob-dots [data-i]").forEach(b => b.onclick = () => { s.slide = +b.dataset.i; renderOnboard(); });
    $("#ob-next").onclick = () => last ? finish() : (s.slide++, renderOnboard());
    const sk = $("#ob-skip"); if (sk) sk.onclick = finish;
    let x0 = null; const sw = $("#ob-slide");
    sw.onpointerdown = e => { x0 = e.clientX; }; sw.onpointerup = e => { if (x0 == null) return; const dx = e.clientX - x0; x0 = null; if (Math.abs(dx) > 50) { s.slide = Math.min(L.length - 1, Math.max(0, s.slide + (dx < 0 ? 1 : -1))); renderOnboard(); } };
  }
}

function openProfileEdit() {
  const st = { avatar: undefined, orig: undefined };    // avatar: undefined=그대로 / null=삭제 / dataURL=새 사진
  modal(`<h2>프로필 편집</h2>${avEditHTML()}
    <label for="pf-name">닉네임 <small>(20자 이하)</small></label><input type="text" id="pf-name" maxlength="20" value="${esc(Profile.name())}" placeholder="낙낙이">
    <label for="pf-bio">소개 <small>(80자 이하)</small></label><textarea id="pf-bio" maxlength="80" rows="3" placeholder="나를 한 줄로 소개해 보세요">${esc(Profile.bio())}</textarea>
    <div class="inline-warn" id="pf-msg"></div>
    <div class="stack"><button class="btn" id="pf-save">저장</button><button class="btn ghost" id="pf-cancel">취소</button></div>`, (r, close) => {
    bindAvatarEditor(r, st);
    $("#pf-cancel", r).onclick = close;
    $("#pf-save", r).onclick = async () => {
      const name = $("#pf-name", r).value.trim(), bio = $("#pf-bio", r).value.trim(), msg = $("#pf-msg", r);
      if (bannedHit(name) || bannedHit(bio)) { msg.textContent = BAN_MSG; return; }
      const btn = $("#pf-save", r); btn.disabled = true;
      try { await Profile.save({ name, bio, avatar: st.avatar, orig: st.orig }); toast("프로필을 저장했어요"); }
      catch { toast("이 기기에는 저장했지만 계정 동기화에 실패했어요"); }
      close(); render();
    };
  });
}

/* ---------- boot ---------- */
document.querySelectorAll(".tabbar button").forEach(b => b.onclick = () => go(b.dataset.tab));
$("#btn-bell").onclick = openNotifCenter;
document.addEventListener("visibilitychange", () => { if (!document.hidden && Notif.timer) Notif.refresh(); });
(async () => {
  if (!CFG.SUPABASE_URL) render();                      // 로컬 모드는 즉시 표시
  await initSupabase();
  if (sb) sb.auth.onAuthStateChange((_ev, s) => {       // 콜백 안에서 await 호출 금지 -> setTimeout
    const changed = (s?.user?.id || null) !== (session?.user?.id || null);
    session = s; if (changed) setTimeout(onSessionChange, 0);
  });
  await onSessionChange();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
window.__kk = { Store, backfillHobby, localAnalyze, localRecommend, buildProfile, matchHobbies, unknownHobby, Hobby };   // 테스트·디버깅용 노출
})();
