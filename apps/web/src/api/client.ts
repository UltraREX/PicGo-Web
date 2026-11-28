export const sessionExpiredEvent = 'picgo:session-expired';

export function reportSessionExpired(): void {
  window.dispatchEvent(new Event(sessionExpiredEvent));
}

const errorMessages: Record<string, string> = {
  INVALID_STORAGE_CONFIG: '请检查存储桶、APPID、地域、路径和密钥是否填写正确。',
  STORAGE_NOT_CONFIGURED: '请先保存腾讯云 COS 配置。',
  STORAGE_TEST_FAILED: '无法访问腾讯云 COS 存储桶。请检查地域、凭证和 HeadBucket 权限。',
  IMAGE_NOT_FOUND: '找不到该图片记录。',
  QUEUE_FULL: '上传队列已满，请稍后再试。',
  QUEUE_TIMEOUT: '等待上传队列超时，请稍后再试。',
};

export class ApiError extends Error {
  constructor(readonly status: number, readonly code = '') {
    const fallback = status === 401 ? '登录已过期，请重新登录。'
      : status === 400 ? '请求有误，请检查输入。'
      : '请求失败，请重试。';
    super(errorMessages[code] ?? fallback);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<{ success: true; data?: T }> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  if (response.status === 401) reportSessionExpired();

  const body = await response.json().catch(() => null) as {
    success?: boolean;
    error?: { code?: string };
    data?: T;
  } | null;
  if (!response.ok || body?.success !== true) throw new ApiError(response.status, body?.error?.code);
  return { success: true, data: body.data };
}

export async function requestData<T>(url: string, init?: RequestInit): Promise<T> {
  const result = await request<T>(url, init);
  if (result.data === undefined) throw new ApiError(500);
  return result.data;
}

export async function requestSuccess(url: string, init?: RequestInit): Promise<void> {
  await request(url, init);
}
