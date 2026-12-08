# Verification Labs (39 Interactive Workbenches)

CAD Studio keeps 39 specialized qualification workbenches, fixture loaders, and kernel stress suites tucked out of the default **Design** inspector inside the collapsible **VERIFICATION LABS** drawer. Use it to inspect advanced vertical workflows (mold tooling, piping ISO, CFRP ply draping, tolerance Cpk, OpenCAD scripting) or verify kernel tolerances, STEP healing, and AI agent benchmarks directly in the browser.

## Opening the drawer

1. In the **Design** workspace, scroll to the bottom of the right-hand inspector panel to find **VERIFICATION LABS**.
2. Click `Open (39)` to expand the drawer (click **Hide Labs** to collapse it back out of the way).
3. Switch between the four exclusive category tabs — **Domain**, **CAE & LOD**, **AI & Agents**, and **Kernel** — and click any lab pill to mount that workbench on demand (at most one workbench renders at a time so default modeling performance is unaffected).

![Verification Labs drawer expanded on the Domain category showing all 13 vertical workbenches and the live Mold & Die Core / Cavity / Slider qualification suite](/shots/studio/labs/verification-labs-domain.jpg)

## 1. Domain (13 workbenches)

Vertical engineering workflows and fixture-driven end-to-end demonstrations:

| Lab pill | What it tests & demonstrates |
|---|---|
| **3D Kinematics & Sweep** | Articulated assembly kinematics, swept envelope clearance, and motion checks |
| **Associative 2D Drawing** | Live 3D-to-2D associative drawing projection and dimension update verification |
| **Direct Modeling & Heal** | Direct face push/pull, delete-and-heal, and B-Rep topology recovery scenarios |
| **Sheet Relief & Nesting** | Sheet-metal bend corner relief rules, K-factor flat pattern validation, and nesting |
| **TPMS, SIMP & 3MF** | Gyroid/TPMS lattice infill, SIMP topology optimization, and slicer-ready 3MF export |
| **ECAD & Wire Harness** | KiCad PCB / STEP enclosure alignment and 3D wire-harness routing checks |
| **Robotics URDF & IK** | Multi-DOF robot URDF import/export, joint limits, and inverse kinematics solving |
| **Reverse Eng. Scan** | Point-cloud / STL scan registration, cross-section fitting, and B-Rep reconstruction |
| **Mold & Die Split** | Core/cavity/slider parting split, shrinkage allowance, shut-off check, and conformal cooling |
| **Tolerance & Cpk** | Statistical tolerance stack-up, Monte Carlo / RSS distributions, and process capability (`Cpk`) |
| **Piping & HVAC ISO** | Pipe/duct routing runs, fittings, bend clearances, and isometric piping specs |
| **Node Scripting & SDK** | Programmatic parametric CAD scripting directly against the kernel SDK inside Studio |
| **CFRP Ply & Draping** | Composite laminate ply stack definitions, fiber orientations, and surface draping analysis |

## 2. CAE & LOD (4 workbenches)

Simulation validation, large-assembly preview scaling, and GPU physics:

| Lab pill | What it tests & demonstrates |
|---|---|
| **Structural FEA** | Linear static structural finite-element stress and deflection benchmarks |
| **FEM Solid Validation** | Tetrahedral solid meshing and analytical benchmark verification (cantilever, plate, lug) |
| **Preview & LOD Scaling** | Multi-instance assembly level-of-detail (LOD) tessellation and viewport frame pacing |
| **WebGPU Physics & XR** | WebGPU compute physics acceleration and XR viewport pipeline showcase |

## 3. AI & Agents (6 workbenches)

Copilot synthesis, multiplayer CRDT diffing, policy enforcement, and visual review:

| Lab pill | What it tests & demonstrates |
|---|---|
| **AI Parametric Copilot** | Local prompt-to-B-Rep parametric synthesis and incremental follow-up regression checks |
| **CRDT Collab & Diff** | Multiplayer CRDT operation replay, conflict resolution, and 3D geometric diffing |
| **Local Visual Review** | Multi-angle render capture and local visual defect inspection loop |
| **WebMCP L2 Policy** | Autonomy level (`L2`) approval gating and WebMCP tool permission enforcement |
| **Multi-Agent Delivery** | Multi-step coordinated agent task runs and delivery verification |
| **Agent Benchmark** | Standardized CAD agent benchmark tasks and deterministic pass/fail scoring |

## 4. Kernel (16 workbenches)

Exact B-Rep geometry, STEP diagnostics, and throughput qualification suites:

![Verification Labs drawer on the Kernel category showing all 16 geometry qualification workbenches and the live STEP Stress & Auto-Heal 5/5 PASS suite](/shots/studio/labs/verification-labs-kernel.jpg)

| Lab pill | What it tests & demonstrates |
|---|---|
| **Native Point & D1** | Exact point projection and first-derivative (`D1`) tangent evaluation on analytical & NURBS curves |
| **Boolean Contact** | Coplanar, tangent, and grazing 3D solid boolean contact edge cases |
| **NURBS Surface Join** | Multi-patch NURBS surface stitching, edge-gap tolerance, and continuity verification |
| **Direct Manipulation** | Direct geometry handle drags and live constraint-preserving topology updates |
| **Exact Thicken** | Analytical & NURBS sheet-body offset and solid thickening validation |
| **Certified Predicates** | Exact-arithmetic geometric orientation and in-sphere predicate certification |
| **Non-Manifold Boolean** | Non-manifold edge/vertex boolean detection and clean solid separation |
| **Kernel Throughput** | End-to-end B-Rep modeling and tessellation timing benchmarks |
| **Profile Similarity** | 2D sketch profile matching and geometric similarity scoring |
| **Smooth Screw** | Exact helical thread and smooth loft/screw transition geometry |
| **STEP Named UCS** | Named user coordinate system (`UCS`) preservation on STEP import and export |
| **STEP Heal & Stress** | 5-scenario STEP assembly stress suite (150-part hierarchy, micro-gap auto-heal) and local `.step` file audit |
| **Rigid Block** | Rigid-body assembly block equilibrium and contact checks |
| **Fit Coupon** | Parametric 3D-printable tolerance test coupon generator for calibrating press/clearance fits |
| **Hinge Cable** | Articulated hinge and flexible cable routing clearances |
| **Batch Fastener** | High-count batch fastener insertion and hole-pattern qualification |

## Related guides

- [Tour of the studio](/studio/tour)
- [Simulate: FEA & Digital Twin](/studio/simulate)
- [Designing with the AI Copilot](/agent/)
- [How it is verified](/reference/verification)
