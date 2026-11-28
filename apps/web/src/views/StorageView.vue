<script setup lang="ts">
import { NButton } from 'naive-ui';
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { ApiError, requestData, requestSuccess } from '../api/client.js';
import type { StorageStatus } from '../api/types.js';

const props = defineProps<{ active: boolean }>();
const publicFields = ['bucket', 'appId', 'area', 'path', 'customUrl'] as const;
const draft = reactive({ bucket: '', appId: '', area: '', path: '', customUrl: '', secretId: '', secretKey: '' });
const saved = ref<StorageStatus | null>(null);
const loading = ref(false);
const loadError = ref('');
const operation = ref<'save' | 'test' | null>(null);
const actionError = ref('');
const actionNotice = ref('');
const dirty = computed(() => {
  const current = saved.value;
  return !!current && (!!draft.secretId || !!draft.secretKey || publicFields.some((field) => draft[field] !== current[field]));
});
let loadRequest: AbortController | undefined;
let operationRequest: AbortController | undefined;

function applyStatus(status: StorageStatus): void {
  saved.value = status;
  for (const field of publicFields) draft[field] = status[field] ?? '';
  draft.secretId = '';
  draft.secretKey = '';
}

async function loadStorage(): Promise<void> {
  loadRequest?.abort();
  const controller = new AbortController();
  loadRequest = controller;
  loading.value = true;
  loadError.value = '';

  try {
    const status = await requestData<StorageStatus>('/api/storage', { signal: controller.signal });
    if (loadRequest === controller) applyStatus(status);
  } catch (error) {
    if (loadRequest === controller) {
      loadError.value = error instanceof ApiError ? error.message : '无法读取图床配置，请重试。';
    }
  } finally {
    if (loadRequest === controller) {
      loadRequest = undefined;
      loading.value = false;
    }
  }
}

