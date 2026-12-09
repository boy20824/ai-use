<script setup lang="ts">
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import SplitterSourcePreview from '@/components/SplitterSourcePreview.vue'
import PageIntro from '@/components/PageIntro.vue'
import {
  batch,
  checkDimensions,
  clampCrop,
  cropLimit,
  cropWidth,
  autoCuts,
  forcedCuts,
  readDimensions,
  LIMITS,
  makeZip,
  moveCrop,
  moveCut,
  pad,
  reorder,
  slices,
  type CropSide,
  type Source,
} from '@/splitter/core'
import { createDocx, DOCX_MIME, docxFilename, victimNameError } from '@/splitter/docx'
import {
  cellSize,
  chooseGrid,
  imageScaleLimit,
  orientationFor,
  ORIGINAL_LAYOUT,
  pagesNeeded,
  summarizeSliceFit,
  type PerPage,
} from '@/splitter/layout'
import { createPreviewRenderer, type PreviewState, type PreviewTarget } from '@/splitter/preview'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, watchPostEffect } from 'vue'

const victimName = ref('')
const nameError = computed(() => victimNameError(victimName.value))
const wordHint = computed(
  () => nameError.value || (!images.value.length ? '請先加入圖片並完成切割。' : ''),
)
const wordProgress = ref('')
const images = shallowRef<Source[]>([])
const selected = ref<number>()
const current = computed(() => images.value.find((image) => image.id === selected.value))
const currentWidth = computed(() => (current.value ? cropWidth(current.value) : 0))
const perPage = ref<PerPage>(ORIGINAL_LAYOUT.perPage)
const layout = computed(() => ({
  perPage: perPage.value,
  orientation: orientationFor(perPage.value),
}))
const orientationLabels = { landscape: '橫式', portrait: '直式' }
const pageOptions = [3, 4] as const
const cropLabels = { cropLeft: '左側裁掉 px', cropRight: '右側裁掉 px' }
const sliceSizes = computed(() =>
  images.value.flatMap((image) => {
    const width = cropWidth(image)
    return slices(image.height, image.cuts).map(({ start, end }) => ({
      width,
      height: end - start,
    }))
  }),
)
const wordSummary = computed(() => {
  const sizes = sliceSizes.value
  const settings = layout.value
  const grid = chooseGrid(settings.perPage, settings.orientation, sizes)
  const print = summarizeSliceFit(sizes, cellSize(settings, grid), imageScaleLimit(settings))
  if (!print) return
  const originalPages = pagesNeeded(sizes.length, ORIGINAL_LAYOUT.perPage)
  const pages = pagesNeeded(sizes.length, settings.perPage)
  return { grid, pages, originalPages, saved: originalPages - pages, ...print }
})
const busy = ref(false)
const error = ref('')
const status = ref('尚未加入圖片')
const input = ref<HTMLInputElement>()
const sliceCanvases = ref<HTMLCanvasElement[]>([])
const previewState = ref<PreviewState>('empty')
const previewMessage = ref('')
const preview = createPreviewRenderer((state, message) => {
  previewState.value = state
  previewMessage.value = message
  if (state === 'ready' || state === 'error') void nextTick(fadeDrawn)
})
watchPostEffect(() => {
  const image = current.value
  const targets: PreviewTarget[] = []
  if (image) {
    for (const canvas of sliceCanvases.value) {
      targets.push({
        canvas,
        start: Number(canvas.dataset.start),
        end: Number(canvas.dataset.end),
        maxWidth: 100,
        maxHeight: 320,
      })
    }
  }
  preview.update(image, targets)
})
let alive = true
let serial = 0
let generation = 0
const downloadUrls = new Set<string>()
const timers = new Set<ReturnType<typeof setTimeout>>()
function releaseDownloads() {
  for (const timer of timers) clearTimeout(timer)
  timers.clear()
  for (const url of downloadUrls) URL.revokeObjectURL(url)
  downloadUrls.clear()
}
// Motion only: nothing here touches files, cuts or exports.
const dragging = ref(false)
const dropped = ref(false)
let dragDepth = 0
let droppedTimer: ReturnType<typeof setTimeout> | undefined
const staggerStep = (index: number) => Math.min(index, 5)
const statusEl = ref<HTMLElement>()
const summaryEl = ref<HTMLElement>()
const summaryKey = computed(() => (wordSummary.value ? JSON.stringify(wordSummary.value) : ''))
function hasFiles(event: DragEvent) {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}
function dragEnter(event: DragEvent) {
  if (busy.value || !hasFiles(event)) return
  dragDepth++
  dragging.value = true
}
function dragOver(event: DragEvent) {
  if (!busy.value && hasFiles(event)) dragging.value = true
}
function dragLeave() {
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) dragging.value = false
}
function endDrag() {
  const wasDragging = dragging.value
  dragDepth = 0
  dragging.value = false
  if (!wasDragging) return
  dropped.value = true
  clearTimeout(droppedTimer)
  droppedTimer = setTimeout(() => (dropped.value = false), 520)
}
function replay(element?: HTMLElement) {
  if (!element) return
  element.classList.remove('is-swap')
  void element.offsetWidth
  element.classList.add('is-swap')
}
watch(status, () => replay(statusEl.value), { flush: 'post' })
watch(summaryKey, () => replay(summaryEl.value), { flush: 'post' })
// Thumbnails fade in once they are drawn, not while still blank.
function fadeDrawn() {
  if (previewState.value !== 'ready' && previewState.value !== 'error') return
  for (const canvas of sliceCanvases.value)
    if (canvas.width && !canvas.hasAttribute('data-faded')) canvas.setAttribute('data-faded', '')
}
watch(
  selected,
  () => {
    for (const canvas of sliceCanvases.value) canvas.removeAttribute('data-faded')
  },
  { flush: 'post' },
)
onBeforeUnmount(() => {
  clearTimeout(droppedTimer)
  alive = false
  generation++
  preview.dispose()
  releaseDownloads()
})
async function addFiles(files: File[]) {
  if (busy.value || !alive) return
  busy.value = true
  releaseDownloads()
  error.value = ''
  const token = ++generation
  try {
    for (const file of files) {
      if (!alive || token !== generation) return
      try {
        if (file.size > LIMITS.fileBytes) throw new Error('單檔不得超過 200 MiB。')
        const { width, height } = await readDimensions(file)
        checkDimensions(width, height)
        if (!alive || token !== generation) return
        const image: Source = {
          id: ++serial,
          name: file.name,
          file,
          width,
          height,
          cuts: autoCuts(width, height),
        }
        images.value = [...images.value, image]
        selected.value ??= image.id
      } catch (cause) {
        if (alive)
          error.value += `${file.name}：${cause instanceof Error ? cause.message : '無法解碼圖片。'}\n`
      }
    }
    if (alive) status.value = `已加入 ${images.value.length} 張；依下列編號由上到下處理。`
  } catch (cause) {
    if (alive) error.value = cause instanceof Error ? cause.message : '無法加入圖片。'
  } finally {
    if (alive && token === generation) busy.value = false
  }
}
function choose(event: Event) {
  const target = event.target as HTMLInputElement
  void addFiles(Array.from(target.files ?? []))
  target.value = ''
}
function drop(event: DragEvent) {
  endDrag()
  void addFiles(Array.from(event.dataTransfer?.files ?? []))
}
function move(index: number, offset: number) {
  if (busy.value) return
  releaseDownloads()
  images.value = reorder(images.value, index, index + offset)
}
const pendingRemove = ref<number | null>(null)
function confirmRemove() {
  if (pendingRemove.value === null) return
  remove(pendingRemove.value)
  pendingRemove.value = null
}
function remove(id: number) {
  if (busy.value) return
  images.value = images.value.filter((item) => item.id !== id)
  if (selected.value === id) selected.value = images.value[0]?.id
  releaseDownloads()
}
function adjust(index: number, value: number) {
  if (busy.value || !current.value) return
  const image = current.value
  const cuts = moveCut(image.cuts, index, value, image.height)
  if (cuts[index] === image.cuts[index]) return
  images.value = images.value.map((item) => (item.id === image.id ? { ...item, cuts } : item))
  releaseDownloads()
}
function reset() {
  if (!current.value || busy.value) return
  releaseDownloads()
  const id = current.value.id
  images.value = images.value.map((item) =>
    item.id === id ? { ...item, cuts: autoCuts(item.width, item.height) } : item,
  )
}
function toggleCut(id: number, cut: boolean) {
  if (busy.value) return
  releaseDownloads()
  images.value = images.value.map((item) =>
    item.id === id ? { ...item, cuts: cut ? forcedCuts(item.width, item.height) : [] } : item,
  )
}
function applyCrop(crop: ReturnType<typeof clampCrop>, all = false) {
  if (!current.value || busy.value) return
  const id = current.value.id
  releaseDownloads()
  images.value = images.value.map((image) =>
    all || image.id === id ? { ...image, ...clampCrop({ ...image, ...crop }) } : image,
  )
}
function editCrop(side: CropSide, event: Event) {
  if (!current.value || busy.value) return
  const input = event.target as HTMLInputElement
  const crop = moveCrop(current.value, side, input.valueAsNumber)
  input.value = String(crop[side])
  if (crop[side] !== (current.value[side] ?? 0)) applyCrop(crop)
}
function save(bytes: Uint8Array<ArrayBuffer> | Blob, name: string, type: string) {
  if (!alive) return
  const url = URL.createObjectURL(bytes instanceof Blob ? bytes : new Blob([bytes], { type }))
  downloadUrls.add(url)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  const timer = setTimeout(() => {
    URL.revokeObjectURL(url)
    downloadUrls.delete(url)
    timers.delete(timer)
  }, 30000)
  timers.add(timer)
}
async function exportImages(mode: 'zip' | 'all' | number) {
  if (busy.value || !current.value) return
  busy.value = true
  error.value = ''
  releaseDownloads()
  const token = ++generation
  const active = () => alive && token === generation
  const snapshot = images.value.map((image) => ({ ...image, cuts: [...image.cuts] }))
  const chosen = snapshot.findIndex((image) => image.id === selected.value)
  status.value = '依圖片順序產生 PNG 中…'
  try {
    if (mode === 'zip') {
      const zip = await makeZip(snapshot, active)
      if (zip && active()) save(new Uint8Array(zip), '詐騙訊息切割截圖.zip', 'application/zip')
    } else if (mode === 'all') {
      await batch(snapshot, active, async (path, png) => {
        if (active()) save(png, path.replace('/', '-'), 'image/png')
      })
    } else {
      await batch(
        snapshot,
        active,
        async (path, png) => {
          if (active()) save(png, path.replace('/', '-'), 'image/png')
        },
        undefined,
        { imageIndex: chosen, sliceIndex: mode },
      )
    }
    if (active()) status.value = '已產生下載。若瀏覽器阻擋多檔下載，請下載 ZIP 或逐片點選。'
  } catch (cause) {
    releaseDownloads()
    if (active()) {
      status.value = '產生失敗，已清除暫存下載連結。'
      error.value = `產生失敗，可能記憶體不足；請改用逐片 PNG、減少本次圖片，或將來源轉存為 PNG 後重試。${cause instanceof Error ? cause.message : ''}`
    }
  } finally {
    if (active()) busy.value = false
  }
}
async function exportWord() {
  if (busy.value || wordHint.value) return
  busy.value = true
  error.value = ''
  releaseDownloads()
  const token = ++generation
  const active = () => alive && token === generation
  const snapshot = images.value.map((image) => ({ ...image, cuts: [...image.cuts] }))
  const name = victimName.value.trim()
  const total = snapshot.reduce((sum, image) => sum + image.cuts.length + 1, 0)
  wordProgress.value = `已處理第 0/${total} 張`
  status.value = '正在產出 Word…'
  try {
    const bytes = await createDocx({
      name,
      total,
      layout: layout.value,
      active,
      images: (append) =>
        batch(snapshot, active, async (_path, png) => {
          await append(new Uint8Array(await png.arrayBuffer()))
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
        }),
      onProgress: (processed, count) => {
        if (active()) wordProgress.value = `已處理第 ${processed}/${count} 張`
      },
    })
    if (active()) {
      save(bytes, docxFilename(name), DOCX_MIME)
      status.value = 'Word 已產生下載。'
    }
  } catch {
    if (active()) {
      releaseDownloads()
      status.value = 'Word 產出失敗。'
      error.value =
        '無法產出 Word，可能是範本讀取失敗或記憶體不足。請稍後重試、減少本次圖片，或改用 PNG／ZIP 下載；若持續失敗請聯絡管理員。'
    }
  } finally {
    if (active()) {
      busy.value = false
      wordProgress.value = ''
    }
  }
}
</script>

