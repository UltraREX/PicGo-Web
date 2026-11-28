<script setup lang="ts">
import { NButton } from 'naive-ui';
import { onBeforeUnmount, ref, watch } from 'vue';
import { ApiError, requestData } from '../api/client.js';
import type { ImageRecord, LinkFormat } from '../api/types.js';
import { copyText, formatImageLink } from '../links.js';

const props = defineProps<{ active: boolean; linkFormat: LinkFormat }>();
const query = ref('');
const appliedQuery = ref('');
const records = ref<ImageRecord[]>([]);
const loading = ref(false);
const listError = ref('');
const brokenPreviews = ref(new Set<string>());
const copyNotice = ref('');
const dialog = ref<HTMLDialogElement | null>(null);
const detail = ref<ImageRecord | null>(null);
const detailId = ref('');
const detailLoading = ref(false);
const detailError = ref('');
const detailCopyNotice = ref('');
let listRequest: AbortController | undefined;
let detailRequest: AbortController | undefined;

async function loadRecords(): Promise<void> {
  listRequest?.abort();
  const controller = new AbortController();
  listRequest = controller;
  loading.value = true;
  listError.value = '';
  try {
    const url = appliedQuery.value ? `/api/images?${new URLSearchParams({ q: appliedQuery.value })}` : '/api/images';
    const images = await requestData<ImageRecord[]>(url, { signal: controller.signal });
    if (listRequest !== controller) return;
    records.value = images;
    brokenPreviews.value = new Set();
  } catch (error) {
    if (listRequest === controller) {
      listError.value = error instanceof ApiError ? error.message : '无法读取上传历史，请重试。';
    }
  } finally {
    if (listRequest === controller) {
      listRequest = undefined;
      loading.value = false;
    }
  }
}

function search(): void {
  const submitted = query.value.trim();
  if (submitted !== appliedQuery.value) records.value = [];
  appliedQuery.value = submitted;
  copyNotice.value = '';
  void loadRecords();
}

function resetSearch(): void {
  query.value = '';
  search();
}

async function openDetails(id: string): Promise<void> {
  detailRequest?.abort();
  const controller = new AbortController();
  detailRequest = controller;
  detailId.value = id;
  detail.value = null;
  detailCopyNotice.value = '';
  detailError.value = '';
  detailLoading.value = true;
  if (!dialog.value?.open) dialog.value?.showModal();

  try {
    const image = await requestData<ImageRecord>(`/api/images/${encodeURIComponent(id)}`, { signal: controller.signal });
    if (detailRequest === controller) detail.value = image;
  } catch (error) {
    if (detailRequest === controller) {
      detailError.value = error instanceof ApiError ? error.message : '无法读取图片详情，请重试。';
    }
  } finally {
    if (detailRequest === controller) {
      detailRequest = undefined;
      detailLoading.value = false;
    }
  }
}

function closeDetails(): void {
  detailRequest?.abort();
  detailRequest = undefined;
  if (dialog.value?.open) dialog.value.close();
  detailId.value = '';
  detail.value = null;
}

function onDialogClose(): void {
  if (!dialog.value?.open) closeDetails();
}

