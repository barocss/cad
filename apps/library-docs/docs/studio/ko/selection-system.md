# 점 · 선 · 면 · 바디 선택 체계

BaroCSS CAD Studio는 *엔티티 우선(Entity-First)* 방식으로 동작합니다. 뷰포트에서 점, 모서리, 평면, 곡면, 바디 중 무엇을 먼저 선택했는지에 따라 우측 상단 컨텍스트 칩(`1 face · 10/16 ready`)이 실행 가능한 명령 수를 실시간으로 안내합니다.

![Planar face selected on a stepped bracket: green 1 face · 10/16 ready context chip, floating face action bar, amber prerequisite badges, and right Selection inspector](/shots/studio/modeling/part7-selection-system/stage-01-face-selection-ribbon.jpg)

## 1. 엔티티별 가능 작업 체계

| 선택 대상 | 선택 방법 | 주요 가능 명령 |
|---|---|---|
| *점 / 꼭짓점 (Vertex)* | 꼭짓점 클릭(필요 시 하단 필터를 `Vertices`로 전환) | 3D 거리 측정, 기준점, 3점 기준면(`3-Point Plane`) |
| *모서리 / 선 (Edge)* | 모서리 클릭 · 더블클릭(탄젠트 체인 자동 선택) | **Fillet**, **Chamfer**, **Flange**(판금), 기준축(**Axis**), **Sweep** / **Pipe** 경로, **Select sharp edges** |
| *평면 (Planar Face)* | 평면 클릭 | **Sketch** 바로 열기(면 위 스케치), **Extrude**, **Hole**, **Shell**, **Draft**, **Offset face**, **Vent / Grill**, **Mounting boss**, **Text relief**, **Print Face** (<kbd>Ctrl</kbd>+<kbd>B</kbd>) |
| *원통·곡면 (Cylindrical / Curved Face)* | 원통 외벽/내벽 또는 자유곡면 클릭 | **Thread**, **Bearing**, **O-ring gland**, **Keyway**(보어 내벽), **Cylindrical wrap**(원통 `+Y` 벽면), **Concentric** 메이트 |
| *바디 (Body)* | 면 더블클릭 또는 좌측 **BODIES** 트리 클릭 | **Move**, **Mirror**, **Linear pattern**, **Circular pattern**, **Combine**(합/차/교집합), **Split**, **Hollow for printing**, **Fill with a lattice**, **Split to fit the bed** |
| *스케치 / 닫힌 영역* | 스케치 완료 후 영역 선택 | **Extrude**, **Revolve**, **Sweep**, **Loft**, **Surface patch**, **Sheet plate** |
| *직접 형상 (Direct Curve/Surface)* | 좌측 `CURVES AND SURFACES` 또는 뷰포트 클릭 | **Thicken**, **Trim**, **Extend**, **Sew**, **Route bundle** |

## 2. 다중 선택(Multi-Pick) & 필터 도구

![Five sharp edges selected with the Select popover open: 5 edges · 6/16 ready context chip, floating edge action bar, Drag selection, Pick filter, and Sharp edges angle threshold](/shots/studio/modeling/part7-selection-system/stage-02-edge-selection-smart-menu.jpg)

- *추가 선택*: <kbd>Shift</kbd>-클릭으로 여러 면·모서리·바디를 누적 선택합니다 (`2+` 배지가 붙은 **Combine**, **Loft**, **Belt or chain**, **Sew** 등이 즉시 활성화됩니다).
- *하단 선택 필터*: 뷰포트 하단 바의 `Pick all` 칩에서 선택 대상을 `Faces`, `Edges`, `Vertices`, `Bodies`로 제한하면 좁은 영역의 모서리나 꼭짓점도 오클릭 없이 정확히 집을 수 있습니다.
- *박스 & 올가미 선택*: 좌→우 드래그는 완전히 포함된 요소만, 우→좌 드래그는 경계에 걸친 요소까지 선택합니다. 하단 `Select` 메뉴에서 자유형 올가미(Lasso), **Select Other**(가려진 뒷면 순환 선택), **Select sharp edges**를 쓸 수 있습니다.
- *속성 기반 & 저장된 바디 선택*: 좌측 **BODIES** 상단의 `Select bodies by properties`(체적·바운딩박스·재질 조건)와 `Saved body selections`로 대형 어셈블리의 반복 선택을 저장해 재사용합니다.

## 관련 영문 상세 가이드

- [Selection system: Point, Edge, Face, Body & Multi-Pick (English)](/studio/modeling/selection-system)
- [Construction datums, smart selection & ISO fits](/studio/modeling/construction-datums)
