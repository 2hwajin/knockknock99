// 선택 설정. 비워두면 로컬 저장 + 내장 간이 분석으로 동작합니다.
window.KK_CONFIG = {
  SUPABASE_URL: "https://aygwryyqvvyvydifcdcv.supabase.co",        // 예: https://xxxx.supabase.co
  SUPABASE_ANON_KEY: "sb_publishable_Hqha9E7HVYOiw3sBIarvXA_PImovZoH",   // anon public key
  AI_FUNCTION: "analyze",         // 배포한 Edge Function 이름. 예: "analyze" (로그인 필요)
  RECOMMEND_FUNCTION: "recommend",  // 예: "recommend" (비우면 내장 추천 사용)
  AI_ENDPOINT: ""          // 자체 서버를 쓸 때: POST {keywords, memo, photo} -> {category, tags[], journal}
};
