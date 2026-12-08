# 제조 · 시뮬레이션 · 렌더 · PLM 협업 · AI · 검증 랩

## 1. 제조 워크스페이스 (**Manufacture**)

**Manufacture** 우측 인스펙터는 6개 탭(`Print`, `Sheet`, `Frame`, `Mould`, `CAM Beta`, `Cost`)으로 구성됩니다.

![Manufacture Print tab showing bed Z slice contours, 3MF multi-body packaging, embedded thumbnail toggle, Send to Slicer handoff for Bambu Studio, and Printer & Bed Placement](/shots/studio/manufacturing/manufacture-workspace-5tabs.jpg)

- *3D 프린트 & 슬라이서 핸드오프 (`Print`)*: **Hollow for printing**, **Fill with a lattice**, **Split to fit the bed**(HUD 내 **Printer** 프리셋 선택기 지원), **Print Face**(<kbd>Ctrl</kbd>+<kbd>B</kbd> 바닥면 자동 정렬), 레이어 프리뷰, **Export 3MF** / **STL**, 그리고 Bambu Studio·OrcaSlicer·PrusaSlicer·Cura 원클릭 **Send to Slicer**를 제공합니다.
- *판금 · 프레임 · 금형 · CAM · 원가*: 1:1 전개도 DXF(`Sheet`), 자동 절단 목록(`Frame`), 드래프트/파팅 분석(`Mould`), 툴패스 프리뷰(`CAM`), DFM & 제조 단가 추정(`Cost`)을 한곳에서 점검합니다.

## 2. 시뮬레이션 (**Simulate**) & 렌더링 (**Render**)

- **Simulate**: `Structural FEA`(재질, 경계조건 고정/하중, `Auto-Setup & Solve`, 폰 미세스 응력·안전계수·변위 3D 컬러맵)와 `Digital Twin`(로봇/기구 실시간 물리 시뮬레이션)을 제공합니다. (상세: [Simulate: FEA & Digital Twin](/studio/simulate))
- **Render**: 원클릭 Quick Materials(Brushed Al, Black Anodized, Stainless, Titanium, Matte ABS, Clear Acrylic), Studio Lighting 프리셋, 패스트레이싱, 샷 캡처 & A/B 슬라이더 비교, 턴테이블 영상 내보내기를 지원합니다. (상세: [Rendering](/studio/rendering))

## 3. 버전 · Live CRDT 협업 · PLM Vault & ECO

![Versions panel connected to a Cloud ProjectStore displaying Live CRDT Room, PLM Vault and ECO lifecycle badges (WIP, IN_REVIEW, RELEASED), Where-Used impact report, and Export Release Evidence Pack](/shots/studio/projects/plm-vault-live-collab.jpg)

좌측 **Versions** 탭에서 로컬 폴더, 브라우저 OPFS, 또는 **Connect cloud…**(`ProjectStore`)를 연결합니다.
- *실시간 협업 (**Live CRDT Room**)*: **Join live**로 팀원 접속 상태 확인, 파라미터 실시간 동기화, 3D 면 리뷰 핀을 공유합니다.
- *PLM 수명주기 (**PLM Vault & ECO**)*: **Check-in**(`WIP`) → **Review**(`IN_REVIEW`) → **Release**(`RELEASED`, B-Rep/DFM/간섭 게이트 검증), **Used**(Where-Used 영향도 조회), **ERP CSV**(롤업 MBOM 내보내기) 및 1-클릭 **Release Evidence Pack**(`.zip`)을 생성합니다. (상세: [Projects and versions](/studio/projects))

## 4. AI Copilot & 0 ms **Instant CAD**

![Instant CAD offline parametric copilot generating a 60 x 60 x 8 mm NEMA-17 bracket with four M4 holes, synchronized Specs parameters, DFM pass readout, and interactive Feature DAG](/shots/agent/instant-parametric-copilot.jpg)

- *0 ms 오프라인 **Instant CAD***: 외부 API 키 없이도 우측 **AI** 패널 상단의 **Instant CAD**를 눌러 한국어/영어 프롬프트로 즉시 watertight B-Rep 솔리드를 생성하고, Feature DAG와 좌측 **Specs** 슬라이더를 양방향 동기화해 반복 수정할 수 있습니다.
- *공간 핀 & 승인 이력*: 뷰포트 형상을 클릭하고 <kbd>⌘K</kbd>(3D Spatial Pin)로 바로 편집을 요청하고, **Approval history** → **Check working model** / **Prepare repair**로 요구사항 회귀를 검증합니다. (상세: [Designing with the AI Copilot](/agent/))

## 5. **VERIFICATION LABS** (39종 인터랙티브 랩)

**Design** 우측 인스펙터 최하단의 **VERIFICATION LABS**(`Open (39)`)를 열면 **Domain**(13), **CAE & LOD**(4), **AI & Agents**(6), **Kernel**(16) 4개 카테고리의 39종 검증 워크벤치(Mold & Die Split, Piping & HVAC ISO, CFRP Ply, Tolerance & Cpk, STEP Heal & Stress 등)를 기본 모델링 성능 저하 없이 온디맨드로 실행할 수 있습니다. (전체 인덱스: [Verification Labs](/studio/verification-labs))
