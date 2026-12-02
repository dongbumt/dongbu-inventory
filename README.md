# 동부엠티 ERP

정적 HTML 화면과 Google Apps Script 백엔드로 구성된 ERP 도구입니다.

## 배포 설정

### 1. Apps Script 스크립트 속성

Apps Script 편집기에서 **프로젝트 설정 > 스크립트 속성**에 아래 값을 등록합니다.

| 속성명 | 필수 | 용도 |
| --- | --- | --- |
| `SHEET_ID` | 필수 | ERP 데이터를 저장할 Google Sheets 문서 ID |
| `EKAPE_TRACE_SERVICE_KEY` | 선택 | 축산물이력제 `traceNoSearch` 조회용 serviceKey |
| `MTRACE_USER_ID` | 선택 | mtrace 일괄 조회 userId |
| `MTRACE_API_KEY` | 선택 | mtrace 일괄 조회 apiKey, 별도 `EKAPE_TRACE_SERVICE_KEY`가 없을 때 fallback |

민감 값은 소스 코드에 직접 넣지 않습니다.

### 2. 화면의 Google Sheets 연동 URL

`index.html`을 처음 열면 Apps Script 웹앱 URL을 입력하는 설정 화면이 표시됩니다.
한 번 저장하면 브라우저 `localStorage`에 보관됩니다.

URL 형식:

```text
https://script.google.com/macros/s/.../exec
```

오프라인으로 사용할 경우 설정 화면에서 **오프라인으로 사용**을 선택합니다.

## Apps Script 자동 배포

이 프로젝트는 `clasp`로 `Code.gs`와 `appsscript.json`만 Apps Script에 업로드하도록 설정되어 있습니다.

초기 1회 준비:

```powershell
npm install -g @google/clasp
clasp login
Copy-Item .clasp.json.example .clasp.json
```

그 다음 `.clasp.json`의 `scriptId` 값을 Apps Script 프로젝트의 스크립트 ID로 바꿉니다.

업로드:

```powershell
.\tools\deploy-appsscript.ps1
```

업로드 후 새 버전까지 생성:

```powershell
.\tools\deploy-appsscript.ps1 -CreateVersion
```

기존 웹앱 배포 URL까지 같은 주소로 갱신:

```powershell
.\tools\deploy-appsscript.ps1 -DeploymentId "기존_배포_ID"
```

배포 ID는 `clasp deployments` 또는 Apps Script의 **배포 관리** 화면에서 확인합니다.

## 배송기사 모바일 근태

배송기사는 아래 전용 화면에서 기사별 아이디와 비밀번호로 로그인한 뒤 GPS 출퇴근을 기록합니다.

```text
https://dongbumt.github.io/dongbu-inventory/driver-attendance.html
```

Supabase SQL Editor에서 다음 파일을 번호순으로 한 번씩 실행합니다.

1. `supabase/schema-rpc-09a-driver-tables.sql`
2. `supabase/schema-rpc-09b-driver-admin.sql`
3. `supabase/schema-rpc-09c-driver-locations.sql`
4. `supabase/schema-rpc-09d-driver-login.sql`
5. `supabase/schema-rpc-09e-driver-state.sql`
6. `supabase/schema-rpc-09f-driver-clock.sql`
7. `supabase/schema-rpc-11a-driver-flexible-tables.sql`
8. `supabase/schema-rpc-11b-driver-state.sql`
9. `supabase/schema-rpc-11c-driver-clock.sql`
10. `supabase/schema-rpc-11d-driver-events.sql`
11. `supabase/schema-rpc-11e-driver-admin-data.sql`
12. `supabase/schema-rpc-11f-driver-admin-write.sql`
13. `supabase/schema-rpc-12-driver-region-bonus.sql`
14. `supabase/schema-rpc-13-driver-default-break.sql`
15. `supabase/schema-rpc-14-driver-address-label.sql`
16. `supabase/schema-rpc-15-driver-region-from-address.sql`
17. `supabase/schema-rpc-16-driver-break-minimum.sql`
18. `supabase/schema-rpc-17a-mobile-admin-tables.sql`
19. `supabase/schema-rpc-17b-mobile-admin-login.sql`
20. `supabase/schema-rpc-17c-mobile-admin-accounts.sql`
21. `supabase/schema-rpc-17d-mobile-admin-data.sql`
22. `supabase/schema-rpc-17e-mobile-admin-driver-week.sql`
23. `supabase/schema-rpc-17f-mobile-admin-schedule-write.sql`

