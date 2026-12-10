const emptyState = () => ({books:[{name:'기본 단어장',words:[]}],progress:{},batches:[]});
const blankProgress = () => ({done:[],seconds:0,attempts:[]});
const clone = value => JSON.parse(JSON.stringify(value));
const bookKey = book => book.name.toLowerCase();
const wordKey = ([term,meaning]) => JSON.stringify([term.toLowerCase(),meaning]);
const attemptKey = attempt => JSON.stringify([attempt.at,attempt.correct]);
export function readLoginId(input) {
  const id = input.replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g,'').trim();
  const name = id.normalize('NFKC').replace(/\s+/g,'');
  return /^[가-힣]{2,20}$/.test(name) ? {id:name,korean:true} : {id:id.toLowerCase(),korean:false};
}
const normalize = state => ({
  books: state && state.books && state.books.length ? state.books : emptyState().books,
  progress: (state && state.progress) || {},
  batches: (state && state.batches) || []
});

function mergeList(base, local, remote, key) {
  const old = new Set(base.map(key));
  const desired = new Set(local.map(key));
  const result = new Map(remote.filter(value => !old.has(key(value)) || desired.has(key(value)))
    .map(value => [key(value),value]));
  for (const value of local) {
    const id = key(value);
    if (!old.has(id) && !result.has(id)) result.set(id,value);
  }
  return [...result.values()];
}

export function mergeState(base, local, remote) {
  const merged = clone(normalize(remote));
  for (const book of local.books) {
    const name = bookKey(book);
    const previous = base.books.find(entry => bookKey(entry) === name);
    const destination = merged.books.find(entry => bookKey(entry) === name);
    if (destination) {
      destination.words = mergeList((previous && previous.words) || [],book.words,destination.words,wordKey);
    } else {
      merged.books.push(clone(book));
    }
  }
  for (const [index,entry] of Object.entries(local.progress)) {
    const previous = base.progress[index] || blankProgress();
    const destination = merged.progress[index] || blankProgress();
    merged.progress[index] = {
      done: mergeList(previous.done,entry.done,destination.done,Number).sort((a,b) => a-b),
      seconds: destination.seconds + Math.max(0,entry.seconds - previous.seconds),
      attempts: mergeList(previous.attempts,entry.attempts,destination.attempts,attemptKey)
        .sort((a,b) => a.at.localeCompare(b.at))
    };
  }
  return merged;
}

const config = typeof window !== 'undefined' && window.classroomConfig;
if (config && config.url && config.publishableKey) {
  start().catch(() => {
    byId('loginMessage').textContent = '로그인 서버에 연결하지 못했어요. 잠시 뒤 페이지를 다시 열어 주세요.';
  });
}

