<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import { withBase } from 'vitepress';
import heroScenes from './hero-brep-scenes.json';
import StudioEmbed from './StudioEmbed.vue';

const BooleanMeshView = defineAsyncComponent(() => import('../components/BooleanMeshView.vue'));

const HERO_STEPS = [
  {
    id: 'pilot',
    chip: '1 · NEMA-17 Flange + Ø22',
    prompt: 'Create a 48 × 48 × 6 mm NEMA-17 aluminum flange with a Ø22 mm pilot bore',
    summary: '48 × 48 × 6 mm aluminum flange · Ø22 mm center pilot bore · exact cylindrical face',
    badge: '8 analytic faces · B-Rep',
  },
  {
    id: 'bolts',
    chip: '2 · ⌘K 4× M3.5 Bolt Circle',
    prompt: 'Add 4× Ø3.5 mm M3 clearance holes on the 31 mm NEMA-17 bolt pattern',
    summary: '4× Ø3.5 mm M3 clearance holes on standard 31 mm NEMA-17 mounting pattern',
    badge: '16 faces · Spatial Pin',
  },
  {
    id: 'fillet',
    chip: '3 · ⌘K Fillet Corners R4',
    prompt: 'Round all four outer vertical corners with a 4 mm rolling-ball fillet',
    summary: '4× R4 mm rolling-ball corner fillets · watertight analytic solid · STEP AP242 ready',
    badge: '20 faces · STEP Ready',
  },
] as const;

const activeStepIdx = ref(2);
const showMeshCompare = ref(false);
const yaw = ref(-0.66);
const pitch = ref(-0.98);

const cases = Array.isArray((heroScenes as any).cases) ? (heroScenes as any).cases : [];
const activeStep = computed(() => HERO_STEPS[activeStepIdx.value]);
const activeCase = computed(() => cases.find((c: any) => c.id === activeStep.value.id) ?? cases[0]);

const activeScene = computed(() => {
  const item = activeCase.value;
  if (!item?.mesh?.positions?.length) return null;
  return { inputs: [item.mesh], results: { output: { mesh: item.mesh } } };
});

const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const volumeText = computed(() => {
  const v = activeCase.value?.mass?.volume;
  return Number.isFinite(v) ? `${fmt.format(v)} mm³` : '—';
});
const massText = computed(() => {
  const m = activeCase.value?.mass?.mass;
  return Number.isFinite(m) ? `${fmt.format(m)} g` : '—';
});
const topologyText = computed(() => {
  const f = activeCase.value?.faces;
  const e = activeCase.value?.edges;
  return f && e ? `${f} faces · ${e} edges` : 'Exact B-Rep';
});

function onRotate([a, b]: [number, number]) {
  yaw.value = a;
  pitch.value = b;
}

const WORKSPACES = [
  {
    id: 'Design',
    label: 'Design',
    tagline: 'Parametric B-Rep, freeform surfacing, Mesh-to-B-Rep & enclosure joinery',
    shot: '/shots/home/studio.jpg',
    link: '/studio/modeling',
    bullets: [
      'Exact analytic & NURBS B-Rep in pure TypeScript — zero WASM startup',
      'Freeform surfacing (Patch, Ruled, Boundary Fill), Mesh → Analytic B-Rep, Enclosure & CNC Joinery',
      'Extended construction planes, direct face editing, Quick-Fit sliders & SubD',
    ],
  },
  {
    id: 'Assemble',
    label: 'Assemble',
    tagline: 'Multi-part mates, motion links, collision contact-stop & robotics',
    shot: '/shots/studio/robots/arm-6r-motion.jpg',
    link: '/studio/assembly-workflows',
    bullets: [
      'Rigid, revolute, path, slot, gear, rack-and-pinion, screw & cam mates with coupled DOF checks',
      'Collision-aware contact stop during drag, ghost pass-through & gravity holding torque readouts',
      'One-click URDF, MJCF, SDF & USD robot export with revision-pinned source records',
    ],
  },
  {
    id: 'Draw',
    label: 'Draw',
    tagline: 'Exact 2D HLR sheets, Detail/Dimetric views, Baseline/Ordinate & GD&T',
    shot: '/shots/studio/drawings/auto-dimension.jpg',
    link: '/studio/drawing-workflows',
    bullets: [
      'Orthographic, isometric, dimetric, trimetric, section & magnified detail views with 6-flyout toolbar',
      'Auto-dimensioning, baseline & ordinate chains, ISO/ASME presets, GD&T & inline AI drawing bar',
      'Export SVG (with semantic hit metadata), crisp vector PDF text, and DXF with revision SRC stamps',
    ],
  },
  {
    id: 'Manufacture',
    label: 'Manufacture',
    tagline: 'Print, Sheet, Frame, Mould & CAM DFM checks in one workspace',
    shot: '/shots/studio/manufacturing/thickness-map.jpg',
    link: '/studio/manufacturing',
    bullets: [
      'WebGPU wall-thickness, draft angle, 3-axis access & parting-line analysis maps',
      'Sheet metal flat patterns, structural frame cut lists, BOM & supplier quotes',
      'Explicit Shop Rows provenance — never silent guessed thread or casting specs',
    ],
  },
  {
    id: 'Render',
    label: 'Render',
    tagline: 'Real-time WebGPU PBR materials, lights, shadows & turntable stills',
    shot: '/shots/studio/rendering/appearance.jpg',
    link: '/studio/rendering',
    bullets: [
      'Metallic-roughness PBR, custom `@shader` materials & ACES Filmic tone mapping',
      'Directional, point & spot shadows with ambient occlusion and saved cameras',
      'Non-destructive timeline keyframes & turntable export without touching geometry',
    ],
  },
] as const;

