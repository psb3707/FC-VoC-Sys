#!/usr/bin/env python3
"""역할별 주요 흐름의 조작 수·스크롤·화면 전환을 실제 브라우저에서 재고 캡처한다(역할별 UX 개선, 수정 전후 비교).

사용: python3 scripts/ux_flow_measure.py <이름(before|after)>
결과: target/ux-measure/<이름>/metrics.json, metrics.md, <해상도>/*.png (Git 제외)
- 클릭 수는 시나리오에서 실제로 누른 버튼 수다(입력란에 글 쓰기는 따로 센다).
- 스크롤은 그 화면의 스크롤 영역 전체 높이 - 보이는 높이(px). 0이면 스크롤 없이 다 보인다.
- "보임"은 그 요소의 아래쪽이 스크롤 없이 보이는 영역 안에 있는지다.
- 실무 사용자 테스트가 아니다. 같은 가상 시나리오에서 화면 구조만 비교한다.
"""
import json
import pathlib
import sys
import tempfile

from field_verification_check import open_real, run
from ui_check import Chrome, find_browser

ROOT = pathlib.Path(__file__).resolve().parents[1]
SIZES = [(1280, 720), (1366, 768), (1920, 1080)]

M = """
window.__clicks = window.__clicks || 0;
const press = async (label, scope) => {
  const b = await wait(() => [...document.querySelectorAll((scope ? scope + ' ' : '') + 'button, summary, [role=button]')].find(x => {
    if (!x.getClientRects().length || x.disabled || x.closest('[hidden]')) return false;
    const t = (x.matches('.pn-choice') ? x.querySelector('span').textContent : x.textContent).trim().replace(/^✓ /, '');
    return t === label && (!document.querySelector('#ledger-dialog:not([hidden])') || x.closest('#ledger-dialog'));
  }));
  b.click(); window.__clicks++; await new Promise(r => setTimeout(r, 200));
};
const type = async (sel, text) => { const i = await wait(sel); i.value = text; i.dispatchEvent(new Event('input', { bubbles: true })); window.__typed = (window.__typed || 0) + 1; };
const scrollOf = (sel) => { const e = $(sel); return e ? Math.max(0, Math.round(e.scrollHeight - e.clientHeight)) : null; };
const visible = (sel, box) => { const e = typeof sel === 'string' ? $(sel) : sel, b = $(box); if (!e || !b) return false;
  const r = e.getBoundingClientRect(), v = b.getBoundingClientRect(); return r.top >= v.top - 1 && r.bottom <= v.bottom + 1; };
const editable = (root) => [...$(root).querySelectorAll('input, select, textarea')].filter(x => x.getClientRects().length && !x.closest('details:not([open])') && x.type !== 'hidden').length;
const cards = (root) => [...$(root).querySelectorAll('.pn-card')].filter(x => x.getClientRects().length && !x.closest('details:not([open])')).length;
"""


