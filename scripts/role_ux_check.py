#!/usr/bin/env python3
"""역할별 UX 개선 검사 (ADR-032, docs/11-test-plan.md 1-3절).

선행 결함 D1~D6은 저장소(ApiClient) 수준에서, UX-01~20은 실제 화면을 눌러 본다.
모든 데이터는 가상이고 실제 발송·서버 권한은 없다(브라우저 안의 검사).
IW_PARTS 처럼 RU_PARTS=check_defects,... 로 일부만 실행할 수 있다.
"""
import os
import tempfile

from field_verification_check import open_real, run
from ui_check import Chrome, find_browser

PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

H = """
const ask = async (reporter, text, extra) => ApiClient.postQuickIntake(Object.assign({
  requestId: 'RU-' + reporter + '-' + Math.random(), reporterId: reporter, submittedById: reporter,
  business: '', symptom: '', oneLine: text, finalType: 'DEFECT', conditions: {}, factSources: {} }, extra || {}));
const notes = async (user, kind) => (await ApiClient.getNotifications(user)).filter(n => !kind || n.kind === kind);
"""


def check_defects(chrome):
    """D1~D6 선행 결함(ADR-032 결정 7)"""
    open_real(chrome, "ledger.html", "#role=SALES")
    run(chrome, H + """
      // D1·D2: 재분류하면 업무 코드·IT 그룹이 새 그룹에 맞고, 이전 IT 협의는 끝나 이전 IT 그룹은 보지 못한다
      const r = await ask('U-001', '고객 동의 링크에서 뒷자리 숫자가 안 눌려요');
      await ApiClient.claimInquiry(r.id, 'U-021', 'C1');
      await ApiClient.postInquiryAction(r.id, 'U-021', { type: 'IT_CONSULT', codes: ['CAUSE'], requestId: 'K1' });
      await ApiClient.postInquiryAction(r.id, 'U-030', { type: 'IT_CLAIM', codes: [], requestId: 'IC1' });
      await ApiClient.postInquiryAction(r.id, 'U-021', { type: 'REROUTE', inboxId: 'IB-PRE_UW', codes: ['WRONG_BUSINESS'], requestId: 'RR1' });
      const d = await ApiClient.getInquiry(r.id, 'U-025');
      assert(d.routing.parentCode === 'PRE_UW' && d.routing.businessCode === 'PRE_UW' && d.it.groupId === 'ITG-DESIGN' && !d.it.consulted, 'D1 재분류 정합성 ' + JSON.stringify([d.routing.businessCode, d.it]));
      assert(d.core.business.startsWith('선심사') && !d.core.business.includes('고객동의'), 'D1 핵심 요약 업무 ' + d.core.business);
      assert(!(await ApiClient.getItConsults('U-030')).some(x => x.id === r.id) && (await ApiClient.getInquiry(r.id, 'U-030')).forbidden, 'D2 이전 IT 그룹 범위 끝');
      assert((await ApiClient.postInquiryAction(r.id, 'U-030', { type: 'IT_REPLY', codes: ['FIELD_GUIDE'], requestId: 'IR1' })).error === 'FORBIDDEN', 'D2 이전 IT 회신 거부');
      await ApiClient.claimInquiry(r.id, 'U-025', 'C2');
      const again = await ApiClient.postInquiryAction(r.id, 'U-025', { type: 'IT_CONSULT', codes: ['CAUSE'], requestId: 'K2' });
      assert(again.recipients.map(x => x.id).join() === 'U-032', 'D1 새 IT 그룹으로 협의 ' + JSON.stringify(again.recipients));

      // D3: 첨부는 문의 상세와 같은 범위만
      const img = await ask('U-002', '보험료 계산 버튼을 눌렀는데 계속 돌아가요', { attachment: '""" + PNG + """' });
      assert(img.id && img.hasAttachment, '첨부 접수 ' + JSON.stringify(img).slice(0, 200));
      assert(await ApiClient.getReportAttachment(img.id, 'U-024'), 'D3 그 그룹 담당자는 봄');
      assert(!(await ApiClient.getReportAttachment(img.id, 'U-021')) && !(await ApiClient.getReportAttachment(img.id, 'U-030')), 'D3 범위 밖 현업·IT 거부');

      // D4: AI 문의가 정한 업무는 "FC가 고른 업무"가 아니다
      const ai = await ask('U-003', '키패드가 안 떠요', { business: 'CUSTOMER_CONSENT', businessSource: 'ASSISTANT' });
      const stored = IntakeDemoStore.read().reports.find(x => x.id === ai.id);
      const basis = (await ApiClient.getInquiry(ai.id, 'U-021')).view.basis;
      assert(stored.businessSource === 'ASSISTANT' && basis[0].kind === 'ASSISTANT' && !basis.some(b => b.kind === 'BUSINESS'), 'D4 출처 ' + JSON.stringify(basis));

      // D5: 부재 구성원은 알림·인수 대상이 아니고, 재분류도 대체 그룹 규칙을 따른다
      const n26 = (await notes('U-026')).length;
      await ApiClient.claimInquiry(ai.id, 'U-021', 'C3');
      await ApiClient.postInquiryAction(ai.id, 'U-021', { type: 'REROUTE', inboxId: 'IB-CONTRACT', codes: ['WRONG_BUSINESS'], requestId: 'RR2' });
      const moved = await ApiClient.getInquiry(ai.id, 'U-020');
      assert(!moved.forbidden && moved.routing.inboxId === 'IB-COMMON' && moved.routing.target.fallback === 'BACKUP', 'D5 재분류 대체 그룹 ' + JSON.stringify(moved.routing));
      assert((await notes('U-026')).length === n26 && (await ApiClient.claimInquiry(ai.id, 'U-026', 'C4')).error === 'FORBIDDEN', 'D5 부재자 알림·인수 없음');
      // D5: 구성원 일부가 부재면 그 사람만 빠진다(이 검사 페이지 안에서만 임하람을 부재로 바꿈)
      const u22 = window.FIXTURES.users.find(u => u.id === 'U-022'); u22.available = false;
      const n21 = (await notes('U-021', 'NEW_INQUIRY')).length, n22 = (await notes('U-022', 'NEW_INQUIRY')).length;
      const part = await ask('U-007', '고객 동의 링크에서 뒷자리 숫자가 안 눌려요');
      assert((await notes('U-021', 'NEW_INQUIRY')).length === n21 + 1 && (await notes('U-022', 'NEW_INQUIRY')).length === n22, 'D5 부재 구성원 알림 제외');
      assert((await ApiClient.claimInquiry(part.id, 'U-022', 'C6')).error === 'FORBIDDEN', 'D5 부재 구성원 인수 거부');
      u22.available = true;

      // D6: 전화로 확인한 값은 같은 문의 사실로(출처 담당자가 전화로 확인), 미확인 항목이 줄어든다
      const ph = await ask('U-004', '동의 링크가 이상해요');
      await ApiClient.claimInquiry(ph.id, 'U-021', 'C5');
      const before = (await ApiClient.getInquiry(ph.id, 'U-021')).unknowns.map(u => u.key);
      await ApiClient.postInquiryAction(ph.id, 'U-021', { type: 'PHONE', codes: ['FC_CALLED', 'MORE_INFO'], answers: { DEVICE_OS: 'ANDROID', URL_PATH: 'IN_APP', NOPE: 'X' }, requestId: 'P1' });
      const dp = await ApiClient.getInquiry(ph.id, 'U-021');
      const fromPhone = dp.facts.filter(f => f.source === 'PHONE_CONFIRMED').map(f => f.key + ':' + f.value).sort().join();
      assert(fromPhone === 'DEVICE_OS:ANDROID,URL_PATH:IN_APP' && before.includes('DEVICE_OS') && !dp.unknowns.some(u => u.key === 'DEVICE_OS' || u.key === 'URL_PATH'), 'D6 ' + fromPhone);
      assert(window.IntakeFacts.sourceLabel('PHONE_CONFIRMED') === '담당자가 전화로 확인' && dp.handling.code === 'ASSIGNED', 'D6 출처 이름·상태 그대로');
      return true;
    """)



