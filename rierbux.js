#!/usr/bin/env node
/**
 * RIERBUX.COM All-in-One CLI & Automation Bot
 * (Login + Official API v1 + Web REST + Next.js Server Actions + Auto-Refresh Action IDs + Checkout)
 *
 * Semua fitur dalam 1 file (gaya & UX mirip idv.js):
 *  1. Auto-Login BetterAuth (email/password) + support Paste Cookie / Copy as cURL (Google OAuth)
 *  2. Auto-Relogin otomatis jika .session kosong atau expired
 *  3. Cek Saldo RierCoins, Mutasi Transaksi, & Top Up RierCoins (Duitku)
 *  4. Cek Stok Real-Time semua handler (robux-manual, robux-5d, robux-instant, robux-transfer, private-server)
 *  5. Katalog Produk Lengkap (162+ Game Pass/Item, Robux 5 Hari/Instan/Transfer, Private Server) + sync ke products.json
 *  6. Validasi Username Roblox, Cari Game Private Server, & Verifikasi Game Pass (Robux 5 Hari)
 *  7. Keranjang (Cart) Multi-Item & Direct Checkout + Bayar RierCoins (fee Rp 0) atau Duitku (QRIS/VA/E-Wallet)
 *  8. Auto-Refresh Next.js Server Action IDs dari JS bundle jika rierbux.com update deploy
 *  9. Riwayat Pesanan, Detail & Live Watch Order (RB-...), Cancel Unpaid, Retry Failed, & Official API Key (rb_...)
 *
 * Cara pakai CLI:
 *   node rierbux.js                                                     → Menu interaktif lengkap
 *   node rierbux.js login [--email <e> --password <p> | --cookie]       → Login & simpan .session
 *   node rierbux.js logout                                              → Logout resmi & hapus .session
 *   node rierbux.js balance [--tx [limit]]                              → Cek saldo RierCoins (+ mutasi)
 *   node rierbux.js stock                                               → Cek stok real-time semua handler
 *   node rierbux.js list [--search <q>] [--method <m>]                  → Daftar semua produk
 *   node rierbux.js items <slug|robux-5-hari|robux-instan|robux-transfer> → Daftar varian & item produk
 *   node rierbux.js sync [--all]                                        → Sync katalog lengkap ke products.json
 *   node rierbux.js roblox <username>                                   → Cek validitas username Roblox
 *   node rierbux.js games <query>                                       → Cari game Roblox (Private Server)
 *   node rierbux.js ps <rootPlaceId>                                    → Detail & harga Private Server
 *   node rierbux.js buy --slug <slug> --item <id> --roblox <u> [opts]   → Checkout (default DRY-RUN, tambah --confirm)
 *   node rierbux.js cart [list|add|remove|clear|checkout]               → Kelola keranjang & checkout multi-item
 *   node rierbux.js topup --amount <nominal> --pm <id> [--confirm]      → Top up saldo RierCoins via Duitku
 *   node rierbux.js orders [limit] [--status paid|unpaid]               → Lihat riwayat pesanan
 *   node rierbux.js order <RB-...> [--watch|--pay balance|--cancel]     → Detail, bayar, atau batalkan order
 *   node rierbux.js apikey [create [name] | set <rb_...> | revoke <id>] → Kelola Official API Key (/api/v1)
 *   node rierbux.js refresh-actions                                     → Refresh Next-Action hash terbaru dari live JS
 *
 * Bisa juga di-import sebagai module:
 *   const { RierBuxBot } = require("./rierbux.js");
 */

const fs = require("fs");
const path = require("path");
const dns = require("dns");
const readline = require("readline");

// Hindari IPv6 ConnectTimeoutError
try {
  dns.setDefaultResultOrder("ipv4first");
} catch {}

// Load .env (pakai dotenv jika terpasang, atau built-in fallback agar jalan tanpa npm install)
(function loadEnv() {
  try {
    require("dotenv").config();
    return;
  } catch {}
  const envPath = path.resolve(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf-8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (process.env[k] === undefined) process.env[k] = v;
  }
})();

// ─── Konfigurasi & Paths ─────────────────────────────────────────────────────
const BASE_URL = (process.env.RIERBUX_BASE_URL || "https://rierbux.com").replace(/\/+$/, "");
const DATA_DIR = process.env.RIERBUX_DATA_DIR ? path.resolve(process.env.RIERBUX_DATA_DIR) : __dirname;
const SESSION_PATH = path.resolve(DATA_DIR, ".session");
const ACTION_CACHE_PATH = path.resolve(DATA_DIR, ".action-cache.json");
const PRODUCTS_PATH = path.resolve(__dirname, "products.json");
const TRANSACTIONS_PATH = path.resolve(DATA_DIR, "transactions.json");

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

// Status gangguan sesaat di gateway/Cloudflare (bukan kesalahan permintaan) yang layak dicoba ulang
const TRANSIENT_HTTP_STATUS = new Set([429, 502, 503, 504, 520, 521, 522, 523, 524]);
const READ_RETRY_DELAYS_MS = [1000, 3000, 6000];

// Default Next.js Server Action IDs (live-verified; otomatis di-refresh dari JS chunks bila berubah)
const DEFAULT_ACTION_IDS = {
  // Cart
  addToCartAction: "7f208747d1bc496ab8b9f1fdddfeb90fe8d770a0f1",
  addLimitedToCartAction: "7f02c86f2914e78a73adae4245d36785a82a95b613",
  updateCartQuantityAction: "7f05b2443f535a7cc32d5cd945b0bc5325fad19a1e",
  removeFromCartAction: "7ff560b1c19a5ec60632c31cd7952de8732fb05f6a",
  removeMultipleFromCartAction: "7f4ec4ccf03b1fc8ff6b340def2e746c8989983eef",
  checkoutCartAction: "7f727300449a34afb464ad1aa3688489e4a444eed3",

  // Direct Checkout
  checkoutProductAction: "7fe1d28a09756407da6fad2efffdaaa35fd2bb9f87",
  checkoutTopupAction: "7f5174b68d9349f044b28dcb54fd3ce37750bfc054",
  checkoutInstantAction: "7f7bf1e4348e25f76c70f109a9c20cb124a5df442a",
  checkoutTransferAction: "7f938e85291e70aae0d7548e63de737bf0efd6089e",
  checkoutLimitedAction: "7f6d0e1dacc61c3d5374c999f35550e521b98f3baa",

  // Game Pass Verification (Robux 5 Hari)
  checkGamePassAction: "7faa0d7da08fd30227fbb39535d70b742f6f0a72e7",
  checkGamePassByIdAction: "7fead0b7e8dfab3f16e300321377b40907569cf943",

  // Order Payment & Lifecycle
  validatePromoCodeAction: "7f1dd9678be64a8a36b7d17947b13b544aeec4b835",
  payWithBalanceAction: "7f8ede284642c3ea0a0a9e25fae6e9303e07f7bf65",
  createPaymentAction: "7fee7ff305d73bd85fa7006d44b0c2369d2c94e772",
  cancelUnpaidOrderAction: "7f317dee41f9013a6fd578ea59cec2dea153cabf4a",
  retryFailedItemAction: "7f9b7995c0c11309c939654d915ab012e02018acd0",
  changeFailedItemRecipientAction: "7ffdfa0fb1681114376ddbe1aa4969fb2e86f46c7b",
  createReviewAction: "7f8be9c253e4a04feb41cab9b9fd68fbb67cbe7300",
  toggleReviewHelpfulAction: "7f44d9b0309fbd836b55f0865ffefa26a0504fc6c4",
  exportOrdersCsvAction: "7f850b65ea35ae21c451c1357eccf18f0a85348faa",

  // RierCoins
  createTopupWithPaymentAction: "7f644eb98ca2fb47fb236fa3ff6e238afc67dbf031",
  exportTransactionsCsvAction: "7f92f826e4878cde1ca39e5b94f8be9f7455619f21",

  // API Keys
  createApiKeyAction: "7f7b6773b27eae6e0e0659fd71c967d269d14bae90",
  revokeApiKeyAction: "7fd4b602e34711b710ac4dd0e52bf7d107c7214bc5",

  // Private Server Management
  regenerateLinkAction: "7ffdf857f197721680eedecacd0d171487c4bd79b4",
  shutdownPrivateServerAction: "7f92a15cda18d64100341286fa958efb6a278eda95",
  addPrivateServerUserAction: "7fbbcdd1b978f6e8422f0c0d34837b1383cba490f8",
  removePrivateServerUserAction: "7f023fdec55d490874297ceb11c7de4f891b5ad9d8",

  // Membership, Profile, Security & Notifications
  createMembershipOrderAction: "7f43eaba45d00e714d2e08eb6f95565f331272959f",
  payMembershipWithBalanceAction: "7fb1c5e64ae5a5688093e585b8ca8906cedab03ac1",
  whatsAppSetupAction: "7f807081606783e3080b1017f888c7909f8a321036",
  claimRankRewardAction: "7facbd8a0c61f9407369654b406a0dc9449b1d7e63",
  updateProfileAction: "7fff8b94a4764b915094fa9ad477c06323fdf28164",
  notifyPasswordChangedAction: "7f8103f3bc15ddec87f7d438f63d48bef7c9f5c1b4",
  setPasswordAction: "7f35b0781066799a13d6894dc3f10b93119f34c4b7",
  removePasswordAction: "7fceddef6cd3d5f4d2bcefd65181c3299f7afa4c17",
  subscribePushAction: "7fa676bff384c6a50577a53606a165af59a51dde7b",
  unsubscribePushAction: "7f5fd76d6623f5bba9c616546fd6485425cb068ca2",
  updateEmailNotificationsAction: "7f1d66db50f2c40bf99c38a99ef6bd05177a8447ae",
  updatePushNotificationsAction: "7fdd412d5a5db0f9c8d9817b98dc8efa286631109e",

  // Chat Admin & Stickers (Rier-chan)
  sendChatMessageAction: "7ffaf766f0ceca679ad1e14207c993264d77de4c22",
  markChatReadAction: "7f9f4f0805f63ab4c956fb2ab7b71402dba95a290d",
  editChatMessageAction: "7f3a432fc5c2bd265a8a0ecc0e1cbfc2e98e0445dd",
  deleteChatMessageAction: "7f925e0576035278ff229b90a77150df96384fa2fe",
  setChatMessagePinnedAction: "7f76658b8cde985650b2eccd7360b23878fa521626",
  saveStickerFromMessageAction: "7f35780f912e31241ffc7fdbbbe11a982d799269fb",
  unsaveStickerFromMessageAction: "7f21b8a4d45db735b0efd8e4d063b3855d1a883c7a",
  createPersonalStickersAction: "7faae602a51e45c64212b6ed7fb35e13e320bbd12c",
  deletePersonalStickerAction: "7f491329a05817d58d6aaa05c35b557f022967cbbb",
};

// ─── Utilities ───────────────────────────────────────────────────────────────
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fmtRp(num) {
  if (num === null || num === undefined || Number.isNaN(Number(num))) return "-";
  return "Rp " + Math.round(Number(num)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function fmtNum(num) {
  if (num === null || num === undefined) return "∞";
  return Number(num).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function toUploadUrl(p) {
  if (!p) return null;
  const s = String(p).trim();
  if (!s) return null;
  if (s.startsWith("http://") || s.startsWith("https://")) return s;
  return `https://uploads.rierbux.com/${s.replace(/^\/+/, "")}`;
}

function fmtWIB(input = new Date()) {
  if (!input) return "-";
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return String(input);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t)?.value || "00";
  return `${get("day")}-${get("month")}-${get("year")} ${get("hour")}:${get("minute")}:${get("second")} WIB`;
}

function fmtWibParts(input = new Date()) {
  if (input === null || input === undefined) return null;
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t)?.value || "00";
  const monthShort = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
  }).format(d);
  return {
    day: get("day"),
    month: get("month"),
    year: get("year"),
    hour: get("hour"),
    minute: get("minute"),
    dayKey: `${get("year")}-${get("month")}-${get("day")}`,
    clock: `${get("hour")}:${get("minute")} WIB`,
    dateTime: `${get("day")}-${get("month")}-${get("year")} ${get("hour")}:${get("minute")} WIB`,
    shortDate: monthShort,
    iso: d.toISOString(),
  };
}

function fmtWibClock(input) {
  return fmtWibParts(input)?.clock || null;
}

const HANDLER_DISPLAY_NAMES = {
  "robux-manual": "Robux Manual",
  "robux-5d": "Robux 5 Hari",
  "robux-instant": "Robux Instan",
  "robux-transfer": "Robux Transfer",
  "private-server": "Private Server",
};

function isValidClock24(s) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || "").trim());
}

/**
 * Parse jadwal operasional harian (open & close WIB) dari halaman /contact RierBux.
 * Mendukung prop RSC terstruktur (`{"close":"21:00","open":"12:00"}` maupun versi escaped `\"`)
 * serta fallback teks `12:00–21:00 WIB`.
 */
function parseContactSchedule(raw) {
  const txt = String(raw || "");
  if (!txt) return null;

  const patterns = [
    /\\?"open\\?"\s*:\s*\\?"([0-2]\d:[0-5]\d)\\?"\s*,\s*\\?"close\\?"\s*:\s*\\?"([0-2]\d:[0-5]\d)\\?"/,
    /\\?"close\\?"\s*:\s*\\?"([0-2]\d:[0-5]\d)\\?"\s*,\s*\\?"open\\?"\s*:\s*\\?"([0-2]\d:[0-5]\d)\\?"/,
    /\b([0-2]\d:[0-5]\d)\s*[–—-]\s*([0-2]\d:[0-5]\d)\s*WIB\b/i,
  ];

  for (let i = 0; i < patterns.length; i++) {
    const m = txt.match(patterns[i]);
    if (!m) continue;
    const open = i === 1 ? m[2] : m[1];
    const close = i === 1 ? m[1] : m[2];
    if (isValidClock24(open) && isValidClock24(close)) {
      return {
        open,
        close,
        label: `${open}–${close} WIB`,
        source: i < 2 ? "contact_rsc" : "contact_text",
      };
    }
  }
  return null;
}

function formatPurchaseBlock(block, nowMs = Date.now()) {
  if (!block || typeof block !== "object") return null;
  const opensAtMs = typeof block.opensAtMs === "number" && Number.isFinite(block.opensAtMs) ? block.opensAtMs : null;
  const p = opensAtMs !== null ? fmtWibParts(opensAtMs) : null;
  const nowP = fmtWibParts(nowMs);
  const reason = block.reason || null;
  let displayLabel = block.label || block.shortLabel || "Dijeda";
  let shortLabel = block.shortLabel || displayLabel;

  if (p) {
    const sameDay = reason === "schedule" || (nowP && p.dayKey === nowP.dayKey);
    displayLabel = sameDay ? `Buka ${p.clock}` : `Buka ${p.shortDate} ${p.clock}`;
    shortLabel = sameDay ? `Buka ${p.clock}` : `Buka ${p.shortDate}`;
  }

  return {
    reason,
    label: block.label || displayLabel,
    shortLabel,
    displayLabel,
    opensAtMs,
    opensAtIso: p?.iso || null,
    opensAtWib: p?.dateTime || null,
    opensAtTimeWib: p?.clock || null,
  };
}

/**
 * Gabungkan data publik `/api/store/status`, jadwal `/contact`, dan `purchaseBlock` dari `/api/products/robux-stock`
 * menjadi ringkasan jam buka & status operasional RierBux yang siap dipakai SDK, API, UI, CLI, dan Sheet Meta.
 */
function buildStoreHoursSummary({ status = null, schedule = null, stock = null, nowMs = Date.now() } = {}) {
  const storeOpen = status ? status.storeOpen !== false : null;
  const rawAdmin = status?.admin && typeof status.admin === "object" ? status.admin : null;
  const adminOnline = rawAdmin ? Boolean(rawAdmin.online) : null;
  const rawOpensAtMs =
    rawAdmin && typeof rawAdmin.opensAtMs === "number" && Number.isFinite(rawAdmin.opensAtMs)
      ? rawAdmin.opensAtMs
      : null;
  const opensParts = rawOpensAtMs !== null ? fmtWibParts(rawOpensAtMs) : null;

  let kind = "unknown";
  let adminLabel = "Status admin belum diketahui";
  let adminShortLabel = "Unknown";
  let statusLabel = "Status toko belum diketahui";
  let shortLabel = "Status Unknown";

  if (storeOpen === false) {
    kind = "closed";
    adminLabel = opensParts ? `Toko tutup · buka ${opensParts.clock}` : "Toko sedang tutup";
    adminShortLabel = opensParts ? `Tutup · buka ${opensParts.clock}` : "Toko Tutup";
    statusLabel = opensParts ? `Toko Tutup · Buka ${opensParts.clock}` : "Toko Tutup";
    shortLabel = opensParts ? `Toko Tutup · ${opensParts.clock}` : "Toko Tutup";
  } else if (storeOpen === true) {
    if (adminOnline === true) {
      kind = "live";
      adminLabel = "Admin Online";
      adminShortLabel = "Online";
      statusLabel = "Toko Buka · Admin Online";
      shortLabel = "Buka · Admin Online";
    } else if (adminOnline === false) {
      kind = "admin-offline";
      if (opensParts) {
        adminLabel = `Admin online jam ${opensParts.clock}`;
        adminShortLabel = `Offline · aktif lagi ${opensParts.clock}`;
        statusLabel = `Toko Buka · Admin online jam ${opensParts.clock}`;
        shortLabel = `Admin Offline · Buka ${opensParts.clock}`;
      } else {
        adminLabel = "Admin lagi offline";
        adminShortLabel = "Offline";
        statusLabel = "Toko Buka · Admin lagi offline";
        shortLabel = "Admin Offline";
      }
    } else {
      kind = "live";
      adminLabel = "Toko Buka";
      adminShortLabel = "Buka";
      statusLabel = "Toko Buka";
      shortLabel = "Toko Buka";
    }
  }

  const rawHandlers = [];
  if (stock?.manual) rawHandlers.push(stock.manual);
  if (Array.isArray(stock?.handlerStocks)) rawHandlers.push(...stock.handlerStocks);

  const seenHandlers = new Set();
  const handlers = [];
  for (const h of rawHandlers) {
    if (!h || !h.handlerId || seenHandlers.has(h.handlerId)) continue;
    seenHandlers.add(h.handlerId);
    const pb = formatPurchaseBlock(h.purchaseBlock, nowMs);
    const total = h.total !== undefined ? h.total : (h.stock !== undefined ? h.stock : null);
    handlers.push({
      handlerId: h.handlerId,
      label: HANDLER_DISPLAY_NAMES[h.handlerId] || h.handlerId,
      status: h.status || "unknown",
      total,
      blocked: Boolean(pb),
      purchaseBlock: pb,
      blockLabel: pb?.displayLabel || null,
    });
  }
  const blockedHandlers = handlers.filter((h) => h.blocked);

  const metaParts = [shortLabel];
  if (schedule?.label) metaParts.push(`Jam ${schedule.label}`);
  if (blockedHandlers.length) {
    metaParts.push(`Jeda: ${blockedHandlers.map((h) => `${h.label} (${h.blockLabel})`).join(", ")}`);
  }

  return {
    fetchedAt: new Date(nowMs).toISOString(),
    fetchedAtWib: fmtWIB(nowMs),
    timezone: "Asia/Jakarta",
    schedule: schedule
      ? { open: schedule.open, close: schedule.close, label: schedule.label, source: schedule.source || "contact" }
      : null,
    storeOpen,
    kind,
    admin: {
      online: adminOnline,
      opensAtMs: rawOpensAtMs,
      opensAtIso: opensParts?.iso || null,
      opensAtWib: opensParts?.dateTime || null,
      opensAtTimeWib: opensParts?.clock || null,
      label: adminLabel,
      shortLabel: adminShortLabel,
    },
    statusLabel,
    shortLabel,
    metaSummary: metaParts.join(" | "),
    notice: status?.notice || null,
    handlers,
    blockedHandlers,
  };
}

function saveTransactionLog(entry) {
  let logs = [];
  if (fs.existsSync(TRANSACTIONS_PATH)) {
    try {
      logs = JSON.parse(fs.readFileSync(TRANSACTIONS_PATH, "utf-8"));
      if (!Array.isArray(logs)) logs = [];
    } catch {
      logs = [];
    }
  }
  logs.unshift({
    saved_at: new Date().toISOString(),
    saved_wib: fmtWIB(),
    ...entry,
  });
  fs.mkdirSync(path.dirname(TRANSACTIONS_PATH), { recursive: true });
  fs.writeFileSync(TRANSACTIONS_PATH, JSON.stringify(logs, null, 2));
}

// ─── CookieJar ───────────────────────────────────────────────────────────────
class CookieJar {
  constructor(initial = "") {
    this.map = new Map();
    if (initial) this.addCookieHeader(initial);
  }

  addCookieHeader(cookieStr) {
    for (const part of String(cookieStr || "").split(";")) {
      const idx = part.indexOf("=");
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) this.map.set(k, v);
    }
  }

  addSetCookies(setCookieHeaders) {
    if (!Array.isArray(setCookieHeaders)) return;
    for (const sc of setCookieHeaders) {
      const first = String(sc).split(";")[0];
      const idx = first.indexOf("=");
      if (idx <= 0) continue;
      const k = first.slice(0, idx).trim();
      const v = first.slice(idx + 1).trim();
      if (!k) continue;
      if (v === "" || /Max-Age=0/i.test(sc)) {
        this.map.delete(k);
      } else {
        this.map.set(k, v);
      }
    }
  }

  get(name) {
    return this.map.get(name) || null;
  }

  toHeader() {
    return [...this.map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  size() {
    return this.map.size;
  }
}

/** Ekstrak cookie dari input bebas: Cookie header, Copy as cURL, atau nilai __Secure-rierbux.session_token saja */
function extractCookiesFromInput(rawInput) {
  let s = String(rawInput || "").trim();
  if (!s) return "";

  const curlCookie =
    s.match(/-H\s+["']cookie:\s*([^"']+)["']/i) ||
    s.match(/(?:-b|--cookie)\s+["']([^"']+)["']/i);
  if (curlCookie) {
    s = curlCookie[1].trim();
  }

  s = s.replace(/^cookie:\s*/i, "").trim();

  // Jika user cuma paste nilai token tanpa nama cookie
  if (!s.includes("=")) {
    return `__Secure-rierbux.session_token=${s}`;
  }
  return s;
}

// ─── RSC / Next.js Flight Parsers ────────────────────────────────────────────

/** Gabungkan semua payload RSC dari HTML (`self.__next_f.push([1,"..."])`) atau raw RSC response */
function extractRscText(raw) {
  const str = String(raw || "");
  if (!str.includes("__next_f.push")) return str;

  const chunks = [];
  const re = /self\.__next_f\.push\(\[1,"((?:\\.|[^"\\])*)"\]\)/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    try {
      chunks.push(JSON.parse(`"${m[1]}"`));
    } catch {
      chunks.push(m[1]);
    }
  }
  return chunks.length ? chunks.join("") : str;
}