const activeWorkspaceId = ref<(typeof WORKSPACES)[number]['id']>('Design');
const activeWorkspace = computed(() => WORKSPACES.find(w => w.id === activeWorkspaceId.value) ?? WORKSPACES[0]);
</script>

<template>
  <div class="bc-home">
    <!-- 1. HERO (100% filled above the fold) -->
    <section class="bc-hero">
      <div class="bc-hero-inner">
        <div class="bc-hero-copy">
          <div class="bc-eyebrow">
            <span class="bc-eyebrow-dot" aria-hidden="true" />
            Pure TypeScript · Zero WASM · Native WebGPU
          </div>
          <h1 class="bc-hero-title">
            The AI-Native <span class="bc-accent">Browser CAD.</span>
          </h1>
          <p class="bc-hero-lead">
            Design, prompt, verify, and ship manufacturable B-Rep CAD right in your browser —
            with <strong>⌘K 3D Spatial Pin</strong>, <strong>Generative Variant Explorer</strong>,
            <strong>BaroCSS Review</strong>, and instant STEP, 2D Drawing, and URDF/MJCF export.
          </p>
          <div class="bc-hero-actions">
            <a class="bc-btn bc-btn-primary" :href="withBase('/app/')" target="_self">
              Launch Studio →
            </a>
            <a class="bc-btn bc-btn-secondary" href="#quickfit-live">
              Try Live Quick-Fit
            </a>
            <a class="bc-btn bc-btn-secondary" :href="withBase('/guide/getting-started')">
              60s Quickstart
            </a>
          </div>
          <div class="bc-hero-stats">
            <div><strong>0 ms</strong><span>WASM wait</span></div>
            <div><strong>5</strong><span>Task workspaces</span></div>
            <div><strong>Exact</strong><span>B-Rep &amp; 2D HLR</span></div>
            <div><strong>MIT</strong><span>Open source</span></div>
          </div>
        </div>

        <!-- Live Interactive 3D CAD Stage -->
        <div id="live-workbench" class="bc-stage" aria-label="Interactive 3D CAD preview">
          <div class="bc-stage-topbar">
            <div class="bc-stage-tabs">
              <span class="active">Design</span>
              <span>Assemble</span>
              <span>Draw</span>
              <span>Manufacture</span>
              <span>Render</span>
            </div>
            <div class="bc-stage-right-pills">
              <button
                type="button"
                class="bc-brep-toggle"
                :aria-pressed="showMeshCompare"
                @click="showMeshCompare = !showMeshCompare"
              >
                {{ showMeshCompare ? 'Back to 3D B-Rep' : 'B-Rep vs AI Mesh?' }}
              </button>
              <div class="bc-health-pill">
                <span class="bc-health-dot" />
                {{ activeStep.badge }}
              </div>
            </div>
          </div>

          <div class="bc-stage-canvas">
            <ClientOnly>
              <BooleanMeshView
                v-if="activeScene"
                :scene="activeScene"
                :stage="4"
                operation="output"
                :yaw="yaw"
                :pitch="pitch"
                interactive
                label="Interactive BaroCSS CAD NEMA-17 B-Rep preview — drag to orbit"
                @rotate="onRotate"
              />
            </ClientOnly>
            <div v-if="showMeshCompare" class="bc-brep-vs-mesh" role="region" aria-label="Exact B-Rep versus AI triangle mesh">
              <div class="bc-bvm-col bc-bvm-good">
                <strong>BaroCSS Exact B-Rep</strong>
                <ul>
                  <li>{{ topologyText }} — true cylinders &amp; planes</li>
                  <li>Persistent face &amp; edge naming survives edits</li>
                  <li>Direct STEP AP242, 2D HLR drawings &amp; URDF</li>
                </ul>
              </div>
              <div class="bc-bvm-col bc-bvm-bad">
                <strong>AI Text-to-Mesh Generators</strong>
                <ul>
                  <li>Uneditable triangle soup — approximated holes</li>
                  <li>Cannot scrub bolt diameters or fillet radii</li>
                  <li>Non-manifold edges fail CNC &amp; STEP import</li>
                </ul>
              </div>
            </div>
            <div class="bc-spatial-pin">
              <span class="bc-pin-kbd">⌘K</span>
              <span class="bc-pin-text">{{ activeStep.prompt }}</span>
            </div>
          </div>

          <div class="bc-stage-controls">
            <div class="bc-chip-row" role="tablist" aria-label="Interactive CAD steps">
              <button
                v-for="(step, idx) in HERO_STEPS"
                :key="step.id"
                type="button"
                role="tab"
                :aria-selected="activeStepIdx === idx"
                :class="['bc-step-chip', { active: activeStepIdx === idx }]"
                @click="activeStepIdx = idx"
              >
                {{ step.chip }}
              </button>
            </div>
            <div class="bc-stage-telemetry">
              <div class="bc-stage-summary">{{ activeStep.summary }}</div>
              <div class="bc-stage-metrics">
                <span>B-Rep <strong>{{ topologyText }}</strong></span>
                <span>Vol <strong>{{ volumeText }}</strong></span>
                <span>Al 6061 <strong>{{ massText }}</strong></span>
                <span class="bc-drag-hint">Drag 3D to orbit</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 2. PROOF STRIP -->
    <section class="bc-proof-strip" aria-label="Core technical capabilities">
      <div class="bc-wrap bc-proof-row">
        <span>Exact B-Rep &amp; NURBS</span>
        <span>·</span>
        <span>WebGPU + WebGL2</span>
        <span>·</span>
        <span>Provider-Agnostic AI + WebMCP</span>
        <span>·</span>
        <span>STEP · IGES · 3MF · DXF · SVG · PDF</span>
        <span>·</span>
        <span>URDF · MJCF · SDF · USD</span>
        <span>·</span>
        <span>MIT Open Source</span>
      </div>
    </section>

    <!-- 3. AI COPILOT WORKFLOW -->
    <section class="bc-section">
      <div class="bc-wrap">
        <div class="bc-sec-head">
          <span class="bc-kicker">AI-Native CAD Workflow</span>
          <h2>Prompt directly on 3D geometry — review before anything lands.</h2>
          <p>
            Unlike text-only prompt wrappers, BaroCSS CAD's AI Copilot operates on exact B-Rep faces,
            evaluates parallel design variants in workers, and visually verifies its own renders.
          </p>
        </div>
        <div class="bc-grid-3">
          <a class="bc-card" :href="withBase('/agent/')">
            <div class="bc-card-tag">⌘K Spatial Pin</div>
            <h3>Inline 3D Prompts &amp; Floating Proposals</h3>
            <p>
              Click any face or edge, press <strong>⌘K</strong>, and describe the change. Structural edits return
              to the Floating Proposal Review Bar with live preview, Accept/Reject, and configurable autonomy guardrails.
            </p>
            <span class="bc-card-link">Explore AI Copilot →</span>
          </a>
          <a class="bc-card" :href="withBase('/agent/variants')">
            <div class="bc-card-tag">Parallel Exploration</div>
            <h3>Generative Variant Explorer</h3>
            <p>
              Evaluate multiple parameter and topology candidates side-by-side in background workers.
              Scrub live sliders, compare mass and volume trade-offs, and promote the winning design in one click.
            </p>
            <span class="bc-card-link">Explore Variant Explorer →</span>
          </a>
          <a class="bc-card" :href="withBase('/agent/variants#visual-self-verification-and-1-click-repair')">
            <div class="bc-card-tag">Closed-Loop Quality</div>
            <h3>Visual Self-Verification &amp; 1-Click Repair</h3>
            <p>
              The AI Copilot visually inspects its own multi-angle renders before proposing changes, while the
              Design Health indicator pins failing edges in 3D with 1-click guided repair.
            </p>
            <span class="bc-card-link">See Verification Loop →</span>
          </a>
        </div>
      </div>
    </section>

    <!-- 3B. LIVE INTERACTIVE QUICK-FIT WORKBENCH -->
    <section id="quickfit-live" class="bc-section bc-section-alt">
      <div class="bc-wrap">
        <div class="bc-sec-head bc-sec-head-row">
          <div>
            <span class="bc-kicker">Zero-Install Live CAD</span>
            <h2>Edit real B-Rep parameters right here — no account, no WASM wait.</h2>
            <p>
              Switch between NEMA-17 Bracket, Sensor Enclosure, and Cable Adapter, scrub live parameter sliders,
              and export STEP, 3MF, or STL directly from your browser.
            </p>
          </div>
          <div class="bc-ws-links">
            <a class="bc-btn bc-btn-primary" :href="withBase('/app/')" target="_self">
              Open Full 5-Workspace Studio →
            </a>
          </div>
        </div>
        <ClientOnly>
          <StudioEmbed preset="nema17" chrome="minimal" height="480px" />
        </ClientOnly>
      </div>
    </section>

    <!-- 4. 5-WORKSPACE INTERACTIVE SWITCHER -->
    <section id="workspaces" class="bc-section">
      <div class="bc-wrap">
        <div class="bc-sec-head">
          <span class="bc-kicker">5-Workspace IA + Domain Packs</span>
          <h2>One browser app from parametric sketch to factory floor.</h2>
          <p>
            Clean 3-panel layout with five task-intent workspaces, opt-in Domain Packs (Robotics, Frames, Mould, SubD),
            and shareable Quick-Fit mode for non-CAD teammates.
          </p>
        </div>

        <div class="bc-ws-tabs" role="tablist" aria-label="Studio workspaces">
          <button
            v-for="ws in WORKSPACES"
            :key="ws.id"
            type="button"
            role="tab"
            :aria-selected="activeWorkspaceId === ws.id"
            :class="['bc-ws-tab', { active: activeWorkspaceId === ws.id }]"
            @click="activeWorkspaceId = ws.id"
          >
            {{ ws.label }}
          </button>
        </div>

        <div class="bc-ws-panel">
          <div class="bc-ws-visual">
            <img :src="withBase(activeWorkspace.shot)" :alt="`${activeWorkspace.label} workspace preview`" />
          </div>
          <div class="bc-ws-info">
            <div class="bc-card-tag">{{ activeWorkspace.label }} Workspace</div>
            <h3>{{ activeWorkspace.tagline }}</h3>
            <ul>
              <li v-for="b in activeWorkspace.bullets" :key="b">{{ b }}</li>
            </ul>
            <div class="bc-ws-links">
              <a class="bc-btn bc-btn-primary" :href="withBase(activeWorkspace.link)">
                Read {{ activeWorkspace.label }} Guide →
              </a>
              <a class="bc-btn bc-btn-secondary" :href="withBase('/studio/quick-fit')">
                Quick-Fit Mode
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- 5. BAROCSS REVIEW & 3D DIFF -->
    <section class="bc-section bc-section-alt">
      <div class="bc-wrap bc-split">
        <div>
          <span class="bc-kicker">BaroCSS Review &amp; Version Diff</span>
          <h2>Review hardware like a pull request — in 3D and 2D.</h2>
          <p class="bc-p">
            Share read-only design snapshots and approval bundles in <strong>BaroCSS Review</strong>.
            Inspect Before/After geometry diffs, volume/mass/bounding-box deltas, interactive 2D drawings,
            and Quick-Fit sliders right in any browser — with automatic 2D hidden-line fallback when WebGPU is unavailable.
          </p>
          <div class="bc-pill-list">
            <span>Before / After 3D Overlay</span>
            <span>Interactive 2D Hit Highlighting</span>
            <span>Live Specification &amp; Evidence Checks</span>
            <span>Non-Mutating Quick-Fit Preview</span>
          </div>
          <div class="bc-ws-links">
            <a class="bc-btn bc-btn-primary" :href="withBase('/review/')" target="_self">Open Live BaroCSS Review →</a>
            <a class="bc-btn bc-btn-secondary" :href="withBase('/studio/review')">Review Guide</a>
            <a class="bc-btn bc-btn-secondary" :href="withBase('/studio/projects')">Versions &amp; Branches</a>
          </div>
        </div>
        <div class="bc-media-card">
          <img :src="withBase('/shots/studio/projects/compare.jpg')" alt="3D version comparison showing added material in green" />
          <div class="bc-media-caption">3D diff overlay: added solid material in green, removed in red, with exact feature delta list.</div>
        </div>
      </div>
    </section>

    <!-- 6. DUAL TRACK: ROBOTICS & DEVELOPER SDK BRIDGE -->
    <section class="bc-section">
      <div class="bc-wrap bc-grid-2">
        <div class="bc-track-card">
          <span class="bc-kicker">Robotics &amp; Sim2Real</span>
          <h3>CAD to MuJoCo &amp; ROS 2 in one click.</h3>
          <p>
            Turn mated assemblies into kinematic joint trees automatically. Scrub joints, check gravity holding
            torques, sweep collision paths, and export <strong>URDF, MJCF, SDF, and USD</strong> with revision-pinned
            source provenance.
          </p>
          <img class="bc-track-img" :src="withBase('/shots/studio/robots/arm-6r-motion.jpg')" alt="6-DOF robot arm with live joint sliders and gravity torque" />
          <a class="bc-card-link" :href="withBase('/studio/robots')">Read Robotics &amp; Export Guide →</a>
        </div>

        <div class="bc-track-card bc-dev-bridge">
          <span class="bc-kicker">For Developers &amp; AI Teams</span>
          <h3>Need the CAD engine inside your own app or agent?</h3>
          <p>
            Every part of BaroCSS CAD is also available as modular, zero-WASM TypeScript &amp; React libraries —
            plus a headless CLI, structured MCP server for coding agents, and iframe embedding for web portals.
          </p>
          <ul class="bc-bridge-list">
            <li>Pure-TypeScript B-Rep &amp; NURBS modeling engine with live browser playground</li>
            <li>Embeddable 3D viewport, 2D HLR drawing, and Three.js / Babylon.js / GLB adapters</li>
            <li>Off-thread Web Worker pool, headless CLI, and structured MCP automation</li>
          </ul>
          <div class="bc-ws-links">
            <a class="bc-btn bc-btn-primary" :href="withBase('/packages/cad/')">Explore SDK &amp; API →</a>
            <a class="bc-btn bc-btn-secondary" :href="withBase('/agent/cli')">MCP &amp; Headless CLI</a>
            <a class="bc-btn bc-btn-secondary" :href="withBase('/guide/embedding')">Embedding Guide</a>
          </div>
        </div>
      </div>
    </section>

    <!-- 7. KERNEL ENGINEERING DEEP DIVE (77 INTERACTIVE VISUALIZERS) -->
    <section class="bc-section bc-section-alt">
      <div class="bc-wrap">
        <div class="bc-sec-head">
          <span class="bc-kicker">Transparent Geometry Engine</span>
          <h2>Inspect every algorithm — 77 interactive visualizers built from the real kernel.</h2>
          <p>
            No black-box binary. Explore step-by-step interactive diagrams of curved B-Rep Booleans,
            rolling-ball fillets, NURBS knot refinement, exact planar arithmetic, and hidden-line removal.
          </p>
        </div>
        <div class="bc-grid-3">
          <a class="bc-card" :href="withBase('/how/boolean')">
            <div class="bc-card-tag">6 Interactive Figures</div>
            <h3>Booleans of Curved Solids</h3>
            <p>Surface-surface intersection marching, 2D face-domain arrangements, ray classification, and topological stitching.</p>
            <span class="bc-card-link">Open Interactive Walkthrough →</span>
          </a>
          <a class="bc-card" :href="withBase('/how/fillets')">
            <div class="bc-card-tag">Rolling-Ball Solver</div>
            <h3>Variable &amp; Rolling-Ball Fillets</h3>
            <p>Spine Newton iterations, contact curve tracing, corner trim intersections, and exact blend surface construction.</p>
            <span class="bc-card-link">Open Fillet Deep Dive →</span>
          </a>
          <a class="bc-card" :href="withBase('/how/hidden-lines')">
            <div class="bc-card-tag">2D Engineering HLR</div>
            <h3>Hidden Lines &amp; Exact NURBS</h3>
            <p>Analytic silhouette extraction, visibility intervals, and exact projection powering Studio sheets and vector export.</p>
            <span class="bc-card-link">Explore All 27 Deep Dives →</span>
          </a>
        </div>
      </div>
    </section>

    <!-- 7B. COMPACT COMPETITIVE COMPARISON STRIP -->
    <section class="bc-section">
      <div class="bc-wrap">
        <div class="bc-sec-head bc-sec-head-row">
          <div>
            <span class="bc-kicker">How BaroCSS CAD Compares</span>
            <h2>Zero-WASM Pure TypeScript B-Rep — from sketch to 2D HLR &amp; URDF.</h2>
            <p>
              See how BaroCSS CAD compares factually against SolidCraft, Zoo Design Studio, Adam (CADAM), Tau,
              and traditional CAD across kernel architecture, AI workflows, and SDK embeddability.
            </p>
          </div>
          <div class="bc-ws-links">
            <a class="bc-btn bc-btn-secondary" :href="withBase('/compare/')">
              Read Full Comparison Matrix →
            </a>
          </div>
        </div>
        <div class="bc-compare-table-wrap">
          <table class="bc-compare-table">
            <thead>
              <tr>
                <th>Dimension</th>
                <th class="is-us">BaroCSS CAD</th>
                <th>SolidCraft</th>
                <th>Zoo Design Studio</th>
                <th>Adam / CADAM</th>
                <th>Tau / OwlCAD</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Kernel &amp; Cold Start</td>
                <td class="is-us"><strong>Pure TS B-Rep</strong> · 0 ms WASM</td>
                <td>Rust B-Rep (WASM / Native)</td>
                <td>Proprietary Cloud Kernel</td>
                <td>OpenSCAD CSG (WASM)</td>
                <td>Multi-kernel WASM</td>
              </tr>
              <tr>
                <td>Exact 2D HLR Drawings</td>
                <td class="is-us"><strong>Built-in</strong> (4-view, GD&amp;T, DXF/SVG)</td>
                <td>Roadmap / basic</td>
                <td>Basic / API focus</td>
                <td>Host CAD sync</td>
                <td>3D print / STL focus</td>
              </tr>
              <tr>
                <td>AI Editing Loop</td>
                <td class="is-us"><strong>⌘K 3D Pin + Variants</strong> + 132 MCP</td>
                <td>CLI MCP + Assistant</td>
                <td>Zookeeper + KCL</td>
                <td>Text → Sliders</td>
                <td>Text → Code</td>
              </tr>
              <tr>
                <td>Review &amp; Robotics</td>
                <td class="is-us"><strong>3D/2D PR Diff + URDF/MJCF</strong></td>
                <td>Cloud versions</td>
                <td>KCL Git diffs</td>
                <td>PLM / BOM graph</td>
                <td>Git code diffs</td>
              </tr>
              <tr>
                <td>Web SDK Embed</td>
                <td class="is-us"><strong>npm TS + React SDK</strong></td>
                <td>Rust crates / app</td>
                <td>Hosted API / KCL</td>
                <td>Open-source app</td>
                <td>Open-source app</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- 8. HONEST ENGINEERING FOOTER ("CORRECT OR REFUSED") -->
    <section class="bc-credibility">
      <div class="bc-wrap bc-cred-inner">
        <div>
          <span class="bc-kicker">Deterministic by Design</span>
          <h2>Correct or Refused — never silent mesh approximations.</h2>
          <p>
            Every operation in BaroCSS CAD either returns a topologically verified B-Rep solid or raises one of
            <strong>583 typed refusal codes</strong> with an exact geometric reason and recovery path.
            All documentation code snippets execute in CI against live workspace TypeScript sources.
          </p>
        </div>
        <div class="bc-cred-links">
          <a class="bc-btn bc-btn-primary" :href="withBase('/app/')" target="_self">Launch Studio →</a>
          <a class="bc-btn bc-btn-secondary" :href="withBase('/reference/verification')">Verification Contracts</a>
          <a class="bc-btn bc-btn-secondary" :href="withBase('/reference/refusals')">583 Refusal Codes</a>
          <a class="bc-btn bc-btn-ghost" :href="withBase('/reference/limits')">Capability Boundaries</a>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.bc-home {
  color: var(--bc-ink);
}
.bc-wrap {
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 24px;
}

