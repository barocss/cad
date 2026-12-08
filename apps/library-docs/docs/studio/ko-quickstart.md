# 한국어 빠른 시작 가이드 (Korean Quick-Start)

BaroCSS CAD Studio는 브라우저에서 바로 동작하는 정확한 B-Rep 파라미터 CAD 스튜디오입니다. 이 페이지는 한눈에 보는 빠른 시작 요약이며, 영역별 상세 한국어 문서는 [한국어 CAD Studio 매뉴얼 허브](/studio/ko/)([선택 체계](/studio/ko/selection-system) · [8개 탭 레시피](/studio/ko/domain-quickstarts) · [스케치](/studio/ko/sketches) · [어셈블리 & 도면](/studio/ko/assemblies-drawings) · [제조·시뮬·렌더·PLM·AI](/studio/ko/manufacture-simulate-render))에서 바로 볼 수 있습니다.

![CAD Studio 8-tab Design Ribbon layout with Tree/Specs/Versions left panel, 3D viewport, and right inspector](/shots/studio/tour/layout.jpg)

## 1. 60초 첫 모델링 루프

1. **Design** 워크스페이스의 **Solid** 탭에서 <kbd>S</kbd>(**Sketch**)를 누릅니다.
2. <kbd>R</kbd>(**Rectangle**)로 사각형을 그리고 치수 배지를 더블클릭해 `80` → <kbd>Tab</kbd> → `50` → <kbd>Enter</kbd>로 입력합니다.
3. <kbd>C</kbd>(**Circle**)로 내부 관통 홀을 그린 뒤 상단 바의 **Extrude**를 바로 클릭하고 깊이 `8` mm를 입력해 **Apply**를 누릅니다.
4. 상단 모서리를 클릭하고 <kbd>Shift</kbd>+<kbd>F</kbd>(**Fillet**)로 모따기/라운드를 적용하면 첫 B-Rep 솔리드가 완성됩니다.

## 2. 8개 Design 도메인 탭 & 1-클릭 해결법

상단 리본의 8개 탭(**Solid**, **Surface**, **Sheet**, **Plastic**, **Parts**, **Mesh**, **Frames**, **SubD**)은 오른쪽에 **Transform & Bool**(`Move`, `Pattern`, `Combine`)과 **Construct**(`Planes`, `Inspect`) 그룹을 공통으로 공유합니다.

- *비활성(주황 배지) 버튼 해결*: `Lib` 배지가 붙은 명령(**Bearing**, **Pulley**, **Fastener**, **Mount**, **O-ring gland**, **Connector**)을 클릭하면 안내 카드에 1-클릭 `Load sample …` 버튼이 뜹니다. 또는 상단 **Library**에서 **Load all starter samples**를 한 번 클릭하면 7종 스타터 카탈로그가 즉시 로드됩니다.
- *다른 도메인 바디가 필요할 때*: 일반 솔리드에서 **Sheet**, **SubD**, **Frames**, **Mesh**, **Parts** 전용 명령을 누르면 안내 카드에서 `Create Sheet profile`, `Create SubD box`, `Hollow part first`, `Create Frame first`, `Create Shaft first` 버튼으로 즉시 시작할 수 있습니다.
- *상세 레시피*: [Domain quick-starts (all 8 tabs)](/studio/modeling/domain-quickstarts) · [Shop rows & Starter Catalogs](/studio/rows)

## 3. 점 · 선 · 면 · 바디 선택 체계

CAD Studio는 *엔티티 우선(Entity-First)* 방식입니다. 뷰포트에서 무엇을 선택했는지에 따라 상단 우측 컨텍스트 칩(`1 face · 10/16 ready`)이 실시간으로 실행 가능한 명령을 알려줍니다.

| 선택한 대상 | 주요 가능 작업 |
|---|---|
| *점 / 꼭짓점 (Vertex)* | 기준점 생성, 3D 거리 측정, 기준면(3-Point Plane) |
| *선 / 모서리 (Edge)* | **Fillet**, **Chamfer**, **Flange**(판금), **Axis**, **Sweep** / **Pipe** 경로, 더블클릭 탄젠트 체인 선택 |
| *평면 (Planar Face)* | **Sketch** 바로 열기, **Extrude**, **Hole**, **Shell**, **Draft**, **Offset face**, **Vent / Grill**, **Text relief**, **Print Face** (`Ctrl+B`) |
| *원통·곡면 (Cylindrical/Curved Face)* | **Thread**, **Bearing** / **O-ring gland**, **Cylindrical wrap**, 동심(**Concentric**) 메이트 |
| *바디 (Body)* | **Move**, **Mirror**, **Pattern**, **Combine**(합/차/교집합), **Split**, **Hollow for printing**, **Fill with a lattice** |

