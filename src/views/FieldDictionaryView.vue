<script setup lang="ts">
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import PageIntro from '@/components/PageIntro.vue'
import { useFieldDictionaryStore, type DictionaryField } from '@/stores/fieldDictionary'
import { useTemplateStore } from '@/stores/templates'
import { displayTemplateName } from '@/utils/fileName'
import { differingChars } from '@/utils/nameDiff'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { tagNameError } from '../../shared/fieldDictionary'

const dictionary = useFieldDictionaryStore()
const templates = useTemplateStore()
const keyword = ref('')
const onlySimilar = ref(false)
const status = ref('')
const statusTone = ref<'ok' | 'warn'>('ok')
const copied = ref('')
const busy = ref(false)
const tagText = (name: string) => `{{${name}}}`

const similarNames = computed(() => new Set(dictionary.similar.flat()))
const visible = computed(() => {
  const query = keyword.value.trim()
  return dictionary.fields.filter(
    (field) =>
      (!onlySimilar.value || similarNames.value.has(field.name)) &&
      (!query ||
        field.name.includes(query) ||
        field.aliases.some((alias) => alias.includes(query))),
  )
})
const similarPairs = (name: string) =>
  dictionary.similar.filter((pair) => pair.includes(name)).map(([a, b]) => (a === name ? b : a))

onMounted(() => void dictionary.load())

// Visual layer only: nothing below changes data, copy, filters or flows.
const motionOk =
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: no-preference)').matches
const dialogDuration = { enter: 300, leave: 170 }

// Row entrance plays once, when the dictionary first becomes ready.
const intro = ref(false)
let introTimer: ReturnType<typeof setTimeout> | undefined
let introPlayed = false
watch(
  () => dictionary.ready,
  (ready) => {
    if (!ready || introPlayed) return
    introPlayed = true
    intro.value = true
    introTimer = setTimeout(() => (intro.value = false), 1800)
  },
  { immediate: true },
)
onBeforeUnmount(() => clearTimeout(introTimer))

// Pointer hover lines a row up with its aliases and similar rows (mouse only).
const hoverName = ref('')
const pairNames = computed(() => new Set(hoverName.value ? similarPairs(hoverName.value) : []))
function hoverRow(event: PointerEvent, name: string) {
  if (event.pointerType === 'mouse') hoverName.value = name
}
watch(visible, (rows) => {
  if (hoverName.value && !rows.some((field) => field.name === hoverName.value)) hoverName.value = ''
})
// Per-character spans only while a row is marked as similar, to underline the differing characters.
function nameChars(name: string) {
  if (!hoverName.value || !pairNames.value.has(name)) return null
  const flags = differingChars(name, hoverName.value)
  let k = 0
  return [...name].map((char, index) => {
    const diff = flags[index] ?? false
    return { char, diff, k: diff ? k++ : 0 }
  })
}

function say(text: string, tone: 'ok' | 'warn' = 'ok') {
  statusTone.value = tone
  status.value = text
}

async function copyTag(name: string) {
  const text = tagText(name)
  copied.value = ''
  try {
    await navigator.clipboard.writeText(text)
    copied.value = name
  } catch {
    const previousFocus = document.activeElement
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('aria-label', '複製標記')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.append(area)
    area.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    area.remove()
    if (previousFocus instanceof HTMLElement) previousFocus.focus()
    if (ok) copied.value = name
    else say(`無法自動複製，請手動輸入 ${text}。`, 'warn')
  }
}

// Merge: the chosen field becomes an alias of the row's field.
const mergeTarget = ref<DictionaryField | null>(null)
const mergeSource = ref('')
const mergeTouched = ref(false)
const mergeOptions = computed(() =>
  dictionary.fields
    .filter((field) => !field.reserved && field.name !== mergeTarget.value?.name)
    .map((field) => field.name),
)
function openMerge(field: DictionaryField) {
  mergeTarget.value = field
  mergeTouched.value = false
  mergeSource.value = similarPairs(field.name)[0] ?? ''
}
async function confirmMerge() {
  const target = mergeTarget.value
  if (!target || !mergeSource.value) {
    say('請選擇要併入的欄位。', 'warn')
    return
  }
  busy.value = true
  try {
    await dictionary.merge(mergeSource.value, target.name)
    say(`已把「${mergeSource.value}」併入「${target.name}」。`)
    mergeTarget.value = null
  } catch (cause) {
    say(cause instanceof Error ? cause.message : '無法合併欄位。', 'warn')
  } finally {
    busy.value = false
  }
}