<template>
  <ConfirmDialog
    tone="danger"
    v-if="pendingRemove !== null"
    title="移除圖片"
    @confirm="confirmRemove"
    @cancel="pendingRemove = null"
  >
    將移除「{{
      images.find((image) => image.id === pendingRemove)?.name
    }}」及其切割設定，需要時須重新加入圖片。
  </ConfirmDialog>
  <section class="splitter-page" :aria-busy="busy">
    <PageIntro
      class="mx-sec"
      style="--s: 0"
      title="詐騙訊息切割截圖"
      description="多張長截圖，依序切成方便檢視的 PNG。所有圖片僅於本機瀏覽器處理，不上傳、不儲存。"
    />
    <div class="splitter-note mx-sec" style="--s: 1">
      預設每片 1792 個來源像素，末片保留實際高度；預設保留原寬，也可左右裁切。PNG
      不縮放、不補白，不避開訊息。 可拖動切線，或聚焦切線以方向鍵調整
      1px（Shift：10px，Home／End：可用範圍邊界）。
    </div>
    <div
      class="splitter-upload mx-sec"
      :class="{ 'is-dragover': dragging, 'is-dropped': dropped }"
      style="--s: 2"
      @dragenter="dragEnter"
      @dragover.prevent="dragOver"
      @dragleave="dragLeave"
      @drop.prevent="drop"
    >
      <button class="btn-primary" :disabled="busy" @click="input?.click()">選擇多張圖片</button>
      <input
        ref="input"
        class="sr-only"
        type="file"
        multiple
        accept="image/png,image/jpeg"
        aria-label="加入 PNG 或 JPEG 圖片"
        :disabled="busy"
        @change="choose"
      />
      <p>或將多張 PNG／JPEG 拖放到這裡；新增圖片會接在清單末尾。</p>
      <small
        >單檔上限 200
        MiB；不限制圖片張數、合計容量或像素。逐張裁切處理，但瀏覽器解碼器可能仍在內部解碼整張圖片。
        PNG 為無壓縮輸出；ZIP 會保留全部編碼結果並在記憶體組合封存，可能耗盡記憶體。大圖建議逐片下載
        PNG。</small
      >
    </div>
    <p ref="statusEl" role="status" class="splitter-status mx-sec" style="--s: 3">
      {{ status }}
    </p>
    <p v-if="error" role="alert" class="splitter-error">{{ error }}</p>
    <div class="splitter-actions mx-sec" style="--s: 4">
      <button
        class="btn-primary mx-sheen"
        :disabled="busy || !images.length"
        @click="exportImages('zip')"
      >
        依序下載 ZIP<span class="mx-gloss" aria-hidden="true"></span>
      </button>
      <button
        class="btn-secondary mx-sheen"
        :disabled="busy || !images.length"
        @click="exportImages('all')"
      >
        依序下載所有 PNG<span class="mx-gloss" aria-hidden="true"></span>
      </button>
    </div>
    <div class="splitter-word data-panel mx-sec" style="--s: 5">
      <label for="splitter-victim-name">被害人姓名（必填）</label>
      <input
        id="splitter-victim-name"
        v-model="victimName"
        type="text"
        maxlength="50"
        required
        autocomplete="off"
        :disabled="busy"
        :aria-invalid="!!nameError"
        aria-describedby="splitter-word-hint"
      />
      <fieldset class="splitter-options" :disabled="busy">
        <legend>版面</legend>
        <fieldset class="splitter-choice">
          <legend>每頁張數</legend>
          <label v-for="count in pageOptions" :key="count">
            <input v-model="perPage" type="radio" name="splitter-per-page" :value="count" />
            {{ count }} 張{{ count === 3 ? '（原版）' : '' }}
          </label>
        </fieldset>
      </fieldset>
      <div v-if="wordSummary" ref="summaryEl" class="splitter-word-summary" aria-live="polite">
        <p>每頁 {{ wordSummary.grid.cols }} 欄 × {{ wordSummary.grid.rows }} 列</p>
        <p>
          預計 {{ wordSummary.pages }} 頁（原版 {{ wordSummary.originalPages }} 頁，省
          {{ wordSummary.saved }} 頁）
        </p>
        <p>縮放比例最小的切片約 {{ Math.round(wordSummary.dpi) }} dpi。</p>
        <p v-if="wordSummary.heightTip">
          建議把切片高度調整為約 {{ wordSummary.heightTip.height }} px，可讓每張圖再放大約
          {{ wordSummary.heightTip.percent }}%
        </p>
        <p v-if="wordSummary.dpi < 110">文字可能偏小，建議調小切片高度或裁掉左右空白。</p>
      </div>
      <button
        class="btn-primary mx-sheen"
        :disabled="busy || !!wordHint"
        :aria-busy="busy"
        @click="exportWord"
      >
        <span v-if="busy" class="btn-spinner" aria-hidden="true"></span>
        產出 Word<span class="mx-gloss" aria-hidden="true"></span>
      </button>
      <p id="splitter-word-hint">
        每頁依序放置 {{ perPage }} 張切片，使用 A4 {{ orientationLabels[layout.orientation] }}。
        {{ wordHint || '姓名僅用於本機產出 Word。' }}
      </p>
      <p v-if="wordProgress" role="status">{{ wordProgress }}</p>
    </div>
    <div v-if="images.length" class="splitter-layout">
      <aside class="splitter-list data-panel" aria-label="圖片處理順序">
        <h2>圖片順序</h2>
        <ol>
          <li
            v-for="(image, index) in images"
            :key="image.id"
            :data-source="image.name"
            :style="{ '--i': staggerStep(index) }"
          >
            <button
              class="splitter-select"
              :aria-pressed="selected === image.id"
              :disabled="busy"
              @click="selected = image.id"
            >
              {{ pad(index) }} · {{ image.name
              }}<small
                >{{ image.width }} × {{ image.height }}px · {{ image.cuts.length + 1 }} 片</small
              >
            </button>
            <div class="splitter-actions">
              <button
                class="btn-secondary"
                :aria-label="`上移 ${image.name}`"
                :disabled="busy || index === 0"
                @click="move(index, -1)"
              >
                上移
              </button>
              <button
                class="btn-secondary"
                :aria-label="`下移 ${image.name}`"
                :disabled="busy || index === images.length - 1"
                @click="move(index, 1)"
              >
                下移
              </button>
              <button
                class="btn-secondary"
                :aria-label="`移除 ${image.name}`"
                :disabled="busy"
                @click="pendingRemove = image.id"
              >
                移除
              </button>
              <label class="splitter-cut-toggle">
                <input
                  type="checkbox"
                  :checked="image.cuts.length > 0"
                  :disabled="
                    busy || (!image.cuts.length && !forcedCuts(image.width, image.height).length)
                  "
                  :aria-label="`切割 ${image.name}`"
                  @change="toggleCut(image.id, ($event.target as HTMLInputElement).checked)"
                />
                切割
              </label>
            </div>
          </li>
        </ol>
      </aside>
      <div v-if="current" class="splitter-workspace">
        <div class="splitter-actions">
          <h2>{{ current.name }}</h2>
          <button class="btn-secondary" :disabled="busy" @click="reset">重設為 1792px</button>
        </div>
        <p>
          原圖以原尺寸顯示，超過可用寬度才縮小；可捲動查看完整圖片，輸出保留來源像素。ZIP
          路徑：圖片編號／切片編號.png。
        </p>
        <fieldset class="splitter-options splitter-crop" :disabled="busy">
          <legend>左右裁切</legend>
          <div v-for="(label, side) in cropLabels" :key="side" class="splitter-crop-control">
            <label :id="`splitter-label-${side}`" :for="`splitter-${side}`">{{ label }}</label>
            <input
              :id="`splitter-${side}`"
              type="number"
              min="0"
              :max="cropLimit(current, side)"
              step="1"
              :value="current[side] ?? 0"
              @change="editCrop(side, $event)"
            />
            <input
              type="range"
              :aria-labelledby="`splitter-label-${side}`"
              min="0"
              :max="cropLimit(current, side)"
              step="1"
              :value="current[side] ?? 0"
              @input="editCrop(side, $event)"
            />
          </div>
          <div class="splitter-actions">
            <button class="btn-secondary" @click="applyCrop({ cropLeft: 0, cropRight: 0 })">
              重設裁切
            </button>
            <button
              class="btn-secondary"
              :disabled="images.length < 2"
              @click="applyCrop(clampCrop(current), true)"
            >
              套用到全部圖片
            </button>
          </div>
        </fieldset>
        <p
          class="splitter-preview-status"
          :data-state="previewState"
          :role="previewState === 'error' ? 'alert' : 'status'"
        >
          {{ previewMessage }}
        </p>
        <SplitterSourcePreview :source="current" :disabled="busy" @adjust="adjust" />
        <h2>切片預覽與尺寸</h2>
        <ol class="splitter-slices">
          <li
            v-for="(slice, index) in slices(current.height, current.cuts)"
            :key="index"
            :style="{ '--i': staggerStep(index) }"
          >
            <div
              class="splitter-thumbnail"
              :style="{ aspectRatio: `${currentWidth} / ${slice.end - slice.start}` }"
            >
              <canvas
                ref="sliceCanvases"
                role="img"
                :aria-label="`切片 ${index + 1} 預覽`"
                :data-start="slice.start"
                :data-end="slice.end"
                >切片 {{ index + 1 }} 預覽</canvas
              >
            </div>
            <div>
              <strong>{{ pad(index) }}.png</strong>
              <p>{{ currentWidth }} × {{ slice.end - slice.start }}px</p>
              <small>來源列 [{{ slice.start }}, {{ slice.end }})</small>
            </div>
            <button
              class="btn-secondary mx-sheen"
              :disabled="busy"
              :aria-label="`下載 PNG（切片 ${index + 1}）`"
              @click="exportImages(index)"
            >
              下載 PNG<span class="mx-gloss" aria-hidden="true"></span>
            </button>
          </li>
        </ol>
      </div>
    </div>
  </section>