function safeImageUrl(value: string): string {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function previewUrl(value: string): string {
  return brokenPreviews.value.has(value) ? '' : safeImageUrl(value);
}

const dateFormatter = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const numberFormatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

function displayDate(value: string): string {
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? value : dateFormatter.format(date);
}

function displaySize(bytes: number | null): string {
  if (bytes === null) return '未知';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${numberFormatter.format(bytes / 1024)} KB`;
  return `${numberFormatter.format(bytes / (1024 * 1024))} MB`;
}

async function copyLink(image: ImageRecord, fromDetails = false): Promise<void> {
  const output = fromDetails ? detailCopyNotice : copyNotice;
  output.value = '';
  const copied = await copyText(formatImageLink(image.url, props.linkFormat));
  if (!props.active || (fromDetails && detailId.value !== image.id)) return;
  output.value = copied
    ? `已复制「${image.originalName}」的链接。`
    : `复制失败，可${fromDetails ? '在下方' : '打开详情'}手动复制。`;
}

watch(() => props.active, (active) => {
  if (active) {
    void loadRecords();
  } else {
    listRequest?.abort();
    listRequest = undefined;
    loading.value = false;
    copyNotice.value = '';
    closeDetails();
  }
}, { immediate: true });

onBeforeUnmount(() => {
  listRequest?.abort();
  listRequest = undefined;
  closeDetails();
});
</script>

<template>
  <section class="panel gallery-view" aria-labelledby="gallery-title">
    <h1 id="gallery-title">图片管理</h1>
    <div class="gallery-toolbar">
      <form class="gallery-search" role="search" @submit.prevent="search">
        <label for="gallery-query" class="gallery-visually-hidden">按文件名搜索上传历史</label>
        <input id="gallery-query" v-model="query" type="search" placeholder="按文件名搜索" maxlength="256" />
        <n-button attr-type="submit" color="#155b4d" secondary>搜索</n-button>
        <n-button v-if="appliedQuery" text color="#155b4d" @click="resetSearch">清除搜索</n-button>
      </form>
      <n-button color="#155b4d" secondary :loading="loading" @click="loadRecords">刷新</n-button>
    </div>

    <p v-if="listError" class="gallery-error" role="alert">{{ listError }}</p>
    <p class="gallery-summary" role="status">
      <template v-if="loading">正在读取上传历史…</template>
      <template v-else-if="records.length">显示 {{ records.length }} 张图片</template>
      <template v-else-if="!listError">{{ appliedQuery ? '没有找到匹配的图片。' : '上传图片后，记录会出现在这里。' }}</template>
    </p>
    <p v-if="copyNotice" class="gallery-copy-notice" role="status">{{ copyNotice }}</p>

    <ul v-if="records.length" class="gallery-grid">
      <li v-for="image in records" :key="image.id" class="image-card">
        <div class="image-preview">
          <img
            v-if="previewUrl(image.url)"
            :src="previewUrl(image.url)"
            alt=""
            loading="lazy"
            decoding="async"
            referrerpolicy="no-referrer"
            @error="brokenPreviews.add(image.url)"
          />
          <span v-else>无法预览</span>
        </div>
        <div class="image-info">
          <p class="image-name" :title="image.originalName">{{ image.originalName }}</p>
          <p class="image-meta">{{ displayDate(image.createdAt) }} · {{ displaySize(image.size) }}</p>
          <div class="image-actions">
            <n-button text color="#155b4d" :aria-label="`查看 ${image.originalName} 的详情`" @click="openDetails(image.id)">
              详情
            </n-button>
            <n-button text color="#155b4d" :aria-label="`复制 ${image.originalName} 的链接`" @click="copyLink(image)">
              复制链接
            </n-button>
          </div>
        </div>
      </li>
    </ul>

    <dialog ref="dialog" class="image-dialog" aria-labelledby="image-detail-title" @close="onDialogClose">
      <div class="detail-header">
        <h2 id="image-detail-title">图片详情</h2>
        <n-button autofocus color="#155b4d" secondary @click="closeDetails">关闭</n-button>
      </div>
      <p v-if="detailLoading" role="status">正在读取图片详情…</p>
      <div v-else-if="detailError" class="detail-error">
        <p class="gallery-error" role="alert">{{ detailError }}</p>
        <n-button color="#155b4d" secondary @click="openDetails(detailId)">重试</n-button>
      </div>
      <div v-else-if="detail" class="image-detail">
        <div class="detail-preview">
          <img
            v-if="previewUrl(detail.url)"
            :src="previewUrl(detail.url)"
            :alt="detail.originalName"
            decoding="async"
            referrerpolicy="no-referrer"
            @error="brokenPreviews.add(detail.url)"
          />
          <span v-else>无法预览</span>
        </div>
        <dl class="detail-metadata">
          <dt>原文件名</dt><dd>{{ detail.originalName }}</dd>
          <dt>存储文件名</dt><dd>{{ detail.fileName }}</dd>
          <dt>上传时间</dt><dd>{{ displayDate(detail.createdAt) }}</dd>
          <dt>大小</dt><dd>{{ displaySize(detail.size) }}</dd>
          <dt v-if="detail.width && detail.height">尺寸</dt>
          <dd v-if="detail.width && detail.height">{{ detail.width }} × {{ detail.height }} px</dd>
          <dt v-if="detail.bucket">Bucket</dt><dd v-if="detail.bucket">{{ detail.bucket }}</dd>
          <dt v-if="detail.objectKey">对象键</dt><dd v-if="detail.objectKey">{{ detail.objectKey }}</dd>
        </dl>
        <label for="detail-image-link">图片链接</label>
        <textarea id="detail-image-link" rows="2" readonly :value="formatImageLink(detail.url, linkFormat)" />
        <div class="detail-actions">
          <n-button color="#155b4d" secondary @click="copyLink(detail, true)">复制链接</n-button>
          <a v-if="safeImageUrl(detail.url)" :href="safeImageUrl(detail.url)" target="_blank" rel="noopener noreferrer">打开原图</a>
        </div>
        <p v-if="detailCopyNotice" class="gallery-copy-notice" role="status">{{ detailCopyNotice }}</p>
      </div>
    </dialog>
  </section>
</template>

<style scoped>
.gallery-toolbar, .gallery-search, .image-actions, .detail-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.gallery-toolbar { justify-content: space-between; }
.gallery-search { flex: 1; }
.gallery-search input { width: min(245px, 100%); }

input, textarea {
  min-height: 38px;
  padding: 6px 10px;
  border: 1px solid #a8bab3;
  border-radius: 8px;
  background: #fff;
  color: inherit;
  font: inherit;
}

input:focus-visible, textarea:focus-visible {
  outline: 2px solid #197a63;
  outline-offset: 2px;
}

.gallery-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

.gallery-summary, .gallery-copy-notice, .gallery-error { margin-top: 12px; }
.gallery-summary, .gallery-copy-notice { font-size: 0.9rem; }
.gallery-error { color: #a02e2e; }

.gallery-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 196px), 1fr));
  gap: 14px;
  margin: 16px 0 0;
  padding: 0;
  list-style: none;
}

.image-card { overflow: hidden; border: 1px solid #d6e2dc; border-radius: 10px; }
.image-preview, .detail-preview { display: grid; place-items: center; background: #ecf3ef; color: #465b54; }
.image-preview { aspect-ratio: 4 / 3; font-size: 0.875rem; }
.image-preview img { width: 100%; height: 100%; object-fit: cover; min-height: 0; }
.image-info { padding: 10px 12px 12px; }
.image-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 650; color: #1a2c27; }
.image-meta { margin-top: 2px; font-size: 0.82rem; }
.image-actions { margin-top: 8px; gap: 14px; }

.image-dialog {
  width: min(650px, calc(100% - 28px));
  max-height: calc(100% - 28px);
  padding: clamp(16px, 4vw, 26px);
  border: 1px solid #d6e2dc;
  border-radius: 14px;
  color: #1a2c27;
}

.image-dialog::backdrop { background: rgb(21 36 31 / 55%); }
.detail-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 16px; }
.detail-header h2 { font-size: 1.2rem; }
.detail-error, .image-detail { display: grid; gap: 12px; justify-items: start; }
.detail-preview { width: 100%; min-height: 100px; overflow: hidden; border-radius: 8px; }
.detail-preview img { max-width: 100%; max-height: 280px; object-fit: contain; }
.detail-metadata { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 14px; margin: 0; font-size: 0.92rem; }
.detail-metadata dt { color: #465b54; }
.detail-metadata dd { margin: 0; overflow-wrap: anywhere; }
.image-detail textarea { width: 100%; resize: vertical; }
.detail-actions a { color: #155b4d; }

@media (max-width: 520px) {
  .gallery-toolbar, .gallery-search { align-items: start; }
  .gallery-search { flex-basis: 100%; }
  .gallery-search input { flex: 1 0 100%; }
}
</style>
