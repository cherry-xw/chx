<script setup lang="ts">
import { computed } from 'vue'
import type { DirectorySite } from '@/data/directory'
import { useLinkOpeningStore } from '@/stores/link-opening'
import MotionText from '@/components/motion/MotionText.vue'
import MotionGlow from '@/components/motion/MotionGlow.vue'

const props = defineProps<{ site: DirectorySite; featured?: boolean; detailed?: boolean; motionPaused?: boolean }>()
const domain = computed(() => new URL(props.site.url).hostname.replace(/^www\./, ''))
const opening = useLinkOpeningStore()
</script>

<template>
  <a
    class="site-card motion-focus-target motion-row"
    :class="{ featured, detailed }"
    draggable="false"
    :href="site.url"
    :target="opening.target"
    rel="noopener noreferrer"
    :aria-label="site.name + '（' + opening.description + '）'"
    :data-focus-key="featured ? site.url : undefined"
    :data-focus-kind="featured ? 'featured' : undefined"
  >
    <MotionGlow :paused="motionPaused" />
    <span
      class="site-mark"
      :class="{ 'is-single': site.mark.length === 1, 'is-long': site.mark.length > 2 }"
      :style="{ '--site-color': site.color }"
      aria-hidden="true"
      >{{ site.mark }}</span
    >
    <span class="site-copy">
      <span class="site-name" :title="site.name">
        <MotionText :text="site.name" :paused="motionPaused" />
      </span>
      <span v-if="detailed" class="site-domain">{{ domain }}</span>
      <span class="site-description" :title="site.description">{{ site.description }}</span>
    </span>
  </a>
</template>

<style scoped>
.site-card {
  position: relative;
  isolation: isolate;
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  min-height: 30px;
  padding: 4px 6px;
  border-radius: 2px;
  text-decoration: none;
  color: var(--color-text);
  transition: transform 100ms var(--ease-out);
}
.site-card::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background: var(--color-accent-soft);
  border-radius: inherit;
  opacity: 0;
  transition: opacity 125ms ease;
}
.site-mark {
  display: grid;
  place-items: center;
  flex: 0 0 20px;
  height: 20px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--site-color) 16%, var(--color-surface));
  color: var(--color-text);
  font:
    650 11px Arial,
    sans-serif;
  transition: transform 160ms var(--ease-out);
}
.site-mark.is-single {
  font-size: 11px;
}
.site-mark.is-long {
  font-size: 8px;
}
.site-copy {
  display: grid;
  grid-template-columns: minmax(70px, 0.85fr) minmax(0, 1.3fr);
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.site-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
  font-weight: 550;
  line-height: 1.5;
}
.site-description {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.5;
}
.featured .site-copy {
  grid-template-columns: minmax(0, 1fr);
  gap: 0;
}
.featured {
  padding: 5px 7px;
}
.featured .site-mark {
  flex-basis: 24px;
  height: 24px;
  font-size: 12px;
}
.featured .site-mark.is-long {
  font-size: 9px;
}
.featured[data-ambient='true']::before {
  opacity: 1;
}
.featured[data-ambient='true'] .site-name {
  color: var(--color-accent);
}
.featured .site-mark {
  position: relative;
}
.featured .site-mark::after {
  content: '';
  position: absolute;
  inset: -3px;
  border: 1px solid var(--color-accent);
  border-radius: 5px;
  opacity: 0;
  transform: scale(0.9);
  transition: opacity 200ms var(--ease-out), transform 200ms var(--ease-out);
}
.featured[data-ambient='true'] .site-mark::after {
  opacity: 0.6;
  transform: scale(1);
}
.site-card:focus-visible {
  outline-offset: -1px;
}
.site-card:focus-visible::before {
  opacity: 1;
  transition: none;
}
.site-card:focus-visible .site-name {
  color: var(--color-accent);
}
.site-card:active:not(:focus-visible) {
  transform: scale(0.985);
}
@media (hover: hover) and (pointer: fine) {
  .site-card:hover::before {
    opacity: 1;
  }
  .site-card:hover .site-mark {
    transform: scale(1.06);
  }
  .site-card:hover .site-name {
    color: var(--color-accent);
  }
  .site-card:active .site-mark {
    transform: none;
  }
}
@media (pointer: coarse) {
  .site-card {
    min-height: var(--touch-target);
  }
}
@media (prefers-reduced-motion: reduce) {
  .site-card,
  .site-mark {
    transform: none !important;
    transition: none;
  }
  .site-mark::after { transition: none; }
}
.detailed {
  gap: 10px;
  padding: 7px 6px;
}
.detailed .site-mark {
  flex-basis: 36px;
  height: 36px;
  font-size: 16px;
}
.detailed .site-mark.is-single {
  font-size: 20px;
}
.detailed .site-mark.is-long {
  font-size: 11px;
}
.detailed .site-copy {
  grid-template-columns: minmax(0, 1fr) minmax(0, 0.8fr);
  gap: 2px 7px;
}
.detailed .site-name {
  font-weight: 600;
}
.site-domain {
  min-width: 0;
  max-width: 100%;
  justify-self: end;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font:
    10px ui-monospace,
    monospace;
  color: var(--color-text-muted);
}
.detailed .site-description {
  grid-column: 1 / -1;
  white-space: normal;
  overflow: visible;
  overflow-wrap: anywhere;
  line-height: 1.6;
}
@container entrance (max-width: 700px) {
  .featured {
    flex-direction: column;
    gap: 4px;
    padding: 8px 2px;
    text-align: center;
  }
  .featured .site-mark {
    width: 24px;
  }
  .featured .site-copy {
    width: 100%;
  }
  .featured .site-description {
    display: none;
  }
  .detailed .site-copy {
    grid-template-columns: minmax(0, 1fr);
  }
  .detailed .site-name,
  .site-domain {
    white-space: normal;
    overflow-wrap: anywhere;
    justify-self: start;
  }
}
@media (max-width: 1024px), (pointer: coarse) {
  .site-card:not(.featured) .site-copy {
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
  }
  .site-name { font-size: 16px; }
  .site-description, .site-domain { font-size: 14px; }
  .site-name, .site-description, .site-domain {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .site-card:not(.featured) {
    padding-block: 8px;
  }
}
</style>
