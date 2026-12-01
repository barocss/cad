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
    activeMatch: '^/(?:studio|guide|showcase)/',
    items: [
      { text: '60-Second Quickstart', link: '/guide/getting-started' },
      { text: 'Hardware Showcase', link: '/showcase/' },
      { text: 'Studio Overview (5-Workspace IA)', link: '/studio/' },
      { text: 'Tour & Workspaces', link: '/studio/tour' },
      { text: 'Quick-Fit & Casual Studio', link: '/studio/quick-fit' },
      { text: 'BaroCSS Review', link: '/studio/review' },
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

export default defineConfig({
  base: siteBase,
  title: 'BaroCSS CAD',
  description: 'Cursor for Hardware: a pure-TypeScript B-rep CAD Studio, AI Copilot with 3D Spatial Pin, BaroCSS Review, and WebGPU kernel — zero WASM.',
  appearance: 'dark',
  cleanUrls: true,
  srcExclude: ['**/_*.md'],
  lastUpdated: true,
  markdown: { languageAlias: { mjs: 'js' } },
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