async function performAction(kind: 'save' | 'test'): Promise<void> {
  if (!saved.value || loading.value || operation.value || loadError.value) return;
  if (kind === 'test' && !saved.value.configured) return;
  const controller = new AbortController();
  operationRequest = controller;
  operation.value = kind;
  actionError.value = '';
  actionNotice.value = '';

  try {
    if (kind === 'save') {
      const payload = { ...draft };
      const status = await requestData<StorageStatus>('/api/storage', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      applyStatus(status);
      actionNotice.value = '图床配置已保存。';
    } else {
      await requestSuccess('/api/storage/test', { method: 'POST', signal: controller.signal });
      if (controller.signal.aborted) return;
      actionNotice.value = '已连接到腾讯云 COS 存储桶。';
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    actionError.value = error instanceof ApiError
      ? error.message
      : kind === 'save' ? '暂时无法保存图床配置。' : '暂时无法测试图床连接。';
  } finally {
    if (operationRequest === controller) {
      operationRequest = undefined;
      operation.value = null;
    }
  }
}

watch(() => props.active, (active) => {
  if (active && !operation.value && !dirty.value) void loadStorage();
  if (!active) {
    loadRequest?.abort();
    loadRequest = undefined;
    loading.value = false;
  }
}, { immediate: true });

onBeforeUnmount(() => {
  loadRequest?.abort();
  loadRequest = undefined;
  operationRequest?.abort();
  operationRequest = undefined;
});
</script>

<template>
  <section class="panel storage-view" aria-labelledby="storage-title">
    <header class="storage-header">
      <h1 id="storage-title">图床配置</h1>
      <span v-if="saved" class="storage-state" :class="{ 'storage-state-configured': saved.configured }">
        {{ saved.configured ? '已配置' : '未配置' }}
      </span>
    </header>

    <p v-if="loading && !saved" role="status">正在读取图床配置…</p>
    <div v-if="loadError" class="storage-load-error">
      <p class="storage-error" role="alert">{{ loadError }}</p>
      <n-button color="#155b4d" secondary @click="loadStorage">重新读取</n-button>
    </div>

    <form v-if="saved" class="storage-form" @submit.prevent="performAction('save')">
      <fieldset :disabled="loading || !!operation || !!loadError">
        <legend>腾讯云 COS</legend>
        <div class="storage-fields">
          <div class="storage-field">
            <label for="storage-bucket">Bucket</label>
            <input
              id="storage-bucket"
              v-model.trim="draft.bucket"
              name="bucket"
              placeholder="images-1250000000"
              aria-describedby="storage-bucket-help"
              maxlength="63"
              spellcheck="false"
              autocapitalize="off"
              required
            />
            <p id="storage-bucket-help">填写包含 APPID 后缀的完整存储桶名称。</p>
          </div>
          <div class="storage-field">
            <label for="storage-app-id">APPID</label>
            <input
              id="storage-app-id"
              v-model.trim="draft.appId"
              name="appId"
              placeholder="1250000000"
              inputmode="numeric"
              pattern="[0-9]+"
              maxlength="63"
              required
            />
          </div>
          <div class="storage-field">
            <label for="storage-area">地域</label>
            <input
              id="storage-area"
              v-model.trim="draft.area"
              name="area"
              placeholder="ap-shanghai"
              maxlength="63"
              spellcheck="false"
              autocapitalize="off"
              required
            />
          </div>
          <div class="storage-field">
            <label for="storage-path">对象前缀（选填）</label>
            <input
              id="storage-path"
              v-model="draft.path"
              name="path"
              placeholder="images/"
              maxlength="1024"
              spellcheck="false"
              autocapitalize="off"
            />
          </div>
          <div class="storage-field storage-field-wide">
            <label for="storage-custom-url">自定义图片地址（选填）</label>
            <input
              id="storage-custom-url"
              v-model.trim="draft.customUrl"
              name="customUrl"
              type="url"
              placeholder="https://img.example.com"
              maxlength="2048"
              spellcheck="false"
              autocapitalize="off"
            />
          </div>
          <div class="storage-field">
            <label for="storage-secret-id">SecretId</label>
            <input
              id="storage-secret-id"
              v-model="draft.secretId"
              name="cosSecretId"
              type="password"
              autocomplete="off"
              aria-describedby="storage-secret-id-help"
              maxlength="1024"
              :required="!saved.hasSecretId"
            />
            <p id="storage-secret-id-help">{{ saved.hasSecretId ? '已保存，留空保留。' : '尚未保存，请填写。' }}</p>
          </div>
          <div class="storage-field">
            <label for="storage-secret-key">SecretKey</label>
            <input
              id="storage-secret-key"
              v-model="draft.secretKey"
              name="cosSecretKey"
              type="password"
              autocomplete="off"
              aria-describedby="storage-secret-key-help"
              maxlength="1024"
              :required="!saved.hasSecretKey"
            />
            <p id="storage-secret-key-help">{{ saved.hasSecretKey ? '已保存，留空保留。' : '尚未保存，请填写。' }}</p>
          </div>
        </div>
      </fieldset>

      <div class="storage-actions">
        <n-button
          attr-type="submit"
          type="primary"
          color="#155b4d"
          :loading="operation === 'save'"
          :disabled="loading || !!operation || !!loadError"
        >保存配置</n-button>
        <n-button
          color="#155b4d"
          secondary
          :loading="operation === 'test'"
          :disabled="loading || !!operation || !saved.configured || !!loadError"
          @click="performAction('test')"
        >测试已保存配置</n-button>
      </div>
      <p v-if="actionError" class="storage-error" role="alert">{{ actionError }}</p>
      <p v-if="actionNotice" class="storage-notice" role="status">{{ actionNotice }}</p>
    </form>
  </section>
</template>

<style scoped>
.storage-header, .storage-actions, .storage-load-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.storage-header { margin-bottom: 20px; }
.storage-header h1 { margin: 0; }
.storage-state { padding: 2px 9px; border-radius: 12px; background: #f3eee8; color: #694a2d; font-size: 0.82rem; }
.storage-state-configured { background: #e1f2e9; color: #155b4d; }
.storage-load-error { margin-bottom: 14px; }
.storage-form fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
.storage-form fieldset:disabled { opacity: 0.75; }
.storage-form legend { margin-bottom: 10px; padding: 0; font-size: 1.1rem; font-weight: 650; }

.storage-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 15px 18px;
}

.storage-field { display: grid; gap: 5px; align-content: start; }
.storage-field-wide { grid-column: 1 / -1; }
.storage-field label { font-size: 0.9rem; font-weight: 650; }
.storage-field p { font-size: 0.83rem; }

.storage-field input {
  min-width: 0;
  width: 100%;
  min-height: 42px;
  padding: 6px 10px;
  border: 1px solid #a8bab3;
  border-radius: 8px;
  background: #fff;
  color: inherit;
  font: inherit;
}

.storage-field input:focus-visible { outline: 2px solid #197a63; outline-offset: 2px; }
.storage-actions { margin-top: 20px; }
.storage-form > .storage-error, .storage-notice { margin-top: 10px; }
.storage-error { color: #a02e2e; }
.storage-notice { color: #155b4d; }

@media (max-width: 580px) {
  .storage-fields { grid-template-columns: minmax(0, 1fr); }
}
</style>