/** Ekstrak JSON object/array seimbang dimulai dari index `start` (`{` atau `[`) */
function extractBalancedJson(str, start) {
  if (start < 0 || start >= str.length) return null;
  const open = str[start];
  const close = open === "{" ? "}" : open === "[" ? "]" : null;
  if (!close) return null;

  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (ch === "\\") {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === open) {
      depth++;
    } else if (ch === close) {
      depth--;
      if (depth === 0) {
        const slice = str.slice(start, i + 1);
        try {
          return JSON.parse(slice);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Cari semua nilai JSON untuk key tertentu di dalam payload RSC */
function findAllJsonValuesByKey(rscText, keyName) {
  const results = [];
  const needle = `"${keyName}":`;
  let pos = 0;
  while (true) {
    const idx = rscText.indexOf(needle, pos);
    if (idx === -1) break;
    const valStart = idx + needle.length;
    const ch = rscText[valStart];
    if (ch === "{" || ch === "[") {
      const parsed = extractBalancedJson(rscText, valStart);
      if (parsed !== null) results.push(parsed);
    }
    pos = valStart + 1;
  }
  return results;
}

/** Parse CSV sederhana (dengan support tanda kutip) */
function parseCsv(csvText) {
  const clean = String(csvText || "").replace(/^\uFEFF/, "").trim();
  if (!clean) return [];
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => {
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = r[idx] ?? "";
    });
    return obj;
  });
}

/**
 * Body Server Action: teks berawalan "$" dibaca server sebagai referensi, jadi ditulis "$$" (sama seperti
 * encodeReply React). Tanpa ini password seperti "$abc12" membuat checkout error. "$undefined" = penanda kosong.
 */
function encodeActionBody(inputObj) {
  return JSON.stringify([inputObj === undefined ? "$undefined" : inputObj], (_, v) =>
    typeof v === "string" && v.startsWith("$") && v !== "$undefined" ? `$${v}` : v
  );
}

/** Parse response Next.js Server Action (`text/x-component` + `x-action-redirect`) */
function parseServerActionResponse(res, rawText) {
  const redirectHeader = res.headers.get("x-action-redirect") || "";
  const redirectUrl = redirectHeader ? redirectHeader.split(";")[0].trim() : null;

  const lines = String(rawText || "").split("\n");
  const chunks = {};
  let textPayload = null;

  for (const line of lines) {
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const id = line.slice(0, colon);
    const body = line.slice(colon + 1);

    // Format text besar RSC: 2:T<hexlen>,<content>
    const tMatch = body.match(/^T([0-9a-fA-F]+),([\s\S]*)$/);
    if (tMatch) {
      textPayload = tMatch[2];
      chunks[id] = textPayload;
      continue;
    }
    try {
      chunks[id] = JSON.parse(body);
    } catch {
      chunks[id] = body;
    }
  }

  // Ambil hasil action utama (biasanya chunk "1")
  let result = chunks["1"] !== undefined ? chunks["1"] : null;

  // Resolusi referensi "$2" untuk text/CSV besar
  if (result && typeof result === "object" && result.data && typeof result.data === "object") {
    for (const [k, v] of Object.entries(result.data)) {
      if (typeof v === "string" && v.startsWith("$")) {
        const refId = v.slice(1);
        if (chunks[refId] !== undefined) result.data[k] = chunks[refId];
      }
    }
  }

  // Cek NEXT_REDIRECT di RSC error/digest jika header tidak terisi
  let finalRedirect = redirectUrl;
  if (!finalRedirect) {
    const digestMatch = String(rawText || "").match(/NEXT_REDIRECT;(?:push|replace);([^;"\\]+);/);
    if (digestMatch) finalRedirect = digestMatch[1];
  }

  // Cek apakah textPayload adalah CSV penuh (multi-line)
  if (textPayload && rawText.includes("\n")) {
    const tIdx = rawText.indexOf(textPayload);
    if (tIdx >= 0) {
      // Ambil sisa stream sampai sebelum chunk berikutnya jika ada
      const tail = rawText.slice(tIdx);
      const nextChunkIdx = tail.search(/\n[0-9a-f]+:\{/);
      const fullText = nextChunkIdx > 0 ? tail.slice(0, nextChunkIdx) : tail;
      if (result && result.data && typeof result.data.csv === "string") {
        result.data.csv = fullText;
      } else {
        textPayload = fullText;
      }
    }
  }

  return {
    status: res.status,
    redirectUrl: finalRedirect,
    data: result?.data ?? (result && !result.serverError && !result.validationErrors ? result : null),
    serverError: result?.serverError || null,
    validationErrors: result?.validationErrors || null,
    rawChunks: chunks,
    textPayload,
    rawText,
  };
}

function formatValidationErrors(ve) {
  if (!ve || typeof ve !== "object") return "";
  const parts = [];
  for (const [k, v] of Object.entries(ve)) {
    if (k === "_errors" && Array.isArray(v) && v.length) {
      parts.push(v.join(", "));
    } else if (v && typeof v === "object" && Array.isArray(v._errors) && v._errors.length) {
      parts.push(`${k}: ${v._errors.join(", ")}`);
    } else if (v && typeof v === "object") {
      const nested = formatValidationErrors(v);
      if (nested) parts.push(`${k}.${nested}`);
    }
  }
  return parts.join(" | ");
}

// ─── RierBuxBot Class ────────────────────────────────────────────────────────
class RierBuxBot {
  constructor(opts = {}) {
    this.baseUrl = (opts.baseUrl || BASE_URL).replace(/\/+$/, "");
    this.email = opts.email || process.env.RIERBUX_EMAIL || "";
    this.password = opts.password || process.env.RIERBUX_PASSWORD || "";
    this.apiKey = opts.apiKey || process.env.RIERBUX_API_KEY || "";
    this.sessionPath = opts.sessionPath || SESSION_PATH;
    this.actionCachePath = opts.actionCachePath || ACTION_CACHE_PATH;
    this.readRetryDelaysMs = opts.readRetryDelaysMs || READ_RETRY_DELAYS_MS;
    this.readTimeoutMs = opts.readTimeoutMs || 20_000;

    this.session = null;
    this.jar = new CookieJar();
    this.actionIds = { ...DEFAULT_ACTION_IDS };
    this._scheduleCache = { data: null, at: 0 };

    this.loadActionCache();
    this.loadSession();

    // Inject cookie dari env jika belum ada .session
    if (!this.jar.size() && process.env.RIERBUX_SESSION_COOKIES) {
      const cleaned = extractCookiesFromInput(process.env.RIERBUX_SESSION_COOKIES);
      if (cleaned) {
        this.jar.addCookieHeader(cleaned);
        this.session = { cookies: this.jar.toHeader(), user: null, apiKey: this.apiKey || null, loginAt: new Date().toISOString() };
      }
    }
  }

  // ── Session & Action Cache Management ─────────────────────────────────────
  loadSession() {
    if (!fs.existsSync(this.sessionPath)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.sessionPath, "utf-8"));
      this.session = parsed;
      this.jar = new CookieJar(parsed.cookies || "");
      if (!this.apiKey && parsed.apiKey) this.apiKey = parsed.apiKey;
      return parsed;
    } catch {
      return null;
    }
  }

  saveSession(data) {
    const merged = {
      ...(this.session || {}),
      ...data,
      cookies: data.cookies !== undefined ? data.cookies : this.jar.toHeader(),
      apiKey: data.apiKey !== undefined ? data.apiKey : (this.apiKey || this.session?.apiKey || null),
      updatedAt: new Date().toISOString(),
    };
    this.session = merged;
    if (merged.cookies) this.jar = new CookieJar(merged.cookies);
    if (merged.apiKey) this.apiKey = merged.apiKey;
    fs.mkdirSync(path.dirname(this.sessionPath), { recursive: true });
    fs.writeFileSync(this.sessionPath, JSON.stringify(merged, null, 2));
    return merged;
  }

  clearSession() {
    this.session = null;
    this.jar = new CookieJar();
    if (fs.existsSync(this.sessionPath)) {
      fs.unlinkSync(this.sessionPath);
    }
  }

  loadActionCache() {
    if (!fs.existsSync(this.actionCachePath)) return;
    try {
      const cached = JSON.parse(fs.readFileSync(this.actionCachePath, "utf-8"));
      if (cached?.actions && typeof cached.actions === "object") {
        this.actionIds = { ...DEFAULT_ACTION_IDS, ...cached.actions };
      }
    } catch {}
  }

  saveActionCache(map) {
    this.actionIds = { ...this.actionIds, ...map };
    fs.mkdirSync(path.dirname(this.actionCachePath), { recursive: true });
    fs.writeFileSync(
      this.actionCachePath,
      JSON.stringify({ updatedAt: new Date().toISOString(), actions: this.actionIds }, null, 2)
    );
  }

  // ── Low-Level HTTP Helpers ────────────────────────────────────────────────
  baseHeaders(extra = {}) {
    const h = {
      "user-agent": USER_AGENT,
      "accept-language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
      ...extra,
    };
    const cookieHeader = this.jar.toHeader();
    if (cookieHeader && !h.cookie) h.cookie = cookieHeader;
    return h;
  }

  absorbSetCookies(res) {
    const sc = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    if (sc && sc.length) {
      this.jar.addSetCookies(sc);
      if (this.session) {
        this.saveSession({ cookies: this.jar.toHeader() });
      }
    }
  }

  /**
   * fetch() untuk permintaan BACA (GET): gangguan sesaat (502/503/504/dst. atau koneksi putus)
   * dicoba ulang. Tanpa ini satu 502 sedetik saja membuat order dicatat FAILED permanen.
   * JANGAN dipakai untuk POST (checkout/bayar): 502 di sana belum tentu gagal, jadi mengulang
   * bisa berarti belanja dua kali.
   */
  async fetchRead(url, init = {}) {
    for (let i = 0; ; i++) {
      const bisaUlang = i < this.readRetryDelaysMs.length;
      let alasan;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(this.readTimeoutMs), ...init });
        if (!bisaUlang || !TRANSIENT_HTTP_STATUS.has(res.status)) return res;
        alasan = `HTTP ${res.status}`;
        await res.body?.cancel().catch(() => {});
      } catch (err) {
        if (!bisaUlang) throw err;
        alasan = err.message;
      }
      const jeda = this.readRetryDelaysMs[i];
      console.log(`🔁 [RETRY ${i + 1}/${this.readRetryDelaysMs.length}] ${new URL(url).pathname} → ${alasan}, coba lagi ${jeda / 1000}d`);
      await new Promise((r) => setTimeout(r, jeda));
    }
  }

  async fetchJson(urlPath, { method = "GET", body, headers = {}, requireAuth = false, _retried = false } = {}) {
    if (requireAuth) await this.ensureAuth();
    const fullUrl = urlPath.startsWith("http") ? urlPath : `${this.baseUrl}${urlPath}`;
    const doFetch = method === "GET" ? this.fetchRead.bind(this) : fetch;
    const res = await doFetch(fullUrl, {
      method,
      headers: this.baseHeaders({
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        origin: this.baseUrl,
        referer: `${this.baseUrl}/`,
        ...headers,
      }),
      body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    });
    this.absorbSetCookies(res);

    if (res.status === 401 && requireAuth && !_retried && this.email && this.password) {
      await this.loginWithEmail(this.email, this.password);
      return this.fetchJson(urlPath, { method, body, headers, requireAuth, _retried: true });
    }

    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { ok: res.ok, status: res.status, json, text, res };
  }

  async fetchV1(urlPath, query = {}) {
    if (!this.apiKey) throw new Error("RIERBUX_API_KEY belum diset.");
    const u = new URL(`${this.baseUrl}${urlPath}`);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      if (Array.isArray(v)) {
        v.forEach((item) => u.searchParams.append(k, String(item)));
      } else {
        u.searchParams.set(k, String(v));
      }
    }
    const res = await this.fetchRead(u.toString(), {
      headers: {
        accept: "application/json",
        authorization: `Bearer ${this.apiKey}`,
        "user-agent": USER_AGENT,
      },
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const errCode = json?.error?.code || res.status;
      const errMsg = json?.error?.message || `HTTP ${res.status}`;
      const err = new Error(`API v1 error (${errCode}): ${errMsg}`);
      err.status = res.status;
      err.code = errCode;
      throw err;
    }
    return json;
  }

  async fetchPageRsc(pagePath, { requireAuth = false, _retried = false } = {}) {
    if (requireAuth) await this.ensureAuth();
    const fullUrl = pagePath.startsWith("http") ? pagePath : `${this.baseUrl}${pagePath}`;
    const res = await this.fetchRead(fullUrl, {
      headers: this.baseHeaders({
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        referer: `${this.baseUrl}/`,
      }),
      redirect: "manual",
    });
    this.absorbSetCookies(res);

    // Jika di-redirect ke /login, sesi expired!
    const loc = res.headers.get("location") || "";
    if (res.status >= 300 && res.status < 400 && loc.includes("/login")) {
      if (requireAuth && !_retried && this.email && this.password) {
        await this.loginWithEmail(this.email, this.password);
        return this.fetchPageRsc(pagePath, { requireAuth, _retried: true });
      }
      throw new Error(`Sesi tidak valid / diarahkan ke ${loc}. Jalankan 'node rierbux.js login'.`);
    }

    // Follow non-login redirects if any
    if (res.status >= 300 && res.status < 400 && loc) {
      return this.fetchPageRsc(loc, { requireAuth, _retried: true });
    }

    const html = await res.text();
    if (!res.ok) {
      throw new Error(`Gagal memuat halaman ${pagePath} (HTTP ${res.status})`);
    }
    return { html, rsc: extractRscText(html), status: res.status };
  }

  /**
   * Ambil payload RSC Flight langsung via header `RSC: 1` (-> `text/x-component`).
   * ~4-5x lebih ringan dari HTML penuh (85 KB vs 400 KB di /private-servers) karena
   * tanpa markup, inline <script> & preload chunk. Isinya JSON flight yang sama persis.
   * Otomatis fallback ke fetchPageRsc() (HTML) kalau server balas HTML / non-flight.
   */
  async fetchPageFlight(pagePath, { requireAuth = false, _retried = false } = {}) {
    if (requireAuth) await this.ensureAuth();
    const fullUrl = pagePath.startsWith("http") ? pagePath : `${this.baseUrl}${pagePath}`;

    let res;
    try {
      res = await fetch(fullUrl, {
        headers: this.baseHeaders({
          accept: "text/x-component",
          rsc: "1",
          referer: `${this.baseUrl}/`,
        }),
        redirect: "manual",
      });
    } catch {
      // Network error -> coba jalur HTML biasa
      return this.fetchPageRsc(pagePath, { requireAuth });
    }
    this.absorbSetCookies(res);

    // Sesi expired -> diarahkan ke /login
    const loc = res.headers.get("location") || "";
    if (res.status >= 300 && res.status < 400 && loc.includes("/login")) {
      if (requireAuth && !_retried && this.email && this.password) {
        await this.loginWithEmail(this.email, this.password);
        return this.fetchPageFlight(pagePath, { requireAuth, _retried: true });
      }
      throw new Error(`Sesi tidak valid / diarahkan ke ${loc}. Jalankan 'node rierbux.js login'.`);
    }
    if (res.status >= 300 && res.status < 400 && loc) {
      return this.fetchPageFlight(loc, { requireAuth, _retried: true });
    }

    const ct = res.headers.get("content-type") || "";
    const body = await res.text();

    // Bukan flight (HTML/error/kosong) -> fallback ke HTML scraping lama
    if (!res.ok || !ct.includes("text/x-component") || !body.trim()) {
      return this.fetchPageRsc(pagePath, { requireAuth });
    }

    return { html: "", rsc: extractRscText(body), status: res.status, flight: true };
  }

  // ── Next.js Server Action Engine + Auto-Refresh ───────────────────────────
  async refreshActionIds(pages = [
    "/",
    "/products/fish-it",
    "/topup/robux-5-hari",
    "/topup/robux-instan",
    "/topup/robux-transfer",
    "/private-servers/2753915549",
    "/limiteds/bighead",
    "/membership",
    "/cart",
    "/coins",
    "/orders",
    "/chat",
    "/game-servers",
    "/profile",
    "/reviews",
    "/settings/api",
    "/settings/profile",
    "/settings/security",
    "/settings/notifications",
  ]) {
    const chunkUrls = new Set();
    for (const p of pages) {
      try {
        const res = await fetch(`${this.baseUrl}${p}`, {
          headers: this.baseHeaders({ accept: "text/html" }),
        });
        const html = await res.text();
        const matches = html.match(/\/_next\/static\/chunks\/[a-zA-Z0-9._\-/]+\.js/g) || [];
        matches.forEach((u) => chunkUrls.add(u));
      } catch {}
    }

    const found = {};
    const re = /createServerReference\)\("([0-9a-f]{40,42})"[^)]*?"([A-Za-z0-9_]+Action)"\)/g;
    const urlArr = [...chunkUrls];

    // Fetch JS chunks secara paralel dalam batch 8
    for (let i = 0; i < urlArr.length; i += 8) {
      const batch = urlArr.slice(i, i + 8);
      await Promise.all(
        batch.map(async (chunkPath) => {
          try {
            const res = await fetch(`${this.baseUrl}${chunkPath}`, {
              headers: { "user-agent": USER_AGENT },
            });
            if (!res.ok) return;
            const js = await res.text();
            let m;
            while ((m = re.exec(js)) !== null) {
              found[m[2]] = m[1];
            }
          } catch {}
        })
      );
    }

    if (Object.keys(found).length > 0) {
      this.saveActionCache(found);
    }
    return { scannedChunks: urlArr.length, foundCount: Object.keys(found).length, found };
  }

  async callServerAction(pagePath, actionName, inputObj, { requireAuth = true, _retriedAuth = false, _retriedAction = false } = {}) {
    if (requireAuth) await this.ensureAuth();
    const actionId = this.actionIds[actionName];
    if (!actionId) {
      throw new Error(`Action ID untuk '${actionName}' tidak ditemukan. Jalankan 'node rierbux.js refresh-actions'.`);
    }

    const fullUrl = `${this.baseUrl}${pagePath}`;
    const res = await fetch(fullUrl, {
      method: "POST",
      headers: this.baseHeaders({
        accept: "text/x-component",
        "content-type": "text/plain;charset=UTF-8",
        "next-action": actionId,
        origin: this.baseUrl,
        referer: fullUrl,
      }),
      body: encodeActionBody(inputObj),
    });
    this.absorbSetCookies(res);

    const rawText = await res.text();

    // Deteksi stale Next-Action setelah RierBux redeploy
    const isStaleAction =
      res.status === 404 ||
      /Failed to find Server Action|was not found on the server/i.test(rawText);
    if (isStaleAction && !_retriedAction) {
      console.log(`🔄 Action ID '${actionName}' kadaluarsa (web baru update). Auto-refresh dari JS bundle...`);
      await this.refreshActionIds([pagePath, "/products/fish-it", "/cart", "/coins", "/orders"]);
      return this.callServerAction(pagePath, actionName, inputObj, {
        requireAuth,
        _retriedAuth,
        _retriedAction: true,
      });
    }

    const parsed = parseServerActionResponse(res, rawText);

    // Cek error sesi expired / unauthenticated
    const isAuthErr =
      res.status === 401 ||
      (parsed.redirectUrl && parsed.redirectUrl.includes("/login")) ||
      /unauthorized|silakan login|masuk dulu|belum login/i.test(String(parsed.serverError || ""));
    if (isAuthErr && requireAuth && !_retriedAuth && this.email && this.password) {
      await this.loginWithEmail(this.email, this.password);
      return this.callServerAction(pagePath, actionName, inputObj, {
        requireAuth,
        _retriedAuth: true,
        _retriedAction,
      });
    }

    if (parsed.serverError) {
      const err = new Error(parsed.serverError);
      err.actionResponse = parsed;
      throw err;
    }
    if (parsed.validationErrors) {
      const msg = formatValidationErrors(parsed.validationErrors) || JSON.stringify(parsed.validationErrors);
      const err = new Error(`Validasi gagal: ${msg}`);
      err.actionResponse = parsed;
      throw err;
    }
    if (!res.ok && !parsed.redirectUrl) {
      throw new Error(`Server Action '${actionName}' gagal (HTTP ${res.status}): ${rawText.slice(0, 200)}`);
    }
    return parsed;
  }

  // ── 1. Authentication (BetterAuth) ────────────────────────────────────────
  async getSession() {
    const r = await this.fetchJson("/api/auth/get-session");
    if (!r.ok || !r.json || !r.json.user) return null;
    return r.json;
  }

  async loginWithEmail(email = this.email, password = this.password) {
    if (!email || !password) {
      throw new Error("Email & password wajib diisi (set RIERBUX_EMAIL & RIERBUX_PASSWORD di .env atau pakai --email / --password).");
    }
    this.jar = new CookieJar();
    const res = await fetch(`${this.baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        origin: this.baseUrl,
        referer: `${this.baseUrl}/login`,
        "user-agent": USER_AGENT,
      },
      body: JSON.stringify({ email, password, rememberMe: true }),
    });
    this.absorbSetCookies(res);
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(`Login gagal (${data?.code || res.status}): ${data?.message || JSON.stringify(data)}`);
    }

    const sessCheck = await this.getSession();
    const saved = this.saveSession({
      cookies: this.jar.toHeader(),
      sessionToken: this.jar.get("__Secure-rierbux.session_token"),
      user: sessCheck?.user || data?.user || { email },
      sessionExpiresAt: sessCheck?.session?.expiresAt || null,
      loginAt: new Date().toISOString(),
    });
    return saved;
  }

  async loginWithCookie(rawCookieInput) {
    const cookies = extractCookiesFromInput(rawCookieInput);
    if (!cookies) throw new Error("Input cookie kosong.");
    this.jar = new CookieJar(cookies);
    const sess = await this.getSession();
    if (!sess || !sess.user) {
      this.jar = new CookieJar();
      throw new Error("Cookie tidak valid atau sudah expired (/api/auth/get-session mengembalikan null).");
    }
    return this.saveSession({
      cookies: this.jar.toHeader(),
      sessionToken: this.jar.get("__Secure-rierbux.session_token"),
      user: sess.user,
      sessionExpiresAt: sess.session?.expiresAt || null,
      loginAt: new Date().toISOString(),
    });
  }

  async ensureAuth() {
    if (this.jar.size() > 0) {
      // Cek expire lokal jika tercatat
      if (this.session?.sessionExpiresAt) {
        const expMs = new Date(this.session.sessionExpiresAt).getTime();
        if (!Number.isNaN(expMs) && expMs > Date.now() + 60_000) return true;
      } else {
        return true;
      }
    }
    if (this.email && this.password) {
      await this.loginWithEmail(this.email, this.password);
      return true;
    }
    throw new Error("Belum login! Jalankan 'node rierbux.js login' atau isi RIERBUX_EMAIL & RIERBUX_PASSWORD di .env.");
  }

  async logout() {
    let status = null;
    if (this.jar.size() > 0) {
      const r = await this.fetchJson("/api/auth/sign-out", { method: "POST", body: {} }).catch(() => null);
      status = r?.status || null;
    }
    this.clearSession();
    return { ok: true, status };
  }

  // ── 2. Official API Key (/settings/api & /api/v1) ─────────────────────────
  async createApiKey(name = "RierBux CLI") {
    const cleanName = String(name || "RierBux CLI").trim().slice(0, 32);
    const res = await this.callServerAction("/settings/api", "createApiKeyAction", { name: cleanName });
    const key = res.data?.key || res.data?.apiKey || res.data?.rawKey || null;
    if (key) {
      this.apiKey = key;
      this.saveSession({ apiKey: key });
    }
    return res.data;
  }

  async revokeApiKey(keyId) {
    const res = await this.callServerAction("/settings/api", "revokeApiKeyAction", { keyId: String(keyId) });
    return res.data;
  }

  async listApiKeys() {
    const { rsc } = await this.fetchPageRsc("/settings/api", { requireAuth: true });
    const lists = findAllJsonValuesByKey(rsc, "apiKeys");
    if (lists.length) return lists[0];
    const keys2 = findAllJsonValuesByKey(rsc, "keys");
    return keys2[0] || [];
  }

  // ── 3. Saldo RierCoins, Mutasi & Top Up ───────────────────────────────────
  async getCoinsPageData({ topupPage = 1 } = {}) {
    const qs = topupPage > 1 ? `?topupPage=${Number(topupPage)}` : "";
    const { rsc } = await this.fetchPageRsc(`/coins${qs}`, { requireAuth: true });

    // Parse saldo: pola `"children":"603 RC"` atau `"603 RC"`
    let riercoins = null;
    const rcMatch = rsc.match(/"children":"([\d.,]+)\s*RC"/);
    if (rcMatch) {
      riercoins = parseInt(rcMatch[1].replace(/[^\d]/g, ""), 10);
    }

    const paymentMethodsList = findAllJsonValuesByKey(rsc, "paymentMethods");
    const paymentMethods = (paymentMethodsList.find((a) => Array.isArray(a) && a.length > 0) || []).map((pm) => ({
      ...pm,
      imageUrl: toUploadUrl(pm.imagePath),
    }));

    const topupsList = findAllJsonValuesByKey(rsc, "topups");
    const rawTopups = topupsList.find((a) => Array.isArray(a)) || [];
    const topups = rawTopups.map((t) => ({
      ...t,
      createdAt: typeof t.createdAt === "string" ? t.createdAt.replace(/^\$D/, "") : t.createdAt,
      paymentExpiredAt: typeof t.paymentExpiredAt === "string" ? t.paymentExpiredAt.replace(/^\$D/, "") : t.paymentExpiredAt,
    }));

    // Cari pagination topups di sekitar key `"topups":[`
    let totalPages = 1;
    const tpIdx = rsc.indexOf('"topups":[');
    if (tpIdx !== -1) {
      const sliceAfter = rsc.slice(tpIdx, tpIdx + 12000);
      const tpMatch = sliceAfter.match(/"totalPages":(\d+)/);
      if (tpMatch) totalPages = Number(tpMatch[1]) || 1;
    }

    return {
      riercoins,
      paymentMethods,
      topups,
      topupPagination: {
        page: Number(topupPage) || 1,
        totalPages,
        hasNextPage: Number(topupPage) < totalPages,
        hasPrevPage: Number(topupPage) > 1,
      },
    };
  }

  /**
   * Bikin dan bayar pesanan lewat API resmi. Satu kali kirim; pemanggil yang mengulang, dengan key dan
   * isi yang SAMA. Error tanpa `code` = jawabannya tidak jelas, pesanannya bisa saja sudah jadi.
   */
  async buatPesananV1(isi, idempotencyKey, { timeoutMs = 30_000 } = {}) {
    if (!this.apiKey) throw Object.assign(new Error("RIERBUX_API_KEY belum diset."), { code: "missing_api_key" });
    const res = await fetch(`${this.baseUrl}/api/v1/orders`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
        "idempotency-key": idempotencyKey,
        "user-agent": USER_AGENT,
      },
      body: JSON.stringify(isi),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.data?.id) return json.data;
    const err = new Error(json?.error?.message || `RierBux menjawab HTTP ${res.status} tanpa isi yang dikenal`);
    err.status = res.status;
    err.code = res.ok ? undefined : json?.error?.code;
    const tunggu = Number(res.headers.get("retry-after"));
    if (tunggu > 0) err.retryAfterMs = tunggu * 1000;
    throw err;
  }

  async getBalance() {
    if (this.apiKey) {
      try {
        const res = await this.fetchV1("/api/v1/riercoins");
        return { riercoins: res.data.riercoins, source: "api_v1" };
      } catch (err) {
        if (err.code !== "invalid_api_key" && err.code !== "missing_api_key") throw err;
      }
    }
    const page = await this.getCoinsPageData();
    return { riercoins: page.riercoins, source: "rsc", paymentMethods: page.paymentMethods, topups: page.topups };
  }

  async getCoinTransactions({ page = 1, limit = 20, type } = {}) {
    const pg = Math.max(1, Number(page) || 1);
    const lim = Math.max(1, Math.min(100, Number(limit) || 20));
    const normType = type === "topup_bonus" ? "bonus" : type;

    if (this.apiKey) {
      try {
        const res = await this.fetchV1("/api/v1/riercoins/transactions", { page: pg, limit: lim, type: normType });
        const list = res.data?.transactions || res.data?.items || [];
        const p = res.data?.pagination || {};
        if (list.length > 0 || this.jar.size() === 0) {
          return {
            transactions: list,
            pagination: {
              page: p.page || pg,
              limit: p.limit || lim,
              totalItems: p.totalItems ?? list.length,
              totalPages: p.totalPages || Math.max(1, Math.ceil((p.totalItems ?? list.length) / lim)),
              hasNextPage: p.hasNextPage !== undefined ? Boolean(p.hasNextPage) : pg < (p.totalPages || 1),
              hasPrevPage: (p.page || pg) > 1,
            },
            source: "api_v1",
          };
        }
      } catch {}
    }

    // Fallback CSV export via Server Action (punya seluruh riwayat mutasi lengkap!)
    const actionPayload = {};
    if (normType) actionPayload.type = normType;
    const res = await this.callServerAction("/coins", "exportTransactionsCsvAction", actionPayload);
    const rawCsv = res.data?.data?.csv || res.data?.csv || res.textPayload || "";
    const csv = String(rawCsv).replace(/^\uFEFF/, "");
    const rows = parseCsv(csv);
    const allTx = rows.map((r) => ({
      createdAt: r["Tanggal"] || r["\uFEFFTanggal"] || "",
      type: r["Tipe"] || "",
      amount: parseInt(String(r["Jumlah"] || "0").replace(/[^\d\-]/g, ""), 10) || 0,
      description: r["Deskripsi"] || "",
      orderId: (r["ID Pesanan"] || "").replace(/^#/, "") || null,
    }));
    const totalItems = allTx.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / lim));
    const start = (pg - 1) * lim;
    return {
      transactions: allTx.slice(start, start + lim),
      pagination: {
        page: pg,
        limit: lim,
        totalItems,
        totalPages,
        hasNextPage: pg < totalPages,
        hasPrevPage: pg > 1,
      },
      csv,
      source: "csv_action",
    };
  }

  async topupCoins({ amount, paymentMethodId }) {
    const numAmt = parseInt(String(amount).replace(/[^\d]/g, ""), 10);
    if (!numAmt || numAmt < 1000) throw new Error("Nominal topup tidak valid.");
    const res = await this.callServerAction("/coins", "createTopupWithPaymentAction", {
      amount: String(numAmt),
      paymentMethodId: Number(paymentMethodId),
    });
    return {
      amount: numAmt,
      paymentMethodId: Number(paymentMethodId),
      paymentUrl: res.redirectUrl || res.data?.paymentUrl || null,
      raw: res.data,
    };
  }

  // ── 4. Stok Real-Time & Katalog Produk ────────────────────────────────────
  async getStock() {
    const r = await this.fetchJson("/api/products/robux-stock");
    if (!r.ok || !r.json?.data) throw new Error(`Gagal cek stok (HTTP ${r.status})`);
    const norm = (h) => {
      if (!h || typeof h !== "object") return h;
      // RierBux update Des 2026: field `stock` diganti `total` + tambah `maxOrder` & `minOrder`
      const val = h.total !== undefined ? h.total : (h.stock !== undefined ? h.stock : null);
      return {
        ...h,
        total: val,
        stock: val,
        maxOrder: h.maxOrder !== undefined ? h.maxOrder : val,
        minOrder: h.minOrder !== undefined ? h.minOrder : null,
      };
    };
    const raw = r.json.data;
    return {
      ...raw,
      manual: norm(raw.manual),
      handlerStocks: Array.isArray(raw.handlerStocks) ? raw.handlerStocks.map(norm) : [],
    };
  }

  async getStoreStatus() {
    const r = await this.fetchJson("/api/store/status");
    if (r.ok && r.json?.data) return r.json.data;
    // Fallback jika endpoint lama masih ada di mirror lain
    const rOld = await this.fetchJson("/api/store/notice");
    if (rOld.ok && rOld.json?.data) {
      return { storeOpen: true, notice: rOld.json.data, admin: null };
    }
    return null;
  }

  async getStoreNotice() {
    const st = await this.getStoreStatus();
    if (!st) return null;
    if (st.notice && st.notice.message) return st.notice;
    if (st.storeOpen === false) {
      return { kind: "store-closed", message: "Toko RierBux sedang tutup sementara.", link: null };
    }
    return null;
  }

  /** Ambil jadwal operasional harian (open/close WIB) dari halaman publik /contact (cache 60 menit). */
  async getOperatingSchedule({ force = false } = {}) {
    const ttlMs = 60 * 60_000;
    if (!force && this._scheduleCache?.data && Date.now() - this._scheduleCache.at < ttlMs) {
      return this._scheduleCache.data;
    }
    try {
      const res = await fetch(`${this.baseUrl}/contact`, {
        method: "GET",
        headers: this.baseHeaders({ accept: "text/html,application/xhtml+xml" }),
        redirect: "follow",
      });
      if (res.ok) {
        const html = await res.text();
        const parsed = parseContactSchedule(html);
        if (parsed) {
          this._scheduleCache = { data: parsed, at: Date.now() };
          return parsed;
        }
      }
    } catch {}
    return this._scheduleCache?.data || null;
  }

  /**
   * Ambil jam buka, status toko, status admin (Online/Offline + opensAtMs), dan purchaseBlock per layanan.
   * 100% publik tanpa perlu login. Bisa menerima `status`/`stock` yang sudah diambil sebelumnya agar hemat request.
   */
  async getStoreHours({ force = false, status = null, stock = null } = {}) {
    const [st, schedule, stk] = await Promise.all([
      status ? Promise.resolve(status) : this.getStoreStatus().catch(() => null),
      this.getOperatingSchedule({ force }).catch(() => null),
      stock ? Promise.resolve(stock) : this.getStock().catch(() => null),
    ]);
    return buildStoreHoursSummary({ status: st, schedule, stock: stk });
  }

  async getV1Products({ page = 1, limit = 100, deliveryMethod, product, search, available } = {}) {
    const res = await this.fetchV1("/api/v1/products", { page, limit, deliveryMethod, product, search, available });
    return res.data;
  }

  async getAllV1Products(filters = {}) {
    const all = [];
    let page = 1;
    while (true) {
      const data = await this.getV1Products({ ...filters, page, limit: 100 });
      if (Array.isArray(data.products)) all.push(...data.products);
      if (!data.pagination?.hasNextPage) break;
      page++;
    }
    return all;
  }

  /** Ambil daftar semua 162+ produk dari halaman /products (publik, tanpa perlu API key) */
  async getStoreProductsList() {
    const { rsc } = await this.fetchPageRsc("/products", { requireAuth: false });

    // Cari array `products` di RSC
    const arrays = findAllJsonValuesByKey(rsc, "products");
    const best = arrays.find((a) => Array.isArray(a) && a.length > 5 && a[0]?.slug);
    if (best) {
      return best.map((p) => ({
        id: p.id,
        slug: p.slug,
        name: p.name,
        category: p.category || p.gameName || null,
        itemCount: p.itemCount ?? p.itemsCount ?? null,
        minPrice: p.minPrice ?? p.lowestPrice ?? null,
        maxPrice: p.maxPrice ?? null,
        totalSold: p.totalSold ?? null,
        monthlySold: p.monthlySold ?? null,
        isPopular: Boolean(p.isPopular),
        isActive: p.isActive ?? true,
        thumbnailPath: p.thumbnailPath || p.imagePath || null,
        thumbnailUrl: toUploadUrl(p.thumbnailPath || p.imagePath),
      }));
    }

    // Fallback: ekstrak link `/products/<slug>` + judul terdekat
    const map = new Map();
    const slugRe = /"href":"\/products\/([a-z0-9\-]+)"/g;
    let m;
    while ((m = slugRe.exec(rsc)) !== null) {
      const slug = m[1];
      if (!slug || slug.startsWith("opengraph")) continue;
      if (!map.has(slug)) {
        map.set(slug, {
          slug,
          name: slug
            .split("-")
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(" "),
        });
      }
    }
    return [...map.values()];
  }

  /** Ambil detail produk beserta semua variasi & item dari `/products/<slug>` atau `/topup/<slug>` */
  async getProductDetail(slugOrType) {
    const clean = String(slugOrType || "").trim().toLowerCase();
    const isTopup = ["robux-5-hari", "robux-instan", "robux-transfer"].includes(clean);
    const pagePath = isTopup ? `/topup/${clean}` : `/products/${clean}`;

    // Parse langsung dari SSR/RSC halaman produk (selalu punya imagePath/icon setiap item!)
    // Jika dipanggil dengan preferIcons=false dan ada API key, bisa pakai /api/v1/products
    if (this.apiKey && !clean.startsWith("robux-") && false) {
      try {
        const query = isTopup ? { deliveryMethod: clean, limit: 100 } : { product: clean, limit: 100 };
        const items = await this.getAllV1Products(query);
        if (items.length > 0) {
          const byVar = new Map();
          for (const it of items) {
            const vName = it.variation || "Default";
            if (!byVar.has(vName)) byVar.set(vName, []);
            byVar.get(vName).push({
              id: it.id,
              name: it.name,
              unitPrice: it.unitPrice,
              price: it.price,
              robuxPrice: it.robuxPrice,
              minQuantity: it.minQuantity,
              maxQuantity: it.maxQuantity,
              stock: it.stock,
              available: it.available,
              unavailableReason: it.unavailableReason,
              deliveryMethod: it.deliveryMethod,
              isPreorder: Boolean(it.preorder),
              preorder: it.preorder,
            });
          }
          return {
            slug: clean,
            pagePath,
            name: cleanProductDisplayName(clean, items[0].product?.name),
            isTopup,
            needsJoinServer: isTopup ? false : null,
            source: "api_v1",
            variations: [...byVar.entries()].map(([name, list]) => ({ name, items: list })),
            allItems: items,
          };
        }
      } catch {}
    }

    // Parse langsung dari SSR/RSC halaman produk
    const { rsc } = await this.fetchPageRsc(pagePath, { requireAuth: false });

    // Cari judul dari JSON-LD schema.org
    let productName = clean;
    const ldMatch = rsc.match(/"@type":"Product","name":"([^"]+)"/);
    if (ldMatch) productName = ldMatch[1];
    const productInactive = /"isProductActive":false/.test(rsc);
    const jeda = isTopup ? null : detectJedaProdukFromRsc(rsc);
    const nowMs = Date.now();
    const evalItemAvail = (it) => {
      const stockZero = it.stock !== null && it.stock !== undefined && Number(it.stock) <= 0;
      const rawUntil = typeof it.availableUntil === "string" ? it.availableUntil.replace(/^\$D/, "") : it.availableUntil;
      const expired = Boolean(rawUntil && !Number.isNaN(Date.parse(rawUntil)) && Date.parse(rawUntil) <= nowMs);
      const isPreorder = Boolean(it.isPreorder);
      if (productInactive) return { available: false, unavailableReason: "Nggak tersedia" };
      if (expired) return { available: false, unavailableReason: "Sudah berakhir" };
      if (stockZero && !isPreorder) return { available: false, unavailableReason: "Stok habis" };
      if (jeda) return { available: false, unavailableReason: jeda.label || "Lagi tutup" };
      return { available: true, unavailableReason: null };
    };

    // Cari object `value` yang berisi `productSlug` atau `variations`
    const variationsCandidates = findAllJsonValuesByKey(rsc, "variations");
    let variations = variationsCandidates.find(
      (v) => Array.isArray(v) && v.length > 0 && (Array.isArray(v[0].items) || Array.isArray(v[0].productItems))
    );

    // Beberapa halaman topup menaruh item langsung di `items` atau `item`
    const allItems = [];
    if (variations) {
      variations = variations.map((v) => {
        const rawItems = v.items || v.productItems || [];
        const norm = rawItems.map((it) => {
          const av = evalItemAvail(it);
          return {
            id: it.id,
            name: it.name,
            variation: v.name || "Default",
            imagePath: it.imagePath || null,
            imageUrl: toUploadUrl(it.imagePath),
            unitPrice: it.unitPrice ?? it.price ?? 0,
            price: it.price ?? it.unitPrice ?? 0,
            robuxPrice: it.robuxPrice ?? null,
            minQuantity: it.minQuantity ?? 1,
            maxQuantity: it.maxQuantity ?? null,
            stock: it.stock ?? null,
            handler: it.handler ?? null,
            available: av.available,
            unavailableReason: av.unavailableReason,
            isPreorder: Boolean(it.isPreorder),
            totalSold: it.totalSold ?? null,
          };
        });
        allItems.push(...norm);
        return { id: v.id, name: v.name || "Default", items: norm };
      });
    } else {
      const itemsCandidates = findAllJsonValuesByKey(rsc, "items");
      const rawItems = itemsCandidates.find((a) => Array.isArray(a) && a.length > 0 && a[0]?.id && a[0]?.unitPrice !== undefined) || [];
      const singleItems = [
        ...findAllJsonValuesByKey(rsc, "robuxItem"),
        ...findAllJsonValuesByKey(rsc, "transferItem"),
        ...findAllJsonValuesByKey(rsc, "item"),
      ].filter((o) => o && typeof o === "object" && o.id && o.unitPrice !== undefined);
      const merged = rawItems.length ? rawItems : singleItems;
      const seen = new Set();
      for (const it of merged) {
        if (seen.has(it.id)) continue;
        seen.add(it.id);
        const derivedName =
          it.name ||
          it.productVariation?.product?.name ||
          productName;
        if (it.productVariation?.product?.name && productName === clean) {
          productName = it.productVariation.product.name;
        }
        const av = evalItemAvail(it);
        allItems.push({
          id: it.id,
          name: derivedName,
          variation: it.productVariation?.name || "Default",
          imagePath: it.imagePath || null,
          imageUrl: toUploadUrl(it.imagePath || (clean === "robux-5-hari" ? "product-item-images/20261124-1723-ND9Q1MIAI72SS.svg" : clean === "robux-transfer" ? "product-item-images/20261124-1723-C85ST7XYSPN2F.svg" : null)),
          unitPrice: it.unitPrice ?? it.price ?? 0,
          price: it.price ?? it.unitPrice ?? 0,
          robuxPrice: it.robuxPrice ?? null,
          minQuantity: it.minQuantity ?? 1,
          maxQuantity: it.maxQuantity ?? null,
          stock: it.stock ?? null,
          handler: it.handler ?? (clean === "robux-5-hari" ? "robux-5d" : clean),
          available: av.available,
          unavailableReason: av.unavailableReason,
          isPreorder: Boolean(it.isPreorder),
        });
      }
      variations = allItems.length ? [{ name: "Default", items: allItems }] : [];
    }

    return {
      slug: clean,
      pagePath,
      name: cleanProductDisplayName(clean, productName),
      isTopup,
      needsJoinServer: isTopup ? false : detectNeedsJoinServerFromRsc(rsc),
      caraKirim: isTopup ? null : detectCaraKirimFromRsc(rsc),
      jeda,
      source: "rsc",
      variations,
      allItems,
    };
  }

  /**
   * Ambil 60 game populer Private Server lengkap dengan thumbnail, productItemId & harga.
   * Pakai RSC Flight (`RSC: 1`) -> ~85 KB, bukan HTML penuh ~400 KB. Endpoint ini publik,
   * jadi jalan tanpa cookie login sekalipun.
   */
  async getPopularPrivateServers() {
    const { rsc } = await this.fetchPageFlight("/private-servers", { requireAuth: false });
    const lists = findAllJsonValuesByKey(rsc, "initialGames");
    const games = lists.find((a) => Array.isArray(a) && a.length > 0 && a[0]?.rootPlaceId) || [];
    return games.map((g) => ({
      universeId: g.universeId,
      rootPlaceId: String(g.rootPlaceId),
      name: g.name,
      creatorName: g.creatorName || "",
      thumbnailUrl: toUploadUrl(g.thumbnailUrl),
      enabled: g.enabled !== false,
      priceRobux: g.priceRobux ?? g.pricing?.robuxPrice ?? null,
      productItemId: g.pricing?.productItemId ?? null,
      unitPrice: g.pricing?.unitPrice ?? 0,
      stock: g.pricing?.stock ?? null,
      soldCount: g.soldCount ?? 0,
    }));
  }

  /** Ambil daftar semua Item Limiteds beserta tag filter, icon, stok & harga */
  async getLimitedsList() {
    const { rsc } = await this.fetchPageRsc("/limiteds", { requireAuth: false });
    const tagLists = findAllJsonValuesByKey(rsc, "filterTags");
    const filterTags = tagLists.find((a) => Array.isArray(a) && a.length > 0) || [];
    const itemLists = findAllJsonValuesByKey(rsc, "items");
    const rawItems = itemLists.find((a) => Array.isArray(a) && a.length > 0 && a[0]?.assetId && a[0]?.slug) || [];

    const items = rawItems.map((it) => {
      // Resolusi tag reference RSC ("$...:filterTags:1") ke nama tag bila ada
      const resolvedTags = (it.tags || [])
        .map((t) => {
          if (t && typeof t === "object" && t.slug) return t.slug;
          const m = typeof t === "string" && t.match(/filterTags:(\d+)$/);
          if (m && filterTags[Number(m[1])]) return filterTags[Number(m[1])].slug;
          return null;
        })
        .filter(Boolean);
      return {
        slug: it.slug,
        name: it.name,
        assetId: it.assetId,
        imagePath: it.imagePath || null,
        imageUrl: toUploadUrl(it.imagePath),
        unitPrice: it.unitPrice ?? 0,
        price: it.unitPrice ?? 0,
        readyStockCount: it.readyStockCount ?? 0,
        holdingStockCount: it.holdingStockCount ?? 0,
        holdingTradeableAt: it.holdingTradeableAt || null,
        totalSold: it.totalSold ?? 0,
        monthlySold: it.monthlySold ?? 0,
        isPreorder: Boolean(it.isPreorder),
        available: (it.readyStockCount ?? 0) > 0 || Boolean(it.isPreorder),
        tags: resolvedTags,
      };
    });

    return { filterTags, items };
  }

  /** Detail 1 Item Limited (/limiteds/<slug>) termasuk Rolimons RAP/Value & harga ready/preorder */
  async getLimitedDetail(slug) {
    const clean = String(slug || "").trim().toLowerCase();
    const { rsc } = await this.fetchPageRsc(`/limiteds/${encodeURIComponent(clean)}`, { requireAuth: false });
    const itemObjs = findAllJsonValuesByKey(rsc, "item");
    const it = itemObjs.find((o) => o && typeof o === "object" && o.slug === clean && o.assetId) || null;
    if (!it) throw new Error(`Item Limited '${clean}' tidak ditemukan.`);
    return {
      slug: it.slug,
      name: it.name,
      assetId: it.assetId,
      imageUrl: toUploadUrl(it.imagePath),
      rolimonsRap: it.rolimonsRap ?? null,
      rolimonsValue: it.rolimonsValue ?? null,
      readyStocks: it.readyStocks || null,
      holdingStocks: it.holdingStocks || null,
      preorder: it.preorder || null,
      totalSold: it.totalSold ?? 0,
    };
  }

  /** Cek small limiteds di inventory akun Roblox user untuk trade Limited */
  async getRobloxInventory(robloxUserId) {
    const r = await this.fetchJson(`/api/roblox/inventory?robloxUserId=${encodeURIComponent(robloxUserId)}`, {
      requireAuth: true,
    });
    if (!r.ok || !r.json) throw new Error(`Gagal cek inventory Roblox (HTTP ${r.status})`);
    return r.json.data ?? r.json;
  }

  async addLimitedToCart({ slug, robloxUsername, robloxUserId, robloxDisplayName, smallAssetId, smallUaid, smallName, isPreorder = false }) {
    const res = await this.callServerAction(`/limiteds/${slug}`, "addLimitedToCartAction", {
      slug: String(slug),
      robloxUsername: String(robloxUsername),
      robloxUserId: Number(robloxUserId),
      robloxDisplayName: String(robloxDisplayName || robloxUsername),
      smallAssetId: Number(smallAssetId),
      smallUaid: Number(smallUaid),
      smallName: String(smallName),
      isPreorder: Boolean(isPreorder),
    });
    return res.data;
  }

  async checkoutLimited({ slug, robloxUsername, robloxUserId, robloxDisplayName, smallAssetId, smallUaid, smallName, isPreorder = false, expectedTotal }) {
    const res = await this.callServerAction(`/limiteds/${slug}`, "checkoutLimitedAction", {
      slug: String(slug),
      robloxUsername: String(robloxUsername),
      robloxUserId: Number(robloxUserId),
      robloxDisplayName: String(robloxDisplayName || robloxUsername),
      smallAssetId: Number(smallAssetId),
      smallUaid: Number(smallUaid),
      smallName: String(smallName),
      isPreorder: Boolean(isPreorder),
      expectedTotal: Number(expectedTotal),
    });
    const publicId = extractOrderPublicId(res.redirectUrl) || res.data?.publicId || null;
    return { publicId, redirectUrl: res.redirectUrl, data: res.data };
  }

  /** Cari game Roblox untuk Private Server */
  async searchPrivateServerGames(query) {
    const r = await this.fetchJson(`/api/roblox/games/search?q=${encodeURIComponent(query)}`, { requireAuth: true });
    if (!r.ok || !r.json?.data) throw new Error(`Gagal cari game (HTTP ${r.status}): ${r.json?.error || ""}`);
    return r.json.data;
  }

  /** Detail & harga Private Server berdasarkan rootPlaceId (via RSC Flight, ~65 KB) */
  async getPrivateServerDetail(rootPlaceId) {
    const pagePath = `/private-servers/${rootPlaceId}`;
    const { rsc } = await this.fetchPageFlight(pagePath, { requireAuth: false });

    const items = [];
    const variations = findAllJsonValuesByKey(rsc, "variations").find(
      (v) => Array.isArray(v) && v.length > 0 && (v[0].items || v[0].productItems)
    );
    if (variations) {
      for (const v of variations) {
        for (const it of v.items || v.productItems || []) {
          items.push({
            id: it.id,
            name: it.name,
            variation: v.name || "Private Server",
            unitPrice: it.unitPrice ?? it.price ?? 0,
            robuxPrice: it.robuxPrice ?? null,
            minQuantity: it.minQuantity ?? 1,
            maxQuantity: it.maxQuantity ?? 1,
            stock: it.stock ?? null,
            handler: it.handler || "private-server",
          });
        }
      }
    }
    if (!items.length) {
      const pidMatch = rsc.match(/"productItemId":(\d+)/);
      const priceMatch = rsc.match(/"expectedTotal":(\d+)/) || rsc.match(/"unitPrice":(\d+)/);
      const nameMatch = rsc.match(/"gameName":"([^"]+)"/) || rsc.match(/"itemName":"([^"]+)"/);
      if (pidMatch) {
        items.push({
          id: Number(pidMatch[1]),
          name: nameMatch ? nameMatch[1] : `Private Server ${rootPlaceId}`,
          variation: "Private Server",
          unitPrice: priceMatch ? Number(priceMatch[1]) : 0,
          minQuantity: 1,
          maxQuantity: 1,
          handler: "private-server",
        });
      }
    }
    return { rootPlaceId: String(rootPlaceId), pagePath, items };
  }

  // ── 5. Roblox Validation & Game Pass Check ────────────────────────────────
  async checkRobloxUsername(username, requireRobloxPlus = false) {
    const clean = String(username || "").trim().replace(/^@+/, "");
    if (!clean) throw new Error("Username Roblox kosong.");
    if (clean.length < 3 || clean.length > 20 || /^_|_$|__/.test(clean) || !/^[a-zA-Z0-9_]+$/.test(clean)) {
      return { valid: false, user: null, message: "Format username Roblox tidak valid (3-20 karakter, huruf/angka/underscore, tanpa __)." };
    }
    const r = await this.fetchJson(
      `/api/roblox/check-username?robloxUsername=${encodeURIComponent(clean)}&requireRobloxPlus=${requireRobloxPlus}`,
      { requireAuth: true }
    );
    if (!r.ok || !r.json?.data) {
      throw new Error(`Gagal cek username Roblox (HTTP ${r.status}): ${r.json?.error || r.text.slice(0, 150)}`);
    }
    return r.json.data;
  }

  async checkGamePass({ robloxUserId, robloxUsername, expectedPrice }) {
    const res = await this.callServerAction("/topup/robux-5-hari", "checkGamePassAction", {
      robloxUserId: Number(robloxUserId),
      robloxUsername: String(robloxUsername),
      expectedPrice: Number(expectedPrice),
    });
    return res.data;
  }

  async checkGamePassById({ gamePassId, expectedPrice }) {
    const res = await this.callServerAction("/topup/robux-5-hari", "checkGamePassByIdAction", {
      gamePassId: Number(gamePassId),
      expectedPrice: Number(expectedPrice),
    });
    return res.data;
  }

  // ── 6. Cart Management ────────────────────────────────────────────────────
  async getCartCount() {
    const r = await this.fetchJson("/api/cart/count", { requireAuth: true });
    return r.json?.data ?? 0;
  }

  async getCart() {
    const { rsc } = await this.fetchPageRsc("/cart", { requireAuth: true });
    const candidates = [
      ...findAllJsonValuesByKey(rsc, "cartItems"),
      ...findAllJsonValuesByKey(rsc, "items"),
    ];
    const items = candidates.find(
      (a) => Array.isArray(a) && a.length > 0 && (a[0]?.cartItemId !== undefined || a[0]?.productItemId !== undefined)
    ) || [];
    return { count: items.length, items };
  }

  async addToCart({ pagePath = "/products/fish-it", productItemId, quantity = 1, orderInputs = {} }) {
    const res = await this.callServerAction(pagePath, "addToCartAction", {
      productItemId: Number(productItemId),
      quantity: Number(quantity),
      orderInputs,
    });
    return res.data;
  }

  async updateCartQuantity(cartItemId, quantity) {
    const res = await this.callServerAction("/cart", "updateCartQuantityAction", {
      cartItemId: Number(cartItemId),
      quantity: Number(quantity),
    });
    return res.data;
  }

  async removeFromCart(cartItemId) {
    const res = await this.callServerAction("/cart", "removeFromCartAction", {
      cartItemId: Number(cartItemId),
    });
    return res.data;
  }

  async removeMultipleFromCart(cartItemIds) {
    const res = await this.callServerAction("/cart", "removeMultipleFromCartAction", {
      cartItemIds: cartItemIds.map(Number),
    });
    return res.data;
  }

  async checkoutCart({ selectedItems, expectedTotal, parentApprovalAcknowledgedFor }) {
    const payload = {
      selectedItems: selectedItems.map(Number),
      expectedTotal: Number(expectedTotal),
    };
    if (parentApprovalAcknowledgedFor) {
      payload.parentApprovalAcknowledgedFor = parentApprovalAcknowledgedFor;
    }
    const res = await this.callServerAction("/cart", "checkoutCartAction", payload);
    const publicId = extractOrderPublicId(res.redirectUrl) || res.data?.publicId || null;
    return { publicId, redirectUrl: res.redirectUrl, data: res.data };
  }

  // ── 7. Direct Checkout & Order Payment ────────────────────────────────────
  async checkoutProduct({ pagePath, productItemId, quantity = 1, orderInputs = {}, expectedTotal }) {
    const res = await this.callServerAction(pagePath, "checkoutProductAction", {
      productItemId: Number(productItemId),
      quantity: Number(quantity),
      orderInputs,
      expectedTotal: Number(expectedTotal),
    });
    const publicId = extractOrderPublicId(res.redirectUrl) || res.data?.publicId || null;
    return { publicId, redirectUrl: res.redirectUrl, data: res.data };
  }

  async checkoutTopup5Days({ productItemId, robloxUsername, robloxUserId, robloxDisplayName, gamePassId, quantity, expectedTotal }) {
    const res = await this.callServerAction("/topup/robux-5-hari", "checkoutTopupAction", {
      productItemId: Number(productItemId),
      robloxUsername: String(robloxUsername),
      robloxUserId: Number(robloxUserId),
      robloxDisplayName: String(robloxDisplayName || robloxUsername),
      gamePassId: Number(gamePassId),
      quantity: Number(quantity),
      expectedTotal: Number(expectedTotal),
    });
    const publicId = extractOrderPublicId(res.redirectUrl) || res.data?.publicId || null;
    return { publicId, redirectUrl: res.redirectUrl, data: res.data };
  }

  async checkoutRobuxTransfer({ productItemId, robloxUsername, robloxUserId, robloxDisplayName, quantity, expectedTotal, parentApprovalAcknowledged = true }) {
    const res = await this.callServerAction("/topup/robux-transfer", "checkoutTransferAction", {
      productItemId: Number(productItemId),
      robloxUsername: String(robloxUsername),
      robloxUserId: Number(robloxUserId),
      robloxDisplayName: String(robloxDisplayName || robloxUsername),
      quantity: Number(quantity),
      expectedTotal: Number(expectedTotal),
      parentApprovalAcknowledged: Boolean(parentApprovalAcknowledged),
    });
    const publicId = extractOrderPublicId(res.redirectUrl) || res.data?.publicId || null;
    return { publicId, redirectUrl: res.redirectUrl, data: res.data };
  }

  async checkoutRobuxInstant({ itemId, quantity = 1, robloxUsername, robloxUserId, robloxDisplayName, robloxPassword, expectedTotal }) {
    const res = await this.callServerAction("/topup/robux-instan", "checkoutInstantAction", {
      itemId: Number(itemId),
      quantity: Number(quantity),
      expectedTotal: Number(expectedTotal),
      robloxUsername: String(robloxUsername),
      robloxUserId: Number(robloxUserId),
      robloxDisplayName: String(robloxDisplayName || robloxUsername),
      robloxPassword: String(robloxPassword),
    });
    const publicId = extractOrderPublicId(res.redirectUrl) || res.data?.publicId || null;
    return { publicId, redirectUrl: res.redirectUrl, data: res.data };
  }

  async validatePromoCode(orderPublicId, promoCode) {
    const res = await this.callServerAction(`/orders/${orderPublicId}`, "validatePromoCodeAction", {
      orderPublicId: String(orderPublicId),
      promoCode: String(promoCode).trim(),
    });
    return res.data;
  }

  async payWithBalance(publicId, promoCode) {
    const payload = { publicId: String(publicId) };
    if (promoCode) payload.promoCode = String(promoCode).trim();
    const res = await this.callServerAction(`/orders/${publicId}`, "payWithBalanceAction", payload);
    return { publicId, redirectUrl: res.redirectUrl, data: res.data };
  }

  async createDuitkuPayment(publicId, paymentMethodId, promoCode) {
    const payload = {
      publicId: String(publicId),
      paymentMethodId: Number(paymentMethodId),
    };
    if (promoCode) payload.promoCode = String(promoCode).trim();
    const res = await this.callServerAction(`/orders/${publicId}`, "createPaymentAction", payload);
    return {
      publicId,
      paymentUrl: res.redirectUrl || res.data?.paymentUrl || null,
      data: res.data,
    };
  }

  async cancelUnpaidOrder(orderPublicId) {
    const res = await this.callServerAction(`/orders/${orderPublicId}`, "cancelUnpaidOrderAction", {
      orderPublicId: String(orderPublicId),
    });
    return res.data;
  }

  async retryFailedItem(publicId, orderItemId) {
    const res = await this.callServerAction(`/orders/${publicId}`, "retryFailedItemAction", {
      orderItemId: Number(orderItemId),
    });
    return res.data;
  }

  /**
   * High-level Unified Checkout Helper (mirip `bot.checkout()` di idv.js!)
   * Default `dryRun: true` agar aman. Set `dryRun: false` untuk buat order & bayar.
   */
  async buyProduct({
    type = "product", // "product" | "robux-5d" | "robux-transfer" | "robux-instant" | "private-server"
    slug,
    placeId,
    itemId,
    quantity = 1,
    robloxUsername,
    robloxPassword,
    gamePassId,
    payMethod = "balance", // "balance" (RierCoins) | "duitku" | "unpaid"
    paymentMethodId,
    promoCode,
    dryRun = true,
  }) {
    await this.ensureAuth();
    const qty = Number(quantity) || 1;

    // 1. Resolve item & harga
    let itemInfo = null;
    let pagePath = "";
    let productName = slug || type;

    if (type === "private-server") {
      if (!placeId) throw new Error("Wajib isi placeId (--place <rootPlaceId>) untuk private-server.");
      const ps = await this.getPrivateServerDetail(placeId);
      pagePath = ps.pagePath;
      itemInfo = itemId ? ps.items.find((x) => Number(x.id) === Number(itemId)) : ps.items[0];
      if (!itemInfo) throw new Error(`Item Private Server untuk place ${placeId} tidak ditemukan.`);
      productName = `Private Server (${placeId})`;
    } else {
      const targetSlug =
        type === "robux-5d"
          ? "robux-5-hari"
          : type === "robux-transfer"
          ? "robux-transfer"
          : type === "robux-instant"
          ? "robux-instan"
          : slug;
      if (!targetSlug) throw new Error("Wajib isi slug produk (--slug <slug>) atau --type robux-5d|robux-transfer|robux-instant|private-server.");
      const detail = await this.getProductDetail(targetSlug);
      pagePath = detail.pagePath;
      productName = detail.name;
      itemInfo = itemId
        ? detail.allItems.find((x) => Number(x.id) === Number(itemId))
        : detail.allItems.length === 1
        ? detail.allItems[0]
        : null;
      if (!itemInfo) {
        throw new Error(
          itemId
            ? `Item ID ${itemId} tidak ditemukan di '${targetSlug}'. Cek dengan: node rierbux.js items ${targetSlug}`
            : `Produk '${targetSlug}' punya ${detail.allItems.length} item. Pilih --item <id> (cek: node rierbux.js items ${targetSlug}).`
        );
      }
    }

    if (itemInfo.minQuantity && qty < itemInfo.minQuantity) {
      throw new Error(`Minimal quantity untuk ${itemInfo.name} adalah ${itemInfo.minQuantity}.`);
    }
    if (itemInfo.maxQuantity && qty > itemInfo.maxQuantity) {
      throw new Error(`Maksimal quantity untuk ${itemInfo.name} adalah ${itemInfo.maxQuantity}.`);
    }

    // Stok Robux Transfer berubah cepat: pastikan cukup SEBELUM checkout supaya alasannya jelas.
    // Kalau stok tidak terbaca, lanjut saja — server RierBux tetap memvalidasi saat checkout.
    if (type === "robux-transfer") {
      const stok = await this.getStock().catch(() => null);
      const h = stok?.handlerStocks?.find((x) => x?.handlerId === "robux-transfer");
      if (h?.purchaseBlock) {
        throw new Error(`Robux Transfer belum bisa diorder: ${h.purchaseBlock.label || "ditutup sementara"}.`);
      }
      const bisa = h ? Math.min(...[h.total, h.maxOrder].filter((v) => v !== null && v !== undefined).map(Number), Infinity) : Infinity;
      if (qty > bisa) throw new Error(`Stok Robux Transfer kurang: bisa ${bisa}, diminta ${qty}.`);
    }

    const expectedTotal = Math.round(Number(itemInfo.price ?? itemInfo.unitPrice) * qty);

    // 2. Validasi Username Roblox (kecuali private-server)
    let rbxUser = null;
    if (type !== "private-server") {
      if (!robloxUsername) throw new Error("Wajib isi username Roblox (--roblox <username>).");
      const check = await this.checkRobloxUsername(robloxUsername);
      if (!check.valid || !check.user) {
        throw new Error(`Username Roblox '${robloxUsername}' tidak valid / tidak ditemukan.`);
      }
      rbxUser = check.user;
    }

    // 3. Verifikasi Game Pass untuk Robux 5 Hari
    let resolvedGamePassId = gamePassId ? Number(gamePassId) : null;
    if (type === "robux-5d") {
      // Harga Game Pass di Roblox = ceil(qty / 0.7) karena pajak Roblox 30%
      const expectedGpPrice = Math.ceil(qty / 0.7);
      const gpRes = resolvedGamePassId
        ? await this.checkGamePassById({ gamePassId: resolvedGamePassId, expectedPrice: expectedGpPrice })
        : await this.checkGamePass({
            robloxUserId: rbxUser.id,
            robloxUsername: rbxUser.username,
            expectedPrice: expectedGpPrice,
          });
      if (!gpRes?.valid) {
        throw new Error(
          `Game Pass Robux 5 Hari tidak valid (butuh harga ${expectedGpPrice} R$): ${gpRes?.message || gpRes?.reason || JSON.stringify(gpRes)}`
        );
      }
      resolvedGamePassId = gpRes.gamePassId || resolvedGamePassId;
    }

    // 4. Cek Saldo RierCoins
    const bal = await this.getBalance();
    const saldoAwal = bal.riercoins;

    const preview = {
      type,
      pagePath,
      product: productName,
      itemId: itemInfo.id,
      itemName: itemInfo.name,
      variation: itemInfo.variation || null,
      quantity: qty,
      unitPrice: Number(itemInfo.price ?? itemInfo.unitPrice),
      expectedTotal,
      roblox: rbxUser ? { id: rbxUser.id, username: rbxUser.username, displayName: rbxUser.displayName } : null,
      gamePassId: resolvedGamePassId,
      payMethod,
      paymentMethodId: paymentMethodId || null,
      promoCode: promoCode || null,
      saldoAwal,
      saldoCukup: payMethod !== "balance" || (saldoAwal !== null && saldoAwal >= expectedTotal),
    };

    if (dryRun) {
      return { dryRun: true, preview };
    }

    if (payMethod === "balance" && saldoAwal !== null && saldoAwal < expectedTotal) {
      throw new Error(`Saldo RierCoins tidak cukup! Saldo: ${fmtNum(saldoAwal)} RC, Total: ${fmtNum(expectedTotal)} RC.`);
    }
    if (payMethod === "duitku" && !paymentMethodId) {
      throw new Error("Metode bayar 'duitku' wajib isi --pm <paymentMethodId> (cek daftar di 'node rierbux.js balance --pm').");
    }

    // 5. Step 1: Create Unpaid Order
    let created;
    if (type === "robux-5d") {
      created = await this.checkoutTopup5Days({
        productItemId: itemInfo.id,
        robloxUsername: rbxUser.username,
        robloxUserId: rbxUser.id,
        robloxDisplayName: rbxUser.displayName,
        gamePassId: resolvedGamePassId,
        quantity: qty,
        expectedTotal,
      });
    } else if (type === "robux-transfer") {
      created = await this.checkoutRobuxTransfer({
        productItemId: itemInfo.id,
        robloxUsername: rbxUser.username,
        robloxUserId: rbxUser.id,
        robloxDisplayName: rbxUser.displayName,
        quantity: qty,
        expectedTotal,
      });
    } else if (type === "robux-instant") {
      if (!robloxPassword || String(robloxPassword).length < 8) {
        throw new Error("Password Roblox kosong atau kurang dari 8 karakter, belum ada yang dibeli. Di Sheet isinya di kolom Zone ID, di CLI pakai --roblox-pass.");
      }
      created = await this.checkoutRobuxInstant({
        itemId: itemInfo.id,
        quantity: qty,
        robloxUsername: rbxUser.username,
        robloxUserId: rbxUser.id,
        robloxDisplayName: rbxUser.displayName,
        robloxPassword,
        expectedTotal,
      });
    } else {
      const orderInputs =
        type === "private-server"
          ? {}
          : {
              robloxUsername: rbxUser.username,
              robloxUserId: rbxUser.id,
              robloxDisplayName: rbxUser.displayName,
            };
      created = await this.checkoutProduct({
        pagePath,
        productItemId: itemInfo.id,
        quantity: qty,
        orderInputs,
        expectedTotal,
      });
    }

    if (!created.publicId) {
      throw new Error(`Order tidak menghasilkan publicId RB-...: ${JSON.stringify(created)}`);
    }

    // 6. Step 2: Optional Promo Validation + Payment
    let promoInfo = null;
    if (promoCode) {
      promoInfo = await this.validatePromoCode(created.publicId, promoCode);
    }

    let paymentResult = null;
    if (payMethod === "balance") {
      paymentResult = await this.payWithBalance(created.publicId, promoCode);
    } else if (payMethod === "duitku") {
      paymentResult = await this.createDuitkuPayment(created.publicId, paymentMethodId, promoCode);
    }

    const paidTotal = payMethod === "balance" ? await this.getPaidTotal(created.publicId) : null;

    const finalRecord = {
      publicId: created.publicId,
      orderUrl: `${this.baseUrl}/orders/${created.publicId}`,
      ...preview,
      paidTotal,
      promoInfo,
      paymentStatus: payMethod === "balance" ? "paid" : "unpaid",
      paymentUrl: paymentResult?.paymentUrl || null,
    };

    saveTransactionLog(finalRecord);
    return { dryRun: false, order: finalRecord, rawPayment: paymentResult };
  }

  // ── 8. Orders & Status ────────────────────────────────────────────────────
  async getOrders({ page = 1, limit = 20, paymentStatus, itemStatus, deliveryMethod, search, sort = "newest" } = {}) {
    const pg = Math.max(1, Number(page) || 1);
    const lim = Math.max(1, Math.min(100, Number(limit) || 20));

    if (this.apiKey) {
      try {
        const res = await this.fetchV1("/api/v1/orders", {
          page: pg,
          limit: lim,
          paymentStatus,
          itemStatus,
          deliveryMethod,
          search,
          sort,
        });
        const p = res.data.pagination || {};
        const totalItems = p.totalItems ?? (res.data.orders || []).length;
        const totalPages = p.totalPages || Math.max(1, Math.ceil(totalItems / lim));
        return {
          orders: res.data.orders || [],
          pagination: {
            page: p.page || pg,
            limit: p.limit || lim,
            totalItems,
            totalPages,
            hasNextPage: p.hasNextPage !== undefined ? Boolean(p.hasNextPage) : pg < totalPages,
            hasPrevPage: (p.page || pg) > 1,
          },
          source: "api_v1",
        };
      } catch (err) {
        if (err.code !== "invalid_api_key" && err.code !== "missing_api_key") throw err;
      }
    }

    // Fallback 1: CSV export server action (mengembalikan SEMUA riwayat order — kita paginasi bersih!)
    try {
      const csvRes = await this.callServerAction("/orders", "exportOrdersCsvAction", {
        search: search || "$undefined",
        status: paymentStatus || "$undefined",
        itemStatus: itemStatus || "$undefined",
        sort,
        productIds: "$undefined",
        handlers: "$undefined",
        date: "$undefined",
        fromDate: "$undefined",
        toDate: "$undefined",
      });
      const csv = csvRes.data?.csv || csvRes.textPayload || "";
      const rows = parseCsv(csv);
      if (rows.length > 0) {
        // Kelompokkan baris CSV yang punya ID Pesanan sama (multi-item dalam 1 order)
        const grouped = new Map();
        for (const r of rows) {
          const oid = (r["ID Pesanan"] || "").replace(/^#/, "").trim();
          if (!oid) continue;
          const itemObj = {
            product: r["Produk"] || "",
            variation: r["Varian"] || "",
            item: r["Item"] || "",
            quantity: Number(r["Jumlah"] || 1),
            unitPrice: parseInt(String(r["Harga Satuan"] || "0").replace(/[^\d]/g, ""), 10) || 0,
            netPrice: parseInt(String(r["Harga Bersih"] || r["Total Harga"] || "0").replace(/[^\d]/g, ""), 10) || 0,
            status: r["Status Item"] || "-",
            deliveredAt: r["Dikirim Pada"] || null,
            inputs: { robloxUsername: r["Username Roblox"] || "" },
          };
          if (!grouped.has(oid)) {
            grouped.set(oid, {
              id: oid,
              createdAt: r["Tanggal"] || "",
              paymentStatus: r["Status Bayar"] || "",
              total: itemObj.netPrice,
              items: [itemObj],
            });
          } else {
            const existing = grouped.get(oid);
            existing.total += itemObj.netPrice;
            existing.items.push(itemObj);
          }
        }
        const allOrders = [...grouped.values()];
        const totalItems = allOrders.length;
        const totalPages = Math.max(1, Math.ceil(totalItems / lim));
        const safePage = Math.min(pg, totalPages);
        const start = (safePage - 1) * lim;
        return {
          orders: allOrders.slice(start, start + lim),
          pagination: {
            page: safePage,
            limit: lim,
            totalItems,
            totalPages,
            hasNextPage: safePage < totalPages,
            hasPrevPage: safePage > 1,
          },
          csv,
          source: "csv_action",
        };
      }
    } catch {}

    // Fallback 2: /api/chat/orders
    const chatOrd = await this.fetchJson("/api/chat/orders", { requireAuth: true });
    const rawOrders = chatOrd.json?.data?.orders || [];
    const allOrders = rawOrders.map((o) => ({
      id: o.publicId,
      createdAt: o.createdAt,
      paymentStatus: o.paymentStatus,
      paidAt: o.paidAt,
      total: (o.orderItems || []).reduce((s, it) => s + Number(it.totalPrice || 0), 0),
      items: (o.orderItems || []).map((it) => ({
        id: it.id,
        product: it.productName,
        item: it.itemName,
        imageUrl: toUploadUrl(it.itemImagePath),
        quantity: it.quantity,
        status: it.status,
        netPrice: it.totalPrice,
      })),
    }));
    const totalItems = allOrders.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / lim));
    const start = (pg - 1) * lim;
    return {
      orders: allOrders.slice(start, start + lim),
      pagination: {
        page: pg,
        limit: lim,
        totalItems,
        totalPages,
        hasNextPage: pg < totalPages,
        hasPrevPage: pg > 1,
      },
      source: "chat_orders",
    };
  }

  async getOrderStatus(publicId) {
    const cleanId = String(publicId || "").replace(/^#/, "").trim();
    if (!cleanId) throw new Error("publicId order wajib diisi.");
    const r = await this.fetchJson(`/api/orders/status?publicId=${encodeURIComponent(cleanId)}`, { requireAuth: true });
    if (!r.ok || !r.json?.data) throw new Error(`Gagal cek status order (HTTP ${r.status})`);
    return r.json.data;
  }

  async createReview({ publicId, orderItemId, rating = 5, description = "" }) {
    const payload = { orderItemId: Number(orderItemId), rating: Number(rating) || 5 };
    if (description) payload.description = String(description).trim();
    const res = await this.callServerAction(`/orders/${publicId}`, "createReviewAction", payload);
    return res.data;
  }

  /**
   * Harga akhir satu order (Rupiah) setelah diskon item, promo dan membership.
   * Harga katalog belum memuat diskon membership — RierBux baru memotongnya saat checkout — jadi
   * `expectedTotal` bisa lebih tinggi dari yang benar-benar ditagih.
   * null = tidak terbaca. Tidak pernah melempar dan dibatasi waktu: dipanggil setelah uang keluar,
   * jadi tidak boleh menggagalkan atau menahan laporan hasilnya.
   */
  async getPaidTotal(publicId, { timeoutMs = 10_000 } = {}) {
    const cleanId = String(publicId || "").replace(/^#/, "").trim();
    const valid = (n) => (Number.isFinite(n) && n > 0 ? n : null);
    const baca = async () => {
      if (this.apiKey) {
        try {
          const total = valid((await this.fetchV1(`/api/v1/orders/${encodeURIComponent(cleanId)}`)).data?.total);
          if (total) return total;
        } catch {}
      }
      for (const search of [cleanId, undefined]) {
        const { orders } = await this.getChatOrders({ search, limit: 10 });
        const items = (orders || []).find((o) => o.publicId === cleanId)?.orderItems;
        // Field yang hilang menghasilkan NaN → null, bukan dianggap "tanpa diskon".
        if (items) return valid(items.reduce((s, it) => s + it.totalPrice - it.itemDiscount - it.promoCodeDiscount - it.membershipDiscount, 0));
      }
      return null;
    };
    let timer;
    const batas = new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs, null); });
    const total = await Promise.race([baca().catch(() => null), batas]);
    clearTimeout(timer);
    if (total === null) console.error(`⚠️  [HARGA AKHIR] #${cleanId}: harga setelah diskon tidak terbaca`);
    return total;
  }

  async getOrderDetail(publicId) {
    const cleanId = String(publicId || "").replace(/^#/, "").trim();
    if (!cleanId) throw new Error("publicId order wajib diisi (contoh: RB-GG5KDYF04Z8AE).");

    let v1Order = null;
    if (this.apiKey) {
      try {
        const res = await this.fetchV1(`/api/v1/orders/${encodeURIComponent(cleanId)}`);
        v1Order = res.data;
      } catch (err) {
        if (err.code !== "invalid_api_key" && err.code !== "missing_api_key") throw err;
      }
    }

    // Parse RSC detail lengkap (punya icon item, deliveryInfo, link Private Server, paymentUrl, diskon, dll!)
    let rscData = null;
    let paymentMethods = [];
    try {
      if (this.jar.size() > 0 || !v1Order) {
        const { rsc } = await this.fetchPageRsc(`/orders/${encodeURIComponent(cleanId)}`, { requireAuth: true });
        paymentMethods = (findAllJsonValuesByKey(rsc, "paymentMethods").find((a) => Array.isArray(a)) || []).map((pm) => ({
          ...pm,
          imageUrl: toUploadUrl(pm.imagePath),
        }));

        const payStatusM = rsc.match(/"initialPaymentStatus":"([^"]+)"/);
        const refundM = rsc.match(/"initialRefundedAmount":(\d+)/);
        const duitkuRefM = rsc.match(/"duitkuReference":(?:"([^"]+)"|null)/);
        const payUrlM = rsc.match(/"paymentUrl":"(https?:\/\/[^"]+)"/);
        const payFeeM = rsc.match(/"paymentFee":(\d+)/);
        const expAtM = rsc.match(/"expiredAt":"\$?D?([^"]+)"/);
        const promoM = rsc.match(/"promoCode":"([^"]+)"/);
        const createdM = rsc.match(/"utcDate":"\$?D?([^"]+)"/) || rsc.match(/"createdAt":"\$?D?([^"]+)"/);

        // Ekstrak semua orderItem (dari ReviewButton / StickyPaymentBar)
        const rawItems = findAllJsonValuesByKey(rsc, "orderItem").filter((o) => o && typeof o === "object" && o.id);
        const stickyItems = findAllJsonValuesByKey(rsc, "orderItems").find((a) => Array.isArray(a) && a.length > 0) || [];
        const inputInfos = findAllJsonValuesByKey(rsc, "orderInputInfo");
        const deliveryInfos = findAllJsonValuesByKey(rsc, "deliveryInfo");

        const itemSource = rawItems.length ? rawItems : stickyItems;
        const seenIds = new Set();
        const items = [];
        itemSource.forEach((it, idx) => {
          if (!it || seenIds.has(it.id)) return;
          seenIds.add(it.id);
          const inp = inputInfos[idx] || null;
          const deliv = deliveryInfos.find((d) => d && d.orderItemId === it.id) || deliveryInfos[idx] || null;
          const totalPrice = Number(it.totalPrice ?? 0);
          const itemDisc = Number(it.itemDiscount ?? 0);
          const promoDisc = Number(it.promoCodeDiscount ?? 0);
          const memDisc = Number(it.membershipDiscount ?? 0);
          items.push({
            id: it.id,
            product: it.productName || "-",
            item: it.itemName || "-",
            imageUrl: toUploadUrl(it.itemImagePath),
            quantity: Number(it.quantity ?? 1),
            handler: it.handler || null,
            status: it.status || "-",
            deliveredAt: typeof it.deliveredAt === "string" ? it.deliveredAt.replace(/^\$D/, "") : it.deliveredAt || null,
            totalPrice,
            discounts: { item: itemDisc, promoCode: promoDisc, membership: memDisc },
            netPrice: Math.max(0, totalPrice - itemDisc - promoDisc - memDisc),
            inputs: inp,
            deliveryInfo: deliv
              ? {
                  ...deliv,
                  deliveredAt: typeof deliv.deliveredAt === "string" ? deliv.deliveredAt.replace(/^\$D/, "") : deliv.deliveredAt,
                  expirationDate: typeof deliv.expirationDate === "string" ? deliv.expirationDate.replace(/^\$D/, "") : deliv.expirationDate,
                  approvalDeadline: typeof deliv.approvalDeadline === "string" ? deliv.approvalDeadline.replace(/^\$D/, "") : deliv.approvalDeadline,
                }
              : null,
          });
        });

        const subtotal = items.reduce((s, it) => s + Number(it.netPrice || 0), 0);
        const paymentFee = payFeeM ? Number(payFeeM[1]) : 0;
        rscData = {
          id: cleanId,
          paymentStatus: payStatusM ? payStatusM[1] : null,
          refundedAmount: refundM ? Number(refundM[1]) : 0,
          duitkuReference: duitkuRefM ? duitkuRefM[1] || null : null,
          paymentUrl: payUrlM ? payUrlM[1] : null,
          paymentFee,
          promoCode: promoM ? promoM[1] : null,
          paymentExpiredAt: expAtM ? expAtM[1] : null,
          createdAt: createdM ? createdM[1] : null,
          subtotal,
          total: subtotal + paymentFee,
          items,
        };
      }
    } catch {}

    if (v1Order) {
      // Gabungkan data lengkap v1 + enrichment dari RSC (imageUrl, deliveryInfo, paymentUrl, refundedAmount)
      if (rscData) {
        const rscById = new Map((rscData.items || []).map((x) => [x.id, x]));
        v1Order.refundedAmount = rscData.refundedAmount ?? 0;
        v1Order.paymentUrl = rscData.paymentUrl || null;
        v1Order.duitkuReference = rscData.duitkuReference || null;
        v1Order.promoCode = rscData.promoCode || null;
        v1Order.items = (v1Order.items || []).map((it, idx) => {
          const extra = rscById.get(it.id) || rscData.items?.[idx];
          return {
            ...it,
            imageUrl: extra?.imageUrl || null,
            handler: extra?.handler || it.deliveryMethod || null,
            deliveryInfo: extra?.deliveryInfo || null,
            inputs: { ...(extra?.inputs || {}), ...(it.inputs || {}) },
          };
        });
      }
      return { order: v1Order, paymentMethods, source: rscData ? "api_v1+rsc" : "api_v1" };
    }

    return { order: rscData || { id: cleanId, rawFound: false }, paymentMethods, source: "rsc" };
  }

  // ── 9. Private Server Controls ────────────────────────────────────────────
  async getPrivateServerUsers(orderItemId) {
    const r = await this.fetchJson(`/api/orders/private-server-users?orderItemId=${Number(orderItemId)}`, { requireAuth: true });
    return r.json?.data || [];
  }

  async addPrivateServerUser(publicId, orderItemId, robloxUsername) {
    const res = await this.callServerAction(`/orders/${publicId}`, "addPrivateServerUserAction", {
      orderItemId: Number(orderItemId),
      robloxUsername: String(robloxUsername),
    });
    return res.data;
  }

  async removePrivateServerUser(publicId, orderItemId, robloxUserId) {
    const res = await this.callServerAction(`/orders/${publicId}`, "removePrivateServerUserAction", {
      orderItemId: Number(orderItemId),
      robloxUserId: Number(robloxUserId),
    });
    return res.data;
  }

  async regeneratePrivateServerLink(publicId, orderItemId) {
    const res = await this.callServerAction(`/orders/${publicId}`, "regenerateLinkAction", {
      orderItemId: Number(orderItemId),
    });
    return res.data;
  }

  async shutdownPrivateServer(publicId, orderItemId) {
    const res = await this.callServerAction(`/orders/${publicId}`, "shutdownPrivateServerAction", {
      orderItemId: Number(orderItemId),
    });
    return res.data;
  }

  // ── Chat Admin (Rier-chan — https://rierbux.com/chat) ────────────────────
  async getChatStatus() {
    const r = await this.fetchJson("/api/chat/status", { requireAuth: true });
    if (!r.ok || !r.json) throw new Error(`Gagal cek status admin chat (HTTP ${r.status})`);
    return r.json.data ?? r.json;
  }

  async getChatState() {
    const r = await this.fetchJson("/api/chat/state", { requireAuth: true });
    if (!r.ok || !r.json) throw new Error(`Gagal cek state chat (HTTP ${r.status})`);
    return r.json.data ?? r.json;
  }

  async getChatMessages({ limit = 30, cursor, after, around, newerThan } = {}) {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (cursor) qs.set("cursor", String(cursor));
    if (after) qs.set("after", String(after));
    if (around) qs.set("around", String(around));
    if (newerThan) qs.set("newerThan", String(newerThan));
    const r = await this.fetchJson(`/api/chat/messages?${qs.toString()}`, { requireAuth: true });
    if (!r.ok || !r.json) throw new Error(`Gagal ambil pesan chat (HTTP ${r.status})`);
    return r.json.data ?? { messages: [], nextCursor: null };
  }

  async getChatPins() {
    const r = await this.fetchJson("/api/chat/pins", { requireAuth: true });
    if (!r.ok || !r.json) throw new Error(`Gagal ambil pinned messages (HTTP ${r.status})`);
    return r.json.data ?? [];
  }

  async getChatStickers() {
    const r = await this.fetchJson("/api/chat/stickers", { requireAuth: true });
    if (!r.ok || !r.json) throw new Error(`Gagal ambil stickers (HTTP ${r.status})`);
    return r.json.data ?? [];
  }

  async getChatMedia({ limit = 30, cursor } = {}) {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (cursor) qs.set("cursor", String(cursor));
    const r = await this.fetchJson(`/api/chat/media?${qs.toString()}`, { requireAuth: true });
    if (!r.ok || !r.json) throw new Error(`Gagal ambil galeri chat (HTTP ${r.status})`);
    return r.json.data ?? { items: [], nextCursor: null };
  }

  async getChatOrders({ page = 1, limit = 10, status, itemStatus, search } = {}) {
    const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (status && status !== "all") qs.set("status", String(status));
    if (itemStatus && itemStatus !== "all") qs.set("itemStatus", String(itemStatus));
    if (search) qs.set("search", String(search).slice(0, 100));
    const r = await this.fetchJson(`/api/chat/orders?${qs.toString()}`, { requireAuth: true });
    if (!r.ok || !r.json) throw new Error(`Gagal ambil pesanan chat (HTTP ${r.status})`);
    const data = r.json.data ?? { orders: [], pagination: {} };
    // Lengkapi imageUrl penuh untuk setiap item
    if (Array.isArray(data.orders)) {
      for (const o of data.orders) {
        for (const it of o.orderItems || []) {
          if (it.itemImagePath && !it.imageUrl) it.imageUrl = toUploadUrl(it.itemImagePath);
        }
      }
    }
    return data;
  }

  async sendChatMessage({ content = "", attachments = [], replyToMessageId, stickerId, clientNonce } = {}) {
    // rierbux.com memvalidasi clientNonce sebagai UUID (8-4-4-4-12). Nonce dari klien luar
    // (dashboard GerbangAPI pernah mengirim "hub-<waktu>-<acak>") ditolak "Validasi gagal:
    // clientNonce: Invalid UUID" — 2 Des 2026, semua kiriman gagal. Nonce yang bukan UUID
    // diganti di sini, bukan diteruskan, supaya pesan tetap terkirim apa pun klien pengirimnya.
    const nonce = String(clientNonce || "").trim();
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const payload = {
      content: String(content || ""),
      attachments: Array.isArray(attachments) ? attachments : [],
      clientNonce: uuidRe.test(nonce) ? nonce.toLowerCase() : crypto.randomUUID(),
    };
    if (replyToMessageId) payload.replyToMessageId = Number(replyToMessageId);
    if (stickerId) payload.stickerId = Number(stickerId);
    const res = await this.callServerAction("/chat", "sendChatMessageAction", payload);
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data?.data?.message || res.data?.message || res.data;
  }

  async markChatRead() {
    const res = await this.callServerAction("/chat", "markChatReadAction", "$undefined");
    return res.data ?? { ok: true };
  }

  async editChatMessage(messageId, content) {
    const res = await this.callServerAction("/chat", "editChatMessageAction", {
      messageId: Number(messageId),
      content: String(content || ""),
    });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  async deleteChatMessage(messageId) {
    const res = await this.callServerAction("/chat", "deleteChatMessageAction", {
      messageId: Number(messageId),
    });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  async setChatMessagePinned(messageId, pinned = true) {
    const res = await this.callServerAction("/chat", "setChatMessagePinnedAction", {
      messageId: Number(messageId),
      pinned: Boolean(pinned),
    });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  async uploadChatImage({ filename = "image.png", mimeType = "image/png", buffer, width = 800, height = 600 }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error("File gambar kosong.");
    if (buffer.length > 3 * 1024 * 1024) throw new Error("Ukuran gambar maks 3 MB.");
    const presign = await this.fetchJson("/api/upload", {
      method: "POST",
      requireAuth: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        route: "chat-images",
        metadata: {},
        files: [{ name: filename, size: buffer.length, type: mimeType }],
      }),
    });
    if (!presign.ok || !presign.json) throw new Error(alasanUploadDitolak(presign));
    const first = (presign.json.files || presign.json.data?.files || [])[0];
    if (!first?.signedUrl) throw new Error("Response presign upload tidak berisi signedUrl.");
    const key = first.file?.objectInfo?.key || first.objectInfo?.key || first.key;
    const putHeaders = {
      "content-type": mimeType,
      ...(first.headers || {}),
    };
    const putRes = await fetch(first.signedUrl, {
      method: "PUT",
      headers: putHeaders,
      body: buffer,
    });
    if (!putRes.ok) throw new Error(`Gagal upload file ke storage (HTTP ${putRes.status})`);
    return { key, width: Number(width) || 800, height: Number(height) || 600 };
  }

  async fetchChatMediaProxy(mediaPath) {
    const clean = String(mediaPath || "").trim();
    if (!clean.startsWith("/api/chat/")) throw new Error("Path media chat tidak valid.");
    const cookieHeader = this.jar.toHeader();
    const res = await fetch(`${BASE_URL}${clean}`, {
      headers: {
        "user-agent": USER_AGENT,
        ...(cookieHeader ? { cookie: cookieHeader } : {}),
      },
    });
    if (!res.ok) throw new Error(`Gagal muat media chat (HTTP ${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    return { buffer: buf, contentType: res.headers.get("content-type") || "application/octet-stream" };
  }

  // ── 11. Extended Order Recovery, Reviews, Leaderboard, Profile, Membership, Security & Stickers ──
  /** Upload file generik ke Better Upload (/api/upload) untuk chat-images, chat-sticker-images, review-images, profile-images */
  async uploadFile({ route = "review-images", filename = "image.png", mimeType = "image/png", buffer, metadata = {} }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error("File kosong.");
    const maxBytes = route === "chat-sticker-images" ? 1024 * 1024 : 3 * 1024 * 1024;
    if (buffer.length > maxBytes) throw new Error(`Ukuran file maks ${Math.round(maxBytes / 1024 / 1024)} MB.`);
    const presign = await this.fetchJson("/api/upload", {
      method: "POST",
      requireAuth: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        route,
        metadata,
        files: [{ name: filename, size: buffer.length, type: mimeType }],
      }),
    });
    if (!presign.ok || !presign.json) throw new Error(alasanUploadDitolak(presign));
    const first = (presign.json.files || presign.json.data?.files || [])[0];
    if (!first?.signedUrl) throw new Error("Response presign tidak berisi signedUrl.");
    const key = first.file?.objectInfo?.key || first.objectInfo?.key || first.key;
    const putRes = await fetch(first.signedUrl, {
      method: "PUT",
      headers: { "content-type": mimeType, ...(first.headers || {}) },
      body: buffer,
    });
    if (!putRes.ok) throw new Error(`Gagal upload file ke R2 (HTTP ${putRes.status})`);
    return { key, url: toUploadUrl(key) };
  }

  /** Ganti username Roblox tujuan untuk item order yang gagal */
  async changeFailedItemRecipient({ publicId, orderItemId, robloxUsername, parentApprovalAcknowledged }) {
    const check = await this.checkRobloxUsername(robloxUsername);
    if (!check?.valid || !check?.user) {
      throw new Error(`Username Roblox '${robloxUsername}' tidak ditemukan.`);
    }
    const payload = {
      orderItemId: Number(orderItemId),
      robloxUsername: check.user.username,
      robloxUserId: Number(check.user.id),
      robloxDisplayName: check.user.displayName || check.user.username,
    };
    if (parentApprovalAcknowledged) payload.parentApprovalAcknowledged = true;
    const res = await this.callServerAction(`/orders/${publicId}`, "changeFailedItemRecipientAction", payload);
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return { ...res.data, user: check.user };
  }

  /** Ambil antrean Add Friend (untuk akun Roblox di bawah umur yang perlu add friend bot delivery) */
  async getAddFriendQueue() {
    const { rsc } = await this.fetchPageRsc("/orders/add-friend", { requireAuth: true });
    const queues = findAllJsonValuesByKey(rsc, "items").find((a) => Array.isArray(a)) ||
      findAllJsonValuesByKey(rsc, "orders").find((a) => Array.isArray(a)) || [];
    const accounts = findAllJsonValuesByKey(rsc, "deliveryAccounts").find((a) => Array.isArray(a)) || [];
    return { items: queues, deliveryAccounts: accounts };
  }

  /** Leaderboard pembeli RierBux (/api/leaderboard) */
  async getLeaderboard() {
    const r = await this.fetchJson("/api/leaderboard", { requireAuth: false });
    if (!r.ok || !r.json?.data) throw new Error(`Gagal ambil leaderboard (HTTP ${r.status})`);
    const data = r.json.data;
    const entries = data.leaderboard?.entries || data.entries || [];
    entries.forEach((e) => {
      if (e.image && !e.image.startsWith("http")) e.imageUrl = toUploadUrl(e.image);
      else e.imageUrl = e.image || null;
    });
    return data;
  }

  /** Reviews publik per produk atau handler (/api/reviews) */
  async getReviews({ productId, handlerIds, page = 1, limit = 10 } = {}) {
    const qs = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (productId) qs.set("productId", String(productId));
    if (handlerIds) qs.set("handlerIds", String(handlerIds));
    const r = await this.fetchJson(`/api/reviews?${qs.toString()}`, { requireAuth: false });
    if (!r.ok || !r.json?.data) throw new Error(`Gagal ambil reviews (HTTP ${r.status})`);
    const data = r.json.data;
    (data.reviews || []).forEach((rv) => {
      if (rv.imagePath) rv.imageUrl = toUploadUrl(rv.imagePath);
      if (rv.itemImagePath) rv.itemImageUrl = toUploadUrl(rv.itemImagePath);
    });
    return data;
  }

  /** Toggle tombol helpful pada review */
  async toggleReviewHelpful(reviewId) {
    const res = await this.callServerAction("/reviews", "toggleReviewHelpfulAction", { reviewId: Number(reviewId) });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  /** Profil user, Rank saat ini, progres belanja, & hadiah rank (/profile & /settings/profile) */
  async getProfileOverview() {
    const [profRes, setRes] = await Promise.all([
      this.fetchPageRsc("/profile", { requireAuth: true }).catch(() => ({ rsc: "" })),
      this.fetchPageRsc("/settings/profile", { requireAuth: true }).catch(() => ({ rsc: "" })),
    ]);
    const rsc = profRes.rsc || "";
    const srsc = setRes.rsc || "";
    const ranks = findAllJsonValuesByKey(rsc, "ranks").find((a) => Array.isArray(a) && a.length > 0) || [];
    const rewards = findAllJsonValuesByKey(rsc, "rewards").find((a) => Array.isArray(a)) || [];
    const currentRank = findAllJsonValuesByKey(rsc, "currentRank").find((o) => o && typeof o === "object") || null;
    const totalSpentMatch = rsc.match(/"totalPurchases":(\d+)/) || rsc.match(/"totalSpent":(\d+)/);
    const waMatch = srsc.match(/"whatsAppNumber":(?:"([^"]*)"|null)/);
    const pubMatch = srsc.match(/"isNamePublic":(true|false)/);
    const session = await this.getSession().catch(() => null);
    return {
      user: session?.user || this.session?.user || null,
      totalPurchases: totalSpentMatch ? Number(totalSpentMatch[1]) : null,
      currentRank,
      ranks,
      rewards,
      whatsAppNumber: waMatch ? (waMatch[1] || null) : null,
      isNamePublic: pubMatch ? pubMatch[1] === "true" : true,
    };
  }

  async claimRankReward(rankId) {
    const res = await this.callServerAction("/profile", "claimRankRewardAction", { rankId: Number(rankId) });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  async updateProfile({ name, email, whatsAppNumber = null, isNamePublic = true }) {
    const res = await this.callServerAction("/settings/profile", "updateProfileAction", {
      name: String(name || "").trim(),
      email: String(email || "").trim(),
      whatsAppNumber: whatsAppNumber ? String(whatsAppNumber).trim() : null,
      isNamePublic: Boolean(isNamePublic),
    });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  async setupWhatsApp(whatsAppNumber) {
    const res = await this.callServerAction("/coins", "whatsAppSetupAction", {
      whatsAppNumber: String(whatsAppNumber || "").trim(),
    });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  /** Membership tiers, pembelian, & Daftar Server Member (/membership & /membership/game-servers) */
  async getMembership() {
    const { rsc } = await this.fetchPageRsc("/membership", { requireAuth: true });
    const tiers = findAllJsonValuesByKey(rsc, "tiers").find((a) => Array.isArray(a) && a.length > 0) || [];
    const activeMembership = findAllJsonValuesByKey(rsc, "activeMembership").find((o) => o && typeof o === "object") ||
      findAllJsonValuesByKey(rsc, "currentMembership").find((o) => o && typeof o === "object") || null;
    const paymentMethods = (findAllJsonValuesByKey(rsc, "paymentMethods").find((a) => Array.isArray(a) && a.length > 0) || []).map((pm) => ({
      ...pm,
      imageUrl: toUploadUrl(pm.imagePath),
    }));
    return { activeMembership, tiers, paymentMethods };
  }

  async payMembershipWithBalance(tierId) {
    const res = await this.callServerAction("/membership", "payMembershipWithBalanceAction", { tierId: Number(tierId) });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  async createMembershipOrder(tierId, paymentMethodId) {
    const res = await this.callServerAction("/membership", "createMembershipOrderAction", {
      tierId: Number(tierId),
      paymentMethodId: Number(paymentMethodId),
    });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return { ...res.data, redirectUrl: res.redirectUrl };
  }

  /** Daftar Link Game + Link/Kode Private Server semua produk (https://rierbux.com/game-servers) */
  async getGameServers() {
    const { rsc } = await this.fetchPageRsc("/game-servers", { requireAuth: true });
    const rawList =
      findAllJsonValuesByKey(rsc, "gameServers").find((a) => Array.isArray(a) && a.length > 0) ||
      findAllJsonValuesByKey(rsc, "products").find((a) => Array.isArray(a) && a.length > 0 && a[0]?.gameUrl !== undefined) ||
      findAllJsonValuesByKey(rsc, "servers").find((a) => Array.isArray(a) && a.length > 0) ||
      [];
    const requiresMembership = rawList.length === 0 && /Khusus Member|Upgrade Membership/i.test(rsc);
    const servers = rawList.map((s) => ({
      id: s.id ?? null,
      slug: s.slug || "",
      name: s.name || "",
      thumbnailPath: s.thumbnailPath || s.imagePath || null,
      thumbnailUrl: toUploadUrl(s.thumbnailPath || s.imagePath),
      // Sejak Des 2026 RierBux mengirim `needsJoin`; `passiveDelivery` bentuk lamanya. Tanpa keduanya
      // jawabannya null (tidak tahu), jangan ditebak "harus join".
      needsJoinServer: typeof s.needsJoin === "boolean" ? s.needsJoin : s.passiveDelivery ? s.passiveDelivery === "none" : null,
      gameUrl: s.gameUrl || null,
      gamePrivateServerUrl: s.gamePrivateServerUrl || null,
      gamePrivateServerCode: s.gamePrivateServerCode || null,
    }));
    return {
      isMember: !requiresMembership && servers.length > 0,
      requiresMembership,
      total: servers.length,
      servers,
    };
  }

  async getMemberGameServers() {
    return this.getGameServers();
  }

  /** Notifikasi Email & Push (/settings/notifications) */
  async getNotificationSettings() {
    const { rsc } = await this.fetchPageRsc("/settings/notifications", { requireAuth: true });
    const emailPrefs = findAllJsonValuesByKey(rsc, "emailNotifications").find((o) => o && typeof o === "object") ||
      findAllJsonValuesByKey(rsc, "emailPrefs").find((o) => o && typeof o === "object") || null;
    const pushPrefs = findAllJsonValuesByKey(rsc, "pushNotifications").find((o) => o && typeof o === "object") ||
      findAllJsonValuesByKey(rsc, "pushPrefs").find((o) => o && typeof o === "object") || null;
    return { email: emailPrefs, push: pushPrefs };
  }

  async updateEmailNotifications({ delivery = true, reminder = true, membership = true }) {
    const res = await this.callServerAction("/settings/notifications", "updateEmailNotificationsAction", {
      delivery: Boolean(delivery),
      reminder: Boolean(reminder),
      membership: Boolean(membership),
    });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  async updatePushNotifications({ chat = true, orders = true, refunds = true }) {
    const res = await this.callServerAction("/settings/notifications", "updatePushNotificationsAction", {
      chat: Boolean(chat),
      orders: Boolean(orders),
      refunds: Boolean(refunds),
    });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  /** Security & Sessions (Better Auth + Server Actions) */
  async listActiveSessions() {
    const r = await this.fetchJson("/api/auth/list-sessions", { requireAuth: true });
    if (r.ok && Array.isArray(r.json)) return r.json;
    const { rsc } = await this.fetchPageRsc("/settings/sessions", { requireAuth: true });
    return findAllJsonValuesByKey(rsc, "sessions").find((a) => Array.isArray(a)) || [];
  }

  async revokeSession(token) {
    const r = await this.fetchJson("/api/auth/revoke-session", {
      method: "POST",
      requireAuth: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (!r.ok) throw new Error(`Gagal revoke session (HTTP ${r.status})`);
    return r.json;
  }

  async revokeOtherSessions() {
    const r = await this.fetchJson("/api/auth/revoke-other-sessions", {
      method: "POST",
      requireAuth: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    if (!r.ok) throw new Error(`Gagal revoke other sessions (HTTP ${r.status})`);
    return r.json;
  }

  async setPassword(newPassword, confirmNewPassword) {
    const res = await this.callServerAction("/settings/security", "setPasswordAction", {
      newPassword: String(newPassword),
      confirmNewPassword: String(confirmNewPassword || newPassword),
    });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  async removePassword(currentPassword) {
    const res = await this.callServerAction("/settings/security", "removePasswordAction", {
      currentPassword: String(currentPassword),
    });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  /** Chat Stickers Management */
  async saveStickerFromMessage(messageId) {
    const res = await this.callServerAction("/chat", "saveStickerFromMessageAction", { messageId: Number(messageId) });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  async unsaveStickerFromMessage(messageId) {
    const res = await this.callServerAction("/chat", "unsaveStickerFromMessageAction", { messageId: Number(messageId) });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  async createPersonalStickers(stickers) {
    const res = await this.callServerAction("/chat", "createPersonalStickersAction", { stickers });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }

  /**
   * Kirim GIF/WebP animasi ke chat. Lampiran gambar RierBux hanya menerima PNG dan JPG; yang boleh
   * animasi adalah stiker (maks 1 MB). Jadi berkasnya dijadikan stiker pribadi, dikirim, lalu dihapus
   * dari daftar supaya batas 30 stiker tidak penuh. Pesan yang sudah terkirim tidak ikut hilang.
   */
  sendChatGif(opsi) {
    return this._giliranStiker(() => this._kirimGif(opsi));
  }

  /** Simpan gambar ke "Stiker kamu" dan kembalikan stikernya. */
  addPersonalSticker(opsi) {
    return this._giliranStiker(() => this._buatStiker(opsi));
  }

  /** Bergiliran, karena stiker baru dikenali dari selisih daftar sebelum dan sesudah dibuat. */
  _giliranStiker(kerja) {
    const giliran = (this._antreanStiker || Promise.resolve()).then(kerja);
    this._antreanStiker = giliran.catch(() => {});
    return giliran;
  }

  async _buatStiker({ buffer, mimeType, width, height }) {
    const ekstensi = { "image/gif": "gif", "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" }[mimeType];
    if (!ekstensi) throw new Error("Stiker harus berupa PNG, JPG, GIF, atau WebP.");
    const { key } = await this.uploadFile({ route: "chat-sticker-images", filename: `stiker.${ekstensi}`, mimeType, buffer });
    const lama = new Set((await this.getChatStickers()).map((s) => s.id));
    await this.createPersonalStickers([{ key, width: Number(width) || 512, height: Number(height) || 512 }]);
    const stiker = (await this.getChatStickers()).find((s) => s.scope === "personal" && !lama.has(s.id));
    if (!stiker) throw new Error("RierBux tidak membuat stiker dari berkas ini.");
    return stiker;
  }

  async _kirimGif({ replyToMessageId, clientNonce, ...berkas }) {
    if (!["image/gif", "image/webp"].includes(berkas.mimeType)) throw new Error("Hanya GIF atau WebP yang bisa dikirim lewat tombol GIF.");
    const stiker = await this._buatStiker(berkas);
    try {
      return await this.sendChatMessage({ stickerId: stiker.id, replyToMessageId, clientNonce });
    } finally {
      await this.deletePersonalSticker(stiker.id).catch((err) => console.error(`⚠️  [CHAT GIF] Stiker #${stiker.id} gagal dihapus: ${err.message}`));
    }
  }

  async deletePersonalSticker(id) {
    const res = await this.callServerAction("/chat", "deletePersonalStickerAction", { id: Number(id) });
    if (res.data?.serverError) throw new Error(res.data.serverError);
    return res.data;
  }
}