/* HERO */
.bc-hero {
  background: radial-gradient(circle at 75% 20%, rgba(245, 158, 11, 0.14), transparent 50%),
              radial-gradient(circle at 20% 80%, rgba(56, 189, 248, 0.1), transparent 45%),
              #0b0d12;
  color: #f8fafc;
  padding: 56px 24px 64px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.bc-hero-inner {
  max-width: 1240px;
  margin: 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 1.02fr) minmax(0, 1.08fr);
  gap: 40px;
  align-items: center;
}
.bc-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: #fbbf24;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.3);
  margin-bottom: 18px;
}
.bc-eyebrow-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #fbbf24;
}
.bc-hero-title {
  margin: 0 0 18px;
  font-size: clamp(2.4rem, 4.4vw, 3.6rem);
  font-weight: 800;
  line-height: 1.06;
  letter-spacing: -0.03em;
  color: #ffffff;
}
.bc-accent {
  background: linear-gradient(135deg, #fde68a, #f59e0b);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.bc-hero-lead {
  margin: 0 0 26px;
  font-size: 17px;
  line-height: 1.6;
  color: #cbd5e1;
  max-width: 540px;
}
.bc-hero-lead strong {
  color: #f8fafc;
}
.bc-hero-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 30px;
}
.bc-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 10px 18px;
  border-radius: 10px;
  font-size: 14px;
  font-weight: 600;
  text-decoration: none !important;
  transition: transform 0.15s ease, filter 0.15s ease, border-color 0.15s ease;
}
.bc-btn-primary {
  background: linear-gradient(135deg, #fbbf24, #f59e0b);
  color: #0b0d12 !important;
  box-shadow: 0 6px 20px rgba(245, 158, 11, 0.25);
}
.bc-btn-primary:hover {
  filter: brightness(1.06);
  transform: translateY(-1px);
}
.bc-btn-secondary {
  background: rgba(255, 255, 255, 0.08);
  color: #f8fafc !important;
  border: 1px solid rgba(255, 255, 255, 0.16);
}
.bc-section .bc-btn-secondary,
.bc-credibility .bc-btn-secondary {
  background: var(--bc-surface-2);
  color: var(--bc-ink) !important;
  border: 1px solid var(--bc-border);
}
.bc-btn-secondary:hover {
  border-color: #f59e0b;
}
.bc-btn-ghost {
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  color: #94a3b8 !important;
  border: 1px solid rgba(255, 255, 255, 0.14);
}
.bc-credibility .bc-btn-ghost {
  color: var(--bc-muted) !important;
  border-color: var(--bc-border);
}
.bc-btn-ghost:hover {
  color: #fbbf24 !important;
  border-color: rgba(245, 158, 11, 0.4);
}
.bc-hero-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  padding-top: 20px;
  border-top: 1px solid rgba(255, 255, 255, 0.1);
}
.bc-hero-stats strong {
  display: block;
  font-size: 20px;
  font-weight: 700;
  color: #ffffff;
}
.bc-hero-stats span {
  font-size: 12px;
  color: #94a3b8;
}

