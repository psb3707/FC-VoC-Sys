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


PARTS = [check_defects]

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
