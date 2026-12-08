# 어셈블리 & 2D 도면

## 1. 어셈블리 핵심 워크플로 (**Assemble**)

**Assemble** 워크스페이스에서는 **Insert part**(`.bcad` 부품 배치)와 **Library**(카탈로그 부품 삽입)로 조립품을 구성하고, 메이트·충돌 정지 드래그·제자리 편집·어셈블리 컷·STEP 검증을 수행합니다.

![In-place editing Cube 1 (shared by 2) in the Assemble workspace with translucent surrounding assembly parts and the top Editing status bar showing Finish, Cancel, and Details](/shots/studio/assemblies/in-place-edit-bar.jpg)

- *메이트 (Mates)*: **Coincident**, **Distance**, **Angle**, **Concentric**, **Tangent**, **Lock**, 커넥터 조인트(**Fastened**, **Ball**, **Universal**), **Cam**, 기어/스크류 연동 메이트를 지원합니다.
- *충돌 정지 드래그 (**Contact Stop**)*: 어셈블리 기즈모 드래그 중 **Contact Stop**을 켜면 부품이 다른 부품과 처음 접촉하는 지점에서 자동 정지해 간섭 없이 끼워 맞춤을 확인할 수 있습니다.
- *제자리 부품 편집 (**Edit part**)*: 배치된 인스턴스를 선택하고 **Edit part**를 누르면 주변 부품들이 반투명 참조로 표시된 상태에서 원본 부품을 직접 수정합니다. 상단 바의 **Finish**를 누르면 공유된 모든 인스턴스가 한 번의 Undo 단위로 일괄 업데이트됩니다.
- *어셈블리 컷 (**Assembly cut**)*: 원본 `.bcad` 부품을 건드리지 않고 조립 상태에서만 관통 홀·다웰 핀 홀을 가공합니다.
- *STEP 어셈블리 검증 & PCB 리비전 Diff*: 멀티파트 STEP(KiCad/Altium PCB 포함)을 열면 우측 **STEP ASSEMBLY CHECK** 카드가 자동으로 표시되어 누락 모델·단위·매니페스트(**Load manifest…**)·인클로저 간섭 및 리비전 Diff를 검증합니다.

## 2. 2D 엔지니어링 도면 (**Draw**)

**Draw** 워크스페이스는 3D 모델과 실시간 연동되는 1:1 mm 정투영 도면(최대 12시트, SVG/DXF/PDF 내보내기)을 생성합니다.

![Drawing workspace showing the floating AI Drawing Copilot bar (Auto-Dim, AI, Fix 4 Issues, Ask AI, AI GD&T & Review) above a 4-view A4 drawing](/shots/studio/drawings/drawing-ai-copilot-bar.jpg)

- *AI 도면 코파일럿 바*: 시트 상단 플로팅 바에서 **Auto-Dim**(자동 치수 배치), `Fix N Issues`(겹침·시트 이탈 자동 보정), `Ask AI`, `AI GD&T & Review`(기하공차/데이텀 리뷰)를 원클릭으로 실행합니다.
- *단면도 · 상세도 · 파단도*: **Add section**(Full / Half / Offset stepped / Removed / Revolved), 상세 확대도, 긴 축/프레임 파단도를 지원합니다.
- *공차 누적 계산기 (**Tolerance stack**)*: 우측 **Checks** 탭 → **Tolerance stack**을 펼치고 같은 뷰·같은 축의 공차 치수를 `+`/`−`로 조합하면 **Nominal**, **Worst-case min**, **Worst-case max**가 즉시 계산됩니다.

![Drawing Checks tab with Tolerance stack expanded, combining d3 (32 ±0.2) minus d2 (16 ±0.07) on the top view to report Nominal 16 mm, Worst-case min 15.73 mm, and Worst-case max 16.27 mm](/shots/studio/drawings/drawing-tolerance-stack.jpg)

## 관련 영문 상세 가이드

- [Assemblies and mates](/studio/assemblies) · [Robots](/studio/robots)
- [Drawings](/studio/drawings) · [BOM and quotes](/studio/bom)