/* LIVE 3D STAGE */
.bc-stage {
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: #121622;
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55);
  overflow: hidden;
}
.bc-stage-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  background: #0e121c;
  font-size: 12px;
}
.bc-stage-tabs {
  display: flex;
  flex-wrap: nowrap;
  gap: 2px;
}
.bc-stage-tabs span {
  padding: 2px 6px;
  border-radius: 5px;
  color: #94a3b8;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}
.bc-stage-tabs span.active {
  background: rgba(245, 158, 11, 0.18);
  color: #fbbf24;
  font-weight: 600;
}
.bc-stage-right-pills {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.bc-brep-toggle {
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: #cbd5e1;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.14);
  cursor: pointer;
  white-space: nowrap;
}
.bc-brep-toggle:hover,
.bc-brep-toggle[aria-pressed='true'] {
  color: #fbbf24;
  border-color: rgba(245, 158, 11, 0.5);
  background: rgba(245, 158, 11, 0.14);
}
.bc-brep-vs-mesh {
  position: absolute;
  inset: 14px 14px 58px 14px;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  padding: 14px;
  border-radius: 12px;
  background: rgba(11, 13, 18, 0.94);
  backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.14);
  align-content: center;
}
.bc-bvm-col {
  padding: 12px;
  border-radius: 10px;
  font-size: 12px;
}
.bc-bvm-good {
  background: rgba(16, 185, 129, 0.1);
  border: 1px solid rgba(16, 185, 129, 0.35);
}
.bc-bvm-good strong {
  color: #6ee7b7;
}
.bc-bvm-bad {
  background: rgba(244, 63, 94, 0.08);
  border: 1px solid rgba(244, 63, 94, 0.28);
}
.bc-bvm-bad strong {
  color: #fda4af;
}
.bc-bvm-col ul {
  margin: 8px 0 0;
  padding-left: 16px;
  color: #cbd5e1;
  line-height: 1.5;
}
.bc-health-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  color: #6ee7b7;
  background: rgba(16, 185, 129, 0.14);
  border: 1px solid rgba(16, 185, 129, 0.3);
  white-space: nowrap;
}
.bc-health-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #10b981;
}
.bc-stage-canvas {
  position: relative;
  aspect-ratio: 16 / 10;
  background: #0c1018;
}
.bc-spatial-pin {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 12px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border-radius: 10px;
  background: rgba(11, 13, 18, 0.88);
  backdrop-filter: blur(8px);
  border: 1px solid rgba(245, 158, 11, 0.45);
  font-size: 12.5px;
  color: #f8fafc;
  pointer-events: none;
}
.bc-pin-kbd {
  padding: 2px 7px;
  border-radius: 6px;
  background: #f59e0b;
  color: #0b0d12;
  font-weight: 700;
  font-size: 11px;
  white-space: nowrap;
}
.bc-pin-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bc-stage-controls {
  padding: 12px 14px 14px;
  background: #0e121c;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.bc-chip-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.bc-step-chip {
  flex: 1;
  min-width: 120px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: #cbd5e1;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
}
.bc-step-chip:hover {
  border-color: rgba(245, 158, 11, 0.5);
  color: #ffffff;
}
.bc-step-chip.active {
  background: rgba(245, 158, 11, 0.18);
  border-color: #f59e0b;
  color: #fbbf24;
}
.bc-stage-telemetry {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.bc-stage-summary {
  padding: 7px 10px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.07);
  color: #cbd5e1;
  font-size: 12px;
  line-height: 1.45;
}
.bc-bridge-list {
  margin: 0 0 22px;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 14px;
  line-height: 1.55;
  color: var(--bc-muted);
}
.bc-dev-bridge {
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.bc-stage-metrics {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  font-size: 12px;
  color: #94a3b8;
}
.bc-stage-metrics strong {
  color: #f8fafc;
}
.bc-drag-hint {
  margin-left: auto;
  font-size: 11px;
  color: #64748b;
}

/* PROOF STRIP */
.bc-proof-strip {
  background: var(--bc-surface);
  border-bottom: 1px solid var(--bc-border);
  padding: 14px 0;
}
.bc-proof-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px 14px;
  font-size: 13px;
  font-weight: 600;
  color: var(--bc-muted);
}

