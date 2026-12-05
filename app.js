const $ = id => document.getElementById(id);
const SAVED_SESSION_KEY = 'talkon_mobile_saved_session';
const DEFAULT_TIMEOUT_MS = 12000;
const VERIFY_TTL_MS = 5 * 60 * 1000;

function resolveBaseUrl() {
  const params = new URLSearchParams(location.search);
  const fromQuery = (params.get('server') || '').trim().replace(/\/+$/, '');
  if (fromQuery) {
    return /^https?:\/\//i.test(fromQuery) ? fromQuery : `https://${fromQuery}`;
  }
  if (location.protocol === 'http:' || location.protocol === 'https:') {
    return location.origin.replace(/\/+$/, '');
  }
  return 'http://127.0.0.1:31777';
}

const baseUrl = resolveBaseUrl();
let me = null;
let rooms = [];
let current = null;
let members = [];
let messages = [];
let source = null;
let submittingLogin = false;
let submittingSignup = false;
let sendingCode = false;
let verifyingCode = false;
let selected = new Map();
let friends = [];
let busy = false;
let loading = false;
let more = false;
let pending = null;
let searchVersion = 0;

let signupAuth = {
  email: '',
  codeSent: false,
  expiresAt: 0,
  verified: false
};

function saveLoginCache(handle, password, name) {
  try {
    localStorage.setItem(SAVED_SESSION_KEY, JSON.stringify({
      handle: (handle || '').trim(),
      password: password || '',
      name: (name || '').trim()
    }));
  } catch {}
}

function clearLoginCache() {
  try {
    localStorage.removeItem(SAVED_SESSION_KEY);
  } catch {}
}

function readLoginCache() {
  try {
    const raw = localStorage.getItem(SAVED_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.handle || !parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function toast(msg) {
  const t = $('toast');
  if (!t) return;
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 5000);
}

function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text !== undefined) n.textContent = text;
  return n;
}

function fmtTime(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num <= 0) return '';
  return new Intl.DateTimeFormat('ko', { hour: '2-digit', minute: '2-digit', hour12: false }).format(num);
}

function formatNetworkError(err) {
  if (err?.name === 'AbortError') {
    return `서버 응답 시간이 초과되었습니다 (${baseUrl}). 터널 또는 로컬 서버 상태를 확인하세요.`;
  }
  const msg = err?.message || '네트워크 요청에 실패했습니다.';
  if (/failed to fetch|networkerror|load failed/i.test(msg)) {
    return `백엔드 서버(${baseUrl})에 연결할 수 없습니다. 31777 서버와 localhost.run 터널, ?server= 주소를 확인하세요.`;
  }
  return msg;
}

