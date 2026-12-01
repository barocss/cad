<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';

const props = withDefaults(defineProps<{
  placeholder?: string;
  itemLabel?: string;
}>(), {
  placeholder: 'Search codes, handlers, or descriptions…',
  itemLabel: 'entries',
});

const rootEl = ref<HTMLElement | null>(null);
const query = ref('');
const activeGroup = ref('ALL');
const groups = ref<{ id: string; label: string; count: number }[]>([]);
const totalRows = ref(0);
const visibleRows = ref(0);

type SectionRef = {
  id: string;
  heading: HTMLElement;
  table: HTMLElement;
  rows: HTMLTableRowElement[];
  siblings: HTMLElement[];
};

let sections: SectionRef[] = [];

function scanTables() {
  const host = rootEl.value;
  if (!host) return;
  const collected: SectionRef[] = [];
  let cursor = host.nextElementSibling as HTMLElement | null;
  let currentHeading: HTMLElement | null = null;
  let pendingSiblings: HTMLElement[] = [];

  while (cursor) {
    if (cursor.tagName === 'H2') break;
    if (cursor.tagName === 'H3') {
      currentHeading = cursor;
      pendingSiblings = [];
    } else if (cursor.tagName === 'TABLE' && currentHeading) {
      const rows = [...cursor.querySelectorAll('tbody tr')] as HTMLTableRowElement[];
      if (rows.length) {
        const label = (currentHeading.textContent || '').replace(/[\u200B#]+/g, '').trim();
        collected.push({
          id: currentHeading.id || label,
          heading: currentHeading,
          table: cursor,
          rows,
          siblings: pendingSiblings,
        });
      }
      pendingSiblings = [];
    } else if (currentHeading) {
      pendingSiblings.push(cursor);
    }
    cursor = cursor.nextElementSibling as HTMLElement | null;
  }

  sections = collected;
  groups.value = collected.map(s => ({
    id: s.id,
    label: (s.heading.textContent || '').replace(/[\u200B#]+/g, '').trim(),
    count: s.rows.length,
  }));
  totalRows.value = collected.reduce((sum, s) => sum + s.rows.length, 0);
  applyFilter();
}

function applyFilter() {
  const q = query.value.trim().toLowerCase();
  let shown = 0;
  for (const sec of sections) {
    const groupMatch = activeGroup.value === 'ALL' || activeGroup.value === sec.id;
    let secShown = 0;
    for (const row of sec.rows) {
      const match = groupMatch && (!q || (row.textContent || '').toLowerCase().includes(q));
      row.style.display = match ? '' : 'none';
      if (match) secShown++;
    }
    const hideSec = secShown === 0;
    sec.heading.style.display = hideSec ? 'none' : '';
    sec.table.style.display = hideSec ? 'none' : '';
    for (const sib of sec.siblings) sib.style.display = hideSec ? 'none' : '';
    shown += secShown;
  }
  visibleRows.value = shown;
}

onMounted(() => {
  scanTables();
});

watch([query, activeGroup], applyFilter);
</script>

<template>
  <div ref="rootEl" class="bc-filter-box" role="search" aria-label="Filter reference table">
    <div class="bc-filter-top">
      <input
        v-model="query"
        type="search"
        class="bc-filter-input"
        :placeholder="props.placeholder"
        aria-label="Filter table rows"
      />
      <span class="bc-filter-count">
        Showing <strong>{{ visibleRows }}</strong> / {{ totalRows }} {{ props.itemLabel }}
      </span>
      <button v-if="query || activeGroup !== 'ALL'" type="button" class="bc-filter-reset" @click="query = ''; activeGroup = 'ALL'">
        Reset
      </button>
    </div>
    <div v-if="groups.length > 1" class="bc-filter-chips" role="group" aria-label="Filter by category">
      <button type="button" :class="{ active: activeGroup === 'ALL' }" @click="activeGroup = 'ALL'">
        All ({{ totalRows }})
      </button>
      <button
        v-for="g in groups"
        :key="g.id"
        type="button"
        :class="{ active: activeGroup === g.id }"
        @click="activeGroup = g.id"
      >
        {{ g.label }} ({{ g.count }})
      </button>
    </div>
  </div>
</template>

<style scoped>
.bc-filter-box {
  margin: 18px 0 22px;
  padding: 14px;
  border-radius: 12px;
  border: 1px solid var(--bc-border);
  background: var(--bc-surface);
}
.bc-filter-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.bc-filter-input {
  flex: 1;
  min-width: 240px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--bc-border);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 13.5px;
}
.bc-filter-input:focus {
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 1px;
}
.bc-filter-count {
  font-size: 12.5px;
  color: var(--bc-muted);
  white-space: nowrap;
}
.bc-filter-count strong {
  color: var(--vp-c-brand-1);
}
.bc-filter-reset {
  padding: 5px 10px;
  border-radius: 7px;
  border: 1px solid var(--bc-border);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.bc-filter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}
.bc-filter-chips button {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--bc-border);
  background: var(--vp-c-bg);
  color: var(--bc-muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.bc-filter-chips button.active {
  background: var(--vp-c-brand-soft);
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
  font-weight: 600;
}
</style>