/* SECTIONS */
.bc-section {
  padding: 72px 0;
}
.bc-section-alt {
  background: var(--bc-surface);
  border-top: 1px solid var(--bc-border);
  border-bottom: 1px solid var(--bc-border);
}
.bc-sec-head {
  max-width: 720px;
  margin-bottom: 36px;
}
.bc-sec-head-row {
  max-width: none;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
}
.bc-sec-head-row > div:first-child {
  max-width: 700px;
}
.bc-kicker {
  display: inline-block;
  margin-bottom: 10px;
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--vp-c-brand-1);
}
.bc-section h2,
.bc-credibility h2 {
  margin: 0 0 12px;
  font-size: clamp(1.7rem, 2.8vw, 2.3rem);
  font-weight: 750;
  line-height: 1.2;
  letter-spacing: -0.02em;
  border: none;
  padding: 0;
}
.bc-sec-head p,
.bc-p {
  margin: 0;
  font-size: 16px;
  line-height: 1.65;
  color: var(--bc-muted);
}
.bc-compare-table-wrap {
  overflow-x: auto;
  border-radius: 14px;
  border: 1px solid var(--bc-border);
  background: var(--bc-surface);
}
.bc-compare-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  margin: 0 !important;
  display: table !important;
}
.bc-compare-table th,
.bc-compare-table td {
  padding: 10px 11px;
  text-align: left;
  border-bottom: 1px solid var(--bc-border);
  color: var(--bc-muted);
  line-height: 1.4;
}
.bc-compare-table th {
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--bc-ink);
  background: var(--bc-surface-2);
}
.bc-compare-table tr:last-child td {
  border-bottom: 0;
}
.bc-compare-table td:first-child {
  font-weight: 600;
  color: var(--bc-ink);
}
.bc-compare-table .is-us {
  background: rgba(245, 158, 11, 0.08);
  color: var(--bc-ink);
}
.bc-compare-table th.is-us {
  color: var(--vp-c-brand-1);
}
.bc-compare-table .is-us strong {
  color: var(--vp-c-brand-1);
}