/** Alasan RierBux menolak permintaan upload, supaya tidak hanya terbaca "HTTP 400". */
function alasanUploadDitolak({ status, json }) {
  const { type, message } = json?.error || {};
  if (type === "invalid_file_type") return "RierBux menolak tipe berkas ini. Gambar chat hanya boleh PNG atau JPG.";
  if (type === "file_too_large") return "Berkas terlalu besar untuk RierBux.";
  return `Upload ditolak RierBux (HTTP ${status})${message ? `: ${message}` : ""}`;
}

const SPECIAL_PRODUCT_NAMES = {
  "robux-5-hari": "Robux 5 Hari",
  "robux-instan": "Robux Instan",
  "robux-transfer": "Robux Transfer",
  "private-server": "Private Server",
  limited: "Item Limiteds",
};

function cleanProductDisplayName(slug, rawName) {
  const s = String(slug || "").trim().toLowerCase();
  if (SPECIAL_PRODUCT_NAMES[s]) return SPECIAL_PRODUCT_NAMES[s];
  const n = String(rawName || "").trim();
  if (n && n.toLowerCase() !== s) return n;
  if (!s) return n || "Produk";
  return s
    .split("-")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Cara item game sampai ke pembeli, dari langkah-langkah di halaman produk:
 *   "join"   → pembeli masuk ke private server
 *   "tunggu" → admin langsung mengirim, pembeli tinggal tunggu
 *   "chat"   → pemilik pesanan chat admin dulu dari halaman pesanan
 */
function detectCaraKirimFromRsc(rsc) {
  if (!rsc) return null;
  if (rsc.includes('"Join server"')) return "join";
  if (rsc.includes('"Tinggal tunggu"')) return "tunggu";
  if (rsc.includes('"Chat admin"')) return "chat";
  return null;
}

function needsJoinDariCaraKirim(cara) {
  return cara === "join" ? true : cara === "tunggu" ? false : null;
}

function detectNeedsJoinServerFromRsc(rsc) {
  return needsJoinDariCaraKirim(detectCaraKirimFromRsc(rsc));
}

/**
 * Jeda pembelian SATU game dari halaman produknya: { reason, label, opensAtMs, ... } atau null bila buka.
 * Halaman yang sama juga memuat jeda layanan lain (robux-5d, private-server), jadi yang dibaca hanya
 * props yang membungkus produk ini. Nilainya sering berupa rujukan RSC ("$a4:props:children:0:props:block").
 */
function detectJedaProdukFromRsc(rsc) {
  const txt = String(rsc || "");
  const idx = txt.indexOf('"value":{"productSlug":');
  if (idx === -1) return null;
  let awal = idx - 1;
  for (let dalam = 0; awal >= 0; awal--) {
    const ch = txt[awal];
    if (ch === "}" || ch === "]") dalam++;
    else if ((ch === "{" || ch === "[") && dalam-- === 0) break;
  }
  const jeda = extractBalancedJson(txt, awal)?.purchaseBlock;
  if (!jeda) return null;
  if (typeof jeda === "object") return jeda;

  const [baris, ...jalur] = String(jeda).replace(/^\$/, "").split(":");
  const m = /^[0-9a-f]+$/i.test(baris) ? new RegExp(`(?:^|\\n)${baris}:(?=[\\[{])`).exec(txt) : null;
  let isi = m ? extractBalancedJson(txt, m.index + m[0].length) : null;
  for (const kunci of jalur) {
    // Elemen React ditulis ["$", tipe, key, props].
    isi = Array.isArray(isi) && isi[0] === "$" && kunci === "props" ? isi[3] : isi?.[kunci];
  }
  // Ada jeda tapi isinya tidak terbaca: tetap dijeda, hanya jamnya yang tidak diketahui.
  return isi && typeof isi === "object" ? isi : { reason: null, label: "Lagi tutup", opensAtMs: null };
}

function extractOrderPublicId(str) {
  if (!str) return null;
  const m = String(str).match(/\/orders\/(RB-[A-Z0-9]+)/i);
  return m ? m[1] : null;
}

// ─── Catalog Sync ────────────────────────────────────────────────────────────
const CARA_KIRIM_TTL_MS = 6 * 60 * 60_000;
const _caraKirimCache = { map: new Map(), at: 0 };

/**
 * Cara kirim tiap game, dibaca dari halaman produknya (batch 15) dan disimpan 6 jam.
 * Halaman yang gagal dibaca memakai nilai terakhir, lalu /game-servers (khusus Membership). Daftar itu
 * hanya cadangan: ia tidak membedakan "chat admin" dan untuk beberapa game berbeda dengan halamannya.
 */
async function bacaCaraKirim(bot, slugs, sudahTerbaca = new Map()) {
  const lama = _caraKirimCache.map;
  const segar = Date.now() - _caraKirimCache.at < CARA_KIRIM_TTL_MS;
  const hasil = new Map([...(segar ? lama : []), ...sudahTerbaca]);
  const antre = slugs.filter((s) => !hasil.has(s));
  for (let i = 0; i < antre.length; i += 15) {
    await Promise.all(
      antre.slice(i, i + 15).map(async (slug) => {
        try {
          const { rsc } = await bot.fetchPageFlight(`/products/${slug}`, { requireAuth: false });
          const cara = detectCaraKirimFromRsc(rsc);
          if (cara) hasil.set(slug, cara);
        } catch {}
      })
    );
  }
  _caraKirimCache.map = new Map([...lama, ...hasil]);
  if (!segar) _caraKirimCache.at = Date.now();

  for (const s of slugs) if (!hasil.has(s) && lama.has(s)) hasil.set(s, lama.get(s));
  if (slugs.some((s) => !hasil.has(s)) && bot.jar.size() > 0) {
    try {
      for (const g of (await bot.getGameServers()).servers) {
        if (slugs.includes(g.slug) && !hasil.has(g.slug) && typeof g.needsJoinServer === "boolean") hasil.set(g.slug, g.needsJoinServer ? "join" : "tunggu");
      }
    } catch {}
  }
  return hasil;
}

function mapHandlerId(raw) {
  const h = String(raw || "").trim().toLowerCase();
  if (h === "robux-5-hari" || h === "robux-5d") return "robux-5d";
  if (h === "robux-instan" || h === "robux-instant") return "robux-instant";
  if (h === "robux-transfer") return "robux-transfer";
  if (h === "private-server") return "private-server";
  if (h === "gift-in-game" || h === "item-in-game" || h === "robux-manual") return "robux-manual";
  return h;
}

function petaStokHandler(stock) {
  const peta = {};
  if (stock?.manual?.handlerId) peta[stock.manual.handlerId] = stock.manual;
  for (const h of stock?.handlerStocks || []) {
    if (h?.handlerId) peta[h.handlerId] = h;
  }
  return peta;
}

/** Item dari halaman produk (RSC) belum memuat status layanannya; pasang dari /api/products/robux-stock */
function terapkanStokHandler(items, stockByHandler) {
  for (const it of items) {
    const h = stockByHandler[mapHandlerId(it.handler || it.deliveryMethod)];
    if (!h) continue;
    if (h.status === "unavailable" || h.status === "out") {
      it.available = false;
      it.unavailableReason = it.unavailableReason || (h.status === "out" ? "Stok habis" : "Nggak tersedia");
    } else if (h.purchaseBlock) {
      it.available = false;
      it.unavailableReason = h.purchaseBlock.label || "Belum bisa order";
    }
  }
}

function itemPrivateServer(psGames, stockByHandler) {
  const psH = stockByHandler["private-server"];
  const psBlocked = Boolean(psH && (psH.status === "unavailable" || psH.status === "out" || psH.purchaseBlock));
  return psGames
    .filter((g) => g.productItemId)
    .map((g) => {
      const stockZero = g.stock !== null && g.stock !== undefined && Number(g.stock) <= 0;
      const avail = g.enabled !== false && !stockZero && !psBlocked;
      return {
        id: g.productItemId,
        name: g.name,
        variation: "Private Server",
        unitPrice: g.unitPrice,
        price: g.unitPrice,
        robuxPrice: g.priceRobux,
        rootPlaceId: g.rootPlaceId,
        stock: g.stock ?? null,
        available: avail,
        unavailableReason: avail
          ? null
          : psH?.purchaseBlock?.label || (g.enabled === false || psH?.status === "unavailable" ? "Nggak tersedia" : "Stok habis"),
        product: { slug: "private-server", name: "Private Server" },
        deliveryMethod: "private-server",
      };
    });
}

function itemLimited(lim) {
  return (lim.items || []).map((it) => {
    const avail = Boolean(it.available);
    return {
      id: it.slug,
      name: it.name,
      variation: "Limited",
      unitPrice: it.unitPrice,
      price: it.unitPrice,
      assetId: it.assetId,
      stock: it.readyStockCount > 0 ? it.readyStockCount : (it.isPreorder ? null : 0),
      isPreorder: Boolean(it.isPreorder),
      available: avail,
      unavailableReason: avail ? null : "Stok habis",
      product: { slug: "limited", name: "Item Limiteds" },
      deliveryMethod: "roblox-limited",
    };
  });
}

/**
 * Ambil SATU produk langsung dari RierBux dengan bentuk & aturan yang sama seperti syncCatalog().
 * Melempar error kalau tidak terbaca — pemanggil tidak boleh menganggapnya "habis".
 */
async function ambilProdukKatalog(bot, slug) {
  const stock = await bot.getStock().catch(() => null);
  const stockByHandler = petaStokHandler(stock);
  let items = [];
  let name = null;
  let needsJoinServer = null;
  let caraKirim = null;
  let jeda = null;
  if (slug === "private-server") {
    items = itemPrivateServer(await bot.getPopularPrivateServers(), stockByHandler);
  } else if (slug === "limited") {
    items = itemLimited(await bot.getLimitedsList());
  } else {
    const topup = ["robux-5-hari", "robux-instan", "robux-transfer"].includes(slug);
    const [d, v1] = await Promise.all([
      bot.getProductDetail(slug),
      bot.apiKey ? bot.getAllV1Products(topup ? { deliveryMethod: slug } : { product: slug }).catch(() => []) : [],
    ]);
    name = d.name;
    if (!topup && typeof d.needsJoinServer === "boolean") needsJoinServer = d.needsJoinServer;
    if (!topup) caraKirim = d.caraKirim || null;
    jeda = d.jeda || null;
    if (v1.length > 0) {
      items = v1;
    } else {
      items = d.allItems.map((it) => ({ ...it, deliveryMethod: topup ? slug : it.handler || "gift-in-game" }));
      terapkanStokHandler(items, stockByHandler);
    }
  }
  if (items.length === 0) {
    throw Object.assign(new Error(`Daftar item '${slug}' tidak terbaca dari RierBux, coba lagi sebentar.`), { code: "ITEM_KOSONG" });
  }
  // Item hanya membawa teksnya ("Buka 1 Jan jam 12:00 WIB"); waktunya ada di jeda game atau layanannya.
  const semuaJeda = [jeda, ...Object.values(stockByHandler).map((h) => h.purchaseBlock)];
  for (const it of items) {
    if (it.available !== false) continue;
    const cocok = semuaJeda.find((j) => j?.label && j.label === it.unavailableReason);
    if (cocok && Number.isFinite(cocok.opensAtMs)) it.opensAtMs = cocok.opensAtMs;
  }
  return { slug, name: cleanProductDisplayName(slug, name), needsJoinServer, caraKirim, items, stock };
}

async function syncCatalog(bot, { fetchAllDetails = true, includePrivateServers = true, includeLimiteds = true } = {}) {
  const [stock, storeProducts] = await Promise.all([
    bot.getStock().catch(() => null),
    bot.getStoreProductsList().catch(() => []),
  ]);

  const stockByHandler = petaStokHandler(stock);

  let balance = null;
  try {
    if (bot.apiKey || bot.jar.size() > 0) {
      const b = await bot.getBalance();
      balance = b.riercoins;
    }
  } catch {}

  let allItems = [];
  let source = "rsc";
  const caraTerbaca = new Map();

  // Jika ada API Key resmi, kita dapet SELURUH item, harga, & status available 1:1 dari /api/v1/products hanya dalam ~2 detik!
  if (bot.apiKey) {
    try {
      allItems = await bot.getAllV1Products();
      source = "api_v1";
    } catch (err) {
      console.log(`⚠️  /api/v1/products gagal (${err.message}), fallback ke RSC...`);
    }
  }

  // Jika tidak ada API key, ambil topup robux (3 halaman) + semua 165+ produk game (batch 10)
  if (allItems.length === 0) {
    const topupSlugs = ["robux-5-hari", "robux-instan", "robux-transfer"];
    await Promise.all(
      topupSlugs.map(async (s) => {
        try {
          const d = await bot.getProductDetail(s);
          d.allItems.forEach((it) =>
            allItems.push({ ...it, product: { slug: s, name: cleanProductDisplayName(s, d.name) }, deliveryMethod: s })
          );
        } catch {}
      })
    );

    if (fetchAllDetails && storeProducts.length > 0) {
      console.log(`🔄 Mengambil detail item dari ${storeProducts.length} produk (batch 10)...`);
      for (let i = 0; i < storeProducts.length; i += 10) {
        const batch = storeProducts.slice(i, i + 10);
        await Promise.all(
          batch.map(async (p) => {
            try {
              const d = await bot.getProductDetail(p.slug);
              if (d.caraKirim) caraTerbaca.set(p.slug, d.caraKirim);
              d.allItems.forEach((it) =>
                allItems.push({ ...it, product: { slug: p.slug, name: cleanProductDisplayName(p.slug, p.name || d.name) }, deliveryMethod: it.handler || "gift-in-game" })
              );
            } catch {}
          })
        );
        if (process.stdout.isTTY) {
          process.stdout.write(`   Progress: ${Math.min(i + 10, storeProducts.length)}/${storeProducts.length} produk (${allItems.length} item)\r`);
        }
      }
      if (process.stdout.isTTY) console.log("");
    }

    // Pada mode RSC fallback, sinkronkan status handler real-time (/api/products/robux-stock)
    terapkanStokHandler(allItems, stockByHandler);
  }

  // Tambahkan juga 60 Private Server populer & 71+ Item Limiteds (tidak ada di /api/v1/products)
  if (includePrivateServers) {
    try {
      const psGames = await bot.getPopularPrivateServers();
      allItems.push(...itemPrivateServer(psGames, stockByHandler));
    } catch {}
  }

  if (includeLimiteds) {
    try {
      const lim = await bot.getLimitedsList();
      allItems.push(...itemLimited(lim));
    } catch {}
  }

  // Kelompokkan item per slug produk
  const bySlug = new Map();
  for (const p of storeProducts) {
    bySlug.set(p.slug, { ...p, name: cleanProductDisplayName(p.slug, p.name), items: [] });
  }
  for (const it of allItems) {
    const slug = it.product?.slug || it.deliveryMethod || "unknown";
    if (!bySlug.has(slug)) {
      bySlug.set(slug, { slug, name: cleanProductDisplayName(slug, it.product?.name), items: [] });
    }
    bySlug.get(slug).items.push(it);
  }

  const caraKirim = await bacaCaraKirim(
    bot,
    [...bySlug.keys()].filter((s) => !SPECIAL_PRODUCT_NAMES[s] && s !== "unknown" && bySlug.get(s).items.length > 0),
    caraTerbaca
  );
  for (const [slug, prod] of bySlug.entries()) {
    prod.name = cleanProductDisplayName(slug, prod.name);
    prod.caraKirim = SPECIAL_PRODUCT_NAMES[slug] ? null : caraKirim.get(slug) ?? null;
    prod.needsJoinServer = needsJoinDariCaraKirim(prod.caraKirim);
  }

  const availableItemsCount = allItems.filter((it) => it.available !== false && (it.stock === null || it.stock === undefined || Number(it.stock) > 0 || it.isPreorder)).length;

  const catalog = {
    synced_at: new Date().toISOString(),
    synced_wib: fmtWIB(),
    source,
    riercoins: balance,
    stock,
    total_products: bySlug.size,
    total_items: allItems.length,
    available_items: availableItemsCount,
    unavailable_items: allItems.length - availableItemsCount,
    products: [...bySlug.values()],
  };

  try {
    fs.writeFileSync(PRODUCTS_PATH, JSON.stringify(catalog, null, 2));
  } catch {}
  return catalog;
}

// ─── CLI Helpers & Printers ──────────────────────────────────────────────────
function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) {
      const key = args[i].slice(2);
      const next = args[i + 1];
      if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positional.push(args[i]);
    }
  }
  return { flags, positional };
}