AI = """
const press = async (label) => {
  const b = await wait(() => [...document.querySelectorAll('button, summary')].find(x => x.getClientRects().length && !x.disabled &&
    x.textContent.trim().replace(/^✓ /, '') === label));
  b.click(); await new Promise(r => setTimeout(r, 150));
};
const inView = (el, box) => { const r = el.getBoundingClientRect(), v = $(box).getBoundingClientRect(); return r.top >= v.top - 1 && r.bottom <= v.bottom + 1; };
const openInputs = (root) => [...$(root).querySelectorAll('input, select, textarea')].filter(x => x.getClientRects().length && !x.closest('details:not([open])')).length;
"""


def check_fc_screens(chrome):
    """UX-01~06·20 설계사 접수 화면(1280×720)"""
    open_real(chrome, "index.html", "?selftest=1#role=FC&user=U-013&panel=intake&step=assistant", 1280, 720)
    run(chrome, H + AI + """
      // UX-01: 업무를 고르지 않고 바로 설명. 예시 3개, 기다리지 않고 접수하기, 기존 전화 지원 경로
      assert($('#pn-body h3').textContent === '어떤 문제가 발생했나요?' && $('#pn-body').innerText.includes('평소처럼 상황을 설명해 주세요'), 'UX-01 제목');
      assert(document.querySelectorAll('[data-act=ask-suggestion]').length === 3, 'UX-01 예시 3개');
      assert($('#pn-body').innerText.includes('기다리지 않고 접수하기') && $('#pn-body').innerText.includes('업무용 내선 1100(가상)'), 'UX-01 바로 접수·전화 경로');
      assert(inView([...document.querySelectorAll('[data-act=ask-suggestion]')].pop(), '#pn-body'), 'UX-01 예시가 잘리지 않음(1280×720)');
      await selftest('AI 문의 첫 화면');
      // UX-02: AI 대화 뒤 확인 화면은 펼쳐진 입력 칸 없이 요약만, [문의 접수하기] 한 번
      await click('[data-index="3"]');
      for (const x of ['네, 진행이 어려워요', '안드로이드(갤럭시 등)', '문자·메신저 앱 안에서 바로', '네, 기다리고 계세요', '확인한 내용으로 접수하기']) await press(x);
      const sum = await wait('[data-send-summary]');
      await wait(() => $('#quick-route') && !$('#quick-route').innerText.includes('확인하고 있어요'));
      assert($('#pn-body h3').textContent === '이렇게 전달할게요' && openInputs('#pn-body') === 0, 'UX-02 펼친 입력 칸 없음 ' + openInputs('#pn-body'));
      const t = sum.innerText;
      for (const x of ['상품소개동의 업무 관련 문의로 확인했어요', '오류 상황', '고객 동의 진행 어려움', '고객 상담 중', '고객 휴대폰', 'Android', '앱 안 브라우저', '자동 연결', '자동 정리'])
        assert(t.includes(x), 'UX-02 요약 ' + x + ' / ' + t);
      assert(!t.includes('CUSTOMER_CONSENT') && !t.includes('U-013'), 'UX-02 요약에 코드·계정 ID 없음');
      await selftest('이렇게 전달할게요');
      // UX-03: 전체 접수 정보는 펼치면 모두 있다(신원·AI 문의에서 확인한 내용·발생 환경·진단)
      await press('전체 접수 정보 확인');
      assert($('[data-identity]').innerText.includes('남다래(가상) · FC · 계정 U-013') && $('.pq-facts') && $('[data-incident-env]') && $('[data-quick-section=diagnostics]'), 'UX-03 전체 정보');
      assert(!$('[data-identity]').innerText.includes('고른 업무') && !$('.pq-all > .pq-details-body > .pn-rows').innerText.includes('고른 업무'), 'D4 AI가 정한 업무를 "고른 업무"로 쓰지 않음');
      await press('전체 접수 정보 확인');
      await press('문의 접수하기');
      // UX-05: 완료 화면 — 업무·담당 부서·문의번호·처리 상태·긴급 연락처가 1280×720에서 스크롤 없이
      await wait('#quick-receipt-id');
      await new Promise(r => setTimeout(r, 300));
      const b = $('#pn-body').innerText;
      for (const x of ['문의가 접수되었어요', '상품소개동의 업무 담당 부서에 전달했어요', '문의번호 R-Q1', '관련 업무', '담당 부서', '고객동의업무팀(가상)', '담당자 확인 대기 중',
        '긴급한 지원이 필요하신가요?', '업무용 내선 1120(가상)', '문의번호를 알려주시면', '담당자의 주요 조치 결과를 알려드릴게요'])
        assert(b.includes(x), 'UX-05 ' + x);
      assert(inView($('#quick-receipt-id'), '#pn-body') && inView($('.pq-receipt'), '#pn-body') && inView($('#quick-contact'), '#pn-body'), 'UX-05 스크롤 없이 보임');
      assert([...document.querySelectorAll('#pn-foot button')].map(x => x.textContent).join('|') === '내 문의 및 처리 경과 보기|확인', 'UX-05 버튼 2개');
      assert($('[data-quick-section=receipt-more]') && !$('[data-quick-section=receipt-more]').open, 'UX-05 나머지 줄은 접힘');
      // UX-06: 문의번호 복사
      assert($('[data-act=quick-copy]').getAttribute('aria-label') === '문의번호 복사', 'UX-06 복사 버튼');
      await selftest('접수 완료');
      await act('quick-done-close');
      await wait(() => !location.hash.includes('panel=intake'));
      return true;
    """)
    # UX-04: 업무 분류 수정 — 설명은 그대로, 업무만 바뀜. UX-20: 분류 불가 완료 화면
    open_real(chrome, "index.html", "?selftest=1#role=FC&panel=intake&step=problem", 1280, 720)
    run(chrome, H + AI + """
      $('#quick-oneLine').value = '그냥 화면이 안 돼요'; $('#quick-oneLine').dispatchEvent(new Event('input', { bubbles: true }));
      await act('quick-review');
      await wait(() => $('#quick-route') && $('#quick-route').innerText.includes('정하지 못했어요'));
      await act('quick-business-change');
      await wait(() => location.hash.includes('step=problem') && $('#quick-oneLine'));
      assert($('#quick-oneLine').value === '그냥 화면이 안 돼요', 'UX-04 설명 유지');
      const sel = $('#quick-business'); sel.value = 'DESIGN'; sel.dispatchEvent(new Event('change', { bubbles: true }));
      await act('quick-review');
      await wait(() => $('#quick-route') && $('#quick-route').innerText.includes('가입설계 업무 관련 문의로 확인했어요'));
      assert($('[data-send-summary]').innerText.includes('그냥 화면이 안 돼요'), 'UX-04 업무만 바뀜');
      await act('quick-back');
      await wait('#quick-business');
      sel.value = ''; $('#quick-business').value = ''; $('#quick-business').dispatchEvent(new Event('change', { bubbles: true }));
      await act('quick-review');
      await wait(() => $('#quick-route') && $('#quick-route').innerText.includes('정하지 못했어요'));
      await act('quick-submit');
      await wait('#quick-receipt-id');
      const b = $('#pn-body').innerText;
      assert(b.includes('담당자가 관련 업무를 확인하고 있어요') && b.includes('미분류 문의함') && b.includes('업무용 내선 1100(가상)'), 'UX-20 분류 불가 ' + b);
      return true;
    """)



