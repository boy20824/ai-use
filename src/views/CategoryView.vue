<script setup lang="ts">
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { fieldMappingIssues } from '@/workbench/fieldMapping'
import StepFields from '@/components/StepFields.vue'
import StepDateField from '@/components/StepDateField.vue'
import ReferenceDocuments from '@/components/ReferenceDocuments.vue'
import TemplatePicker from '@/components/TemplatePicker.vue'
import WorkbenchStepFields from '@/components/WorkbenchStepFields.vue'
import PhotoBlockFields from '@/components/PhotoBlockFields.vue'
import { readPhotoBlock } from '../../server/src/docxXml'
import {
  renderTemplatePhotos,
  type PhotoDraft,
  type PhotoDrafts,
} from '../../shared/photoBlockRender'
import { defaultRocDateSlash, parseRocDate } from '@/utils/rocDate'
import AppIcon from '@/components/AppIcon.vue'
import { parallelSteps } from '@/workbench/parallel'
import { fieldOwnership } from '@/workbench/fieldOwnership'
import {
  contextKey,
  generationContexts,
  sharedFieldNames,
  localFieldNames,
  scopeKey,
  missingContextFields,
  filledContext,
  type GenerationContext,
} from '@/workbench/stepFields'
import EmptyState from '@/components/EmptyState.vue'
import { createdCategoryNotice, editPermissionHint } from '@/stores/categoryNotices'
import PageIntro from '@/components/PageIntro.vue'
import PlaceholderGuide from '@/components/PlaceholderGuide.vue'
import RocDateField from '@/components/RocDateField.vue'
import { appName, categoryGroups } from '@/config/app'
import { renderDocx, templateMimeType, zipGeneratedFiles } from '@/services/docxTemplates'
import { useCategoryStore } from '@/stores/categories'
import { useSessionStore } from '@/stores/session'
import { useTemplateStore } from '@/stores/templates'
import { useFieldDictionaryStore } from '@/stores/fieldDictionary'
import {
  canonicalTags,
  expandAliasValues,
  reconcileAliasValues,
  resolveAliasConflict,
  splitAliasValues,
  type AliasConflict,
} from '../../shared/fieldDictionary'
import type { CategoryStep } from '@/types/domain'
import { downloadBlob, downloadBytes } from '@/utils/download'
import { displayFileName, displayTemplateName } from '@/utils/fileName'
import { composeSteps } from '@/workbench/compose'
import { applyFieldDefaults } from '@/config/fieldDefaults'
import { initialDraftValues } from '@/workbench/draft'
import {
  checkedTemplates,
  dedupedIds,
  inputFields,
  missingOverviewFields,
  blocksGeneration,
} from '@/workbench/overview'
import { prefersReducedMotion } from '@/composables/usePointerMotion'
import { useStepReveal } from '@/composables/useStepReveal'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  RouterLink,
  useRoute,
  useRouter,
} from 'vue-router'

const props = defineProps<{ selectedId?: string; embedded?: boolean; animateEntry?: boolean }>()

const route = useRoute()
const router = useRouter()
const categories = useCategoryStore()
const templates = useTemplateStore()
const session = useSessionStore()
const dictionary = useFieldDictionaryStore()
const workbench = ref<HTMLElement | null>(null)
const values = ref<Record<string, string>>(initialDraftValues())
const emptyValues = ref({ ...values.value })
const stepDateOverrides = ref<Record<string, string>>({})
const defaultedFields = new Set<string>()
const draftGeneration = ref(0)
const photoDrafts = ref<PhotoDrafts>({})
const photoCells = ref<Record<string, number>>({})
const photoFieldsByTemplate = ref<Record<string, string[]>>({})
const photoProcessing = ref(new Set<symbol>())
function setPhotoProcessing(id: symbol, active: boolean) {
  if (active) photoProcessing.value.add(id)
  else photoProcessing.value.delete(id)
}
let photoMetadataLoading: Promise<void> = Promise.resolve()
let photoRevision = 0
function setPhotoDraft(id: string, draft: PhotoDraft) {
  photoDrafts.value = { ...photoDrafts.value, [id]: draft }
}
const busy = ref(false)
const message = ref('')
const messageTone = ref<'ok' | 'warn'>('ok')
const messageStepId = ref('')
const confirmDelete = ref(false)
const deleting = ref(false)
const tab = ref<'steps' | 'overview'>('steps')
const tabChanged = ref(false)
watch(tab, () => {
  tabChanged.value = true
})
const temporaryIds = ref<string[]>([])
const unchecked = ref<Record<string, boolean>>({})
const pickerOpen = ref(false)
const pickerQuery = ref('')
const overviewMessage = ref('')
const overviewTone = ref<'ok' | 'warn'>('ok')
const completedSteps = ref<string[]>([])
let draftVersion = 0

const categoryId = computed(() => {
  if (props.selectedId) return props.selectedId
  const raw = route.params.id
  return (Array.isArray(raw) ? raw[0] : raw) ?? ''
})
const category = computed(() => categories.byId(categoryId.value))
const selectedVariants = ref<string[]>([])
const visibleSteps = computed(() =>
  category.value ? composeSteps(category.value, selectedVariants.value) : [],
)
const parallelWork = computed(() => parallelSteps(visibleSteps.value))
const reveal = useStepReveal(workbench, () => !props.embedded)
watch([visibleSteps, tab], () => void nextTick(reveal.observe))
// Visual only: the label of a step that was just ticked flashes once.
const flashedStepId = ref('')
let flashTimer = 0
function flashDone(stepId: string, event: Event) {
  window.clearTimeout(flashTimer)
  flashedStepId.value = ''
  if (!(event.target as HTMLInputElement).checked || prefersReducedMotion()) return
  flashedStepId.value = stepId
  flashTimer = window.setTimeout(() => (flashedStepId.value = ''), 760)
}
const handledSteps = ref<string[]>([])
const handledCount = computed(
  () => parallelWork.value.filter((step) => handledSteps.value.includes(step.id)).length,
)
const parallelRegion = ref<HTMLElement | null>(null)
function focusParallelWork() {
  parallelRegion.value?.scrollIntoView({ block: 'nearest' })
  parallelRegion.value?.focus({ preventScroll: true })
}
watch(
  visibleSteps,
  (steps) => {
    const active = new Set(steps.map((step) => step.id))
    handledSteps.value = handledSteps.value.filter((id) => active.has(id))
    completedSteps.value = completedSteps.value.filter((id) => active.has(id))
  },
  { flush: 'sync' },
)
watch(
  selectedVariants,
  () => {
    draftVersion++
    busy.value = false
    message.value = ''
    overviewMessage.value = ''
  },
  { deep: true, flush: 'sync' },
)
const printStep = ref<CategoryStep | null>(null)
async function printSop(step: CategoryStep) {
  printStep.value = step
  await nextTick()
  window.print()
  printStep.value = null
}
function fieldType(key: string) {
  return category.value?.fields?.find((f) => f.key === key)?.type ?? 'text'
}
function fieldLabel(key: string) {
  return category.value?.fields?.find((f) => f.key === key)?.name ?? key
}

function fieldPlaceholder(name: string) {
  if (name === '姓名') return '請輸入姓名'
  return `請輸入${name}`
}

