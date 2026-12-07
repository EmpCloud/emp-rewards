import axios, { type InternalAxiosRequestConfig } from "axios";
import type { ApiResponse } from "@emp-rewards/shared";

const API_BASE = import.meta.env.VITE_API_URL || "/api/v1";

export const api = axios.create({
  baseURL: API_BASE,
  headers: { "Content-Type": "application/json" },
});

// Attach JWT token to every request
interface SessionRequest extends InternalAxiosRequestConfig {
  _retry?: boolean;
  _sessionToken?: string | null;
}

api.interceptors.request.use((config: SessionRequest) => {
  const token = localStorage.getItem("access_token");
  if (config._retry && config._sessionToken !== token) {
    throw new axios.CanceledError("Authentication session changed before retry");
  }
  if (!config._retry) config._sessionToken = token;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// ---------------------------------------------------------------------------
// Token refresh logic
// ---------------------------------------------------------------------------
let pendingRefresh: { token: string; promise: Promise<string | null> } | null = null;

async function tryRefreshToken(): Promise<string | null> {
  const refreshToken = localStorage.getItem("refresh_token");
  const accessTokenBeforeRefresh = localStorage.getItem("access_token");
  if (!refreshToken) return null;

  try {
    const { data } = await axios.post<ApiResponse<{ accessToken: string; refreshToken: string }>>(
      `${API_BASE}/auth/refresh-token`,
      { refreshToken },
      { headers: { "Content-Type": "application/json" }, timeout: 30_000 },
    );
    if (localStorage.getItem("refresh_token") !== refreshToken ||
        localStorage.getItem("access_token") !== accessTokenBeforeRefresh) {
      throw new axios.CanceledError("Authentication session changed during refresh");
    }
    if (data.success && data.data) {
      const { accessToken, refreshToken: newRefresh } = data.data;
      if (typeof accessToken !== "string" || !accessToken || typeof newRefresh !== "string" || !newRefresh) {
        throw new Error("Invalid token refresh response");
      }
      localStorage.setItem("access_token", accessToken);
      localStorage.setItem("refresh_token", newRefresh);
      return accessToken;
    }
    throw new Error("Invalid token refresh response");
  } catch (error) {
    if (localStorage.getItem("refresh_token") !== refreshToken ||
        localStorage.getItem("access_token") !== accessTokenBeforeRefresh) throw error;
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    // Preserve the session during network failures and server outages.
    if (status !== 401 && status !== 403) throw error;
  }
  return null;
}

// Handle 401 — attempt token refresh, then redirect to login if it fails
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    const requestUrl = originalRequest?.url || "";

    // Skip refresh for auth endpoints
    if (["/auth/sso", "/auth/refresh-token", "/auth/login", "/auth/register"].some((path) => requestUrl.includes(path))) {
      return Promise.reject(error);
    }

    if (error.response?.status === 401 && originalRequest && !originalRequest._retry) {
      if (originalRequest._sessionToken !== localStorage.getItem("access_token")) {
        throw new axios.CanceledError("Authentication session changed during request");
      }
      originalRequest._retry = true;
      const refreshToken = localStorage.getItem("refresh_token");
      const requestAccessToken = localStorage.getItem("access_token");
      if (!pendingRefresh || pendingRefresh.token !== refreshToken) {
        const refresh = {
          token: refreshToken || "",
          promise: tryRefreshToken().finally(() => {
            if (pendingRefresh === refresh) pendingRefresh = null;
          }),
        };
        pendingRefresh = refresh;
      }
      const newToken = await pendingRefresh.promise;

      if (newToken) {
        if (localStorage.getItem("access_token") !== newToken) {
          throw new axios.CanceledError("Authentication session changed before retry");
        }
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        originalRequest._sessionToken = newToken;
        return api(originalRequest);
      }

      // Refresh failed — clear session and redirect to login
      if (localStorage.getItem("refresh_token") !== refreshToken ||
          localStorage.getItem("access_token") !== requestAccessToken) return Promise.reject(error);
      localStorage.removeItem("access_token");
      localStorage.removeItem("refresh_token");
      localStorage.removeItem("user");
      window.location.href = "/login?session=expired";
    }
    return Promise.reject(error);
  }
);

// ---------------------------------------------------------------------------
// Typed API helpers
// ---------------------------------------------------------------------------

export async function apiGet<T>(url: string, params?: Record<string, any>): Promise<ApiResponse<T>> {
  const { data } = await api.get<ApiResponse<T>>(url, { params });
  return data;
}

export async function apiPost<T>(url: string, body?: any): Promise<ApiResponse<T>> {
  const { data } = await api.post<ApiResponse<T>>(url, body);
  return data;
}

export async function apiPut<T>(url: string, body?: any): Promise<ApiResponse<T>> {
  const { data } = await api.put<ApiResponse<T>>(url, body);
  return data;
}

export async function apiPatch<T>(url: string, body?: any): Promise<ApiResponse<T>> {
  const { data } = await api.patch<ApiResponse<T>>(url, body);
  return data;
}

export async function apiDelete<T>(url: string): Promise<ApiResponse<T>> {
  const { data } = await api.delete<ApiResponse<T>>(url);
  return data;
}