function ask(rl, prompt) {
  return new Promise((resolve) => {
    if (rl.closed) return resolve("");
    const onClose = () => resolve("");
    rl.once("close", onClose);
    rl.question(prompt, (ans) => {
      rl.removeListener("close", onClose);
      resolve(ans.trim());
    });
  });
}

function formatStockOneLine(stock) {
  if (!stock) return "-";
  const map = {};
  if (stock.manual) map[stock.manual.handlerId] = stock.manual;
  for (const h of stock.handlerStocks || []) map[h.handlerId] = h;
  const f = (id, label) => {
    const h = map[id];
    if (!h) return `${label}:?`;
    const val = h.stock === null ? h.status.toUpperCase() : `${fmtNum(h.stock)}${h.status === "out" ? "(OUT)" : ""}`;
    return `${label} ${val}`;
  };
  return [
    f("robux-manual", "Manual"),
    f("robux-5d", "5D"),
    f("robux-instant", "Instan"),
    f("robux-transfer", "Transfer"),
    f("private-server", "PS"),
  ].join(" | ");
}

function printStockTable(stock) {
  console.log("\n📊 STOK REAL-TIME RIERBUX:");
  console.log("───────────────────────────────────────────────────────────");
  const all = [stock.manual, ...(stock.handlerStocks || [])].filter(Boolean);
  for (const h of all) {
    const icon = h.status === "ready" ? "✅" : "❌";
    const qty = h.total !== undefined ? h.total : h.stock;
    const st = qty === null || qty === undefined ? "Unlimited / Ready" : fmtNum(qty);
    const maxNote = h.maxOrder !== null && h.maxOrder !== undefined && h.maxOrder !== qty ? ` (maks/order: ${fmtNum(h.maxOrder)})` : "";
    const blk = h.purchaseBlock ? ` [BLOCKED: ${h.purchaseBlock}]` : "";
    console.log(`  ${icon} ${h.handlerId.padEnd(18)} | Status: ${h.status.toUpperCase().padEnd(11)} | Stok: ${st}${maxNote}${blk}`);
  }
}

