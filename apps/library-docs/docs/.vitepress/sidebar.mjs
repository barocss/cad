// The site structure: config renders it and check-docs validates every linked page.
// Every linked node keeps its writing lane, including parents with children.
export const sidebar = [
  {
    text: 'Introduction',
    collapsed: true,
    items: [
      { text: 'What BaroCSS CAD is', link: '/', lane: 'coordinator' },
      { text: 'Hardware showcase', link: '/showcase/', lane: 'outer' },
      { text: 'Compare CAD tools', link: '/compare/', lane: 'outer' },
      { text: 'Getting started', link: '/guide/getting-started', lane: 'outer' },
      { text: 'Claude Code, Codex & Live MCP', link: '/guide/claude-codex-mcp', lane: 'outer' },
      { text: 'Desktop App (Tauri v2) & Model Router', link: '/guide/desktop-app', lane: 'outer' },
      { text: 'CAD Cloud, Remote MCP & ChatGPT Apps', link: '/guide/cloud-remote-mcp', lane: 'outer' },
      { text: 'Engineering WebGPU SDK & Reverse Engineering', link: '/guide/engineering-webgpu-sdk', lane: 'outer' },
      { text: 'Embedding & self-hosting', link: '/guide/embedding', lane: 'outer' },
      { text: 'Browser support & FAQ', link: '/guide/faq', lane: 'outer' },
      { text: 'Concepts', link: '/guide/concepts', lane: 'coordinator' },
      { text: 'Robot motion', link: '/guide/robot-motion', lane: 'physics-motion-2276' },
      { text: 'How it works', link: '/how/', lane: 'kernel' },
    ],
  },
  {
    text: 'CAD',
    link: '/packages/cad/',
    lane: 'kernel',
    collapsed: true,
    items: [
      { text: 'Modeling API', link: '/packages/cad/modeling', lane: 'kernel' },
      { text: 'B-rep, robustness and refusals', link: '/packages/cad/robustness', lane: 'kernel' },
      { text: 'Boolean operations in 3D', link: '/packages/cad/robustness#build-the-result-in-3d-one-stage-at-a-time', lane: 'kernel' },
      { text: 'Exchange formats', link: '/packages/cad/formats', lane: 'kernel' },
      { text: 'CAD Projection (2D HLR)', link: '/packages/cad-projection/', lane: 'kernel' },
      { text: 'CAD Interop (Three / Babylon / GLB)', link: '/packages/cad-interop/', lane: 'outer' },
      { text: 'CAD Worker (Web Workers & Variants)', link: '/packages/cad-worker/', lane: 'outer' },
      {
        text: 'Object API',
        link: '/packages/api',
        lane: 'API',
        collapsed: true,
        items: [
          { text: 'Actual API results', link: '/packages/api#see-actual-api-results', lane: 'API' },
          { text: 'CAD kernel part', link: '/packages/api#parts', lane: 'API' },
          { text: 'CAD model part', link: '/packages/api#studio-parts', lane: 'API' },
          { text: 'Parameters and configurations', link: '/packages/api#parameters-configurations-and-suppression', lane: 'API' },
          { text: 'Assemblies', link: '/packages/api#assemblies', lane: 'API' },
          { text: 'Manufacturing', link: '/packages/api#manufacturing-inputs-and-outputs', lane: 'API' },
          { text: 'Scenes', link: '/packages/api#scenes', lane: 'API' },
          { text: 'Errors', link: '/packages/api#errors', lane: 'API' },
        ],
      },
      {
        text: 'How it works',
        collapsed: true,
        items: [
          { text: 'Booleans of curved solids', link: '/how/boolean', lane: 'kernel' },
          { text: 'NURBS curves and surfaces', link: '/how/nurbs', lane: 'kernel' },
          { text: 'Tessellating a B-rep for display', link: '/how/tessellation', lane: 'kernel' },
          { text: 'Volume, centroid and inertia', link: '/how/mass-properties', lane: 'kernel' },
          { text: 'Fillets: the rolling ball', link: '/how/fillets', lane: 'kernel' },
          { text: 'Exact arithmetic for planar solids', link: '/how/exact-boolean', lane: 'kernel' },
          { text: 'Hidden lines for drawings', link: '/how/hidden-lines', lane: 'kernel' },
          { text: 'Booleans of upright extrusions', link: '/how/prismatic', lane: 'kernel' },
          { text: 'Meshes, native tools and the BVH', link: '/how/mesh-boolean', lane: 'kernel' },
          { text: 'Closest points on curves and surfaces', link: '/how/closest-point', lane: 'kernel' },
          { text: 'Where a curve meets a plane', link: '/how/curve-roots', lane: 'kernel' },
          { text: 'Threads, gears and springs', link: '/how/threads-gears', lane: 'kernel' },
          { text: 'Subdivision surfaces as exact B-splines', link: '/how/subd', lane: 'kernel' },
          { text: 'Sheet metal: bends and the flat pattern', link: '/how/sheet-metal', lane: 'kernel' },
          { text: 'Mesh processing: simplify, repair, offset', link: '/how/mesh-processing', lane: 'kernel' },
          { text: 'Tolerances and numbers', link: '/how/tolerance', lane: 'kernel' },
          { text: 'What makes a B-rep valid', link: '/how/validity', lane: 'kernel' },
          { text: 'Reading STEP and IGES', link: '/how/import', lane: 'kernel' },
          { text: 'How results are checked', link: '/how/verification', lane: 'kernel' },
        ],
      },
    ],
  },
  {
    text: 'CAD Model',
    link: '/packages/cad-model/',
    lane: 'outer',
    collapsed: true,
    items: [
      { text: 'Body transforms', link: '/packages/cad-model/#transforming-one-body', lane: 'outer' },
      { text: 'STL and source records', link: '/packages/cad-model/#stl-and-its-source-record', lane: 'outer' },
      { text: 'Solid lofts', link: '/packages/cad-model/#solid-lofts-with-a-copied-guide', lane: 'outer' },
      { text: 'Direct surfaces', link: '/packages/cad-model/#direct-sweep-and-loft-surfaces', lane: 'outer' },
      { text: 'Route bundles', link: '/packages/cad-model/#route-bundles-in-code', lane: 'outer' },
      { text: 'Assembly and robot motions', link: '/packages/cad-model/#assembly-and-robot-motions', lane: 'outer' },
      { text: 'Studio document', link: '/packages/cad-model/#the-studio-document', lane: 'outer' },
      {
        text: 'How it works',
        collapsed: true,
        items: [
          { text: 'Solving sketch constraints', link: '/how/sketch-solver', lane: 'kernel' },
          { text: 'Names that survive edits', link: '/how/naming', lane: 'kernel' },
          { text: 'Lofts, sweeps and revolves', link: '/how/loft-sweep', lane: 'kernel' },
          { text: 'Text from font outlines', link: '/how/text', lane: 'outer' },
          { text: 'Assemblies, robots and drawings', link: '/how/cad-model', lane: 'outer' },
          { text: 'Machining, printing and moulding checks', link: '/how/manufacturing-previews', lane: 'outer' },
        ],
      },
    ],
  },
  {
    text: 'CAD React',
    link: '/packages/cad-react/',
    lane: 'outer',
    collapsed: true,
    items: [
      {
        text: 'Components and props', link: '/packages/cad-react/components', lane: 'outer', collapsed: true,
        items: [
          { text: 'Part', link: '/packages/cad-react/components/part', lane: 'outer' },
          { text: 'Rectangle', link: '/packages/cad-react/components/rectangle', lane: 'outer' },
          { text: 'Circle', link: '/packages/cad-react/components/circle', lane: 'outer' },
          { text: 'Polygon', link: '/packages/cad-react/components/polygon', lane: 'outer' },
          { text: 'Loop', link: '/packages/cad-react/components/loop', lane: 'outer' },
          { text: 'LineSegment', link: '/packages/cad-react/components/line-segment', lane: 'outer' },
          { text: 'ArcSegment', link: '/packages/cad-react/components/arc-segment', lane: 'outer' },
          { text: 'Profile', link: '/packages/cad-react/components/profile', lane: 'outer' },
          { text: 'Outer', link: '/packages/cad-react/components/outer', lane: 'outer' },
          { text: 'Voids', link: '/packages/cad-react/components/voids', lane: 'outer' },
          { text: 'Extrude', link: '/packages/cad-react/components/extrude', lane: 'outer' },
          { text: 'Revolve', link: '/packages/cad-react/components/revolve', lane: 'outer' },
          { text: 'Union', link: '/packages/cad-react/components/union', lane: 'outer' },
          { text: 'Difference', link: '/packages/cad-react/components/difference', lane: 'outer' },
          { text: 'Target', link: '/packages/cad-react/components/target', lane: 'outer' },
          { text: 'Tools', link: '/packages/cad-react/components/tools', lane: 'outer' },
          { text: 'Definitions', link: '/packages/cad-react/components/definitions', lane: 'outer' },
          { text: 'Translate', link: '/packages/cad-react/components/translate', lane: 'outer' },
          { text: 'Rotate', link: '/packages/cad-react/components/rotate', lane: 'outer' },
          { text: 'Hole', link: '/packages/cad-react/components/hole', lane: 'outer' },
        ],
      },
      { text: 'References and compiler', link: '/packages/cad-react/references', lane: 'outer' },
      { text: 'React CAD SDK (/sdk)', link: '/packages/cad-react/sdk', lane: 'outer' },
      { text: 'Engine and Viewer', link: '/packages/cad-react/engine-viewer', lane: 'outer' },
      { text: 'Examples', link: '/packages/cad-react/examples', lane: 'outer' },
      { text: 'CAD Model support map', link: '/packages/cad-react/support-map', lane: 'outer' },
      { text: 'Support boundaries', link: '/packages/cad-react/limits', lane: 'outer' },
    ],
  },
  {
    text: 'Physics',
    link: '/packages/physics/',
    lane: 'physics-motion-2276',
    collapsed: true,
    items: [
      { text: 'Units and frames', link: '/packages/physics/units-and-frames', lane: 'physics-motion-2276' },
      { text: 'Profiles and lifecycle', link: '/packages/physics/profiles-and-lifecycle', lane: 'physics-motion-2276' },
      { text: 'Host integration', link: '/packages/physics/host-integration', lane: 'physics-motion-2276' },
    ],
  },
  {
    text: 'GPU',
    link: '/packages/gpu/',
    lane: 'GPU',
    collapsed: true,
    items: [
      { text: 'PBR data maps', link: '/packages/gpu/#pbr-data-maps', lane: 'GPU' },
      { text: 'Lights and shadows', link: '/packages/gpu/#light-and-shadow-limits', lane: 'GPU' },
      { text: 'Capture and lifetime', link: '/packages/gpu/#capture-pixels-and-release-the-viewer', lane: 'GPU' },
      { text: 'Progressive stills', link: '/packages/gpu/#progressive-still-images', lane: 'GPU' },
      { text: 'Depth of field', link: '/packages/gpu/#depth-of-field', lane: 'GPU' },
      { text: 'Errors', link: '/packages/gpu/#errors', lane: 'GPU' },
      { text: 'WebGPU and WebGL2', link: '/packages/gpu/#webgpu-and-webgl2', lane: 'GPU' },
      {
        text: 'How it works',
        collapsed: true,
        items: [
          { text: 'Rendering a model on the GPU', link: '/how/gpu', lane: 'GPU' },
        ],
      },
    ],
  },
  {
    text: 'Studio',
    link: '/studio/',
    lane: 'outer',
    collapsed: true,
    items: [
      { text: 'Tour of the studio', link: '/studio/tour', lane: 'GPU' },
      { text: '한국어 빠른 시작 (Korean Quick-Start)', link: '/studio/ko-quickstart', lane: 'outer' },
      {
        text: '한국어 가이드 (Korean)',
        link: '/studio/ko/',
        lane: 'outer',
        collapsed: true,
        items: [
          { text: '점 · 선 · 면 · 바디 선택 체계', link: '/studio/ko/selection-system', lane: 'outer' },
          { text: '8개 Design 탭 빠른 시작 & 스타터 카탈로그', link: '/studio/ko/domain-quickstarts', lane: 'outer' },
          { text: '스케치 리본 v2 · 구속 · 텍스트 · 3D 스케치', link: '/studio/ko/sketches', lane: 'outer' },
          { text: '어셈블리 & 2D 도면', link: '/studio/ko/assemblies-drawings', lane: 'outer' },
          { text: '제조 · 시뮬 · 렌더 · PLM · AI · 검증 랩', link: '/studio/ko/manufacture-simulate-render', lane: 'outer' },
        ],
      },
      { text: 'Navigation, gestures & history', link: '/studio/ergonomics', lane: 'outer' },
      { text: 'Verification labs (39 workbenches)', link: '/studio/verification-labs', lane: 'outer' },
      { text: 'Quick-Fit and Casual Studio', link: '/studio/quick-fit', lane: 'outer' },
      { text: 'BaroCSS Review', link: '/studio/review', lane: 'GPU' },
      {
        text: 'Modeling',
        link: '/studio/modeling',
        lane: 'outer',
        collapsed: true,
        items: [
          { text: 'Domain quick-starts (all 8 tabs)', link: '/studio/modeling/domain-quickstarts', lane: 'outer' },
          { text: 'Selection system: Point, Edge, Face & Body', link: '/studio/modeling/selection-system', lane: 'outer' },
          { text: 'Solid basics: Sketch, Extrude, Revolve & Hole', link: '/studio/modeling/solid-basics', lane: 'outer' },
          { text: 'Fillet, Chamfer, Shell & Draft', link: '/studio/modeling/fillet-chamfer-shell', lane: 'outer' },
          { text: 'Loft, Sweep & Pipe', link: '/studio/modeling/loft-sweep-pipe', lane: 'outer' },
          { text: 'Plastic enclosures & CNC joinery', link: '/studio/modeling/plastic-enclosures', lane: 'outer' },
          { text: 'Booleans, patterns & placement', link: '/studio/modeling/booleans-patterns', lane: 'outer' },
          { text: 'Construction datums, selection & fits', link: '/studio/modeling/construction-datums', lane: 'outer' },
          { text: 'Direct modeling & history-free edits', link: '/studio/modeling/direct-modeling', lane: 'outer' },
          { text: 'Freeform NURBS surfacing & SubD', link: '/studio/modeling/surfacing-subd', lane: 'outer' },
          { text: 'Sheet metal & machine elements', link: '/studio/modeling/sheet-metal-gears', lane: 'outer' },
          { text: 'Mechanical parts & power transmission', link: '/studio/modeling/mechanical-parts', lane: 'outer' },
          { text: 'Mesh, reverse engineering & lattices', link: '/studio/modeling/mesh-reverse-engineering', lane: 'outer' },
          {
            text: 'Sketches',
            link: '/studio/sketches',
            lane: 'outer',
            collapsed: true,
            items: [
              { text: 'Constraints, dimensions & solver', link: '/studio/sketches/constraints-dimensions', lane: 'outer' },
              { text: 'Curves, equations, bands & text', link: '/studio/sketches/curves-bands-text', lane: 'outer' },
              { text: 'Modify, offsets, planes & DXF', link: '/studio/sketches/modify-planes-dxf', lane: 'outer' },
              { text: '3D sketch (wireframes & frames)', link: '/studio/sketches/3d-sketch', lane: 'outer' },
            ],
          },
          { text: 'Part features', link: '/studio/features', lane: 'outer' },
          { text: 'Parameters and configurations', link: '/studio/parameters', lane: 'outer' },
          { text: 'Frames and weldments', link: '/studio/frames', lane: 'outer' },
        ],
      },
      {
        text: 'Assemblies and robots',
        link: '/studio/assembly-workflows',
        lane: 'outer',
        collapsed: true,
        items: [
          { text: 'Assemblies and mates', link: '/studio/assemblies', lane: 'outer' },
          { text: 'Robots', link: '/studio/robots', lane: 'outer' },
        ],
      },
      {
        text: 'Drawings and manufacturing',
        link: '/studio/drawing-workflows',
        lane: 'outer',
        collapsed: true,
        items: [
          { text: 'Drawings', link: '/studio/drawings', lane: 'outer' },
          { text: 'BOM and quotes', link: '/studio/bom', lane: 'outer' },
          { text: 'Manufacturing', link: '/studio/manufacturing', lane: 'outer' },
          { text: 'Simulate: FEA & Digital Twin', link: '/studio/simulate', lane: 'outer' },
          { text: 'Shop rows', link: '/studio/rows', lane: 'outer' },
        ],
      },
      {
        text: 'Display and rendering',
        link: '/studio/display-workflows',
        lane: 'outer',
        collapsed: true,
        items: [
          { text: 'Display, sections and analysis', link: '/studio/display', lane: 'GPU' },
          { text: 'Rendering', link: '/studio/rendering', lane: 'outer' },
        ],
      },
      {
        text: 'Files and projects',
        link: '/studio/file-workflows',
        lane: 'outer',
        collapsed: true,
        items: [
          { text: 'Files and exports', link: '/studio/files', lane: 'outer' },
          { text: 'Projects and versions', link: '/studio/projects', lane: 'data' },
        ],
      },
    ],
  },
  {
    text: 'Viewer',
    link: '/packages/viewer/',
    lane: 'GPU',
    collapsed: true,
    items: [
      { text: 'Review files', link: '/packages/viewer/#capture-and-apply', lane: 'GPU' },
      { text: 'Host lifetime', link: '/packages/viewer/#host-lifetime', lane: 'GPU' },
    ],
  },
  {
    text: 'AI agent',
    collapsed: true,
    items: [
      { text: 'Designing with the agent', link: '/agent/', lane: 'outer' },
      { text: 'Variant Explorer & Self-Verification', link: '/agent/variants', lane: 'outer' },
      { text: 'Tools (v2 actions)', link: '/agent/tools', lane: 'outer' },
      { text: 'cad-mcp and cad-cli', link: '/agent/cli', lane: 'outer' },
      { text: 'Proposals and autonomy', link: '/agent/proposals', lane: 'outer' },
      { text: 'AI-Ready Docs (/llms.txt)', link: '/agent/ai-ready', lane: 'outer' },
    ],
  },
  {
    text: 'Reference',
    collapsed: true,
    items: [
      { text: 'Refusal codes', link: '/reference/refusals', lane: 'outer' },
      { text: 'The .bcad document', link: '/reference/document', lane: 'outer' },
      { text: 'Rows file formats', link: '/reference/rows', lane: 'outer' },
      { text: 'Limits', link: '/reference/limits', lane: 'coordinator' },
      { text: 'How it is verified', link: '/reference/verification', lane: 'coordinator' },
      { text: 'Physics verification', link: '/reference/physics-verification', lane: 'physics-motion-2276' },
    ],
  },
];

