export type AuthUser = { userId: string; name: string; email?: string };

type ApiResponse<T = any> = { data: T; status: number };

const TOKEN_KEY = 'en-cloudflare-session';

function token() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

async function request<T = any>(method: string, path: string, options: { params?: Record<string, string>; data?: unknown } = {}): Promise<ApiResponse<T>> {
  const url = new URL(path, window.location.origin);
  Object.entries(options.params || {}).forEach(([key, value]) => url.searchParams.set(key, value));
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.data !== undefined) headers['Content-Type'] = 'application/json';
  if (token()) headers.Authorization = 'Bearer ' + token();
  const response = await fetch(url.toString(), {
    method,
    headers,
    body: options.data === undefined ? undefined : JSON.stringify(options.data),
    credentials: 'same-origin',
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.message || payload.error || 'Une erreur est survenue.') as Error & { response?: ApiResponse };
    error.response = { data: payload, status: response.status };
    throw error;
  }
  return { data: payload as T, status: response.status };
}

export const api = {
  get: <T = any>(path: string, options?: { params?: Record<string, string> }) => request<T>('GET', path, options),
  post: <T = any>(path: string, data?: unknown) => request<T>('POST', path, { data: data ?? {} }),
  delete: <T = any>(path: string) => request<T>('DELETE', path),
};

export const auth = {
  async getUser(): Promise<AuthUser | null> {
    if (!token()) return null;
    try {
      const response = await api.get<{ user: AuthUser }>('/api/auth/me');
      const account = response.data.user as any;
      return { userId: account.userId || account.id, name: account.name || account.display_name, email: account.email };
    } catch {
      localStorage.removeItem(TOKEN_KEY);
      return null;
    }
  },
  async authenticate(email: string, password: string, name?: string): Promise<void> {
    const response = name
      ? await api.post<{ token: string }>('/api/auth/register', { email, password, name })
      : await api.post<{ token: string }>('/api/auth/login', { email, password });
    localStorage.setItem(TOKEN_KEY, response.data.token);
    window.location.reload();
  },
  async signInWithRedirect(): Promise<void> {
    const mode = window.prompt('ENTRE NOUS\\n1 — Se connecter\\n2 — Créer un compte', '1');
    if (!mode) return;
    const email = window.prompt('Adresse e-mail');
    if (!email) return;
    const password = window.prompt('Mot de passe (10 caractères minimum)');
    if (!password) return;
    let response: ApiResponse<{ token: string }>;
    if (mode.trim() === '2') {
      const name = window.prompt('Prénom ou pseudo (24 caractères maximum)');
      if (!name) return;
      response = await api.post<{ token: string }>('/api/auth/register', { email, password, name });
    } else {
      response = await api.post<{ token: string }>('/api/auth/login', { email, password });
    }
    localStorage.setItem(TOKEN_KEY, response.data.token);
    window.location.reload();
  },
  async signOut(): Promise<void> {
    await api.post('/api/auth/logout').catch(() => undefined);
    localStorage.removeItem(TOKEN_KEY);
    window.location.reload();
  },
};

export const invitesClient = {
  buildJoinUrl(code: string, options?: { path?: string }): string {
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = (options?.path || '#/join') + '?appdeploy_invite=' + encodeURIComponent(code);
    return url.toString();
  },
  clearPendingCode(): void {
    clearPendingCode();
  },
  getPendingCode(): string {
    const params = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.split('?')[1] || '');
    return params.get('invite') || params.get('appdeploy_invite') || hash.get('invite') || hash.get('appdeploy_invite') || '';
  },
};

export function clearPendingCode() {
  const url = new URL(window.location.href);
  url.searchParams.delete('invite');
  url.searchParams.delete('appdeploy_invite');
  const hashParts = url.hash.split('?');
  if (hashParts.length > 1) {
    const hashParams = new URLSearchParams(hashParts.slice(1).join('?'));
    hashParams.delete('invite');
    hashParams.delete('appdeploy_invite');
    url.hash = hashParams.toString() ? hashParts[0] + '?' + hashParams.toString() : hashParts[0];
  }
  window.history.replaceState({}, '', url.toString());
}

export function buildJoinUrl(code: string) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '/join?invite=' + encodeURIComponent(code);
  return url.toString();
}

// The former hosted WebSocket is not available on Cloudflare Pages.
// App.tsx already refreshes room state periodically and when the tab regains focus.
export const ws = {
  connect() {
    const handlers: Array<(message: any) => void> = [];
    return {
      connectionId: null as string | null,
      ready: Promise.resolve(),
      onMessage(handler: (message: any) => void) { handlers.push(handler); },
      disconnect() { handlers.length = 0; },
    };
  },
};
