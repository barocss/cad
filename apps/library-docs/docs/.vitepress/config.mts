import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type DefaultTheme } from 'vitepress';
import { sidebarByRoute } from './sidebar.mjs';

type SidebarSourceItem = {
  text: string;
  link?: string;
  lane?: string;
  collapsed?: boolean;
  items?: SidebarSourceItem[];
};

function navigationItem(item: SidebarSourceItem): DefaultTheme.SidebarItem {
  return {
    text: item.text,
    ...(item.link !== undefined ? { link: item.link } : {}),
    ...(item.collapsed !== undefined ? { collapsed: item.collapsed } : {}),
    ...(item.items ? { items: item.items.map(navigationItem) } : {}),
  };
}

// Four clearly separated top-level navigation tracks (Product · Studio Guide · SDK & API · Internals)
// preserving 100% of existing route URLs while keeping product and library audiences distinct.
const topNav: DefaultTheme.NavItem[] = [
  {
    text: 'Product',
    items: [
      { text: 'Overview', link: '/' },
      { text: 'Hardware Showcase', link: '/showcase/' },
      { text: 'Compare CAD Tools', link: '/compare/' },
    ],
  },
  {
    text: 'Studio Guide',
    activeMatch: '^/(?:studio/|guide/(?:getting-started|concepts|faq|robot-motion)|agent/(?:$|variants|proposals))',
    items: [
      {
        text: 'Start Here',
        items: [
          { text: '60-Second Quickstart', link: '/guide/getting-started' },
          { text: '한국어 가이드 (Korean Hub)', link: '/studio/ko/' },
          { text: '한국어 빠른 시작 (Quickstart)', link: '/studio/ko-quickstart' },
          { text: 'Studio Overview (5 Workspaces)', link: '/studio/' },
          { text: 'Workspace Tour & Shortcuts', link: '/studio/tour' },
          { text: 'Core Concepts', link: '/guide/concepts' },
          { text: 'Browser Support & FAQ', link: '/guide/faq' },
        ],
      },
      {
        text: 'Design & Engineering',
        items: [
          { text: 'Modeling, Surfacing & Joinery', link: '/studio/modeling' },
          { text: 'Assemblies & Robotics', link: '/studio/assembly-workflows' },
          { text: 'Drawings & Manufacturing', link: '/studio/drawing-workflows' },
          { text: 'Display, Analysis & Rendering', link: '/studio/display-workflows' },
          { text: 'Files, Versions & Releases', link: '/studio/file-workflows' },
        ],
      },
      {
        text: 'AI & Collaboration',
        items: [
          { text: 'AI Copilot & Spatial Pin', link: '/agent/index.html' },
          { text: 'Variant Explorer & Self-Check', link: '/agent/variants' },
          { text: 'Quick-Fit Mode', link: '/studio/quick-fit' },
          { text: 'BaroCSS Review', link: '/studio/review' },
        ],
      },
    ],
  },
  {
    text: 'SDK & API',
    activeMatch: '^/(?:packages/|guide/embedding|agent/(?:cli|tools|ai-ready))',
    items: [
      {
        text: 'Core TypeScript Libraries',
        items: [
          { text: 'CAD Kernel (@barocss/cad)', link: '/packages/cad/' },
          { text: 'Object API Facade', link: '/packages/api' },
          { text: 'Document Model (@barocss/cad-model)', link: '/packages/cad-model/' },
          { text: '2D Projection (@barocss/cad-projection)', link: '/packages/cad-projection/' },
          { text: 'Web Workers (@barocss/cad-worker)', link: '/packages/cad-worker/' },
        ],
      },
      {
        text: 'UI, Rendering & Physics',
        items: [
          { text: 'React & JSX DSL (@barocss/cad-react)', link: '/packages/cad-react/' },
          { text: 'Embeddable React SDK (/sdk)', link: '/packages/cad-react/sdk' },
          { text: 'WebGPU Renderer (@barocss/gpu)', link: '/packages/gpu/' },
          { text: 'Viewer SDK (@barocss/viewer)', link: '/packages/viewer/' },
          { text: 'Three / Babylon / GLB (@barocss/cad-interop)', link: '/packages/cad-interop/' },
          { text: 'Physics (@barocss/physics)', link: '/packages/physics/' },
        ],
      },
      {
        text: 'Automation & Hosting',
        items: [
          { text: 'Headless CLI & MCP Server', link: '/agent/cli' },
          { text: 'Agent Tool Actions', link: '/agent/tools' },
          { text: 'Embedding & Self-Hosting', link: '/guide/embedding' },
          { text: 'AI-Ready Docs (/llms.txt)', link: '/agent/ai-ready' },
        ],
      },
    ],
  },
  {
    text: 'Internals',
    activeMatch: '^/(?:how/|reference/)',
    items: [
      { text: 'Kernel Deep Dives (77 Demos)', link: '/how/' },
      { text: 'Refusal Codes', link: '/reference/refusals' },
      { text: 'Verification & Evidence', link: '/reference/verification' },
      { text: 'Document Schema (.bcad)', link: '/reference/document' },
      { text: 'Capability Boundaries', link: '/reference/limits' },
      { text: 'Physics Verification', link: '/reference/physics-verification' },
    ],
  },
];

