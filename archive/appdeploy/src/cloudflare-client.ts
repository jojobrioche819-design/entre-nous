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
  const payload = (await response.json().catch(() => ({}))) as { message?: string; error?: string };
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
  put: <T = any>(path: string, data?: unknown) => request<T>('PUT', path, { data: data ?? {} }),
};

export type UserProfile = { userId: string; name: string; email?: string; bio: string; color: string; onboarded?: boolean; avatar?: string };

export const profile = {
  async getProfile(): Promise<UserProfile> {
    const response = await api.get<{ user: UserProfile }>('/api/profile');
    return response.data.user;
  },
  async updateProfile(data: { bio?: string; color?: string; avatar?: string; onboarded?: boolean }): Promise<UserProfile> {
    const response = await api.put<{ user: UserProfile }>('/api/profile', data);
    return response.data.user;
  },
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
  async signOut(): Promise<void> {
    await api.post('/api/auth/logout').catch(() => undefined);
    localStorage.removeItem(TOKEN_KEY);
    window.location.reload();
  },
};

export async function deleteAccount(): Promise<void> {   await api.delete('/api/auth/account');   localStorage.removeItem(TOKEN_KEY);   window.location.reload(); }  export const invitesClient = {
  // Lien d'invitation direct : https://…/?invite=CODE (lot D1).
  // L'ancien format #/join?appdeploy_invite=CODE reste lisible par
  // getPendingCode ci-dessous, pour les liens déjà partagés.
  buildJoinUrl(code: string): string {
    return buildJoinUrl(code);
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

// Lien d'invitation direct (lot D1) : le code voyage en paramètre de
// requête, sans hash — copiable tel quel dans n'importe quel message.
export function buildJoinUrl(code: string) {
  const url = new URL(window.location.origin + window.location.pathname);
  url.searchParams.set('invite', code);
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

// Vérification d'e-mail et mot de passe oublié. Quand Resend refuse l'envoi
// (compte gratuit sans domaine vérifié), l'erreur porte le code
// email_not_deliverable dans error.response.data.error et le message explicite
// en français dans error.message : le client l'affiche tel quel.
export async function requestVerificationEmail(): Promise<{ already_verified?: boolean }> {
  const response = await api.post<{ already_verified?: boolean }>('/api/auth/request-verification');
  return response.data;
}

export async function verifyEmail(token: string): Promise<void> {
  await api.get('/api/auth/verify', { params: { token } });
}

export async function forgotPassword(email: string): Promise<void> {
  await api.post('/api/auth/forgot-password', { email });
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  await api.post('/api/auth/reset-password', { token, newPassword });
}