ERP의 `배송기사근태` 메뉴에서 기사 계정을 설정합니다. 근무장소 사전등록은 필요하지 않으며 모바일 버튼을 누른 서버시각과 GPS 좌표가 기록됩니다. 현재 좌표는 모바일에서 시·구 단위의 간단 주소로 변환되어 화면에 표시됩니다. 관리자 화면에서는 누락 기록 수기입력과 기존 기록 수정·삭제를 할 수 있습니다. 기사 비밀번호는 해시로만 저장되며 모바일 로그인에는 만료되는 별도 세션 토큰을 사용합니다.

기사 계정의 새 비밀번호는 **숫자 4자리**로 설정합니다. `0123`처럼 앞에 0이 있어도 유지됩니다. 기존 비밀번호는 자동 변경되지 않으며 계속 로그인할 수 있습니다. 계정 수정 시 비밀번호 칸을 비우면 기존 비밀번호를 유지하고, 새 비밀번호를 저장하면 기존 기사 로그인 세션은 종료됩니다. 서버 업그레이드는 `supabase/schema-rpc-35-driver-four-digit-pin.sql`을 실행합니다.

### 차량 온도기록지

배송기사 전용 화면의 **차량 온도기록지 전송**에서 사진 촬영 또는 사진 선택 후 네 모서리를 확인하고 기록일을 선택해 전송합니다. 차량번호는 기록지 상단에서 자동으로 읽어 채웁니다. 종이가 밝고 배경이 어두우면 영역을 자동 제안하며, 인식이 어려운 사진은 터치로 모서리를 직접 조정할 수 있습니다. 출력할 기록지 글자는 재작성하지 않고 원본 영역을 원근 보정하여 사용합니다.

차량번호 인식은 휴대전화 브라우저 안에서 실행되며 외부 OCR 서비스로 사진을 보내지 않습니다. `차량번호` 표시가 있는 줄만 사용하고 날짜·온도 숫자를 차량번호로 추측하지 않습니다. 인식된 번호가 다르면 수정하고, 흐린 사진이나 인식 도구 로딩 실패 시에는 **다시 인식** 또는 직접 입력을 사용할 수 있습니다. 새 사진은 이전 기록의 차량번호를 이어받지 않습니다. 최초 인식 때만 인식 도구를 내려받아 잠시 걸릴 수 있습니다.

전체 촬영사진은 브라우저 메모리에서만 처리하고 서버로 보내지 않습니다. 잘라낸 JPG 기록지만 별도 DB 테이블에 보관하며 외부 AI 서비스로 보내지 않습니다. 사진 파일을 PC에 따로 저장할 필요가 없습니다. 재전송에는 같은 요청번호를 사용해 중복·덮어쓰기를 방지합니다.

사무실은 **배송기사근태 → 차량 온도기록지 → 보기 / 출력**을 사용합니다. 해당 메뉴의 조회 권한이 필요하며 기사는 본인 기록만 조회할 수 있습니다. A4 세로, 배율 **100% / 실제 크기**로 출력하고 페이지 맞춤은 끕니다. 이미지 가로 폭은 CSS `55mm`로 고정됩니다. 긴 기록지는 축소하지 않고 최대 260mm씩 나눠 한 장에 최대 세 열로 배치합니다. 처음 출력할 때 5.5cm 기준선을 자로 확인해주세요.

서버 설치: 기존 기사 로그인·M02 권한 설정 이후 `supabase/schema-rpc-34-driver-temperature-records.sql`을 실행합니다. 원본사진 저장소나 외부 OCR API 키는 필요하지 않습니다.

## 생산품 행별 재고와 비고

생산일보의 **생산품 각 행**에 비고를 입력합니다. 새 생산 행에는 프로그램이 고정 관리번호를 부여하므로 품목·원산지·이력번호·생산일·포장·단가가 모두 같거나 비고가 같아도 서로 다른 재고로 관리합니다. 행 순서를 바꾸거나 비고를 수정해도 관리번호는 유지됩니다. 재고현황·재고 선택 팝업·작업지시 원료 선택에서 비고와 관리번호를 확인하고, 재고 CSV와 인쇄물에도 함께 표시합니다.

출고·일괄출고·생산 재투입은 선택한 생산 행에서만 차감하며, 지점이동은 같은 관리번호를 유지한 채 지점별 잔량으로 나눕니다. 실사 조정도 선택한 행에 반영합니다. 생산일보 수정·삭제 시 이미 연결된 출고·사용·이동·조정 내역을 검사합니다.