function printOrdersList(orders, total) {
  console.log(`\n📜 Riwayat Pesanan (${orders.length}${total ? ` dari ${total}` : ""}):\n`);
  if (!orders.length) {
    console.log("  (Belum ada pesanan)");
    return;
  }
  for (const o of orders) {
    const id = o.id || o.publicId;
    const payIcon = o.paymentStatus === "paid" || o.paymentStatus === "Udah Dibayar" ? "✅" : o.paymentStatus === "unpaid" ? "⏳" : "⚪";
    console.log(`  ${payIcon} #${id} | ${fmtWIB(o.createdAt)} | ${o.paymentStatus} | ${fmtRp(o.total)}`);
    for (const it of o.items || []) {
      const rbx = it.inputs?.robloxUsername ? ` → @${it.inputs.robloxUsername}` : "";
      console.log(`     • ${it.product || "-"} / ${it.item || "-"} x${it.quantity || 1}${rbx} [${it.status || "-"}]`);
    }
  }
}

function printOrderDetail(order) {
  console.log("\n═══════════════════════════════════════════════════════════");
  console.log(`  📦 DETAIL PESANAN #${order.id || order.publicId}`);
  console.log("═══════════════════════════════════════════════════════════");
  console.log(`  Status Bayar  : ${order.paymentStatus || "-"}`);
  console.log(`  Metode Bayar  : ${order.paymentMethod || "-"}`);
  console.log(`  Total         : ${fmtRp(order.total)}${order.paymentFee ? ` (Fee ${fmtRp(order.paymentFee)})` : ""}`);
  console.log(`  Dibuat        : ${fmtWIB(order.createdAt)}`);
  if (order.paidAt) console.log(`  Dibayar       : ${fmtWIB(order.paidAt)}`);
  if (order.items && order.items.length) {
    console.log("\n  Items:");
    for (const it of order.items) {
      console.log(`   • [#${it.id || "-"}] ${it.product} (${it.variation || "-"}) — ${it.item} x${it.quantity}`);
      console.log(`     Harga: ${fmtRp(it.netPrice ?? it.totalPrice)} | Status: ${it.status}${it.deliveredAt ? ` (${fmtWIB(it.deliveredAt)})` : ""}`);
      if (it.inputs?.robloxUsername) console.log(`     Roblox: ${it.inputs.robloxUsername} (ID: ${it.inputs.robloxUserId || "-"})`);
      if (it.failureReason) console.log(`     Alasan Gagal: ${it.failureReason}`);
    }
  }
  console.log("═══════════════════════════════════════════════════════════\n");
}

