# 8개 Design 도메인 탭 빠른 시작 & 스타터 카탈로그

BaroCSS CAD Studio의 모든 전문 설계 기능은 상단 **Design** 리본의 8개 탭(**Solid**, **Surface**, **Sheet**, **Plastic**, **Parts**, **Mesh**, **Frames**, **SubD**)에 기본 노출되어 있습니다. 또한 모든 8개 탭 오른쪽에 **Transform & Bool**(`Move`, `Pattern`, `Combine`)과 **Construct**(`Planes`, `Inspect`) 그룹이 공통으로 고정되어 있어 탭을 오가지 않고 변환·불리언·기준면 작업을 바로 실행할 수 있습니다.

![Surface domain tab displaying shared Transform & Bool (Move, Pattern, Combine) and Construct (Planes, Inspect) groups available across all 8 Design tabs](/shots/studio/modeling/shared-transform-construct-ribbon.jpg)

## 1. 비활성(주황 배지) 버튼 1-클릭 해결법

리본 타일이 흐리게 표시되며 주황 배지(`Lib`, `Sk`, `Face`, `Flat`, `Edge`, `2+`, `Shaft`, `Body`)가 보일 때는 해당 타일을 그대로 한 번 클릭하면 안내 카드와 *1-클릭 해결 버튼*이 나타납니다.

| 배지 | 부족한 선행 조건 | 1-클릭 해결 방법 |
|---|---|---|
| `Lib` | 카탈로그 행(Shop rows) 미로드 (**Bearing**, **Pulley**, **Sprocket**, **Coupling**, **Fastener**, **Mount**, **O-ring gland**, **Connector**) | 안내 카드의 `Load sample …` 클릭, 또는 상단 **Library** → **Load all starter samples** 클릭 |
| `Sk` / `Sk/F` | 닫힌 2D 스케치(또는 평면) 필요 | **Sketch**로 닫힌 루프를 그린 뒤 **Finish** |
| `Face` / `Flat` / `Edge` / `2+` | 뷰포트 형상 선택 필요 | 대상 면·모서리 클릭 또는 <kbd>Shift</kbd>-클릭으로 2개 이상 선택 |
| 도메인 전용 바디 없음 | 일반 솔리드에서 **Sheet**, **SubD**, **Frames**, **Mesh**, **Parts** 수정 명령 실행 | 안내 카드의 `Create Sheet profile`, `Create SubD box`, `Hollow part first`, `Create Frame first`, `Create Shaft first` 클릭 |

![Parts ribbon unlocked after clicking Load all starter samples in Library: Drives and Fastener turn ready immediately with starter Bearings, O-Rings, Mounts, and Fastener sizes loaded](/shots/studio/rows/library-starter-catalogs.jpg)

## 2. 8개 탭별 3-클릭 첫 형상 레시피

| 탭 | 3-클릭으로 바로 결과 보기 | 바로 열리는 후속 기능 |
|---|---|---|
| **Solid** | 1. <kbd>B</kbd>(**Box**) → **Apply** · 2. 윗면 클릭 · 3. <kbd>H</kbd>(**Hole**) → **Apply** | **Extrude**, **Fillet**, **Chamfer**, **Shell**, **Draft**, **Offset face**, **Linear pattern**, **Circular pattern** |
| **Surface** | 1. **Sketch**로 사각형 작성 후 완료 · 2. **Surface** → **Surface patch** → **Apply** · 3. 서피스 선택 후 **Thicken** | **Trim**, **Extend**, **Sew**(2+ 서피스), **Emboss**, **Boundary fill** |
| **Sheet** | 1. **Sheet** → **Sheet profile**(`U channel` / `L bracket`) → **Apply** · 2. 직선 플랜지 모서리 클릭 · 3. **Flange** → **Apply** | **Path Flange**, **Corner relief**, **Bead**, **Perforate**, 1:1 전개도 DXF |
| **Plastic** | 1. **Box** 윗면 선택 → **Shell**(`3` mm) · 2. 내부 바닥면 클릭 → **Mounting boss** 또는 **Vent / Grill** · 3. **O-ring gland** / **Connector**는 `Load sample …` 1-클릭 | **Lip & groove**, **Snap-fit**, **Rib**, **Text relief**(기본 폰트 자동 로드), **Cylindrical wrap** |
| **Parts** | 1. **Spur gear**, **Shaft**, **Spring**, **Cam** 중 하나 → **Apply** · 2. **Bearing** / **Pulley** / **Fastener** / **Mount**는 `Load sample …` 1-클릭 | **Meshing gear**, **Gear rack**, **Belt or chain**(풀리 2개), **Key**, **Bearing**(보어·숄더 자동 매칭), **Retaining ring**, **Dowel pin** |
| **Mesh** | 1. 솔리드 선택 → **Hollow for printing** → **Apply** · 2. **Fill with a lattice** → **Apply** · 3. **BODIES**에서 외벽 Ghost 아이콘 클릭해 내부 Gyroid 확인 | **Split to fit the bed**(HUD 내 **Printer** 프리셋 선택), **Cell Grid**, `.stl`/`.obj` 임포트 시 **Convert to B-Rep**·**Simplify mesh** |
| **Frames** | 1. **Frames** → **Frame** → 기본 3D 와이어프레임 확인 후 **Apply** · 2. 프레임 부재 선택 · 3. **End Cap**, **Gusset**(부재 2개), **Weld Bead** | **Structural member**, **Manufacture** → **Frame** 자동 절단 목록(Cut list) |
| **SubD** | 1. **SubD** → **SubD box** / **Torus** / **Tube** → **Apply** · 2. SubD 바디 선택 · 3. **Edit Cage**로 점/선/면/크리즈 조각 | 정확한 B-Spline 솔리드 변환(**Hole**, **Split**, **Draw**, STEP 내보내기 그대로 호환) |

## 관련 영문 상세 가이드

- [Domain quick-starts (English)](/studio/modeling/domain-quickstarts)
- [Shop rows & Starter Catalogs](/studio/rows)
- [Mechanical parts, shafts & drives](/studio/modeling/mechanical-parts) · [Mesh & lattices](/studio/modeling/mesh-reverse-engineering)