기존 관리번호가 없는 생산품과 과거 출고는 **기존 합산 재고를 유지**합니다. 과거 출고를 새 생산 행에 임의로 배분하거나 잔량을 다시 입고하지 않습니다. 기존 생산일보를 수정할 때도 원래 행에는 번호를 소급 부여하지 않으며, 새로 추가한 생산 행부터 행별 관리가 적용됩니다.

새로 저장하는 일반 **입고**도 입고 건마다 고유 재고원본 번호를 발급합니다. 따라서 같은 품목·LOT라도 단가나 입고일이 다른 두 입고를 각각 선택해 출고·생산 투입할 수 있으며, 선택한 원본 번호가 거래에 저장됩니다. 이후 연결된 입고의 품목·LOT·원산지·규격·보관장소·단가는 변경할 수 없고, 이미 출고·사용한 중량보다 입고중량을 줄일 수도 없습니다. 관리번호가 없는 기존 입고·생산·출고 기록은 변환하거나 재계산하지 않고 기존 합산 방식으로 유지됩니다.

거래·재고의 **삼성웰스토리**에서 유통사가 삼성웰스토리인 제품스펙의 영업담당, 월사용량, 월 출고량과 현재 비축재고를 조회합니다. 스펙별로 품목관리에 등록한 원료육이나 제품을 검색해 표준 비고와 연결합니다. 생산일보의 생산품 비고에 직접 입력하거나 등록 비고를 검색해 선택합니다. 같은 제품의 비고에 표준 비고 전체가 들어 있으면 연결됩니다. 예를 들어 `푸드박스(제육) 추가 납품`은 `푸드박스(제육)` 스펙으로 집계됩니다. 띄어쓰기는 무시하며, 직접 선택한 스펙과 비고 전체가 일치하는 표준 비고·별칭을 우선합니다. 여러 표준 비고가 부분 일치하면 **연결 확인**에서 스펙을 골라 해당 비고를 별칭으로 등록할 수 있습니다. 기존 생산·출고·매출 기록과 과거 삼성 거래처/작업스펙 원본도 보존합니다.

서버 설치: 기존 38번까지 적용한 뒤 **`supabase/schema-rpc-39-production-stock-rows.sql`**, 이어서 **`supabase/schema-rpc-44-stock-source-tracking.sql`**을 적용합니다. Supabase CLI에서는 `supabase/migrations/20260913090000_production_stock_rows.sql`, `supabase/migrations/20260917090000_stock_source_tracking.sql` 순서입니다. 서버를 먼저 갱신한 후 새 화면을 배포해야 라벨 생산완료의 행번호 생성과 신규 입고 재고원본·서버 검증까지 함께 적용됩니다. Apps Script 연동은 수정된 `Code.gs`를 함께 배포합니다. 기존 업무 데이터의 일괄 변환이나 삭제는 수행하지 않습니다.

검증: `node tools/test-production-row-stock.cjs --browser`, `node tools/test-stock-report.cjs`, `node tools/test-label-production.cjs`, `node tools/test-workorder-label.cjs`. 가상 자료로 같은 조건의 생산 30/70kg 분리, 신규 입고원본 두 건의 개별 출고·사용, 비고 수정·행 순서 변경, 재투입·이동·조정, 과거 재고 유지와 삼성 입력 제거를 확인합니다. 브라우저 검증에는 Playwright가 필요합니다. `node tools/test-mobile-stock-rows.cjs`는 모바일 집계를 검사하고, `tools/check-production-stock-rows-db.ps1`, `tools/check-stock-source-tracking-db.ps1`은 연결된 DB에서 스키마와 가상 거래를 트랜잭션 안에서 검증한 뒤 **항상 전체 롤백**합니다.

라벨 분할 생산품의 이력번호 정정은 생산일보 수정 화면에서 번호를 바꾼 뒤 저장 시 변경 전후 번호를 확인합니다. 서버는 라벨별 재고 연결과 생산입고를 함께 갱신하며 고유바코드·인쇄 원본·분할 중량·박스수는 보존합니다. PDA 조회·이후 출고·반입에는 정정된 재고 이력번호가 적용되지만 재출력은 기존 인쇄 내용을 유지합니다. 출고·재투입·이동·조정·작업지시에 연결된 재고 및 PDA 처리된 생산일보의 기존 수정 제한은 유지합니다. 정정자와 변경 전후 번호는 변경 이력에 기록하며, 다른 PC에서 이미 번호를 변경했다면 오래된 수정은 거부합니다.