// ─── Interactive Login Prompt ────────────────────────────────────────────────
async function promptLogin(bot, { flags = {}, existingRl = null } = {}) {
  if (flags.cookie) {
    const rl = existingRl || readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log("\n📋 Paste salah satu dari Chrome (sudah login di rierbux.com):");
      console.log("   • Nilai header `cookie:` dari DevTools Network");
      console.log("   • ATAU Copy as cURL dari request `get-session`");
      console.log("   • ATAU nilai cookie `__Secure-rierbux.session_token` saja\n");
      const raw = typeof flags.cookie === "string" ? flags.cookie : await ask(rl, "Paste di sini lalu Enter: ");
      const saved = await bot.loginWithCookie(raw);
      console.log(`✅ Cookie VALID! User: ${saved.user?.name || "-"} (${saved.user?.email || "-"})`);
      return saved;
    } finally {
      if (!existingRl) rl.close();
    }
  }

  if (flags.email && flags.password) {
    const saved = await bot.loginWithEmail(flags.email, flags.password);
    console.log(`✅ Login berhasil! User: ${saved.user?.name || "-"} (${saved.user?.email || "-"})`);
    return saved;
  }

  if (!existingRl && !process.stdin.isTTY) {
    const saved = await bot.loginWithEmail();
    console.log(`✅ Login berhasil! User: ${saved.user?.name || "-"} (${saved.user?.email || "-"})`);
    return saved;
  }

  const rl = existingRl || readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("\n🔑 Pilih Metode Login RIERBUX.COM:");
    console.log("   [1] Email & Password (otomatis dari .env atau ketik langsung)");
    console.log("   [2] Paste Cookie / Copy as cURL dari Chrome (untuk akun Google OAuth)");
    const pick = (await ask(rl, "Pilih metode (1/2, default 1): ")) || "1";

    if (pick === "2") {
      console.log("\n📋 Paste header `cookie:` / Copy as cURL / nilai `__Secure-rierbux.session_token`:");
      const raw = await ask(rl, "Paste di sini: ");
      const saved = await bot.loginWithCookie(raw);
      console.log(`✅ Cookie VALID! User: ${saved.user?.name || "-"} (${saved.user?.email || "-"})`);
      return saved;
    }

    let email = bot.email;
    let password = bot.password;
    if (email && password) {
      const useEnv = (await ask(rl, `Pakai akun .env (${email})? (y/n, default y): `)).toLowerCase();
      if (useEnv === "n" || useEnv === "no") {
        email = "";
        password = "";
      }
    }
    if (!email) email = await ask(rl, "Email RierBux : ");
    if (!password) password = await ask(rl, "Password      : ");
    console.log("🔄 Logging in ke https://rierbux.com/api/auth/sign-in/email ...");
    const saved = await bot.loginWithEmail(email, password);
    console.log(`✅ Login berhasil! User: ${saved.user?.name || "-"} (${saved.user?.email || "-"})`);
    if (saved.sessionExpiresAt) console.log(`   Berlaku s/d: ${fmtWIB(saved.sessionExpiresAt)}`);
    return saved;
  } finally {
    if (!existingRl) rl.close();
  }
}

