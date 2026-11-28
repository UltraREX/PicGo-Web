<script setup lang="ts">
import { NAlert, NButton } from 'naive-ui';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { reportSessionExpired, requestData } from '../api/client.js';
import type { ImageRecord, LinkFormat, UploadResult, UploadSuccess } from '../api/types.js';
import { copyText, formatImageLink, linkFormatOptions } from '../links.js';

const props = defineProps<{ active: boolean; linkFormat: LinkFormat }>();

interface UploadItem {
  id: number;
  file: File;
  status: 'ready' | 'sending' | 'processing' | 'failed' | 'done';
  progress: number | null;
  error: string;
  retryable: boolean;
  result: UploadSuccess | null;
}

interface UploadResponse {
  data?: UploadResult[];
  error?: { code?: string };
}

const imageExtensions = /\.(png|jpe?g|webp|gif)$/i;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const acceptedImages = '.png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif';
const parallelUploads = 2;
const errors: Record<string, string> = {
  IMAGE_PIXEL_LIMIT: '图片像素数超出服务限制。',
  INVALID_IMAGE: '文件内容不是有效的 PNG、JPEG、WebP 或 GIF 图片。',
  STORAGE_NOT_CONFIGURED: '请先在图床配置中保存腾讯云 COS 设置。',
  QUEUE_FULL: '上传队列已满，请稍后重试。',
  QUEUE_TIMEOUT: '等待上传超时，请稍后重试。',
  UPLOAD_BUSY: '上传服务繁忙，请稍后重试。',
  UPLOAD_TEMP_LIMIT: '服务暂存空间不足，请减少文件数量或稍后重试。',
  UPLOAD_FILE_TOO_LARGE: '文件超过服务的大小限制。',
  UPLOAD_FAILED: '图片上传失败，请检查图床连接后重试。',
  HISTORY_WRITE_FAILED: '图片已写入图床。请使用请求 ID 核对上传记录。',
};

const chooser = ref<HTMLInputElement | null>(null);
const selectedFormat = ref<LinkFormat>(props.linkFormat);
const items = ref<UploadItem[]>([]);
const running = ref(false);
const dragDepth = ref(0);
const selectionNotice = ref('');
const copyNotice = ref('');
const manualLink = ref('');
const recent = ref<ImageRecord[]>([]);
const recentLoading = ref(false);
const recentError = ref(false);
const readyCount = computed(() => items.value.filter((item) => item.status === 'ready').length);
const formatLabel = computed(() => linkFormatOptions.find((option) => option.value === selectedFormat.value)?.label ?? 'URL');
const requests = new Set<XMLHttpRequest>();
let nextId = 1;
let disposed = false;
let sessionExpired = false;
let recentLoaded = false;
let recentRequest: AbortController | undefined;

function isSupportedImage(file: File): boolean {
  return imageTypes.has(file.type.toLowerCase()) || imageExtensions.test(file.name);
}

function addFiles(files: readonly File[]) {
  const accepted = files.filter(isSupportedImage);
  selectionNotice.value = accepted.length < files.length ? '已跳过不支持的文件，仅接受 PNG、JPEG、WebP 和 GIF。' : '';
  for (const file of accepted) {
    items.value.push({ id: nextId++, file, status: 'ready', progress: null, error: '', retryable: true, result: null });
  }
}

function chooseFiles(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  if (input.files) addFiles(Array.from(input.files));
  input.value = '';
}

function enterDropArea(event: DragEvent) {
  if (event.dataTransfer?.types.includes('Files')) dragDepth.value += 1;
}

function dropFiles(event: DragEvent) {
  dragDepth.value = 0;
  if (event.dataTransfer?.files.length) addFiles(Array.from(event.dataTransfer.files));
}