def measure(chrome, w, h, out):
    at = lambda f, a: open_real(chrome, f, a, w, h)
    do = lambda js: run(chrome, M + js)
    shot = lambda name: chrome.screenshot(out / f"{name}.png")
    r = {}
    # 1) 설계사: AI 문의(대표 시연) → 확인 화면 → 완료 화면
    at("index.html", "#role=FC&user=U-013&panel=intake&step=assistant")
    r.update(do("""window.__clicks = 0;
      await click('[data-index="3"]'); window.__clicks++;
      for (const x of ['네, 진행이 어려워요','안드로이드(갤럭시 등)','문자·메신저 앱 안에서 바로','네, 기다리고 계세요','확인한 내용으로 접수하기']) await press(x);
      await wait(() => location.hash.includes('step=review') && ($('[data-send-summary]') || $('[data-identity]')) && $('#quick-route') && !$('#quick-route').innerText.includes('확인하고 있어요'));
      await new Promise(r => setTimeout(r, 400));
      return { fc_clicks_to_review: window.__clicks, review_scroll: scrollOf('#pn-body'), review_inputs: editable('#pn-body'), review_cards: cards('#pn-body') };"""))
    shot("01-fc-review")
    r.update(do("""const before = window.__clicks; await press($('[data-send-summary]') ? '문의 접수하기' : '접수하기'); await wait('#quick-receipt-id'); await new Promise(r => setTimeout(r, 500));
      const contact = $('#quick-contact');
      return { fc_clicks_total: window.__clicks, receipt_scroll: scrollOf('#pn-body'), receipt_contact_visible: !!contact && visible(contact, '#pn-body'),
        receipt_cards: cards('#pn-body') };"""))
    shot("02-fc-receipt")
    # 2) 현업: 새 알림 → 문의 상세 → 담당하기 → IT 협의 요청
    at("ledger.html", "#role=SALES&user=U-021")
    r.update(do("""window.__clicks = 0;
      $('#ld-alarm').click(); window.__clicks++;
      const item = await wait('#ld-alarm-list .alarm-item'); item.click(); window.__clicks++;
      await wait('[data-core]'); await new Promise(r => setTimeout(r, 400));
      const handle = $('[data-handle]') || $('#ld-foot .pn-btn');
      return { sales_clicks_to_detail: window.__clicks, sales_detail_scroll: scrollOf('#ld-body'),
        sales_core_visible: visible('[data-core]', '#ld-body'), sales_panel_width: Math.round($('#ledger-panel').getBoundingClientRect().width) };"""))
    shot("03-sales-detail")
    r.update(do("""window.__clicks = 0;
      await press('담당하기');
      await wait('[data-handle] [data-act=consult]'); $('[data-handle] [data-act=consult]').click(); window.__clicks++;
      await press('원인 확인'); await press('다음'); await press('기록하기');
      await wait(() => $('#ledger-dialog').innerText.includes('기록했어요'));
      return { sales_ops_claim_to_consult: window.__clicks };"""))
    # 3) IT: 협의 요청 목록 → 상세 → 협의 맡기 → 협의 결과
    at("ledger.html", "#role=IT&user=U-030")
    r.update(do("""window.__clicks = 0;
      const row = await wait('tr[data-id="R-Q1"]'); row.querySelector('[data-open]').click(); window.__clicks++;
      await wait('[data-core]'); await new Promise(r => setTimeout(r, 400));
      const facts = $('[data-problem]') || [...$('#ld-body').querySelectorAll('h4')].find(x => x.textContent.includes('①'));   // 수정 뒤: 오류 재현 정보 카드
      return { it_clicks_to_detail: window.__clicks, it_detail_scroll: scrollOf('#ld-body'),
        it_facts_visible: !!facts && visible(facts, '#ld-body'), it_facts_offset: facts ? Math.round(facts.getBoundingClientRect().top - $('#ld-body').getBoundingClientRect().top) : null };"""))
    shot("04-it-detail")
    r.update(do("""window.__clicks = 0;
      await press('협의 맡기'); await wait('[data-handle] [data-act=reply]'); $('[data-handle] [data-act=reply]').click(); window.__clicks++;
      await press('현장 안내 가능'); await press('다음'); await press('기록하기');
      await wait(() => $('#ledger-dialog').innerText.includes('기록했어요'));
      return { it_ops_claim_to_reply: window.__clicks };"""))
    # 4) 설계사 조치 결과·현장 확인, 관리자 지원 현황(해결·검증 기록은 API로 만든다)
    at("index.html", "#role=FC&user=U-013")
    do("""await ApiClient.postLinkReport('D-2026-007', 'R-Q1');
      const at = (m) => new Date(Date.now() + 9 * 3600000 - m * 60000).toISOString().slice(0, 16) + ':00+09:00';
      const res = { appliedAt: at(3), scope: 'LINKED', change: '고객 동의 화면에서 뒷자리 숫자 키패드가 정상으로 나타나요.', action: 'RETRY', approved: true,
        verification: { result: 'VERIFIED', verifiedAt: at(1), usageGuide: '기존 상품소개동의 절차대로 진행해 주세요.' } };
      await ApiClient.postStatus('D-2026-007', { from: 'RECEIVED', to: 'RESOLVED', eventId: 'ux-resolve', actorId: 'U-030', resolution: res });
      return true;""")
    at("index.html", "#role=FC&user=U-013&panel=known&tab=mine&item=R-Q1")
    r.update(do("""await wait('#kn-body .kn-card.is-target'); await new Promise(r => setTimeout(r, 400));
      const v = $('#kn-body .kn-card.is-target [data-verify-event], #kn-body .kn-card.is-target [data-verify]');
      return { fc_verify_visible: !!v && visible(v, '#kn-body'), fc_card_scroll: scrollOf('#kn-body') };"""))
    shot("05-fc-verify")
    at("index.html", "#role=MANAGER&user=U-010")
    r.update(do("""window.__clicks = 0;
      $('#alarm-btn') && $('#alarm-btn').click(); window.__clicks++;
      await new Promise(r => setTimeout(r, 300));
      location.hash = '#role=MANAGER&user=U-010&panel=known&tab=team'; window.__clicks++;
      await wait(() => $('#kn-body') && $('#kn-body').innerText.length > 50); await new Promise(r => setTimeout(r, 400));
      return { mgr_clicks_to_team: window.__clicks, mgr_team_scroll: scrollOf('#kn-body') };"""))
    shot("06-manager-team")
    return r


def main():
    name = sys.argv[1] if len(sys.argv) > 1 else "run"
    base = ROOT / "target" / "ux-measure" / name
    browser = find_browser()
    if not browser:
        raise SystemExit("Chrome/Edge를 찾지 못했습니다.")
    result = {}
    for w, h in SIZES:
        out = base / f"{w}x{h}"
        out.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="ux-measure-") as profile:
            chrome = Chrome(browser, profile)
            try:
                chrome.send("Emulation.setEmulatedMedia", {"features": [{"name": "prefers-reduced-motion", "value": "reduce"}]}, chrome.session)
                result[f"{w}x{h}"] = measure(chrome, w, h, out)
            finally:
                chrome.close()
    (base / "metrics.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    keys = list(next(iter(result.values())).keys())
    lines = ["| 지표 | " + " | ".join(result) + " |", "|---|" + "---|" * len(result)]
    lines += ["| " + k + " | " + " | ".join(str(result[s].get(k)) for s in result) + " |" for k in keys]
    (base / "metrics.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
