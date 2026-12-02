// =============================================================
//  Firebase 설정
//  Firebase 콘솔 → 프로젝트 설정 → 내 앱(웹) → SDK 설정 및 구성 에서
//  값을 복사해 아래에 붙여 넣으세요.
//  (웹 apiKey는 공개돼도 괜찮은 값입니다. 보안은 database.rules.json이 담당합니다.)
// =============================================================
export const firebaseConfig = {
  apiKey: 'AIzaSyDSQvuHwmLAqWNlJDzms4LUCxeUWEAONnA',
  authDomain: 'mahe-for-mobile.firebaseapp.com',
  databaseURL: 'https://mahe-for-mobile-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'mahe-for-mobile',
  storageBucket: 'mahe-for-mobile.firebasestorage.app',
  messagingSenderId: '1082395378458',
  appId: '1:1082395378458:web:505d748f68bbbd9623e2a3',
};

// 로컬 에뮬레이터 테스트용: 주소 뒤에 ?emu 를 붙이면 에뮬레이터에 연결됩니다.
//   firebase emulators:start  →  http://localhost:5000/?emu
export const EMULATOR = {
  projectId: 'demo-telestration',
  authUrl: 'http://127.0.0.1:9099',
  dbHost: '127.0.0.1',
  dbPort: 9000,
};