// Merged fields: the form lists each primary name once; output fills every alias tag.
function lookupTemplate(id: string) {
  const template = templates.byId(id)
  if (!template || template.kind === 'pdf' || Object.keys(dictionary.aliases).length === 0)
    return template
  return { ...template, placeholders: canonicalTags(template.placeholders, dictionary.aliases) }
}
const aliasConflicts = ref<AliasConflict[]>([])
watch(
  () => dictionary.aliases,
  (next, previous) => {
    const split = splitAliasValues(values.value, previous ?? {}, next)
    const result = reconcileAliasValues(split, next)
    values.value = result.values
    aliasConflicts.value = result.conflicts
  },
)
function chooseAliasValue(conflict: AliasConflict, value: string) {
  values.value = resolveAliasConflict(values.value, conflict, value)
  aliasConflicts.value = aliasConflicts.value.filter((item) => item !== conflict)
}
function refreshDictionary() {
  void dictionary.load()
}
const contexts = computed(() => generationContexts(visibleSteps.value, [], lookupTemplate))
const mappingIssues = computed(() =>
  category.value
    ? fieldMappingIssues(
        (category.value.fields ?? []).filter((field) => field.scope !== 'base'),
        generationContexts(category.value.steps, [], (id) => templates.byId(id)),
      )
    : [],
)
const fieldNames = computed(() =>
  category.value ? canonicalTags(sharedFieldNames(category.value), dictionary.aliases) : [],
)
const ownership = computed(() =>
  fieldOwnership(visibleSteps.value, contexts.value, fieldNames.value),
)
const stepNumbers = computed(
  () => new Map(visibleSteps.value.map(({ id }, index) => [id, index + 1])),
)
function contextsFor(stepId: string) {
  return contexts.value.filter((context) => context.stepId === stepId)
}
function localFields(stepId: string) {
  return localFieldNames(contextsFor(stepId), ['日期'])
}
function setField(key: string, value: string) {
  values.value[key] = value
}
function setStepDateOverride(stepId: string, value: string | undefined) {
  const next = { ...stepDateOverrides.value }
  if (value === undefined) delete next[stepId]
  else next[stepId] = value
  stepDateOverrides.value = next
}
const missingByStep = computed(
  () =>
    new Map(
      visibleSteps.value.map(({ id }) => [
        id,
        missingContextFields(contextsFor(id), values.value, stepDateOverrides.value),
      ]),
    ),
)
function stepMissing(stepId: string) {
  return missingByStep.value.get(stepId) ?? []
}
const missingFields = computed(() => missingOverviewFields(fieldNames.value, values.value))
const workflowHints = computed(() => stepHints(visibleSteps.value, missingFields.value))
const parallelHints = computed(() => stepHints(parallelWork.value))

function hasDateOverride(stepId: string | undefined, key: string) {
  return (
    stepId !== undefined &&
    (key === '日期' || key === '日期格式') &&
    Object.hasOwn(stepDateOverrides.value, stepId)
  )
}

function stepHints(steps: CategoryStep[], alreadyListed: string[] = []) {
  const seen = new Set(alreadyListed)
  return new Map(
    steps.map(({ id }) => [
      id,
      stepMissing(id).filter((key) => {
        if (hasDateOverride(id, key)) return true
        if (seen.has(key)) return false
        seen.add(key)
        return true
      }),
    ]),
  )
}

async function focusField(key: string, stepId?: string) {
  const name = key === '日期格式' ? '日期' : key
  const overrideStep = hasDateOverride(stepId, key)
  const inBase = fieldNames.value.includes(name)
  const owner = ownership.value[name]
  if (inBase || owner || overrideStep) tab.value = 'steps'
  await nextTick()
  const root = inBase
    ? workbench.value?.querySelector('.basic-data-row')
    : owner
      ? [...(workbench.value?.querySelectorAll<HTMLElement>('[data-field-step-id]') ?? [])].find(
          (el) => el.dataset.fieldStepId === owner.owner,
        )
      : workbench.value?.querySelector('#panel-overview')
  const field = overrideStep
    ? [...(workbench.value?.querySelectorAll<HTMLElement>('[data-step-date-key]') ?? [])].find(
        (el) => el.dataset.stepDateKey === `step-${stepId}`,
      )
    : [...(root?.querySelectorAll<HTMLElement>('[data-field-key]') ?? [])].find(
        (el) => el.dataset.fieldKey === name,
      )
  for (let ancestor = field?.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor instanceof HTMLDetailsElement) ancestor.open = true
  }
  field?.scrollIntoView({ block: 'center' })
  field
    ?.querySelector<HTMLElement>(overrideStep ? 'select' : 'input, select')
    ?.focus({ preventScroll: true })
}
function focusOverviewField(key: string) {
  const context = checkedOverview.value.find((context) =>
    missingContextFields([context], values.value, stepDateOverrides.value).includes(key),
  )
  return focusField(key, context?.stepId ?? undefined)
}
function canGenerateStep(stepId: string) {
  return (
    !busy.value &&
    photoProcessing.value.size === 0 &&
    aliasConflicts.value.length === 0 &&
    !blocksGeneration(stepMissing(stepId))
  )
}

const dateToken = '{{日期}}'
const dateSlashToken = '{{日期_民國}}'
const yearToken = '{{年}}'
const monthToken = '{{月}}'
const dayToken = '{{日}}'

const dateValue = computed({
  get: () => values.value['日期'] ?? '',
  set: (value: string) => {
    values.value = { ...values.value, 日期: value }
  },
})

watch(
  category,
  (value) => {
    document.title = value ? `${value.name} · ${appName}` : `找不到案件範本 · ${appName}`
  },
  { immediate: true },
)

watch(
  categoryId,
  () => {
    clearDraft()
    confirmDelete.value = false
  },
  { flush: 'sync' },
)

// A reloaded workflow or replacement template must not inherit old checkmarks.
watch(
  [category, () => templates.items],
  () => {
    completedSteps.value = []
    handledSteps.value = []
  },
  { flush: 'sync' },
)

watch(
  () => session.authenticated,
  (signedIn) => {
    if (!signedIn) {
      clearDraft()
      if (pendingLeave) finishLeave(true)
    }
  },
)

function clearDraft() {
  draftVersion++
  completedSteps.value = []
  handledSteps.value = []
  busy.value = false
  selectedVariants.value = []
  printStep.value = null
  defaultedFields.clear()
  values.value = initialDraftValues()
  emptyValues.value = { ...values.value }
  aliasConflicts.value = []
  stepDateOverrides.value = {}
  draftGeneration.value++
  photoDrafts.value = {}
  photoProcessing.value.clear()
  photoCells.value = {}
  photoFieldsByTemplate.value = {}
  photoRevision++
  message.value = ''
  messageStepId.value = ''
  tab.value = 'steps'
  temporaryIds.value = []
  unchecked.value = {}
  pickerOpen.value = false
  pickerQuery.value = ''
  overviewMessage.value = ''
}

function fieldValue(name: string) {
  return values.value[name] ?? ''
}

function onFieldInput(name: string, event: Event) {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  values.value = { ...values.value, [name]: target.value }
}

function templatesFor(step: CategoryStep) {
  return step.templateIds.map((id) => templates.byId(id)).filter((item) => item !== undefined)
}