// ─── Interactive Checkout Flow (mirip idv.js!) ───────────────────────────────
async function interactiveCheckoutFlow(bot, rl) {
  await bot.ensureAuth();
  while (true) {
    console.log("\n───────────────────────────────────────────────────────────");
    console.log("  🛒 PILIH KATEGORI PRODUK RIERBUX");
    console.log("───────────────────────────────────────────────────────────");
    console.log("  1. 🎮 Gift / Item In-Game (162+ Game — Fish It, Blox Fruits, dll)");
    console.log("  2. 💎 Top Up Robux 5 Hari (Game Pass)");
    console.log("  3. ⚡ Top Up Robux Transfer (Instan Tanpa Password)");
    console.log("  4. 🚀 Top Up Robux Instan (Login)");
    console.log("  5. 🔒 Private Server (Cari Game Roblox)");
    console.log("  0. ← Kembali ke Menu Utama");

    const cat = await ask(rl, "\nPilih kategori (0-5): ");
    if (cat === "0" || cat === "q") return;

    let type = "product";
    let slug = null;
    let placeId = null;
    let items = [];
    let productTitle = "";

    if (cat === "1") {
      type = "product";
      console.log("🔄 Memuat daftar produk...");
      const allProds = await bot.getStoreProductsList();
      const kw = await ask(rl, `Cari nama/slug game (Enter untuk lihat 30 pertama dari ${allProds.length} produk): `);
      const filtered = kw
        ? allProds.filter((p) => p.name.toLowerCase().includes(kw.toLowerCase()) || p.slug.includes(kw.toLowerCase()))
        : allProds.slice(0, 30);

      if (!filtered.length) {
        console.log("❌ Produk tidak ditemukan.");
        continue;
      }
      console.log("");
      filtered.slice(0, 40).forEach((p, i) => {
        console.log(`  ${String(i + 1).padStart(2)}. ${p.name.padEnd(32)} (${p.slug})`);
      });
      console.log("   0. ← Batal");
      const pAns = await ask(rl, "\nPilih nomor produk (atau ketik slug langsung): ");
      if (pAns === "0" || !pAns) continue;
      const pIdx = parseInt(pAns, 10);
      slug = pIdx >= 1 && pIdx <= filtered.length ? filtered[pIdx - 1].slug : pAns;

      console.log(`🔄 Memuat item untuk '${slug}'...`);
      const detail = await bot.getProductDetail(slug);
      productTitle = detail.name;
      items = detail.allItems;
    } else if (cat === "2") {
      type = "robux-5d";
      const detail = await bot.getProductDetail("robux-5-hari");
      productTitle = detail.name;
      items = detail.allItems;
    } else if (cat === "3") {
      type = "robux-transfer";
      const detail = await bot.getProductDetail("robux-transfer");
      productTitle = detail.name;
      items = detail.allItems;
    } else if (cat === "4") {
      type = "robux-instant";
      const detail = await bot.getProductDetail("robux-instan");
      productTitle = detail.name;
      items = detail.allItems;
    } else if (cat === "5") {
      type = "private-server";
      const q = await ask(rl, "Cari nama game Roblox (contoh: fish it / blox fruits): ");
      if (!q) continue;
      const games = await bot.searchPrivateServerGames(q);
      if (!games.length) {
        console.log("❌ Game tidak ditemukan.");
        continue;
      }
      games.slice(0, 15).forEach((g, i) => {
        console.log(`  ${String(i + 1).padStart(2)}. ${g.name.padEnd(36)} | PlaceID: ${g.rootPlaceId} | Playing: ${fmtNum(g.playerCount)}`);
      });
      const gAns = await ask(rl, "\nPilih nomor game (0 batal): ");
      const gIdx = parseInt(gAns, 10);
      if (!gIdx || gIdx < 1 || gIdx > games.length) continue;
      placeId = String(games[gIdx - 1].rootPlaceId);
      productTitle = `Private Server — ${games[gIdx - 1].name}`;
      const ps = await bot.getPrivateServerDetail(placeId);
      items = ps.items;
    } else {
      console.log("❌ Pilihan tidak valid.");
      continue;
    }

    if (!items.length) {
      console.log("❌ Tidak ada item ditemukan pada produk ini.");
      continue;
    }

    // Pilih item (kalau cuma 1, otomatis kepilih)
    let chosenItem = items[0];
    if (items.length > 1) {
      console.log(`\n📦 ${productTitle} (${items.length} item):`);
      console.log("───────────────────────────────────────────────────────────");
      items.forEach((it, i) => {
        const vTag = it.variation ? `[${it.variation}] ` : "";
        const rbxTag = it.robuxPrice ? ` (${fmtNum(it.robuxPrice)} R$)` : "";
        const stTag = it.stock !== null && it.stock !== undefined ? ` | stok:${it.stock}` : "";
        console.log(
          `  ${String(i + 1).padStart(2)}. ${vTag}${it.name.padEnd(34)} ${fmtRp(it.price ?? it.unitPrice).padStart(12)}${rbxTag}${stTag}`
        );
      });
      console.log("   0. ← Kembali");
      const iAns = await ask(rl, "\nPilih nomor item: ");
      const iIdx = parseInt(iAns, 10);
      if (!iIdx || iIdx < 1 || iIdx > items.length) continue;
      chosenItem = items[iIdx - 1];
    } else {
      console.log(`\n📦 ${productTitle} — ${chosenItem.name} (${fmtRp(chosenItem.price ?? chosenItem.unitPrice)} / unit, min:${chosenItem.minQuantity || 1})`);
    }

    // Input quantity
    const defaultQty = chosenItem.minQuantity || 1;
    const qtyStr = await ask(rl, `Jumlah / Quantity (Enter = ${defaultQty}): `);
    const quantity = parseInt(qtyStr, 10) || defaultQty;

    // Input Roblox Username / Password / GamePass
    let robloxUsername = null;
    let robloxPassword = null;
    let gamePassId = null;

    if (type !== "private-server") {
      robloxUsername = await ask(rl, "Username Roblox tujuan: ");
      if (!robloxUsername) {
        console.log("⏸️  Dibatalkan.");
        continue;
      }
      if (type === "robux-instant") {
        robloxPassword = await ask(rl, "Password Roblox (min 8 char): ");
      }
      if (type === "robux-5d") {
        const gpStr = await ask(rl, `Game Pass ID (kosongkan = auto-detect harga ${Math.ceil(quantity / 0.7)} R$): `);
        if (gpStr) gamePassId = Number(gpStr);
      }
    }

    // Pilih aksi: Bayar Langsung (RierCoins / Duitku) atau Masuk Keranjang
    console.log("\n💳 Pilih Aksi / Metode Pembayaran:");
    console.log("   [1] Beli Langsung & Bayar pakai Saldo RierCoins (Fee Rp 0)");
    console.log("   [2] Beli Langsung & Bayar pakai Duitku (QRIS / VA / E-Wallet)");
    console.log("   [3] Buat Order Unpaid Saja (bayar nanti)");
    console.log("   [4] Masukkan ke Keranjang (Cart)");
    const actPick = (await ask(rl, "Pilih (1-4, default 1): ")) || "1";

    if (actPick === "4") {
      let orderInputs = {};
      if (type !== "private-server") {
        const chk = await bot.checkRobloxUsername(robloxUsername);
        if (!chk.valid) {
          console.log(`❌ Username Roblox '${robloxUsername}' tidak ditemukan.`);
          continue;
        }
        orderInputs = {
          robloxUsername: chk.user.username,
          robloxUserId: chk.user.id,
          robloxDisplayName: chk.user.displayName,
        };
        if (gamePassId) orderInputs.gamePassId = gamePassId;
      }
      const cartRes = await bot.addToCart({
        pagePath: type === "private-server" ? `/private-servers/${placeId}` : slug ? `/products/${slug}` : `/topup/${type === "robux-5d" ? "robux-5-hari" : "robux-transfer"}`,
        productItemId: chosenItem.id,
        quantity,
        orderInputs,
      });
      console.log(`✅ Berhasil masuk keranjang!`, JSON.stringify(cartRes));
      continue;
    }

    const payMethod = actPick === "2" ? "duitku" : actPick === "3" ? "unpaid" : "balance";
    let paymentMethodId = null;

    if (payMethod === "duitku") {
      const coinsData = await bot.getCoinsPageData();
      console.log("\n🏦 Pilih Metode Pembayaran Duitku:");
      coinsData.paymentMethods.forEach((pm) => {
        const feeStr = pm.feeType === "percentage" ? `${pm.fee}%` : fmtRp(pm.fee);
        console.log(`   [${String(pm.id).padStart(2)}] ${pm.name.padEnd(32)} (${pm.group}) | Fee: ${feeStr} | Min: ${fmtRp(pm.minimumAmount)}`);
      });
      paymentMethodId = Number(await ask(rl, "Masukkan ID metode pembayaran: "));
    }

    const promoCode = (await ask(rl, "Kode Promo (Enter jika tidak ada): ")) || undefined;

    // Preview Dry-Run dulu
    console.log("\n🔄 Memvalidasi produk, username Roblox & saldo...");
    let dry;
    try {
      dry = await bot.buyProduct({
        type,
        slug,
        placeId,
        itemId: chosenItem.id,
        quantity,
        robloxUsername,
        robloxPassword,
        gamePassId,
        payMethod,
        paymentMethodId,
        promoCode,
        dryRun: true,
      });
    } catch (err) {
      console.log(`❌ Validasi gagal: ${err.message}`);
      continue;
    }

    const pv = dry.preview;
    console.log("\n📋 KONFIRMASI DETAIL ORDER:");
    console.log(`   Produk       : ${pv.product}`);
    console.log(`   Item         : [#${pv.itemId}] ${pv.itemName} x${pv.quantity}`);
    if (pv.roblox) console.log(`   Roblox       : ${pv.roblox.username} (Display: ${pv.roblox.displayName}, ID: ${pv.roblox.id})`);
    if (pv.gamePassId) console.log(`   Game Pass ID : ${pv.gamePassId}`);
    console.log(`   Total Harga  : ${fmtRp(pv.expectedTotal)}`);
    console.log(`   Saldo RC     : ${pv.saldoAwal !== null ? fmtNum(pv.saldoAwal) + " RC" : "-"} ${pv.saldoCukup ? "✅" : "❌ TIDAK CUKUP"}`);
    console.log(`   Metode Bayar : ${pv.payMethod}${pv.paymentMethodId ? ` (PM #${pv.paymentMethodId})` : ""}`);
    if (pv.promoCode) console.log(`   Kode Promo   : ${pv.promoCode}`);

    if (!pv.saldoCukup) {
      console.log("\n❌ Saldo RierCoins tidak cukup untuk transaksi ini.");
      continue;
    }

    const ok = (await ask(rl, "\n✅ Lanjut EKSEKUSI order sekarang? (y/n): ")).toLowerCase();
    if (ok !== "y" && ok !== "yes") {
      console.log("⏸️  Dibatalkan.");
      continue;
    }

    console.log("⚡ Membuat order & memproses pembayaran...");
    const res = await bot.buyProduct({
      type,
      slug,
      placeId,
      itemId: chosenItem.id,
      quantity,
      robloxUsername,
      robloxPassword,
      gamePassId,
      payMethod,
      paymentMethodId,
      promoCode,
      dryRun: false,
    });

    console.log("\n🎉 ORDER BERHASIL DIBUAT!");
    console.log(`   Order ID     : #${res.order.publicId}`);
    console.log(`   Status Bayar : ${res.order.paymentStatus}`);
    console.log(`   Link Order   : ${res.order.orderUrl}`);
    if (res.order.paymentUrl) console.log(`   Link Bayar   : ${res.order.paymentUrl}`);
    console.log(`   💾 Disimpan ke transactions.json`);
    return;
  }
}

// ─── Interactive Main Menu (mirip idv.js!) ───────────────────────────────────
async function runInteractive(bot) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      let userLabel = bot.session?.user ? `${bot.session.user.name} (${bot.session.user.email})` : "Belum Login";
      let saldoStr = "-";
      let stockStr = "-";

      try {
        const stock = await bot.getStock();
        stockStr = formatStockOneLine(stock);
      } catch {}

      if (bot.apiKey || bot.jar.size() > 0) {
        try {
          const bal = await bot.getBalance();
          if (bal.riercoins !== null && bal.riercoins !== undefined) {
            saldoStr = `${fmtNum(bal.riercoins)} RC (${fmtRp(bal.riercoins)})`;
          }
          if (!bot.session?.user && bot.jar.size() > 0) {
            const s = await bot.getSession();
            if (s?.user) {
              bot.saveSession({ user: s.user, sessionExpiresAt: s.session?.expiresAt });
              userLabel = `${s.user.name} (${s.user.email})`;
            }
          }
        } catch (err) {
          saldoStr = `⚠️ ${err.message.slice(0, 45)}`;
        }
      }

      console.log("\n═══════════════════════════════════════════════════════════════════");
      console.log(`  ⚡ RIERBUX.COM CLI | User: ${userLabel}`);
      console.log(`  💰 Saldo RierCoins : ${saldoStr}${bot.apiKey ? " [API v1 ✓]" : ""}`);
      console.log(`  📊 Stok Handler    : ${stockStr}`);
      console.log("═══════════════════════════════════════════════════════════════════");
      console.log("  1. 🛒 Beli / Checkout Produk (Game Pass, Item, Robux, Private Server)");
      console.log("  2. 🛍️  Kelola Keranjang (Cart) & Checkout Multi-Item");
      console.log("  3. 🔍 Cek Username Roblox & Cari Game Private Server");
      console.log("  4. 📊 Cek Stok Real-Time & Cari Katalog Produk");
      console.log("  5. 📜 Riwayat Pesanan & Cek Detail Order (RB-...)");
      console.log("  6. 💰 Cek Saldo, Mutasi & Top Up RierCoins");
      console.log("  7. 🔄 Sync Katalog ke products.json");
      console.log("  8. 🔑 Login / Kelola Session & Official API Key (rb_...)");
      console.log("  9. 💾 Lihat Transaksi Lokal Tersimpan (transactions.json)");
      console.log("  0. 🚪 Keluar");

      const choice = await ask(rl, "\nPilih menu (0-9): ");

      try {
        switch (choice) {
          case "1":
            await interactiveCheckoutFlow(bot, rl);
            break;

          case "2": {
            await bot.ensureAuth();
            const cart = await bot.getCart();
            console.log(`\n🛍️  Isi Keranjang (${cart.count} item):`);
            if (!cart.items.length) {
              console.log("   (Keranjang kosong)");
              break;
            }
            let total = 0;
            cart.items.forEach((it, i) => {
              const id = it.cartItemId ?? it.id;
              const sub = Number(it.totalPrice ?? (it.unitPrice || 0) * (it.quantity || 1));
              total += sub;
              console.log(`   ${i + 1}. [cartItemId=${id}] ${it.itemName || it.name || it.productItemId} x${it.quantity || 1} — ${fmtRp(sub)}`);
            });
            console.log(`   Total: ${fmtRp(total)}`);
            console.log("\n   [1] Checkout Semua & Bayar RierCoins");
            console.log("   [2] Hapus 1 Item");
            console.log("   [3] Kosongkan Semua Keranjang");
            console.log("   [0] Kembali");
            const cAct = await ask(rl, "Pilih aksi: ");
            if (cAct === "1") {
              const ok = (await ask(rl, `Checkout semua (${fmtRp(total)}) & bayar pakai RierCoins? (y/n): `)).toLowerCase();
              if (ok === "y") {
                const ids = cart.items.map((it) => it.cartItemId ?? it.id);
                const out = await bot.checkoutCart({ selectedItems: ids, expectedTotal: total });
                console.log(`📦 Order dibuat: #${out.publicId}`);
                if (out.publicId) {
                  await bot.payWithBalance(out.publicId);
                  console.log(`✅ Berhasil dibayar pakai RierCoins! Link: ${bot.baseUrl}/orders/${out.publicId}`);
                  saveTransactionLog({ publicId: out.publicId, type: "cart", total, paymentStatus: "paid" });
                }
              }
            } else if (cAct === "2") {
              const delId = await ask(rl, "Masukkan cartItemId yang mau dihapus: ");
              if (delId) {
                await bot.removeFromCart(Number(delId));
                console.log("✅ Item dihapus dari keranjang.");
              }
            } else if (cAct === "3") {
              const ids = cart.items.map((it) => it.cartItemId ?? it.id);
              await bot.removeMultipleFromCart(ids);
              console.log("✅ Keranjang dikosongkan.");
            }
            break;
          }

          case "3": {
            console.log("\n   [1] Cek Username Roblox");
            console.log("   [2] Cari Game Roblox (Private Server)");
            const sub = (await ask(rl, "Pilih (1/2, default 1): ")) || "1";
            if (sub === "2") {
              const q = await ask(rl, "Nama game Roblox: ");
              if (q) {
                const games = await bot.searchPrivateServerGames(q);
                games.slice(0, 15).forEach((g, i) => {
                  console.log(`  ${String(i + 1).padStart(2)}. ${g.name.padEnd(36)} | PlaceID: ${g.rootPlaceId} | Players: ${fmtNum(g.playerCount)}`);
                });
              }
            } else {
              const u = await ask(rl, "Username Roblox: ");
              if (u) {
                const r = await bot.checkRobloxUsername(u);
                if (r.valid && r.user) {
                  console.log(`✅ VALID | Username: ${r.user.username} | Display: ${r.user.displayName} | UserID: ${r.user.id}`);
                } else {
                  console.log(`❌ Username '${u}' tidak ditemukan.`);
                }
              }
            }
            break;
          }

          case "4": {
            const st = await bot.getStock();
            printStockTable(st);
            const kw = await ask(rl, "\nCari produk (kosongkan untuk kembali): ");
            if (kw) {
              const prods = await bot.getStoreProductsList();
              const hits = prods.filter((p) => p.name.toLowerCase().includes(kw.toLowerCase()) || p.slug.includes(kw.toLowerCase()));
              console.log(`\nDitemukan ${hits.length} produk:`);
              hits.slice(0, 30).forEach((p, i) => console.log(`  ${String(i + 1).padStart(2)}. ${p.name.padEnd(32)} (${p.slug})`));
            }
            break;
          }

          case "5": {
            console.log("\n   [1] Lihat Daftar Pesanan Terakhir");
            console.log("   [2] Cek Detail 1 Pesanan (RB-...)");
            const sub = (await ask(rl, "Pilih (1/2, default 1): ")) || "1";
            if (sub === "2") {
              const pid = await ask(rl, "Masukkan Order ID (contoh RB-R4ZEBZTUY0IB6): ");
              if (pid) {
                const det = await bot.getOrderDetail(pid);
                printOrderDetail(det.order);
              }
            } else {
              const lim = parseInt(await ask(rl, "Tampilkan berapa pesanan? (default 10): "), 10) || 10;
              const res = await bot.getOrders({ limit: lim });
              printOrdersList(res.orders, res.pagination?.totalItems);
            }
            break;
          }

          case "6": {
            await bot.ensureAuth();
            const coins = await bot.getCoinsPageData();
            console.log(`\n💰 Saldo RierCoins: ${fmtNum(coins.riercoins)} RC (${fmtRp(coins.riercoins)})`);
            console.log("   [1] Lihat Mutasi RierCoins");
            console.log("   [2] Top Up RierCoins (Duitku QRIS/VA)");
            console.log("   [0] Kembali");
            const sub = await ask(rl, "Pilih (0-2): ");
            if (sub === "1") {
              const tx = await bot.getCoinTransactions({ limit: 15 });
              console.log(`\n📜 Mutasi RierCoins (${tx.transactions.length}):`);
              for (const t of tx.transactions) {
                const sign = t.amount >= 0 ? "+" : "";
                console.log(`  [${fmtWIB(t.createdAt)}] ${t.type.padEnd(12)} ${sign}${fmtNum(t.amount)} RC | ${t.description}`);
              }
            } else if (sub === "2") {
              coins.paymentMethods.forEach((pm) => {
                const feeStr = pm.feeType === "percentage" ? `${pm.fee}%` : fmtRp(pm.fee);
                console.log(`  [${String(pm.id).padStart(2)}] ${pm.name.padEnd(32)} (${pm.group}) | Fee: ${feeStr}`);
              });
              const amt = await ask(rl, "\nNominal Top Up (contoh 50000): ");
              const pmId = await ask(rl, "ID Metode Pembayaran: ");
              if (amt && pmId) {
                const ok = (await ask(rl, `Buat invoice topup ${fmtRp(amt)} via PM #${pmId}? (y/n): `)).toLowerCase();
                if (ok === "y") {
                  const top = await bot.topupCoins({ amount: amt, paymentMethodId: pmId });
                  console.log(`✅ Invoice Top Up berhasil dibuat!\n   Link Bayar Duitku: ${top.paymentUrl}`);
                }
              }
            }
            break;
          }

          case "7": {
            const allAns = (await ask(rl, "Sync semua detail item jika tanpa API Key? (y/n, default n): ")).toLowerCase();
            console.log("🔄 Menyinkronkan katalog ke products.json...");
            const cat = await syncCatalog(bot, { fetchAllDetails: allAns === "y" });
            console.log(`✅ Selesai! ${cat.total_products} produk & ${cat.total_items} item disimpan ke products.json (sumber: ${cat.source}).`);
            break;
          }

          case "8": {
            console.log("\n   [1] Login / Ganti Akun (Email+Password atau Paste Cookie)");
            console.log("   [2] Buat Official API Key baru (rb_...) otomatis & simpan");
            console.log("   [3] Refresh Next-Action Hash dari live JS");
            console.log("   [4] Logout & Hapus .session");
            const sub = await ask(rl, "Pilih (1-4): ");
            if (sub === "1") {
              await promptLogin(bot, { existingRl: rl });
            } else if (sub === "2") {
              const name = (await ask(rl, "Nama API Key (Enter = RierBux CLI): ")) || "RierBux CLI";
              const created = await bot.createApiKey(name);
              console.log("✅ Official API Key dibuat & disimpan ke .session!");
              console.log(JSON.stringify(created, null, 2));
            } else if (sub === "3") {
              console.log("🔄 Scanning JS chunks live rierbux.com...");
              const ref = await bot.refreshActionIds();
              console.log(`✅ Selesai! Scanned ${ref.scannedChunks} chunks, ditemukan ${ref.foundCount} Server Actions.`);
            } else if (sub === "4") {
              await bot.logout();
              console.log("✅ Logout berhasil & .session dihapus.");
            }
            break;
          }

          case "9": {
            if (!fs.existsSync(TRANSACTIONS_PATH)) {
              console.log("\nBelum ada transaksi lokal di transactions.json.");
            } else {
              const logs = JSON.parse(fs.readFileSync(TRANSACTIONS_PATH, "utf-8"));
              console.log(`\n💾 Transaksi Lokal Tersimpan (${logs.length}):\n`);
              logs.slice(0, 15).forEach((t, i) => {
                console.log(
                  `  ${i + 1}. [${t.saved_wib || t.saved_at}] #${t.publicId || "-"} | ${t.product || t.type} — ${t.itemName || "-"} x${t.quantity || 1} (${fmtRp(t.paidTotal ?? t.expectedTotal ?? t.total)}) [${t.paymentStatus}]`
                );
                if (t.roblox?.username) console.log(`     Roblox: @${t.roblox.username} | ${t.orderUrl || ""}`);
                if (t.paymentUrl) console.log(`     Pay URL: ${t.paymentUrl}`);
              });
            }
            break;
          }

          case "0":
          case "q":
          case "exit":
            console.log("👋 Keluar.");
            return;

          default:
            console.log("❌ Pilihan tidak dikenal.");
        }
      } catch (err) {
        console.log(`\n❌ Error: ${err.message}`);
      }
    }
  } finally {
    rl.close();
  }
}