const siteBase = (() => {
  const raw = (process.env.VITEPRESS_BASE || '/').trim();
  if (!raw || raw === '/') return '/';
  return `/${raw.replace(/^\/+|\/+$/g, '')}/`;
})();

const siteOrigin = (
  process.env.SITE_ORIGIN || (siteBase === '/cad/' ? 'https://barocss.github.io' : 'https://cad.barocss.com')
).replace(/\/+$/, '');
const siteUrl = `${siteOrigin}${siteBase}`;
const ogImageUrl = `${siteUrl}og-card.jpg`;

const workspaceCadApi = resolve(import.meta.dirname, '../../../../packages/barocss-cad/src/api/index.ts');
const viteAlias = existsSync(workspaceCadApi) ? { '@barocss/cad/api': workspaceCadApi } : {};

export default defineConfig({
  base: siteBase,
  title: 'BaroCSS CAD',
  description: 'The AI-Native Browser CAD: a pure-TypeScript B-rep CAD Studio, AI Copilot with 3D Spatial Pin, BaroCSS Review, and WebGPU kernel — zero WASM.',
  appearance: 'dark',
  cleanUrls: true,
  srcExclude: ['**/_*.md'],
  lastUpdated: true,
  sitemap: { hostname: siteUrl },
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${siteBase}favicon.svg` }],
    ['meta', { name: 'theme-color', content: '#0b0d12' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: 'BaroCSS CAD' }],
    ['meta', { property: 'og:title', content: 'BaroCSS CAD — The AI-Native Browser CAD' }],
    ['meta', { property: 'og:description', content: 'Pure-TypeScript B-rep CAD Studio, Cmd+K 3D Spatial Pin AI Copilot, Generative Variant Explorer, BaroCSS Review, and WebGPU kernel — zero WASM.' }],
    ['meta', { property: 'og:url', content: siteUrl }],
    ['meta', { property: 'og:image', content: ogImageUrl }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:title', content: 'BaroCSS CAD — The AI-Native Browser CAD' }],
    ['meta', { name: 'twitter:description', content: 'Pure-TypeScript B-rep CAD Studio, Cmd+K 3D Spatial Pin AI Copilot, BaroCSS Review, and WebGPU kernel — zero WASM.' }],
    ['meta', { name: 'twitter:image', content: ogImageUrl }],
  ],
  markdown: { languageAlias: { mjs: 'js' } },
  vite: {
    resolve: {
      alias: viteAlias,
    },
  },
  themeConfig: {
    nav: topNav,
    sidebar: Object.fromEntries(Object.entries(sidebarByRoute).map(([prefix, items]) => [
      prefix, items.map(navigationItem),
    ])),
    socialLinks: [
      { icon: 'github', link: 'https://github.com/barocss/cad' },
    ],
    outline: [2, 3],
    search: { provider: 'local' },
  },
});