async function renderOne(context: GenerationContext) {
  await photoMetadataLoading
  const id = context.templateId
  const template = templates.byId(id)
  if (!template || template.kind === 'pdf') throw new Error('missing-template')
  const canonical = filledContext(context, values.value, stepDateOverrides.value)
  if (!canonical) throw new Error('invalid-date')
  const filled = expandAliasValues(canonical, template.placeholders, dictionary.aliases)
  const bytes = await templates.bytesFor(id)
  if (!bytes) throw new Error('missing-template')
  const draft = photoDrafts.value[id]
  if (
    photoCells.value[id] &&
    (photoFieldsByTemplate.value[id]?.includes('攝影時間') ?? true) &&
    draft?.photos.some((photo) => {
      const time = photo.overrides?.time ?? draft.common.time
      return time !== '' && !parseRocDate(time)
    })
  )
    throw new Error('invalid-date')
  return {
    name: `產生-${displayFileName(template.fileName)}`,
    data: photoCells.value[id]
      ? renderTemplatePhotos(id, bytes, filled, photoDrafts.value)
      : renderDocx(bytes, filled),
  }
}

async function produceOne(stepId: string, templateId: string) {
  if (!canGenerateStep(stepId)) return
  const context = contexts.value.find((item) => item.id === contextKey(stepId, templateId))
  if (!context) return
  const version = draftVersion
  busy.value = true
  message.value = ''
  messageStepId.value = stepId
  try {
    const rendered = await renderOne(context)
    if (version !== draftVersion) return
    downloadBytes(rendered.data, rendered.name, templateMimeType)
    messageTone.value = 'ok'
    message.value = `已下載「${rendered.name}」。填寫內容沒有被保存。`
  } catch (error) {
    if (version !== draftVersion) return
    messageTone.value = 'warn'
    message.value =
      error instanceof Error && error.message === 'invalid-date'
        ? '日期不是有效的民國日期。'
        : '無法產生這份文件。請確認範本裡的欄位寫成雙大括號。'
  } finally {
    if (version === draftVersion) busy.value = false
  }
}