def check_staff_screens(chrome):
    """UX-07~11 현업·IT 상세(1366×768)"""
    open_real(chrome, "index.html", "#role=FC", 1366, 768)
    run(chrome, H + """
      const r = await ask('U-013', '고객 휴대폰에서 동의 URL 뒷자리 키패드가 안 떠요', { business: 'CUSTOMER_CONSENT', businessSource: 'ASSISTANT', symptom: 'CANNOT_INPUT',
        supportNeeded: 'YES', urgent: ['CONSULTING'], conditions: { INPUT_STEP: 'BACK', KEYPAD_SYMPTOM: 'NO_KEYPAD', DEVICE_OS: 'ANDROID' },
        factSources: { supportNeeded: 'USER_REPORTED', conditions: 'USER_REPORTED' } });
      assert(r.id === 'R-Q1', r.id); return true;
    """)
    open_real(chrome, "ledger.html", "?selftest=1#role=SALES&user=U-021&item=R-Q1", 1366, 768)
    run(chrome, H + AI + """
      // UX-07: 넓은 상세 — 고정 요약(제목·업무 영향·상태·문의번호·문의자·담당)이 첫 화면, 두 덩어리, 주 버튼 하나
      const top = await wait('[data-core]');
      assert($('#ledger-panel').getBoundingClientRect().width >= 1100 && inView(top, '#ld-body'), 'UX-07 넓은 상세·요약 보임');
      for (const x of ['상품소개동의', '고객 동의 진행 어려움', '신규', '문의번호 R-Q1', '남다래(가상)', '담당 아직 없음']) assert(top.innerText.includes(x), 'UX-07 ' + x);
      assert([...document.querySelectorAll('#ld-body .ld-col > h4')].map(h => h.textContent).join('|') === '어떤 문제인가요|어떻게 대응할까요', 'UX-07 두 덩어리');
      assert(inView($('[data-problem]'), '#ld-body') || $('[data-problem]').getBoundingClientRect().top < $('#ld-body').getBoundingClientRect().bottom, 'UX-07 문제 카드가 첫 화면에서 시작');
      assert(document.querySelectorAll('#ld-foot .pn-btn').length === 1 && $('#ld-foot .pn-btn').textContent === '담당하기', 'UX-07 주 행동 하나');
      // UX-08: 후보는 확정이 아니고, 미확인은 따로
      assert($('#ld-body').innerText.includes('같은 원인으로 확정한 것이 아니에요') && $('[data-unknowns]').innerText.includes('미확인'), 'UX-08');
      assert(!$('#ld-body [data-more]').open && !$('[data-basis]').open, 'Level 3 접힘');
      await selftest('현업 넓은 상세(인수 전)');
      await press('담당하기');
      await wait(() => $('#ld-foot .pn-btn') && $('#ld-foot .pn-btn').textContent === '대응 결과 기록');
      assert([...document.querySelectorAll('#ld-foot .pn-btn-2')].filter(b => b.getClientRects().length).map(b => b.textContent).join('|') === '더 보기|추가 정보 요청|IT 협의 요청', 'UX-09 보조 행동');
      // UX-10: IT 협의 요청 — 한 화면, IT 그룹 자동, 전달 내용 미리보기, 입력 칸 없음
      await click('[data-handle] [data-act=consult]');
      const dlg = await wait('[data-consult-preview]');
      assert($('#ledger-dialog [data-itgroup="ITG-CONSENT"]').getAttribute('aria-pressed') === 'true', 'UX-10 IT 그룹 자동');
      for (const x of ['상품소개동의', '고객 동의 진행 어려움', '문제가 생긴 입력란: 뒷자리 입력', '고객 기기 환경: Android']) assert(dlg.innerText.includes(x), 'UX-10 전달 내용 ' + x);
      assert(!$('#ledger-dialog').querySelector('input, textarea, select'), 'UX-10 다시 입력할 칸 없음');
      await selftest('IT 협의 요청 한 화면');
      await press('원인 확인'); await press('다음'); await press('기록하기');
      await wait(() => $('#ledger-dialog').innerText.includes('기록했어요'));
      return true;
    """)
    open_real(chrome, "ledger.html", "?selftest=1#role=IT&user=U-030&item=R-Q1", 1366, 768)
    run(chrome, H + AI + """
      // UX-11: IT는 같은 요약 컴포넌트·위치 + 현업 협의 요청(목적·현업 확인 사항), 오류 재현 정보(정상/실제 동작)
      const top = await wait('[data-core]');
      assert(top.querySelector('h3').textContent === '고객 동의 — 뒷자리 입력 · 키패드가 안 나타남' && top.innerText.includes('문의번호 R-Q1'), 'UX-11 같은 요약');
      const ask2 = $('[data-consult-request]').innerText;
      assert(ask2.includes('백나린(가상)') && ask2.includes('원인 확인이 필요해요') && ask2.includes('확인된 임시조치 없음'), 'UX-11 협의 요청 ' + ask2);
      const pr = $('[data-problem]').innerText;
      assert(pr.includes('정상 동작') && pr.includes('숫자 키패드가 나타나 입력할 수 있어요') && pr.includes('실제 동작') && pr.includes('오류가 난 곳(접수한 PC 아님)'), 'UX-11 재현 정보');
      assert($('#ld-foot .pn-btn').textContent === '협의 맡기', 'UX-11 주 행동');
      await selftest('IT 넓은 상세');
      await press('협의 맡기');
      await wait(() => $('#ld-foot .pn-btn') && $('#ld-foot .pn-btn').textContent === '협의 결과 기록');
      assert([...document.querySelectorAll('#ld-foot .pn-btn-2')].filter(b => b.getClientRects().length).map(b => b.textContent).join('|') === '관련 오류 연결|ITGS 요청 초안', 'UX-11 보조 행동');
      return true;
    """)



