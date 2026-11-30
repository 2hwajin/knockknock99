// 배포 후 점검: node tools/verify.mjs  (config.js의 SUPABASE_URL / SUPABASE_ANON_KEY를 읽어요)
// 로그인하지 않은 상태(anon)로 "막혀야 할 것"이 막혀 있는지, 함수가 배포됐는지 확인합니다.
import { readFileSync } from "node:fs";
const cfgSrc = readFileSync(new URL("../config.js", import.meta.url), "utf8");
const pick = k => (cfgSrc.match(new RegExp(k + "\\s*:\\s*[\"']([^\"']*)[\"']")) || [])[1] || process.env[k] || "";
const URL_ = (process.env.SUPABASE_URL || pick("SUPABASE_URL")).replace(/\/$/, ""), KEY = process.env.SUPABASE_ANON_KEY || pick("SUPABASE_ANON_KEY");
if (!URL_ || !KEY) { console.error("config.js에 SUPABASE_URL / SUPABASE_ANON_KEY를 먼저 넣어 주세요."); process.exit(2); }
const H = { apikey: KEY, Authorization: "Bearer " + KEY, "Content-Type": "application/json" };
let fail = 0, warn = 0;
const show = (ok, msg, hint = "", soft = false) => { console.log((ok ? "  ✓ " : soft ? "  ! " : "  ✗ ") + msg + (ok || !hint ? "" : "\n      → " + hint)); if (!ok) soft ? warn++ : fail++; };
const call = async (path, opt = {}) => { try { const r = await fetch(URL_ + path, { headers: H, ...opt }); let t = ""; try { t = await r.text(); } catch {} return { s: r.status, t }; } catch (e) { return { s: 0, t: String(e) }; } };
const blocked = r => r.s === 401 || r.s === 403 || (r.s === 200 && r.t.trim() === "[]") || r.s === 404;     // 막혔거나 비어 있으면 OK
console.log("1) 테이블 보호 (로그인 전에는 아무것도 읽히면 안 돼요)");
for (const t of ["records", "profiles", "mate_links", "groups", "group_members", "group_messages", "group_proposals", "group_comments", "notifications", "reports", "user_blocks", "user_hobbies", "ai_usage", "ai_limits", "blocked_words"]) {
  const r = await call(`/rest/v1/${t}?select=*&limit=1`);
  show(blocked(r) && !(r.s === 200 && r.t.length > 2), `${t}: 비로그인 조회 ${r.s === 200 ? (r.t.trim() === "[]" ? "빈 결과" : "데이터가 보임!") : "차단(" + r.s + ")"}`, r.s === 404 ? "테이블이 없어요. supabase.sql을 SQL Editor에서 실행했는지 확인하세요." : "RLS가 켜져 있는지 확인하세요.");
}
console.log("2) 서버 함수");
for (const [n, hint] of [["analyze", "supabase functions deploy analyze"], ["recommend", "supabase functions deploy recommend"]]) {
  const r = await call(`/functions/v1/${n}`, { method: "POST", body: JSON.stringify({ keywords: "test" }) });
  show(r.s === 401 || r.s === 400 || r.s === 429 || r.s === 200, `${n}: ${r.s === 404 ? "배포 안 됨(404)" : "응답 " + r.s}`, `${hint} 로 배포하세요(미배포여도 앱은 내장 분석으로 동작).`, true);
}
const q = await call("/rest/v1/rpc/consume_ai_quota", { method: "POST", body: JSON.stringify({ fn: "analyze" }) });
show(q.s === 401 || q.s === 403 || q.s === 404 || /false|not/i.test(q.t) || q.s === 400, `consume_ai_quota: 비로그인 호출 ${q.s} (쿼터를 쓰지 못해야 해요)`, "anon에게 execute 권한이 열려 있지 않은지 확인하세요.");
console.log("3) 사진 저장소");
const b = await call("/storage/v1/object/public/photos/x/y.jpg");
show(b.s === 400 || b.s === 404 || b.s === 403, `photos 버킷은 비공개 (공개 URL 접근 ${b.s})`, "Storage > photos > Public 끄기. supabase.sql이 비공개로 만들어요.");
console.log("4) 로그인(Auth)");
const a = await call("/auth/v1/settings");
let s = {}; try { s = JSON.parse(a.t); } catch {}
show(a.s === 200, "Auth 설정 조회 " + a.s);
if (a.s === 200) { show(!!s.external?.email, "이메일 로그인 켜짐", "Authentication > Providers > Email", true); show(!!s.external?.google, "Google 로그인 켜짐", "쓰려면 Providers > Google 설정 (안 쓰면 무시)", true); }
console.log(`\n결과: 실패 ${fail}, 주의 ${warn}`); process.exit(fail ? 1 : 0);
