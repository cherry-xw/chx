<script setup lang="ts">
import { Back, CopyDocument, DocumentCopy } from '@element-plus/icons-vue'
import { ref } from 'vue'

const props = defineProps<{ source: string; display?: HTMLElement; editable?: boolean }>()
const emit = defineEmits<{ edit: [] }>()
const status = ref('')

async function copy(rendered: boolean) {
  status.value = ''
  try {
    if (rendered && props.display) {
      const text = props.display.innerText
      const formatted = props.display.cloneNode(true) as HTMLElement
      formatted.querySelectorAll('[data-copy-code]').forEach((button) => button.remove())
      if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function') {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': new Blob([text], { type: 'text/plain' }),
            'text/html': new Blob([formatted.innerHTML], { type: 'text/html' })
          })
        ])
      } else {
        await navigator.clipboard.writeText(text)
      }
    } else {
      await navigator.clipboard.writeText(props.source)
    }
    status.value = '已复制'
  } catch {
    status.value = '复制失败，请手动选择文本'
  }
}
</script>

<template>
  <div class="message-copy">
    <span role="status">{{ status }}</span>
    <button v-if="source" type="button" aria-label="复制原文" title="复制原文" @click="copy(false)">
      <DocumentCopy aria-hidden="true" />
    </button>
    <button v-if="source" type="button" aria-label="复制显示" title="复制显示" @click="copy(true)">
      <CopyDocument aria-hidden="true" />
    </button>
    <button
      v-if="editable"
      type="button"
      aria-label="撤回并编辑"
      title="撤回并编辑"
      @click="emit('edit')"
    >
      <Back aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.message-copy {
  position: absolute;
  inset: 3px 5px auto auto;
  display: flex;
  align-items: center;
  gap: 2px;
  color: var(--color-text-secondary);
  font-size: 0.75rem;
}
.message-copy [role='status'] {
  position: absolute;
  inset-inline-end: 0;
  inset-block-end: 100%;
  white-space: nowrap;
  background: var(--color-surface);
}
button {
  display: grid;
  width: 26px;
  height: 26px;
  place-items: center;
  border-radius: 4px;
  cursor: pointer;
}
button:hover {
  background: var(--color-accent-soft);
}
button:focus-visible {
  outline: 2px solid var(--color-accent);
}
svg {
  width: 15px;
  height: 15px;
}
</style>