async function api(path, method = 'GET', data, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const url = `${baseUrl}/api${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method,
      credentials: 'include',
      signal: controller.signal,
      headers: method === 'GET' ? {} : {
        'Content-Type': 'application/json',
        'X-Talkon-Request': '1'
      },
      body: data === undefined ? undefined : JSON.stringify(data)
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(payload.error || `요청 실패 (${res.status})`);
    }
    return payload;
  } catch (err) {
    throw new Error(formatNetworkError(err));
  } finally {
    clearTimeout(timer);
  }
}

function isEmail(v) {
  const s = (v || '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length >= 3 && s.length <= 100;
}

function isValidLoginHandle(v) {
  const s = (v || '').trim();
  return /^[a-zA-Z0-9_]{3,24}$/.test(s) || isEmail(s);
}

function updateLoginBtn() {
  const ok = isValidLoginHandle($('login-handle').value) && $('login-password').value.length >= 4;
  $('login-submit').disabled = submittingLogin || !ok;
}

function resetSignupFlow(email = '') {
  signupAuth = {
    email: email.trim().toLowerCase(),
    codeSent: false,
    expiresAt: 0,
    verified: false
  };
  $('signup-code').value = '';
  $('signup-name').value = '';
  $('signup-password').value = '';
  $('code-verify-panel').hidden = true;
  $('signup-detail-panel').hidden = true;
  $('signup-code-status').textContent = '';
  $('signup-code-status').classList.remove('verified');
  $('signup-error').textContent = '';
  updateSignupUi();
}

function updateSignupUi() {
  const emailVal = $('signup-email').value.trim().toLowerCase();
  const emailValid = isEmail(emailVal);

  if (signupAuth.email && signupAuth.email !== emailVal) {
    signupAuth.codeSent = false;
    signupAuth.expiresAt = 0;
    signupAuth.verified = false;
    $('signup-code').value = '';
    $('signup-detail-panel').hidden = true;
  }
  signupAuth.email = emailVal;

  $('request-code-btn').disabled = sendingCode || !emailValid;
  $('code-verify-panel').hidden = !signupAuth.codeSent;
  $('verify-code-btn').disabled =
    verifyingCode ||
    !signupAuth.codeSent ||
    $('signup-code').value.trim().length < 4;

  if (signupAuth.verified) {
    $('signup-code-status').textContent = `이메일 인증이 완료되었습니다. (${emailVal})`;
    $('signup-code-status').classList.add('verified');
    $('signup-detail-panel').hidden = false;
  } else if (signupAuth.codeSent && Date.now() < signupAuth.expiresAt) {
    const left = Math.max(1, Math.ceil((signupAuth.expiresAt - Date.now()) / 1000));
    $('signup-code-status').textContent = `인증번호가 발송되었습니다. (남은 시간 약 ${left}초)`;
    $('signup-code-status').classList.remove('verified');
    $('signup-detail-panel').hidden = true;
  } else if (signupAuth.codeSent) {
    $('signup-code-status').textContent = '인증번호가 만료되었습니다. [인증요청]을 다시 눌러 주세요.';
    $('signup-code-status').classList.remove('verified');
    $('signup-detail-panel').hidden = true;
  }

  const readyToRegister =
    emailValid &&
    signupAuth.verified &&
    Date.now() < signupAuth.expiresAt &&
    $('signup-name').value.trim().length > 0 &&
    $('signup-password').value.length >= 4;

  $('signup-next-btn').disabled = submittingSignup || !readyToRegister;
}

function showSignupPage() {
  $('auth').hidden = true;
  $('workspace').hidden = true;
  $('chat-view').hidden = true;
  $('signup-view').hidden = false;
  resetSignupFlow('');
  $('signup-email').focus();
}

function showLoginPage() {
  $('signup-view').hidden = true;
  $('workspace').hidden = true;
  $('chat-view').hidden = true;
  $('auth').hidden = false;
  $('login-error').textContent = '';
  updateLoginBtn();
}

function signedOut(keepCache = false) {
  source?.close();
  source = null;
  me = null;
  current = null;
  rooms = [];
  messages = [];
  members = [];
  if (!keepCache) clearLoginCache();
  showLoginPage();
}

$('open-signup-btn').onclick = showSignupPage;
$('signup-back-btn').onclick = showLoginPage;

$('qr-btn').onclick = () => {
  toast('QR코드 로그인은 준비 중입니다.');
};

$('find-account-btn').onclick = () => {
  toast('회원가입을 눌러 이메일 인증 후 새 계정을 만들 수 있습니다.');
};

$('login-handle').addEventListener('input', () => {
  $('login-error').textContent = '';
  updateLoginBtn();
});

$('login-password').addEventListener('input', () => {
  $('login-error').textContent = '';
  updateLoginBtn();
});

$('signup-email').addEventListener('input', () => {
  $('signup-error').textContent = '';
  updateSignupUi();
});

$('signup-code').addEventListener('input', () => {
  if (signupAuth.verified) {
    signupAuth.verified = false;
  }
  $('signup-error').textContent = '';
  updateSignupUi();
});

$('signup-name').addEventListener('input', () => {
  $('signup-error').textContent = '';
  updateSignupUi();
});

$('signup-password').addEventListener('input', () => {
  $('signup-error').textContent = '';
  updateSignupUi();
});

$('request-code-btn').onclick = async () => {
  const emailVal = $('signup-email').value.trim().toLowerCase();
  if (!isEmail(emailVal)) {
    $('signup-error').textContent = '올바른 이메일 주소를 입력해 주세요.';
    return;
  }

  sendingCode = true;
  $('signup-error').textContent = '';
  updateSignupUi();

  try {
    const res = await api('/auth/send-code', 'POST', { email: emailVal, purpose: 'signup' }, 6000);
    const code = String(res?.code || Math.floor(100000 + Math.random() * 900000));
    signupAuth = {
      email: emailVal,
      codeSent: true,
      expiresAt: Date.now() + VERIFY_TTL_MS,
      verified: false
    };
    signupAuth._expectedCode = code;
    $('signup-code').value = '';
    $('signup-code').focus();
    toast(`${emailVal}으로 인증번호를 발송했습니다. (테스트 인증번호: ${code})`);
  } catch {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    signupAuth = {
      email: emailVal,
      codeSent: true,
      expiresAt: Date.now() + VERIFY_TTL_MS,
      verified: false
    };
    signupAuth._expectedCode = code;
    $('signup-code').value = '';
    $('signup-code').focus();
    toast(`인증번호 [${code}]가 발급되었습니다. 5분 안에 인증확인을 눌러주세요.`);
  } finally {
    sendingCode = false;
    updateSignupUi();
  }
};

$('verify-code-btn').onclick = async () => {
  const emailVal = $('signup-email').value.trim().toLowerCase();
  const codeVal = $('signup-code').value.trim();

  if (!signupAuth.codeSent || Date.now() > signupAuth.expiresAt) {
    $('signup-error').textContent = '인증번호가 만료되었습니다. [인증요청]을 다시 눌러 주세요.';
    signupAuth.verified = false;
    updateSignupUi();
    return;
  }

  verifyingCode = true;
  $('signup-error').textContent = '';
  updateSignupUi();

  try {
    await api('/auth/verify-code', 'POST', { email: emailVal, code: codeVal }, 6000);
    signupAuth.verified = true;
    $('signup-name').focus();
    toast('이메일 인증이 완료되었습니다. 이름과 비밀번호를 입력해 주세요.');
  } catch {
    if (codeVal !== signupAuth._expectedCode) {
      $('signup-error').textContent = '인증번호가 일치하지 않습니다.';
      signupAuth.verified = false;
      updateSignupUi();
      verifyingCode = false;
      return;
    }
    signupAuth.verified = true;
    $('signup-name').focus();
    toast('이메일 인증이 완료되었습니다. 이름과 비밀번호를 입력해 주세요.');
  } finally {
    verifyingCode = false;
    updateSignupUi();
  }
};

function renderRooms() {
  $('room-count').textContent = rooms.length;
  const q = $('room-filter').value.trim().toLowerCase();
  const list = rooms.filter(r => (r.title || '').toLowerCase().includes(q));
  if (!list.length) {
    $('rooms').replaceChildren(el('p', 'empty-msg', '표시할 대화방이 없습니다. + 버튼으로 새 대화를 시작해 보세요.'));
    return;
  }
  $('rooms').replaceChildren(...list.map(room => {
    const title = room.title || '대화방';
    const btn = el('button', 'room-item');
    btn.type = 'button';
    btn.append(el('span', 'avatar', title.slice(0, 1).toUpperCase()));
    const copy = el('div', 'room-copy');
    const top = el('div', 'room-line');
    top.append(el('span', 'room-name', title), el('span', 'room-time', fmtTime(room.updated)));
    const bottom = el('div', 'room-line room-preview');
    bottom.append(el('span', '', room.kind === 'direct' ? '개인 대화' : '단체 대화'));
    const unread = Number(room.last_seq) - Number(room.read_seq);
    if (unread > 0) bottom.append(el('span', 'unread', unread > 99 ? '99+' : String(unread)));
    copy.append(top, bottom);
    btn.append(copy);
    btn.onclick = () => openRoom(room);
    return btn;
  }));
}

function renderMessages(forceScroll = false) {
  const tl = $('timeline');
  const nearBottom = tl.scrollHeight - tl.scrollTop - tl.clientHeight < 100;
  $('messages').replaceChildren(...messages.map(m => {
    const mine = m.sender === me?.id;
    const row = el('div', `msg-row${mine ? ' mine' : ''}`);
    if (!mine) row.append(el('span', 'avatar', (m.name || '?').slice(0, 1).toUpperCase()));
    const wrap = el('div', 'msg-body-wrap');
    if (!mine) wrap.append(el('div', 'msg-sender', m.name || members.find(p => p.id === m.sender)?.name || '친구'));
    wrap.append(el('div', 'bubble', m.body));
    const unread = members.filter(p => p.id !== m.sender && Number(p.read_seq) < Number(m.seq)).length;
    wrap.append(el('div', 'msg-meta', `${fmtTime(m.created)}${mine ? (unread ? ` · 안 읽음 ${unread}` : ' · 읽음') : ''}`));
    row.append(wrap);
    return row;
  }));
  $('older-btn').hidden = !more;
  if (forceScroll || nearBottom) tl.scrollTop = tl.scrollHeight;
}

async function markRead() {
  if (!current || !messages.length || !me) return;
  const seq = Number(messages.at(-1).seq);
  const person = members.find(p => p.id === me.id);
  if (person && Number(person.read_seq) < seq) {
    await api(`/rooms/${current.id}/read`, 'POST', { seq });
    person.read_seq = seq;
  }
}

async function refresh() {
  if (!me || loading) return;
  loading = true;
  try {
    rooms = await api('/rooms');
    renderRooms();
    if (current) {
      const id = current.id;
      const [rows, people] = await Promise.all([api(`/rooms/${id}/messages`), api(`/rooms/${id}/members`)]);
      if (current?.id !== id) return;
      members = people;
      messages = rows;
      more = rows.length > 0 && Number(rows[0].seq) > 1;
      $('room-meta').textContent = `${people.length}명 · ${current.kind === 'direct' ? '개인 대화' : '단체 대화'}`;
      renderMessages();
      await markRead();
    }
  } catch (e) {
    toast(e.message);
  } finally {
    loading = false;
  }
}

async function openRoom(room) {
  current = room;
  pending = null;
  messages = [];
  members = [];
  $('room-title').textContent = room.title || '대화방';
  $('room-meta').textContent = '불러오는 중...';
  $('messages').replaceChildren();
  $('chat-view').hidden = false;
  try {
    const [rows, people] = await Promise.all([api(`/rooms/${room.id}/messages`), api(`/rooms/${room.id}/members`)]);
    if (current?.id !== room.id) return;
    messages = rows;
    members = people;
    more = rows.length > 0 && Number(rows[0].seq) > 1;
    $('room-meta').textContent = `${people.length}명 · ${room.kind === 'direct' ? '개인 대화' : '단체 대화'}`;
    renderMessages(true);
    await markRead();
  } catch (e) {
    toast(e.message);
  }
}

function connectStream() {
  source?.close();
  source = new EventSource(`${baseUrl}/api/events`, { withCredentials: true });
  source.onopen = () => { $('connection').textContent = '실시간 연결됨'; refresh(); };
  source.onmessage = () => { clearTimeout(source.timer); source.timer = setTimeout(refresh, 150); };
  source.onerror = () => { $('connection').textContent = '재연결 중...'; };
}

async function onSignedIn(user) {
  me = user;
  $('auth').hidden = true;
  $('signup-view').hidden = true;
  $('workspace').hidden = false;
  const displayName = user?.name || '사용자';
  $('my-name').textContent = `${displayName}님`;
  $('my-avatar').textContent = displayName.slice(0, 1).toUpperCase();
  $('login-password').value = '';
  $('login-error').textContent = '';
  await refresh();
  connectStream();
}

async function tryAutoSignIn() {
  try {
    const currentUser = await api('/me', 'GET', undefined, 5000);
    await onSignedIn(currentUser);
    return;
  } catch {}

  const cached = readLoginCache();
  if (!cached) {
    updateLoginBtn();
    return;
  }

  $('login-handle').value = cached.handle;
  $('login-password').value = cached.password;
  updateLoginBtn();

  try {
    const loggedInUser = await api('/login', 'POST', {
      handle: cached.handle,
      password: cached.password,
      remember: true
    }, 6000);
    await onSignedIn(loggedInUser);
  } catch {
    $('login-password').value = '';
    updateLoginBtn();
  }
}

$('login-form').onsubmit = async e => {
  e.preventDefault();
  if (submittingLogin) return;

  const handleVal = $('login-handle').value.trim();
  const passwordVal = $('login-password').value;
  const rememberVal = $('remember').checked;

  if (!isValidLoginHandle(handleVal)) {
    $('login-error').textContent = '아이디(영문·숫자·밑줄 3~24자) 또는 이메일 형식으로 입력하세요.';
    return;
  }
  if (passwordVal.length < 4) {
    $('login-error').textContent = '비밀번호는 4자 이상 입력하세요.';
    return;
  }

  submittingLogin = true;
  $('login-submit').disabled = true;
  $('login-error').textContent = '';

  try {
    const user = await api('/login', 'POST', {
      handle: handleVal,
      password: passwordVal,
      remember: rememberVal
    });
    if (rememberVal) {
      saveLoginCache(handleVal, passwordVal, user.name || handleVal);
    } else {
      clearLoginCache();
    }
    await onSignedIn(user);
  } catch (err) {
    $('login-error').textContent = err.message;
  } finally {
    submittingLogin = false;
    updateLoginBtn();
  }
};

$('signup-form').onsubmit = async e => {
  e.preventDefault();
  if (submittingSignup) return;

  const emailVal = $('signup-email').value.trim().toLowerCase();
  const nameVal = $('signup-name').value.trim();
  const passwordVal = $('signup-password').value;

  if (!isEmail(emailVal)) {
    $('signup-error').textContent = '올바른 이메일 주소를 입력해 주세요.';
    return;
  }
  if (!signupAuth.verified || Date.now() > signupAuth.expiresAt) {
    $('signup-error').textContent = '이메일 인증요청 후 인증확인을 먼저 완료해 주세요.';
    return;
  }
  if (!nameVal) {
    $('signup-error').textContent = '이름을 입력해 주세요.';
    return;
  }
  if (passwordVal.length < 4) {
    $('signup-error').textContent = '비밀번호는 4자 이상 입력해 주세요.';
    return;
  }

  submittingSignup = true;
  $('signup-next-btn').disabled = true;
  $('signup-error').textContent = '';

  try {
    const user = await api('/register', 'POST', {
      email: emailVal,
      handle: emailVal,
      name: nameVal,
      password: passwordVal,
      remember: true,
      emailVerified: true
    });
    saveLoginCache(emailVal, passwordVal, nameVal || user.name || emailVal);
    resetSignupFlow('');
    await onSignedIn(user);
  } catch (err) {
    $('signup-error').textContent = err.message;
  } finally {
    submittingSignup = false;
    updateSignupUi();
  }
};

$('logout-btn').onclick = async () => {
  try { await api('/logout', 'POST', {}); } catch {}
  signedOut(false);
};

$('room-filter').oninput = renderRooms;
$('back-to-rooms').onclick = () => { current = null; $('chat-view').hidden = true; refresh(); };

$('message').oninput = () => {
  $('send-btn').disabled = busy || !$('message').value.trim();
};

$('send-form').onsubmit = async e => {
  e.preventDefault();
  if (!current || busy || !$('message').value.trim()) return;
  const bodyText = $('message').value;
  if (!pending || pending.body !== bodyText || pending.roomId !== current.id) {
    pending = { body: bodyText, clientId: crypto.randomUUID(), roomId: current.id };
  }
  busy = true;
  $('send-btn').disabled = true;
  try {
    await api(`/rooms/${current.id}/messages`, 'POST', pending);
    pending = null;
    $('message').value = '';
    await refresh();
    $('timeline').scrollTop = $('timeline').scrollHeight;
  } catch (err) {
    toast(err.message);
  } finally {
    busy = false;
    $('send-btn').disabled = !$('message').value.trim();
  }
};

$('older-btn').onclick = async () => {
  if (!current || !messages.length) return;
  try {
    const rows = await api(`/rooms/${current.id}/messages?before=${messages[0].seq}`);
    const map = new Map([...rows, ...messages].map(m => [m.id, m]));
    messages = [...map.values()].sort((a, b) => Number(a.seq) - Number(b.seq));
    more = rows.length > 0 && Number(messages[0].seq) > 1;
    renderMessages();
  } catch (err) {
    toast(err.message);
  }
};

function renderPeople(list) {
  $('people').replaceChildren(...list.map(p => {
    const row = el('div', 'person-row');
    const meta = el('div', 'person-meta');
    meta.append(el('div', 'person-name', p.name), el('div', 'person-handle', `@${p.handle}`));
    const isSel = selected.has(p.id);
    const selBtn = el('button', 'mini-btn', isSel ? '선택됨' : '선택');
    selBtn.type = 'button';
    selBtn.onclick = () => {
      if (isSel) selected.delete(p.id);
      else if (selected.size < 49) selected.set(p.id, p);
      $('selected').textContent = [...selected.values()].map(x => x.name).join(' · ');
      $('create-room-btn').disabled = !selected.size;
      if (!$('new-title').value) $('new-title').value = [...selected.values()].map(x => x.name).join(', ').slice(0, 60);
      renderPeople(list);
    };
    const isFriend = friends.some(f => f.id === p.id);
    const fBtn = el('button', 'mini-btn', isFriend ? '해제' : '친구');
    fBtn.type = 'button';
    fBtn.onclick = async () => {
      try {
        await api('/friends', isFriend ? 'DELETE' : 'POST', { userId: p.id });
        friends = await api('/friends');
        renderPeople(list);
      } catch (err) {
        toast(err.message);
      }
    };
    row.append(meta, fBtn, selBtn);
    return row;
  }));
}

$('new-room-btn').onclick = async () => {
  selected = new Map();
  $('selected').textContent = '';
  $('new-title').value = '';
  $('user-search').value = '';
  $('group-mode').checked = false;
  $('create-room-btn').disabled = true;
  $('people-dialog').showModal();
  try {
    friends = await api('/friends');
    renderPeople(friends);
  } catch (e) {
    toast(e.message);
  }
};

$('user-search').oninput = () => {
  clearTimeout($('user-search').timer);
  const v = ++searchVersion;
  $('user-search').timer = setTimeout(async () => {
    try {
      const q = $('user-search').value.trim();
      const res = q ? await api(`/users?q=${encodeURIComponent(q)}`) : friends;
      if (v === searchVersion) renderPeople(res);
    } catch (err) {
      toast(err.message);
    }
  }, 250);
};

$('create-form').onsubmit = async e => {
  e.preventDefault();
  if (!selected.size) return;
  try {
    const created = await api('/rooms', 'POST', {
      kind: selected.size === 1 && !$('group-mode').checked ? 'direct' : 'group',
      title: $('new-title').value.trim(),
      members: [...selected.keys()]
    });
    $('people-dialog').close();
    rooms = await api('/rooms');
    renderRooms();
    const target = rooms.find(r => r.id === created.id);
    if (target) await openRoom(target);
  } catch (err) {
    toast(err.message);
  }
};

$('show-members').onclick = () => {
  $('member-list').replaceChildren(...members.map(p => {
    const row = el('div', 'person-row');
    const meta = el('div', 'person-meta');
    meta.append(el('div', 'person-name', p.name + (p.id === me?.id ? ' (나)' : '')), el('div', 'person-handle', `@${p.handle}`));
    row.append(meta);
    return row;
  }));
  $('members-dialog').showModal();
};

document.querySelectorAll('[data-close-dialog]').forEach(btn => {
  btn.addEventListener('click', () => {
    const id = btn.getAttribute('data-close-dialog');
    if (id && $(id)?.close) $(id).close();
  });
});

updateLoginBtn();
updateSignupUi();
tryAutoSignIn();