서버에 `supabase/schema-rpc-72-label-stock-lot-correction.sql`을 먼저 적용한 뒤 화면을 배포합니다. 설치 자체는 업무 데이터를 변경하지 않습니다. `tools/check-label-stock-split-db.ps1 -LotCorrection`은 새 스키마와 가상 자료를 항상 롤백하여 검증하며, 배포 후에는 `-Installed -LotCorrection`으로 확인합니다. 화면 검증은 `node tools/test-production-row-stock.cjs --browser`를 실행합니다.

## 부자재 관리 · 성적서와 LOT별 실사

품목 등록·수정에서 **성적서 관리 여부와 최근 성적서 날짜**를 입력합니다. 성적서는 외부에서 보관하며 ERP에는 파일을 등록하지 않습니다. 최근 날짜의 6개월 뒤를 다음 갱신일로 계산하고, 그 1개월 전부터 품목표와 상단 요약에 빨간 알림을 표시합니다. 월말은 해당 월의 마지막 날로 맞춥니다. 관리 대상인데 날짜가 없으면 등록 필요로 표시합니다. 기존 품목은 관리 안 함이 기본이고, 관리 해제 시 입력한 날짜는 보존합니다. 기존 입고의 성적서명도 삭제하지 않습니다.

**부자재 재고현황**에 기존 입고 LOT 목록의 월별 조회·검색·CSV·삭제 기능을 통합했습니다. 기본은 전체 입고월의 LOT별 재고이며 입고수량·사용수량·실사조정·현재고를 표시합니다. 검색, 입고월, 재고 상태는 화면·CSV·LOT 실사시트에 동일하게 적용됩니다. 입고 건의 ID로 집계하므로 같은 품목·LOT 표기라도 서로 다른 입고의 재고가 합쳐지지 않습니다.

각 LOT의 **실사** 버튼에서 당일 실제 수량과 담당자·비고를 입력하면 `실제 수량 − 현재 전산재고`를 고정 조정량으로 기록합니다. LOT 현재고는 `입고 − 생산 사용 + 실사조정 합계`이며 생산일보의 사용 가능 수량에도 동일하게 반영됩니다. 수량 0도 실사할 수 있습니다. 서버의 최신 재고를 확인하고 저장할 때 기대 수량을 다시 검증하며, 충돌 시 변경된 재고를 확인한 뒤 다시 저장해야 합니다. 저장 실패 시 입력값은 남고 재고는 바뀌지 않습니다. 실사 삭제는 해당 조정만 취소합니다. 사용·실사 이력이 연결된 입고 LOT은 삭제할 수 없습니다.

과거 품목 단위 실사는 **품목별 합계**에서 확인·삭제할 수 있습니다. 기존 실사반영 재고는 과거 품목 실사 기준을 보존하며, 차이를 LOT에 임의 배분하지 않아 LOT 재고합계와 다를 수 있습니다. 새 실사는 LOT에만 연결됩니다.

배포 시 `supabase/schema-rpc-40-submaterial-stock-count.sql`과 `Code.gs`를 먼저 적용한 다음 화면을 배포합니다. DB40은 실사 전용 조회·저장·삭제 RPC와 권한·동시 변경 검증을 추가하며, 기존 품목·입고·실사 자료를 다시 작성하지 않습니다. GAS 매핑에도 품목 성적서 필드와 LOT 실사 필드를 추가했습니다.

검증: `node tools/test-submaterial-certificates.cjs`, `node tools/test-submaterial-save-queue.cjs`, `node tools/test-submaterial-lot-stock.cjs` (Playwright / Chrome 필요, `--unit-only`는 계산·저장 검증). 날짜·월말 경계, LOT별 조정과 취소, 서버 실패·충돌, 생산 사용 가능 수량, 기존 실사 보존, 통합 검색·CSV·인쇄를 가상 자료로 확인합니다. `supabase/tests/check-submaterial-stock-count-db.ps1`은 연결된 DB에서 설치·권한·동시 변경 검증 후 전체 롤백합니다.

## PDA 제품 입출고

PM351 Android 11의 Chrome에서 `https://dongbumt.github.io/dongbu-inventory/pda.html`에 접속합니다. 기존 ERP 사용자로 로그인하며 거래내역 조회·등록과 재고현황 조회 권한이 필요합니다. 새 테이블과 RPC는 `supabase/schema-rpc-53-pda-product-movements.sql`, 재고 충돌 보호는 `supabase/schema-rpc-54-pda-registered-stock-guards.sql` 순으로 설치합니다. 기존 재고·생산일보·출력이력은 변환하지 않습니다.

