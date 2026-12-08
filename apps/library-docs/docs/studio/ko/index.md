# 한국어 CAD Studio 매뉴얼

BaroCSS CAD Studio의 핵심 워크플로를 한국어로 정리한 실전 매뉴얼 모음입니다. 각 페이지는 실제 CAD Studio 화면 캡처와 함께 바로 따라 할 수 있는 단계별 절차를 제공합니다.

![CAD Studio 8-tab Design Ribbon layout with Tree/Specs/Versions left panel, 3D viewport, and right inspector](/shots/studio/tour/layout.jpg)

## 한국어 핵심 가이드 목록

| 가이드 | 다루는 핵심 내용 |
|---|---|
| [점 · 선 · 면 · 바디 선택 체계](/studio/ko/selection-system) | 엔티티 우선(Entity-First) 선택 모델, 점/모서리/평면/곡면/바디별 가능 작업, Multi-Pick, Pick 필터, 박스/올가미/스마트 선택 |
| [8개 Design 탭 빠른 시작 & 스타터 카탈로그](/studio/ko/domain-quickstarts) | **Solid**, **Surface**, **Sheet**, **Plastic**, **Parts**, **Mesh**, **Frames**, **SubD** 3-클릭 레시피, `Lib`/도메인 비활성 버튼 1-클릭 해제, 공통 **Transform & Bool** · **Construct** |
| [스케치 리본 v2 · 구속 · 기본 폰트 텍스트 · 3D 스케치](/studio/ko/sketches) | 대형 라벨 타일, 17종 도구 단축키, 수식 치수(`w = 80`), **Hide construction**, 내장 기본 폰트 **Text** + **Explode text**, 3D 와이어프레임 |
| [어셈블리 & 2D 도면](/studio/ko/assemblies-drawings) | 메이트, **Contact Stop**, **Edit part**(제자리 편집), **Assembly cut**, **STEP ASSEMBLY CHECK**, 도면 AI 코파일럿 바, **Tolerance stack** |
| [제조 · 시뮬레이션 · 렌더 · 협업 · AI · 검증 랩](/studio/ko/manufacture-simulate-render) | 6탭 **Manufacture**(Print/Slicer/Split Bed/Sheet/Frame/Mould/CAM/Cost), **Simulate**(FEA/Digital Twin), **Render**, **Live CRDT Room** & **PLM Vault & ECO**, **Instant CAD**, **VERIFICATION LABS** 39종 |

## 60초 첫 파트 만들기

1. **Design** 워크스페이스 → **Solid** 탭에서 <kbd>S</kbd>(**Sketch**)를 누릅니다.
2. <kbd>R</kbd>(**Rectangle**)로 사각형을 그린 뒤 치수를 더블클릭해 `80` → <kbd>Tab</kbd> → `50` → <kbd>Enter</kbd>를 입력합니다.
3. <kbd>C</kbd>(**Circle**)로 중앙 관통 홀을 그린 후 상단 바의 **Extrude**를 바로 눌러 깊이 `8` mm → **Apply**로 첫 B-Rep 솔리드를 생성합니다.
4. 모서리를 클릭하고 <kbd>Shift</kbd>+<kbd>F</kbd>(**Fillet**)로 라운드를 주거나, 상단 **Templates**에서 20종 엔지니어링 템플릿을 열어 바로 탐색할 수 있습니다.

## 내비게이션 · 마우스 제스처 · 히스토리 핵심

![Navigation preferences dialog showing 8 CAD mouse presets, Free Orbit, Space-hold to Pan, Orbit Around, and View Angle Lock](/shots/studio/ergonomics/navigation-presets-dialog.jpg)

- *마우스 프리셋 8종*: 하단 상태 바의 `Nav` 팝오버에서 `Default`, `Fusion 360`, `SolidWorks`, `Blender`, `Onshape`, `FreeCAD`, `Plasticity`, `Rhino` 중 익숙한 조작 방식을 선택할 수 있습니다.
- *마우스 제스처 링 & 단축키*: 우클릭 드래그 8방향 제스처 링(3D Modeling / Sketch Mode), 마지막 명령 반복(<kbd>Shift</kbd>+<kbd>R</kbd>), 대화형 단축키 가이드(<kbd>?</kbd>)를 제공합니다.
- *피처 히스토리 롤백 & 그룹*: 하단 타임라인의 노란 롤백 핸들을 드래그해 이전 시점으로 돌아가 피처를 삽입하거나 `Groups` 팝오버로 피처를 묶어 관리할 수 있습니다. (영문 상세: [Navigation, gestures & history](/studio/ergonomics))