.bc-grid-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 20px;
}
.bc-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 24px;
}
.bc-card {
  display: flex;
  flex-direction: column;
  padding: 24px;
  border-radius: 14px;
  border: 1px solid var(--bc-border);
  background: var(--vp-c-bg);
  text-decoration: none !important;
  color: inherit;
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.bc-card:hover {
  border-color: var(--vp-c-brand-1);
  transform: translateY(-2px);
}
.bc-card-tag {
  display: inline-block;
  width: fit-content;
  margin-bottom: 12px;
  padding: 3px 9px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 700;
  color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
}
.bc-card h3,
.bc-ws-info h3,
.bc-track-card h3 {
  margin: 0 0 10px;
  font-size: 19px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--bc-ink);
}
.bc-card p,
.bc-track-card p {
  margin: 0 0 16px;
  font-size: 14.5px;
  line-height: 1.6;
  color: var(--bc-muted);
}
.bc-card-link {
  margin-top: auto;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--vp-c-brand-1);
  text-decoration: none;
}

/* WORKSPACES */
.bc-ws-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 20px;
}
.bc-ws-tab {
  padding: 9px 18px;
  border-radius: 10px;
  border: 1px solid var(--bc-border);
  background: var(--vp-c-bg);
  color: var(--bc-muted);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
}
.bc-ws-tab.active {
  background: var(--vp-c-brand-1);
  border-color: var(--vp-c-brand-1);
  color: #0b0d12;
}
.bc-ws-panel {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 0.95fr);
  gap: 28px;
  align-items: center;
  padding: 24px;
  border-radius: 16px;
  border: 1px solid var(--bc-border);
  background: var(--vp-c-bg);
}
.bc-ws-visual img {
  width: 100%;
  border-radius: 10px;
  border: 1px solid var(--bc-border);
  display: block;
}
.bc-ws-info ul {
  margin: 14px 0 22px;
  padding-left: 18px;
  color: var(--bc-muted);
  font-size: 14.5px;
  line-height: 1.65;
}
.bc-ws-links {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 18px;
}