생산완료된 제품 고유바코드만 사용합니다. 최초 입고 확인은 기존 생산입고에 연결만 하므로 중량을 더하지 않으며, 출고는 박스별 차감, 같은 라벨의 반입은 재고를 복원합니다. 스캔 후 목록을 확인하고 확정해야 저장됩니다. 중복·동시 처리와 응답 누락 재시도는 서버에서 검증합니다. 스캐너 설정, 지원 범위와 시험 방법은 [PDA 안내](pda.md)를 참고하세요.

## 작업지시 · 라벨 중량 선택

생산관리 → 작업지시의 원료육·생산물 제품명 옆 **검색** 버튼으로 생산일보와 같은 선택 팝업을 엽니다. 원료육은 LOT·브랜드·등급·공장번호·지점·현재고를 확인할 수 있고, 생산물은 품목관리의 등록 제품을 선택합니다. 검색칸에서 Enter 또는 F4로도 열 수 있습니다.

새 작업지시는 생산 중량 없이 저장할 수 있습니다. 라벨전용 페이지와 ERP 라벨출력에서 **라벨 1장 중량(KG)**을 선택하거나 직접 입력한 뒤 매수를 정해 출력합니다. 중량은 0보다 큰 값으로 소수 둘째 자리까지 입력합니다. 기존 작업지시의 중량은 기본값으로 표시되며, 출력할 때 바꾼 중량은 원본 작업지시를 변경하지 않습니다. 출력이력에는 당시 중량을 저장하여 혼합 중량의 생산량 합계와 재출력에 사용합니다.

라벨 인쇄 문서는 ERP와 라벨전용 화면이 공통으로 사용합니다. **70×100mm 또는 100×100mm**, 페이지 여백 0, 라벨 1장당 1페이지를 지정하며 인증 마크와 글꼴을 준비한 뒤 인쇄를 요청합니다. 설정 안내·버튼은 종이에 인쇄되지 않습니다. 기존 라벨 서식과 출력이력/생산량 계산은 변경하지 않습니다.

라벨전용 화면의 **출력·재출력은 팝업 없이 숨김 iframe**에서 실행합니다. Windows Edge 자동인쇄 정책이 켜져 있으면 작업 화면을 유지한 채 인쇄 요청이 진행됩니다. 정책이 없는 다른 PC에서는 브라우저 인쇄 확인창이 정상적으로 나타납니다. **미리보기 버튼만** 기존 미리보기 창을 열며 자동 인쇄하지 않습니다. ERP 본 화면의 인쇄용 창은 기존 방식을 유지합니다.

출력이력 저장에 실패하면 인쇄하지 않습니다. 저장 후 이미지 준비·인쇄 요청에 실패하면 저장된 이력은 보존하고 본 화면에서 안내하므로, 실제 출력 여부를 확인한 후 해당 이력에서 재출력합니다. 인쇄 요청은 순서대로 처리하며 브라우저의 `afterprint` 알림 후 내부 프레임을 정리합니다. 이 알림은 인쇄 취소 때도 발생할 수 있어 실제 프린터 출력 성공을 뜻하지 않습니다. 종료 알림이 2분 안에 오지 않으면 경고하되 진행 중일 수 있는 문서를 임의로 없애거나 자동 재출력하지 않습니다. 실제 출력·인쇄창 확인 후 필요하면 화면을 새로고침합니다.

라벨 위에 날짜·“라벨 출력”이 찍히거나 큰 여백 때문에 아래가 잘리면 브라우저 인쇄창의 **머리글/바닥글을 해제**, **여백 없음**, **배율 100%**, **한 면에 1페이지**, 프린터 용지를 실제 라벨 크기로 설정하세요. 자동인쇄 중에는 Windows 기본 프린터의 기본 용지 설정도 확인해야 합니다. 웹페이지는 사용자가 저장한 인쇄 설정이나 프린터의 인쇄 불가능 영역을 강제로 변경할 수 없습니다. 한 장만 시험 출력하세요. ERP 본 화면의 인쇄용 창에서 ‘인쇄창 다시 열기’를 누르면 출력이력을 새로 저장하거나 생산량을 더하지 않고 동일 내용으로 다시 인쇄합니다.

양쪽 테두리 잘림을 줄이기 위해 **용지 크기와 위쪽 시작 위치는 유지**하고, 좌우 2mm 안전 여백을 둡니다(70mm 용지의 내용 폭 66mm, 100mm 용지는 96mm). HACCP 원본 파일과 도형·문구는 바꾸지 않고 공통 인쇄 문서의 CSS로 청록색·주황색을 검정에 가깝게, 흰 글자·바탕을 흰색으로 표시합니다. ERP 본 화면과 라벨전용 화면의 인쇄·재출력에 동일하게 적용하며 프린터 농도, SM 설정, 생산량 및 출력이력 저장 방식은 변경하지 않습니다. 실제 라벨에서 테두리와 마크를 확인한 뒤 여러 장을 출력하세요.