const unmergeAlias = ref<{ alias: string; primary: string } | null>(null)
async function confirmUnmerge() {
  const target = unmergeAlias.value
  if (!target) return
  busy.value = true
  try {
    await dictionary.unmerge(target.alias)
    say(`已解除別名，「${target.alias}」恢復為獨立欄位。`)
    unmergeAlias.value = null
  } catch (cause) {
    say(cause instanceof Error ? cause.message : '無法解除別名。', 'warn')
  } finally {
    busy.value = false
  }
}

// Rename a tag inside the Word files; each template gets a new restorable version.
const renameField = ref<DictionaryField | null>(null)
const renameFrom = ref('')
const renameTo = ref('')
const renameIds = ref<string[]>([])
const renameError = ref('')
const renameTags = computed(() => [
  ...new Set((renameField.value?.templates ?? []).map((item) => item.tag)),
])
const renameTemplates = computed(() =>
  (renameField.value?.templates ?? []).filter((item) => item.tag === renameFrom.value),
)
function selectRenameFrom(tag: string) {
  renameFrom.value = tag
  renameIds.value = renameTemplates.value.map((item) => item.id)
}
function openRename(field: DictionaryField) {
  renameField.value = field
  renameTo.value = ''
  renameError.value = ''
  selectRenameFrom(renameTags.value[0] ?? field.name)
}
async function confirmRename() {
  const to = renameTo.value.trim()
  renameError.value = tagNameError(to) ?? ''
  if (!renameError.value && to === renameFrom.value) renameError.value = '新名稱與原標記相同。'
  if (!renameError.value && renameIds.value.length === 0) renameError.value = '請至少勾選一份範本。'
  if (renameError.value) return
  busy.value = true
  try {
    const result = await dictionary.renameTag(renameFrom.value, to, renameIds.value)
    await templates.reloadFiles()
    say(
      `已在 ${renameIds.value.length} 份範本把 {{${renameFrom.value}}} 改成 {{${to}}}，並存成新版本，可在範本庫的「版本紀錄」還原。${result.merged ? '新名稱已存在，已視同合併。' : ''}`,
    )
    renameField.value = null
  } catch (cause) {
    renameError.value = cause instanceof Error ? cause.message : '無法在範本中改名。'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="field-dictionary-page relative">
    <div class="fd-haze" aria-hidden="true"></div>
    <PageIntro
      class="fd-sec"
      style="--s: 0"
      title="欄位字典"
      description="所有 Word 範本用到的 {{標記}}。可複製正確寫法貼回 Word、把寫法不同的同一欄位合併，或直接在範本裡改名。"
    />

    <p
      v-if="status"
      class="mb-4 rounded-control px-3 py-2 text-sm leading-6"
      :class="statusTone === 'ok' ? 'bg-emerald-50 text-emerald-950' : 'bg-amber-50 text-amber-950'"
      role="status"
    >
      {{ status }}
    </p>
    <p v-if="dictionary.error" class="mb-4 text-sm text-tone-danger-ink" role="alert">
      {{ dictionary.error }}
    </p>

    <div class="fd-sec mb-4 flex flex-wrap items-center gap-3" style="--s: 1">
      <label for="field-search" class="sr-only">搜尋欄位名稱或別名</label>
      <span class="fd-ring-wrap">
        <input
          id="field-search"
          v-model="keyword"
          type="search"
          class="field max-w-72"
          placeholder="搜尋欄位名稱或別名"
        />
        <span class="fd-halo" aria-hidden="true"></span>
      </span>
      <label class="flex items-center gap-2 text-sm text-stone-800">
        <input v-model="onlySimilar" type="checkbox" />
        <span
          >只看可能重複（<span class="fd-count" :class="{ 'fd-tick': intro }">{{
            similarNames.size
          }}</span
          >）</span
        >
      </label>
    </div>
    <p class="sr-only" aria-live="polite">{{ copied ? `已複製 ${tagText(copied)}` : '' }}</p>

    <p v-if="!dictionary.ready && !dictionary.error" class="text-sm text-ink-muted">
      正在讀取欄位字典。
    </p>
    <p v-else-if="dictionary.ready && visible.length === 0" class="fd-empty text-sm text-ink-muted">
      沒有符合的欄位。
    </p>
    <div
      v-else-if="dictionary.ready"
      class="fd-sec overflow-x-auto rounded-card border border-edge bg-surface shadow-card"
      style="--s: 2"
    >
      <table class="block w-full border-collapse text-left text-sm md:table">
        <thead class="hidden md:table-header-group">
          <tr class="border-b border-edge bg-surface-muted text-xs text-ink-muted">
            <th scope="col" class="px-4 py-3">欄位名稱</th>
            <th scope="col" class="px-4 py-3">別名</th>
            <th scope="col" class="px-4 py-3">使用位置</th>
            <th scope="col" class="px-4 py-3">操作</th>
          </tr>
        </thead>
        <TransitionGroup
          tag="tbody"
          name="fd-row"
          :css="motionOk"
          class="block divide-y divide-edge md:table-row-group"
          :class="{ 'fd-intro': intro }"
        >
          <tr
            v-for="(field, index) in visible"
            :key="field.name"
            class="fd-row block py-2 align-top md:table-row md:py-0"
            :class="{ 'is-align': hoverName === field.name, 'is-pair': pairNames.has(field.name) }"
            :style="{ '--i': Math.min(index, 12) }"
            @pointerenter="hoverRow($event, field.name)"
            @pointerleave="hoverName = ''"
          >
            <td
              class="block px-4 py-2 font-semibold text-ink [overflow-wrap:anywhere] md:table-cell md:py-4"
            >
              <span class="fd-name font-mono"
                ><template v-if="nameChars(field.name)"
                  ><span
                    v-for="item in nameChars(field.name)"
                    :key="item.k + item.char"
                    class="fd-ch"
                    :class="{ 'is-diff': item.diff }"
                    :style="{ '--k': item.k }"
                    >{{ item.char }}</span
                  ></template
                ><template v-else>{{ field.name }}</template></span
              >
              <p
                v-if="similarPairs(field.name).length"
                class="fd-similar mt-1 text-xs font-normal text-ink-muted"
              >
                可能重複：{{ similarPairs(field.name).join('、') }}
              </p>
            </td>
            <td class="block px-4 py-1 text-xs leading-6 md:table-cell md:py-4">
              <span class="text-ink-muted md:hidden">別名：</span>
              <span v-if="field.aliases.length === 0" class="text-ink-muted">無</span>
              <span
                v-for="(alias, aliasIndex) in field.aliases"
                :key="alias"
                class="mr-2 inline-flex items-center gap-1"
                :style="{ '--j': aliasIndex }"
              >
                <span
                  class="fd-chip rounded border border-edge bg-surface-muted px-1.5 font-mono"
                  >{{ alias }}</span
                >
                <button
                  type="button"
                  class="focus-control text-accent-ink hover:underline"
                  :aria-label="`解除別名 ${alias}`"
                  @click="unmergeAlias = { alias, primary: field.name }"
                >
                  解除別名
                </button>
              </span>
            </td>
            <td
              class="block px-4 py-1 text-xs leading-5 text-ink-muted [overflow-wrap:anywhere] md:table-cell md:max-w-80 md:py-4"
            >
              <span class="md:hidden">使用位置：</span>
              <ul v-if="field.locations.length" class="space-y-1" role="list">
                <li v-for="location in field.locations" :key="location">{{ location }}</li>
              </ul>
              <span v-else-if="field.templates.length"
                >範本：{{
                  [
                    ...new Set(field.templates.map((item) => displayTemplateName(item.fileName))),
                  ].join('、')
                }}（尚未用在步驟）</span
              >
              <span v-else>沒有範本使用</span>
            </td>
            <td class="block px-4 py-2 md:table-cell md:py-4">
              <div class="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  class="btn-secondary px-2.5 py-1.5 text-xs"
                  :aria-label="`複製標記 ${tagText(field.name)}`"
                  @click="copyTag(field.name)"
                >
                  <span
                    :key="copied === field.name ? 'copied' : 'idle'"
                    :class="{ 'fd-swap': copied === field.name }"
                    >{{ copied === field.name ? '已複製' : '複製標記' }}</span
                  >
                </button>
                <template v-if="!field.reserved">
                  <button
                    type="button"
                    class="btn-secondary px-2.5 py-1.5 text-xs"
                    :aria-label="`合併其他欄位到 ${field.name}`"
                    @click="openMerge(field)"
                  >
                    合併…
                  </button>
                  <button
                    v-if="field.templates.length"
                    type="button"
                    class="btn-secondary px-2.5 py-1.5 text-xs"
                    :aria-label="`在範本中改名 ${field.name}`"
                    @click="openRename(field)"
                  >
                    在範本中改名…
                  </button>
                </template>
              </div>
            </td>
          </tr>
        </TransitionGroup>
      </table>
    </div>

    <Transition name="fd-dlg" :css="motionOk" :duration="dialogDuration">
      <ConfirmDialog
        v-if="mergeTarget"
        :title="`合併到「${mergeTarget.name}」`"
        confirm-label="合併"
        :busy="busy"
        @confirm="confirmMerge"
        @cancel="mergeTarget = null"
      >
        <label for="merge-source" class="block text-stone-800">選擇要併入的欄位</label>
        <select
          id="merge-source"
          v-model="mergeSource"
          class="field mt-1 w-full"
          @change="mergeTouched = true"
          data-dialog-initial-focus
        >
          <option value="" disabled>請選擇</option>
          <option v-for="name in mergeOptions" :key="name" :value="name">{{ name }}</option>
        </select>
        <p class="mt-2">
          合併後「<span :key="mergeSource" class="fd-em" :class="{ 'fd-em-swap': mergeTouched }">{{
            mergeSource || '所選欄位'
          }}</span
          >」成為別名，填寫畫面只剩「<span class="fd-em">{{ mergeTarget.name }}</span
          >」一格，範本不用重新上傳。若正在填寫的案件兩格的值不同，填寫畫面會列出讓你選擇保留哪個值，選好之前不會產出文件。
        </p>
      </ConfirmDialog>
    </Transition>

    <Transition name="fd-dlg" :css="motionOk" :duration="dialogDuration">
      <ConfirmDialog
        v-if="unmergeAlias"
        title="解除別名"
        confirm-label="解除別名"
        :busy="busy"
        @confirm="confirmUnmerge"
        @cancel="unmergeAlias = null"
      >
        解除後「{{ unmergeAlias.alias }}」恢復為獨立欄位，和「{{
          unmergeAlias.primary
        }}」分開填寫。正在填寫的案件會把目前的值複製一份給兩格，不會遺失。
      </ConfirmDialog>
    </Transition>

    <Transition name="fd-dlg" :css="motionOk" :duration="dialogDuration">
      <ConfirmDialog
        v-if="renameField"
        title="在範本中改名"
        confirm-label="改名並存新版本"
        :busy="busy"
        @confirm="confirmRename"
        @cancel="renameField = null"
      >
        <label for="rename-from" class="block text-stone-800">原標記</label>
        <select
          id="rename-from"
          class="field mt-1 w-full"
          :value="renameFrom"
          @change="selectRenameFrom(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="tag in renameTags" :key="tag" :value="tag">{{ tagText(tag) }}</option>
        </select>
        <label for="rename-to" class="mt-3 block text-stone-800">新名稱</label>
        <input
          id="rename-to"
          v-model="renameTo"
          class="field mt-1 w-full"
          list="rename-suggestions"
          maxlength="30"
          autocomplete="off"
          data-dialog-initial-focus
          :aria-invalid="renameError ? 'true' : undefined"
          aria-describedby="rename-error"
        />
        <datalist id="rename-suggestions">
          <option
            v-for="field in dictionary.fields.filter((item) => !item.reserved)"
            :key="field.name"
            :value="field.name"
          />
        </datalist>
        <fieldset class="mt-3">
          <legend class="text-stone-800">套用的範本</legend>
          <label
            v-for="item in renameTemplates"
            :key="item.id"
            class="mt-1 flex items-start gap-2 text-stone-800"
          >
            <input v-model="renameIds" type="checkbox" :value="item.id" />
            <span class="[overflow-wrap:anywhere]">{{ displayTemplateName(item.fileName) }}</span>
          </label>
        </fieldset>
        <p class="mt-2 text-xs text-ink-muted">
          系統只改 Word
          裡的這個標記，其餘內容和格式不變；每份範本存成新版本，舊版本可還原。新名稱若已存在，視同合併。
        </p>
        <p id="rename-error" class="mt-2 text-sm text-tone-danger-ink" role="alert">
          {{ renameError }}
        </p>
      </ConfirmDialog>
    </Transition>
  </div>
</template>

<style>
/* 欄位字典視覺層：只動 transform／opacity，prefers-reduced-motion: reduce 時全部關閉。 */
.field-dictionary-page {
  --fd-ease: var(--ease-out-soft, cubic-bezier(0.2, 0.8, 0.2, 1));
}
.field-dictionary-page > :not(.fd-haze, .fixed) {
  position: relative;
}
.fd-haze {
  position: absolute;
  inset: -40px 0 auto 0;
  height: 520px;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
}
.fd-haze::before,
.fd-haze::after {
  content: '';
  position: absolute;
  border-radius: 50%;
  filter: blur(40px);
  opacity: 0.55;
}
.fd-haze::before {
  width: 560px;
  height: 300px;
  left: 4%;
  top: 0;
  background: radial-gradient(
    closest-side,
    color-mix(in srgb, var(--color-ink-strong) 7%, transparent),
    transparent
  );
}
.fd-haze::after {
  width: 460px;
  height: 260px;
  right: 6%;
  top: 90px;
  background: radial-gradient(
    closest-side,
    color-mix(in srgb, var(--color-edge-strong) 10%, transparent),
    transparent
  );
}

/* 列淡底與左側細標放在儲存格偽元素；tr 偽元素會變成匿名儲存格而擠亂欄位。 */
.field-dictionary-page tbody td {
  position: relative;
  z-index: 0;
}
.field-dictionary-page tbody td::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0;
  background: color-mix(in srgb, var(--color-surface-muted) 72%, transparent);
}
.field-dictionary-page tbody td:first-child::before {
  content: '';
  position: absolute;
  left: 0;
  top: 10px;
  bottom: 10px;
  width: 2px;
  border-radius: 2px;
  background: var(--color-ink-strong);
  pointer-events: none;
  opacity: 0;
  transform: scaleY(0.2);
}
.fd-name {
  position: relative;
  display: inline-block;
}
.fd-name::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -3px;
  height: 1.5px;
  border-radius: 2px;
  background: var(--color-ink-strong);
  transform: scaleX(0);
  transform-origin: 0 50%;
  opacity: 0;
}
.fd-ch {
  position: relative;
  display: inline-block;
  white-space: pre;
}
.fd-ch::after {
  content: '';
  position: absolute;
  left: 8%;
  right: 8%;
  bottom: -1px;
  height: 4px;
  border-radius: 2px;
  background: var(--color-edge-strong);
  opacity: 0;
  transform: scaleX(0.4);
}
.fd-chip {
  position: relative;
}
.fd-chip::after {
  content: '';
  position: absolute;
  inset: -2px;
  border-radius: 6px;
  border: 1.5px solid var(--color-ink-strong);
  opacity: 0;
  transform: scale(1.06);
  pointer-events: none;
}
.fd-count {
  display: inline-block;
}
.fd-swap {
  display: inline-block;
}
.field-dictionary-page button {
  position: relative;
}
.field-dictionary-page button::before {
  content: '';
  position: absolute;
  inset: -5px;
  border-radius: 9px;
  border: 3px solid color-mix(in srgb, var(--color-focus) 22%, transparent);
  pointer-events: none;
  opacity: 0;
}
.fd-ring-wrap {
  position: relative;
  display: flex;
}
.fd-halo {
  position: absolute;
  inset: -4px;
  border-radius: 9px;
  border: 3px solid color-mix(in srgb, var(--color-focus) 22%, transparent);
  pointer-events: none;
  opacity: 0;
}
.fd-em {
  position: relative;
  display: inline-block;
}
.fd-em::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 1px;
  height: 6px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--color-ink-strong) 10%, transparent);
  pointer-events: none;
}