def check_rest(chrome):
    """UX-09 자체 해결, UX-15 조치 결과, UX-18 접근, UX-19 해상도, UX-20 담당자 부재"""
    open_real(chrome, "index.html", "#role=FC", 1280, 720)
    run(chrome, H + """
      const r = await ask('U-005', '로그인이 안 돼요');
      const b = await ask('U-006', '가입한 보험의 보장내역이 조회되지 않아요');
      assert(r.id === 'R-Q1' && b.routing.fallback === 'BACKUP', 'seed');
      // UX-18: 다른 FC·다른 그룹 현업·IT는 상세·초안을 못 본다
      assert((await ApiClient.getInquiry('R-Q1', 'U-001')).forbidden && (await ApiClient.getInquiry('R-Q1', 'U-021')).forbidden &&
        (await ApiClient.getInquiry('R-Q1', 'U-031')).forbidden && (await ApiClient.getItgsDraft('R-Q1', 'U-024')).forbidden, 'UX-18 범위 밖');
      return true;
    """)
    open_real(chrome, "ledger.html", "?selftest=1#role=SALES&user=U-020&item=R-Q1", 1280, 720)
    run(chrome, H + AI + """
      // UX-09: [대응 결과 기록] → 자체 해결, IT 알림 0건, 문의자 안내 1건
      await press('담당하기');
      await wait(() => $('#ld-foot .pn-btn') && $('#ld-foot .pn-btn').textContent === '대응 결과 기록');
      const it0 = (await notes('U-030', 'IT_CONSULT')).length + (await notes('U-033', 'IT_CONSULT')).length, fc0 = (await notes('U-005', 'INQUIRY_GUIDE')).length;
      await press('대응 결과 기록');
      await click('#ledger-dialog [data-act=resolve]');
      await press('사용 방법 안내로 해결'); await press('다음'); await press('기록하기');
      await wait(() => $('#ledger-dialog').innerText.includes('기록했어요'));
      assert((await notes('U-030', 'IT_CONSULT')).length + (await notes('U-033', 'IT_CONSULT')).length === it0 && (await notes('U-005', 'INQUIRY_GUIDE')).length === fc0 + 1, 'UX-09');
      return true;
    """)
    # UX-14: 관리자 목록은 FC마다 가장 급한 상황 순(추가 지원 필요 → 이용 결과 미확인 → 정상)
    open_real(chrome, "index.html", "#role=FC", 1280, 720)
    run(chrome, H + """
      // 오래된 급한 묶음에만 있는 FC(남다래) → 1초 뒤 새 묶음에 급한 FC(정다솜)와 미확인 FC(김하늘). 넣은 순서는 급함·미확인·급함
      await ask('U-013', '보험료 계산 버튼을 눌렀는데 계속 돌아가요', { supportNeeded: 'YES', factSources: { supportNeeded: 'USER_REPORTED' } });
      await new Promise(r => setTimeout(r, 1100));
      for (const [u, need] of [['U-011', 'YES'], ['U-001', null]]) {
        const x = await ask(u, '청약 진행이 멈췄어요', need ? { supportNeeded: need, factSources: { supportNeeded: 'USER_REPORTED' } } : {});
        await ApiClient.postLinkReport('D-2026-002', x.id);
      }
      return true;
    """)
    open_real(chrome, "index.html", "?selftest=1#role=MANAGER&user=U-010&panel=known&tab=team", 1280, 720)
    run(chrome, H + """
      await wait('[data-fc-support]');
      const kinds = [...document.querySelectorAll('[data-fc-support] > .kn-fcs > [data-fc-row]')].map(x => x.getAttribute('data-kind'));
      const rank = { SUPPORT: 0, CHECK: 1, OK: 2, OTHER: 3 };
      assert(kinds.length >= 3 && kinds.every((k, i) => !i || rank[kinds[i - 1]] <= rank[k]) && kinds[0] === 'SUPPORT', 'UX-14 급한 순 ' + kinds);
      await selftest('관리자 FC 중심 목록');
      return true;
    """)
    # UX-20: 담당자 부재 — 완료 화면에 대체 그룹 안내와 연락처
    open_real(chrome, "index.html", "#role=FC&user=U-002&panel=intake&step=problem", 1280, 720)
    run(chrome, H + AI + """
      $('#quick-oneLine').value = '보장현황 조회가 안 돼요'; $('#quick-oneLine').dispatchEvent(new Event('input', { bubbles: true }));
      await act('quick-review');
      await wait(() => $('#quick-route') && $('#quick-route').innerText.includes('계약관리 업무 관련 문의로 확인했어요'));
      await act('quick-submit'); await wait('#quick-receipt-id');
      const t = $('#pn-body').innerText;
      assert(t.includes('영업지원팀(가상) (계약관리팀(가상) 대신)') && t.includes('계약관리팀(가상) 담당자가 부재 중이라') && t.includes('업무용 내선 1100(가상)'), 'UX-20 부재 ' + t);
      return true;
    """)
    # UX-15: 조치 결과 — "수정이 완료되었어요" + 다음 행동 + 정상 이용 질문 3개
    open_real(chrome, "index.html", "#role=FC&user=U-005", 1280, 720)
    run(chrome, H + """
      await ApiClient.postLinkReport('D-2026-004', 'R-Q1');
      const at = (m) => new Date(Date.now() + 9 * 3600000 - m * 60000).toISOString().slice(0, 16) + ':00+09:00';
      const d = (await ApiClient.getDefects({})).find(x => x.id === 'D-2026-004');
      const res = { appliedAt: at(3), scope: 'LINKED', change: '로그인 화면에서 비밀번호가 정상으로 입력돼요.', action: 'RETRY', approved: true,
        verification: { result: 'VERIFIED', verifiedAt: at(1), usageGuide: '기존 로그인 절차대로 진행해 주세요.' } };
      const out = await ApiClient.postStatus('D-2026-004', { from: d.status, to: 'RESOLVED', eventId: 'ux15', actorId: 'U-030', resolution: res });
      assert(out && !out.error, '해결 기록 ' + JSON.stringify(out));
      return true;
    """)
    open_real(chrome, "index.html", "?selftest=1#role=FC&user=U-005&panel=known&tab=mine&item=R-Q1", 1280, 720)
    run(chrome, H + """
      const card = await wait('#kn-body .kn-card.is-target');
      const t = card.innerText;
      assert(card.querySelector('[data-fc-sentence]').textContent === '수정이 완료되었어요 · 정상적으로 이용되는지 확인해 주세요' && t.includes('기존 로그인 절차대로 진행해 주세요'), 'UX-15 ' + t);
      assert([...card.querySelectorAll('[data-verify]')].map(b => b.textContent).join('|') === '네, 정상적으로 이용했어요|아직 문제가 발생해요|아직 이용하지 않았어요', 'UX-15 선택지');
      card.querySelector('[data-verify=NOT_TESTED]').click();
      await wait(() => card.isConnected ? card.querySelector('[data-verify=NOT_TESTED][aria-pressed=true]') : $('#kn-body .kn-card.is-target [data-verify=NOT_TESTED][aria-pressed=true]'));
      assert($('#kn-body .kn-card.is-target [data-fc-sentence]').textContent !== '조치가 완료되었어요', 'UX-17 미이용은 완료로 보지 않음');
      await selftest('조치 결과·정상 이용 확인');
      return true;
    """)


