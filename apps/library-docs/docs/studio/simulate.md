# Simulate: Structural FEA & Digital Twin

The **Simulate** workspace runs live 3D B-Rep finite-element analysis (**Structural FEA**) and binds real-time IoT telemetry streams (**Digital Twin**) directly onto your parametric CAD geometry. Study definitions—material, supports, force loads, target safety factor, and sensor bindings—are saved inside the `.bcad` document so every design change can be re-verified in one click.

## Live walkthrough: Planetary Gearbox housing FEA & Digital Twin

<ModelingVideo
  src="/videos/studio/simulate/simulate-fea-twin.mp4"
  poster="/shots/studio/simulate/stage-01-fea-von-mises.jpg"
  caption="Simulate workspace walkthrough on a Planetary Gearbox ring housing: run Auto-Setup & Solve, inspect converged Von Mises stress, Safety Factor, and Displacement KPIs, and switch to Digital Twin for B-Rep face IoT sensor binding."
/>

## 1. Structural FEA setup & one-click Auto-Setup

Open the **Simulate** workspace from the top bar and keep the **Structural FEA** tab active:

1. Material and study settings: pick an engineering alloy under **Material** (such as `Aluminum 6061-T6`, showing `E`, Poisson's ratio `ν`, and `Yield`), set **Target SF** (default `2`), choose **Mesh Grid** (`Coarse`, `Medium`, or `Fine`), and optionally toggle **Gravity (-Z)** for self-weight.
2. Assign B-Rep boundary conditions:
   - Manual assignment: click any planar or cylindrical B-Rep face in the 3D viewport, then click **+ Fixed Support** or set **Force (N)** and **Direction** (`-Z (Down)`, `+Z`, `-X`, `+X`, `-Y`, `+Y`) and click **+ Force Load**.
   - One-click **Auto-Setup & Solve**: automatically picks structural non-hole boundary faces (opposing `-X` / `+X` cantilever faces on brackets and beams, or opposing bottom/top faces on axisymmetric ring housings), builds a 5-point sub-sampled watertight H8 hex mesh, and runs the PCG solver immediately.

![Planetary Gearbox ring housing solved in Structural FEA showing Fixed Supports on n1.bottom, 250 N Force Load on n3.top, converged 132 H8 / 894 DOF PCG solve, and unified Von Mises, Safety PASS, and Displacement KPI cards](/shots/studio/simulate/stage-01-fea-von-mises.jpg)

## 2. Interpreting KPIs, 3D WebGPU maps & exporting reports

Once solved, the **Simulate** panel reports both high-level KPI cards and solver verification metrics:

- Unified KPI grid: **Von Mises** stress (`MPa` against material yield), **Safety** factor (`PASS` / `LOW` against **Target SF**), and **Disp.** (`mm` + solve time in `ms`).
- 3D stress & displacement overlay: switch between **Von Mises**, **Safety Factor**, and **Displacement** field maps, or toggle **Hide 3D Map** / **Show 3D Map** and **Clear**.
- Equilibrium & convergence audit: inspect `Mesh & PCG` (element count, DOF, iteration count, and runtime) plus `Equilibrium` (`CONVERGED`, residual force balance `|ΣF|`, and constrained/loaded node counts). If a coarse mesh fails to converge, Studio flags `UNCONVERGED` and recommends refining **Mesh Grid** or selecting larger planar faces.
- Report export: click **Export JSON** or **Export CSV** at the bottom of the results card to download the full FEA summary table for design reviews and qualification packets.

![Structural FEA switched to the Safety Factor field view on the Planetary Gearbox housing](/shots/studio/simulate/stage-02-fea-safety-factor.jpg)

## 3. Digital Twin (B-Rep IoT sensor binding)

Switch the top mode toggle inside **Simulate** from **Structural FEA** to **Digital Twin** to bind live factory or test-rig telemetry directly onto B-Rep faces:

- Enter a **Sensor Label** (for example `Bearing Temp`), choose a transport **Protocol** (`MQTT`, `OPC-UA`, or `WebSocket`), and specify the **Topic / Node** path.
- Click a target B-Rep face in the 3D viewport and click **+ Bind Sensor to Face**, or click **Auto-Bind & Stream** to bind and stream live sensor telemetry onto the model with anomaly alerting (`LIVE` / `ALERT` status badge).

![Simulate workspace switched to Digital Twin mode showing B-Rep Sensor Binding with MQTT protocol, topic path, and Auto-Bind & Stream controls](/shots/studio/simulate/stage-03-digital-twin.jpg)
