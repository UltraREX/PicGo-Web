<script setup lang="ts">
import { NAlert, NButton } from 'naive-ui';
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { requestData, sessionExpiredEvent } from './api/client.js';
import type { AppSettings, LinkFormat } from './api/types.js';
import { linkFormatOptions } from './links.js';
import GalleryView from './views/GalleryView.vue';
import StorageView from './views/StorageView.vue';
import UploadView from './views/UploadView.vue';

type SessionState = 'checking' | 'signed-out' | 'signed-in' | 'unavailable';
type HealthState = 'checking' | 'ready' | 'unavailable';

const session = ref<SessionState>('checking');
const health = ref<HealthState>('checking');
const username = ref('');
const password = ref('');
const authPending = ref(false);
const authError = ref('');
const tabs = [
  { id: 'upload', label: '图片上传' },
  { id: 'gallery', label: '图片管理' },
  { id: 'storage', label: '图床配置' },
  { id: 'settings', label: '系统设置' },
] as const;
const activeTab = ref<typeof tabs[number]['id']>('upload');
const linkFormat = ref<LinkFormat>('url');
const selectedFormat = ref<LinkFormat>('url');
const settingsState = ref<'loading' | 'ready' | 'saving' | 'unavailable'>('loading');
const settingsError = ref('');
const settingsNote = ref('');
let settingsRequest: AbortController | undefined;
const healthLabels: Record<HealthState, string> = {
  checking: '正在检查…',
  ready: '服务与本地数据库已就绪',
  unavailable: '暂未就绪',
};

const loginErrors: Readonly<Record<number, string>> = {
  400: '请检查用户名和密码后重试。',
  401: '用户名或密码有误。',
  403: '当前访问地址未获授权。请使用部署时配置的入口。',
  429: '登录尝试过多，请稍后再试。',
  503: '登录服务暂不可用，请稍后重试。',
};

async function succeeded(response: Response): Promise<boolean> {
  if (!response.ok) return false;

  const body: unknown = await response.json();
  return Boolean(body && typeof body === 'object' && 'success' in body && body.success === true);
}

async function checkSession(): Promise<void> {
  session.value = 'checking';

  try {
    const response = await fetch('/api/auth/session', { cache: 'no-store' });

    if (response.status === 401) {
      session.value = 'signed-out';
      return;
    }

    session.value = (await succeeded(response)) ? 'signed-in' : 'unavailable';
  } catch {
    session.value = 'unavailable';
  }
}

async function checkHealth(): Promise<void> {
  health.value = 'checking';

  try {
    const response = await fetch('/healthz', { cache: 'no-store' });
    health.value = response.ok ? 'ready' : 'unavailable';
  } catch {
    health.value = 'unavailable';
  }
}

async function signIn(): Promise<void> {
  if (authPending.value) return;
  authPending.value = true;
  authError.value = '';

  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username.value, password: password.value }),
    });

    if (await succeeded(response)) {
      session.value = 'signed-in';
    } else {
      authError.value = loginErrors[response.status] ?? '暂时无法登录，请重试。';
    }
  } catch {
    authError.value = '暂时无法登录，请重试。';
  } finally {
    password.value = '';
    authPending.value = false;
  }
}

async function signOut(): Promise<void> {
  if (authPending.value) return;
  authPending.value = true;
  authError.value = '';

  try {
    const response = await fetch('/api/auth/logout', { method: 'POST' });

    if (response.status === 401 || (await succeeded(response))) {
      session.value = 'signed-out';
    } else {
      authError.value = '未能退出登录，请重试。';
    }
  } catch {
    authError.value = '未能退出登录，请重试。';
  } finally {
    authPending.value = false;
  }
}

function onSessionExpired(): void {
  if (session.value !== 'signed-in') return;
  session.value = 'signed-out';
  authError.value = '会话已过期，请重新登录。';
}

async function loadSettings(): Promise<void> {
  settingsRequest?.abort();
  const controller = new AbortController();
  settingsRequest = controller;
  settingsState.value = 'loading';
  settingsError.value = '';

  try {
    const result = await requestData<AppSettings>('/api/settings', { signal: controller.signal });
    if (controller.signal.aborted) return;
    linkFormat.value = selectedFormat.value = result.linkFormat;
    settingsState.value = 'ready';
  } catch {
    if (controller.signal.aborted) return;
    settingsState.value = 'unavailable';
    settingsError.value = '无法加载系统设置，请重试。';
  }
}

async function saveSettings(): Promise<void> {
  if (settingsState.value !== 'ready' || selectedFormat.value === linkFormat.value) return;
  const controller = new AbortController();
  settingsRequest = controller;
  settingsState.value = 'saving';
  settingsError.value = settingsNote.value = '';

  try {
    const result = await requestData<AppSettings>('/api/settings', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
      body: JSON.stringify({ linkFormat: selectedFormat.value }),
    });
    if (controller.signal.aborted) return;
    linkFormat.value = selectedFormat.value = result.linkFormat;
    settingsNote.value = '已保存默认链接格式。';
  } catch {
    if (!controller.signal.aborted) settingsError.value = '无法保存系统设置，请重试。';
  } finally {
    if (!controller.signal.aborted) settingsState.value = 'ready';
  }
}

