import axios from "axios";

const rawBaseUrl = (import.meta.env.VITE_API_BASE_URL || "").trim();
const fallbackBaseUrl = "/api";
const resolvedBaseUrl =
  rawBaseUrl && (/^https?:\/\//i.test(rawBaseUrl) || rawBaseUrl.startsWith("/"))
    ? rawBaseUrl
    : fallbackBaseUrl;

axios.defaults.baseURL = resolvedBaseUrl.replace(/\/+$/, "");
axios.defaults.withCredentials = true;
axios.defaults.timeout = 15000;

export const getApiErrorMessage = (error: unknown): string => {
  const maybeAxiosError = error as {
    response?: { data?: unknown };
    message?: string;
  };
  const apiMessage = maybeAxiosError?.response?.data as
    | string
    | { message?: string; error?: string }
    | undefined;

  if (typeof apiMessage === "string") return apiMessage;
  if (apiMessage?.message) return apiMessage.message;
  if (apiMessage?.error) return apiMessage.error;
  return maybeAxiosError?.message || "Request failed";
};