function pasteFiles(event: ClipboardEvent) {
  if (!props.active || event.defaultPrevented || !event.clipboardData) return;
  const editable = event.composedPath().some((node) => node instanceof HTMLElement && (
    node.isContentEditable || node.matches('input, textarea, select, [role="textbox"]')
  ));
  if (editable) return;

  const { files, items: clipboardItems } = event.clipboardData;
  const pasted = files.length ? Array.from(files) : Array.from(clipboardItems)
    .map((item) => item.getAsFile()).filter((file) => file !== null);
  const images = pasted.filter((file) => file.type.startsWith('image/') || imageExtensions.test(file.name));
  if (images.length) {
    event.preventDefault();
    addFiles(images);
  }
}

async function refreshRecent() {
  recentRequest?.abort();
  const request = new AbortController();
  recentRequest = request;
  recentLoading.value = true;
  recentError.value = false;
  try {
    const records = await requestData<ImageRecord[]>('/api/images', { signal: request.signal });
    if (!request.signal.aborted) {
      recent.value = records.slice(0, 5);
      recentLoaded = true;
    }
  } catch {
    if (!request.signal.aborted) recentError.value = true;
  } finally {
    if (recentRequest === request) recentLoading.value = false;
  }
}

function removeItem(item: UploadItem) {
  items.value = items.value.filter((entry) => entry.id !== item.id);
}

function enqueueAgain(item: UploadItem) {
  item.status = 'ready';
  item.progress = null;
  item.error = '';
}

async function copyLink(url: string) {
  const value = formatImageLink(url, selectedFormat.value);
  const copied = await copyText(value);
  copyNotice.value = copied ? '链接已复制。' : '无法访问剪贴板，请选择链接文本后手动复制。';
  manualLink.value = copied ? '' : value;
}

function uploadFile(item: UploadItem): Promise<boolean> {
  item.status = 'sending';
  item.progress = null;
  item.error = '';
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    requests.add(request);

    function fail(message: string, retryable = true) {
      item.status = 'failed';
      item.error = message;
      item.retryable = retryable;
      requests.delete(request);
      resolve(false);
    }

    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) item.progress = Math.round(event.loaded / event.total * 100);
    };
    request.upload.onload = () => {
      item.status = 'processing';
      item.progress = 100;
    };
    request.onload = () => {
      if (request.status === 401) {
        sessionExpired = true;
        reportSessionExpired();
        fail('登录已过期，请重新登录。');
        return;
      }

      const response = request.response as UploadResponse | null;
      const result = response?.data?.[0];
      if (request.status === 200 && result?.success === true && typeof result.url === 'string') {
        item.result = result;
        item.status = 'done';
        requests.delete(request);
        resolve(true);
        return;
      }
      const code = result?.success === false ? result.code : response?.error?.code;
      const requestId = result?.success === false ? result.requestId : undefined;
      const message = (code ? errors[code] : undefined) ?? '上传失败，请检查文件与服务状态后重试。';
      fail(requestId ? `${message} 请求 ID ${requestId}` : message, code !== 'HISTORY_WRITE_FAILED');
    };
    request.onerror = () => fail('连接中断。请先到图片管理确认上传结果，再重试。');
    request.onabort = () => fail('上传已中断。');

    const form = new FormData();
    form.append('files', item.file);
    try {
      request.open('POST', '/api/upload');
      request.responseType = 'json';
      request.send(form);
    } catch {
      fail('无法发送上传请求。');
    }
  });
}

async function startUploads() {
  if (running.value) return;
  const pending = items.value.filter((item) => item.status === 'ready');
  if (!pending.length) return;
  running.value = true;
  const next = pending.values();
  let uploaded = false;

  async function worker() {
    for (const item of next) {
      if (disposed || sessionExpired) return;
      if (items.value.includes(item) && await uploadFile(item)) uploaded = true;
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(parallelUploads, pending.length) }, worker));
    if (uploaded && !disposed && !sessionExpired) void refreshRecent();
  } finally {
    running.value = false;
  }
}

