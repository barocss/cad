# Suite 04 — 판금 · 플라스틱 · 제조 피처 (`TC-ENG-04`)

> 실행 명령: `pnpm qa:engine --suite=04`

| TC ID | 검증 시나리오 | 핵심 입력 / 체인 | 합격 기준 (Oracle) | 연관 이슈 |
| --- | --- | --- | --- | --- |
| **TC-ENG-04-01** | 판금 베이스 플레이트 + 90° 플랜지 + 전개도 + DXF | `43×26` 사각형 → `sheet-plate t=1.5` → 앞 모서리 `sheet-flange 20 mm · 90°` | `INV-1/2`, `body.flat` 생성(`bends.length === 1`), `flatPatternDxf` + `writeDxf` 무오류 | `studio#611`, `TC-04-04` |
| **TC-ENG-04-02** | 오프셋 서피스 → 두께 주기 → 판금 변환 → 플랜지 → 전개도 | `Bracket-01` 상단면 `offset-surface 5` → `thicken 3` → `sheet-convert` → `sheet-flange 20·90°` | **`C0 interior knot` 미분 오류 `0`**, `body.flat` 정상 생성 및 `flatRefused` 미발생 | `#4197` |
| **TC-ENG-04-03** | 판금 루버(Louver) 기본 설정 생성 | `60×40` `sheet-plate t=1.5` 상단 면 → 기본 `sheet-louver` 적용 | `GEOMETRY` 오류 없이 성공, `INV-1/2` 및 전개도 유지 | `studio#696` |
| **TC-ENG-04-04** | 관통 구멍이 있는 평면에 플라스틱 통풍구(Vent) | `Bracket-01` (`Hole Ø8` 활성) 상단 평면 → `vent` (`Linear slots`, `38.5×12` & `12×12`) | 자기교차 루프(`loops cross or touch`) 없이 단일 수밀 솔리드(`INV-1/2`) 생성 또는 안전 간섭 안내 | `#4196` |
| **TC-ENG-04-05** | 구멍 없는 평판 플라스틱 통풍구(Vent) 대조군 | `64×32×8` 평판 상단면 → `vent` (`38.5×12`) | `INV-1/2`, 체적 감소 확인 | `#4196`, `studio#513` |
| **TC-ENG-04-06** | 플라스틱 마운팅 보스(Boss) & 리브(Rib) & 스냅핏(Snap-fit) | `60×40×4` 플레이트 상단면 → `mounting-boss` + `snap-fit` | `INV-1/2`, 체적 증가, 단일 솔리드 유지 | 플라스틱 체인 |
| **TC-ENG-04-07** | 평면 위 텍스트 양각/음각(`text-relief`) | `64×32×8` 상단 평면(`+Z`) → 기본 `text-relief` | `CAPABILITY` 오류 없이 성공, `INV-1/2` | `studio#673` |
| **TC-ENG-04-08** | 원통 나사산(`face-thread`) & 돔(`face-dome`) | `Cylinder Ø16×24` → 측면 `M16×1` 나사산 / 상단 `Dome` | `INV-1/2`, `wallMs < 3000ms` | 원통 디테일 |
| **TC-ENG-04-09** | 원통 다이아몬드 널링(`Knurl diamond 24T` / `cell-grid`) 성능·수밀성 | `Cylinder Ø16×24` → 측면 다이아몬드 널링(`24T`) | `INV-1/2`, **`wallMs <= 5000ms`**, 삼각형 수 예산(`<= 120,000 tris`) 준수 | `studio#582` |
| **TC-ENG-04-10** | 판금 절곡 공식 음수/`NaN`/`180°+` 도메인 가드 | `bendAllowance` / `bendDeduction` / `outsideSetback` 음수·`NaN`·범위 외 K·`θ >= π` | 비유효 입력 구조화 오류 거절, `θ >= π` `NaN` 특이점 방어, 90° 해석식 오차 `< 1e-12` | `#4251` |
