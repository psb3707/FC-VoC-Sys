/* S2 접수 패널 (docs/06-ui-spec.md 4절, REQ-IN-01~09, REQ-MD-01/02, REQ-PV-01).
   기능 없는 화면(프론트 단계): 데이터는 ApiClient(=fixtures)만 읽고, 저장·타이머·실제 마스킹은 없다.
   화면 안에 시안 조절 버튼은 없다(ADR-016). 모든 상태는 주소 # 뒤 키로만 바꾼다(06번 11절, 시연 주소 목록).
   S1 키(role, user, popup, notice, demo)에 더해
     panel=intake          패널 열림
     step=problem|review|receipt|assistant   일반 접수 및 AI 문의. 숫자 단계는 실험·기존 시연용
     mode=A|B              A: AI 끔(5단계 없음, 6단계는 저장용 마스킹 결과만) / B: AI 켬 (기본 B)
     known=off             알려진 오류 단계(0) 끔 (S5 실험 재사용용)
     llm=ok|slow|fail      AI 응답: 정상 / 늦음(로딩에서 멈춤) / 실패(규칙 되묻기)
     case=defect|customer|usage|blocked   예시 사례(고정 응답 선택). 값이 바뀌면 칸을 그 사례로 다시 채운다
     alert=blocked         입력 차단 경고 표시
   열린 채로 mode·llm·case·role 이 주소에서 바뀌면 받아 둔 응답을 버리고 새로 받는다(syncKeys).
   panel 값은 하나라서 S3(panel=known, js/known-panel.js)와 동시에 열리지 않는다. */