const statusLabels = { ready: '待上传', sending: '正在传输', processing: '图床处理中', failed: '失败', done: '已上传' };

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

watch(() => props.active, (active) => {
  if (active && !recentLoaded && !recentLoading.value) void refreshRecent();
}, { immediate: true });
watch(() => props.linkFormat, (format) => { selectedFormat.value = format; });
onMounted(() => window.addEventListener('paste', pasteFiles));
onBeforeUnmount(() => {
  disposed = true;
  recentRequest?.abort();
  window.removeEventListener('paste', pasteFiles);
  for (const request of requests) request.abort();
});
</script>

<template>
  <section class="panel upload-workspace" aria-labelledby="upload-title">
    <div class="upload-heading">
      <h1 id="upload-title">图片上传</h1>
      <div class="upload-tools">
        <span class="upload-provider">腾讯云 COS</span>
        <div class="format-control">
          <label for="upload-link-format">链接格式</label>
          <select id="upload-link-format" v-model="selectedFormat">
            <option v-for="option in linkFormatOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </div>
      </div>
    </div>

    <div
      class="drop-area"
      :class="{ 'drop-area-active': dragDepth > 0 }"
      @dragenter.prevent="enterDropArea"
      @dragover.prevent
      @dragleave.prevent="dragDepth = Math.max(0, dragDepth - 1)"
      @drop.prevent="dropFiles"
    >
      <span class="drop-icon" aria-hidden="true">↑</span>
      <h2>将图片拖到此处</h2>
      <p>也可以粘贴截图，支持 PNG、JPEG、WebP 和 GIF。</p>
      <input ref="chooser" type="file" :accept="acceptedImages" multiple hidden @change="chooseFiles" />
      <n-button type="primary" color="#155b4d" @click="chooser?.click()">选择图片</n-button>
    </div>
    <n-alert v-if="selectionNotice" type="warning" role="status" class="upload-notice">{{ selectionNotice }}</n-alert>

    <section v-if="items.length" class="upload-queue" aria-labelledby="queue-title">
      <div class="section-heading">
        <h2 id="queue-title">上传队列</h2>
        <n-button type="primary" color="#155b4d" :loading="running" :disabled="!readyCount" @click="startUploads">
          {{ running ? '正在上传' : `上传${readyCount ? ` ${readyCount} 张` : ''}` }}
        </n-button>
      </div>
      <ul class="upload-list">
        <li v-for="item in items" :key="item.id" class="upload-row">
          <div class="upload-row-heading">
            <div class="upload-file">
              <strong>{{ item.file.name }}</strong>
              <span>{{ fileSize(item.file.size) }} · {{ statusLabels[item.status] }}</span>
            </div>
            <div v-if="item.status !== 'sending' && item.status !== 'processing'" class="row-actions">
              <n-button v-if="item.status === 'failed' && item.retryable" text @click="enqueueAgain(item)">重新排队</n-button>
              <n-button text :aria-label="`移除 ${item.file.name}`" @click="removeItem(item)">移除</n-button>
            </div>
          </div>
          <progress
            v-if="item.status === 'sending' || item.status === 'processing'"
            :value="item.progress ?? undefined"
            max="100"
            :aria-label="`${item.file.name} 的传输进度`"
          ></progress>
          <p v-if="item.error" role="status" class="file-error">{{ item.error }}</p>
          <div v-if="item.result" class="link-row">
            <input
              readonly
              :aria-label="`${item.file.name} 的 ${formatLabel} 链接`"
              :value="formatImageLink(item.result.url, selectedFormat)"
              @focus="($event.target as HTMLInputElement).select()"
            />
            <n-button secondary color="#155b4d" @click="copyLink(item.result.url)">复制 {{ formatLabel }}</n-button>
          </div>
        </li>
      </ul>
    </section>

    <section class="upload-recent" aria-labelledby="recent-title">
      <div class="section-heading">
        <h2 id="recent-title">最近上传</h2>
        <n-button v-if="recentError" text @click="refreshRecent">重新加载</n-button>
      </div>
      <p v-if="recentLoading && !recent.length" role="status">正在读取最近上传…</p>
      <p v-else-if="recentError" role="status">无法读取最近上传。</p>
      <p v-else-if="!recent.length">还没有上传记录。</p>
      <ul v-if="recent.length" class="upload-list">
        <li v-for="image in recent" :key="image.id" class="recent-row">
          <a :href="image.url" target="_blank" rel="noopener noreferrer">{{ image.originalName }}</a>
          <n-button text color="#155b4d" @click="copyLink(image.url)">复制 {{ formatLabel }}</n-button>
        </li>
      </ul>
    </section>
    <p v-if="copyNotice" role="status" class="copy-notice">{{ copyNotice }}</p>
    <input
      v-if="manualLink"
      readonly
      aria-label="手动复制链接"
      class="copy-fallback"
      :value="manualLink"
      @focus="($event.target as HTMLInputElement).select()"
    />
  </section>