async function start() {
  const app = byId('learningApp');
  const nav = document.querySelector('nav');
  const login = byId('loginPanel');
  const teacherTab = byId('teacherTab');
  const loginMessage = byId('loginMessage');
  const cloudStatus = byId('cloudStatus');
  const accountActions = byId('accountActions');
  const changePassword = byId('changePassword');
  const deviceState = clone({books,progress});
  const url = new URL(config.url);
  const cloudKey = 'ebs-classroom:' + url.origin;
  const studentTest = new URLSearchParams(location.search).get('student-test') === '1';
  const authStorageKey = studentTest ? 'ebs-student-login-test' : 'sb-' + url.hostname.split('.')[0] + '-auth-token';
  const teacherCacheKey = cloudKey + ':teacher-preview';
  let activeSession;
  let roster = [];
  let authVersion = 0;

  app.hidden = true;
  nav.hidden = true;
  byId('reportTab').hidden = true;
  login.hidden = false;
  loginMessage.textContent = '수업 계정을 확인하는 중이에요.';
  const {createClient} = window.supabase;
  const client = createClient(url.origin,config.publishableKey,{
    auth:{persistSession:!studentTest,detectSessionInUrl:!studentTest,storageKey:authStorageKey}
  });
  if (studentTest) {
    login.querySelector('h1').textContent = '학생 로그인 확인';
  }

  function writeCache(session) {
    try {
      localStorage.setItem(session.cacheKey,JSON.stringify({base:session.base,local:session.local,pending:session.pending}));
    } catch {
      cloudStatus.textContent = '이 기기에 임시 저장하지 못했어요. 인터넷이 연결된 상태에서 동기화해 주세요.';
    }
  }

  function applyState(state) {
    const currentBook = books[selectedBook];
    const name = currentBook && currentBook.name;
    const oldBooks = JSON.stringify(books);
    const passage = currentPassage();
    const previous = progress[passage];
    const oldDone = JSON.stringify((previous && previous.done) || []);
    books = clone(state.books);
    progress = clone(state.progress);
    selectedBook = Math.max(0,books.findIndex(book => book.name === name));
    if (oldBooks !== JSON.stringify(books)) renderBooks();
    const current = progress[passage];
    if (passage !== null && oldDone !== JSON.stringify((current && current.done) || [])) {
      byId('count').textContent = progressLabel(currentPassage());
      document.querySelectorAll('#sentences .mark').forEach((button,index) => {
        const done = record(currentPassage()).done.includes(index);
        button.textContent = done ? '✓ 해석 완료' : '해석 완료 표시';
        button.setAttribute('aria-pressed',done);
      });
    }
    if (!byId('report').hidden) renderDashboard();
  }

  async function readState(session) {
    const {data,error} = await client.from('classroom_learning').select('revision,state')
      .eq('user_id',session.id).maybeSingle();
    if (error) throw error;
    return {revision:(data && data.revision) || 0,state:normalize(data && data.state)};
  }

  function queueSync(session) {
    if (session.timer || session !== activeSession) return;
    session.timer = setTimeout(() => {
      session.timer = 0;
      void sync(session);
    },3500);
  }

  function sync(session) {
    if (!session || session !== activeSession) return Promise.resolve(false);
    if (session.inFlight) return session.inFlight;
    session.inFlight = syncOnce(session).finally(() => { session.inFlight = null; });
    return session.inFlight;
  }

  async function syncOnce(session) {
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const remote = await readState(session);
        if (session !== activeSession) return false;
        const dirty = JSON.stringify(session.local) !== JSON.stringify(session.base);
        if (!session.pending && dirty) {
          session.pending = {id:crypto.randomUUID(),local:clone(session.local)};
          writeCache(session);
        }
        const batch = session.pending;
        let serverState = remote.state;
        if (batch && !remote.state.batches.includes(batch.id)) {
          serverState = mergeState(session.base,batch.local,remote.state);
          serverState.batches = [...serverState.batches.slice(-127),batch.id];
          const {data,error} = await client.rpc('save_classroom_learning',{
            expected_revision:remote.revision,new_state:serverState
          });
          if (error) throw error;
          if (session !== activeSession) return false;
          if (!data) continue;
        }
        session.local = batch ? mergeState(batch.local,session.local,serverState) : clone(serverState);
        session.base = clone(serverState);
        session.pending = null;
        applyState(session.local);
        writeCache(session);
        cloudStatus.textContent = '계정에 동기화됐어요.';
        if (JSON.stringify(session.local) !== JSON.stringify(session.base)) queueSync(session);
        return true;
      }
      throw new Error('Concurrent update');
    } catch {
      if (session === activeSession) {
        cloudStatus.textContent = '서버에 연결하지 못했어요. 연결이 돌아오면 동기화를 다시 시도합니다.';
      }
      return false;
    }
  }

  function startStudent(userId) {
    let cached = {};
    const cacheKey = cloudKey + ':' + userId;
    try { cached = JSON.parse(localStorage.getItem(cacheKey)) || {}; } catch {}
    const session = {id:userId,cacheKey,base:normalize(cached.base),local:normalize(cached.local),pending:cached.pending};
    activeSession = session;
    applyState(session.local);
    showSection('study');
    app.hidden = false;
    nav.hidden = false;
    cloudStatus.hidden = false;
    cloudStatus.textContent = '계정 기록을 불러오는 중이에요.';
    byId('bookHint').textContent = '같은 계정으로 로그인하면 다른 기기에서 복습할 수 있어요.';
    window.classroomSave = () => {
      session.local = clone({books,progress,batches:session.local.batches});
      writeCache(session);
      cloudStatus.textContent = '동기화 대기 중';
      queueSync(session);
    };
    const importer = byId('importDevice');
    const importedKey = cacheKey + ':imported';
    importer.hidden = !deviceState.books.some(book => book.words.length) &&
      !Object.values(deviceState.progress).some(entry => entry.done.length || entry.seconds || entry.attempts.length);
    try { if (localStorage.getItem(importedKey)) importer.hidden = true; } catch {}
    importer.onclick = () => {
      if (!confirm('현재 브라우저에 있던 학습 기록을 이 학생 계정에 추가할까요?')) return;
      const merged = mergeState(emptyState(),deviceState,session.local);
      applyState(merged);
      window.classroomSave();
      importer.hidden = true;
      try { localStorage.setItem(importedKey,'yes'); } catch {}
    };
    void sync(session);
  }

  function showStudentReport() {
    const student = roster[Number(byId('studentList').value)];
    const details = byId('teacherDetails');
    replaceContent(details);
    if (!student) return;
    const rows = [];
    const tally = {done:0,total:0,seconds:0,attempts:[]};
    orderedPassageIds.forEach(index => {
      const {sentences} = passages[index];
      const entry = (student.progress && student.progress[index]) || blankProgress();
      const done = Array.isArray(entry.done) ? entry.done.length : 0;
      const seconds = Number.isFinite(entry.seconds) ? entry.seconds : 0;
      const attempts = Array.isArray(entry.attempts) ? entry.attempts.filter(attempt =>
        attempt && Array.isArray(attempt.correct) && attempt.correct.length === skillNames.length) : [];
      tally.done += done;
      tally.total += sentences.length;
      tally.seconds += seconds;
      if (attempts.length) tally.attempts.push(attempts[attempts.length - 1]);
      const row = element('tr');
      row.append(element('th','',passageLabel(index)),
        ...[done + '/' + sentences.length,formatTime(seconds),formatScore(attempts[0]),
          formatScore(attempts[attempts.length - 1]),String(attempts.length)].map(value => element('td','',value)));
      rows.push(row);
    });
    const skills = tally.attempts.length ? skillNames.map((skill,index) => {
      const correct = tally.attempts.filter(attempt => attempt.correct[index]).length;
      return skill + ' ' + Math.round(100 * correct / tally.attempts.length) + '%';
    }).join(' · ') : '확인 문제 응시 기록 없음';
    const table = element('table');
    const head = table.createTHead().insertRow();
    for (const label of ['지문','완료 문장','활동 시간','첫 점수','최근 점수','응시 횟수']) {
      const heading = element('th','',label);
      heading.scope = 'col';
      head.append(heading);
    }
    table.createTBody().append(...rows);
    const wrapper = element('div','report-table');
    wrapper.append(table);
    details.append(element('h2','',student.display_name),element('p','',
      '완료 ' + tally.done + '/' + tally.total + '문장 · 활동 ' + formatTime(tally.seconds)),
      element('p','',skills),wrapper);
  }

  async function loadRoster() {
    const version = authVersion;
    byId('rosterMessage').textContent = '학생 기록을 불러오는 중이에요.';
    const {data,error} = await client.rpc('classroom_report');
    if (version !== authVersion || teacherTab.hidden) return;
    if (error) {
      byId('rosterMessage').textContent = '학생 기록을 불러오지 못했어요. 새로고침해 주세요.';
      return;
    }
    const selected = byId('studentList').value;
    roster = data || [];
    replaceContent(byId('studentList'),...roster.map(({display_name},index) => new Option(display_name,index)));
    if (roster[Number(selected)]) byId('studentList').value = selected;
    byId('rosterMessage').textContent = roster.length ? '반 학생 ' + roster.length + '명' : '이 반에 등록된 학생이 없어요.';
    showStudentReport();
  }

  async function showAccount(session) {
    const version = ++authVersion;
    if (activeSession && session && activeSession.id === session.user.id) return;
    if (activeSession && activeSession.timer) clearTimeout(activeSession.timer);
    activeSession = null;
    delete window.classroomSave;
    app.hidden = true;
    nav.hidden = true;
    teacherTab.hidden = true;
    byId('teacherPanel').hidden = true;
    replaceContent(byId('teacherDetails'));
    replaceContent(byId('studentList'));
    roster = [];
    login.hidden = false;
    accountActions.hidden = true;
    changePassword.hidden = true;
    cloudStatus.hidden = true;
    if (byId('passwordDialog').open) byId('passwordDialog').close();
    loginMessage.textContent = session ? '수업 권한을 확인하는 중이에요.' : '';
    if (!session) return;
    accountActions.hidden = false;
    byId('accountName').textContent = '';
    const {data,error} = await client.from('classroom_members').select('display_name,role')
      .eq('user_id',session.user.id).maybeSingle();
    if (version !== authVersion) return;
    if (error || !data) {
      loginMessage.textContent = error ? '수업 권한을 확인하지 못했어요. 다시 로그인해 주세요.' : '아직 반에 등록되지 않은 계정입니다. 선생님에게 알려 주세요.';
      return;
    }
    byId('accountName').textContent = data.display_name;
    login.hidden = true;
    if (data.role === 'teacher') {
      changePassword.hidden = false;
      let previewState;
      const previewKey = teacherCacheKey + ':' + session.user.id;
      try { previewState = JSON.parse(localStorage.getItem(previewKey)); } catch {}
      teacherTab.hidden = false;
      showSection('study');
      applyState(normalize(previewState));
      window.classroomSave = () => {
        try { localStorage.setItem(previewKey,JSON.stringify({books,progress})); } catch {}
      };
      byId('importDevice').hidden = true;
      byId('bookHint').textContent = '선생님이 저장한 단어는 이 브라우저에 저장돼요.';
      app.hidden = false;
      nav.hidden = false;
      await loadRoster();
    } else {
      startStudent(session.user.id);
    }
  }

  const loginId = byId('loginId');
  let composingName = false;
  loginId.addEventListener('compositionstart',() => { composingName = true; });
  loginId.addEventListener('compositionend',() => { composingName = false; });
  loginId.addEventListener('blur',() => { composingName = false; });
  loginId.addEventListener('keydown',event => {
    if (event.key === 'Enter' && (composingName || event.isComposing || event.keyCode === 229)) {
      event.preventDefault();
    }
  });
  byId('classroomLogin').onsubmit = async event => {
    event.preventDefault();
    const submit = event.currentTarget.querySelector('button');
    const {id:username,korean} = readLoginId(loginId.value);
    const password = byId('loginPassword').value;
    submit.disabled = true;
    loginMessage.textContent = '로그인 중이에요.';
    try {
      let email = username.includes('@') ? username : username + '@' + config.loginDomain;
      if (korean) {
        const {data,error} = await client.rpc('classroom_student_login',{student_alias:username});
        if (error) {
          loginMessage.textContent = '이름을 확인하지 못했어요. 잠시 뒤 다시 시도하거나 영문 아이디로 로그인해 주세요.';
          return;
        }
        if (!data) {
          loginMessage.textContent = '등록된 이름을 찾지 못했어요. 이름의 철자를 확인하거나 영문 아이디로 로그인해 주세요.';
          return;
        }
        email = data;
      }
      const {data,error} = await client.auth.signInWithPassword({email,password});
      if (error) {
        const message = '로그인할 수 없어요. 아이디와 비밀번호를 확인해 주세요.';
        const method = korean ? '이름을 확인했어요. ' : '';
        const code = studentTest && error.code ? ' (' + error.code + ')' : '';
        loginMessage.textContent = method + message + code;
        return;
      }
      byId('loginPassword').value = '';
      await showAccount(data.session);
    } catch {
      loginMessage.textContent = '로그인 서버에 연결하지 못했어요.';
    } finally {
      submit.disabled = false;
    }
  };

  function withDeadline(operation,milliseconds) {
    let timer;
    const deadline = new Promise(resolve => { timer = setTimeout(() => resolve(null),milliseconds); });
    return Promise.race([operation,deadline]).finally(() => clearTimeout(timer));
  }

  const logout = byId('logout');
  logout.onclick = async () => {
    if (logout.disabled) return;
    logout.disabled = true;
    cloudStatus.hidden = false;
    cloudStatus.textContent = '로그아웃 중이에요.';
    try {
      captureTime();
      if (activeSession) await withDeadline(sync(activeSession),1500);
      const result = await withDeadline(client.auth.signOut({scope:'local'}),4000);
      if (result && !result.error) {
        await showAccount(null);
        return;
      }
    } catch {
      // The server or this browser may interrupt the request.
    } finally {
      logout.disabled = false;
    }
    try {
      if (!studentTest) {
        localStorage.removeItem(authStorageKey);
        localStorage.removeItem(authStorageKey + '-code-verifier');
      }
      await showAccount(null);
      location.reload();
    } catch {
      cloudStatus.hidden = false;
      cloudStatus.textContent = '로그아웃하지 못했어요. 다시 눌러 주세요.';
    }
  };
  changePassword.onclick = () => {
    if (changePassword.hidden || accountActions.hidden) return;
    byId('passwordForm').reset();
    byId('passwordMessage').textContent = '';
    byId('passwordDialog').showModal();
  };
  byId('cancelPassword').onclick = () => byId('passwordDialog').close();
  byId('passwordForm').onsubmit = async event => {
    event.preventDefault();
    if (changePassword.hidden || accountActions.hidden) return;
    const {error} = await client.auth.updateUser({password:byId('newPassword').value});
    byId('passwordMessage').textContent = error ? '비밀번호를 저장하지 못했어요.' : '비밀번호를 변경했어요.';
    if (!error) byId('passwordForm').reset();
  };
  byId('reloadRoster').onclick = loadRoster;
  byId('studentList').onchange = showStudentReport;
  window.addEventListener('online',() => void sync(activeSession));
  document.addEventListener('visibilitychange',() => {
    if (!document.hidden) void sync(activeSession);
  });
  setInterval(() => {
    if (!document.hidden && activeSession) void sync(activeSession);
  },45000);
  client.auth.onAuthStateChange((event,session) => {
    if (event === 'INITIAL_SESSION' || event === 'SIGNED_OUT') setTimeout(() => {
      byId('classroomLogin').querySelector('button').disabled = false;
      void showAccount(session);
    },0);
  });
}