(function () {
  'use strict';
  var A = window.ApiClient;
  var H = window.SfaHash;
  var $ = function (id) { return document.getElementById(id); };
  var THINKING_MS = 380, STREAM_TICK_MS = 32;
  var inspection = /[?&](?:selftest|compare)=1(?:&|$)/.test(location.search);
  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  function motionEnabled() { return !inspection && !reducedMotion.matches; }

  var STEP_TITLE = {
    '0': '알려진 오류 확인', '1': '저절로 붙는 정보', '2': '고객 관련 여부', '3': '업무와 문제 고르기',
    '4': '한 줄로 적기', '5': 'AI가 몇 가지 여쭤봐요', '6': 'AI에게 전달되는 내용', '7': '확인하고 보내기'
  };
  var END_TITLE = { metoo: '나도 겪었어요 – 끝', usage: '사용 방법 안내', done: '접수 끝' };
  var ICON_BY_CODE = {
    LOGIN: 'i-key', SUBSCRIPTION: 'i-pen', CUSTOMER_LOOKUP: 'i-user', DESIGN: 'i-doc', CONTRACT_LOOKUP: 'i-search', ETC: 'i-menu',
    NOT_SHOWN: 'i-eye', CANNOT_PROCEED: 'i-stop', WRONG_SCREEN: 'i-swap', WRONG_INPUT: 'i-keyboard', HOW_TO: 'i-help'
  };
  var TYPE_LABEL = { USAGE: '사용법 문의', DEFECT: '전산 오류', IMPROVEMENT: '개선 요청', UNCLASSIFIED: '아직 정하지 않음' };
  var DEFECT_STATUS = {
    RECEIVED: '접수', REPRODUCED: '문제 확인', CAUSE_FOUND: '원인 파악', WORKAROUND: '임시조치',
    FIX_PLANNED: '수정 예정', RESOLVED: '해결', WONT_FIX: '수정하지 않음'
  };
  var GRADE = {
    IMMEDIATE: ['즉시', '바로 IT 담당에게 넘겨요'],
    NORMAL: ['일반', '영업팀이 먼저 임시로 조치하고 매주 살펴봐요'],
    BATCH: ['모아서', '비슷한 의견과 모아 매달 살펴봐요']
  };
  var DEPT = {
    SUBSCRIPTION_IT: '청약업무팀 + IT', CUSTOMER_IT: '고객관리팀 + IT', LOGIN_SUPPORT: '영업지원팀',
    SALES_SUPPORT: '영업지원팀', DESIGN_SUPPORT: '상품설계지원팀', CONTRACT_IT: '계약관리팀 + IT'
  };
  var DETECT_LABEL = { RRN: '주민등록번호', ACCOUNT: '계좌번호', CARD: '카드번호' };
  var ATTR_LABEL = { contractStatus: '계약 상태', productGroup: '상품 종류', lastChange: '최근 변경', channel: '청약 경로' };

  /* 예시 입력 (모두 가상). 단계로 바로 갈 때 빈 칸을 채운다 */
  var SAMPLES = {
    defect: { customer: 'no', business: 'SUBSCRIPTION', symptom: 'WRONG_SCREEN', oneLine: '서명 알림톡을 누르면 세미나 초대장 화면이 떠요',
      answers: { device_path: '휴대폰 알림톡', key_condition: '네', steps: '매번 나요' } },
    customer: { customer: 'yes', customerNo: 'C-90001', business: 'CUSTOMER_LOOKUP', symptom: 'NOT_SHOWN',
      oneLine: '한가람(가상) 고객님 가입내역이 안 보여요', answers: { other_customers: '아니요' } },
    usage: { customer: 'no', business: 'LOGIN', symptom: 'HOW_TO', oneLine: '비밀번호를 바꾸는 방법을 모르겠어요', answers: {} },
    blocked: { customer: 'no', business: 'CUSTOMER_LOOKUP', symptom: 'NOT_SHOWN',
      oneLine: '주민번호 ○○○○○○-○○○○○○○ 로 찾았는데 안 나와요', answers: {} }
  };

  var meta = null, ctx = null, known = [], users = [], suggestions = [], supportLine = null;
  var assistant = null, assistantReturn = 'problem', quick;
  var form, res, lastStep = null, opener = null, booted = false, lastKeys = null;

  function blank() {
    form = { customer: null, customerNo: '', business: null, symptom: null, oneLine: '', answers: {},
      onBehalf: '', edit: null, typeOverride: null, fromAssistant: false, err: '' };
    res = { preview: null, session: null, refined: null, report: null, meToo: null };
  }
  blank();
  function invalidate() { res.preview = res.session = res.refined = res.report = null; form.edit = null; }

  /* ---- 작은 도우미 ---- */
  function el(tag, attrs, kids) {
    var e = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'cls') e.className = v; else if (k === 'text') e.textContent = v; else e.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (k) {
      if (k == null || k === false) return;
      e.appendChild(typeof k === 'string' || typeof k === 'number' ? document.createTextNode(String(k)) : k);
    });
    return e;
  }
  function icon(id) {
    var ns = document.querySelector('svg').namespaceURI;
    var s = document.createElementNS(ns, 'svg');
    var u = document.createElementNS(ns, 'use');
    s.setAttribute('aria-hidden', 'true');
    u.setAttribute('href', '#' + id);
    s.appendChild(u);
    return s;
  }
  function successMark() {
    return el('span', { cls: 'pn-ico is-ok pn-success-mark', 'aria-hidden': 'true' }, [icon('i-check')]);
  }
  function btn(cls, label, act, extra) {
    var a = { type: 'button', cls: cls, 'data-act': act, 'data-fk': 'act:' + act };   // 다시 그려도 포커스 유지
    Object.keys(extra || {}).forEach(function (k) { a[k] = extra[k]; });
    return el('button', a, [].concat(label));
  }
  function note(kind, ico, title, text) {
    return el('div', { cls: 'pn-note' + (kind ? ' ' + kind : '') }, [icon(ico), el('div', null, [title ? el('b', null, [title]) : null, text])]);
  }
  function rows(list) {
    return el('dl', { cls: 'pn-rows' }, list.filter(Boolean).map(function (r) {
      return el('div', null, [el('dt', null, [r[0]]), el('dd', null, [].concat(r[1]))]);   // 값은 글 또는 [글, 출처 요소]
    }));
  }
  function fmtWhen(iso) {
    return parseInt(iso.slice(5, 7), 10) + '월 ' + parseInt(iso.slice(8, 10), 10) + '일 ' + iso.slice(11, 16);
  }
  function fmtDate(iso) { return parseInt(iso.slice(5, 7), 10) + '월 ' + parseInt(iso.slice(8, 10), 10) + '일'; }
  function labelOf(list, code) { var x = (list || []).filter(function (i) { return i.code === code; })[0]; return x ? x.label : ''; }
  /* [고객]·[전화]·[주소]·K-01 같은 가린 자리를 눈에 띄게 (계산 없이 표시만) */
  function maskSpan(text) {
    var out = el('span');
    String(text || '').split(/(\[[^\]]+\]|K-\d+)/).forEach(function (part) {
      if (!part) return;
      out.appendChild(/^(\[[^\]]+\]|K-\d+)$/.test(part) ? el('span', { cls: 'pn-mask' }, [part]) : document.createTextNode(part));
    });
    return out;
  }

  /* ---- 상태 ---- */
  function read() {
    var st = H.read();
    st.mode = st.mode === 'A' ? 'A' : 'B';
    if (['ok', 'slow', 'fail'].indexOf(st.llm) < 0) st.llm = 'ok';
    return st;
  }
  function go(patch) {
    var before = location.hash;
    H.update(patch);
    if (location.hash === before) render();
  }
  function seqOf(st) {
    return ['0', '1', '2', '3', '4', '5', '6', '7'].filter(function (s) {
      if (s === '0' && st.known === 'off') return false;
      if (form.fromAssistant && (s === '5' || s === '6')) return false;
      return !(s === '5' && st.mode === 'A');
    });
  }
  function assistantEnabled(st) { return st.mode === 'B' && st.known !== 'off'; }
  function caseOf(st) {
    if (st['case'] && SAMPLES[st['case']]) return st['case'];
    if (st.step === 'usage' && !form.business) return 'usage';   // 주소로 사용법 끝 화면을 바로 연 경우
    if (form.customer === 'yes') return 'customer';
    if (form.symptom === 'HOW_TO') return 'usage';
    return 'defect';
  }
  function syncFixture(st) { A.setProto({ 'case': caseOf(st), llm: st.llm === 'fail' ? 'fail' : 'ok' }); }
  function prefill(c) {
    var s = SAMPLES[c] || SAMPLES.defect;
    form.customer = s.customer; form.customerNo = s.customerNo || ''; form.business = s.business; form.symptom = s.symptom;
    form.oneLine = s.oneLine; form.answers = JSON.parse(JSON.stringify(s.answers || {}));
  }
  function stepIndex(st, step) { var q = seqOf(st); var i = q.indexOf(step); return i; }
  function isAfter(step, ref) { return /^\d$/.test(step) && parseInt(step, 10) > parseInt(ref, 10); }
  function proxyUser(st) {
    var me = users.filter(function (u) { return u.id === st.user && u.role === st.role; })[0] ||
      users.filter(function (u) { return u.role === st.role; })[0];
    return me;
  }

  /* 단계에 필요한 고정 응답을 미리 받아 둔다 (주소로 바로 열어도 같은 화면) */
  function ensure(st) {
    var step = st.step, chain = Promise.resolve();
    if (form.fromAssistant) return chain;
    // 주소로 바로 연 경우에만 빈 칸을 예시로 채운다 (클릭으로 따라갈 때는 채우지 않음).
    // 4단계 이후는 3단계 검사를 거쳐야 오므로 업무가 비어 있으면 주소로 건너뛴 것: 첫 화면이 아니어도 채운다.
    if (!form.business) {
      var deep = isAfter(step, '3') || step === 'done' || step === 'usage';
      if (deep || (!booted && st['case'] && (step === '2' || step === '3'))) {
        prefill(caseOf(st));
        if (booted) invalidate();   // 빈 값으로 받아 둔 응답은 버린다
      }
    }
    syncFixture(st);
    var needPreview = isAfter(step, '4') || step === 'done' || step === 'usage';
    if (needPreview && !res.preview) chain = chain.then(function () { return A.postIntakePreview(req(st)).then(function (p) { res.preview = p; }); });
    var aiStep = st.mode === 'B' && (isAfter(step, '4') || step === 'done' || step === 'usage');
    var waiting = step === '5' && st.llm === 'slow';
    chain = chain.then(function () {
      if (res.preview && res.preview.blocked && needPreview) return;
      if (aiStep && !waiting && !res.session) return A.postIntakeSession(req(st)).then(function (s) { res.session = s; });
    });
    chain = chain.then(function () {
      var s = res.session;
      if (!s || !(isAfter(step, '5') || step === 'done') || res.refined || !(s.questions || []).length) return;
      return A.postAnswers(s.sessionId, { answers: answersList(s), oneLine: res.preview && res.preview.maskedText || form.oneLine }).then(function (r) { res.refined = r; });
    });
    chain = chain.then(function () {
      if (step === 'done' && !res.report) return A.postReport(reportReq(st)).then(function (r) { res.report = r; });
      if (step === 'metoo' && !res.meToo && known.length) return A.postMeToo(known[0].id, { reporterId: reporterId(st) }).then(function (r) { res.meToo = r; });
    });
    return chain;
  }
  function req(st) {
    return { mode: st.mode, business: form.business, symptom: form.symptom, oneLine: form.oneLine,
      source: form.fromAssistant ? 'ASSISTANT' : null,
      customerRelated: form.customer === 'yes', customerNo: form.customer === 'yes' ? form.customerNo : null };
  }
  function answersList(s) {
    return (s.questions || []).map(function (q) { return { slot: q.slot, answer: form.answers[q.slot] || '' }; });
  }
  function reporterId(st) {
    var me = proxyUser(st);
    return form.onBehalf || (me ? me.id : null);
  }
  function aiTicket() { return (res.refined && res.refined.ticket) || (res.session && res.session.ticket) || null; }
  function aiClass() { return (res.refined && res.refined.classification) || (res.session && res.session.classification) || null; }
  function llmOutcome() { return (res.refined && res.refined.llmOutcome) || (res.session && res.session.llmOutcome) || null; }
  function editOf(st) {
    if (form.edit) return form.edit;
    var t = st.mode === 'B' ? aiTicket() : null, c = st.mode === 'B' ? aiClass() : null;
    var masked = res.preview && res.preview.maskedText || form.oneLine;
    form.edit = {
      title: t ? t.title : labelOf(meta.businesses, form.business) + ' · ' + labelOf(meta.symptoms, form.symptom),
      summary: t ? t.symptomSummary : masked,
      steps: t ? (t.stepsToReproduce || []).join('\n') : '',
      type: form.typeOverride || (c ? c.type : 'UNCLASSIFIED')
    };
    return form.edit;
  }
  function reportReq(st) {
    var e = editOf(st), me = proxyUser(st);
    return { mode: st.mode, reporterId: reporterId(st), submittedById: me ? me.id : null, kind: 'FULL',
      business: form.business, symptom: form.symptom, finalType: e.type, title: e.title, summary: e.summary,
      source: form.fromAssistant ? 'ASSISTANT' : null, llmOutcome: llmOutcome() };
  }

  /* ---- 화면 그리기 ---- */
  function render() {
    var st = read();
    var panel = $('intake-panel');
    var open = st.panel === 'intake';
    panel.hidden = !open;
    $('pn-scrim').hidden = !open;
    document.querySelector('[data-panel="intake"]').setAttribute('aria-expanded', String(open));
    if (!open || (!quick.steps.includes(st.step) && st.step !== 'assistant')) assistant = null;
    if (!open) {
      $('pn-assist-status').textContent = '';
      lastStep = null;
      lastKeys = null;
      return Promise.resolve();
    }
    syncKeys(st);
    var q = seqOf(st);
    if (st.step === 'assistant') {
      if (!assistantEnabled(st)) {
        go({ step: st.known === 'off' || assistantReturn === '0' ? q[0] : 'problem' });
        return Promise.resolve();
      }
      var key = assistantKey(st);
      if (!assistant || assistant.key !== key) {
        var initialText = assistantReturn === '0' ? '' : quick.questionSeed(st);
        assistant = { key: key, text: initialText, question: '', result: null, error: '', pending: false, streamStarted: null,
          history: [], turns: [], consult: null };
      }
      syncFixture(st);
      paint(st);
      return Promise.resolve();
    }
    if (quick.isStep(st.step)) {
      if (st.known === 'off') go({ step: '1' });
      else return Promise.resolve(quick.enter(st));
      return Promise.resolve();
    }
    if (form.fromAssistant && st.step === 'done' && !res.report) {
      go({ step: '7' });
      return Promise.resolve();
    }
    if (!st.step && st.known !== 'off') { go({ step: 'problem' }); return Promise.resolve(); }
    if (!st.step || (/^\d$/.test(st.step) && q.indexOf(st.step) < 0)) {
      var fix = !st.step ? q[0] : (q.filter(function (s) { return s > st.step; })[0] || q[q.length - 1]);
      go({ step: fix });
      return Promise.resolve();
    }
    if (st['case'] === 'blocked' && isAfter(st.step, '4')) { go({ step: '4', alert: 'blocked' }); return Promise.resolve(); }
    return ensure(st).then(function () {
      booted = true;
      var s = res.session;
      if (st.step === '5' && s && s.classification && s.classification.type === 'USAGE' && !form.typeOverride) {
        go({ step: 'usage' });   // 사용법으로 분류되면 안내 화면으로 (REQ-IN-07)
        return;
      }
      paint(st);
    });
  }

  /* 패널이 열린 채로 주소의 mode·llm·case·role 이 바뀌면(시연 주소로 바로 이동) 이전 응답을 버린다.
     case 가 새 값이면 칸을 그 사례로 다시 채운다. case 가 지워지는 경우(차단 경고 해제)는 적은 내용을 그대로 둔다. */
  function syncKeys(st) {
    var k = { mode: st.mode, llm: st.llm, 'case': st['case'] || '', role: st.role };
    var was = lastKeys;
    lastKeys = k;
    if (!was || !booted) return;
    if (k['case'] && k['case'] !== was['case']) { blank(); prefill(k['case']); return; }
    if (k.role !== was.role) form.onBehalf = '';
    if (k.mode !== was.mode || k.llm !== was.llm) { invalidate(); res.meToo = null; }
  }

  function paint(st) {
    var fk = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-fk');
    var caret = fk && document.activeElement.selectionStart;
    var asking = st.step === 'assistant', drafting = st.step === 'ai-draft', compact = quick.isStep(st.step);
    var mode = $('pn-mode-toggle');
    var canSwitch = assistantEnabled(st) && ((asking && assistantReturn !== '0') ||
      ((drafting || quick.steps.includes(st.step)) && quick.canSwitch()));
    mode.hidden = !canSwitch;
    mode.textContent = asking || drafting ? '일반 접수' : 'AI 모드';
    mode.setAttribute('data-act', drafting ? 'quick-draft-return' : asking ? 'leave-assistant' : 'assistant');
    $('intake-panel').classList.toggle('pq-mode-switch', canSwitch);
    $('intake-panel').classList.toggle('pq-wide', compact && st.step === 'review' && quick.isWide());
    paintProxy(st);
    $('pn-steps').hidden = asking || drafting;
    if (!asking && !drafting) paintSteps(st);
    var view = compact ? quick.view(st) : VIEWS[st.step] ? VIEWS[st.step](st) : { body: [el('p', null, ['알 수 없는 단계예요.'])], foot: [] };
    var body = $('pn-body'), entering = st.step !== lastStep;
    body.classList.toggle('pn-assist-enter', asking && entering && !assistant.pending && !assistant.result);
    body.classList.toggle('pn-receipt-enter', entering && ['receipt', 'metoo', 'done'].includes(st.step));
    var status = asking ? (assistant.pending || assistant.streamStarted !== null ? '답변을 준비하고 있어요.' :
      assistant.consult && ['guide', 'report'].indexOf(assistant.consult.stage) >= 0 ? 'AI가 확인할 내용을 여쭤보고 있어요.' :
      assistant.result ? '답변이 준비됐어요.' : '') : '';
    if ($('pn-assist-status').textContent !== status) $('pn-assist-status').textContent = status;
    body.innerHTML = '';
    view.body.forEach(function (n) { if (n) body.appendChild(n); });
    if (st.step === 'problem') quick.refreshAdvice();
    var foot = $('pn-foot');
    foot.innerHTML = '';
    foot.classList.toggle('pn-assist-foot', asking);
    view.foot.forEach(function (n) { if (n) foot.appendChild(n); });
    if (entering) {
      body.scrollTop = 0;
      var h = body.querySelector('h3');
      if (h && (!asking || assistant.streamStarted === null)) h.focus();
      lastStep = st.step;
    } else if (fk) {
      var back = document.querySelector('[data-fk="' + fk + '"]');
      if (back) { back.focus(); if (caret != null && back.setSelectionRange) try { back.setSelectionRange(caret, caret); } catch (e) { /* 선택 불가 입력 */ } }
    }
    if (asking && assistant.streamStarted !== null) streamReply(assistant);
  }

  function paintProxy(st) {
    var box = $('pn-proxy');
    var ended = ['metoo', 'usage', 'done', 'receipt'].indexOf(st.step) >= 0;
    box.hidden = st.role !== 'MANAGER' || ended;
    if (box.hidden) return;
    var me = proxyUser(st);
    var sel = $('pn-proxy-select');
    sel.innerHTML = '';
    sel.appendChild(el('option', { value: '' }, ['나 (' + (me ? me.name : '관리자') + ')']));
    // ADR-028 결정 2: 관리자는 같은 지점 FC만 대신 접수한다(ADR-025 G9 "지점 FC")
    users.filter(function (u) { return u.role === 'FC' && me && u.branchId === me.branchId; }).forEach(function (u) {
      sel.appendChild(el('option', { value: u.id }, [u.name + ' 대신 접수']));
    });
    sel.value = usesQuickForm(st) ? quick.onBehalf(st) : form.onBehalf;
  }

  function paintSteps(st) {
    var compact = quick.isStep(st.step);
    var q = compact ? quick.steps : seqOf(st), i = q.indexOf(st.step);
    var end = st.step === 'receipt' ? '접수 완료' : END_TITLE[st.step];
    var label = compact ? (st.step === 'problem' ? '문제 알리기' : '이렇게 전달할게요') : STEP_TITLE[st.step];
    // ADR-032: 빠른 접수 완료 화면은 진행 막대를 숨겨 핵심 정보·연락처를 첫 화면에 둔다
    var bar = $('pn-steps-text') && $('pn-steps-text').closest('.pn-steps');
    if (bar) bar.hidden = compact && st.step === 'receipt';
    var text = $('pn-steps-text');
    text.innerHTML = '';
    if (end) {
      text.appendChild(el('b', null, [end]));
    } else {
      text.appendChild(el('b', null, [(i + 1) + '단계']));
      text.appendChild(document.createTextNode(' / 전체 ' + q.length + '단계 · ' + (st.step === '6' && st.mode === 'A' ? '저장되는 내용' : label)));
    }
    var track = $('pn-track');
    track.innerHTML = '';
    q.forEach(function (s, k) {
      track.appendChild(el('li', { cls: end || k < i ? 'is-done' : k === i ? 'is-now' : null }));
    });
  }

  function footNav(st, primary, act, extra) {
    var q = seqOf(st), i = q.indexOf(st.step);
    return [i > 0 ? btn('pn-btn-2', '이전', 'back') : null, primary ? btn('pn-btn', primary, act, extra) : null];
  }
  function choice(cls, code, label, pressed, act, ico) {
    return el('li', null, [btn(cls, [ico ? el('span', { cls: 'pn-ico' }, [icon(ico)]) : null, el('span', null, [label]),
      el('span', { cls: 'pn-tick' }, [icon('i-check')])], act, { 'data-code': code, 'aria-pressed': String(!!pressed), 'data-fk': act + ':' + code })]);
  }
  function err() { return form.err ? el('p', { cls: 'pn-err', role: 'alert' }, [form.err]) : null; }

  var VIEWS = {
    '0': function (st) {
      var cards = known.map(function (k) {
        var plan = k.plannedFixDate ? ['고칠 예정', fmtDate(k.plannedFixDate)] : k.wontFixReasonText ? ['고치지 않는 이유', k.wontFixReasonText] : null;
        return el('li', { cls: 'pn-card' }, [
          el('p', { cls: 'pn-card-title' }, [k.title]),
          rows([['임시로 이렇게', k.workaround], plan, ['같은 신고', k.reportCount + '건']]),
          btn('pn-btn-out', '나도 겪었어요', 'metoo', { 'data-id': k.id, 'data-fk': 'metoo:' + k.id })
        ]);
      });
      return {
        body: [assistantEnabled(st) ? btn('pn-choice pn-assist-entry', [
          el('span', { cls: 'pn-ico' }, [icon('i-chat')]),
          el('span', null, [el('strong', null, ['AI에게 물어보기']),
            el('small', null, ['전산 사용법과 오류 처리 상황을 알려드려요'])]),
          icon('i-right')
        ], 'assistant') : null,
          el('h3', { tabindex: '-1' }, ['혹시 이 문제인가요?']),
          el('p', { cls: 'pn-lead' }, ['이미 알려진 오류예요. 같은 문제라면 "나도 겪었어요"만 누르면 끝나요.']),
          el('ul', { cls: 'pn-plain' }, cards)],
        foot: [btn('pn-btn', '다른 문제예요', 'next')]
      };
    },
    assistant: function () {
      var waiting = assistant.pending || assistant.streamStarted !== null;
      // ADR-032: 오류 문의 예시 3개(고르지 않아도 됨). 사용법 예시(0번)는 보이지 않고 번호는 그대로 둔다
      var questionList = el('ul', { cls: 'pn-chips pn-assist-suggestions', 'aria-label': '문의 예시' },
        suggestions.map(function (q, i) {
          return i === 0 && suggestions.length > 3 ? null : el('li', { style: '--pn-enter-index: ' + (i + 3) }, [btn('pn-chip', q, 'ask-suggestion', {
            'data-index': i, 'data-fk': 'suggestion:' + i
          })]);
        }));
      var c = assistant.consult;
      var initial = !assistant.pending && !assistant.result && !c && !assistant.question;
      var lastAi = assistant.turns.filter(function (t) { return t.who === 'ai'; }).pop();
      function turns(after) {
        return assistant.turns.filter(function (t) { return !!t.after === after; }).map(function (t) {
          return t.who === 'me' ? el('p', { cls: 'pn-assist-question' }, [t.text]) :
            el('p', { cls: 'pn-assist-ai', id: t === lastAi ? 'pn-assist-ask' : null, tabindex: t === lastAi ? '-1' : null }, [t.text]);
        });
      }
      return {
        body: [el('p', { cls: 'pn-assist-label' }, ['전산 접수 AI']),
          initial && !assistant.history.length ? el('h3', { tabindex: '-1' }, ['어떤 문제가 발생했나요?']) : null,
          initial && !assistant.history.length ? el('p', { cls: 'pn-lead' }, ['평소처럼 상황을 설명해 주세요. 필요한 정보는 함께 확인할게요.']) : null,
          initial && !assistant.history.length ? el('p', { cls: 'pn-help pn-assist-examples' }, ['예시 · 고르지 않고 바로 적어도 돼요']) : null,
          assistant.history.length ? el('div', { cls: 'pn-assist-history', role: 'group', 'aria-label': '앞의 대화' },
            assistant.history.flatMap(function (h) {
              return [el('p', { cls: 'pn-assist-question' }, ['내 질문 · ', h.question])].concat(h.turns.map(function (t) {
                return el('p', { cls: t.who === 'me' ? 'pn-assist-question' : 'pn-assist-ai' }, [t.text]);
              }), h.summary ? [el('p', { cls: 'pn-assist-ai' }, [h.summary])] : []);
            })) : null,
          initial && assistant.history.length ? el('h3', { tabindex: '-1' }, ['더 궁금한 점이 있으세요?']) : null,
          assistant.question ? el('p', { cls: 'pn-assist-question' }, ['내 질문 · ', assistant.question]) : null]
          .concat(turns(false), [
          c && c.stage === 'guide' ? checkChips(c) : null,
          assistant.pending ? el('div', { cls: 'pn-assist-thinking', 'aria-hidden': 'true' }, [
            el('span', { cls: 'pn-assist-dots' }, [el('i'), el('i'), el('i')]),
            '공개된 사례를 확인하고 있어요.']) : null,
          assistant.result ? answerCard(assistant.result) : initial ? questionList : null,
          // ADR-032: 첫 화면의 바로 접수·기존 전화 지원 경로(행동 줄이 길어 예시가 잘리지 않게 본문에 둔다. 전화 시스템 연결은 없음)
          initial && !assistant.history.length && assistantReturn !== '0' ? el('div', { cls: 'pn-assist-direct' }, [
            btn('pn-btn-2', '기다리지 않고 접수하기', 'assistant-direct'),
            supportLine ? el('p', { cls: 'pn-help pn-assist-phone' }, ['급하면 ' + supportLine.label + ' 업무용 내선 ' + supportLine.ext + '(가상)으로 전화해도 돼요.']) : null]) : null],
          !waiting ? turns(true) : [],
          // ADR-027: 결과 카드 뒤에는 결과 질문(임시 방법 결과 또는 업무 진행 어려움) → 담당자 확인용 항목 → 간편 알리기 확인
          [c && !waiting && c.stage === 'resume' ? answerChips('임시 방법 결과', window.IntakeFacts.OUTCOMES, OUTCOME_ANSWER, 'assistant-outcome') : null,
            c && !waiting && c.stage === 'support' ? answerChips('업무를 이어가기 어려운지', window.IntakeFacts.SUPPORT, SUPPORT_ANSWER, 'assistant-support') : null,
            c && !waiting && c.stage === 'report' ? checkChips(c) : null,
            c && !waiting && c.stage === 'quick' ? quickCard(c) : null]),
        // 간편 알리기 확인 중에는 질문 입력란을 숨겨 확인 카드가 첫 화면에 보이게 한다(ADR-027)
        foot: [el('p', { id: 'pn-assist-help', hidden: !!(c && c.stage === 'quick') }, ['고객 이름, 번호, 비밀번호는 입력하지 마세요.']),
          el('form', { cls: 'pn-assist-compose', id: 'pn-assist-form', hidden: !!(c && c.stage === 'quick') }, [
            el('input', { cls: 'pn-input', id: 'pn-assist-text', type: 'text', maxlength: '100', required: true,
              autocomplete: 'off', 'aria-label': '전산 문의 질문', 'aria-describedby': 'pn-assist-help',
              'data-fk': 'assistant-text', value: assistant.text, placeholder: '어떤 상황인지 적어 주세요',
              'aria-invalid': assistant.error ? 'true' : null, readonly: waiting }),
            el('button', { cls: (assistant.result || c) && !waiting ? 'pn-btn-2' : 'pn-btn',
              type: 'submit', disabled: waiting }, ['보내기'])]),
          assistant.error ? el('div', { cls: 'pn-err', role: 'alert' }, [assistant.error]) : null,
          // ADR-026: 되묻기 상담은 결과 확인을 마치면 주 버튼 하나로 접수 확인 화면에 간다.
          // ADR-027: 보조 버튼 [같은 오류로 간편 알리기] → 확인 카드에서 주 버튼 [같은 오류로 알리기]
          c && !waiting && c.stage === 'done' ? btn('pn-btn', '확인한 내용으로 접수하기', 'assistant-handoff') : null,
          c && !waiting && c.stage === 'done' && canQuick() ? btn('pn-btn-2', '같은 오류로 간편 알리기', 'assistant-quick') : null,
          c && !waiting && c.stage === 'quick' ? btn('pn-btn', c.saving ? '알리는 중…' : '같은 오류로 알리기', 'assistant-quick-confirm', { disabled: c.saving }) : null,
          c && !waiting && c.stage === 'quick' ? btn('pn-btn-2', '돌아가기', 'assistant-quick-back', { disabled: c.saving }) : null,
          c && !waiting && ['done', 'quick'].indexOf(c.stage) < 0 && assistantReturn !== '0' ? btn('pn-btn-2', '기다리지 않고 접수하기', 'assistant-direct') : null,
          c ? null :
            assistant.result && !waiting ? btn('pn-btn', '이 내용으로 문의 접수', 'assistant-handoff') : null,
          !c && assistant.pending && assistantReturn !== '0' ? btn('pn-btn-2', '기다리지 않고 접수하기', 'assistant-direct') : null,
          assistantReturn === '0' ? btn('pn-btn-2', '일반 접수로 돌아가기', 'leave-assistant') : null]
      };
    },
    '1': function (st) {
      var c = ctx || {};
      var from = c.reportedFrom || {};
      return {
        body: [el('h3', { tabindex: '-1' }, ['이 정보는 묻지 않아도 함께 보내져요']),
          el('p', { cls: 'pn-lead' }, [form.fromAssistant
            ? '질문을 한 줄 설명으로 옮겼어요. 접수하기 전에 내용을 확인하고 수정할 수 있어요.'
            : '따로 적지 않으셔도 돼요.']),
          el('div', { cls: 'pn-card' }, [rows([['화면', c.screenName || ''], ['기기·브라우저', from.device + ' · ' + from.browser],
            ['시각', c.occurredAt ? fmtWhen(c.occurredAt) : '']])]),
          st.mode === 'B' ? note('', 'i-info', null, '오류가 이 기기가 아닌 곳(예: 휴대폰)에서 났다면 뒤에서 여쭤볼게요.') : null],
        foot: footNav(st, '다음', 'next')
      };
    },
    '2': function (st) {
      var yes = form.customer === 'yes';
      return {
        body: [el('h3', { tabindex: '-1' }, [form.fromAssistant ? '특정 고객과 관련된 문의인가요?' : '고객과 관련된 오류인가요?']),
          el('p', { cls: 'pn-lead' }, [form.fromAssistant ? '특정 고객을 확인해야 하면 "예"를 눌러 주세요.'
            : '특정 고객을 조회하거나 처리하다가 생겼으면 "예"를 눌러 주세요.']),
          el('ul', { cls: 'pn-choices is-two' }, [
            choice('pn-choice', 'yes', '예, 고객 관련이에요', yes, 'customer', 'i-user'),
            choice('pn-choice', 'no', '아니요', form.customer === 'no', 'customer', 'i-doc')]),
          yes ? el('div', { cls: 'pn-field' }, [
            el('label', { 'for': 'pn-cust-no' }, ['고객번호']),
            el('input', { cls: 'pn-input', id: 'pn-cust-no', type: 'text', inputmode: 'numeric', autocomplete: 'off',
              value: form.customerNo, 'data-fk': 'custno', 'data-in': 'customerNo', 'aria-describedby': 'pn-cust-help' }),
            el('p', { cls: 'pn-help', id: 'pn-cust-help' }, [icon('i-shield'), el('span', null, [el('b', null, ['AI에는 보내지 않아요. ']),
              '담당자가 확인할 때만 쓰고, AI에게는 번호 대신 "K-01" 같은 표시로 바꿔 보내요.'])])]) : null,
          err()],
        foot: footNav(st, '다음', 'next')
      };
    },
    '3': function (st) {
      return {
        body: [el('h3', { tabindex: '-1' }, ['어떤 일을 하다가 생겼나요?']),
          el('p', { cls: 'pn-lead' }, ['업무와 문제를 하나씩 골라 주세요.']),
          el('h4', null, ['업무']),
          el('ul', { cls: 'pn-choices' }, meta.businesses.map(function (b) {
            return choice('pn-choice', b.code, b.label, form.business === b.code, 'business', ICON_BY_CODE[b.code] || 'i-menu');
          })),
          el('h4', null, ['어떤 문제인가요?']),
          el('ul', { cls: 'pn-choices' }, meta.symptoms.map(function (s) {
            return choice('pn-choice', s.code, s.label, form.symptom === s.code, 'symptom', ICON_BY_CODE[s.code] || 'i-menu');
          })),
          err()],
        foot: footNav(st, '다음', 'next')
      };
    },
    '4': function (st) {
      var blocked = st.alert === 'blocked';
      var dets = (res.preview && res.preview.detections) || [];
      if (!dets.length) dets = [{ type: 'RRN' }];   // 감지 결과가 없으면(차단 아닌 미리보기 재사용 등) 대표 예시로 표시
      var types = !blocked ? '' : dets.map(function (d) { return DETECT_LABEL[d.type] || d.type; }).join(', ');
      var blockTitle = form.fromAssistant ? '번호나 이메일처럼 보이는 내용이 있어요' : types + '처럼 보이는 숫자가 있어요';
      return {
        body: [el('h3', { tabindex: '-1' }, ['무슨 일이 있었는지 한 줄로 적어 주세요']),
          note('', 'i-shield', '이름·번호는 적지 마세요', '고객 이름, 전화번호, 주민등록번호, 계좌·카드번호는 빼고 적어 주세요.'),
          el('div', { cls: 'pn-field' }, [
            el('label', { 'for': 'pn-line' }, ['한 줄 설명']),
            el('input', { cls: 'pn-input', id: 'pn-line', type: 'text', maxlength: '100', autocomplete: 'off', value: form.oneLine,
              'data-fk': 'oneline', 'data-in': 'oneLine', 'aria-invalid': blocked ? 'true' : null,
              'aria-describedby': blocked ? 'pn-block' : 'pn-line-help' }),
            el('p', { cls: 'pn-help', id: 'pn-line-help' }, [el('span', null, ['예) 서명 알림톡을 누르면 다른 화면이 떠요'])])]),
          blocked ? el('div', { id: 'pn-block', role: 'alert' }, [note('pn-warn', 'i-alert', blockTitle,
            form.fromAssistant ? '해당 내용을 지우고 다시 적어 주세요.'
              : '보안을 위해 이 내용은 보내지도, 저장하지도 않았어요. 숫자를 지우고 다시 적어 주세요.')]) : null,
          err()],
        foot: footNav(st, '다음', 'next')
      };
    },
    '5': function (st) {
      var s = res.session;
      if (!s) {
        return {
          body: [el('div', { cls: 'pn-loading', role: 'status' }, [el('span', { cls: 'pn-spin', 'aria-hidden': 'true' }),
            el('h3', { tabindex: '-1' }, ['AI가 내용을 살펴보고 있어요']),
            el('p', { cls: 'pn-lead' }, ['잠시만 기다려 주세요. 오래 걸리면 기본 질문으로 넘어가요.'])])],
          foot: footNav(st, null)
        };
      }
      var qs = (s.questions || []).slice(0, 3);
      if (!qs.length) {
        return { body: [el('h3', { tabindex: '-1' }, ['더 여쭤볼 것은 없어요']),
          el('p', { cls: 'pn-lead' }, ['"다음"을 눌러 주세요.'])], foot: footNav(st, '다음', 'next') };
      }
      var cards = qs.map(function (qq, n) {
        var kids = [el('p', { cls: 'pn-card-title' }, [el('span', { cls: 'pn-q-no' }, ['질문 ' + (n + 1) + ' / ' + qs.length + ' · ']), qq.text])];
        if (qq.choices && qq.choices.length) {
          kids.push(el('ul', { cls: 'pn-chips', role: 'group', 'aria-label': qq.text }, qq.choices.map(function (c) {
            return el('li', null, [btn('pn-chip', c, 'answer', { 'data-slot': qq.slot, 'data-code': c,
              'aria-pressed': String(form.answers[qq.slot] === c), 'data-fk': 'ans:' + qq.slot + ':' + c })]);
          })));
        } else {
          kids.push(el('input', { cls: 'pn-input', type: 'text', maxlength: '80', 'aria-label': qq.text, autocomplete: 'off',
            value: form.answers[qq.slot] || '', 'data-fk': 'ans:' + qq.slot, 'data-in': 'answer', 'data-slot': qq.slot }));
          kids.push(el('p', { cls: 'pn-help' }, [el('span', null, ['이름·번호는 적지 마세요'])]));
        }
        return el('li', { cls: 'pn-card' }, kids);
      });
      return {
        body: [el('h3', { tabindex: '-1' }, ['몇 가지만 더 여쭤볼게요']),
          el('p', { cls: 'pn-lead' }, ['고르기 어려우면 "모르겠어요"를 눌러도 돼요.']),
          s.llmOutcome === 'FALLBACK' ? note('', 'i-info', '기본 질문이에요', 'AI 연결이 잠시 원활하지 않아 기본 질문으로 여쭤봐요. 접수는 그대로 이어져요.') : null,
          el('ul', { cls: 'pn-plain' }, cards)],
        foot: footNav(st, '다음', 'next')
      };
    },
    '6': function (st) {
      var p = res.preview || {};
      var attrs = (p.aiPayload && p.aiPayload.attributes) || {};
      var masked = (p.refKeys || []).length > 0 || /\[[^\]]+\]/.test(p.maskedText || '');
      var picked = labelOf(meta.businesses, form.business) + ' · ' + labelOf(meta.symptoms, form.symptom);
      if (st.mode === 'A') {
        return {
          body: [el('h3', { tabindex: '-1' }, ['이렇게 저장돼요']),
            el('p', { cls: 'pn-lead' }, ['이름·번호는 가려서 저장해요.']),
            masked ? note('', 'i-shield', '가려진 부분이 있어요', '이름은 [고객], 고객번호는 K-01 같은 표시로 바꿨어요.') : null,
            el('div', { cls: 'pn-card' }, [rows([['고른 것', picked], ['한 줄 설명', maskSpan(p.maskedText)],
              form.customer === 'yes' ? ['고객번호', maskSpan((p.refKeys || [])[0] || 'K-01')] : null])])],
          foot: footNav(st, '다음', 'next')
        };
      }
      var s = res.session || {};
      var qa = (s.questions || []).map(function (qq) { return [qq.text, form.answers[qq.slot] || '(답하지 않음)']; });
      var attrRows = Object.keys(attrs).filter(function (k) { return k !== 'ref'; }).map(function (k) {
        var v = attrs[k];
        return [ATTR_LABEL[k] || k, typeof v === 'object' ? v.type + ' (' + v.month.replace('-', '년 ') + '월)' : v];
      });
      var det = el('details', { cls: 'pn-details', open: masked ? true : null }, [
        el('summary', { 'data-fk': 'summary' }, [masked ? '전달되는 내용 (가려진 부분 있음)' : '전달되는 내용 보기']),
        rows([['고른 것', picked], ['한 줄 설명', maskSpan(p.aiPayload ? p.aiPayload.text : p.maskedText)]]
          .concat(attrs.ref ? [['고객', maskSpan(attrs.ref + ' (번호 대신 쓰는 표시)')]] : [])
          .concat(attrRows).concat(qa))]);
      return {
        body: [el('h3', { tabindex: '-1' }, ['AI에게는 이 내용만 전달돼요']),
          el('p', { cls: 'pn-lead' }, ['이름·번호는 가리고, 화면 사진은 보내지 않아요.']),
          masked ? note('', 'i-shield', '가려진 부분이 있어요', '이름은 [고객]으로, 고객번호는 K-01로 바꿔서 보내요. 고객번호 원래 값은 AI에 보내지 않아요.') : null,
          det],
        foot: footNav(st, '다음', 'next')
      };
    },
    '7': function (st) {
      var e = editOf(st), c = st.mode === 'B' ? aiClass() : null;
      var me = proxyUser(st);
      var who = form.onBehalf ? users.filter(function (u) { return u.id === form.onBehalf; })[0] : null;
      var typeBox;
      if (c) {
        typeBox = el('div', { cls: 'pn-field' }, [el('p', { cls: 'pn-label', id: 'pn-type-lbl' }, ['어떤 종류인가요?']),
          el('ul', { cls: 'pn-chips', role: 'group', 'aria-labelledby': 'pn-type-lbl' }, ['USAGE', 'DEFECT', 'IMPROVEMENT'].map(function (t) {
            return el('li', null, [btn('pn-chip', [TYPE_LABEL[t], t === c.type ? el('span', { cls: 'pn-tag' }, ['AI 제안']) : null], 'type',
              { 'data-code': t, 'aria-pressed': String(e.type === t), 'data-fk': 'type:' + t })]);
          }))]);
      } else {
        typeBox = el('div', { cls: 'pn-card' }, [rows([['종류', '아직 정하지 않음 – 담당자가 정해요']])]);
      }
      return {
        body: [el('h3', { tabindex: '-1' }, ['내용을 확인하고 보내 주세요']),
          el('p', { cls: 'pn-lead' }, ['고칠 곳이 있으면 바로 고쳐 주세요.']),
          llmOutcome() === 'FALLBACK' ? note('', 'i-info', null, 'AI 정리 없이 고른 내용으로 만들었어요. 담당자가 한 번 더 확인해요.') : null,
          el('div', { cls: 'pn-field' }, [el('label', { 'for': 'pn-t' }, ['제목']),
            el('input', { cls: 'pn-input', id: 'pn-t', type: 'text', value: e.title, 'data-fk': 'title', 'data-in': 'title' })]),
          el('div', { cls: 'pn-field' }, [el('label', { 'for': 'pn-s' }, ['무슨 일인지']),
            el('textarea', { id: 'pn-s', 'data-fk': 'summary', 'data-in': 'summary' }, [e.summary])]),
          e.steps ? el('div', { cls: 'pn-field' }, [el('label', { 'for': 'pn-r' }, ['다시 생기게 하는 순서']),
            el('textarea', { id: 'pn-r', 'data-fk': 'steps', 'data-in': 'steps' }, [e.steps])]) : null,
          typeBox, err(),
          st.role === 'MANAGER' ? el('div', { cls: 'pn-card' }, [rows([['누구의 신고', who ? who.name : (me ? me.name : '')],
            ['접수한 사람', me ? me.name : '']])]) : null],
        foot: footNav(st, '이대로 보내기', 'submit')
      };
    },
    metoo: function () {
      var k = known.filter(function (x) { return res.meToo && x.id === res.meToo.defectId; })[0] || known[0] || {};
      return {
        body: [el('div', { cls: 'pn-end' }, [successMark(),
          el('h3', { tabindex: '-1' }, ['신고 건수에 더했어요']),
          el('p', { cls: 'pn-lead' }, ['따로 적으실 것은 없어요.']),
          el('div', { cls: 'pn-card' }, [rows([['오류', k.title], ['같은 신고', (res.meToo ? res.meToo.reportCount : '') + '건'],
            ['임시로 이렇게', k.workaround]])]),
          note('', 'i-bell', null, '고쳐지거나 바뀌면 알림(종 모양)으로 알려드릴게요.')])],
        foot: [btn('pn-btn', '닫기', 'close')]
      };
    },
    usage: function (st) {
      var s = res.session || {};
      return {
        body: [el('div', { cls: 'pn-end' }, [el('span', { cls: 'pn-ico' }, [icon('i-help')]),
          el('h3', { tabindex: '-1' }, ['이렇게 해 보세요']),
          el('p', { cls: 'pn-lead' }, ['오류가 아니라 사용 방법 문의로 보여요. 안내만 드리고 접수는 마칠게요.']),
          el('div', { cls: 'pn-card' }, [el('p', null, [s.usageGuide || ''])]),
          st.mode === 'B' ? btn('pn-btn-out', '아니에요, 오류예요', 'not-usage') : null])],
        foot: [btn('pn-btn', '해결됐어요 · 닫기', 'close-usage')]
      };
    },
    done: function (st) {
      var r = res.report || {}, g = GRADE[r.grade];
      var me = proxyUser(st);
      var who = form.onBehalf ? users.filter(function (u) { return u.id === form.onBehalf; })[0] : null;
      return {
        body: [el('div', { cls: 'pn-end' }, [successMark(),
          el('h3', { tabindex: '-1' }, ['접수됐어요']),
          el('p', { cls: 'pn-lead' }, ['신고 번호 ' + (r.reportId || '')]),
          el('div', { cls: 'pn-card' }, [rows([['종류', TYPE_LABEL[r.type] || ''],
            ['처리 등급', g ? g[0] + ' – ' + g[1] : '없음'],
            ['담당 부서', form.fromAssistant ? '담당자가 확인해요' : DEPT[r.departmentCode] || ''],
            st.role === 'MANAGER' ? ['누구의 신고', who ? who.name : (me ? me.name : '')] : null])]),
          note('', 'i-bell', null, '진행 상황은 알림(종 모양)과 "알려진 오류·내 신고" 탭에서 볼 수 있어요.')])],
        foot: [btn('pn-btn', '닫기', 'close')]
      };
    }
  };

  function answerCard(result) {
    var d = result.defect, heading, detail;
    if (result.outcome === 'GUIDANCE') {
      heading = '이렇게 해 보세요';
    } else if (d) {
      heading = d.status === 'RESOLVED' ? '해결된 유사 사례가 있어요' :
        d.status === 'WONT_FIX' ? '공개된 유사 사례가 있어요' : '비슷한 문제가 아직 처리 중이에요';
      // ADR-025: 지금 할 일과 근본 수정을 나눠 보이고, 같은 결함인지는 담당자가 확인한다고 알린다
      detail = el('div', null, [
        window.NoticeTracks.view(d, { after: result.blockedNote && assistant.consult ? helpPath(result) : null }),
        el('p', { cls: 'pn-lead' }, ['비슷해 보이는 공개 사례예요. 내 문제와 같은지는 담당자가 확인해요.'])]);
    } else {
      heading = result.outcome === 'UNAVAILABLE' ? '지금은 사례를 확인하기 어려워요' : '안내할 만한 유사 사례를 찾지 못했어요';
    }
    var streaming = assistant.streamStarted !== null;
    return el('article', { cls: 'pn-card pn-assist-result', 'aria-busy': String(streaming),
      'aria-labelledby': streaming ? null : 'pn-assist-answer' }, [
      el('div', { id: 'pn-assist-reply', 'aria-hidden': streaming ? 'true' : null }, [
        el('span', { cls: 'pn-tag' }, [TYPE_LABEL[result.type] || '담당자 확인 필요']),
        el('h3', { id: 'pn-assist-answer', tabindex: '-1' }, [heading]),
        d ? el('p', { cls: 'pn-card-title' }, [d.title, ' · ', el('span', { cls: 'pn-nowrap' }, [d.id])]) : null,
        detail,
        // 승인 안내문은 임시 방법과 같은 말이라 두 갈래 표시와 겹치면 빼고, 해결 안내·사용법 안내만 보인다(ADR-025)
        result.guidance && (!d || d.status === 'RESOLVED') ? el('p', null, [result.guidance]) : null]),
      !streaming ? el('ul', { cls: 'pn-chips' }, [
        assistantReturn !== '0' && !assistant.consult ? el('li', null, [btn('pn-chip', 'AI와 접수 초안 만들기', 'assistant-draft')]) : null,
        assistant.consult && ['resume', 'support', 'quick'].indexOf(assistant.consult.stage) >= 0 ? null :
          el('li', null, [btn('pn-chip', '다른 질문하기', 'assistant-reset')])]) : null
    ]);
  }

  /* ---- ADR-026·027 한 상담 되묻기 ----
     consult = { result, checks, facts:{KEY: code}, outcome, support, revealed, saving, error,
                 stage: guide(안내에 필요한 항목) | resume·support(결과 질문) | report(담당자 확인용) | done | quick(간편 알리기 확인) }.
     페이지 메모리에만 둔다 */
  var OUTCOME_ANSWER = { RESUMED: '네, 진행했어요', STILL: '아직 안 돼요', UNKNOWN: '지금은 확인할 수 없어요' };
  var SUPPORT_ANSWER = { YES: '네, 진행이 어려워요', NO: '아니요, 기다릴 수 있어요', UNKNOWN: '잘 모르겠어요' };
  var SUPPORT_REPLY = {
    YES: '업무를 이어가기 어려운 상황을 접수에 남길게요. 담당자가 확인하면 알림과 내 문의로 알려 드려요.',
    NO: '알겠어요. 접수해 두시면 처리 경과를 알려 드려요.',
    UNKNOWN: '확인 전이어도 접수할 수 있어요.'
  };
  function answerChips(label, pairs, names, act) {
    return el('ul', { cls: 'pn-chips pn-assist-answers', 'aria-label': label }, pairs.map(function (pair) {
      return el('li', null, [btn('pn-chip', names[pair[0]], act, { 'data-code': pair[0] })]);
    }));
  }
  /* B: 승인된 임시조치가 없을 때 사람의 도움을 받을 수 있는 경로. 이 시안에서 확인된 것만 쓴다(가상 연락처·처리 보장 없음) */
  function helpPath(result) {
    return el('div', { cls: 'pn-assist-blocked' }, [
      el('p', null, [result.blockedNote]),
      el('details', { cls: 'pn-details pq-details', 'data-help-path': '' }, [
        el('summary', null, ['사람의 도움을 받을 수 있는 경로']),
        el('ul', { cls: 'pn-plain pq-details-body' }, [
          el('li', null, ['접수하면 담당 창구' + (result.department ? '(' + result.department + ')' : '') + '가 확인하고, 처리 경과를 알림과 내 문의로 알려 드려요.']),
          el('li', null, ['고객님이 기다리고 계시면 접수할 때 긴급 사정과 전화 연락 희망을 남길 수 있어요.']),
          el('li', null, ['이 화면에서 바로 전화·메신저로 연결하지는 않아요. 처리 시간도 아직 정해지지 않았어요.']),
          el('li', null, ['본인확인을 건너뛰거나 고객 정보를 다른 방법으로 받아 두지 마세요.'])])])]);
  }
  function canQuick() {
    var c = assistant && assistant.consult;
    return !!(c && c.result.defect && c.result.defect.status !== 'RESOLVED' && usesQuickForm(read()) && assistantReturn !== '0');
  }
  /* 조사 "와/과": 결함 제목 끝 글자 받침으로 */
  function wa(word) { var c = word.charCodeAt(word.length - 1) - 0xac00; return c >= 0 && c < 11172 && c % 28 ? '과' : '와'; }
  /* 간편 알리기 확인 카드: 함께 남길 허용 코드만 보인다 */
  function quickCard(c) {
    var F = window.IntakeFacts, d = c.result.defect, h = consultHandoff(assistant), list = [];
    if (F.isDevice(h.facts.DEVICE)) list.push(['오류가 난 기기', F.deviceLabel(h.facts.DEVICE)]);
    Object.keys(F.CONDITIONS).forEach(function (key) {
      if (h.facts[key]) list.push([F.CONDITIONS[key].label, F.conditionLabel(key, h.facts[key])]);
    });
    if (h.facts.CUSTOMER_WAITING === 'YES') list.push(['업무 영향', '고객 상담 중']);
    if (h.workaroundState) list.push(['임시조치', F.workaroundLabel(h.workaroundState) + (h.outcome ? ' · ' + F.outcomeLabel(h.outcome) : '')]);
    if (h.support) list.push(['업무 상황', F.supportLabel(h.support)]);
    var card = el('article', { cls: 'pn-card pn-assist-quick', 'aria-labelledby': 'pn-assist-quick-title' }, [
      el('p', { cls: 'pn-card-title', id: 'pn-assist-quick-title', tabindex: '-1' }, ['「' + d.title + '」' + wa(d.title) + ' 같은 오류로 알릴까요?']),
      list.length ? rows(list) : null,
      el('p', { cls: 'pn-lead' }, ['같은 오류인지 직접 확인한 뒤 눌러 주세요. 대화 내용과 고객 정보는 남기지 않아요. 처리 경과는 알림과 내 문의로 알려 드려요.']),
      c.error ? el('p', { cls: 'pn-err', role: 'alert' }, [c.error]) : null]);
    card.setAttribute('data-quick-confirm', '');
    return card;
  }
  var OUTCOME_REPLY = {
    RESUMED: '업무를 이어가셨네요. 오류 자체는 아직 고쳐지지 않았어요. 접수해 두시면 수정 소식을 알려 드려요.',
    STILL: '시도한 방법을 접수에 함께 남길게요. 급하면 접수할 때 전화 연락을 요청할 수 있어요.',
    UNKNOWN: '확인 전이어도 접수할 수 있어요. 결과는 나중에 내 문의에서 알려 주셔도 돼요.'
  };
  function nextCheck(c, stage) {
    stage = stage || c.stage;
    return c.checks.find(function (q) { return q.stage === stage && !c.facts[q.key]; }) || null;
  }
  function checkChips(c) {
    var q = nextCheck(c);
    return q ? el('ul', { cls: 'pn-chips pn-assist-answers', 'aria-label': q.text }, q.choices.map(function (choice) {
      return el('li', null, [btn('pn-chip', choice.label, 'assistant-check', { 'data-key': q.key, 'data-code': choice.code })]);
    })) : null;
  }
  function focusAssistant(id) {
    return render().then(function () { var t = $(id); if (t) t.focus(); });
  }
  /* 안내에 필요한 항목(guide)을 마치면 비슷한 사례 결과를 먼저 보이고, 결과 질문 → 담당자 확인용 항목(report) 순서로 묻는다(ADR-027 결정 3) */
  function revealConsult(session) {
    var c = session.consult, workaround = c.result.defect && c.result.defect.workaround;
    session.turns.push({ who: 'ai', text: workaround ? '알려주신 증상과 비슷한 사례가 있어요. 지금 해볼 방법을 안내해 드릴게요.'
      : '비슷한 오류가 현재 확인 중이에요. 아직 확인된 해결 방법은 없어서 담당자에게 상황을 전달할게요.' });   // ADR-032 문구(접수는 FC가 누른다)
    c.revealed = true;
    if (c.result.resumeQuestion) {
      c.stage = 'resume';
      session.turns.push({ who: 'ai', after: true, text: c.result.resumeQuestion });
    } else if (c.result.supportQuestion) {
      c.stage = 'support';
      session.turns.push({ who: 'ai', after: true, text: c.result.supportQuestion });
    } else {
      afterResult(session);
    }
    session.result = c.result;
    session.streamStarted = motionEnabled() ? performance.now() : null;
    if (!assistantIsVisible(session)) return;
    return session.streamStarted === null ? renderAssistantReply(session) : render();
  }
  /* 새 질문·다른 질문하기: 지금 대화를 위에 남기고 새 상담을 시작한다 */
  function archive(session) {
    if (!session.question) return;
    session.history.push({ question: session.question, turns: session.turns,
      summary: session.result && session.result.defect ? session.result.defect.title + ' · ' + session.result.defect.id : null });
    session.question = '';
    session.turns = [];
    session.consult = null;
    session.result = null;
  }
  /* 결과 질문 뒤: 남은 담당자 확인용 항목을 하나씩 묻고, 없으면 마친다 */
  function afterResult(session) {
    var c = session.consult, q = nextCheck(c, 'report');
    c.stage = q ? 'report' : 'done';
    if (q) {
      c.askedReport = true;
      session.turns.push({ who: 'ai', after: true, text: q.text });
    } else if (c.askedReport) {
      session.turns.push({ who: 'ai', after: true, text: '알려 주셔서 고마워요. 확인한 내용으로 접수하거나, 같은 오류라면 간편하게 알릴 수 있어요.' });
    }
  }
  /* ADR-027 결정 5: 임시조치 상태는 결과 카드를 본 뒤에만 정한다(없음 / 안내함 / 시도함) */
  function consultHandoff(session) {
    var c = session.consult, d = c.result.defect;
    var tried = c.outcome === 'RESUMED' || c.outcome === 'STILL';
    var state = !c.revealed ? null : !d.workaround ? 'NONE' : tried ? 'TRIED' : 'OFFERED';
    return { origin: 'ASSISTANT', suggestedDefectId: d.id, facts: Object.assign({}, c.facts), outcome: c.outcome,
      attemptedDefectId: tried ? d.id : null, workaroundState: state, support: c.support || null };
  }

  function assistantKey(st) {
    var user = proxyUser(st);
    return [st.role, user && user.id, st.llm].join('|');
  }

  function assistantIsVisible(session) {
    var st = read();
    return assistant === session && st.panel === 'intake' && st.step === 'assistant' &&
      assistantEnabled(st) && assistantKey(st) === session.key;
  }

  function streamReply(session) {
    var reply = $('pn-assist-reply');
    var walker = document.createTreeWalker(reply, NodeFilter.SHOW_TEXT);
    var parts = [], total = 0, node;
    while ((node = walker.nextNode())) {
      var characters = Array.from(node.data);
      parts.push({ node: node, characters: characters, start: total });
      total += characters.length;
      node.data = '';
    }
    var duration = Math.max(460, Math.min(1250, total * 10));
    function tick() {
      if (!reply.isConnected || !assistantIsVisible(session)) return;
      var count = Math.max(2, Math.ceil(total * (performance.now() - session.streamStarted) / duration));
      if (!motionEnabled() || count >= total) {
        session.streamStarted = null;
        renderAssistantReply(session);
        return;
      }
      parts.forEach(function (part) {
        var size = Math.min(part.characters.length, Math.max(0, count - part.start));
        if (part.size === size) return;
        part.node.data = part.characters.slice(0, size).join('');
        part.size = size;
      });
      window.setTimeout(tick, STREAM_TICK_MS);
    }
    tick();
  }

  function renderAssistantReply(session) {
    if (!assistantIsVisible(session)) return;
    var active = document.activeElement, composer = $('pn-assist-form');
    var focusReply = active === document.body || $('pn-body').contains(active) || (composer && composer.contains(active));
    return render().then(function () {
      var target = $(session.error ? 'pn-assist-text' : 'pn-assist-answer');
      if (focusReply && target) target.focus();
    });
  }

  function ask(text) {
    var session = assistant;
    if (!session || session.pending || session.streamStarted !== null) return;
    session.text = text.trim();
    session.error = '';
    if (session.text) archive(session);
    session.result = null;
    session.question = '';
    if (!session.text) {
      session.error = '질문을 적어 주세요.';
      return renderAssistantReply(session);
    }
    var started = performance.now();
    session.pending = true;
    render();
    return A.postIntakeQuestion({ text: session.text }).catch(function () {
      return { outcome: 'UNAVAILABLE' };
    }).then(function (result) {
      if (assistant !== session) return;
      if (result.outcome === 'BLOCKED') {
        session.pending = false;
        session.error = '번호나 이메일처럼 보이는 내용을 지우고 다시 적어 주세요.';
        return renderAssistantReply(session);
      }
      session.question = session.text;
      session.text = '';
      function showAnswer() {
        if (assistant !== session) return;
        session.pending = false;
        if (result.outcome === 'MATCH' && (result.checks || []).length) {
          var c = session.consult = { result: result, checks: result.checks, facts: {}, outcome: null, support: null, stage: 'guide' };
          c.checks.forEach(function (q) { if (q.known) c.facts[q.key] = q.known; });   // 질문 문장에 있는 항목은 묻지 않는다
          var q = nextCheck(c, 'guide');
          if (!q) return revealConsult(session);   // 안내에 필요한 항목이 없으면 결과부터(ADR-027 빠른 도움)
          session.turns.push({ who: 'ai', text: q.text });
          if (assistantIsVisible(session)) return focusAssistant('pn-assist-ask');
          return;
        }
        session.result = result;
        session.streamStarted = motionEnabled() ? performance.now() : null;
        if (assistantIsVisible(session)) {
          if (session.streamStarted === null) return renderAssistantReply(session);
          return render();
        }
      }
      var remaining = THINKING_MS - (performance.now() - started);
      if (!motionEnabled() || remaining <= 0) return showAnswer();
      if (assistantIsVisible(session)) render();
      window.setTimeout(showAnswer, remaining);
    });
  }

  /* ---- 동작 ---- */
  function next(st) {
    var q = seqOf(st), i = q.indexOf(st.step);
    form.err = '';
    if (st.step === '2' && !form.customer) { form.err = '"예" 또는 "아니요"를 골라 주세요.'; return render(); }
    if (st.step === '3' && (!form.business || !form.symptom)) { form.err = '업무와 문제를 하나씩 골라 주세요.'; return render(); }
    if (st.step === '4') {
      if (!form.oneLine.trim()) { form.err = '한 줄 설명을 적어 주세요.'; return render(); }
      syncFixture(st);
      invalidate();
      return A.postIntakePreview(req(st)).then(function (p) {
        if (p && p.blocked) { res.preview = p; go({ alert: 'blocked' }); return; }
        res.preview = p;
        go({ step: q[i + 1], alert: '' });
      });
    }
    if (st.step === '5' && res.session && (res.session.questions || []).length) {
      return A.postAnswers(res.session.sessionId, { answers: answersList(res.session), oneLine: res.preview && res.preview.maskedText || form.oneLine }).then(function (r) {
        res.refined = r; go({ step: q[i + 1] });
      });
    }
    go({ step: q[i + 1] });
  }

  function close() {
    blank();
    go({ panel: '', step: '', alert: '', 'case': '', tab: '', item: '' });
    var t = opener || document.querySelector('[data-panel="intake"]');
    if (t) t.focus();
  }

  function onClick(e) {
    var b = e.target.closest('[data-act]');
    if (!b) return;
    var st = read(), act = b.getAttribute('data-act'), code = b.getAttribute('data-code');
    if (act.indexOf('quick-') === 0 && quick.isStep(st.step)) return quick.act(act.slice(6), st, b);
    var q = seqOf(st);
    switch (act) {
      case 'assistant':
        assistantReturn = st.step;
        return go({ step: 'assistant' });
      case 'ask-suggestion': return ask(suggestions[Number(b.getAttribute('data-index'))]);
      case 'leave-assistant': return go({ step: assistantReturn });
      case 'assistant-reset':
        archive(assistant);
        return render().then(function () { $('pn-assist-text').focus(); });
      case 'assistant-check':
        var consult = assistant.consult, check = consult && nextCheck(consult);
        if (!check || check.key !== b.getAttribute('data-key')) return;
        var picked = check.choices.find(function (x) { return x.code === code; });
        if (!picked) return;
        var after = consult.stage === 'report';
        assistant.turns.push({ who: 'me', after: after, text: picked.label });
        consult.facts[check.key] = code;
        if (after) { afterResult(assistant); return focusAssistant('pn-assist-ask'); }
        var following = nextCheck(consult, 'guide');
        if (!following) return revealConsult(assistant);
        assistant.turns.push({ who: 'ai', text: following.text });
        return focusAssistant('pn-assist-ask');
      case 'assistant-outcome':
        if (!assistant.consult || assistant.consult.stage !== 'resume' || !OUTCOME_ANSWER[code]) return;
        assistant.consult.outcome = code;
        assistant.turns.push({ who: 'me', after: true, text: OUTCOME_ANSWER[code] },
          { who: 'ai', after: true, text: OUTCOME_REPLY[code] });
        afterResult(assistant);
        return focusAssistant('pn-assist-ask');
      case 'assistant-support':
        if (!assistant.consult || assistant.consult.stage !== 'support' || !SUPPORT_ANSWER[code]) return;
        assistant.consult.support = code;
        assistant.turns.push({ who: 'me', after: true, text: SUPPORT_ANSWER[code] },
          { who: 'ai', after: true, text: SUPPORT_REPLY[code] });
        afterResult(assistant);
        return focusAssistant('pn-assist-ask');
      case 'assistant-quick':
        if (!assistant.consult || assistant.consult.stage !== 'done' || !canQuick()) return;
        assistant.consult.stage = 'quick';
        assistant.consult.error = '';
        return focusAssistant('pn-assist-quick-title');
      case 'assistant-quick-back':
        if (!assistant.consult || assistant.consult.stage !== 'quick' || assistant.consult.saving) return;
        assistant.consult.stage = 'done';
        return render();
      case 'assistant-quick-confirm':
        var qc = assistant.consult;
        if (!qc || qc.stage !== 'quick' || qc.saving) return;
        qc.saving = true;
        render();
        return quick.participate(st, consultHandoff(assistant)).then(function (saved) {
          qc.saving = false;
          if (saved) return;
          qc.error = '같은 오류로 알리지 못했어요. 다시 누르거나 [돌아가기] 뒤 접수해 주세요.';
          return render();
        });
      case 'assistant-direct':
        var original = assistant.question || assistant.text;
        if (!original && !assistant.consult) { assistant = null; return quick.handoff(st, '', {}); }   // 첫 화면: 바로 일반 접수
        if (assistant.consult && usesQuickForm(st)) return quick.handoff(st, original, assistant.consult.result, false, consultHandoff(assistant));
        assistant = null;
        return quick.handoff(st, original, {});
      case 'assistant-draft':
        return quick.handoff(st, assistant.question, assistant.result, true);
      case 'assistant-handoff':
        var answer = assistant.result, text = assistant.question, onBehalf = form.onBehalf;
        if (usesQuickForm(st)) return quick.handoff(st, text, answer, false, assistant.consult ? consultHandoff(assistant) : null);
        blank();
        form.fromAssistant = true;
        form.onBehalf = onBehalf;
        form.oneLine = text;
        form.business = answer.business || null;
        form.symptom = answer.symptom || null;
        return go({ step: '1', alert: '', 'case': '' });
      case 'next': return next(st);
      case 'back': form.err = ''; return go({ step: q[Math.max(0, q.indexOf(st.step) - 1)], alert: '' });
      case 'close': return close();
      case 'close-usage':
        return A.postReport({ mode: st.mode, finalType: 'USAGE', closedAsGuidance: true, reporterId: reporterId(st) }).then(close);
      case 'metoo':
        return A.postMeToo(b.getAttribute('data-id'), { reporterId: reporterId(st) }).then(function (r) { res.meToo = r; go({ step: 'metoo' }); });
      case 'customer': form.customer = code; form.err = ''; invalidate(); return render();
      case 'business': form.business = code; form.err = ''; invalidate(); return render();
      case 'symptom': form.symptom = code; form.err = ''; invalidate(); return render();
      case 'answer': form.answers[b.getAttribute('data-slot')] = code; res.refined = null; form.edit = null; return render();
      case 'type': editOf(st).type = code; return render();
      case 'usage': return go({ step: 'usage' });
      case 'not-usage': form.typeOverride = 'DEFECT'; form.edit = null; return go({ step: '6' });
      case 'submit':
        return A.postReport(reportReq(st)).then(function (r) {
          if (r.blocked) {
            form.err = '제목과 설명에서 번호나 이메일을 지우고 다시 보내 주세요.';
            return render();
          }
          res.report = r;
          go({ step: r.closedAsGuidance ? 'usage' : 'done' });
        });
    }
  }

  function onInput(e) {
    var current = read();
    if (quick.isStep(current.step)) return quick.change(current, e.target, e.type);
    var t = e.target, k = t.getAttribute && t.getAttribute('data-in');
    if (t.id === 'pn-assist-text' && assistant) { assistant.text = t.value; return; }
    if (!k) return;
    var st = read();
    if (k === 'customerNo') { form.customerNo = t.value; return; }
    if (k === 'oneLine') {
      form.oneLine = t.value;
      invalidate();
      if (st.alert === 'blocked') go({ alert: '', 'case': st['case'] === 'blocked' ? '' : st['case'] });
      return;
    }
    if (k === 'answer') { form.answers[t.getAttribute('data-slot')] = t.value; res.refined = null; return; }
    if (k === 'title' || k === 'summary' || k === 'steps') { editOf(st)[k] = t.value; }
  }

  function focusables() {
    return Array.prototype.filter.call($('intake-panel').querySelectorAll('button, input, select, textarea, summary, [tabindex="0"]'),
      function (x) { return !x.disabled && x.getClientRects().length; });
  }
  function usesQuickForm(st) {
    return quick.isStep(st.step) || (st.step === 'assistant' && assistantReturn !== '0');
  }
  function requestClose() {
    var st = read();
    return usesQuickForm(st) ? quick.close(st, assistantReturn) : close();
  }

  function onKey(e) {
    if (read().panel !== 'intake') return;
    if (e.key === 'Escape') {
      if (!$('notice-box').hidden || !$('alarm-pop').hidden) return;   // 위에 뜬 안내 상자가 먼저 닫힌다
      e.preventDefault();
      requestClose();
      return;
    }
    if (e.key === 'Tab') {   // 패널 안에서만 이동 (aria-modal)
      var f = focusables();
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      var inside = $('intake-panel').contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus(); }
    }
  }

  function bind() {
    document.querySelector('[data-panel="intake"]').addEventListener('click', function () {
      opener = this;
      blank();
      lastStep = null;
      assistantReturn = 'problem';
      quick.open(read());
      go({ panel: 'intake', step: '', submit: '', alert: '', 'case': '', popup: '', notice: '', tab: '', item: '' });   // S3 키(tab, item)도 지운다
    });
    var panel = $('intake-panel');
    panel.classList.toggle('pn-motion-off', inspection);
    panel.addEventListener('click', onClick);
    panel.addEventListener('input', onInput);
    panel.addEventListener('change', onInput);
    panel.addEventListener('submit', function (e) {
      if (e.target.id !== 'pn-assist-form') return;
      e.preventDefault();
      ask($('pn-assist-text').value);
    });
    $('pn-close').addEventListener('click', requestClose);
    $('pn-proxy-select').addEventListener('change', function (e) {
      var st = read();
      if (usesQuickForm(st)) quick.onBehalf(st, e.target.value);
      else { form.onBehalf = e.target.value; form.edit = null; }
    });
    document.addEventListener('keydown', onKey);
    window.addEventListener('hashchange', render);
  }

  window.SFA_READY = (window.SFA_READY || Promise.resolve()).then(function () {
    return Promise.all([A.getMetaForm(), A.getAutoContext(), A.getKnownErrors('MAIN', ''), A.getUsers(), A.getIntakeQuestions(), A.getQuickIntakeCatalog(), A.getQuickIntakeMeta(),
      A.getInquiryMeta()]);
  }).then(function (r) {
    meta = r[0]; ctx = r[1]; known = r[2] || []; users = r[3] || []; suggestions = r[4];
    // ADR-032: AI 문의 첫 화면의 기존 전화 지원 경로(공통 업무 지원 = 영업지원팀(가상) 대표 연락처)
    var common = ((r[7] || {}).inboxes || []).filter(function (b) { return b.id === 'IB-COMMON'; })[0];
    supportLine = common && common.contact ? common.contact : null;
    quick = window.createQuickIntake({ el: el, btn: btn, note: note, rows: rows, labelOf: labelOf, successMark: successMark, icon: icon,
      fmtWhen: fmtWhen, fmtDate: fmtDate, user: proxyUser, read: read, go: go, paint: paint, close: close, copy: window.SfaCopy,
      userName: function (id) { var u = users.filter(function (x) { return x.id === id; })[0]; return u ? u.name : ''; } },
      { meta: meta, catalog: r[5], options: r[6] });
    bind();
    A.watchIntakeUpdates(function () {
      A.getQuickIntakeCatalog().then(function (catalog) {
        quick.updateCatalog(catalog);
        if (read().panel === 'intake' && read().step === 'problem') quick.refreshAdvice();
      });
    });
    return render();
  });
})();