검증: `node tools/test-workorder-label.cjs` (Playwright 필요, 서버 저장과 인쇄는 테스트 대체 구현 사용).

팝업 없는 인쇄 검증: `node tools/test-label-hidden-print.cjs` (Playwright / Chrome, `CHROME_PATH`로 Edge 경로 지정 가능). 숨김 프레임, 팝업 차단 상태, 연속 클릭, 다중 요청 순서, 이미지 지연·실패, 저장 실패, 저장 후 인쇄 오류, 미리보기 보존, 종료 알림 누락과 지연 정리를 검사합니다. 실제 프린터·서버 데이터는 사용하지 않습니다.

인쇄 검증: `node tools/test-label-print-layout.cjs` (Playwright, `pngjs`, Poppler `pdfinfo`·`pdftoppm`, Python `pypdf` 필요; 필요 시 `PYTHON_PATH`로 Python 경로 지정). 실제 프린터·업무 데이터에 접근하지 않고 두 용지 크기의 PDF 페이지 수, 상하 여백, 머리글·바닥글 제외, 제조원 주소, 인쇄용 팝업의 로딩 완료, 미리보기·재시도·이미지 실패 시 중단을 검사합니다. ERP 본 화면과 라벨전용 화면의 PDF를 203dpi로 렌더링하여 좌우 2mm 여유, 테두리 연속성, HACCP의 진한 흑백 표시와 흰 글자 보존도 확인합니다.

### 라벨 PC 원클릭 인쇄 (Edge)

사용자 동의를 받은 **POS-PC의 현재 Windows 사용자**에만 `tools/set-label-edge-silent-printing.ps1 -Action Enable`을 실행합니다. 기본 동작인 `-Action Status`는 조회만 하며 `-Action Restore`는 적용 전 값을 복원합니다. 설정 명령 자체는 라벨을 출력하지 않습니다. 사무실 PC에서는 실행이 차단됩니다.

