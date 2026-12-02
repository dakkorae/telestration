# Telestration

텔레스트레이션 방식의 모바일 그림 전달 게임 웹앱

호스트 기기로 방을 만들고, 친구들이 각자 휴대폰·태블릿·크롬북으로 **참여 코드나 QR**로 들어와
**그리기 → 맞히기 → 그리기…**를 이어가는 파티 게임입니다. 모든 차례가 끝나면 스케치북마다
제시어가 어떻게 변해 갔는지 한 장씩 공개합니다.

- **바로 플레이: https://telestration-47405.web.app**
- 디자인: 무채색 모던 톤(마헤 · 라이어 게임과 같은 계열), 나눔고딕, 기기 설정에 따른 다크 모드
- Firebase 프로젝트: `telestration-47405` (Realtime Database: `asia-southeast1` 싱가포르)
- 빌드 도구 없음: 순수 HTML/CSS/JS(ES 모듈), Firebase JS SDK는 CDN 사용
- 다시 배포: `firebase deploy --only database,hosting`
- Firebase **Realtime Database** + **익명 로그인** + **Hosting**

## 게임 흐름

1. **방 만들기**: 호스트가 이름 입력 후 「새 방 만들기」 → 4글자 참여 코드 + QR 표시
2. **참여**: 참가자는 QR을 찍거나 코드를 입력 (3~12명)
3. **설정**: 호스트가 난이도(하/중/상), 그리기·맞히기 제한 시간 선택 후 시작
4. **1라운드**: 각자 제시어 3개 중 하나를 골라 검정 펜으로 그림 (굵기 3단계, 지우개, 되돌리기)
5. **다음 라운드**: 스케치북이 옆 사람에게 넘어감 → 앞 사람 그림을 보고 정답 쓰기 → 다음 사람은 그 글을 보고 그리기… (인원 수만큼 반복)
6. **결과 보기**: 각자 자기 폰에서 내 스케치북부터 열리고, 다른 참가자의 제시어와 그림·추측 과정도 탭이나 이전/다음으로 자유롭게 확인
7. **한 판 더**: 같은 방, 같은 멤버로 바로 재시작 (방금 나온 제시어는 다시 나오지 않음)

### 예외 처리
- 제한 시간이 끝나면 그리던 그림/쓰던 답이 **자동 제출**
- 연결이 끊겨 제출하지 못한 사람은 시간 초과 6초 뒤 **빈 칸으로 자동 처리**되고, 다음 사람에게는 그 전 그림/문장이 대신 전달됨
- 무제한 모드이거나 누군가 계속 안 낼 때는 호스트가 **「기다리지 않고 다음으로」**
- 새로고침하거나 잠깐 앱을 나갔다 와도 같은 탭이면 **자동 복귀**
- 게임 중인 방에 새로 참여하는 것은 차단

## 폴더 구조

```
public/
  index.html            화면(홈, 대기실, 제시어 고르기, 그리기, 맞히기, 기다리기, 결과)
  css/style.css         반응형 스타일
  js/app.js             게임 로직 + Firebase 연동
  js/drawpad.js         터치/펜/마우스 그림판 (검정 펜, 굵기, 지우개, 되돌리기)
  js/words.js           제시어 900개 (하/중/상 각 300개, 모두 명사 하나)
  js/firebase-config.js Firebase 설정 (직접 입력)
database.rules.json     Realtime Database 보안 규칙
firebase.json           Hosting / 규칙 / 에뮬레이터 설정
```

## Firebase 연결하기

1. [Firebase 콘솔](https://console.firebase.google.com)에서 프로젝트 생성
2. **Authentication → 로그인 방법 → 익명** 사용 설정
3. **Realtime Database → 데이터베이스 만들기** (위치: `asia-southeast1` 싱가포르 권장, 잠금 모드로 시작)
4. **프로젝트 설정 → 내 앱 → 웹 앱 추가** → 나오는 설정값을 `public/js/firebase-config.js`에 붙여넣기
   (`databaseURL`이 포함됐는지 꼭 확인)
5. Firebase CLI로 규칙과 호스팅 배포
   ```bash
   npm i -g firebase-tools
   firebase login
   firebase use --add            # 만든 프로젝트 선택
   firebase deploy --only database,hosting
   ```
   배포 후 `https://<프로젝트ID>.web.app` 으로 접속하면 됩니다.
   (GitHub Pages 등 다른 정적 호스팅도 `public/` 폴더만 올리면 동작합니다. 이 경우 규칙은 `firebase deploy --only database`로 따로 배포)

## 로컬에서 테스트 (에뮬레이터)

Java 11+ 필요.

```bash
firebase emulators:start --project demo-telestration
```

브라우저에서 `http://localhost:5000/?emu` 로 접속합니다.
탭마다 다른 플레이어로 인식되므로 **탭 3개**를 열면 혼자서도 테스트할 수 있습니다.
같은 와이파이의 휴대폰으로 테스트하려면 `http://<내 PC IP>:5000/?emu` 로 접속하세요.

## 데이터 구조 (Realtime Database)

```
rooms/{CODE}/
  meta        { hostId, status: lobby|playing|reveal, settings, order[], round, totalRounds, roundEndsAt }
  players/{uid}   { name, joinedAt, online }
  books[i]        { owner, candidates[3] }          스케치북 i = order[i]의 것
  pages/{i}/{r}   { type: draw|guess, by, data(JPEG dataURL) | text, word?, placeholder? }
  submitted/{r}/{uid}: true
```

라운드 `r`에서 `p`번째 사람은 스케치북 `(p - r) mod N`을 맡고, 짝수 라운드는 그리기·홀수 라운드는 맞히기입니다.
모두 제출하면 아무 기기나 트랜잭션으로 다음 라운드로 넘기므로, 호스트 기기가 잠깐 꺼져도 게임이 멈추지 않습니다.

## 반응형 대응

| 기기 | 레이아웃 |
|---|---|
| 폰 세로 | 그림판 위, 도구 아래 |
| 폰 가로 | 그림판 왼쪽, 압축된 도구 오른쪽 |
| 태블릿·크롬북 가로 / 펼친 폴더블 | 그림판 + 세로 도구 막대, 결과는 여러 열 카드 |
| 접힌 폴더블(좁은 화면) | 폰 세로와 동일, 작은 글자/간격 |
| 듀얼 스크린(접는 선) | `viewport-segments` 미디어쿼리로 접는 선 양쪽에 그림판/도구 분리 |

그림판은 남은 공간에서 가장 큰 정사각형으로 맞춰지고(컨테이너 쿼리), 내부 해상도는 720×720으로 고정돼
어느 기기에서 그려도 같은 그림이 됩니다. 노치/홈 바 영역(safe-area), 당겨서 새로고침 방지, 두 번째 손가락(손바닥) 무시를 처리했습니다.

## 다음에 해볼 만한 것

- 오래된 방 자동 정리 (Cloud Functions 예약 작업 또는 TTL)
- 결과 스케치북을 한 장 이미지로 저장/공유
- 호스트 연결이 끊기면 다른 사람에게 방장 넘기기
- TV/프로젝터용 "관전 화면" 모드

> **2026-12 서버 통합:** 이 게임은 이제 Firebase 프로젝트 `mahe-for-mobile`(표시 이름: mobile board game)의 `telestration/rooms` 경로를 씁니다. 데이터베이스 보안 규칙은 여러 게임이 함께 쓰므로 `dakkorae/mahe` 저장소의 `database.rules.json`에서만 관리합니다.
