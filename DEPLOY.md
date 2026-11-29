# 배포·실서비스 점검 가이드 (처음부터 끝까지, 약 30분)

## 0. 준비물
Supabase 계정, Netlify(또는 Vercel) 계정, (AI를 쓸 때만) Anthropic API 키. 모두 무료 플랜으로 시작할 수 있어요.

## 1. Supabase 프로젝트
1. supabase.com → New project (리전은 Seoul 권장). 비밀번호는 안전한 곳에 보관.
2. **SQL Editor**에 `supabase.sql` 전체를 붙여 **Run**. (여러 번 실행해도 안전해요)
3. (선택) 취미 마스터 테이블이 필요하면 `supabase/hobbies_seed.sql`도 Run.
4. **Project Settings → API**에서 `Project URL`과 `anon public` 키를 복사 → `config.js`의 `SUPABASE_URL`, `SUPABASE_ANON_KEY`에 붙여넣기. (anon 키는 공개돼도 되는 키예요. `service_role` 키는 절대 넣지 마세요.)

## 2. 로그인 설정
**Authentication → Providers**: Email 켜기(기본). Google을 쓰려면 Google Cloud에서 OAuth 클라이언트를 만들어 입력.
**Authentication → URL Configuration**: *Site URL*에 배포 주소(예: `https://내앱.netlify.app`), *Redirect URLs*에 같은 주소와 `http://localhost:8080`을 추가. (이게 빠지면 메일 링크·구글 로그인이 로컬/배포에서 실패해요.)

## 3. AI 켜기 (선택, 안 켜도 내장 분석으로 동작)
```bash
npm i -g supabase            # 또는 npx supabase
supabase login
supabase link --project-ref <프로젝트 ref>
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
supabase functions deploy analyze
supabase functions deploy recommend
```
- 비용 방어: 사용자당 하루 분석 30·추천 10회, 서비스 전체 하루 3000/1000회(`ai_limits`). Anthropic 콘솔에서 월 지출 한도도 꼭 설정하세요.

## 4. 앱 올리기
- **Netlify**: 폴더를 drag & drop(app.netlify.com/drop) 또는 GitHub 연결. `netlify.toml`이 포함돼 있어요.
- **Vercel**: `npx vercel --prod` (`vercel.json` 포함). **GitHub Pages**도 가능(빌드 없음).
- 올린 주소를 위 2번 *Site URL*에 넣으세요. HTTPS라서 휴대폰에서 "홈 화면에 추가"로 설치됩니다.

## 5. 자동 점검
```bash
node tools/verify.mjs
```
로그인 전에 열려 있으면 안 되는 것(테이블·사진 버킷·쿼터 함수)과 함수 배포 여부를 확인해 `✓ / ! / ✗`로 알려줘요. **✗가 하나라도 있으면 사용자를 받기 전에 고치세요.**

## 6. 계정 2개 점검 목록 (일반 창 = A, 시크릿 창 = B)
각 항목을 해보고 체크하세요. 막히면 어느 줄에서 어떻게 됐는지 알려 주세요.

**계정·기록**
- [ ] A 회원가입 → 메일 인증 → 로그인 화면 이후 홈이 비어 있다
- [ ] A 기록 저장(사진 포함) → 새로고침해도 사진·기록이 남는다
- [ ] A 로그아웃 후 B로 로그인하면 A의 기록이 **보이지 않는다**
- [ ] (AI 켠 경우) 분석 결과가 말투(감성/담백/유머)에 따라 달라진다. 하루 30회 넘기면 "내장 분석" 안내가 뜬다

**메이트**
- [ ] A·B 모두 메이트 프로필을 공개로 저장 → 서로 "메이트 찾기"에 보인다
- [ ] A가 B에게 신청 → B 알림 🔔에 뜨고, B가 수락 → A에게 수락 알림
- [ ] 비공개로 바꾼 사람은 상대 목록에서 사라진다

**모임**
- [ ] A가 정원 2명·최소 2명 모임 개설 → B 목록에 보이고 B가 신청
- [ ] 두 창에서 채팅이 **새로고침 없이** 실시간으로 오간다
- [ ] 일정 제안·투표·의견·공지가 양쪽에 반영되고 알림이 온다
- [ ] 정원이 차면 다른 계정에는 "정원 마감"으로 보이고 신청이 안 된다

**신고·차단**
- [ ] B가 A의 글을 차단 → B에게만 안 보인다. 해제하면 다시 보인다
- [ ] 서로 다른 3명이 신고하면 글이 가려진다(계정 3개가 필요하면 이 항목은 건너뛰어도 돼요)

**설치·오프라인**
- [ ] 휴대폰 브라우저에서 "홈 화면에 추가" → 아이콘으로 실행된다
- [ ] 비행기 모드에서도 앱 화면이 열리고, 기록 작성 중 내용이 유지된다

---

## 업데이트할 때 (기능이 추가된 버전으로 올리기)

1. **Supabase → SQL Editor**에서 새 `supabase.sql` 전체를 다시 실행합니다. (여러 번 실행해도 안전합니다)
   - 기록 확장(소분류·시간·금액·함께한 사람), 이달의 취미 집계(`monthly_hobbies`), 메이트 검색·인기·유사 후보 함수가 이때 추가됩니다.
   - 실행 전에는 새 입력 항목이 이 기기에만 남고, 이달의 취미·메이트 검색은 불러오지 못합니다.
2. Netlify에 `index.html`, `styles.css`, `app.js`, `sw.js`, `hobbies.js`를 다시 올립니다. (`config.js`는 기존 값 유지)
3. 브라우저에서 한 번 새로고침해 새 서비스 워커를 적용합니다.

**이달의 취미**는 서로 다른 3명 이상이 이번 달에 기록한 취미만 익명으로 집계합니다. 이번 달 기록에 취미 이름이 비어 있으면 로그인할 때 자동으로 채워집니다. 사용자가 적을 때는 "아직 집계할 만큼 모이지 않았어요"가 나옵니다.

### 이번 업데이트(1:1 채팅·신고 관리·계정 삭제)만 추가로 할 일
1. `supabase.sql` 전체를 SQL Editor에서 다시 실행합니다(여러 번 실행해도 안전). `dm_messages`, `admins`, `admin_reports`, `admin_resolve`, `delete_my_account`가 만들어집니다.
2. **관리자 지정**: 같은 SQL Editor에서 `insert into public.admins select id from auth.users where email = '내 이메일';`
3. 사이트 파일(`index.html` `styles.css` `app.js` `sw.js` `hobbies.js`)만 다시 올리고, 채워 둔 `config.js`는 덮어쓰지 않습니다.
4. Edge Function 재배포는 필요 없습니다(계정 삭제도 SQL 함수로 처리).
