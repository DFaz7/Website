// Calls to a PC's Let Me Know API (PROTOCOL.md). Every call has a time limit: a PC that's off or off the tailnet
// must not hang the screen.

export class ApiError extends Error {
  constructor(kind, status = 0, data = null) {
    super(kind);
    this.kind = kind; // "offline" | "token" | "code" | "own" | "slow" | "full" | "key" | "http"
    this.status = status;
    this.data = data;
  }
}

let changing = 0; // calls that change something on a PC (a pairing, an answer, a new token) still out
export const writing = () => changing > 0;

async function call(base, path, opts = {}) {
  const changes = (opts.method || "GET") !== "GET";
  if (changes) changing++;
  try {
    return await exchange(base, path, opts);
  } finally {
    if (changes) changing--;
  }
}

async function exchange(base, path, { method = "GET", token = "", body, ms = 7000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res;
  let data = null;
  try {
    res = await fetch(base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctl.signal,
      cache: "no-store",
      credentials: "omit",
      mode: "cors",
    });
    // Inside the time limit too: a connection lost while the answer is being read would otherwise wait for ever.
    data = await res.json().catch((e) => {
      if (e instanceof SyntaxError) return null; // an answer that isn't JSON: its status still counts
      throw e;
    });
  } catch {
    throw new ApiError("offline");
  } finally {
    clearTimeout(timer);
  }
  if (res.ok) return data || {};
  const err = data && data.error;
  if (res.status === 401) throw new ApiError("token", 401, data);
  if (res.status === 403 && err === "code") throw new ApiError("code", 403, data);
  // (1.3) An own pairing or /v1/network from a device that isn't the owner's (or a phone removed on the owner's PCs)
  if (res.status === 403 && err === "own") throw new ApiError("own", 403, data);
  if (res.status === 429) throw new ApiError("slow", 429, data);
  if (res.status === 409 && err === "full") throw new ApiError("full", 409, data);
  // PUT /v1/devices/me with a subscription made with another alert key than the PC's (PROTOCOL.md 1.2)
  if (res.status === 409 && err === "key") throw new ApiError("key", 409, data);
  throw new ApiError("http", res.status, data);
}

// No token: whether the app on that PC answers at all (it says only which app and protocol). Short, as it only tells
// apart why another call got no answer.
export const hello = (base) => call(base, "/v1/hello", { ms: 5000 });

// (1.3) `phone`: this device's id (lib/network.mjs), sent with every pairing.
export const pair = (base, code, deviceName, phone = "") =>
  call(base, "/v1/pair", { method: "POST", body: { code, device_name: deviceName, ...(phone ? { phone } : {}) }, ms: 10000 });
// (1.3) No code: the app pairs a device of the owner's own Tailscale account by itself (403 "own" for any other).
export const pairOwn = (base, deviceName, phone) =>
  call(base, "/v1/pair", { method: "POST", body: { own: true, device_name: deviceName, phone }, ms: 10000 });
// (1.3) Every Let Me Know app on the owner's PCs. The PC asks its PCs first (a few seconds), so this one gets longer.
export const network = (pc) => call(pc.url, "/v1/network", { token: pc.token, ms: 12000 });
export const status = (pc) => call(pc.url, "/v1/status", { token: pc.token });
export const setMe = (pc, body) => call(pc.url, "/v1/devices/me", { method: "PUT", token: pc.token, body });
export const devices = (pc) => call(pc.url, "/v1/devices", { token: pc.token });
export const removeDevice = (pc, id) =>
  call(pc.url, `/v1/devices/${encodeURIComponent(id)}`, { method: "DELETE", token: pc.token });
// The PC waits up to 30 s for the alert service before it says how it went.
export const testPush = (pc) => call(pc.url, "/v1/devices/me/test", { method: "POST", token: pc.token, body: {}, ms: 40_000 });
// The PC may take a few seconds to act on it (it waits for its own window), so this one gets longer.
export const answer = (pc, question, ans) =>
  call(pc.url, "/v1/answer", { method: "POST", token: pc.token, body: { question, answer: ans }, ms: 20000 });
export const rotate = (pc) => call(pc.url, "/v1/token/rotate", { method: "POST", token: pc.token, body: {} });