</template>

<style scoped>
.splitter-word {
  padding: 16px;
  line-height: 1.8;
}
.splitter-word input[type='text'],
.splitter-crop input[type='number'] {
  border: 1px solid var(--color-edge);
  border-radius: 4px;
  padding: 8px;
  margin: 8px;
  max-width: 100%;
}
.splitter-options {
  border: 1px solid var(--color-edge);
  border-radius: 4px;
  padding: 0 12px 8px;
  margin: 8px 0;
  min-width: 0;
}
.splitter-options > legend {
  padding: 0 4px;
  font-weight: 600;
}
.splitter-choice {
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0 8px;
}
.splitter-choice label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 6px;
  min-height: 44px;
  min-width: 44px;
}
.splitter-word-summary {
  margin: 8px 0;
}
.splitter-crop-control {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0 8px;
}
.splitter-crop-control input {
  min-height: 44px;
}
.splitter-crop input[type='number'] {
  width: 7em;
  margin: 4px 0;
}
.splitter-crop-control input[type='range'] {
  flex: 1 1 120px;
  min-width: 0;
}

.splitter-note,
.splitter-upload {
  padding: 18px;
  border: 1px solid var(--color-edge);
  border-radius: 8px;
  background: white;
  margin-bottom: 16px;
  line-height: 1.8;
}
.splitter-note {
  background: var(--color-accent-soft);
}
.splitter-upload {
  border-style: dashed;
  text-align: center;
}
.splitter-upload small,
.splitter-workspace > p,
.splitter-slices small {
  color: var(--color-ink-muted);
  font-size: 12px;
}
.splitter-status {
  margin: 12px 0;
  font-size: 14px;
}
.splitter-error {
  white-space: pre-wrap;
  color: var(--color-tone-danger-ink);
}
.splitter-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 10px 0;
}
.splitter-actions button,
.splitter-slices button {
  min-height: 44px;
}
.splitter-layout {
  display: grid;
  grid-template-columns: 280px minmax(0, 1fr);
  gap: 20px;
  margin-top: 20px;
  align-items: start;
}
.splitter-list h2 {
  padding: 16px;
}
.splitter-list li {
  padding: 12px;
  border-top: 1px solid var(--color-edge);
}
.splitter-select {
  width: 100%;
  text-align: left;
  overflow-wrap: anywhere;
  padding: 8px;
  border-radius: 4px;
}
.splitter-select[aria-pressed='true'] {
  background: var(--color-accent-soft);
  color: var(--color-accent);
}
.splitter-cut-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 6px;
}
.splitter-select small {
  display: block;
}
.splitter-workspace {
  min-width: 0;
}
.splitter-workspace h2 {
  overflow-wrap: anywhere;
  font-weight: 600;
}
.splitter-slices {
  display: grid;
  gap: 12px;
  margin-top: 12px;
}
.splitter-slices li {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: center;
  padding: 16px;
  background: white;
  border: 1px solid var(--color-edge);
  border-radius: 8px;
}
.splitter-slices li > div:nth-child(2) {
  flex: 1;
}
.splitter-thumbnail {
  width: 100px;
  max-height: 320px;
  overflow: hidden;
  position: relative;
  background: var(--color-canvas);
}
.splitter-thumbnail canvas {
  display: block;
  width: 100%;
  height: 100%;
}
@media (max-width: 767px) {
  .splitter-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .splitter-thumbnail {
    width: 64px;
  }
}

