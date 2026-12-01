<script setup lang="ts">
import { categoryGroups } from '@/config/app'
import type { CategoryGroup } from '@/types/domain'
import EmptyState from '@/components/EmptyState.vue'
import PageIntro from '@/components/PageIntro.vue'
import { editPermissionHint } from '@/stores/categoryNotices'
import { useCategoryStore } from '@/stores/categories'
import { useSessionStore } from '@/stores/session'
import CategoryView from './CategoryView.vue'
import AppIcon from '@/components/AppIcon.vue'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'

const categories = useCategoryStore()
const session = useSessionStore()
const keyword = ref('')
const group = ref<CategoryGroup>('criminal')
const selection = ref('')
const selected = computed(
  () => visible.value.find((item) => item.id === selection.value) ?? visible.value[0],
)

function filtered(nextGroup: CategoryGroup, nextKeyword: string) {
  const query = nextKeyword.trim().toLocaleLowerCase()
  return categories.items
    .filter((item) => (item.group ?? 'criminal') === nextGroup)
    .filter(
      (item) =>
        !query ||
        [item.name, item.summary, ...item.steps.map((step) => step.title ?? step.body)]
          .join('\n')
          .toLocaleLowerCase()
          .includes(query),
    )
}
const visible = computed(() => filtered(group.value, keyword.value))
const workbench = ref<InstanceType<typeof CategoryView> | null>(null)
const selector = ref<HTMLElement | null>(null)
const glide = ref<HTMLElement | null>(null)
const motionPreference = window.matchMedia?.('(prefers-reduced-motion: reduce)')
const reducedMotion = ref(motionPreference?.matches ?? false)
const animateFilter = ref(false)

function placeGlide(animate = false) {
  const highlight = glide.value
  if (!highlight) return
  const row = selected.value
    ? selector.value?.querySelector<HTMLElement>(
        '.case-select-row.selected:not(.case-filter-leave-active)',
      )
    : null
  const height = row?.offsetHeight ?? 0
  highlight.classList.toggle('sel-glide-slide', animate && height > 0)
  highlight.style.opacity = height ? '1' : '0'
  if (row && height) {
    highlight.style.setProperty('--gy', `${row.offsetTop}px`)
    highlight.style.setProperty('--gh', `${height}px`)
  }
}

watch(
  [glide, visible, () => selected.value?.id],
  ([highlight, rows, id], [previousHighlight, previousRows, previousId]) => {
    placeGlide(highlight === previousHighlight && rows === previousRows && id !== previousId)
  },
  { flush: 'post' },
)

watch(
  [glide, selector, visible],
  ([highlight, panel], _, onCleanup) => {
    if (!highlight || !panel || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => placeGlide())
    observer.observe(panel)
    panel
      .querySelectorAll('.panel-heading, .case-search, .case-select-row')
      .forEach((element) => observer.observe(element))
    onCleanup(() => observer.disconnect())
  },
  { flush: 'post' },
)

function updateMotionPreference(event: MediaQueryListEvent) {
  reducedMotion.value = event.matches
}
function onResize() {
  placeGlide()
}
onMounted(() => {
  motionPreference?.addEventListener?.('change', updateMotionPreference)
  window.addEventListener('resize', onResize)
})
onUnmounted(() => {
  motionPreference?.removeEventListener?.('change', updateMotionPreference)
  window.removeEventListener('resize', onResize)
})

function requestLeave(): Promise<boolean> {
  return workbench.value?.requestLeave() ?? Promise.resolve(true)
}
defineExpose({ requestLeave })

async function changeBrowser(
  nextSelection = selection.value,
  nextGroup = group.value,
  nextKeyword = keyword.value,
) {
  const choices = filtered(nextGroup, nextKeyword)
  const next = choices.find((item) => item.id === nextSelection) ?? choices[0]
  if (next?.id !== selected.value?.id && workbench.value && !(await workbench.value.requestLeave()))
    return false
  animateFilter.value = nextGroup === group.value && nextKeyword !== keyword.value
  selection.value = nextSelection
  group.value = nextGroup
  keyword.value = nextKeyword
  return true
}
async function search(event: Event) {
  const input = event.target as HTMLInputElement
  await changeBrowser(selection.value, group.value, input.value)
  input.value = keyword.value
}
async function selectCategory(id: string) {
  if (!(await changeBrowser(id))) return
  if (!window.matchMedia?.('(max-width: 767px)').matches) return
  await nextTick()
  if (selected.value?.id !== id) return
  workbench.value?.scrollToWorkbench(reducedMotion.value ? 'instant' : 'smooth')
}
async function choose(event: Event) {
  const select = event.target as HTMLSelectElement
  await selectCategory(select.value)
  select.value = selected.value?.id ?? ''
}
</script>

