import type { Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme';
import Layout from './Layout.vue';
import CopyForAiBar from './CopyForAiBar.vue';
import McpSetupTabs from './McpSetupTabs.vue';
import HomeShowcase from './HomeShowcase.vue';
import StudioEmbed from './StudioEmbed.vue';
import ReviewEmbed from './ReviewEmbed.vue';
import TableFilterBar from './TableFilterBar.vue';
import ShowcaseGallery from './ShowcaseGallery.vue';
import LiveTsPlayground from './LiveTsPlayground.vue';
import ModelingVideo from './ModelingVideo.vue';
import './custom.css';

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app }) {
    app.component('CopyForAiBar', CopyForAiBar);
    app.component('McpSetupTabs', McpSetupTabs);
    app.component('HomeShowcase', HomeShowcase);
    app.component('StudioEmbed', StudioEmbed);
    app.component('ReviewEmbed', ReviewEmbed);
    app.component('TableFilterBar', TableFilterBar);
    app.component('ShowcaseGallery', ShowcaseGallery);
    app.component('LiveTsPlayground', LiveTsPlayground);
    app.component('ModelingVideo', ModelingVideo);
  },
} satisfies Theme;
