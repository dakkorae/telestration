import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import {
  getAuth, signInAnonymously, onAuthStateChanged, setPersistence,
  browserSessionPersistence, connectAuthEmulator,
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import {
  getDatabase, ref, get, set, update, remove, onValue, runTransaction,
  onDisconnect, serverTimestamp, connectDatabaseEmulator,
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-database.js';
import { firebaseConfig, EMULATOR } from './firebase-config.js';
import { WORDS } from './words.js';
import { DrawPad } from './drawpad.js';

/* ------------------------------------------------------------------ */
/*  상수 / 유틸                                                         */
/* ------------------------------------------------------------------ */
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 12;
const CHOOSE_BONUS_MS = 10_000;  // 첫 라운드는 제시어 고르는 시간 추가
const GRACE_MS = 6_000;          // 시간 초과 후 미제출자를 자동 처리하기까지 대기
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // 헷갈리는 I, O 제외
const DIFF_LABEL = { easy: '하', normal: '중', hard: '상' };
const COLORS = [
  '#222222', '#8a8f98', '#e53935', '#fb8c00', '#fdd835', '#43a047',
  '#29b6f6', '#1e40af', '#8e24aa', '#ec407a', '#795548', '#f6c9a0',
];
const AVATAR_COLORS = ['#ff7a59', '#ffb627', '#4cc9a0', '#4ea8de', '#9b7bff', '#ff6fae', '#7cb342', '#ff8f00'];

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
const hashColor = (id) => AVATAR_COLORS[[...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR_COLORS.length];
const norm = (s) => String(s || '').replace(/[\s.,!?~'"()]/g, '').toLowerCase();

// 라운드 r에서 p번째 플레이어가 맡는 스케치북 번호 (스케치북은 한 칸씩 옆으로 넘어감)
const bookOf = (p, r, n) => (((p - r) % n) + n) % n;
// 짝수 라운드 = 그리기, 홀수 라운드 = 맞히기
const typeOf = (r) => (r % 2 === 0 ? 'draw' : 'guess');

/* ------------------------------------------------------------------ */
/*  Firebase                                                            */
/* ------------------------------------------------------------------ */
const params = new URLSearchParams(location.search);
try { if (params.has('emu')) sessionStorage.setItem('emu', '1'); } catch {}
const useEmu = (() => { try { return !!sessionStorage.getItem('emu'); } catch { return params.has('emu'); } })();
const configured = useEmu || !String(firebaseConfig.apiKey).startsWith('YOUR');

let auth, db;

async function initFirebase() {
  const cfg = useEmu
    ? { apiKey: 'demo-key', projectId: EMULATOR.projectId, databaseURL: `https://${EMULATOR.projectId}-default-rtdb.firebaseio.com` }
    : firebaseConfig;
  const app = initializeApp(cfg);
  auth = getAuth(app);
  db = getDatabase(app);
  if (useEmu) {
    const host = location.hostname || EMULATOR.dbHost;
    connectAuthEmulator(auth, `http://${host}:9099`, { disableWarnings: true });
    connectDatabaseEmulator(db, host, EMULATOR.dbPort);
  }
  // 탭(세션)마다 별도 익명 계정 → 새로고침해도 같은 사람으로 유지, 한 기기에서 여러 탭 테스트 가능
  await setPersistence(auth, browserSessionPersistence);
  const user = await new Promise((res) => { const off = onAuthStateChanged(auth, (u) => { off(); res(u); }); });
  S.uid = (user || (await signInAnonymously(auth)).user).uid;
  onValue(ref(db, '.info/serverTimeOffset'), (s) => { S.offset = s.val() || 0; });
}

const roomRef = (path = '') => ref(db, `rooms/${S.code}${path ? '/' + path : ''}`);
const now = () => Date.now() + S.offset;

/* ------------------------------------------------------------------ */
/*  상태                                                                */
/* ------------------------------------------------------------------ */
const S = {
  uid: null, code: null, offset: 0,
  meta: null, players: {}, books: [], pages: {}, submitted: {},
  unsubs: [], joined: false,
  task: null, chosenWord: null, localDone: -1, submitting: false,
  advancing: null, filling: null,
  viewBook: null, revealKey: '', qrCode: '',
  usedWords: new Set(),
};
const isHost = () => S.meta?.hostId === S.uid;

/* ------------------------------------------------------------------ */
/*  화면 헬퍼                                                           */
/* ------------------------------------------------------------------ */
function show(name) {
  for (const el of $$('.screen')) el.classList.toggle('active', el.id === `screen-${name}`);
  document.body.dataset.screen = name;
}
let toastTimer;
function toast(msg, ms = 2400) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function loading(on) { $('#loading').hidden = !on; }
const playerName = (uid) => S.players?.[uid]?.name || '(나간 친구)';
function avatar(uid) {
  const n = playerName(uid);
  return `<span class="avatar" style="--c:${hashColor(uid)}">${esc([...n][0] || '?')}</span>`;
}

/* ------------------------------------------------------------------ */
/*  방 만들기 / 참여 / 나가기                                            */
/* ------------------------------------------------------------------ */
function getName() {
  const name = $('#inp-name').value.trim();
  if (!name) { toast('이름을 먼저 적어 주세요 ✏️'); $('#inp-name').focus(); return null; }
  store.set('tele-name', name);
  return name;
}

async function createRoom() {
  const name = getName();
  if (!name) return;
  loading(true);
  try {
    let code = null;
    for (let i = 0; i < 10 && !code; i++) {
      const c = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
      try {
        const res = await runTransaction(ref(db, `rooms/${c}/meta`), (cur) => (cur ? undefined : {
          hostId: S.uid, status: 'lobby', createdAt: Date.now(),
          settings: { difficulty: 'normal', drawTime: 90, guessTime: 45 },
        }));
        if (res.committed) code = c;
      } catch (e) { console.warn('code taken?', c, e); } // 이미 있는 방이면 다른 코드로 재시도
    }
    if (!code) throw new Error('코드 생성 실패');
    S.code = code;
    await set(roomRef(`players/${S.uid}`), { name, joinedAt: serverTimestamp(), online: true });
    enterRoom(code);
  } catch (e) {
    console.error(e);
    toast('방을 만들지 못했어요. 인터넷 연결을 확인해 주세요.');
  } finally { loading(false); }
}

async function joinRoom(codeArg) {
  const name = getName();
  if (!name) return;
  const code = (codeArg || $('#inp-code').value).trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(code)) { toast('참여 코드 4글자를 확인해 주세요'); return; }
  loading(true);
  try {
    const metaSnap = await get(ref(db, `rooms/${code}/meta`));
    if (!metaSnap.exists()) { toast('그런 방이 없어요 🤔'); return; }
    const playersSnap = await get(ref(db, `rooms/${code}/players`));
    const players = playersSnap.val() || {};
    const already = !!players[S.uid];
    if (!already && metaSnap.val().status !== 'lobby') { toast('이미 게임이 시작된 방이에요'); return; }
    if (!already && Object.keys(players).length >= MAX_PLAYERS) { toast(`최대 ${MAX_PLAYERS}명까지 참여할 수 있어요`); return; }
    S.code = code;
    if (already) await update(roomRef(`players/${S.uid}`), { name, online: true });
    else await set(roomRef(`players/${S.uid}`), { name, joinedAt: serverTimestamp(), online: true });
    enterRoom(code);
  } catch (e) {
    console.error(e);
    toast('참여하지 못했어요. 다시 시도해 주세요.');
  } finally { loading(false); }
}

function enterRoom(code) {
  clearListeners();
  S.code = code;
  S.joined = false;
  const url = new URL(location.href);
  url.search = `?room=${code}`;
  history.replaceState(null, '', url);

  const listen = (path, fn) => S.unsubs.push(onValue(roomRef(path), fn, (err) => console.warn(path, err)));
  listen('meta', (s) => {
    S.meta = s.val();
    if (!S.meta) { toast('방이 닫혔어요'); goHome(); return; }
    render(); checkAdvance();
  });
  listen('players', (s) => {
    S.players = s.val() || {};
    if (S.players[S.uid]) S.joined = true;
    else if (S.joined) { toast('방에서 나왔어요'); goHome(); return; }
    render();
  });
  listen('books', (s) => { S.books = s.val() || []; render(); });
  listen('pages', (s) => { S.pages = s.val() || {}; render(); });
  listen('submitted', (s) => { S.submitted = s.val() || {}; render(); checkAdvance(); });

  // 접속 상태 표시
  const onlineRef = roomRef(`players/${S.uid}/online`);
  S.unsubs.push(onValue(ref(db, '.info/connected'), (s) => {
    if (!s.val()) return;
    onDisconnect(onlineRef).set(false);
    set(onlineRef, true).catch(() => {});
  }));
}

function clearListeners() {
  S.unsubs.forEach((u) => u());
  S.unsubs = [];
}

function goHome() {
  if (S.code && db) onDisconnect(roomRef(`players/${S.uid}/online`)).cancel().catch(() => {});
  clearListeners();
  Object.assign(S, {
    code: null, meta: null, players: {}, books: [], pages: {}, submitted: {}, joined: false,
    task: null, chosenWord: null, localDone: -1, viewBook: null, revealKey: '', qrCode: '',
  });
  const url = new URL(location.href);
  url.search = '';
  history.replaceState(null, '', url);
  show('home');
}

async function leaveRoom() {
  if (!S.code) return goHome();
  if (isHost()) {
    if (!confirm('방장이 나가면 방이 닫혀요. 나갈까요?')) return;
    await remove(roomRef()).catch(() => {});
  } else {
    if (S.meta?.status === 'playing' && !confirm('게임 중이에요. 정말 나갈까요?')) return;
    S.joined = false;
    await remove(roomRef(`players/${S.uid}`)).catch(() => {});
  }
  goHome();
}

/* ------------------------------------------------------------------ */
/*  게임 진행                                                           */
/* ------------------------------------------------------------------ */
async function startGame() {
  const m = S.meta;
  const all = Object.entries(S.players).sort((a, b) => (a[1].joinedAt || 0) - (b[1].joinedAt || 0));
  const online = all.filter(([, p]) => p.online !== false).map(([id]) => id);
  if (online.length < MIN_PLAYERS) { toast(`최소 ${MIN_PLAYERS}명이 있어야 시작할 수 있어요`); return; }
  if (online.length < all.length && !confirm('연결이 끊긴 친구는 빼고 시작할까요?')) return;

  const order = shuffle(online.slice());
  const n = order.length;
  const list = WORDS[m.settings?.difficulty] || WORDS.normal;
  let pool = shuffle(list.filter((w) => !S.usedWords.has(w)));
  if (pool.length < n * 3) { S.usedWords.clear(); pool = shuffle(list.slice()); }
  const books = order.map((owner, i) => ({ owner, candidates: pool.slice(i * 3, i * 3 + 3) }));
  books.forEach((b) => b.candidates.forEach((w) => S.usedWords.add(w)));

  loading(true);
  try {
    await Promise.all([remove(roomRef('pages')), remove(roomRef('submitted'))]);
    await set(roomRef('books'), books);
    const dt = Number(m.settings?.drawTime) || 0;
    await update(roomRef('meta'), {
      status: 'playing', order, round: 0, totalRounds: n,
      roundEndsAt: dt ? now() + dt * 1000 + CHOOSE_BONUS_MS : null,
      reveal: null,
    });
  } catch (e) {
    console.error(e);
    toast('게임을 시작하지 못했어요');
  } finally { loading(false); }
}

function myTask() {
  const m = S.meta;
  const n = m.order.length;
  const p = m.order.indexOf(S.uid);
  if (p < 0) return null;
  const r = m.round;
  return { r, n, p, b: bookOf(p, r, n), type: typeOf(r) };
}

// 그릴 문장 찾기: 바로 앞 추측(없으면 그 전 추측… 처음 제시어)
function promptText(b, r) {
  const pages = S.pages?.[b];
  for (let k = r - 1; k >= 0; k--) {
    const pg = pages?.[k];
    if (!pg) return undefined; // 아직 동기화 전
    if (k === 0) return pg.word || S.books?.[b]?.candidates?.[0];
    if (pg.type === 'guess' && !pg.placeholder) return pg.text;
  }
  return S.books?.[b]?.candidates?.[0];
}

// 맞힐 그림 찾기: 바로 앞 그림(비어 있으면 그 전 그림)
function promptImage(b, r) {
  const pages = S.pages?.[b];
  if (!pages?.[r - 1]) return undefined;
  for (let k = r - 1; k >= 0; k -= 2) {
    const pg = pages[k];
    if (pg?.type === 'draw' && pg.data) return pg.data;
  }
  return null;
}

async function submitPage(page) {
  const t = myTask();
  if (!t || S.submitting || S.localDone === t.r) return;
  S.submitting = true;
  try {
    await runTransaction(roomRef(`pages/${t.b}/${t.r}`), (cur) => (cur ? undefined : { ...page, by: S.uid, at: Date.now() }));
    await set(roomRef(`submitted/${t.r}/${S.uid}`), true);
    S.localDone = t.r;
  } catch (e) {
    console.error(e);
    toast('전송에 실패했어요. 다시 눌러 주세요 🙏');
  } finally {
    S.submitting = false;
    render();
  }
}

function submitDraw(auto = false) {
  const t = myTask();
  if (!t || t.type !== 'draw') return;
  if (!auto && pad.isEmpty() && !confirm('아직 아무것도 안 그렸어요. 이대로 넘길까요?')) return;
  const page = { type: 'draw', data: pad.toDataURL() };
  if (t.r === 0) page.word = S.chosenWord || S.books?.[t.b]?.candidates?.[0] || '?';
  submitPage(page);
}

function submitGuess(auto = false) {
  const t = myTask();
  if (!t || t.type !== 'guess') return;
  const text = $('#inp-guess').value.trim();
  if (!text && !auto) { toast('정답을 적어 주세요 ✏️'); $('#inp-guess').focus(); return; }
  $('#inp-guess').blur();
  submitPage({ type: 'guess', text: text || '(모르겠어요)' });
}

function checkAdvance() {
  const m = S.meta;
  if (!m || m.status !== 'playing') return;
  const r = m.round;
  const n = Object.keys(S.submitted?.[r] || {}).length;
  if (n >= m.order.length && S.advancing !== r) advance(r);
}

// 모두 제출하면 아무 기기나 다음 라운드로 넘김 (트랜잭션이라 중복 진행 없음)
async function advance(r) {
  S.advancing = r;
  try {
    await runTransaction(roomRef('meta'), (m) => {
      if (m == null) return m;
      if (m.status !== 'playing' || m.round !== r) return; // 이미 넘어감
      const next = r + 1;
      if (next >= m.totalRounds) {
        m.status = 'reveal';
        m.reveal = { book: 0, step: 0, done: false };
        m.roundEndsAt = null;
      } else {
        m.round = next;
        const sec = Number(typeOf(next) === 'draw' ? m.settings?.drawTime : m.settings?.guessTime) || 0;
        m.roundEndsAt = sec ? Date.now() + S.offset + sec * 1000 : null;
      }
      return m;
    });
  } catch (e) {
    console.warn('advance', e);
    S.advancing = null;
  }
}

// 시간 초과/연결 끊김 등으로 제출하지 못한 사람의 칸을 빈 칸으로 채움
async function fillMissing(r) {
  if (S.filling === r) return;
  S.filling = r;
  const m = S.meta;
  const n = m.order.length;
  try {
    for (let p = 0; p < n; p++) {
      const uid = m.order[p];
      if (S.submitted?.[r]?.[uid]) continue;
      const b = bookOf(p, r, n);
      const page = { type: typeOf(r), by: uid, placeholder: true, at: Date.now() };
      if (r === 0) page.word = S.books?.[b]?.candidates?.[0] || '?';
      if (page.type === 'guess') page.text = '(시간 초과)';
      await runTransaction(roomRef(`pages/${b}/${r}`), (cur) => (cur ? undefined : page));
      await set(roomRef(`submitted/${r}/${uid}`), true);
    }
  } catch (e) {
    console.warn('fillMissing', e);
    S.filling = null;
  }
}

function autoSubmit() {
  const t = myTask();
  if (!t || S.submitting || S.localDone === t.r || S.submitted?.[t.r]?.[S.uid]) return;
  if (t.type === 'draw') {
    if (t.r === 0 && !S.chosenWord) S.chosenWord = S.books?.[t.b]?.candidates?.[0];
    submitDraw(true);
  } else submitGuess(true);
}

function tick() {
  const m = S.meta;
  const els = $$('[data-timer]');
  if (!m || m.status !== 'playing' || !m.roundEndsAt) {
    els.forEach((e) => { e.textContent = ''; e.classList.remove('urgent'); });
    return;
  }
  const left = m.roundEndsAt - now();
  const sec = Math.max(0, Math.ceil(left / 1000));
  els.forEach((e) => { e.textContent = `⏱ ${sec}`; e.classList.toggle('urgent', sec <= 10); });
  if (left <= 0) autoSubmit();
  if (left <= -GRACE_MS) fillMissing(m.round);
}

/* ------------------------------------------------------------------ */
/*  결과 보기                                                           */
/* ------------------------------------------------------------------ */
function revealMove(dir) {
  const m = S.meta;
  const n = m.order.length;
  const rv = { book: 0, step: 0, done: false, ...(m.reveal || {}) };
  if (dir > 0) {
    if (rv.step < n) rv.step++;
    else if (rv.book < n - 1) { rv.book++; rv.step = 0; }
    else rv.done = true;
  } else {
    if (rv.step > 0) rv.step--;
    else if (rv.book > 0) { rv.book--; rv.step = n; }
  }
  update(roomRef('meta'), { reveal: rv });
}

async function playAgain() {
  loading(true);
  try {
    await update(roomRef('meta'), { status: 'lobby', round: null, order: null, totalRounds: null, roundEndsAt: null, reveal: null });
    await Promise.all([remove(roomRef('books')), remove(roomRef('pages')), remove(roomRef('submitted'))]);
  } finally { loading(false); }
}

/* ------------------------------------------------------------------ */
/*  렌더링                                                              */
/* ------------------------------------------------------------------ */
let raf = 0;
function render() {
  if (raf) return;
  raf = requestAnimationFrame(() => { raf = 0; doRender(); });
}

function doRender() {
  if (!S.code) return show('home');
  const m = S.meta;
  if (!m) return;
  if (m.status === 'lobby') renderLobby();
  else if (m.status === 'playing') renderPlaying();
  else if (m.status === 'reveal') renderReveal();
  tick();
}

function renderLobby() {
  show('lobby');
  S.task = null; S.localDone = -1; S.viewBook = null; S.revealKey = ''; S.advancing = null; S.filling = null;
  const m = S.meta;
  const host = isHost();
  $('#lobby-code').textContent = S.code;

  if (S.qrCode !== S.code && window.qrcode) {
    const qr = window.qrcode(0, 'M');
    qr.addData(joinUrl());
    qr.make();
    $('#lobby-qr').innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    S.qrCode = S.code;
  }

  const list = Object.entries(S.players).sort((a, b) => (a[1].joinedAt || 0) - (b[1].joinedAt || 0));
  $('#lobby-count').textContent = `${list.length}명`;
  $('#lobby-players').innerHTML = list.map(([id, p]) => `
    <li class="${p.online === false ? 'offline' : ''}">
      ${avatar(id)}
      <span class="pname">${esc(p.name)}${id === S.uid ? ' <small>(나)</small>' : ''}</span>
      ${id === m.hostId ? '<span class="tag">👑 방장</span>' : ''}
      ${p.online === false ? '<span class="tag dim">연결 끊김</span>' : ''}
      ${host && id !== S.uid ? `<button class="kick" data-kick="${esc(id)}" aria-label="${esc(p.name)} 내보내기">✕</button>` : ''}
    </li>`).join('');

  const st = m.settings || {};
  setSeg('#seg-difficulty', st.difficulty, host);
  setSeg('#seg-drawtime', String(st.drawTime ?? 90), host);
  setSeg('#seg-guesstime', String(st.guessTime ?? 45), host);

  $('#lobby-host-bar').hidden = !host;
  $('#lobby-wait-msg').hidden = host;
  const enough = list.filter(([, p]) => p.online !== false).length >= MIN_PLAYERS;
  const btn = $('#btn-start');
  btn.disabled = !enough;
  btn.textContent = enough ? `게임 시작! (난이도 ${DIFF_LABEL[st.difficulty] || '중'})` : `친구를 기다리는 중… (최소 ${MIN_PLAYERS}명)`;
}

function setSeg(sel, value, enabled) {
  for (const b of $$(`${sel} button`)) {
    const on = b.dataset.v === value;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on);
    b.disabled = !enabled;
  }
}

function renderPlaying() {
  const m = S.meta;
  const t = myTask();
  if (!t) { // 게임 시작 후 들어온 관전자
    show('wait');
    $('#wait-round').textContent = '';
    $('.screen#screen-wait .lead').textContent = '게임이 진행 중이에요. 다음 판에 함께해요!';
    return;
  }
  const roundLabel = `${t.r + 1} / ${t.n}`;

  if (S.task !== t.r) { // 새 차례 시작 → 그림판/입력 초기화
    S.task = t.r;
    S.chosenWord = null;
    S.localDone = -1;
    pad.reset();
    pad.locked = false;
    $('#inp-guess').value = '';
  }

  const done = S.localDone === t.r || !!S.submitted?.[t.r]?.[S.uid];
  if (done) return renderWait(t, roundLabel);

  if (t.type === 'draw') {
    if (t.r === 0 && !S.chosenWord) {
      const cands = S.books?.[t.b]?.candidates || [];
      const html = cands.map((w) => `<button class="choice" data-word="${esc(w)}">${esc(w)}</button>`).join('');
      if ($('#choose-list').dataset.key !== cands.join('|')) {
        $('#choose-list').innerHTML = html;
        $('#choose-list').dataset.key = cands.join('|');
      }
      show('choose');
      return;
    }
    const word = t.r === 0 ? S.chosenWord : promptText(t.b, t.r);
    $('#draw-round').textContent = roundLabel;
    $('#draw-word').textContent = word ?? '불러오는 중…';
    $('#btn-draw-done').disabled = S.submitting;
    show('draw');
  } else {
    const img = promptImage(t.b, t.r);
    $('#guess-round').textContent = roundLabel;
    const el = $('#guess-img');
    if (img) { if (el.src !== img) el.src = img; el.hidden = false; $('#guess-empty').hidden = true; }
    else if (img === null) { el.hidden = true; $('#guess-empty').hidden = false; }
    else { el.hidden = true; $('#guess-empty').hidden = true; }
    const wasHidden = !$('#screen-guess').classList.contains('active');
    show('guess');
    if (wasHidden && matchMedia('(pointer: fine)').matches) $('#inp-guess').focus();
  }
}

function renderWait(t, roundLabel) {
  show('wait');
  const m = S.meta;
  const sub = S.submitted?.[t.r] || {};
  const doneCount = m.order.filter((id) => sub[id]).length;
  $('#wait-round').textContent = roundLabel;
  $('.screen#screen-wait .lead').textContent = `다른 친구들을 기다리는 중… (${doneCount}/${t.n})`;
  $('#wait-bar').style.width = `${(doneCount / t.n) * 100}%`;
  $('#wait-list').innerHTML = m.order.map((id) => `
    <li class="${sub[id] ? 'done' : ''} ${S.players[id]?.online === false ? 'offline' : ''}">
      ${avatar(id)}<span>${esc(playerName(id))}</span><b>${sub[id] ? '✅' : (typeOf(t.r) === 'draw' ? '🎨' : '🤔')}</b>
    </li>`).join('');
  $('#btn-force').hidden = !(isHost() && doneCount < t.n);
}

function renderReveal() {
  show('reveal');
  const m = S.meta;
  const n = m.order.length;
  const rv = { book: 0, step: 0, done: false, ...(m.reveal || {}) };
  const host = isHost();
  const done = !!rv.done;
  const book = done ? (S.viewBook ?? rv.book) : rv.book;
  const step = done ? n : rv.step;

  // 탭
  $('#book-tabs').innerHTML = (S.books || []).map((bk, i) => `
    <button class="book-tab ${i === book ? 'on' : ''}" data-book="${i}" ${done || host ? '' : 'disabled'}>
      ${avatar(bk.owner)}<span>${esc(playerName(bk.owner))}</span>
    </button>`).join('');
  $('#book-tabs .book-tab.on')?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
  $('#reveal-pos').textContent = `📒 ${book + 1} / ${n}`;

  // 목록
  const pages = S.pages?.[book] || {};
  const key = `${book}:${step}:${Object.keys(pages).length}:${Object.keys(S.players).length}`;
  if (key !== S.revealKey) {
    const grew = S.revealKey.startsWith(`${book}:`) && step > Number(S.revealKey.split(':')[1]);
    S.revealKey = key;
    const bk = S.books?.[book];
    const word = pages[0]?.word || bk?.candidates?.[0] || '?';
    let html = `
      <article class="rcard word-card">
        <div class="rmeta">${avatar(bk?.owner)} <span><b>${esc(playerName(bk?.owner))}</b>의 제시어</span></div>
        <div class="big-word">${esc(word)}</div>
      </article>`;
    for (let k = 0; k < Math.min(step, n); k++) {
      const pg = pages[k];
      if (!pg) continue;
      if (pg.type === 'draw') {
        html += `
          <article class="rcard draw-card">
            <div class="rmeta">${avatar(pg.by)} <span><b>${esc(playerName(pg.by))}</b>의 그림</span></div>
            ${pg.data ? `<img src="${pg.data}" alt="${esc(playerName(pg.by))}의 그림" loading="lazy" />` : '<div class="empty-drawing">그림 없음 😅</div>'}
          </article>`;
      } else {
        html += `
          <article class="rcard guess-card">
            <div class="rmeta">${avatar(pg.by)} <span><b>${esc(playerName(pg.by))}</b>의 추측</span></div>
            <div class="guess-text">“${esc(pg.text)}”</div>
          </article>`;
      }
    }
    if (step >= n) {
      const lastGuess = [...Array(n).keys()].reverse().map((k) => pages[k]).find((pg) => pg?.type === 'guess' && !pg.placeholder);
      const ok = lastGuess && norm(lastGuess.text) === norm(word);
      html += `
        <article class="rcard result-card ${ok ? 'ok' : ''}">
          ${ok ? '🎉 끝까지 완벽하게 전달됐어요!' : `😂 <b>${esc(word)}</b> → <b>${esc(lastGuess?.text || '???')}</b>`}
        </article>`;
    }
    $('#reveal-list').innerHTML = html;
    const sc = $('#reveal-scroll');
    if (grew) requestAnimationFrame(() => sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' }));
    else sc.scrollTop = 0;
  }

  // 하단 버튼
  $('#reveal-host-ctl').hidden = !host || done;
  $('#reveal-guest-msg').hidden = done ? false : host;
  $('#reveal-guest-msg').textContent = done ? '스케치북 이름을 눌러 다시 볼 수 있어요 📚' : '방장이 한 장씩 넘겨요 👀';
  $('#reveal-end-ctl').hidden = !done;
  $('#btn-again').hidden = !host;
  $('#btn-rev-prev').disabled = rv.book === 0 && rv.step === 0;
  $('#btn-rev-next').textContent = rv.step < n ? '다음 ▶' : rv.book < n - 1 ? '다음 스케치북 📒' : '모두 공개 🎉';
}

const joinUrl = () => {
  const u = new URL(location.href);
  u.search = `?room=${S.code}`;
  u.hash = '';
  return u.toString();
};

/* ------------------------------------------------------------------ */
/*  그림판 / 이벤트                                                      */
/* ------------------------------------------------------------------ */
const pad = new DrawPad($('#pad'), { onChange: () => $('#tool-undo').disabled = pad.isEmpty() });

function buildToolbar() {
  $('#palette').innerHTML = COLORS.map((c, i) =>
    `<button class="swatch ${i === 0 ? 'on' : ''}" data-color="${c}" style="--c:${c}" aria-label="색 ${c}"></button>`).join('');
  $$('#sizes button')[1].classList.add('on');
  $('#tool-undo').disabled = true;

  $('#palette').addEventListener('click', (e) => {
    const b = e.target.closest('[data-color]');
    if (!b) return;
    pad.color = b.dataset.color;
    pad.eraser = false;
    $('#tool-eraser').classList.remove('on');
    $$('#palette .swatch').forEach((s) => s.classList.toggle('on', s === b));
  });
  $('#sizes').addEventListener('click', (e) => {
    const b = e.target.closest('[data-size]');
    if (!b) return;
    pad.size = Number(b.dataset.size);
    $$('#sizes button').forEach((s) => s.classList.toggle('on', s === b));
  });
  $('#tool-eraser').addEventListener('click', () => {
    pad.eraser = !pad.eraser;
    $('#tool-eraser').classList.toggle('on', pad.eraser);
  });
  $('#tool-undo').addEventListener('click', () => pad.undo());
  $('#tool-clear').addEventListener('click', () => { if (!pad.isEmpty() && confirm('그림을 모두 지울까요?')) pad.clear(); });
}

function bindEvents() {
  $('#btn-create').addEventListener('click', createRoom);
  $('#btn-join').addEventListener('click', () => joinRoom());
  $('#inp-code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); });
  $('#inp-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom(); });
  $('#inp-name').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if ($('#inp-code').value.length === 4) joinRoom(); else e.target.blur();
  });

  $('#btn-leave').addEventListener('click', leaveRoom);
  $('#btn-start').addEventListener('click', startGame);
  $('#btn-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(joinUrl()); toast('참여 링크를 복사했어요 📋'); }
    catch { prompt('이 링크를 복사하세요', joinUrl()); }
  });
  if (!navigator.share) $('#btn-share').hidden = true;
  $('#btn-share').addEventListener('click', () => {
    navigator.share({ title: '그림 전달 게임', text: `참여 코드: ${S.code}`, url: joinUrl() }).catch(() => {});
  });
  $('#lobby-players').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kick]');
    if (!b || !isHost()) return;
    if (confirm(`${playerName(b.dataset.kick)}님을 내보낼까요?`)) remove(roomRef(`players/${b.dataset.kick}`));
  });
  const segMap = { '#seg-difficulty': ['difficulty', String], '#seg-drawtime': ['drawTime', Number], '#seg-guesstime': ['guessTime', Number] };
  for (const [sel, [key, cast]] of Object.entries(segMap)) {
    $(sel).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-v]');
      if (!b || !isHost()) return;
      update(roomRef('meta/settings'), { [key]: cast(b.dataset.v) });
    });
  }

  $('#choose-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-word]');
    if (!b) return;
    S.chosenWord = b.dataset.word;
    doRender();
  });
  $('#btn-draw-done').addEventListener('click', () => submitDraw(false));
  $('#guess-form').addEventListener('submit', (e) => { e.preventDefault(); submitGuess(false); });
  $('#btn-force').addEventListener('click', () => {
    if (confirm('아직 제출하지 않은 친구는 빈 칸으로 넘어가요. 진행할까요?')) { S.filling = null; fillMissing(S.meta.round); }
  });

  $('#btn-rev-next').addEventListener('click', () => revealMove(1));
  $('#btn-rev-prev').addEventListener('click', () => revealMove(-1));
  $('#book-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-book]');
    if (!b) return;
    const i = Number(b.dataset.book);
    if (S.meta.reveal?.done) { S.viewBook = i; doRender(); }
    else if (isHost()) update(roomRef('meta'), { reveal: { book: i, step: 0, done: false } });
  });
  $('#btn-again').addEventListener('click', playAgain);
  $('#btn-home').addEventListener('click', leaveRoom);

  document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
  // iOS 더블탭 확대 방지
  let lastTouch = 0;
  document.addEventListener('touchend', (e) => {
    const t = Date.now();
    if (t - lastTouch < 300 && !e.target.closest('input')) e.preventDefault();
    lastTouch = t;
  }, { passive: false });
}

/* ------------------------------------------------------------------ */
/*  시작                                                                */
/* ------------------------------------------------------------------ */
async function boot() {
  buildToolbar();
  bindEvents();
  show('home');
  $('#inp-name').value = store.get('tele-name') || '';
  const code = (params.get('room') || '').toUpperCase();
  if (code) $('#inp-code').value = code;

  if (!configured) {
    $('#cfg-warning').hidden = false;
    $('#btn-create').disabled = $('#btn-join').disabled = true;
    return;
  }
  loading(true);
  try {
    await initFirebase();
    if (code) {
      // 새로고침 등으로 다시 들어온 경우 자동 복귀
      const me = await get(ref(db, `rooms/${code}/players/${S.uid}`));
      if (me.exists()) { S.code = code; enterRoom(code); }
      else if (!$('#inp-name').value) $('#inp-name').focus();
    }
  } catch (e) {
    console.error(e);
    toast('서버에 연결하지 못했어요. Firebase 설정을 확인해 주세요.', 5000);
  } finally { loading(false); }
  setInterval(tick, 250);
}

boot();