/* 靜態狀態（reduce 時直接顯示，不含動態） */
.field-dictionary-page tbody tr.is-align > td::after {
  opacity: 1;
}
.field-dictionary-page tbody tr.is-pair > td::after {
  opacity: 0.6;
}
.field-dictionary-page tbody tr.is-align > td:first-child::before,
.field-dictionary-page tbody tr.is-pair > td:first-child::before {
  opacity: 1;
  transform: scaleY(1);
}
.field-dictionary-page tbody tr.is-pair > td:first-child::before {
  opacity: 0.4;
}
.field-dictionary-page tr.is-align .fd-name::after {
  opacity: 1;
  transform: scaleX(1);
}
.field-dictionary-page tr.is-align .fd-chip::after {
  opacity: 1;
  transform: scale(1);
}
.fd-ch.is-diff::after {
  opacity: 1;
  transform: scaleX(1);
}
.field-dictionary-page button:focus-visible::before,
.fd-ring-wrap:has(> input:focus-visible) > .fd-halo {
  opacity: 1;
}

@media (prefers-reduced-motion: no-preference) {
  .fd-haze::before {
    animation: fd-drift-a 22s ease-in-out infinite alternate;
  }
  .fd-haze::after {
    animation: fd-drift-b 26s ease-in-out infinite alternate;
  }
  .field-dictionary-page > .fd-sec {
    animation: fd-up 320ms var(--fd-ease) calc(var(--s) * 60ms) backwards;
  }
  .fd-empty {
    animation: fd-up 240ms var(--fd-ease) backwards;
  }
  .fd-intro > .fd-row {
    animation: fd-up 300ms var(--fd-ease) calc(var(--i) * 35ms + 160ms) backwards;
  }
  .fd-intro .fd-chip {
    animation: fd-pop 280ms var(--fd-ease) calc(var(--i) * 35ms + 300ms + var(--j) * 70ms) backwards;
  }
  .fd-intro .fd-similar {
    animation: fd-fade 420ms ease calc(var(--i) * 35ms + 380ms) backwards;
  }
  .fd-tick {
    animation: fd-tick 420ms var(--fd-ease) 520ms backwards;
  }
  .field-dictionary-page tbody td::after {
    transition: opacity 200ms var(--fd-ease);
  }
  .field-dictionary-page tbody td:first-child::before {
    transition:
      opacity 200ms var(--fd-ease),
      transform 240ms var(--fd-ease);
  }
  .fd-name::after {
    transition:
      transform 260ms var(--fd-ease),
      opacity 160ms ease;
  }
  .fd-chip::after {
    transition:
      transform 220ms var(--fd-ease),
      opacity 180ms ease;
  }
  .fd-ch.is-diff::after {
    animation: fd-diff 260ms var(--fd-ease) calc(var(--k, 0) * 40ms) backwards;
  }
  .fd-row-enter-active {
    animation: fd-up 260ms var(--fd-ease) calc(var(--i) * 30ms) backwards;
  }
  .fd-row-leave-active {
    transition:
      opacity 140ms ease,
      transform 140ms ease;
  }
  .fd-row-leave-to {
    opacity: 0;
    transform: translateY(-4px);
  }
  .fd-swap {
    animation: fd-tick 260ms var(--fd-ease);
  }
  .field-dictionary-page .btn-secondary {
    transition-property: color, background-color, border-color, transform;
    transition-duration: 150ms, 150ms, 150ms, 140ms;
    transition-timing-function: ease, ease, ease, var(--fd-ease);
  }
  .field-dictionary-page .btn-secondary:active:not(:disabled) {
    transform: scale(0.97);
  }
  .field-dictionary-page button:focus-visible::before {
    animation: fd-ring 260ms var(--fd-ease) backwards;
  }
  .fd-halo {
    transition: opacity 220ms ease;
  }
  .fd-dlg-enter-active {
    animation: fd-fade 200ms ease backwards;
  }
  .fd-dlg-enter-active > [role='dialog'] {
    animation: fd-dlg-in 260ms var(--fd-ease) backwards;
  }
  .fd-dlg-enter-active .fd-em::after {
    animation: fd-fade 360ms ease 220ms backwards;
  }
  .fd-em.fd-em-swap {
    animation: fd-tick 260ms var(--fd-ease);
  }
  .fd-dlg-leave-active {
    pointer-events: none;
    transition: opacity 160ms ease;
  }
  .fd-dlg-leave-active > [role='dialog'] {
    transition: transform 160ms ease;
  }
  .fd-dlg-leave-to {
    opacity: 0;
  }
  .fd-dlg-leave-to > [role='dialog'] {
    transform: translateY(4px) scale(0.985);
  }
}

@keyframes fd-up {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
}
@keyframes fd-fade {
  from {
    opacity: 0;
  }
}
@keyframes fd-pop {
  from {
    opacity: 0;
    transform: translateY(3px) scale(0.94);
  }
}
@keyframes fd-tick {
  from {
    opacity: 0;
    transform: translateY(60%);
  }
}
@keyframes fd-diff {
  from {
    opacity: 0;
    transform: scaleX(0.4);
  }
}
@keyframes fd-ring {
  from {
    opacity: 0;
    transform: scale(1.06);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}
@keyframes fd-dlg-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.985);
  }
}
@keyframes fd-drift-a {
  to {
    transform: translate3d(60px, 24px, 0);
  }
}
@keyframes fd-drift-b {
  to {
    transform: translate3d(-50px, 30px, 0);
  }
}
</style>