</template>

<style scoped>
.upload-workspace {
  display: grid;
  gap: 20px;
  min-width: 0;
}

.upload-heading, .section-heading, .upload-row-heading, .recent-row, .link-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.upload-heading h1 { margin: 0; }
.upload-heading { flex-wrap: wrap; }
.upload-tools, .format-control { display: flex; align-items: center; gap: 8px; }
.upload-tools { flex-wrap: wrap; }
.format-control { color: #465b54; font-size: 0.8rem; }
.format-control select {
  padding: 5px 8px;
  border: 1px solid #b6ccc0;
  border-radius: 6px;
  background: #fff;
  color: #203d35;
  font: inherit;
}

.upload-provider {
  padding: 4px 10px;
  border-radius: 12px;
  background: #e9f4ef;
  color: #155b4d;
  font-size: 0.8rem;
  white-space: nowrap;
}

.drop-area {
  display: grid;
  justify-items: center;
  gap: 8px;
  padding: clamp(24px, 6vw, 46px) 16px;
  border: 1px dashed #96b5a7;
  border-radius: 14px;
  background: #f6f9f7;
  text-align: center;
}

.drop-area-active { background: #e6f3ec; border-color: #155b4d; }

.drop-icon {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: #e3f0e9;
  color: #155b4d;
  font-size: 1.4rem;
}

.drop-area p, .upload-file span, .upload-recent p { font-size: 0.88rem; }
.drop-area :deep(.n-button) { margin-top: 6px; }
.upload-notice { margin: 0; }
.upload-queue, .upload-recent { display: grid; gap: 10px; min-width: 0; }

.upload-list { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }

.upload-row, .recent-row {
  min-width: 0;
  padding: 12px;
  border: 1px solid #dbe7e0;
  border-radius: 10px;
}

.upload-row { display: grid; gap: 8px; }
.upload-file { display: grid; min-width: 0; }
.upload-file strong, .recent-row a { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.upload-file span { color: #465b54; }
.row-actions { display: flex; gap: 12px; flex-shrink: 0; }
.upload-row progress { width: 100%; height: 8px; accent-color: #197a63; }
.file-error { color: #9e332b; font-size: 0.85rem; overflow-wrap: anywhere; }

.link-row input, .copy-fallback {
  width: 100%;
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid #b6ccc0;
  border-radius: 6px;
  background: #f8fbf9;
  color: #203d35;
  font: inherit;
  font-size: 0.84rem;
}

.link-row :deep(.n-button), .recent-row :deep(.n-button) { flex-shrink: 0; }
.recent-row a { color: #155b4d; text-underline-offset: 3px; }
.copy-notice { color: #155b4d; font-size: 0.87rem; }

@media (max-width: 540px) {
  .link-row { align-items: flex-start; flex-direction: column; gap: 6px; }
  .row-actions { gap: 8px; }
}
</style>