<template>
  <PageIntro
    class="categories-intro"
    title="案件範本"
    description="依分類選擇案件範本，查看固定範本步驟與各步驟使用的範本。"
  >
    <template v-if="!session.canEditCategory && categories.total > 0 && !selected" #description>
      <p class="mt-2 text-sm text-ink-muted">{{ editPermissionHint }}</p>
    </template>
    <RouterLink
      v-if="session.canEditCategory && categories.total > 0"
      to="/categories/new"
      class="btn-primary"
    >
      新增案件範本
    </RouterLink>
  </PageIntro>

  <div
    class="category-group-tabs group-tabs mb-5 inline-flex flex-wrap gap-1 rounded-control bg-tone-neutral/60 p-1"
    role="tablist"
    aria-label="案件分類"
  >
    <button
      v-for="(label, key) in categoryGroups"
      :key="key"
      role="tab"
      :aria-selected="group === key"
      class="focus-control rounded-control px-3 py-2 text-sm font-medium"
      :class="
        group === key ? 'bg-surface text-ink shadow-card' : 'text-ink-muted hover:bg-surface-muted'
      "
      @click="changeBrowser(selection, key)"
    >
      {{ label }}
    </button>
  </div>
  <p v-if="categories.error" class="mb-4 text-sm text-tone-danger-ink" role="alert">
    {{ categories.error }}
  </p>
  <p v-if="!categories.ready" class="text-sm text-ink-muted">正在讀取案件範本。</p>

  <EmptyState
    v-else-if="categories.total === 0"
    class="categories-empty"
    title="還沒有案件範本"
    :description="
      session.canEditCategory
        ? '建立案件範本後，就可以設定步驟並從範本庫選取 Word 範本。'
        : '你目前可以填寫並產出文件。'
    "
  >
    <RouterLink v-if="session.canEditCategory" to="/categories/new" class="btn-primary">
      新增案件範本
    </RouterLink>
    <p v-else class="text-sm text-stone-600">{{ editPermissionHint }}</p>
  </EmptyState>

  <template v-else>
    <div class="case-browser">
      <label v-if="visible.length" class="mobile-case-select"
        ><span class="sr-only">選擇案件範本</span
        ><select class="field w-full" :value="selected?.id" @change="choose">
          <option v-for="item in visible" :key="item.id" :value="item.id">
            {{ item.name }} · {{ item.steps.length }} 個範本步驟
          </option>
        </select></label
      >
      <aside
        ref="selector"
        class="data-panel case-selector"
        :class="{ 'has-glide': !reducedMotion }"
      >
        <span v-if="!reducedMotion" ref="glide" class="sel-glide" aria-hidden="true"></span>
        <div class="panel-heading"><h2>案件範本</h2></div>
        <div class="case-search p-3">
          <label for="category-search" class="sr-only">搜尋案件範本</label
          ><input
            id="category-search"
            :value="keyword"
            @input="search"
            type="search"
            placeholder="搜尋案件範本"
            class="field w-full"
          />
        </div>
        <p v-if="!visible.length" class="p-4 text-sm text-ink-muted">沒有符合的案件範本。</p>
        <TransitionGroup
          name="case-filter"
          :css="animateFilter && !reducedMotion"
          @after-leave="onResize"
        >
          <button
            v-for="item in visible"
            :key="item.id"
            type="button"
            class="case-select-row focus-control"
            :class="{ selected: selected?.id === item.id }"
            :aria-pressed="selected?.id === item.id"
            @click="selectCategory(item.id)"
          >
            <AppIcon name="folder" /><span
              ><strong>{{ item.name }}</strong
              ><small class="tabular-nums">{{ item.steps.length }} 個範本步驟</small></span
            ><span>›</span>
          </button>
        </TransitionGroup>
      </aside>
      <CategoryView
        ref="workbench"
        v-if="selected"
        :key="selected.id"
        :selected-id="selected.id"
        :animate-entry="!reducedMotion"
        embedded
      />
    </div>
  </template>