// ─── CLI Command Router ──────────────────────────────────────────────────────
async function runCli() {
  const bot = new RierBuxBot();
  const [cmd, ...rest] = process.argv.slice(2);
  const { flags, positional } = parseFlags(rest);

  try {
    if (!cmd) {
      await runInteractive(bot);
      return;
    }

    switch (cmd) {
      case "login":
        await promptLogin(bot, { flags });
        break;

      case "logout": {
        const out = await bot.logout();
        console.log(`✅ Logout selesai (HTTP ${out.status ?? "-"}) & .session dihapus.`);
        break;
      }

      case "session":
      case "whoami": {
        const sess = await bot.getSession();
        if (!sess) {
          console.log("⚠️  Belum login atau sesi sudah expired. Jalankan: node rierbux.js login");
        } else {
          console.log(`✅ Logged in as: ${sess.user.name} (${sess.user.email}) | ID: ${sess.user.id}`);
          console.log(`   Session Expires: ${fmtWIB(sess.session.expiresAt)}`);
          console.log(`   Official API v1: ${bot.apiKey ? "AKTIF (" + bot.apiKey.slice(0, 10) + "...)" : "Belum diset"}`);
        }
        break;
      }

      case "balance":
      case "saldo":
      case "coins": {
        const bal = await bot.getBalance();
        console.log("═══════════════════════════════════════════════════════════");
        console.log(`  💰 Saldo RierCoins : ${fmtNum(bal.riercoins)} RC (${fmtRp(bal.riercoins)})`);
        console.log(`  📡 Sumber Data     : ${bal.source}`);
        console.log("═══════════════════════════════════════════════════════════");
        if (flags.pm || flags.methods) {
          const coins = bal.paymentMethods ? bal : await bot.getCoinsPageData();
          console.log("\n🏦 Metode Pembayaran Duitku:");
          for (const pm of coins.paymentMethods || []) {
            const feeStr = pm.feeType === "percentage" ? `${pm.fee}%` : fmtRp(pm.fee);
            console.log(`  [${String(pm.id).padStart(2)}] ${pm.name.padEnd(32)} | ${pm.group.padEnd(16)} | Fee: ${feeStr.padEnd(9)} | Min: ${fmtRp(pm.minimumAmount)}`);
          }
        }
        if (flags.tx) {
          const lim = typeof flags.tx === "string" ? parseInt(flags.tx, 10) || 15 : 15;
          const tx = await bot.getCoinTransactions({ limit: lim });
          console.log(`\n📜 Mutasi RierCoins (${tx.transactions.length}):`);
          for (const t of tx.transactions) {
            const sign = t.amount >= 0 ? "+" : "";
            console.log(`  [${fmtWIB(t.createdAt)}] ${String(t.type).padEnd(12)} ${sign}${fmtNum(t.amount)} RC | ${t.description}`);
          }
        }
        break;
      }

      case "stock":
      case "stok": {
        const st = await bot.getStock();
        if (flags.json) {
          console.log(JSON.stringify(st, null, 2));
        } else {
          printStockTable(st);
        }
        break;
      }

      case "hours":
      case "store-hours":
      case "jam-buka": {
        const h = await bot.getStoreHours({ force: Boolean(flags.fresh) });
        if (flags.json) {
          console.log(JSON.stringify(h, null, 2));
        } else {
          console.log("═══════════════════════════════════════════════════════════");
          console.log("  🕒 JAM BUKA & STATUS OPERASIONAL RIERBUX.COM");
          console.log("═══════════════════════════════════════════════════════════");
          console.log(`  Status Toko   : ${h.storeOpen === false ? "🔴 TUTUP" : h.storeOpen === true ? "🟢 BUKA" : "⚪ Tidak diketahui"}`);
          console.log(`  Status Admin  : ${h.admin.online === true ? "🟢 Online" : h.admin.online === false ? `🟡 ${h.admin.shortLabel}` : "⚪ -"}`);
          console.log(`  Jadwal Harian : ${h.schedule?.label || "-"}`);
          if (h.admin.opensAtWib) {
            console.log(`  Admin Aktif   : ${h.admin.opensAtWib}`);
          }
          if (h.notice?.message) {
            console.log(`  Pengumuman    : ${h.notice.message}${h.notice.link ? ` (${h.notice.link})` : ""}`);
          }
          if (h.blockedHandlers.length) {
            console.log("  Layanan Dijeda:");
            for (const bh of h.blockedHandlers) {
              console.log(`    • ${bh.label.padEnd(16)} : ${bh.blockLabel}${bh.purchaseBlock?.reason ? ` [${bh.purchaseBlock.reason}]` : ""}`);
            }
          } else {
            console.log("  Layanan Dijeda: Tidak ada (semua handler aktif sesuai stok)");
          }
          console.log(`  Dicek pada    : ${h.fetchedAtWib}`);
          console.log("═══════════════════════════════════════════════════════════");
        }
        break;
      }

      case "list":
      case "products": {
        if (bot.apiKey && (flags.method || flags.v1)) {
          const data = await bot.getV1Products({
            page: parseInt(flags.page || "1", 10),
            limit: parseInt(flags.limit || "50", 10),
            deliveryMethod: flags.method,
            search: flags.search || positional[0],
            available: flags.available,
          });
          console.log(`📦 Katalog API v1 (Page ${data.pagination.page}/${data.pagination.totalPages}, total ${data.pagination.totalItems} item):\n`);
          for (const it of data.products) {
            const av = it.available ? "✅" : "❌";
            console.log(`  ${av} [#${String(it.id).padEnd(5)}] ${(it.product?.name || "-").padEnd(20)} | ${it.name.padEnd(28)} | ${fmtRp(it.price).padStart(12)} | ${it.deliveryMethod}`);
          }
          break;
        }

        const [stock, prods] = await Promise.all([
          bot.getStock().catch(() => null),
          bot.getStoreProductsList(),
        ]);
        const kw = String(flags.search || positional[0] || "").toLowerCase();
        const filtered = kw
          ? prods.filter((p) => p.name.toLowerCase().includes(kw) || p.slug.toLowerCase().includes(kw))
          : prods;

        console.log("═══════════════════════════════════════════════════════════════════");
        console.log(`  📦 DAFTAR PRODUK RIERBUX (${filtered.length}${kw ? ` cocok '${kw}'` : ""} dari ${prods.length} produk)`);
        if (stock) console.log(`  📊 Stok: ${formatStockOneLine(stock)}`);
        console.log("═══════════════════════════════════════════════════════════════════\n");
        console.log("  Top Up Robux Langsung:");
        console.log("    • robux-5-hari     | Top Up Robux 5 Hari (Game Pass)");
        console.log("    • robux-transfer   | Top Up Robux Transfer (Tanpa Password)");
        console.log("    • robux-instan     | Top Up Robux Instan (Login)");
        console.log("    • private-servers  | Private Server (cari: node rierbux.js games <q>)\n");
        const limitShow = parseInt(flags.limit || "50", 10);
        filtered.slice(0, limitShow).forEach((p, i) => {
          console.log(`  ${String(i + 1).padStart(3)}. ${p.slug.padEnd(32)} | ${p.name}`);
        });
        if (filtered.length > limitShow) {
          console.log(`\n  ... dan ${filtered.length - limitShow} produk lainnya (pakai --limit 200 atau --search <kata>)`);
        }
        console.log("\n💡 Lihat item & harga: node rierbux.js items <slug>");
        break;
      }

      case "items": {
        const slug = positional[0];
        if (!slug) throw new Error("Masukkan slug produk. Contoh: node rierbux.js items fish-it  atau  node rierbux.js items robux-5-hari");
        const detail = await bot.getProductDetail(slug);
        if (flags.json) {
          console.log(JSON.stringify(detail, null, 2));
          break;
        }
        console.log(`\n📦 ${detail.name} (${detail.slug}) — ${detail.allItems.length} item [sumber: ${detail.source}]\n`);
        for (const v of detail.variations) {
          console.log(`  ── ${v.name} (${v.items.length}) ──`);
          for (const it of v.items) {
            const av = it.available === false ? "❌" : "✅";
            const rbx = it.robuxPrice ? ` (${fmtNum(it.robuxPrice)} R$)` : "";
            const st = it.stock !== null && it.stock !== undefined ? ` | stok:${it.stock}` : "";
            const qtyRule = it.minQuantity > 1 || it.maxQuantity ? ` | qty:${it.minQuantity || 1}..${it.maxQuantity || "∞"}` : "";
            console.log(`    ${av} ID:${String(it.id).padEnd(6)} | ${it.name.padEnd(34)} | ${fmtRp(it.price ?? it.unitPrice).padStart(12)}${rbx}${st}${qtyRule}`);
          }
          console.log("");
        }
        console.log(`💡 Order dry-run: node rierbux.js buy --slug ${detail.slug} --item <ID> --roblox <username>`);
        break;
      }

      case "dashboard":
      case "ui":
      case "web": {
        const { createDashboardServer } = require("./dashboard.js");
        const port = parseInt(flags.port || process.env.HEALTH_PORT || process.env.PORT || "3030", 10) || 3030;
        const host = flags.host || process.env.DASHBOARD_HOST || "127.0.0.1";
        const secret = (flags.secret || process.env.DASHBOARD_SECRET || "").trim();
        const dash = createDashboardServer(bot, { port, host, secret });
        const info = await dash.start();
        console.log(`\n🌐 Buka Web Console RierBux di browser: ${info.url}`);
        console.log(`🔗 Direct Webhook Endpoint            : POST ${info.url}/webhook/order`);
        console.log(`⏹️  Tekan Ctrl+C untuk menghentikan server.\n`);
        break;
      }

      case "worker": {
        const { createDashboardServer } = require("./dashboard.js");
        const { runWorker } = require("./webhook.js");
        await runWorker(bot, { createDashboardServer, syncCatalog, fmtWIB });
        break;
      }

      case "ping-sheet": {
        const { callSheetBridge } = require("./webhook.js");
        const ping = await callSheetBridge("ping");
        const meta = await callSheetBridge("meta").catch(() => null);
        console.log("✅ Google Sheet Bridge OK:", JSON.stringify(ping));
        if (meta) console.log("📊 Meta (Saldo, Stok & Katalog):", JSON.stringify(meta));
        break;
      }

      case "test-sheet": {
        const { callSheetBridge } = require("./webhook.js");
        console.log("🔄 Mengirim 1 baris TEST ke Google Sheet...");
        const res = await callSheetBridge("result", {
          ref: "",
          status: "SUCCESS",
          t_id: "RB-TEST0001",
          trx_id: "RB-TEST0001",
          product: "TEST KONEKSI RIERBUX",
          item: "Dummy Test Item x1",
          player_id: "test_roblox_user",
          amount: "0",
          ending_balance: "0",
          order_url: "https://rierbux.com/orders/RB-TEST0001",
        });
        console.log("✅ Test Sheet OK:", JSON.stringify(res));
        break;
      }

      case "sync": {
        console.log("🔄 Menyinkronkan SEMUA katalog RierBux ke products.json...");
        const cat = await syncCatalog(bot, { fetchAllDetails: true });
        console.log(`✅ Katalog disimpan ke products.json!`);
        console.log(`   Produk : ${cat.total_products}`);
        console.log(`   Item   : ${cat.total_items} (sumber: ${cat.source})`);
        if (cat.riercoins !== null) console.log(`   Saldo  : ${fmtNum(cat.riercoins)} RC`);
        if (process.env.GSHEET_WEBHOOK_URL && process.env.GSHEET_SECRET && cat.total_items > 0) {
          const { uploadCatalogToSheet } = require("./webhook.js");
          const rows = await uploadCatalogToSheet(cat);
          console.log(`📊 Katalog diunggah ke Google Sheet tab "Katalog" (${rows} item)`);
        }
        if (!bot.apiKey && !flags.all) {
          console.log("💡 Tip: Buat API key (`node rierbux.js apikey create`) atau tambah `--all` agar semua item dari 162+ game ikut tersimpan.");
        }
        break;
      }

      case "roblox": {
        const username = positional[0] || flags.user || flags.username;
        if (!username) throw new Error("Masukkan username Roblox. Contoh: node rierbux.js roblox a1dam_9999");
        const r = await bot.checkRobloxUsername(username, Boolean(flags.plus));
        if (flags.json) {
          console.log(JSON.stringify(r, null, 2));
        } else if (r.valid && r.user) {
          console.log(`✅ VALID Roblox Account`);
          console.log(`   Username    : ${r.user.username}`);
          console.log(`   DisplayName : ${r.user.displayName}`);
          console.log(`   User ID     : ${r.user.id}`);
          console.log(`   Roblox+     : ${r.isRobloxPlus ? "Ya" : "Tidak"}`);
        } else {
          console.log(`❌ Username Roblox '${username}' tidak ditemukan.`);
        }
        break;
      }

      case "games": {
        const q = positional.join(" ") || flags.q;
        if (!q) throw new Error("Masukkan nama game. Contoh: node rierbux.js games fish it");
        const games = await bot.searchPrivateServerGames(q);
        if (flags.json) {
          console.log(JSON.stringify(games, null, 2));
        } else {
          console.log(`\n🎮 Hasil Pencarian Game Private Server ('${q}' — ${games.length} game):\n`);
          games.forEach((g, i) => {
            console.log(`  ${String(i + 1).padStart(2)}. ${g.name.padEnd(36)} | PlaceID: ${String(g.rootPlaceId).padEnd(16)} | Playing: ${fmtNum(g.playerCount)}`);
          });
          console.log("\n💡 Cek harga Private Server: node rierbux.js ps <PlaceID>");
        }
        break;
      }

      case "ps":
      case "private-server": {
        const placeId = positional[0] || flags.place;
        if (!placeId) throw new Error("Masukkan rootPlaceId. Contoh: node rierbux.js ps 121864768012064");
        const ps = await bot.getPrivateServerDetail(placeId);
        console.log(`\n🔒 Private Server PlaceID ${ps.rootPlaceId}:`);
        for (const it of ps.items) {
          console.log(`   • ID:${it.id} | ${it.name} | ${fmtRp(it.unitPrice)}`);
        }
        console.log(`\n💡 Order: node rierbux.js buy --type private-server --place ${ps.rootPlaceId}`);
        break;
      }

      case "buy":
      case "order-now": {
        const isConfirm = Boolean(flags.confirm);
        const type = flags.type || (flags.place ? "private-server" : "product");
        const payMethod = flags.pay || "balance";

        console.log(`🛒 Checkout (${isConfirm ? "LIVE - EKSEKUSI ORDER" : "DRY-RUN"}) → ${flags.slug || type} / item=${flags.item || "auto"}`);
        const res = await bot.buyProduct({
          type,
          slug: flags.slug || flags.product,
          placeId: flags.place,
          itemId: flags.item ? Number(flags.item) : undefined,
          quantity: flags.qty ? Number(flags.qty) : 1,
          robloxUsername: flags.roblox || flags.user,
          robloxPassword: flags["roblox-pass"],
          gamePassId: flags.gamepass ? Number(flags.gamepass) : undefined,
          payMethod,
          paymentMethodId: flags.pm ? Number(flags.pm) : undefined,
          promoCode: flags.promo,
          dryRun: !isConfirm,
        });

        if (res.dryRun) {
          const pv = res.preview;
          console.log("\n📋 Detail Preview (DRY-RUN):");
          console.log(`   Produk       : ${pv.product}`);
          console.log(`   Item         : [#${pv.itemId}] ${pv.itemName} x${pv.quantity}`);
          if (pv.roblox) console.log(`   Roblox       : ${pv.roblox.username} (${pv.roblox.displayName}, ID: ${pv.roblox.id})`);
          if (pv.gamePassId) console.log(`   Game Pass ID : ${pv.gamePassId}`);
          console.log(`   Total Harga  : ${fmtRp(pv.expectedTotal)}`);
          console.log(`   Saldo RC     : ${pv.saldoAwal !== null ? fmtNum(pv.saldoAwal) + " RC" : "-"} ${pv.saldoCukup ? "✅" : "❌ TIDAK CUKUP"}`);
          console.log(`   Metode Bayar : ${pv.payMethod}${pv.paymentMethodId ? ` (PM #${pv.paymentMethodId})` : ""}`);
          console.log("\n⏸️  DRY-RUN selesai (order BELUM dibuat & saldo BELUM dipotong). Tambah --confirm untuk eksekusi.");
        } else {
          console.log("\n🎉 ORDER BERHASIL!");
          console.log(`   Order ID     : #${res.order.publicId}`);
          console.log(`   Status Bayar : ${res.order.paymentStatus}`);
          console.log(`   Total        : ${fmtRp(res.order.expectedTotal)}`);
          console.log(`   Link Order   : ${res.order.orderUrl}`);
          if (res.order.paymentUrl) console.log(`   Link Duitku  : ${res.order.paymentUrl}`);
          console.log(`   💾 Tersimpan di transactions.json`);
        }
        break;
      }

      case "cart": {
        const sub = positional[0] || "list";
        if (sub === "list") {
          const cart = await bot.getCart();
          console.log(`\n🛍️  Keranjang (${cart.count} item):`);
          cart.items.forEach((it, i) => {
            console.log(`  ${i + 1}. [cartItemId=${it.cartItemId ?? it.id}] productItemId=${it.productItemId} | ${it.itemName || it.name || "-"} x${it.quantity || 1} | ${fmtRp(it.totalPrice ?? it.unitPrice)}`);
          });
        } else if (sub === "add") {
          const slug = flags.slug || "fish-it";
          const itemId = Number(flags.item);
          const qty = Number(flags.qty || 1);
          if (!itemId) throw new Error("Wajib isi --item <productItemId>");
          let orderInputs = {};
          if (flags.roblox) {
            const chk = await bot.checkRobloxUsername(flags.roblox);
            if (!chk.valid) throw new Error(`Username Roblox '${flags.roblox}' tidak valid.`);
            orderInputs = {
              robloxUsername: chk.user.username,
              robloxUserId: chk.user.id,
              robloxDisplayName: chk.user.displayName,
            };
          }
          if (flags.gamepass) orderInputs.gamePassId = Number(flags.gamepass);
          const out = await bot.addToCart({
            pagePath: flags.place ? `/private-servers/${flags.place}` : `/products/${slug}`,
            productItemId: itemId,
            quantity: qty,
            orderInputs,
          });
          console.log("✅ Ditambahkan ke keranjang:", JSON.stringify(out));
        } else if (sub === "remove") {
          const id = Number(positional[1] || flags.id);
          if (!id) throw new Error("Pakai: node rierbux.js cart remove <cartItemId>");
          await bot.removeFromCart(id);
          console.log(`✅ Item #${id} dihapus dari keranjang.`);
        } else if (sub === "clear") {
          const cart = await bot.getCart();
          if (!cart.items.length) {
            console.log("Keranjang sudah kosong.");
          } else {
            await bot.removeMultipleFromCart(cart.items.map((it) => it.cartItemId ?? it.id));
            console.log(`✅ ${cart.items.length} item dihapus dari keranjang.`);
          }
        } else if (sub === "checkout") {
          const cart = await bot.getCart();
          if (!cart.items.length) throw new Error("Keranjang kosong.");
          const ids = cart.items.map((it) => it.cartItemId ?? it.id);
          const total = cart.items.reduce((s, it) => s + Number(it.totalPrice ?? (it.unitPrice || 0) * (it.quantity || 1)), 0);
          if (!flags.confirm) {
            console.log(`⏸️  DRY-RUN Checkout Cart: ${ids.length} item, Total ${fmtRp(total)}. Tambah --confirm untuk eksekusi.`);
            break;
          }
          const out = await bot.checkoutCart({ selectedItems: ids, expectedTotal: total });
          console.log(`📦 Order dibuat: #${out.publicId}`);
          const pay = flags.pay || "balance";
          if (out.publicId && pay === "balance") {
            await bot.payWithBalance(out.publicId, flags.promo);
            console.log(`✅ Dibayar pakai RierCoins! ${bot.baseUrl}/orders/${out.publicId}`);
          } else if (out.publicId && pay === "duitku") {
            const p = await bot.createDuitkuPayment(out.publicId, flags.pm, flags.promo);
            console.log(`💳 Link Bayar Duitku: ${p.paymentUrl}`);
          }
        }
        break;
      }

      case "topup": {
        const amount = flags.amount || positional[0];
        const pm = flags.pm || positional[1];
        if (!amount || !pm) {
          throw new Error("Pakai: node rierbux.js topup --amount 50000 --pm 18 [--confirm] (cek ID metode: node rierbux.js balance --pm)");
        }
        if (!flags.confirm) {
          console.log(`⏸️  DRY-RUN Top Up RierCoins ${fmtRp(amount)} via Payment Method #${pm}. Tambah --confirm untuk buat link Duitku.`);
          break;
        }
        const out = await bot.topupCoins({ amount, paymentMethodId: pm });
        console.log(`✅ Invoice Top Up RierCoins dibuat!`);
        console.log(`   Nominal    : ${fmtRp(out.amount)}`);
        console.log(`   Link Bayar : ${out.paymentUrl}`);
        break;
      }

      case "orders":
      case "history": {
        const limit = parseInt(positional[0] || flags.limit || "15", 10);
        const res = await bot.getOrders({
          limit,
          page: parseInt(flags.page || "1", 10),
          paymentStatus: flags.status,
          itemStatus: flags["item-status"],
          search: flags.search,
        });
        if (flags.json) {
          console.log(JSON.stringify(res, null, 2));
        } else {
          printOrdersList(res.orders, res.pagination?.totalItems);
        }
        break;
      }

      case "order": {
        const pid = positional[0] || flags.id;
        if (!pid) throw new Error("Pakai: node rierbux.js order <RB-...> [--watch|--pay balance|--cancel]");

        if (flags.cancel) {
          const out = await bot.cancelUnpaidOrder(pid);
          console.log(`✅ Order #${pid} dibatalkan:`, JSON.stringify(out));
          break;
        }
        if (flags.retry) {
          const out = await bot.retryFailedItem(pid, Number(flags.retry));
          console.log(`✅ Retry item #${flags.retry}:`, JSON.stringify(out));
          break;
        }
        if (flags.pay) {
          if (flags.pay === "balance") {
            await bot.payWithBalance(pid, flags.promo);
            console.log(`✅ Order #${pid} berhasil dibayar pakai RierCoins!`);
          } else if (flags.pay === "duitku") {
            const p = await bot.createDuitkuPayment(pid, flags.pm, flags.promo);
            console.log(`💳 Link Bayar Duitku: ${p.paymentUrl}`);
          }
          break;
        }

        if (flags.watch) {
          console.log(`👀 Memantau order #${pid} setiap 5 detik (Ctrl+C untuk berhenti)...`);
          while (true) {
            const det = await bot.getOrderDetail(pid);
            const items = det.order?.items || [];
            const statuses = items.map((x) => `${x.item}:${x.status}`).join(", ");
            console.log(`[${fmtWIB()}] #${pid} | pay=${det.order?.paymentStatus || "-"} | ${statuses || "-"}`);
            const done =
              items.length > 0 &&
              items.every((x) => ["delivered", "failed", "canceled", "void"].includes(String(x.status).toLowerCase()));
            if (done) {
              printOrderDetail(det.order);
              break;
            }
            await sleep(5000);
          }
          break;
        }

        const det = await bot.getOrderDetail(pid);
        if (flags.json) {
          console.log(JSON.stringify(det, null, 2));
        } else {
          printOrderDetail(det.order);
        }
        break;
      }

      case "apikey": {
        const sub = positional[0] || "status";
        if (sub === "create") {
          const name = positional[1] || flags.name || "RierBux CLI";
          const out = await bot.createApiKey(name);
          console.log("✅ Official API Key dibuat & otomatis disimpan ke .session!");
          console.log(JSON.stringify(out, null, 2));
        } else if (sub === "set") {
          const key = positional[1];
          if (!key || !key.startsWith("rb_")) throw new Error("Masukkan API key diawali 'rb_'.");
          bot.saveSession({ apiKey: key });
          console.log("✅ API Key disimpan ke .session!");
        } else if (sub === "revoke") {
          const keyId = positional[1];
          if (!keyId) throw new Error("Pakai: node rierbux.js apikey revoke <keyId>");
          await bot.revokeApiKey(keyId);
          console.log(`✅ API Key ${keyId} dicabut.`);
        } else if (sub === "list") {
          const keys = await bot.listApiKeys();
          console.log(JSON.stringify(keys, null, 2));
        } else {
          console.log(`Official API Key: ${bot.apiKey ? bot.apiKey.slice(0, 12) + "..." : "(belum diset)"}`);
          console.log("Pakai: node rierbux.js apikey create [nama] | set <rb_...> | list | revoke <id>");
        }
        break;
      }

      case "refresh-actions": {
        console.log("🔄 Scanning Next.js JS chunks live di rierbux.com...");
        const res = await bot.refreshActionIds();
        console.log(`✅ Scanned ${res.scannedChunks} chunks → ditemukan ${res.foundCount} Server Actions (disimpan ke .action-cache.json).`);
        if (flags.json) console.log(JSON.stringify(res.found, null, 2));
        break;
      }

      case "help":
      case "--help":
      case "-h":
      default:
        console.log(`RIERBUX.COM All-in-One CLI, Web Console & Webhook Worker

Perintah:
  node rierbux.js                                                      Menu interaktif lengkap (mirip IDV)
  node rierbux.js dashboard [--port 3030] [--host 127.0.0.1]           Buka Web Dashboard (Dark UI bergaya IDV)
  node rierbux.js worker                                               Jalankan 24/7 Google Sheet Queue Worker + Web Console + Webhook
  node rierbux.js ping-sheet                                           Test koneksi Google Sheet Bridge v3 & cek Meta
  node rierbux.js test-sheet                                           Kirim 1 baris dummy TEST ke Google Sheet
  node rierbux.js login [--email <e> --password <p> | --cookie]        Login & simpan .session
  node rierbux.js logout                                               Logout resmi & hapus .session
  node rierbux.js whoami                                               Cek status sesi & API key aktif
  node rierbux.js balance [--tx [limit]] [--pm]                        Cek saldo RierCoins, mutasi & metode bayar
  node rierbux.js stock [--json]                                       Cek stok real-time semua handler
  node rierbux.js hours [--json]                                       Cek jam buka, status toko & jadwal admin WIB
  node rierbux.js list [--search <q>] [--limit 50] [--method <m>]      Daftar 162+ produk RierBux
  node rierbux.js items <slug|robux-5-hari|robux-instan|robux-transfer> Daftar variasi, item ID & harga
  node rierbux.js sync [--all]                                         Sync katalog lengkap ke products.json
  node rierbux.js roblox <username>                                    Validasi username & ID Roblox
  node rierbux.js games <query>                                        Cari game Roblox untuk Private Server
  node rierbux.js ps <rootPlaceId>                                     Cek item & harga Private Server
  node rierbux.js buy --slug <slug> --item <id> --roblox <u> [opts]    Checkout (default DRY-RUN, tambah --confirm)
                      [--type product|robux-5d|robux-transfer|robux-instant|private-server]
                      [--qty 1] [--pay balance|duitku|unpaid] [--pm <id>] [--promo <kode>]
                      [--gamepass <id>] [--place <rootPlaceId>] [--roblox-pass <pass>]
  node rierbux.js cart [list|add|remove <id>|clear|checkout --confirm] Kelola keranjang & checkout multi-item
  node rierbux.js topup --amount <nominal> --pm <id> [--confirm]       Top up RierCoins via Duitku
  node rierbux.js orders [limit] [--status paid|unpaid] [--search <q>] Riwayat pesanan
  node rierbux.js order <RB-...> [--watch|--pay balance|--cancel]      Detail, pantau, bayar, atau batalkan order
  node rierbux.js apikey [create [nama]|set <rb_...>|list|revoke <id>] Kelola Official API Key (/api/v1)
  node rierbux.js refresh-actions                                      Auto-update Next-Action hash dari live JS
`);
    }
  } catch (err) {
    console.error("\n❌ Error:", err.message);
    process.exit(1);
  }
}

module.exports = {
  RierBuxBot,
  CookieJar,
  DEFAULT_ACTION_IDS,
  syncCatalog,
  ambilProdukKatalog,
  cleanProductDisplayName,
  detectNeedsJoinServerFromRsc,
  detectCaraKirimFromRsc,
  detectJedaProdukFromRsc,
  bacaCaraKirim,
  parseContactSchedule,
  buildStoreHoursSummary,
  formatPurchaseBlock,
  fmtWibClock,
  fmtRp,
  fmtNum,
  fmtWIB,
};

if (require.main === module) {
  runCli();
}