/* Motion layer: transform/opacity only, all of it inside no-preference. */
.splitter-upload {
  position: relative;
  isolation: isolate;
}
.splitter-upload::before,
.splitter-upload::after {
  content: '';
  position: absolute;
  inset: -1px;
  border-radius: 8px;
  pointer-events: none;
  opacity: 0;
}
.splitter-upload::before {
  z-index: -1;
  background: var(--color-surface-muted);
}
.splitter-upload::after {
  border: 1.5px dashed var(--color-ink-strong);
}
.mx-sheen {
  position: relative;
  isolation: isolate;
}
.mx-gloss {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
}
.mx-gloss::after {
  content: '';
  position: absolute;
  inset: 0;
  opacity: 0;
  transform: translateX(-120%);
  background: linear-gradient(
    105deg,
    transparent 30%,
    rgb(255 255 255 / 0.38) 50%,
    transparent 70%
  );
}
.btn-secondary .mx-gloss::after {
  background: linear-gradient(105deg, transparent 30%, rgb(25 45 59 / 0.07) 50%, transparent 70%);
}
.splitter-page button {
  position: relative;
}
.splitter-page button::before {
  content: '';
  position: absolute;
  inset: -5px;
  border-radius: 10px;
  pointer-events: none;
  opacity: 0;
  border: 3px solid color-mix(in srgb, var(--color-focus) 22%, transparent);
}
.splitter-select::after {
  content: '';
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 2px;
  border-radius: 2px;
  background: var(--color-ink-strong);
  pointer-events: none;
  opacity: 0;
  transform: scaleY(0);
}
.splitter-select[aria-pressed='true']::after {
  opacity: 1;
  transform: scaleY(1);
}