</template>

<style>
@media (prefers-reduced-motion: no-preference) {
  .categories-intro,
  .category-group-tabs,
  .case-selector,
  .case-filter-enter-active {
    animation: enter-up 280ms var(--ease-out-soft) backwards;
  }

  .category-group-tabs {
    animation-delay: 50ms;
  }

  .case-selector {
    position: relative;
    isolation: isolate;
    animation-delay: 90ms;
  }

  .case-selector .sel-glide {
    position: absolute;
    inset: 0 12px auto;
    height: var(--gh, 0px);
    border-radius: 10px;
    background: var(--color-accent-soft);
    box-shadow: inset 0 0 0 1px var(--color-accent);
    pointer-events: none;
    opacity: 0;
    transform: translateY(var(--gy, 0px));
  }

  .case-selector .sel-glide::before {
    position: absolute;
    inset: 10px auto 10px 0;
    width: 3px;
    border-radius: 3px;
    background: var(--color-accent);
    content: '';
  }

  .case-selector .sel-glide-slide {
    transition: transform 280ms var(--ease-out-soft);
  }

  .case-selector.has-glide .case-select-row {
    position: relative;
    background-color: transparent;
  }

  .case-selector.has-glide .case-select-row:not(.selected):hover {
    background-color: var(--color-surface-muted);
  }

  .case-selector.has-glide .case-select-row.selected {
    border-color: transparent;
    box-shadow: none;
  }

  .case-selector .case-select-row {
    transition:
      border-color 150ms,
      background-color 150ms,
      transform 90ms ease;
  }

  .case-select-row svg {
    transition: transform 220ms var(--ease-out-soft);
  }

  .case-select-row > span:last-child {
    opacity: 0.55;
    transition:
      transform 220ms var(--ease-out-soft),
      opacity var(--duration-fast) linear;
  }

  .case-select-row:is(:hover, :focus-visible) svg {
    transform: translateY(-1px) rotate(-4deg);
  }

  .case-select-row:is(:hover, :focus-visible, .selected) > span:last-child {
    transform: translateX(3px);
    opacity: 1;
  }

  .case-select-row:active {
    transform: scale(0.985);
  }

  /* Keep exiting rows in flow until the fade finishes. */
  .case-selector .case-filter-leave-active {
    pointer-events: none;
    transition:
      opacity var(--duration-fast) ease-in,
      transform var(--duration-fast) ease-in;
  }

  .case-selector .case-filter-leave-to {
    transform: translateY(-4px);
    opacity: 0;
  }

  .case-selector .case-filter-move {
    transition-property: none;
  }

  :is(.categories-intro, .categories-empty, .case-browser) :is(.btn-primary, .btn-secondary) {
    --case-color-duration: var(--tw-duration, var(--default-transition-duration));
    transition-property:
      color, background-color, border-color, outline-color, text-decoration-color, fill, stroke,
      --tw-gradient-from, --tw-gradient-via, --tw-gradient-to, transform;
    transition-duration:
      var(--case-color-duration), var(--case-color-duration), var(--case-color-duration),
      var(--case-color-duration), var(--case-color-duration), var(--case-color-duration),
      var(--case-color-duration), var(--case-color-duration), var(--case-color-duration),
      var(--case-color-duration), 90ms;
  }

  :is(.category-group-tabs, .case-browser .workbench-content) [role='tab'] {
    transition-property: transform;
    transition-duration: 90ms;
  }

  :is(.categories-intro, .categories-empty, .case-browser) .btn-primary:not(:disabled):hover {
    transform: translateY(-1px);
  }

  :is(.categories-intro, .categories-empty, .case-browser)
    :is(.btn-primary, .btn-secondary):not(:disabled):active,
  :is(.category-group-tabs, .case-browser .workbench-content) [role='tab']:active {
    transform: scale(0.97);
  }
}

@media (prefers-reduced-motion: reduce) {
  .case-selector :is(.sel-glide, .case-filter-leave-active) {
    display: none;
  }
}
</style>