- *상세 가이드*: [Selection system: Point, Edge, Face & Body](/studio/modeling/selection-system)

## 4. 스케치 · 내비게이션 · 단축키 핵심

- *스케치 리본 v2*: 대형 라벨 타일(`DRAW`, `CURVES`, `MODIFY`, `CREATE`)과 보조선 표시/숨김(**Hide construction**) 토글을 제공합니다. <kbd>G</kbd>(**Text**)와 **Text relief**는 기본 내장 폰트(`ABeeZee-Regular.ttf`)가 자동 로드되어 `.ttf` 파일 없이 즉시 텍스트 배치 → **Explode text** → **Extrude**가 가능합니다.
- *마우스 프리셋 & 제스처 링*: 하단 `Nav` 팝오버에서 Fusion 360, SolidWorks, Blender, Onshape, FreeCAD, Plasticity, Rhino 등 8종 마우스 프리셋과 8방향 마우스 제스처 링, 단축키 가이드(<kbd>?</kbd>), 하단 피처 히스토리 롤백/그룹을 설정할 수 있습니다.
- *상세 가이드*: [Sketches](/studio/sketches) · [Navigation, gestures & history](/studio/ergonomics)

## 5. 전체 워크스페이스별 매뉴얼 지도

| 영역 | 바로가기 | 핵심 내용 |
|---|---|---|
| *투어 & 템플릿* | [Tour of the studio](/studio/tour) | 6개 워크스페이스, **Templates** 20종 갤러리, Quickstart, Live MCP 동기화 |
| *솔리드 & 스케치* | [Solid basics](/studio/modeling/solid-basics) · [Constraints & solver](/studio/sketches/constraints-dimensions) · [3D sketch](/studio/sketches/3d-sketch) | Extrude/Revolve/Hole, 수식 파라미터, 구속/자유도, 3D 와이어프레임 |
| *고급 모델링* | [Loft, Sweep & Pipe](/studio/modeling/loft-sweep-pipe) · [Surfacing & SubD](/studio/modeling/surfacing-subd) · [Direct modeling](/studio/modeling/direct-modeling) | 다단면 로프트, **Route bundle**, NURBS 서피스, SubD 케이지, 히스토리 없는 직접 편집 |
| *판금 · 플라스틱 · 부품 · 메시* | [Sheet metal & gears](/studio/modeling/sheet-metal-gears) · [Plastic enclosures](/studio/modeling/plastic-enclosures) · [Mechanical parts](/studio/modeling/mechanical-parts) · [Mesh & lattices](/studio/modeling/mesh-reverse-engineering) | 전개도 DXF, CNC Dogbone, 벤트/보스/O-링/KiCad PCB, 기어·샤프트·베어링·벨트, Gyroid 래티스·Split Bed |
| *어셈블리 & 로봇* | [Assemblies & mates](/studio/assemblies) · [Robots](/studio/robots) | 메이트, **Contact Stop**, **Edit part**(제자리 편집), **Assembly cut**, **STEP ASSEMBLY CHECK**, URDF/로봇 모션 |
| *도면 · BOM · 제조 · 시뮬* | [Drawings](/studio/drawings) · [BOM & quotes](/studio/bom) · [Manufacturing](/studio/manufacturing) · [Simulate](/studio/simulate) | AI 도면 코파일럿, **Tolerance stack**, 6탭 제조(CNC/Print/Slicer/Frame/Casting), FEA & Digital Twin |
| *표시 · 렌더 · 협업 · AI* | [Display & analysis](/studio/display) · [Rendering](/studio/rendering) · [Projects & PLM](/studio/projects) · [AI Copilot](/agent/) | 단면 뷰, Zebra/두께 분석, **Reference Canvas**, PBR 렌더, **Live CRDT Room** & **PLM Vault & ECO**, **Instant CAD** 0 ms 오프라인 코파일럿 |
| *검증 랩* | [Verification Labs (39 workbenches)](/studio/verification-labs) | 우측 인스펙터 하단 **VERIFICATION LABS** 4개 카테고리(Domain, CAE & LOD, AI & Agents, Kernel) 39종 랩 인덱스 |
