<script setup lang="ts">
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { useFieldDictionaryStore } from '@/stores/fieldDictionary'
import { displayTemplateName } from '@/utils/fileName'
import { onMounted, onUnmounted, ref, watch } from 'vue'

const dictionary = useFieldDictionaryStore()
// '' keeps the tag as a new field (the default); otherwise the chosen primary name.
const choices = ref<Record<string, string>>({})
const tagText = (name: string) => `{{${name}}}`

watch(
  () => dictionary.question,
  (question) => {
    choices.value = Object.fromEntries((question?.matches ?? []).map((match) => [match.tag, '']))
  },
  { immediate: true },
)

function confirm() {
  const question = dictionary.question
  if (!question) return
  question.resolve(
    Object.entries(choices.value)
      .filter(([, primary]) => primary !== '')
      .map(([alias, primary]) => ({ alias, primary })),
  )
}

function cancel() {
  dictionary.question?.resolve(null)
}

onMounted(() => {
  dictionary.dialogHosts++
})
onUnmounted(() => {
  dictionary.dialogHosts--
  dictionary.question?.resolve(null)
})
</script>

<template>
  <ConfirmDialog
    v-if="dictionary.question"
    title="可能重複的欄位"
    confirm-label="確認上傳"
    @confirm="confirm"
    @cancel="cancel"
  >
    <p>
      「{{
        displayTemplateName(dictionary.question.fileName)
      }}」裡有標記和欄位字典很像。預設保留為新欄位；選合併後，填寫畫面只會有一格，產出時兩個標記都填同一個值。
    </p>
    <div class="field-merge-list mt-3 max-h-[50vh] space-y-3 overflow-y-auto pr-1">
      <fieldset
        v-for="match in dictionary.question.matches"
        :key="match.tag"
        class="rounded-control border border-edge p-3"
      >
        <legend class="px-1 font-mono text-sm text-ink-strong">{{ tagText(match.tag) }}</legend>
        <label class="flex items-start gap-2 py-1 text-stone-800">
          <input
            v-model="choices[match.tag]"
            type="radio"
            :name="`merge-${match.tag}`"
            value=""
            data-dialog-initial-focus
          />
          <span>保留為新欄位</span>
        </label>
        <label
          v-for="candidate in match.candidates"
          :key="candidate.name"
          class="flex items-start gap-2 py-1 text-stone-800"
        >
          <input
            v-model="choices[match.tag]"
            type="radio"
            :name="`merge-${match.tag}`"
            :value="candidate.name"
          />
          <span
            >合併為 {{ candidate.name }}
            <span class="text-xs text-ink-muted"
              >（已用在 {{ candidate.stepCount }} 個步驟）</span
            ></span
          >
        </label>
      </fieldset>
    </div>
  </ConfirmDialog>
</template>