watch(session, (state) => {
  if (state === 'signed-in') {
    void loadSettings();
  } else {
    settingsRequest?.abort();
    linkFormat.value = selectedFormat.value = 'url';
    activeTab.value = 'upload';
    settingsNote.value = '';
  }
});

onMounted(() => {
  window.addEventListener(sessionExpiredEvent, onSessionExpired);
  void checkSession();
  void checkHealth();
});

onUnmounted(() => {
  settingsRequest?.abort();
  window.removeEventListener(sessionExpiredEvent, onSessionExpired);
});
</script>

<template>
  <header class="site-header">
    <div class="shell header-inner">
      <span class="brand">PicGo Web</span>
      <n-button
        v-if="session === 'signed-in'"
        color="#155b4d"
        secondary
        :loading="authPending"
        @click="signOut"
      >
        退出登录
      </n-button>
    </div>
  </header>

  <main v-if="session === 'signed-in'" class="shell workspace">
    <nav class="workspace-nav" aria-label="工作区导航">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        :aria-current="activeTab === tab.id ? 'page' : undefined"
        type="button"
        @click="activeTab = tab.id"
      >{{ tab.label }}</button>
    </nav>

    <div class="workspace-content">
      <n-alert v-if="authError" class="notice" type="error" role="alert">{{ authError }}</n-alert>
      <UploadView v-show="activeTab === 'upload'" :active="activeTab === 'upload'" :link-format="linkFormat" />
      <GalleryView v-show="activeTab === 'gallery'" :active="activeTab === 'gallery'" :link-format="linkFormat" />
      <StorageView v-show="activeTab === 'storage'" :active="activeTab === 'storage'" />
      <section v-show="activeTab === 'settings'" class="panel" aria-labelledby="settings-title">
        <h1 id="settings-title">系统设置</h1>
        <n-alert v-if="settingsError" class="notice" type="error" role="alert">{{ settingsError }}</n-alert>
        <p v-if="settingsState === 'loading'" role="status">正在加载设置…</p>
        <n-button v-else-if="settingsState === 'unavailable'" secondary @click="loadSettings">重试</n-button>
        <form v-else class="settings-form" @submit.prevent="saveSettings">
          <fieldset :disabled="settingsState === 'saving'">
            <legend>默认链接格式</legend>
            <label v-for="format in linkFormatOptions" :key="format.value" class="format-option">
              <input v-model="selectedFormat" type="radio" name="default-format" :value="format.value" />
              {{ format.label }}
            </label>
          </fieldset>
          <n-button attr-type="submit" type="primary" color="#155b4d"
            :disabled="selectedFormat === linkFormat" :loading="settingsState === 'saving'"
          >保存设置</n-button>
          <p v-if="settingsNote" role="status">{{ settingsNote }}</p>
        </form>
        <div class="settings-health service-panel">
          <h2>服务状态</h2>
          <p class="health-status" role="status">
            <span class="status-dot" :class="`status-${health}`" aria-hidden="true"></span>
            {{ healthLabels[health] }}
          </p>
          <n-button color="#155b4d" secondary :loading="health === 'checking'" @click="checkHealth">
            重新检查
          </n-button>
        </div>
      </section>
    </div>
  </main>

  <main v-else class="shell layout">
    <section class="panel" aria-labelledby="login-title">
      <h1 id="login-title">管理员登录</h1>
      <p v-if="session === 'checking'" role="status">正在检查登录状态…</p>
      <div v-else-if="session === 'unavailable'" class="retry">
        <p role="status">无法检查登录状态，请重试。</p>
        <n-button color="#155b4d" secondary @click="checkSession">重试</n-button>
      </div>
      <form v-else class="login-form" @submit.prevent="signIn">
        <label for="username">用户名</label>
        <input id="username" v-model="username" name="username" autocomplete="username" required />
        <label for="password">密码</label>
        <input
          id="password"
          v-model="password"
          name="password"
          type="password"
          autocomplete="current-password"
          required
        />
        <n-alert v-if="authError" class="notice" type="error" role="alert">{{ authError }}</n-alert>
        <n-button attr-type="submit" type="primary" color="#155b4d" size="large" :loading="authPending" block>
          登录
        </n-button>
      </form>
    </section>

    <section class="panel service-panel" aria-labelledby="service-title">
      <h2 id="service-title">服务状态</h2>
      <p class="health-status" role="status">
        <span class="status-dot" :class="`status-${health}`" aria-hidden="true"></span>
        {{ healthLabels[health] }}
      </p>
      <n-button color="#155b4d" secondary :loading="health === 'checking'" @click="checkHealth">
        重新检查
      </n-button>
    </section>
  </main>
</template>
