// The parent PIN is kept for this browser tab only, and sent only to the parent API.
const PIN_KEY = "parentPin";
export const parentPin = {
  get: () => sessionStorage.getItem(PIN_KEY) ?? "",
  set: (pin: string) => sessionStorage.setItem(PIN_KEY, pin),
  clear: () => sessionStorage.removeItem(PIN_KEY),
};

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (url.startsWith("/api/parent/") && parentPin.get()) headers["X-Parent-Pin"] = parentPin.get();
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `The server answered ${res.status}.`);
  return data as T;
}

export const api = {
  get: <T,>(url: string) => call<T>("GET", url),
  post: <T,>(url: string, body: unknown) => call<T>("POST", url, body),
  del: <T,>(url: string) => call<T>("DELETE", url),
};
