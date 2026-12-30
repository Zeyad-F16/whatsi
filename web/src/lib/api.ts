// نفس مفتاح الداشبورد القديم، فاللي داخل هناك يفضل داخل هنا.
const TOKEN_KEY = 'whatsi_auth_token';

export const getToken = () => localStorage.getItem(TOKEN_KEY) ?? sessionStorage.getItem(TOKEN_KEY);
/** remember=false: الدخول بينتهي لما المتصفح يتقفل. */
export function setToken(token: string, remember: boolean) {
  clearToken();
  (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
}
export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (handler: () => void) => {
  onUnauthorized = handler;
};

export async function api<T>(path: string, options: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: options.method ?? 'GET',
      signal: options.signal,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch (err) {
    if (options.signal?.aborted) throw err;
    throw new ApiError('مفيش اتصال بالسيرفر. راجع الإنترنت وجرّب تاني.', 0);
  }

  const data = await res.json().catch(() => null);
  if (res.status === 401 && path !== '/auth/login') onUnauthorized();
  if (!res.ok || !data || data.success === false) {
    // أخطاء 5xx ممكن يبقى فيها نص تقني، فمبتتعرضش زي ما هي.
    const message = res.status < 500 && data?.error;
    throw new ApiError(message || 'حصلت مشكلة في السيرفر. جرّب تاني بعد شوية.', res.status);
  }
  return data as T;
}

/** تنزيل ملف محتاج تسجيل دخول. لو الملف نزل ناقص بيرمي خطأ بدل ما يتحفظ. */
export async function download(path: string, name: string) {
  let blob: Blob;
  try {
    const res = await fetch(`/api${path}`, { headers: { Authorization: `Bearer ${getToken() ?? ''}` } });
    if (res.status === 401) onUnauthorized();
    if (!res.ok) throw new Error();
    blob = await res.blob();
  } catch {
    throw new ApiError('الملف منزلش. راجع الاتصال وجرّب تاني.', 0);
  }
  saveFile(blob, name);
}

export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