/* SPLIT REVIEW */
.bc-split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
  gap: 36px;
  align-items: center;
}
.bc-pill-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 18px;
}
.bc-pill-list span {
  padding: 5px 11px;
  border-radius: 999px;
  font-size: 12.5px;
  font-weight: 600;
  border: 1px solid var(--bc-border);
  background: var(--bc-surface);
  color: var(--bc-ink);
}
.bc-media-card {
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid var(--bc-border);
  background: var(--bc-surface);
}
.bc-media-card img {
  width: 100%;
  display: block;
}
.bc-media-caption {
  padding: 10px 14px;
  font-size: 12.5px;
  color: var(--bc-muted);
}

/* DUAL TRACK */
.bc-track-card {
  display: flex;
  flex-direction: column;
  padding: 28px;
  border-radius: 16px;
  border: 1px solid var(--bc-border);
  background: var(--vp-c-bg);
}
.bc-track-img {
  width: 100%;
  border-radius: 10px;
  border: 1px solid var(--bc-border);
  margin: 4px 0 18px;
}
.bc-dev-links {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  margin-top: 16px;
  font-size: 13.5px;
  font-weight: 600;
}
.bc-dev-links a {
  color: var(--vp-c-brand-1);
  text-decoration: none;
}

/* CREDIBILITY FOOTER */
.bc-credibility {
  padding: 64px 0 72px;
  border-top: 1px solid var(--bc-border);
  background: var(--bc-surface);
}
.bc-cred-inner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 28px;
}
.bc-cred-inner > div:first-child {
  max-width: 680px;
}
.bc-cred-inner p {
  margin: 0;
  font-size: 15.5px;
  line-height: 1.65;
  color: var(--bc-muted);
}
.bc-cred-links {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

@media (max-width: 960px) {
  .bc-hero-inner,
  .bc-grid-3,
  .bc-grid-2,
  .bc-ws-panel,
  .bc-split {
    grid-template-columns: 1fr;
  }
  .bc-hero-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