async function produceStep(stepId: string, templateIds: string[], index: number) {
  if (!canGenerateStep(stepId) || !category.value || templateIds.length === 0) return
  const version = draftVersion
  busy.value = true
  message.value = ''
  messageStepId.value = stepId
  const rendered: { name: string; data: Uint8Array }[] = []
  const failed: string[] = []
  for (const templateId of templateIds.filter((id) => templates.byId(id)?.kind !== 'pdf')) {
    try {
      const context = contexts.value.find((item) => item.id === contextKey(stepId, templateId))
      if (!context) throw new Error('missing-context')
      rendered.push(await renderOne(context))
    } catch {
      const template = templates.byId(templateId)
      failed.push(template ? displayTemplateName(template.fileName) : '範本')
    }
    if (version !== draftVersion) return
  }
  try {
    if (rendered.length === 0) {
      messageTone.value = 'warn'
      message.value = '沒有可以下載的文件。請確認日期有效，且範本欄位寫成雙大括號。'
      return
    }
    const base = (category.value.name || '範本').replace(/[\\/:*?"<>|]/g, '_')
    const zip = await zipGeneratedFiles(rendered)
    if (version !== draftVersion) return
    downloadBlob(zip, `${base}-步驟${index + 2}.zip`)
    messageTone.value = failed.length > 0 ? 'warn' : 'ok'
    message.value =
      failed.length > 0
        ? `已下載 ${rendered.length} 份文件。無法產生：${failed.join('、')}。填寫內容沒有被保存。`
        : `已下載 ${rendered.length} 份文件。填寫內容沒有被保存。`
  } finally {
    if (version === draftVersion) busy.value = false
  }
}

const categoryTemplateIds = computed(() => dedupedIds(visibleSteps.value))
const referenceTemplates = computed(() =>
  categoryTemplateIds.value.flatMap((id) => {
    const item = templates.byId(id)
    return item?.kind === 'pdf' ? [item] : []
  }),
)

const overviewList = computed(() =>
  generationContexts(visibleSteps.value, temporaryIds.value, lookupTemplate),
)
// Only initialize each available field once per draft, so clearing an input stays cleared.
watch(
  [() => [...fieldNames.value, ...inputFields(overviewList.value)], draftGeneration],
  ([fields]) => {
    const added = fields.filter((key) => !defaultedFields.has(key))
    values.value = applyFieldDefaults(values.value, added)
    emptyValues.value = applyFieldDefaults(emptyValues.value, added)
    for (const key of added) defaultedFields.add(key)
  },
  { immediate: true },
)
watch(
  [overviewList, () => templates.items],
  () => {
    const version = ++photoRevision
    const ids = [...new Set(overviewList.value.map((item) => item.templateId))]
    // Empty summaries have no readable file yet. Real template records always carry sizeBytes.
    const readable = ids.filter((id) => (templates.byId(id)?.sizeBytes ?? 0) > 0)
    photoMetadataLoading = (async () => {
      const next: Record<string, number> = {}
      const nextFields: Record<string, string[]> = {}
      for (const id of readable) {
        try {
          const bytes = await templates.bytesFor(id)
          if (version !== photoRevision) return
          if (!bytes) continue
          const block = readPhotoBlock(bytes)
          if (block) {
            next[id] = block.photoCellsPerPage
            nextFields[id] = block.fields
          }
        } catch {
          /* Upload validation reports invalid syntax; unavailable files cannot render. */
        }
      }
      if (version !== photoRevision) return
      photoCells.value = next
      photoFieldsByTemplate.value = nextFields
      photoDrafts.value = Object.fromEntries(
        Object.entries(photoDrafts.value).filter(([id]) => !!next[id]),
      )
    })()
  },
  { immediate: true },
)
const checkedOverview = computed(() => checkedTemplates(overviewList.value, unchecked.value))
const overviewFields = computed(() => {
  const needed = new Set(inputFields(checkedOverview.value))
  return fieldNames.value.filter((name) => needed.has(name))
})
const overviewGroups = computed(() => {
  const seen = new Set<string>()
  return checkedOverview.value
    .filter((context) => {
      const key = scopeKey(context)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .map((context) => ({
      context,
      fields: localFieldNames(
        checkedOverview.value.filter((item) => scopeKey(item) === scopeKey(context)),
        context.stepId === null ? fieldNames.value : ['日期'],
      ),
    }))
})
const overviewMissing = computed(() =>
  missingContextFields(checkedOverview.value, values.value, stepDateOverrides.value),
)
const canGenerateOverview = computed(
  () =>
    checkedOverview.value.length > 0 &&
    !blocksGeneration(overviewMissing.value) &&
    aliasConflicts.value.length === 0 &&
    !busy.value &&
    photoProcessing.value.size === 0,
)

const additionChoices = computed(() => {
  const linked = new Set(categoryTemplateIds.value)
  return templates.items.filter((item) => item.kind !== 'pdf' && !linked.has(item.id))
})

function isTemporary(id: string) {
  return temporaryIds.value.includes(id) && !categoryTemplateIds.value.includes(id)
}

function toggleOverview(id: string, event: Event) {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  unchecked.value = { ...unchecked.value, [id]: !target.checked }
}

function toggleTemporary(id: string, checked: boolean) {
  if (categoryTemplateIds.value.includes(id)) return
  const key = contextKey(null, id)
  if (checked) {
    if (!temporaryIds.value.includes(id)) temporaryIds.value = [...temporaryIds.value, id]
    if (unchecked.value[key]) {
      const next = { ...unchecked.value }
      delete next[key]
      unchecked.value = next
    }
    return
  }
  temporaryIds.value = temporaryIds.value.filter((item) => item !== id)
  if (!unchecked.value[key]) return
  const next = { ...unchecked.value }
  delete next[key]
  unchecked.value = next
}

async function produceChecked() {
  if (!canGenerateOverview.value || !category.value) return
  const version = draftVersion
  busy.value = true
  overviewMessage.value = ''
  const selected = checkedOverview.value
  const rendered: { name: string; data: Uint8Array }[] = []
  const failed: string[] = []
  for (const template of selected) {
    try {
      rendered.push(await renderOne(template))
    } catch {
      failed.push(displayTemplateName(template.fileName))
    }
    if (version !== draftVersion) return
  }
  try {
    if (rendered.length === 0) {
      overviewTone.value = 'warn'
      overviewMessage.value = '沒有可以下載的文件。請確認日期有效，且範本欄位寫成雙大括號。'
      return
    }
    const base = (category.value.name || '範本').replace(/[\\/:*?"<>|]/g, '_')
    const zip = await zipGeneratedFiles(rendered)
    if (version !== draftVersion) return
    downloadBlob(zip, `${base}-勾選文件.zip`)
    overviewTone.value = failed.length > 0 ? 'warn' : 'ok'
    overviewMessage.value =
      failed.length > 0
        ? `已下載 ${rendered.length} 份文件。無法產生：${failed.join('、')}。填寫內容沒有被保存。`
        : `已下載 ${rendered.length} 份文件。填寫內容沒有被保存。`
  } finally {
    if (version === draftVersion) busy.value = false
  }
}

async function removeCategory() {
  if (!category.value || deleting.value) return
  deleting.value = true
  try {
    clearDraft()
    await categories.remove(category.value.id)
    await templates.reload()
    await router.push('/categories')
  } catch (cause) {
    messageTone.value = 'warn'
    message.value = cause instanceof Error ? cause.message : '無法刪除案件範本。'
    deleting.value = false
  }
}

// Defaults alone are not a draft. Check every in-memory input, including hidden
// step values and photos, rather than only the currently visible/required fields.
const hasDraftContent = computed(
  () =>
    Object.entries(values.value).some(([key, value]) => value !== (emptyValues.value[key] ?? '')) ||
    Object.keys(stepDateOverrides.value).length > 0 ||
    Object.values(photoDrafts.value).some(
      (draft) =>
        draft.photos.length > 0 ||
        draft.common.location !== '' ||
        draft.common.photographer !== '' ||
        draft.common.time !== defaultRocDateSlash(),
    ) ||
    photoProcessing.value.size > 0 ||
    selectedVariants.value.length > 0 ||
    temporaryIds.value.length > 0 ||
    Object.values(unchecked.value).some(Boolean) ||
    completedSteps.value.length > 0 ||
    handledSteps.value.length > 0,
)
const confirmLeave = ref(false)
let pendingLeave: Promise<boolean> | undefined
let resolveLeave: ((allowed: boolean) => void) | undefined
function finishLeave(allowed: boolean) {
  confirmLeave.value = false
  if (allowed) clearDraft()
  resolveLeave?.(allowed)
  resolveLeave = undefined
  pendingLeave = undefined
}
function requestLeave(): Promise<boolean> {
  if (!hasDraftContent.value) {
    clearDraft()
    return Promise.resolve(true)
  }
  if (pendingLeave) return pendingLeave
  confirmLeave.value = true
  pendingLeave = new Promise((resolve) => {
    resolveLeave = resolve
  })
  return pendingLeave
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (!hasDraftContent.value) return
  event.preventDefault()
  event.returnValue = ''
}
onBeforeRouteLeave(requestLeave)
onBeforeRouteUpdate((to, from) => (to.params.id !== from.params.id ? requestLeave() : true))
onMounted(() => {
  window.addEventListener('beforeunload', beforeUnload)
  // Another tab may merge fields; pick that up when the user comes back.
  window.addEventListener('focus', refreshDictionary)
  refreshDictionary()
  scheduleTabsReveal()
})
onUnmounted(() => {
  window.clearTimeout(flashTimer)
  window.removeEventListener('beforeunload', beforeUnload)
  window.removeEventListener('focus', refreshDictionary)
  finishLeave(false)
  clearDraft()
})
let revealScheduled = false
const createdName = ref('')
watch(
  () => category.value?.id,
  (id) => {
    const notice = createdCategoryNotice.value
    createdName.value = id && notice?.id === id ? notice.name : ''
    if (createdName.value) createdCategoryNotice.value = null
    if (id) scheduleTabsReveal()
  },
  { immediate: true },
)
function scrollToWorkbench(behavior: ScrollBehavior) {
  const panel = workbench.value
  if (!panel) return
  const actions = panel.querySelector<HTMLElement>('.case-edit-actions')
  const bottomNav = document.querySelector('.mobile-bottom-nav')
  const topMargin = parseFloat(getComputedStyle(panel).scrollMarginTop) || 0
  const availableHeight =
    window.innerHeight - topMargin - (bottomNav?.getBoundingClientRect().height ?? 0)
  const actionsBottom = actions
    ? actions.getBoundingClientRect().bottom - panel.getBoundingClientRect().top
    : 0
  const target =
    actions && actions.childElementCount && actionsBottom > availableHeight ? actions : panel
  target.scrollIntoView({ block: 'start', behavior })
}
// Phone only: a directly opened /categories/:id starts at the top, where the bottom
// nav can cover the view tabs. Nudge the page just enough to show them above the nav.
async function revealTabsAboveBottomNav() {
  if (props.embedded) return
  if (!(window.matchMedia?.('(max-width: 767px)').matches ?? false)) return
  await nextTick()
  const tablist = workbench.value?.querySelector<HTMLElement>('[role="tablist"]')
  if (!tablist) return
  const bottomNav = document.querySelector<HTMLElement>('.mobile-bottom-nav')
  const navTop = bottomNav?.getBoundingClientRect().top ?? window.innerHeight
  const rect = tablist.getBoundingClientRect()
  if (rect.top >= 0 && rect.bottom <= navTop) return
  const offset = rect.top < 0 ? rect.top : rect.bottom - navTop
  window.scrollBy({
    top: offset,
    behavior: prefersReducedMotion() ? 'instant' : 'smooth',
  })
}
function scheduleTabsReveal() {
  if (props.embedded || revealScheduled) return
  revealScheduled = true
  // Wait for the router to reset the scroll position of the new page first.
  void nextTick(() => {
    revealScheduled = false
    void revealTabsAboveBottomNav()
  })
}
function startWorkbenchEntry(element: Element) {
  Array.from(element.children).forEach((section, index) => {
    if (section instanceof HTMLElement)
      section.style.setProperty('--section-delay', `${index * 45}ms`)
  })
}
const workbenchEntryDuration = computed(() =>
  Math.max(815, 280 + (8 + mappingIssues.value.length) * 45),
)
defineExpose({ requestLeave, scrollToWorkbench })
</script>

<template>
  <ConfirmDialog
    v-if="confirmLeave"
    title="離開工作台？"
    confirm-label="確定離開"
    @confirm="finishLeave(true)"
    @cancel="finishLeave(false)"
  >
    離開會清除本次填寫的欄位、步驟日期、照片與處理註記，內容不會保存。確定要離開嗎？
  </ConfirmDialog>
  <Teleport to="body">
    <article v-if="printStep" id="sop-print" class="hidden">
      <h1>{{ printStep.title ?? printStep.body }}</h1>
      <p v-if="printStep.canRunInParallel">此步驟可請其他人同步進行</p>
      <ul>
        <li v-for="(item, i) in printStep.items" :key="i">{{ item }}</li>
      </ul>
      <p v-if="printStep.note">{{ printStep.note }}</p>
    </article>
  </Teleport>
  <Transition
    v-if="category"
    name="case-detail"
    :css="animateEntry === true"
    :duration="{ enter: workbenchEntryDuration, leave: 0 }"
    appear
    @before-appear="animateEntry && startWorkbenchEntry($event)"
  >
    <div ref="workbench" class="case-workbench" :class="{ embedded }">
      <RouterLink
        v-if="!embedded"
        to="/categories"
        class="back-link focus-control mb-4 inline-flex text-sm text-stone-600 hover:text-ink"
      >
        回到全部流程
      </RouterLink>

      <PageIntro
        :eyebrow="categoryGroups[category.group ?? 'criminal']"
        :title="category.name"
        :description="category.summary || '依固定步驟挑選範本，填寫基本資料並產出 .docx。'"
      >
        <template v-if="!session.canEditCategory" #description>
          <p class="mt-2 text-sm text-ink-muted">{{ editPermissionHint }}</p>
        </template>
      </PageIntro>

      <div v-if="createdName" class="mb-4 flex flex-wrap items-center gap-3">
        <p role="status" class="min-w-0 text-sm [overflow-wrap:anywhere]">
          已建立「{{ createdName }}」
        </p>
        <RouterLink
          v-if="session.canEditCategory"
          :to="`/categories/${category.id}/edit`"
          class="btn-primary"
        >
          編輯這個案件範本
        </RouterLink>
      </div>

      <ul class="case-meta mb-4 flex flex-wrap gap-2" aria-label="案件範本資訊">
        <li class="rounded-full bg-surface px-3 py-1 text-xs text-stone-700 ring-1 ring-stone-200">
          案件範本
        </li>
        <li
          class="rounded-full bg-surface px-3 py-1 text-xs text-stone-700 ring-1 ring-stone-200 tabular-nums"
        >
          {{ visibleSteps.length }} 個範本步驟
        </li>
        <li
          class="rounded-full bg-surface px-3 py-1 text-xs text-stone-700 ring-1 ring-stone-200 tabular-nums"
        >
          {{ category.templateCount }} 份範本
        </li>
      </ul>
      <div class="case-edit-actions mb-4 flex flex-wrap gap-x-5 gap-y-2">
        <RouterLink
          v-if="session.canEditCategory && !createdName"
          :to="`/categories/${category.id}/edit`"
          class="btn-primary"
        >
          編輯這個案件範本
        </RouterLink>
        <button
          v-if="session.canDeleteCategory"
          type="button"
          class="btn-secondary"
          @click="confirmDelete = !confirmDelete"
        >
          刪除案件範本
        </button>
      </div>

      <ConfirmDialog
        v-if="confirmDelete"
        :title="`刪除「${category.name}」`"
        tone="danger"
        confirm-label="確定刪除"
        :busy="deleting"
        @confirm="removeCategory"
        @cancel="confirmDelete = false"
      >
        只會刪除這個案件範本、它的步驟，以及步驟和範本的連結。範本檔仍留在範本庫。
      </ConfirmDialog>

      <section
        v-if="tab === 'steps'"
        class="basic-data-row shared-fields-panel"
        aria-label="基本共用欄位"
      >
        <p v-if="missingFields.length" class="mb-3 text-xs text-ink-muted">
          請先填寫：
          <button
            v-for="key in missingFields"
            :key="key"
            type="button"
            class="focus-control mr-2 underline"
            @click="focusField(key)"
          >
            {{ key }}
          </button>
        </p>
        <details open>
          <summary class="focus-control cursor-pointer">
            <h3 class="inline text-sm font-semibold text-ink">基本資料</h3>
            <span class="ml-2 text-xs text-ink-muted">填寫欄位</span>
          </summary>
          <div class="py-4">
            <p class="mt-1 text-sm leading-6 text-stone-600">
              基本資料會套進各步驟的範本。日期預設為台北今天。
            </p>
            <details class="mt-3 text-xs text-ink-muted">
              <summary class="focus-control cursor-pointer">怎麼寫欄位標記</summary>
              <PlaceholderGuide class="mt-3" />
            </details>
            <div class="mt-4 grid max-w-xl gap-4">
              <div v-for="(name, index) in fieldNames" :key="name" :data-field-key="name">
                <label class="block text-sm font-medium text-stone-800" :for="`draft-${index}`">
                  {{ fieldLabel(name) }}
                </label>
                <RocDateField v-if="name === '日期'" v-model="dateValue" />
                <input
                  v-else
                  :id="`draft-${index}`"
                  :value="fieldValue(name)"
                  :type="fieldType(name)"
                  step="any"
                  autocomplete="off"
                  :placeholder="fieldPlaceholder(name)"
                  class="field mt-2 w-full"
                  @input="onFieldInput(name, $event)"
                />
              </div>
            </div>
          </div>
        </details>
      </section>

      <div v-if="category.modules?.length" class="mb-5 flex flex-wrap gap-2" aria-label="情境選擇">
        <label
          v-for="variant in category.modules"
          :key="variant.id"
          class="scenario-choice cursor-pointer rounded-full border border-edge px-4 py-2 text-sm"
          :class="
            selectedVariants.includes(variant.id) ? 'bg-accent-soft text-accent-ink' : 'bg-surface'
          "
        >
          <input v-model="selectedVariants" type="checkbox" :value="variant.id" />
          {{ variant.name }}
        </label>
      </div>
      <p v-for="issue in mappingIssues" :key="issue" role="alert" class="mb-3 text-tone-danger-ink">
        {{ issue }}
      </p>
      <section
        v-if="aliasConflicts.length"
        class="alias-conflicts mb-4 rounded-2xl border border-edge bg-surface p-4"
        aria-labelledby="alias-conflicts-title"
      >
        <h2 id="alias-conflicts-title" class="text-sm font-semibold text-ink-strong">
          合併的欄位有不同的值
        </h2>
        <p class="mt-1 text-sm text-ink-muted">
          這些欄位已在欄位字典合併成一格。請選擇要保留的值，選好之前不會產出文件。
        </p>
        <fieldset
          v-for="conflict in aliasConflicts"
          :key="conflict.primary"
          class="mt-3 rounded-control border border-edge p-3"
        >
          <legend class="px-1 text-sm font-medium text-ink">{{ conflict.primary }}</legend>
          <div class="flex flex-wrap gap-2">
            <button
              v-for="option in conflict.options"
              :key="option.tag"
              type="button"
              class="btn-secondary px-2.5 py-1.5 text-xs"
              :aria-label="`${conflict.primary} 保留 ${option.value}（原本填在 ${option.tag}）`"
              @click="chooseAliasValue(conflict, option.value)"
            >
              保留「{{ option.value }}」<span class="ml-1 text-ink-muted"
                >（{{ option.tag }}）</span
              >
            </button>
          </div>
        </fieldset>
      </section>
      <div class="parallel-entry mb-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          class="btn-secondary focus-control"
          aria-controls="parallel-work"
          @click="focusParallelWork"
        >
          <AppIcon name="members" class="h-5 w-5" />
          可同步作業，共 {{ parallelWork.length }} 項
        </button>
        <span
          role="status"
          aria-live="polite"
          aria-atomic="true"
          class="text-sm text-ink-muted tabular-nums"
          >已處理 {{ handledCount }}／共 {{ parallelWork.length }}</span
        >
      </div>
      <div class="workbench-layout">
        <div class="workbench-content min-w-0">
          <div class="mb-6 flex flex-wrap gap-2" role="tablist" aria-label="工作台檢視">
            <button
              id="tab-steps"
              type="button"
              role="tab"
              aria-controls="panel-steps"
              :aria-selected="tab === 'steps'"
              class="focus-control rounded-control px-4 py-2.5 text-sm font-medium"
              :class="
                tab === 'steps'
                  ? 'bg-ink text-white'
                  : 'bg-surface text-stone-700 ring-1 ring-stone-200'
              "
              @click="tab = 'steps'"
            >
              範本步驟
            </button>
            <button
              id="tab-overview"
              type="button"
              role="tab"
              aria-controls="panel-overview"
              :aria-selected="tab === 'overview'"
              class="focus-control rounded-control px-4 py-2.5 text-sm font-medium"
              :class="
                tab === 'overview'
                  ? 'bg-ink text-white'
                  : 'bg-surface text-stone-700 ring-1 ring-stone-200'
              "
              @click="tab = 'overview'"
            >
              全部文件總覽
            </button>
          </div>

          <section
            v-if="tab === 'steps'"
            id="panel-steps"
            :class="{
              'case-panel-in': embedded && tabChanged,
              'wb-panel-in': !embedded && tabChanged,
            }"
            role="tabpanel"
            aria-labelledby="tab-steps"
            class="rounded-2xl border border-edge bg-surface px-5 py-5 shadow-card"
          >
            <h2 class="text-base font-semibold text-ink-strong">範本步驟</h2>
            <p class="mt-1 text-sm leading-6 text-stone-600">
              基本資料的欄位只留在這個畫面。離開這個案件範本或登出後會清除，也不會送到服務。
            </p>
            <ol class="fixed-steps-list mt-4">
              <li v-if="visibleSteps.length === 0" class="py-5 text-sm text-ink-muted">
                尚未設定範本步驟。
              </li>

              <li
                v-for="(step, index) in visibleSteps"
                :key="step.id"
                :data-field-step-id="step.id"
                :data-reveal="reveal.state(step.id)"
                class="fixed-step flex gap-4 border-b border-edge py-5"
                :style="
                  embedded
                    ? { '--step-delay': `${260 + Math.min(index, 5) * 55}ms` }
                    : { '--reveal-i': reveal.delayIndex(step.id) }
                "
                @focusin="reveal.show(step.id)"
                :class="{
                  'bg-tone-ok': !step.canRunInParallel && completedSteps.includes(step.id),
                  'parallel-step': step.canRunInParallel,
                }"
              >
                <div class="flex w-8 flex-col items-center">
                  <span
                    class="step-badge flex h-8 w-8 items-center justify-center rounded-control bg-accent-soft text-xs font-semibold text-accent-ink"
                    :data-n="String(index + 1).padStart(2, '0')"
                  >
                    {{ String(index + 1).padStart(2, '0') }}
                  </span>
                  <span
                    v-if="index < visibleSteps.length - 1"
                    class="my-2 w-px flex-1 bg-stone-200"
                    aria-hidden="true"
                  ></span>
                </div>
                <div class="step-content min-w-0 flex-1">
                  <div class="step-description">
                    <h3
                      class="text-sm font-semibold text-ink whitespace-pre-wrap"
                      :class="{
                        'line-through': !step.canRunInParallel && completedSteps.includes(step.id),
                      }"
                    >
                      {{ step.title ?? step.body }}
                    </h3>
                    <RouterLink
                      v-if="session.canEditCategory"
                      :to="{
                        path: `/categories/${category.id}/edit`,
                        state: { editStepId: step.id },
                      }"
                      :aria-label="`編輯此步驟：${step.title ?? step.body}`"
                      class="focus-control mt-2 inline-block text-sm text-accent-ink underline"
                    >
                      <span class="edit-link-text">編輯此步驟</span>
                    </RouterLink>
                    <label
                      v-if="step.canRunInParallel"
                      class="step-check mt-2 inline-flex cursor-pointer items-center gap-2 text-sm text-ink"
                    >
                      <span class="check-box">
                        <input
                          v-model="handledSteps"
                          type="checkbox"
                          :value="step.id"
                          :aria-label="`${step.title ?? step.body}：本次已處理`"
                          class="focus-control h-4 w-4"
                        />
                        <span class="check-tick" aria-hidden="true"></span>
                      </span>
                      本次已處理
                    </label>
                    <label
                      v-else
                      class="step-check mt-2 inline-flex cursor-pointer items-center gap-2 text-sm text-ink"
                      :class="{ 'is-flash': flashedStepId === step.id }"
                    >
                      <span class="check-box">
                        <input
                          v-model="completedSteps"
                          type="checkbox"
                          :value="step.id"
                          :aria-label="`${step.title ?? step.body}：已完成`"
                          class="focus-control h-4 w-4"
                          @change="flashDone(step.id, $event)"
                        />
                        <span class="check-tick" aria-hidden="true"></span>
                      </span>
                      已完成
                    </label>
                    <details class="step-instructions mt-2 text-xs text-ink-muted">
                      <summary class="focus-control cursor-pointer">步驟說明 / 列印</summary>
                      <ul v-if="step.items?.length" class="mt-3 list-disc pl-5 text-sm">
                        <li v-for="(item, itemIndex) in step.items" :key="itemIndex">{{ item }}</li>
                      </ul>
                      <p
                        v-if="step.note"
                        class="mt-3 rounded-control bg-amber-100 p-3 text-sm font-medium text-amber-950"
                      >
                        {{ step.note }}
                      </p>
                      <button
                        type="button"
                        class="btn-ghost mt-3 block text-sm text-accent-ink hover:underline"
                        @click="printSop(step)"
                      >
                        列印 SOP
                      </button>
                    </details>
                  </div>
                  <p
                    v-if="step.canRunInParallel"
                    class="parallel-hint mt-2 flex items-center gap-2 text-sm"
                  >
                    <AppIcon name="members" class="h-5 w-5 shrink-0" />可請其他人同步處理
                  </p>
                  <WorkbenchStepFields
                    :fields="localFields(step.id)"
                    :date-override="stepDateOverrides[step.id]"
                    :ownership="ownership"
                    :step-id="step.id"
                    :step-numbers="stepNumbers"
                    :values="values"
                    :definitions="category.fields"
                    :prefix="`step-${step.id}`"
                    :missing="stepMissing(step.id)"
                    :missing-hint="workflowHints.get(step.id)"
                    :templates="templatesFor(step)"
                    :photo-cells="photoCells"
                    :busy="busy || photoProcessing.size > 0 || aliasConflicts.length > 0"
                    :message="messageStepId === step.id ? message : ''"
                    :message-tone="messageTone"
                    @update="setField"
                    @update-date-override="setStepDateOverride(step.id, $event)"
                    @focus-field="focusField($event, step.id)"
                    @generate="(id) => produceOne(step.id, id)"
                    @generate-all="produceStep(step.id, step.templateIds, index)"
                  >
                    <template #photos="{ templateId }">
                      <PhotoBlockFields
                        v-if="photoCells[templateId]"
                        :template-id="templateId"
                        :cells="photoCells[templateId]!"
                        :fields="photoFieldsByTemplate[templateId]"
                        :draft="photoDrafts[templateId]"
                        :busy="busy || photoProcessing.size > 0 || aliasConflicts.length > 0"
                        @update="setPhotoDraft(templateId, $event)"
                        @processing="setPhotoProcessing"
                      />
                    </template>
                  </WorkbenchStepFields>
                </div>
              </li>
            </ol>
          </section>

          <section
            v-else
            id="panel-overview"
            :class="{
              'case-panel-in': embedded && tabChanged,
              'wb-panel-in': !embedded && tabChanged,
            }"
            role="tabpanel"
            aria-labelledby="tab-overview"
            class="rounded-2xl border border-edge bg-surface px-5 py-5 shadow-card"
          >
            <h2 class="text-base font-semibold text-ink-strong">全部文件總覽</h2>
            <p class="mt-1 text-sm leading-6 text-stone-600">
              列出這個案件範本各步驟的範本，依所屬步驟分列，預設全部勾選。取消勾選，或從範本庫暫時加入其他範本，只影響這次產生，不會改動案件範本設定。欄位與範本步驟的基本資料共用，離開這個案件範本或登出後清除，也不會送到服務。
            </p>

            <ol aria-label="案件範本總覽" class="mt-4 space-y-2">
              <li v-for="step in visibleSteps" :key="step.id">
                <span>{{ step.title ?? step.body }}</span>
                <span v-if="step.canRunInParallel" class="ml-2 text-sm"
                  >此步驟可請其他人同步進行</span
                >
              </li>
            </ol>
            <ReferenceDocuments :templates="referenceTemplates" />
            <div class="mt-5 grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
              <div>
                <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <h3 class="text-sm font-semibold text-ink">文件</h3>
                  <button
                    type="button"
                    class="btn-secondary"
                    :aria-expanded="pickerOpen"
                    @click="pickerOpen = !pickerOpen"
                  >
                    從範本庫選取
                  </button>
                </div>
                <p v-if="overviewList.length === 0" class="text-sm text-ink-muted">
                  這個案件範本還沒有範本。可從範本庫暫時加入。
                </p>
                <ul v-else class="divide-y divide-stone-200 rounded-2xl border border-edge">
                  <li v-for="item in overviewList" :key="item.id" class="px-4 py-3">
                    <label class="flex items-start gap-3 text-sm text-stone-800">
                      <input
                        type="checkbox"
                        class="mt-1"
                        :checked="unchecked[item.id] !== true"
                        @change="toggleOverview(item.id, $event)"
                      />
                      <span class="min-w-0">
                        <span class="block break-all font-medium text-ink">
                          {{ item.stepTitle }}：{{ displayTemplateName(item.fileName) }}
                          <span
                            v-if="isTemporary(item.templateId)"
                            class="ml-2 text-xs font-normal text-accent-ink"
                          >
                            本次暫加
                          </span>
                        </span>
                        <span v-if="item.canRunInParallel" class="block text-sm"
                          >此步驟可請其他人同步進行</span
                        >
                      </span>
                    </label>
                    <details class="ml-7 mt-1 text-xs text-ink-muted">
                      <summary class="cursor-pointer">
                        {{
                          item.placeholders.length
                            ? `${item.placeholders.length} 個欄位`
                            : '沒有偵測到欄位'
                        }}
                      </summary>
                      <span v-if="item.placeholders.length" class="block break-words">
                        {{ item.placeholders.join('、') }}
                      </span>
                    </details>
                  </li>
                </ul>

                <div
                  v-if="pickerOpen"
                  class="mt-3 rounded-2xl border border-edge bg-surface-muted p-4"
                >
                  <TemplatePicker
                    v-model:query="pickerQuery"
                    :items="additionChoices"
                    :model-value="temporaryIds"
                    id-prefix="overview-picker"
                    @toggle="toggleTemporary"
                  >
                    <template #hint>
                      <p class="mt-2 text-xs leading-5 text-ink-muted">
                        這裡勾選的範本只加進這次清單，不會寫進案件範本或步驟。
                      </p>
                    </template>
                    <template #empty>
                      {{
                        templates.items.length === 0
                          ? '範本庫還沒有文件。'
                          : '沒有其他可加入的範本。'
                      }}
                    </template>
                  </TemplatePicker>
                </div>
              </div>

              <div>
                <h3 class="text-sm font-semibold text-ink">基本資料</h3>
                <p class="mt-1 text-sm leading-6 text-stone-600">
                  共用欄位只填一次，步驟專屬欄位分開填寫。日期與範本步驟共用，預設為台北今天。{{
                    yearToken
                  }}、{{ monthToken }}、{{ dayToken }}、{{ dateToken }}、{{ dateSlashToken }}
                  預設跟這個日期走，可在本步驟欄位切換成不同日期。
                </p>
                <p v-if="overviewFields.length === 0" class="mt-4 text-sm text-ink-muted">
                  勾選文件後，這裡會列出要填的欄位。
                </p>
                <div v-else class="mt-4 grid gap-4">
                  <div v-for="(name, index) in overviewFields" :key="name">
                    <label
                      class="block text-sm font-medium text-stone-800"
                      :for="`overview-${index}`"
                    >
                      {{ fieldLabel(name) }}
                    </label>
                    <RocDateField v-if="name === '日期'" v-model="dateValue" />
                    <input
                      v-else
                      :id="`overview-${index}`"
                      :value="fieldValue(name)"
                      :type="fieldType(name)"
                      step="any"
                      autocomplete="off"
                      :placeholder="fieldPlaceholder(name)"
                      class="field mt-2 w-full"
                      @input="onFieldInput(name, $event)"
                    />
                  </div>
                </div>
                <section
                  v-for="group in overviewGroups"
                  :key="scopeKey(group.context)"
                  :aria-label="group.context.stepTitle"
                  class="mt-4"
                >
                  <p class="text-sm font-medium">{{ group.context.stepTitle }}：本步驟欄位</p>
                  <StepDateField
                    v-if="
                      group.context.stepId !== null &&
                      inputFields(
                        checkedOverview.filter((item) => item.stepId === group.context.stepId),
                      ).includes('日期')
                    "
                    :shared-date="dateValue"
                    :override="stepDateOverrides[group.context.stepId]"
                    @update="setStepDateOverride(group.context.stepId!, $event)"
                  />
                  <StepFields
                    :fields="group.fields"
                    :ownership="ownership"
                    :step-id="group.context.stepId ?? undefined"
                    :step-numbers="stepNumbers"
                    :values="values"
                    :definitions="category.fields"
                    :prefix="`overview-${scopeKey(group.context)}`"
                    @update="setField"
                  />
                  <template
                    v-for="templateId in checkedOverview
                      .filter((item) => scopeKey(item) === scopeKey(group.context))
                      .map((item) => item.templateId)"
                    :key="templateId"
                  >
                    <div v-if="photoCells[templateId]" class="mt-4">
                      <p class="text-sm font-medium">
                        {{ displayTemplateName(templates.byId(templateId)?.fileName ?? '') }}
                      </p>
                      <PhotoBlockFields
                        :template-id="templateId"
                        :cells="photoCells[templateId]!"
                        :fields="photoFieldsByTemplate[templateId]"
                        :draft="photoDrafts[templateId]"
                        :busy="busy || photoProcessing.size > 0 || aliasConflicts.length > 0"
                        @update="setPhotoDraft(templateId, $event)"
                        @processing="setPhotoProcessing"
                      />
                    </div>
                  </template>
                </section>
                <div class="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    class="btn-primary"
                    :disabled="!canGenerateOverview"
                    :aria-busy="busy"
                    @click="produceChecked"
                  >
                    <span v-if="busy" class="btn-spinner" aria-hidden="true"></span>
                    產生勾選文件
                  </button>
                  <p
                    v-if="overviewMissing.length || !checkedOverview.length"
                    class="text-sm text-amber-900"
                  >
                    <template v-if="overviewMissing.includes('日期格式')">
                      日期不是有效的民國日期。
                    </template>
                    <template v-else-if="overviewMissing.length"
                      >請先填寫：
                      <button
                        v-for="key in overviewMissing"
                        :key="key"
                        type="button"
                        class="focus-control mr-2 underline"
                        @click="focusOverviewField(key)"
                      >
                        {{ key }}
                      </button>
                    </template>
                    <template v-else>請勾選至少一份文件。</template>
                  </p>
                </div>
                <p
                  v-if="overviewMessage"
                  class="mt-3 rounded-control px-3 py-2 text-sm leading-6"
                  :class="
                    overviewTone === 'ok'
                      ? 'bg-emerald-50 text-emerald-950'
                      : 'bg-amber-50 text-amber-950'
                  "
                  role="status"
                >
                  {{ overviewMessage }}
                </p>
              </div>
            </div>
          </section>
        </div>
        <div class="workbench-sidebar">
          <aside class="workbench-library self-start rounded-2xl border border-edge bg-surface p-4">
            <h2 class="font-semibold">全部範本</h2>
            <p class="mt-2 text-xs text-ink-muted">可用欄位：{{ fieldNames.join('、') }}</p>
            <ul class="mt-3 space-y-3">
              <li v-for="item in contexts" :key="item.id">
                <button
                  class="btn-ghost text-left text-sm text-accent-ink hover:underline"
                  :disabled="!canGenerateStep(item.stepId!)"
                  @click="produceOne(item.stepId!, item.templateId)"
                >
                  {{ item.stepTitle }}：{{ displayTemplateName(item.fileName) }}
                </button>
              </li>
            </ul>
          </aside>
          <section
            id="parallel-work"
            ref="parallelRegion"
            role="region"
            tabindex="-1"
            aria-labelledby="parallel-work-title"
            class="parallel-work focus-control rounded-2xl border border-edge bg-surface p-4"
          >
            <h2 id="parallel-work-title" class="font-semibold text-ink-strong">可同步作業區</h2>
            <p class="mt-2 text-sm text-ink">需要前置資料的作業，請確認備齊後再進行</p>
            <p class="mt-2 text-xs text-ink-muted">
              「本次已處理」僅為本次手動註記，非系統驗證或法定程序完成；離開後清除。
            </p>
            <p v-if="parallelWork.length === 0" class="mt-4 text-sm text-ink-muted">
              此情境組合沒有可同步作業
            </p>
            <ol v-else class="mt-4 space-y-4" aria-label="可同步作業清單">
              <li
                v-for="step in parallelWork"
                :key="step.id"
                class="parallel-work-item min-w-0 border-t border-edge pt-3"
              >
                <label class="mb-2 inline-flex cursor-pointer items-center gap-2 text-sm text-ink">
                  <input
                    v-model="handledSteps"
                    type="checkbox"
                    :value="step.id"
                    :aria-label="`${step.title ?? step.body}：本次已處理`"
                    class="focus-control h-4 w-4"
                  />
                  本次已處理
                </label>
                <details>
                  <summary class="focus-control cursor-pointer font-semibold text-ink">
                    {{ step.title ?? step.body }}
                  </summary>
                  <ul v-if="step.items?.length" class="mt-3 list-disc pl-5 text-sm">
                    <li v-for="(item, index) in step.items" :key="index">{{ item }}</li>
                  </ul>
                  <p
                    v-if="step.note"
                    class="mt-3 rounded-control bg-amber-100 p-3 text-sm text-amber-950"
                  >
                    {{ step.note }}
                  </p>
                  <button
                    type="button"
                    class="btn-ghost mt-3 text-sm text-accent-ink"
                    @click="printSop(step)"
                  >
                    列印 SOP
                  </button>
                  <WorkbenchStepFields
                    :fields="localFields(step.id)"
                    :date-override="stepDateOverrides[step.id]"
                    :ownership="ownership"
                    :step-id="step.id"
                    :step-numbers="stepNumbers"
                    :values="values"
                    :definitions="category.fields"
                    :prefix="`parallel-${step.id}`"
                    :missing="stepMissing(step.id)"
                    :missing-hint="parallelHints.get(step.id)"
                    :templates="templatesFor(step)"
                    :photo-cells="photoCells"
                    :busy="busy || photoProcessing.size > 0 || aliasConflicts.length > 0"
                    :message="messageStepId === step.id ? message : ''"
                    :message-tone="messageTone"
                    @update="setField"
                    @update-date-override="setStepDateOverride(step.id, $event)"
                    @focus-field="focusField($event, step.id)"
                    @generate="(id) => produceOne(step.id, id)"
                    @generate-all="
                      produceStep(
                        step.id,
                        step.templateIds,
                        visibleSteps.findIndex((item) => item.id === step.id),
                      )
                    "
                  >
                    <template #photos="{ templateId }">
                      <PhotoBlockFields
                        v-if="photoCells[templateId]"
                        :template-id="templateId"
                        :cells="photoCells[templateId]!"
                        :fields="photoFieldsByTemplate[templateId]"
                        :draft="photoDrafts[templateId]"
                        :busy="busy || photoProcessing.size > 0 || aliasConflicts.length > 0"
                        @update="setPhotoDraft(templateId, $event)"
                        @processing="setPhotoProcessing"
                      />
                    </template>
                  </WorkbenchStepFields>
                </details>
              </li>
            </ol>
          </section>
        </div>
      </div>
    </div>
  </Transition>

  <div v-else-if="!categories.ready">
    <p class="text-sm text-ink-muted">正在讀取案件範本。</p>
  </div>

  <div v-else>
    <PageIntro
      eyebrow="案件範本"
      title="找不到這個案件範本"
      description="這個案件範本不存在，或已經刪除。請回到列表重新選擇。"
    />
    <EmptyState title="沒有對應的工作台" description="案件範本可能已刪除，或連結不完整。">
      <RouterLink to="/categories" class="btn-primary"> 回到案件範本 </RouterLink>
    </EmptyState>
  </div>
</template>

<style>
@media print {
  body:has(#sop-print) > :not(#sop-print) {
    display: none !important;
  }
  #sop-print,
  #sop-print * {
    visibility: visible !important;
  }
  #sop-print {
    display: block !important;
    position: absolute;
    inset: 0;
    padding: 2cm;
    color: black;
    background: white;
  }
  #sop-print h1 {
    font-size: 24pt;
    margin-bottom: 1cm;
  }
  #sop-print p {
    margin-top: 1cm;
    white-space: pre-wrap;
  }
}
</style>
