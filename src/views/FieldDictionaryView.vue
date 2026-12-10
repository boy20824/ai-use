<script setup lang="ts">
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import PageIntro from '@/components/PageIntro.vue'
import { useFieldDictionaryStore, type DictionaryField } from '@/stores/fieldDictionary'
import { useTemplateStore } from '@/stores/templates'
import { displayTemplateName } from '@/utils/fileName'
import { computed, onMounted, ref } from 'vue'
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
const mergeOptions = computed(() =>
  dictionary.fields
    .filter((field) => !field.reserved && field.name !== mergeTarget.value?.name)
    .map((field) => field.name),
)
function openMerge(field: DictionaryField) {
  mergeTarget.value = field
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
  <div class="field-dictionary-page">
    <PageIntro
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

    <div class="mb-4 flex flex-wrap items-center gap-3">
      <label for="field-search" class="sr-only">搜尋欄位名稱或別名</label>
      <input
        id="field-search"
        v-model="keyword"
        type="search"
        class="field max-w-72"
        placeholder="搜尋欄位名稱或別名"
      />
      <label class="flex items-center gap-2 text-sm text-stone-800">
        <input v-model="onlySimilar" type="checkbox" />
        只看可能重複（{{ similarNames.size }}）
      </label>
    </div>
    <p class="sr-only" aria-live="polite">{{ copied ? `已複製 ${tagText(copied)}` : '' }}</p>

    <p v-if="!dictionary.ready && !dictionary.error" class="text-sm text-ink-muted">
      正在讀取欄位字典。
    </p>
    <p v-else-if="dictionary.ready && visible.length === 0" class="text-sm text-ink-muted">
      沒有符合的欄位。
    </p>
    <div
      v-else-if="dictionary.ready"
      class="overflow-x-auto rounded-card border border-edge bg-surface shadow-card"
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
        <tbody class="block divide-y divide-edge md:table-row-group">
          <tr
            v-for="field in visible"
            :key="field.name"
            class="block py-2 align-top md:table-row md:py-0"
          >
            <td
              class="block px-4 py-2 font-semibold text-ink [overflow-wrap:anywhere] md:table-cell md:py-4"
            >
              <span class="font-mono">{{ field.name }}</span>
              <p
                v-if="similarPairs(field.name).length"
                class="mt-1 text-xs font-normal text-ink-muted"
              >
                可能重複：{{ similarPairs(field.name).join('、') }}
              </p>
            </td>
            <td class="block px-4 py-1 text-xs leading-6 md:table-cell md:py-4">
              <span class="text-ink-muted md:hidden">別名：</span>
              <span v-if="field.aliases.length === 0" class="text-ink-muted">無</span>
              <span
                v-for="alias in field.aliases"
                :key="alias"
                class="mr-2 inline-flex items-center gap-1"
              >
                <span class="rounded border border-edge bg-surface-muted px-1.5 font-mono">{{
                  alias
                }}</span>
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
                  {{ copied === field.name ? '已複製' : '複製標記' }}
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
        </tbody>
      </table>
    </div>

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
        data-dialog-initial-focus
      >
        <option value="" disabled>請選擇</option>
        <option v-for="name in mergeOptions" :key="name" :value="name">{{ name }}</option>
      </select>
      <p class="mt-2">
        合併後「{{ mergeSource || '所選欄位' }}」成為別名，填寫畫面只剩「{{
          mergeTarget.name
        }}」一格，範本不用重新上傳。若正在填寫的案件兩格的值不同，填寫畫面會列出讓你選擇保留哪個值，選好之前不會產出文件。
      </p>
    </ConfirmDialog>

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
  </div>
</template>
