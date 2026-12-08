# 스케치 리본 v2 · 구속/수식 · 기본 폰트 텍스트 · 3D 스케치

**Design** 워크스페이스에서 <kbd>S</kbd>(**Sketch**)를 누르면 2D 스케치 모드로 진입합니다. 평면을 먼저 선택하지 않으면 기본 `XY (top)` 평면에 열리며, 기존 솔리드의 평면을 선택한 채 <kbd>S</kbd>를 누르면 해당 면 위에 바로 스케치가 생성됩니다.

![Sketch Ribbon with large labeled DRAW, CURVES, MODIFY, and CREATE tiles and live BAROCSS text placed immediately with the built-in ABeeZee-Regular.ttf default font](/shots/studio/sketches/sketch-ribbon-v2-text-default.jpg)

## 1. 스케치 리본 v2 & 핵심 단축키

스케치 리본은 `DRAW`, `CURVES`, `MODIFY`, `CREATE` 4개 그룹의 대형 라벨 타일로 구성됩니다. 숫자 입력창에 포커스가 있더라도 도구 단축키를 누르면 즉시 도구가 전환됩니다.

| 그룹 | 단축키 & 도구 | 활용 팁 |
|---|---|---|
| `DRAW` | <kbd>R</kbd> **Rectangle**, <kbd>C</kbd> **Circle**, <kbd>L</kbd> **Line**, <kbd>A</kbd> **Arc**, <kbd>Q</kbd> **Centre arc**, <kbd>O</kbd> **Slot** | **Line** 그리는 도중 <kbd>A</kbd>를 누르면 탄젠트 호로 자연스럽게 이어집니다 |
| `CURVES` | <kbd>I</kbd> **Ellipse**, <kbd>P</kbd> **Spline**, <kbd>B</kbd> **Bézier**, <kbd>U</kbd> **Equation curve**, <kbd>G</kbd> **Text**, <kbd>M</kbd> **Band** | **Text**는 기본 내장 폰트(`ABeeZee-Regular.ttf`)가 자동 로드되어 `.ttf` 업로드 없이 즉시 배치 → **Explode text** → **Extrude** 가능 |
| `MODIFY` | <kbd>T</kbd> **Trim**, <kbd>E</kbd> **Extend**, <kbd>K</kbd> **Split**, <kbd>S</kbd> **Select**, <kbd>D</kbd> **Dimension**, <kbd>X</kbd> 보조선 전환 | 보조선이 존재할 때 리본에 **Hide construction** 토글이 표시되어 참조를 유지한 채 화면만 깔끔히 숨길 수 있습니다 |
| `CREATE` | **Extrude**, **Thin**, **Revolve**, **Loft**, **Sweep** | 닫힌 프로파일이 완성되면 스케치에서 바로 3D 피처로 전환됩니다 |

## 2. 인라인 수식 치수 & 구속 상태 배지

- *인라인 <kbd>Tab</kbd> 치수 편집*: 사각형이나 다각형의 치수 배지를 더블클릭하고 `W = 80`, `W / 2`처럼 파라미터 수식을 입력한 뒤 <kbd>Tab</kbd>을 누르면 마우스 없이 다음 치수로 바로 이동합니다.
- *실시간 상태 배지*: 우측 인스펙터 상단에 `Closed profile ready (N)` 및 `Fully constrained` / `Under-constrained (N DOF)` / `Complex outline (64+ seg)` 배지가 실시간 표시됩니다. 분해된 텍스트나 복잡한 DXF 윤곽선(64+ 세그먼트)에서는 겹치는 세그먼트 칩을 자동으로 숨기고 포인트 표를 접어 가독성을 유지합니다.
- *열린 경로 Thin Extrude*: 선이나 베지에 곡선을 닫지 않고 **Finish open path (Thin extrude)**를 누르면 리브·보강재용 얇은 벽체를 즉시 돌출할 수 있습니다.

## 3. 3D 스케치 (와이어프레임 & 프레임 경로)

공간 배관·트러스·프레임 뼈대는 **3D sketch**에서 작업합니다:
- <kbd>1</kbd>(`XY`), <kbd>2</kbd>(`XZ`), <kbd>3</kbd>(`YZ`), <kbd>Tab</kbd>으로 작업 평면을 즉시 순환하며 3D 공간 선분을 그립니다.
- `X`/`Y`/`Z` 축 잠금 및 3D 구속(**Fixed**, **Length**, **Angle**, **Parallel**, **Perpendicular**)으로 정확한 공간 와이어프레임을 구성해 **Frames**나 **Sweep** 경로로 바로 연결합니다.

## 관련 영문 상세 가이드

- [Sketches overview](/studio/sketches)
- [Constraints, dimensions & solver](/studio/sketches/constraints-dimensions)
- [Curves, equations, bands & text](/studio/sketches/curves-bands-text)
- [3D sketch (wireframes & frames)](/studio/sketches/3d-sketch)
