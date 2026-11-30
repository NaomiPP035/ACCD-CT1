const WINDOW_MS = 60 * 1000;
const REQUESTS_PER_MINUTE = 12;
const DEFAULT_DAILY_LIMIT = 300;
const MAX_TRACKED_CLIENTS = 5000;
const clientRequests = new Map();
let currentDay = new Date().toISOString().slice(0, 10);
let dailyRequests = 0;

function respond(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  for (const [name, value] of Object.entries(headers)) {
    res.setHeader(name, value);
  }
  res.end(JSON.stringify(body));
}

function readDailyLimit() {
  const rawLimit = process.env.DAILY_API_LIMIT;
  if (!rawLimit) return DEFAULT_DAILY_LIMIT;

  const limit = Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 10000) {
    throw new Error("Invalid daily limit configuration");
  }
  return limit;
}

function clientAddress(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const address = typeof forwarded === "string"
    ? forwarded.split(",").pop().trim()
    : req.socket?.remoteAddress;

  return typeof address === "string" && address.length <= 64
    ? address
    : null;
}

function checkLimits(req, res) {
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  if (today !== currentDay) {
    currentDay = today;
    dailyRequests = 0;
  }

  let dailyLimit;
  try {
    dailyLimit = readDailyLimit();
  } catch {
    respond(res, 500, { error: "API limit configuration is invalid." });
    return false;
  }

  if (dailyRequests >= dailyLimit) {
    const now = new Date();
    const nextDay = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate() + 1
    );
    respond(res, 429, { error: "Daily image request limit reached." }, {
      "Retry-After": String(Math.ceil((nextDay - now.getTime()) / 1000))
    });
    return false;
  }

  const address = clientAddress(req);
  if (!address) {
    respond(res, 400, { error: "Unable to validate this request." });
    return false;
  }

  if (clientRequests.size >= MAX_TRACKED_CLIENTS) {
    for (const [key, entry] of clientRequests) {
      if (now - entry.startedAt >= WINDOW_MS) clientRequests.delete(key);
    }
    if (clientRequests.size >= MAX_TRACKED_CLIENTS) {
      respond(res, 503, { error: "Image service is temporarily busy." });
      return false;
    }
  }

  const entry = clientRequests.get(address);
  if (entry && now - entry.startedAt < WINDOW_MS &&
      entry.count >= REQUESTS_PER_MINUTE) {
    const retryAfter = Math.ceil((entry.startedAt + WINDOW_MS - now) / 1000);
    respond(res, 429, { error: "Too many image requests. Please wait." }, {
      "Retry-After": String(retryAfter)
    });
    return false;
  }

  if (!entry || now - entry.startedAt >= WINDOW_MS) {
    clientRequests.set(address, { startedAt: now, count: 1 });
  } else {
    entry.count += 1;
  }
  dailyRequests += 1;
  return true;
}

function validImageUrl(value, provider) {
  if (typeof value !== "string" || value.length > 2048) return false;

  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;

  const host = url.hostname.toLowerCase();
  const allowedDomains = {
    nasa: [".nasa.gov"],
    giphy: [".giphy.com", "giphy.com"],
    cat: [".thecatapi.com"]
  }[provider];

  return allowedDomains.some(domain =>
    domain.startsWith(".")
      ? host.endsWith(domain)
      : host === domain
  );
}

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    if (!response.ok) throw new Error("Upstream request failed");
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function loadNasaImage() {
  const key = process.env.NASA_API_KEY;
  if (!key) throw new Error("Provider unavailable");

  const url = new URL("https://api.nasa.gov/planetary/apod");
  url.searchParams.set("api_key", key);
  url.searchParams.set("count", "10");

  const data = await fetchJson(url);
  const images = (Array.isArray(data) ? data : [data]).filter(item =>
    item?.media_type === "image" &&
    validImageUrl(item.url, "nasa")
  );
  if (images.length === 0) throw new Error("No image available");

  const selected = images[Math.floor(Math.random() * images.length)];
  return { url: selected.url, title: String(selected.title || "NASA image").slice(0, 200) };
}

async function loadGiphyImage() {
  const key = process.env.GIPHY_API_KEY;
  if (!key) throw new Error("Provider unavailable");

  const url = new URL("https://api.giphy.com/v1/gifs/random");
  url.searchParams.set("api_key", key);
  url.searchParams.set("tag", "space");
  url.searchParams.set("rating", "g");

  const data = await fetchJson(url);
  const imageUrl = data?.data?.images?.original?.url;
  if (!validImageUrl(imageUrl, "giphy")) throw new Error("No image available");
  return { url: imageUrl };
}

async function loadCatImage() {
  const key = process.env.CAT_API_KEY;
  if (!key) throw new Error("Provider unavailable");

  const data = await fetchJson("https://api.thecatapi.com/v1/images/search", {
    headers: { "x-api-key": key }
  });
  const imageUrl = data?.[0]?.url;
  if (!validImageUrl(imageUrl, "cat")) throw new Error("No image available");
  return { url: imageUrl };
}

module.exports = async function handler(req, res) {
  res.setHeader("Vary", "Origin");
  const host = req.headers.host;
  const origin = req.headers.origin;

  if (origin) {
    try {
      if (!host || new URL(origin).host.toLowerCase() !== host.toLowerCase()) {
        respond(res, 403, { error: "Cross-origin requests are not allowed." });
        return;
      }
    } catch {
      respond(res, 400, { error: "Invalid request origin." });
      return;
    }
  }

  if (req.method !== "GET") {
    respond(res, 405, { error: "Method not allowed." }, { Allow: "GET" });
    return;
  }

  let requestUrl;
  try {
    requestUrl = new URL(req.url, `https://${host || "localhost"}`);
  } catch {
    respond(res, 400, { error: "Invalid request." });
    return;
  }
  const queryKeys = [...requestUrl.searchParams.keys()];
  const source = requestUrl.searchParams.get("source");
  const loaders = {
    nasa: loadNasaImage,
    giphy: loadGiphyImage,
    cat: loadCatImage
  };

  if (queryKeys.length !== 1 || queryKeys[0] !== "source" || !loaders[source]) {
    respond(res, 400, { error: "Choose a valid image source." });
    return;
  }

  if (!checkLimits(req, res)) return;

  try {
    const result = await loaders[source]();
    respond(res, 200, result);
  } catch {
    respond(res, 502, { error: "Unable to load an image right now." });
  }
};