// The full sidebar above is the canonical page/lane inventory.
// Topic routes use their owning category; the overview belongs to Guide.
function activeMatchFor(prefixes) {
  const patterns = prefixes.map(prefix => {
    if (prefix === '/') return '/';
    if (prefix === '/how/') return '/how/?';
    if (prefix.startsWith('/how/')) return `${prefix}/?`;
    return `${prefix.replace(/\/$/, '')}(?:/.*)?`;
  });
  return `^(?:${patterns.join('|')})$`;
}

export const navigationSections = [
  {
    text: 'Guide', link: '/guide/getting-started', group: 'Introduction',
    prefixes: [
      '/guide/',
      '/showcase/',
      '/compare/',
      '/how/',
      '/',
    ],
  },
  {
    text: 'CAD', link: '/packages/cad/', group: 'CAD',
    prefixes: [
      '/packages/cad/',
      '/packages/cad-projection/',
      '/packages/cad-interop/',
      '/packages/cad-worker/',
      '/packages/api',
      '/how/boolean',
      '/how/nurbs',
      '/how/tessellation',
      '/how/mass-properties',
      '/how/fillets',
      '/how/exact-boolean',
      '/how/hidden-lines',
      '/how/prismatic',
      '/how/mesh-boolean',
      '/how/closest-point',
      '/how/curve-roots',
      '/how/threads-gears',
      '/how/subd',
      '/how/sheet-metal',
      '/how/mesh-processing',
      '/how/tolerance',
      '/how/validity',
      '/how/import',
      '/how/verification',
    ],
  },
  {
    text: 'CAD Model', link: '/packages/cad-model/', group: 'CAD Model',
    prefixes: [
      '/packages/cad-model/',
      '/how/sketch-solver',
      '/how/naming',
      '/how/loft-sweep',
      '/how/text',
      '/how/cad-model',
      '/how/manufacturing-previews',
    ],
  },
  {
    text: 'CAD React', link: '/packages/cad-react/', group: 'CAD React',
    prefixes: [
      '/packages/cad-react/',
    ],
  },
  {
    text: 'Physics', link: '/packages/physics/', group: 'Physics',
    prefixes: [
      '/packages/physics/',
    ],
  },
  {
    text: 'GPU', link: '/packages/gpu/', group: 'GPU',
    prefixes: [
      '/packages/gpu/',
      '/how/gpu',
    ],
  },
  {
    text: 'Studio', link: '/studio/', group: 'Studio',
    prefixes: [
      '/studio/',
    ],
  },
  {
    text: 'Viewer', link: '/packages/viewer/', group: 'Viewer',
    prefixes: [
      '/packages/viewer/',
    ],
  },
  {
    text: 'Agent', link: '/agent/', group: 'AI agent',
    prefixes: [
      '/agent/',
    ],
  },
  {
    text: 'Reference', link: '/reference/refusals', group: 'Reference',
    prefixes: [
      '/reference/',
    ],
  },
].map(section => ({ ...section, activeMatch: activeMatchFor(section.prefixes) }));

// VitePress sorts by path segment count, preserving insertion order for ties.
// Explicit /how/topic routes must precede the /how/ overview fallback.
const routeEntries = navigationSections.flatMap(section => {
  const group = sidebar.find(item => item.text === section.group);
  if (!group) throw new Error(`Missing sidebar group: ${section.group}`);
  return section.prefixes.map(prefix => [prefix, [group]]);
});
export const sidebarByRoute = Object.fromEntries([
  ...routeEntries.filter(([prefix]) => prefix.startsWith('/how/') && prefix !== '/how/'),
  ...routeEntries.filter(([prefix]) => !prefix.startsWith('/how/') || prefix === '/how/'),
]);