def check_sizes(chrome):
    """UX-19: 1280×720·1366×768·1920×1080에서 핵심 정보·주 버튼이 잘리지 않음(완료 화면·현업 상세·관리자 목록)"""
    for w, h in [(1280, 720), (1366, 768), (1920, 1080)]:
        open_real(chrome, "index.html", "#role=FC&user=U-013&panel=intake&step=problem", w, h)
        run(chrome, H + AI + """
          $('#quick-oneLine').value = '고객 동의 링크에서 뒷자리 숫자가 안 눌려요'; $('#quick-oneLine').dispatchEvent(new Event('input', { bubbles: true }));
          await act('quick-review'); await wait('[data-send-summary]');
          assert(inView($('#pn-foot .pn-btn'), '#intake-panel'), '확인 화면 주 버튼');
          await act('quick-submit'); await wait('#quick-receipt-id'); await new Promise(r => setTimeout(r, 300));
          assert(inView($('.pq-receipt'), '#pn-body') && inView($('#quick-contact'), '#pn-body') && inView($('#pn-foot .pn-btn'), '#intake-panel'), 'UX-19 완료 화면 """ + f"{w}x{h}" + """');
          const over = [...document.querySelectorAll('#intake-panel button, #intake-panel .pn-card')].filter(x => x.scrollWidth > x.clientWidth + 1);
          assert(!over.length, 'UX-19 잘림 ' + over.map(x => x.className).join(','));
          return true;
        """)
        open_real(chrome, "ledger.html", "#role=SALES&user=U-021&item=R-Q1", w, h)
        run(chrome, H + AI + """
          const top = await wait('[data-core]');
          assert(inView(top, '#ld-body') && inView($('#ld-foot .pn-btn'), '#ledger-panel'), 'UX-19 현업 상세 """ + f"{w}x{h}" + """');
          return true;
        """)




PARTS = [check_defects, check_fc_screens, check_staff_screens, check_rest, check_sizes]

if __name__ == "__main__":
    browser = find_browser()
    if not browser:
        raise SystemExit("Chrome/Edge를 찾지 못했습니다.")
    only = [x for x in os.environ.get("RU_PARTS", "").split(",") if x]
    for part in [p for p in PARTS if not only or p.__name__ in only]:
        with tempfile.TemporaryDirectory(prefix="role-ux-") as profile:
            chrome = Chrome(browser, profile)
            try:
                chrome.send("Emulation.setEmulatedMedia", {"features": [{"name": "prefers-reduced-motion", "value": "reduce"}]}, chrome.session)
                part(chrome)
            finally:
                chrome.close()
    print("PASS: " + ", ".join(p.__name__ for p in PARTS if not only or p.__name__ in only))
