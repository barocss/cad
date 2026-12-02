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

// Five role-driven top navigation entries (v2 IA) preserving 100% of existing route URLs.
const topNav: DefaultTheme.NavItem[] = [
  { text: 'Product', link: '/', activeMatch: '^/$' },
  {
    text: 'Studio',
    activeMatch: '^/(?:studio|guide|showcase|compare)/',
    items: [
      { text: '60-Second Quickstart', link: '/guide/getting-started' },
      { text: 'Hardware Showcase', link: '/showcase/' },
      { text: 'Compare vs SolidCraft & Zoo', link: '/compare/' },
      { text: 'Studio Overview (5-Workspace IA)', link: '/studio/' },
      { text: 'Tour & Workspaces', link: '/studio/tour' },
      { text: 'Quick-Fit & Casual Studio', link: '/studio/quick-fit' },
      { text: 'BaroCSS Review', link: '/studio/review' },
      { text: 'Embedding & Self-Hosting', link: '/guide/embedding' },
      { text: 'Browser Support & FAQ', link: '/guide/faq' },
      { text: 'Core Concepts', link: '/guide/concepts' },
    ],
  },
  {
    text: 'AI & Robotics',
    activeMatch: '^/agent/',
    items: [
      { text: 'AI Copilot & ⌘K Spatial Pin', link: '/agent/' },
      { text: 'Generative Variant Explorer', link: '/agent/variants' },
      { text: 'MCP & CLI Automation (132 Tools)', link: '/agent/cli' },
      { text: 'Proposals & Autonomy (L1–L4)', link: '/agent/proposals' },
      { text: 'AI-Ready Docs (/llms.txt)', link: '/agent/ai-ready' },
      { text: 'Robotics & URDF/MJCF Export', link: '/studio/robots' },
    ],
  },
  {
    text: 'Developers',
    activeMatch: '^/(?:packages|how)/',
    items: [
      { text: 'CAD Kernel (@barocss/cad)', link: '/packages/cad/' },
      { text: 'CAD Projection (@barocss/cad-projection)', link: '/packages/cad-projection/' },
      { text: 'CAD Worker (@barocss/cad-worker)', link: '/packages/cad-worker/' },
      { text: 'CAD Interop (@barocss/cad-interop)', link: '/packages/cad-interop/' },
      { text: 'Object API Facade', link: '/packages/api' },
      { text: 'CAD Model (@barocss/cad-model)', link: '/packages/cad-model/' },
      { text: 'CAD React & SDK (@barocss/cad-react)', link: '/packages/cad-react/' },
      { text: 'React CAD SDK (/sdk)', link: '/packages/cad-react/sdk' },
      { text: 'WebGPU Renderer (@barocss/gpu)', link: '/packages/gpu/' },
      { text: 'Viewer SDK (@barocss/viewer)', link: '/packages/viewer/' },
      { text: 'Physics (@barocss/physics)', link: '/packages/physics/' },
      { text: 'Kernel Engineering Deep Dive (77 Demos)', link: '/how/' },
    ],
  },
  {
    text: 'Contracts',
    activeMatch: '^/reference/',
    items: [
      { text: '583 Refusal Codes', link: '/reference/refusals' },
      { text: 'Verification & Evidence', link: '/reference/verification' },
      { text: 'The .bcad Document Schema', link: '/reference/document' },
      { text: 'Capability Boundaries & Limits', link: '/reference/limits' },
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
  process.env.SITE_ORIGIN || (siteBase === '/cad/' ? 'https://barocss.github.io' : 'https://barocss.dev')
).replace(/\/+$/, '');
const siteUrl = `${siteOrigin}${siteBase}`;
const ogImageUrl = `${siteUrl}og-card.jpg`;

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
      alias: {
        '@barocss/cad/api': resolve(import.meta.dirname, '../../../../packages/barocss-cad/src/api/index.ts'),
      },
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