Microsoft Edge 144 이상에서 공식 `SilentPrintingEnabled` 정책을 사용합니다. **ERP 전용 창에 한정되지 않고 해당 Windows 사용자의 모든 Edge 프로필**에서 인쇄 확인 없이 Windows 기본 프린터·기본 설정으로 출력됩니다. 인쇄 미리보기가 잠깐 보였다 자동으로 닫힐 수 있습니다. 정책 자체는 웹페이지 팝업과 별개이며, 라벨전용 화면의 출력·재출력은 프로그램에서 숨김 프레임으로 처리합니다. 다른 웹페이지·PDF의 인쇄에도 적용되므로 사용 범위에 대한 동의가 필요합니다. 근거: [Microsoft 자동인쇄 정책](https://learn.microsoft.com/en-us/deployedge/microsoft-edge-policies/SilentPrintingEnabled).

명령은 `DBMT_ERP_LABEL_70x100` / `USB001` 기본 프린터, Edge 버전, 세로 방향과 약 100mm 용지 높이를 확인합니다. 현장 드라이버에서 조회된 72.39×100.08mm 용지값은 첫 1장 검증을 위해 허용하지만, 이를 실제 70mm 폭으로 간주하거나 자동으로 고치지는 않습니다. 브라우저·드라이버·실물 출력은 별도 확인이 필요합니다. 기본 프린터가 나중에 바뀌면 자동인쇄 대상도 바뀝니다.

변경 대상은 `HKCU\Software\Policies\Microsoft\Edge`의 `SilentPrintingEnabled` DWORD 값 하나뿐입니다. 최초 값을 `%LOCALAPPDATA%\DBMT-Label-Setup\edge-silent-printing-backup.json`에 보관하며 재실행 시 덮어쓰지 않습니다. 복원은 원래 없던 값이면 그 값만 제거하고, 원래 있던 값이면 그대로 복구합니다. 적용 후 다른 작업이 정책을 변경했거나 백업 사용자·컴퓨터가 다르면 덮어쓰지 않습니다. HKLM 정책, SM, 프린터 기본값/용지/농도/속도, Edge 사용자 프로필과 업무 데이터는 변경하지 않습니다. 브라우저를 강제 종료하거나 자동으로 인쇄하지도 않습니다.

적용 전 열린 인쇄창을 닫습니다. 적용 후 Edge의 `edge://policy`에서 **정책 다시 로드 → SilentPrintingEnabled = true / 상태 OK**를 확인하고, 기존 라벨 **1장만 재출력**합니다. 확인창이 남거나 위 여백·하단 잘림이 있으면 반복 출력하지 말고 결과를 확인합니다. 필요 시 `-Action Restore` 후 정책을 다시 로드합니다. 레지스트리에 값이 기록된 것만으로 Edge 정책 적용 또는 실물 출력 성공으로 판단하지 않습니다.

검증: Windows PowerShell에서 `tools/test-label-edge-silent-printing.ps1`. 레지스트리·프린터·백업 저장을 모두 테스트 대체 구현으로 바꿔, 실제 PC 설정이나 출력 없이 적용·복원·재실행·안전 조건을 검사합니다.

### 라벨 생산완료 → 생산일보

라벨전용 화면에서 **생산완료 · 생산일보 전송**을 누르면, 작업지시의 투입 원료·중량과 정상 출력 라벨의 품목·LOT·중량 합계를 생산일보에 등록합니다. 취소 라벨과 재출력 횟수는 생산량에 더하지 않습니다. 작업일은 작업지시 일자이며, 원료 사용과 생산품 입고도 같은 날짜로 함께 반영합니다.

ERP **생산관리 → 생산일보**에서 작업일자로 조회합니다. 메뉴 진입·조회 시 전송 내역을 서버에서 갱신합니다. 전송된 일보도 **수정**을 누르면 일반 생산일보처럼 작업일·번호·유형·비고, 투입 원료·생산품목·LOT·중량·단가 등을 변경하고 행을 추가·삭제할 수 있습니다. 저장 시 기존 원료 사용·생산품 입고를 수정값으로 교체하여 재고에 반영합니다. 단가를 비우면 일반 생산일보와 동일하게 자동 계산합니다. 부자재는 기존 **부자재** 버튼으로 수정합니다. 최초 전송정보와 기존 라벨 출력이력은 보존되며, 재출력은 당시 라벨 내용으로 출력됩니다.

완료 후에는 새 라벨 출력·라벨 삭제가 제한되며, 출력이력의 **재출력**은 가능합니다. ERP에서 해당 생산일보를 삭제한 뒤 라벨전용 화면을 **새로고침**하면 전송 전 상태로 돌아가며 새 출력·잘못 출력한 라벨 삭제·**생산일보 재전송**을 할 수 있습니다. 기존 출력이력은 유지되므로 잘못된 라벨만 삭제하고 필요한 라벨을 추가한 뒤 합계 중량을 확인하세요. 재전송은 새 생산일보를 만들고, 삭제된 이전 일보·전송정보는 이력으로 보존합니다. 생산일보가 남아 있는 작업은 계속 중복 전송을 차단하며, 동일 재전송 요청을 반복해도 한 번만 반영됩니다. 삭제만으로 자동 재등록하지 않습니다. 전송 전에 작업지시를 변경해 출력 당시 투입정보와 달라진 경우에는 확인을 요청합니다. 기존 출력이력·일반 생산일보를 자동으로 전송하거나 변경하지 않습니다.

서버 설치: 기존 라벨 PIN 및 M02 생산일보 권한 설정 이후 `supabase/schema-rpc-36-label-production-completion.sql`, `supabase/schema-rpc-37-label-production-full-edit.sql`, `supabase/schema-rpc-38-label-production-reopen.sql` 순서로 적용합니다. 37까지 설치된 서버는 38만 적용하면 됩니다. 일반 생산일보 저장 권한은 그대로 유지하며 라벨 PIN으로 임의의 ERP 거래를 저장할 수 없습니다. 새 출력이력은 서버 작업지시와 대조하고, 여러 브라우저의 이력을 병합하여 오래된 화면이 다른 출력이력을 덮어쓰지 않도록 합니다. 재전송은 삭제된 일보의 식별값을 확인하며, 오래된 전송 요청이 새 작업을 다시 등록하거나 덮어쓰지 못하도록 합니다.

검증: `node tools/test-label-production.cjs`, `tools/check-label-production-db.ps1` (DB 테스트 데이터와 임시 PIN 변경은 모두 롤백). 후자에 `-Apply`를 지정하면 검증 성공 시 함수·테이블 정의만 적용합니다.

## 모바일 관리자

관리자는 아래 전용 화면에서 관리자 아이디와 숫자 4자리 비밀번호로 로그인해 ERP 데이터를 조회합니다.

```text
https://dongbumt.github.io/dongbu-inventory/mobile-admin.html
```

ERP의 `모바일 관리자` 메뉴에서 계정을 등록하거나 사용 중지할 수 있습니다. 로그인 세션은 해당 브라우저에 저장되어 자동로그인됩니다. 일정관리는 모바일에서 한 건씩 안전하게 등록·수정할 수 있으며, 거래내역·생산일보·재고현황·배송기사근태·직원정보·지출관리는 조회할 수 있습니다.

## 냉동창고 요청 전용 화면

냉동창고 요청은 아래 공용 URL에서 ERP 사용자 로그인 없이, 서버가 검증하는 별도 접속코드를 입력해 사용할 수 있습니다.

```text
https://dongbumt.github.io/dongbu-inventory/cold-storage-request.html
```

PC에서는 ERP 메뉴와 동일하게 A4 미리보기를 함께 표시하고, 모바일에서는 입력과 이력 확인에 집중할 수 있도록 미리보기를 숨깁니다. 공용 화면은 전체 ERP 데이터를 조회하지 않으며 냉동창고 요청 이력과 냉동창고명·정식상호·팩스번호만 서버 함수에서 제한적으로 제공합니다. 냉동창고 목록은 PC와 모바일 모두 `거래처명(정식상호)`로 표시합니다. 요청 품목의 출고·이체처, 품명, 비고는 목록 없이 직접 입력합니다. `supabase/schema-rpc-18-cold-storage-public.sql`은 브라우저 사용자가 아닌 Supabase 서버 함수 역할에만 필요한 테이블 권한을 부여합니다.

## 회사·사업장 기준정보 (M01)

ERP의 `회사·사업장` 메뉴는 한 법인의 기본정보와 복수 사업장·재고 보관장소, 외부기관 사업장 식별번호를 중앙 관리합니다. 데이터베이스에서도 회사는 한 건만 저장할 수 있습니다. Supabase SQL Editor에서 기존 스키마 적용 후 `supabase/migrations/20260813125000_password_check_fail_closed.sql`, `supabase/migrations/20260813130000_company_master.sql`, `supabase/migrations/20260813131000_cold_storage_company_snapshot.sql` 순서로 실행합니다. 확인된 동부엠티 법인·가공장 증빙 값은 `supabase/migrations/20260814090000_m01_official_master_data.sql`로 별도 등록합니다. 분할 설치 방식에서는 가운데 마이그레이션 대신 같은 내용의 `supabase/schema-rpc-19-company-master.sql`을 한 번만 실행합니다.

사업장 유형은 본점·사무소·공장·자사창고·외부창고 등으로 구분합니다. 자사나 임차 장소뿐 아니라 외부 냉동창고에 보관한 당사 소유 재고도 `외부창고` 재고 보관장소로 등록할 수 있습니다. 외부창고는 운영 거래처 연결값과 명칭을 선택적으로 보관하며, 당사의 등록 사업장이 아니면 사업자번호를 비워둘 수 있습니다.

처음에는 기존 견적서·거래명세서·라벨·냉동창고 요청서에서 수집한 값이 `미확인` 임시값으로 표시됩니다. 데이터베이스에는 자동 등록되지 않으므로 운영 법인의 사업자등록증, 사업장 영업허가증, 대표 전화·팩스와 대조한 뒤 저장해야 합니다. 팩스 발신 선택 두 개는 별도 `문서 발신 프로필`로 관리하며 법인정보를 복제하지 않습니다. 프로필에는 표시명, 회신 이메일·팩스, 인감 이미지와 비밀값이 아닌 Edge secret 별칭만 저장합니다. API 키·비밀번호·인증서는 이 화면에 저장하지 않습니다.

기준정보는 거래명세서, 견적서, ERP/전용 라벨, 냉동창고 요청서, 필요서류 메일·팩스 발신정보에서 사용됩니다. Edge Function 변경사항을 반영하려면 `send-document-request`를 다시 배포해야 합니다. 기존 발행 기록의 재출력 값이 바뀌지 않도록 새 견적서와 냉동창고 요청에는 발행 당시 회사·사업장정보 스냅샷이 함께 저장됩니다.

공용 냉동창고 화면은 운영 결정에 따라 별도 접속코드 없이 사용합니다. 이 경우 요청 이력 조회·저장·삭제·팩스 기능이 공개된다는 위험을 수용한 상태입니다. 향후 필요하면 접속코드의 SHA-256 값만 Edge Function secret `COLD_STORAGE_PUBLIC_ACCESS_SHA256`에 저장해 즉시 접속 제한을 활성화할 수 있습니다. 기존 ERP 비밀번호는 유지하되 주기적 변경을 권장합니다.