@media (prefers-reduced-motion: no-preference) {
  /* Page sections rise in one after another. */
  .splitter-page > .mx-sec {
    animation: mx-up 300ms var(--ease-out-soft) calc(var(--s) * 50ms) backwards;
  }
  /* Drop zone: hover tint, dark dashed breathing while a file is dragged over. */
  .splitter-upload::before,
  .splitter-upload::after {
    transition: opacity 220ms var(--ease-out-soft);
  }
  .splitter-upload:hover::before {
    opacity: 0.45;
  }
  .splitter-upload.is-dragover::before {
    opacity: 1;
  }
  .splitter-upload.is-dragover::after {
    opacity: 1;
    animation: mx-breathe 1600ms ease-in-out infinite;
  }
  .splitter-upload > .btn-primary {
    transition-property: color, background-color, border-color, opacity, transform;
    transition-duration: 150ms, 150ms, 150ms, 150ms, 220ms;
  }
  .splitter-upload.is-dragover > .btn-primary {
    transform: translateY(-2px);
  }
  .splitter-upload.is-dropped::before {
    animation: mx-receive 520ms var(--ease-out-soft);
  }
  /* Image list and slice rows fade in one by one (stagger stops at the 6th). */
  .splitter-list li {
    animation: mx-up 280ms var(--ease-out-soft) calc(var(--i) * 60ms + 120ms) backwards;
  }
  .splitter-slices li {
    animation: mx-up 280ms var(--ease-out-soft) calc(var(--i) * 90ms + 160ms) backwards;
  }
  .splitter-select::after {
    transition:
      transform 220ms var(--ease-out-soft),
      opacity 160ms ease;
  }
  .splitter-thumbnail canvas:not([data-faded]) {
    opacity: 0;
  }
  .splitter-thumbnail canvas[data-faded] {
    animation: mx-thumb 360ms var(--ease-out-soft) calc(var(--i, 0) * 90ms + 240ms) backwards;
  }
  .is-swap {
    animation: mx-swap 240ms var(--ease-out-soft);
  }
  /* Buttons keep their colour transitions; opacity and transform are added to the list. */
  .splitter-page :is(.btn-primary, .btn-secondary) {
    transition-property: color, background-color, border-color, opacity, transform;
    transition-duration: 150ms, 150ms, 150ms, 200ms, 140ms;
  }
  .splitter-select:active:not(:disabled) {
    transform: scale(0.985);
  }
  .mx-sheen:is(:hover, :focus-visible):not(:disabled) .mx-gloss::after {
    animation: mx-sheen 720ms var(--ease-out-soft) 1;
  }
  .btn-primary.mx-sheen:hover:not(:disabled, :active) {
    transform: translateY(-1px);
  }
  .mx-sheen:active:not(:disabled) {
    transform: scale(0.97);
  }
  /* Processing: the existing disabled state and spinner stay; the label breathes softly. */
  .splitter-page[aria-busy='true']
    .splitter-word
    > .btn-primary[aria-busy='true']
    .mx-gloss::after {
    transform: none;
    background: linear-gradient(
      105deg,
      transparent 20%,
      rgb(255 255 255 / 0.22) 50%,
      transparent 80%
    );
    animation: mx-busy 1400ms ease-in-out infinite;
  }
  .splitter-page button:focus-visible::before {
    animation: mx-ring 260ms var(--ease-out-soft) forwards;
  }
}
@media (prefers-reduced-motion: reduce) {
  .splitter-upload.is-dragover::before,
  .splitter-upload.is-dragover::after,
  .splitter-page button:focus-visible::before {
    opacity: 1;
  }
}
@keyframes mx-up {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
}
@keyframes mx-thumb {
  from {
    opacity: 0;
    transform: scale(0.97);
  }
}
@keyframes mx-swap {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
}
@keyframes mx-breathe {
  0%,
  100% {
    opacity: 0.55;
  }
  50% {
    opacity: 1;
  }
}
@keyframes mx-receive {
  from {
    opacity: 1;
  }
  to {
    opacity: 0;
  }
}
@keyframes mx-sheen {
  from {
    opacity: 1;
    transform: translateX(-120%);
  }
  to {
    opacity: 1;
    transform: translateX(120%);
  }
}
@keyframes mx-busy {
  0%,
  100% {
    opacity: 0;
  }
  50% {
    opacity: 1;
  }
}
@keyframes mx-ring {
  from {
    opacity: 0;
    transform: scale(1.06);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}
</style>
