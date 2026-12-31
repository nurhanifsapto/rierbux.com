/**
 * RIERBUX.COM Google Sheet Bridge v3 + Direct Webhook + 24/7 Queue Worker
 * (Protokol 100% kompatibel dengan IDV.CO.ID ↔ GerbangAPI)
 */

const https = require("https");
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

/**
 * Batas tunggu satu panggilan ke Apps Script.
 *
 * Dulu 45 detik mati, dan itu berbahaya: Apps Script boleh jalan sampai 6 menit, jadi panggilan
 * yang "timeout" di sini SERING tetap selesai di sisi Google. Untuk action yang menulis (claim /
 * result) artinya efeknya mendarat tapi kita tidak tahu — persis yang menghilangkan order 10 Des
 * 2026. Memperpanjang batasnya membuat panggilan lambat selesai wajar alih-alih ditinggalkan,
 * dan mengurangi tumpukan eksekusi yang justru bikin bridge-nya makin lambat.
 */
const SHEET_TIMEOUT_MS = Math.max(15000, parseInt(process.env.SHEET_TIMEOUT_MS || "120000", 10) || 120000);

function postJsonFollow(urlStr, payload, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const isHttp = u.protocol === "http:";
    const mod = isHttp ? http : https;
    const body = hops === 0 ? JSON.stringify(payload) : null;
    const req = mod.request(
      {
        hostname: u.hostname,
        port: u.port || (isHttp ? 80 : 443),
        path: u.pathname + u.search,
        method: hops === 0 ? "POST" : "GET",
        family: 4,
        timeout: SHEET_TIMEOUT_MS,
        headers: body
          ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) }
          : {},
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
            return resolve(postJsonFollow(res.headers.location, payload, hops + 1));
          }
          resolve({ status: res.statusCode, text: data });
        });
      }
    );
    req.on("timeout", () => {
      const err = new Error(`Webhook request timeout (${Math.round(SHEET_TIMEOUT_MS / 1000)}s)`);
      // Penanda penting: kita TIDAK tahu apakah Apps Script sudah mengerjakan permintaannya.
      // Pemanggil yang menulis (claim/result) wajib memperlakukan ini beda dari "jelas gagal".
      err.jawabanTidakSampai = true;
      req.destroy(err);
    });
    req.on("error", (err) => {
      if (!err.jawabanTidakSampai) err.jawabanTidakSampai = true;
      reject(err);
    });
    if (body) req.write(body);
    req.end();
  });
}

async function callSheetBridge(action, extra = {}) {
  const url = (process.env.GSHEET_WEBHOOK_URL || "").trim();
  const secret = (process.env.GSHEET_SECRET || "").trim();
  if (!url) throw new Error("GSHEET_WEBHOOK_URL belum diisi di .env");
  if (!secret) throw new Error("GSHEET_SECRET belum diisi di .env");

  const r = await postJsonFollow(url, { secret, action, ...extra });
  let parsed = null;
  try {
    parsed = JSON.parse(r.text);
  } catch {}
  if (!parsed || parsed.ok === false) {
    // Jawaban SAMPAI dan isinya penolakan — ini kepastian, bukan keraguan.
    throw new Error(`Sheet bridge '${action}' gagal (HTTP ${r.status}): ${parsed?.error || r.text.slice(0, 200)}`);
  }
  return parsed;
}

/** Kirim notifikasi callback HTTP opsional (WEBHOOK_CALLBACK_URL) */
async function sendOutboundWebhook(eventPayload) {
  const cbUrl = (process.env.WEBHOOK_CALLBACK_URL || "").trim();
  if (!cbUrl) return null;
  const secret = (process.env.GSHEET_SECRET || "").trim();
  try {
    return await postJsonFollow(cbUrl, { secret, ...eventPayload });
  } catch (err) {
    console.error(`⚠️  [WEBHOOK CALLBACK] Gagal kirim ke ${cbUrl}: ${err.message}`);
    return null;
  }
}

/**
 * Parse baris order dari Google Sheet / Webhook menjadi parameter `bot.buyProduct(...)`:
 *   - product_id : slug RierBux ("fish-it", "robux-5-hari", "robux-transfer", "robux-instan", "private-server")
 *   - item_code  : "<itemId>" atau "<slug>__<itemId>" (contoh: "fish-it__7710" atau "7710")
 *                  atau "<slug>__<itemId>__<qty>" (contoh: "robux-transfer__6083__500" = 500 Robux, qty terkunci)
 *   - user_id    : username Roblox tujuan (atau rootPlaceId untuk private-server)
 *   - zone_id    : opsional (quantity, atau gamePassId untuk robux-5-hari). Untuk robux-instan berisi
 *                  "Password: <password>" lalu, bila ada, baris "Backup: <kode>, <kode>" (ditulis
 *                  GerbangAPI); tanpa label, seluruh isinya dianggap password (isian manual)
 */
const SPECIAL_BRAND_NAMES = {
  "robux-5-hari": "Robux 5 Hari",
  "robux-instan": "Robux Instan",
  "robux-transfer": "Robux Transfer",
  "private-server": "Private Server",
  limited: "Item Limiteds",
};

/**
 * Format nama BRAND yang rapi untuk GerbangAPI (tanpa tanda "-" slug) + info Join Server / Tanpa Join / Chat Admin
 * (GerbangAPI membaca akhiran ini untuk tahu apakah pembeli perlu link private server).
 * Contoh:
 *   - fish-it (needsJoinServer: true)  → "Fish It! (Join Server)"
 *   - blox-fruits (needsJoinServer: false) → "Blox Fruits (Tanpa Join)"
 *   - robux-5-hari → "Robux 5 Hari"
 *   - robux-instan → "Robux Instan"
 */
function formatGerbangBrand(product) {
  const slug = String(product?.slug || "").trim().toLowerCase();
  if (SPECIAL_BRAND_NAMES[slug]) return SPECIAL_BRAND_NAMES[slug];
  let baseName = String(product?.name || "").trim();
  if (!baseName || baseName.toLowerCase() === slug) {
    baseName = slug
      .split("-")
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }
  // Bersihkan kalau masih ada tag lama supaya tidak dobel
  baseName = baseName.replace(/\s*\((?:Join Server|Tanpa Join|Chat Admin)\)\s*$/i, "").trim();
  if (product?.needsJoinServer === true) return `${baseName} (Join Server)`;
  if (product?.needsJoinServer === false) return `${baseName} (Tanpa Join)`;
  if (product?.caraKirim === "chat") return `${baseName} (Chat Admin)`;
  return baseName || slug;
}

function normalizeProductSlug(raw) {
  const s = String(raw || "")
    .replace(/\s*\((?:Join Server|Tanpa Join|Chat Admin)\)\s*$/i, "")
    .trim()
    .toLowerCase();
  if (!s) return "";
  if (s === "robux 5 hari" || s === "robux-5-hari" || s === "robux-5d") return "robux-5-hari";
  if (s === "robux instan" || s === "robux-instan" || s === "robux-instant") return "robux-instan";
  if (s === "robux transfer" || s === "robux-transfer") return "robux-transfer";
  if (s === "private server" || s === "private-server" || s === "private-servers") return "private-server";
  if (s === "item limiteds" || s === "limited" || s === "limiteds") return "limited";
  if (/^[a-z0-9-]+$/.test(s)) return s;
  return s.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function parseOrderSpec(order) {
  let slug = normalizeProductSlug(order.product_id || order.slug || "");
  const rawCode = String(order.item_code || order.itemId || "").trim();
  let itemId = undefined;
  let qty = Number(order.quantity || 0) || 1;
  let qtyTerkunci = false;
  let type = String(order.type || "").trim().toLowerCase();

  // Support format "slug__itemId" atau "slug__itemId__qty" — selalu utamakan slug kanonis dari item_code
  // agar tetap 100% aman meskipun product_id berisi nama brand bersih ("Fish It! (Join Server)").
  if (rawCode.includes("__")) {
    const parts = rawCode.split("__");
    if (parts[0]) slug = parts[0].trim().toLowerCase();
    if (/^\d+$/.test(parts[1])) itemId = Number(parts[1]);
    if (parts[2] && /^\d+$/.test(parts[2])) {
      qty = Number(parts[2]);
      qtyTerkunci = true;
    }
  } else if (/^\d+$/.test(rawCode)) {
    itemId = Number(rawCode);
  }

  if (!type) {
    if (slug === "robux-5-hari" || slug === "robux-5d") type = "robux-5d";
    else if (slug === "robux-transfer") type = "robux-transfer";
    else if (slug === "robux-instan" || slug === "robux-instant") type = "robux-instant";
    else if (slug === "private-server" || slug === "private-servers") type = "private-server";
    else type = "product";
  }

  const userId = String(order.user_id || order.robloxUsername || "").trim();
  const zoneId = String(order.zone_id || "").trim();

  const spec = {
    type,
    slug: type === "product" ? slug : undefined,
    placeId: type === "private-server" ? userId || order.placeId : undefined,
    itemId,
    quantity: qty,
    robloxUsername: type !== "private-server" ? userId : undefined,
    payMethod: order.payMethod || "balance",
    paymentMethodId: order.paymentMethodId ? Number(order.paymentMethodId) : undefined,
    promoCode: order.promoCode || undefined,
    dryRun: false,
  };

  // Interpretasi zone_id tergantung tipe produk
  if (zoneId) {
    if (type === "robux-instant") {
      // Baris Backup tidak dipakai bot, tapi harus dikenali supaya tidak terbaca sebagai password.
      const [, password] = zoneId.match(/^Password: ([^\r\n]*)(?:\r?\nBackup: [\s\S]*)?$/) || [null, zoneId];
      spec.robloxPassword = password;
    } else if (type === "robux-5d") {
      // Bisa "qty:gamePassId" atau cuma angka (jika > 100000 dianggap gamePassId, selain itu qty)
      if (zoneId.includes(":")) {
        const [qPart, gpPart] = zoneId.split(":");
        if (Number(qPart) > 0) spec.quantity = Number(qPart);
        if (Number(gpPart) > 0) spec.gamePassId = Number(gpPart);
      } else if (/^\d+$/.test(zoneId)) {
        const n = Number(zoneId);
        if (n > 100000) spec.gamePassId = n;
        else spec.quantity = n;
      }
    } else if (/^\d+$/.test(zoneId) && !order.quantity && !qtyTerkunci) {
      spec.quantity = Number(zoneId);
    }
  }

  // Untuk robux-5d / robux-transfer, itemId 1 / 6083 bisa di-resolve otomatis dari halaman jika kosong
  if ((type === "robux-5d" || type === "robux-transfer") && itemId && itemId !== 1 && itemId !== 6083 && !order.quantity && !zoneId && !qtyTerkunci) {
    // Jika user menaruh jumlah robux di item_code (mis. product_id="robux-transfer", item_code="100")
    spec.quantity = itemId;
    spec.itemId = undefined;
  }

  return spec;
}

/**
 * Tentukan apakah 1 item katalog benar-benar aktif & bisa dibeli di rierbux.com (1:1).
 * Item dengan `stock: 0`, `available: false` ("Stok habis", "Nggak tersedia", "Belum bisa order"),
 * atau produk nonaktif TIDAK akan diunggah ke tab Katalog agar GerbangAPI otomatis menonaktifkannya.
 * Pengecualian aman: jika alasan hanya penutupan jam malam ("Toko lagi tutup") & stok tidak 0,
 * item tetap dipertahankan supaya seluruh katalog tidak kosong tiap malam.
 */
function isCatalogItemOrderable(it, product) {
  if (!it) return false;
  if (product && product.isActive === false) return false;
  const stockZero = it.stock !== null && it.stock !== undefined && Number(it.stock) <= 0;
  if (it.available === false) {
    const reason = String(it.unavailableReason || "").trim().toLowerCase();
    if (reason.includes("toko lagi tutup") || reason.includes("toko tutup")) {
      return !stockZero;
    }
    return false;
  }
  if (stockZero && !it.isPreorder) return false;
  return true;
}

// Robux Transfer dijual per 1 Robux dengan jumlah bebas. GerbangAPI butuh pilihan tetap, jadi item itu
// dipecah jadi nominal berikut, mengikuti denominasi yang dijual di toko.
const NOMINAL_ROBUX_TRANSFER = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1500, 2000, 5000];

/**
 * Nominal Robux Transfer yang bisa dibeli dengan stok sekarang.
 * `stokSync` = stok saat katalog diambil, `stokKini` = stok terbaru (boleh kosong).
 */
function nominalTransferTersedia(it, stokSync, stokKini) {
  const cari = (s) => (s?.handlerStocks || []).find((h) => h?.handlerId === "robux-transfer");
  const siap = (h) => Boolean(h) && !h.purchaseBlock && !["unavailable", "out"].includes(h.status);
  const h = cari(stokKini) || cari(stokSync);
  if (h && !siap(h)) return [];
  // Item nonaktif padahal layanannya siap = produknya memang dimatikan, bukan sekadar kehabisan stok.
  if (it.available === false && (!h || siap(cari(stokSync)))) return [];
  const angka = (arr) => arr.filter((v) => v !== null && v !== undefined).map(Number);
  const maks = Math.min(...angka([it.maxQuantity, ...(h ? [h.total, h.maxOrder] : [it.stock])]), Infinity);
  const min = Math.max(...angka([it.minQuantity, h?.minOrder]), 1);
  return NOMINAL_ROBUX_TRANSFER.filter((n) => n >= min && n <= maks);
}

/**
 * Susun baris Katalog Google Sheet v3 (hanya item aktif 1:1) + hash fingerprint untuk diff-sync cepat.
 * `stock` = stok terbaru kalau lebih baru daripada `catalog.stock`.
 */
function buildSheetCatalogRows(catalog, { stock } = {}) {
  const rows = [];
  let skipped = 0;
  for (const p of catalog?.products || []) {
    const brand = formatGerbangBrand(p);
    for (const it of p.items || []) {
      if (p.slug === "robux-transfer" || it.deliveryMethod === "robux-transfer") {
        const perRobux = Number(it.price ?? it.unitPrice ?? 0);
        const nominal = perRobux > 0 ? nominalTransferTersedia(it, catalog.stock, stock) : [];
        skipped += NOMINAL_ROBUX_TRANSFER.length - nominal.length;
        for (const n of nominal) {
          rows.push({
            product_id: SPECIAL_BRAND_NAMES["robux-transfer"],
            product_name: SPECIAL_BRAND_NAMES["robux-transfer"],
            item_code: `robux-transfer__${it.id}__${n}`,
            name: `${n.toLocaleString("id-ID")} Robux`,
            amount: Math.round(perRobux * n),
            kind: "topup",
          });
        }
        continue;
      }
      if (!isCatalogItemOrderable(it, p)) {
        skipped += 1;
        continue;
      }
      rows.push({
        product_id: brand,
        product_name: brand,
        item_code: `${p.slug}__${it.id}`,
        name: `${it.variation && it.variation !== "Default" ? `[${it.variation}] ` : ""}${it.name}`,
        amount: Number(it.price ?? it.unitPrice ?? 0),
        kind: "topup",
      });
    }
  }
  const canonical = rows
    .map((r) => `${r.item_code}|${r.product_id}|${r.name}|${r.amount}|${r.kind}`)
    .sort()
    .join("\n");
  const fingerprint = crypto.createHash("sha256").update(canonical).digest("hex");
  return { rows, skipped, fingerprint };
}

/** Upload katalog RierBux ke tab "Katalog" Google Sheet v3 (hanya item aktif 1:1) */
async function uploadCatalogToSheet(catalog, { stock } = {}) {
  if (!process.env.GSHEET_WEBHOOK_URL || !process.env.GSHEET_SECRET) return null;
  const { rows, skipped, fingerprint } = buildSheetCatalogRows(catalog, { stock });
  const up = await callSheetBridge("catalog", {
    items: rows,
    saldo_topup: catalog.riercoins !== null && catalog.riercoins !== undefined ? String(catalog.riercoins) : undefined,
  });
  uploadCatalogToSheet.lastMeta = { rows: up.rows ?? rows.length, skipped, fingerprint };
  uploadCatalogToSheet.terakhir = { catalog, fingerprint };
  return up.rows ?? rows.length;
}

/**
 * Dipanggil tiap poll: kalau katalog terakhir sudah tidak cocok dengan yang ada di Sheet — stok membuat
 * nominal Robux Transfer muncul/hilang, atau ada item yang baru dicek lewat cekItemKatalog() — unggah
 * tanpa menunggu sync berkala. Diberi jeda (60 detik, atau 5 menit setelah gagal) supaya perubahan
 * beruntun tidak menumpuk eksekusi Apps Script.
 */
async function sinkronKatalogCepat(workerState, now = Date.now()) {
  const terakhir = uploadCatalogToSheet.terakhir;
  if (!terakhir || now < (workerState.katalogBolehLagi || 0)) return false;
  const stock = workerState.lastStock;
  const { rows, skipped, fingerprint } = buildSheetCatalogRows(terakhir.catalog, { stock });
  if (fingerprint === terakhir.fingerprint) return false;

  workerState.katalogBolehLagi = now + 5 * 60_000;
  // Saldo di katalog lama sudah basi; kirim saldo terbaru.
  const catalog = { ...terakhir.catalog, riercoins: workerState.lastSaldo ?? null };
  workerState.catalogRows = (await uploadCatalogToSheet(catalog, { stock })) || rows.length;
  workerState.catalogSkipped = skipped;
  workerState.lastCatalogHash = fingerprint;
  workerState.katalogBolehLagi = now + 60_000;
  return true;
}

/**
 * Cek SATU item langsung ke RierBux (tombol "Sync produk ini" di GerbangAPI). Nama, brand, harga dan
 * aturan tersedia/tidaknya sama persis dengan yang diunggah ke Sheet. Hasilnya juga ditempel ke katalog
 * terakhir supaya sinkronKatalogCepat() memperbarui Sheet; tanpa itu sync katalog GerbangAPI berikutnya
 * membaca Sheet lama dan membalik statusnya lagi.
 */
const PRODUK_SEGAR_MS = 15_000; // sync massal: item sebrand berbagi satu kali buka halaman
const produkSegar = new Map();
const ITEM_HILANG = "Item sudah tidak ada di RierBux";

async function cekItemKatalog(bot, code) {
  const kode = String(code || "").trim();
  if (!/^[a-z0-9-]+__[a-z0-9._-]+$/i.test(kode)) throw new Error("Kode item tidak valid (contoh: blox-fruits__354).");
  const [slug, itemId] = kode.split("__");

  for (const [k, v] of produkSegar) if (Date.now() - v.at > PRODUK_SEGAR_MS) produkSegar.delete(k);
  if (!produkSegar.has(slug)) {
    const { ambilProdukKatalog } = require("./rierbux.js");
    const janji = ambilProdukKatalog(bot, slug);
    produkSegar.set(slug, { at: Date.now(), janji });
    janji.catch(() => produkSegar.delete(slug));
  }
  const { stock, ...produk } = await produkSegar.get(slug).janji;

  const terakhir = uploadCatalogToSheet.terakhir;
  const lama = terakhir?.catalog.products?.find((p) => p.slug === slug);
  if (lama) {
    if (typeof produk.needsJoinServer !== "boolean" && !produk.caraKirim) {
      produk.needsJoinServer = lama.needsJoinServer;
      produk.caraKirim = lama.caraKirim;
    }
    terakhir.catalog = {
      ...terakhir.catalog,
      ...(slug === "robux-transfer" && stock ? { stock } : {}),
      products: terakhir.catalog.products.map((p) =>
        p === lama ? { ...p, needsJoinServer: produk.needsJoinServer, caraKirim: produk.caraKirim, items: produk.items } : p
      ),
    };
  }

  const row = buildSheetCatalogRows({ stock, products: [produk] }).rows.find((r) => r.item_code === kode);
  if (row) return { code: kode, available: true, reason: null, name: row.name, brand: row.product_id, price: row.amount };
  const it = produk.items.find((x) => String(x.id) === itemId);
  return {
    code: kode,
    available: false,
    reason: it ? it.unavailableReason || "Stok habis" : ITEM_HILANG,
    ...(it?.opensAtMs ? { opens_at_ms: it.opensAtMs } : {}),
  };
}
cekItemKatalog.lupakan = () => produkSegar.clear();

/**
 * Status banyak item sekaligus, dipakai GerbangAPI untuk mengosongkan stok toko. Karena akibatnya
 * mengubah stok sungguhan, hanya jawaban yang pasti masuk `items`; yang meragukan masuk `unknown`.
 */
const PRODUK_TANPA_DAFTAR = new Set(["robux-instan", "robux-5-hari", "robux-transfer", "private-server", "limited"]);

async function statusItemKatalog(bot, codes) {
  const perProduk = new Map();
  for (const c of codes) {
    const kode = String(c || "").trim();
    const slug = kode.split("__")[0];
    if (!perProduk.has(slug)) perProduk.set(slug, new Set());
    perProduk.get(slug).add(kode);
  }
  // Tanpa status layanan, barang yang layanannya sedang ditutup akan terbaca tersedia.
  if (!(await bot.getStock().catch(() => null))) throw new Error("Status layanan RierBux tidak terbaca, coba lagi sebentar.");

  let janjiDaftar = null;
  // RierBux membuang game nonaktif dari daftar produk, atau membiarkannya dengan isActive=false.
  const gameNonaktif = async (slug) => {
    if (PRODUK_TANPA_DAFTAR.has(slug)) return false;
    janjiDaftar = janjiDaftar || bot.getStoreProductsList().catch(() => []);
    const daftar = await janjiDaftar;
    // Daftar cadangan hasil tebakan dari tautan tidak punya isActive dan bisa tidak lengkap.
    if (daftar.length < 50 || daftar.some((p) => typeof p.isActive !== "boolean")) return false;
    const p = daftar.find((x) => x.slug === slug);
    return !p || p.isActive === false;
  };

  const items = [];
  const unknown = [];
  const cekProduk = async (slug, daftarKode) => {
    for (const kode of daftarKode) {
      try {
        const it = await cekItemKatalog(bot, kode);
        // Daftar private server hanya memuat game populer: tidak ada di sana bukan berarti habis.
        if (!it.available && it.reason === ITEM_HILANG && ["private-server", "limited"].includes(slug)) {
          unknown.push({ code: kode, reason: "Tidak ada di daftar yang terbaca" });
        } else {
          items.push({ code: kode, available: it.available, reason: it.reason, ...(it.opens_at_ms ? { opens_at_ms: it.opens_at_ms } : {}) });
        }
      } catch (err) {
        if (err.code === "ITEM_KOSONG" && (await gameNonaktif(slug))) {
          for (const k of daftarKode) items.push({ code: k, available: false, reason: "Game nonaktif di RierBux" });
        } else {
          for (const k of daftarKode) if (!items.some((x) => x.code === k)) unknown.push({ code: k, reason: err.message });
        }
        return;
      }
    }
  };
  const antre = [...perProduk];
  await Promise.all(Array.from({ length: 5 }, async () => {
    while (antre.length) await cekProduk(...antre.shift());
  }));
  return { items, unknown };
}

/**
 * Klasifikasikan response dari GET /api/orders/status?publicId=...
 * Contoh: { paymentStatus: "paid", itemStatuses: ["pending"|"delivered"|"failed"|"canceled"|"void"], refundedAmount: 0 }
 * Mengembalikan { status: "PROCESSING"|"SUCCESS"|"FAILED", final: boolean, reason: string }
 */
function classifyDeliveryStatus(st) {
  if (!st || typeof st !== "object") {
    return { status: "PROCESSING", final: false, reason: "" };
  }
  const payStatus = String(st.paymentStatus || "").toLowerCase();
  const refunded = Number(st.refundedAmount || 0);
  const items = Array.isArray(st.itemStatuses)
    ? st.itemStatuses.map((s) => String(s || "").toLowerCase())
    : [];

  if (refunded > 0) {
    return {
      status: "FAILED",
      final: true,
      reason: `Order di-refund ke RierCoins (+${refunded} RC)`,
    };
  }
  if (["failed", "canceled", "cancelled", "expired"].includes(payStatus)) {
    return {
      status: "FAILED",
      final: true,
      reason: `Pembayaran ${payStatus}`,
    };
  }
  if (items.length > 0 && items.every((s) => s === "delivered" || s === "completed" || s === "success")) {
    return { status: "SUCCESS", final: true, reason: "" };
  }
  const badItem = items.find((s) => ["failed", "canceled", "cancelled", "void", "refunded"].includes(s));
  if (badItem) {
    return {
      status: "FAILED",
      final: true,
      reason: `Status item di RierBux: ${badItem}`,
    };
  }
  return { status: "PROCESSING", final: false, reason: "" };
}

// ── Antrean hasil tahan-banting ────────────────────────────────────────────────────────────────
//
// Hasil pembelian adalah satu-satunya bukti bahwa uang sudah keluar di rierbux.com. Kalau tulisan
// ke Google Sheet gagal dan hasilnya cuma di-console.error (begitu kodenya sampai 10 Des 2026),
// barisnya mandek PROCESSING selamanya: saldo RierCoins terpotong, GerbangAPI tidak pernah tahu,
// dan tidak ada satu pun mekanisme yang membacanya ulang. Jadi hasil yang gagal dikirim disimpan
// ke disk (RIERBUX_DATA_DIR = volume Docker, selamat dari restart) dan dicoba ulang tiap poll.

function berkasHasilTertunda() {
  const dir = (process.env.RIERBUX_DATA_DIR || ".").trim() || ".";
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
  return path.join(dir, "hasil-tertunda.json");
}

function bacaHasilTertunda() {
  try {
    const j = JSON.parse(fs.readFileSync(berkasHasilTertunda(), "utf8"));
    return Array.isArray(j) ? j : [];
  } catch {
    return [];
  }
}

function simpanHasilTertunda(arr) {
  try {
    fs.writeFileSync(berkasHasilTertunda(), JSON.stringify(arr, null, 2));
  } catch (err) {
    console.error(`⚠️  [ANTREAN HASIL] Tidak bisa menulis ${berkasHasilTertunda()}: ${err.message}`);
  }
}

/** Satu ref cukup satu entri: percobaan terbaru menggantikan yang lama. */
function antrekanHasil(payload) {
  const arr = bacaHasilTertunda().filter((x) => x && x.ref !== payload.ref);
  arr.push({ ...payload, _antre_sejak: new Date().toISOString() });
  simpanHasilTertunda(arr);
}

async function kirimHasilKeSheet(payload, { percobaan = 3 } = {}) {
  let errTerakhir = null;
  for (let i = 1; i <= percobaan; i++) {
    try {
      return await callSheetBridge("result", payload);
    } catch (err) {
      errTerakhir = err;
      if (i < percobaan) await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
  throw errTerakhir;
}

/** Dipanggil tiap poll: hasil yang pernah gagal dikirim, dicoba lagi sampai benar-benar tercatat. */
async function kurasHasilTertunda() {
  const arr = bacaHasilTertunda();
  if (!arr.length) return 0;
  const sisa = [];
  let terkirim = 0;
  for (const item of arr) {
    if (!item || !item.ref) continue;
    const { _antre_sejak, ...payload } = item;
    try {
      await kirimHasilKeSheet(payload, { percobaan: 1 });
      terkirim += 1;
      console.log(`♻️  [HASIL TERTUNDA] ref=${payload.ref} akhirnya tercatat di Google Sheet (tertunda sejak ${_antre_sejak})`);
    } catch {
      sisa.push(item);
    }
  }
  simpanHasilTertunda(sisa);
  return terkirim;
}

/** Kirim hasil transaksi ke tab "Orders" Google Sheet v3 + optional outbound callback */
async function reportResultToSheet({ ref, status, order, endingBalance, error }) {
  // paidTotal = setelah diskon membership; expectedTotal (harga katalog) hanya cadangan.
  const harga = order?.paidTotal ?? order?.expectedTotal ?? "";
  const payload = {
    ref: ref || "",
    status: status || "SUCCESS",
    t_id: order?.publicId || "",
    trx_id: order?.publicId || "",
    product: order?.product || "",
    item: order?.itemName ? `${order.itemName}${order.quantity > 1 ? ` x${order.quantity}` : ""}` : "",
    player_id: order?.roblox?.username || order?.placeId || "",
    sn: order?.sn || "",
    amount: String(harga),
    ending_balance: endingBalance !== undefined && endingBalance !== null ? String(endingBalance) : "",
    order_url: order?.orderUrl || "",
    error: error || "",
  };

  let sheetRes = null;
  if (process.env.GSHEET_WEBHOOK_URL && process.env.GSHEET_SECRET) {
    try {
      sheetRes = await kirimHasilKeSheet(payload);
    } catch (err) {
      antrekanHasil(payload);
      console.error(`⚠️  [GSHEET RESULT] Gagal kirim result ref=${ref}: ${err.message} → diantrekan ke disk, dicoba ulang tiap poll`);
    }
  }
  await sendOutboundWebhook({
    event: payload.status === "PROCESSING" ? "order.processing" : "order.result",
    ...payload,
  });
  return sheetRes;
}

/** Jalankan 24/7 Queue Worker + Web Dashboard Console (persis kayak `node idv.js worker`!) */
async function runWorker(bot, { createDashboardServer, syncCatalog, fmtWIB }) {
  const pollMs = Math.max(2000, parseInt(process.env.POLL_INTERVAL_MS || "5000", 10) || 5000);
  // Sejak 3 Des 2026 bridge Apps Script sering antre sampai >75 detik. Makin sering dipanggil makin
  // parah: panggilan yang ditinggalkan klien TETAP jalan di sisi Google, jadi poll rapat justru
  // menumpuk eksekusi. 15 detik terlalu rapat untuk cek delivery; 60 detik sudah jauh dari cukup.
  const deliveryPollMs = Math.max(5000, parseInt(process.env.DELIVERY_POLL_MS || "60000", 10) || 60000);
  const catalogSyncMs = Math.max(5 * 60_000, parseInt(process.env.CATALOG_SYNC_MS || "21600000", 10) || 21600000);
  // Cek perubahan stok/harga di RierBux tiap 10 menit (tanpa menyentuh Google Sheet jika tidak ada perubahan!)
  const catalogCheckMs = Math.max(60_000, parseInt(process.env.CATALOG_CHECK_MS || "600000", 10) || 600000);
  const port = parseInt(process.env.HEALTH_PORT || process.env.PORT || "3030", 10) || 3030;
  const host = process.env.DASHBOARD_HOST || "0.0.0.0";
  const secret = (process.env.DASHBOARD_SECRET || process.env.GSHEET_SECRET || "").trim();
  const hasSheet = Boolean(process.env.GSHEET_WEBHOOK_URL && process.env.GSHEET_SECRET);

  const workerState = {
    running: true,
    busy: false,
    processed: 0,
    processing: 0,
    failed: 0,
    lastPollAt: null,
    lastSaldo: null,
    lastStockStr: null,
    lastStock: null, // jawaban getStock() terakhir yang berhasil
    katalogBolehLagi: 0,
    lastStoreHoursStr: null,
    lastStoreHoursJson: null,
    catalogRows: 0,
    catalogSkipped: 0,
    lastCatalogSyncAt: 0,
    lastCatalogCheckAt: 0,
    lastCatalogHash: null,
    lastDeliveryPollAt: 0,
    lastMetaRefreshAt: 0,
    lastSentSaldo: null,
    lastSentStockStr: null,
    lastSentStoreHoursStr: null,
    lastMetaPushAt: 0,
    // ref -> { order, sejak }: klaim yang jawabannya tidak pernah sampai. Hanya di memori, dan itu
    // disengaja — isinya cuma order yang PASTI belum dibeli (buyProduct belum pernah jalan), jadi
    // aman dikerjakan ulang. Kalau worker restart sebelum sempat dipulihkan, jaring pengamannya ada
    // di GerbangAPI: alarm "Bot RierBux mengambil order lalu hilang" (SapuRierbuxBotLambat).
    klaimRagu: new Map(),
    hasilTertunda: 0,
    yatimDilaporkan: new Set(),
  };

  // Start Web Dashboard + Direct Webhook HTTP server
  const dash = createDashboardServer(bot, { port, host, secret, workerState, parseOrderSpec, reportResultToSheet });
  await dash.start();

  console.log("═══════════════════════════════════════════════════════════════════");
  console.log("  ⚡ RIERBUX.COM 24/7 WORKER + WEB CONSOLE");
  console.log("═══════════════════════════════════════════════════════════════════");
  console.log(`  🌐 Dashboard    : http://${host === "0.0.0.0" ? "localhost" : host}:${port}`);
  console.log(`  🔗 Direct Hook  : POST http://${host === "0.0.0.0" ? "localhost" : host}:${port}/webhook/order`);
  console.log(`  📊 Google Sheet : ${hasSheet ? "AKTIF (poll tiap " + pollMs / 1000 + "d)" : "Belum diset (isi GSHEET_WEBHOOK_URL & GSHEET_SECRET di .env)"}`);
  console.log("═══════════════════════════════════════════════════════════════════\n");

  const shutdown = (sig) => {
    console.log(`\n🛑 Menerima ${sig}, berhenti dengan aman...`);
    workerState.running = false;
    dash.server.close();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));

  if (!hasSheet) {
    console.log("ℹ️  Mode Dashboard + Direct Webhook aktif (Google Sheet polling standby sampai .env diisi).\n");
    return;
  }

  // Initial catalog sync ke Google Sheet jika tersedia (ambil semua 165+ game + PS + Limiteds, filter aktif 1:1!)
  try {
    const cat = await syncCatalog(bot, { fetchAllDetails: true });
    if (cat.total_items > 0) {
      const { rows, skipped, fingerprint } = buildSheetCatalogRows(cat);
      workerState.catalogRows = (await uploadCatalogToSheet(cat)) || rows.length;
      workerState.catalogSkipped = skipped;
      workerState.lastCatalogHash = fingerprint;
      workerState.lastCatalogSyncAt = Date.now();
      workerState.lastCatalogCheckAt = Date.now();
      console.log(`📦 Katalog awal diunggah ke Google Sheet (${workerState.catalogRows} aktif, ${skipped} stok habis/nonaktif dilewati).`);
    }
  } catch (err) {
    console.log(`⚠️  Sync katalog awal dilewati: ${err.message}`);
  }

  console.log("⏳ Menunggu antrean PENDING dari Google Sheet...\n");

  while (workerState.running) {
    let pollHadError = false;
    try {
      // Refresh saldo, stok & jam buka berkala tiap 30 detik (bukan tiap 5 detik!)
      if (Date.now() - workerState.lastMetaRefreshAt >= 30_000) {
        workerState.lastMetaRefreshAt = Date.now();
        try {
          const [bal, st, storeSt] = await Promise.all([
            bot.getBalance().catch(() => null),
            bot.getStock().catch(() => null),
            bot.getStoreStatus().catch(() => null),
          ]);
          if (bal && bal.riercoins !== null && bal.riercoins !== undefined) {
            workerState.lastSaldo = String(bal.riercoins);
          }
          if (st) workerState.lastStock = st;
          if (st?.manual) {
            const manVal = st.manual.total !== undefined ? st.manual.total : st.manual.stock;
            if (manVal !== null && manVal !== undefined) {
              workerState.lastStockStr = `manual=${manVal}`;
            }
          }
          if (typeof bot.getStoreHours === "function") {
            const hrs = await bot.getStoreHours({ status: storeSt, stock: st }).catch(() => null);
            if (hrs?.metaSummary) {
              workerState.lastStoreHoursStr = hrs.metaSummary;
              workerState.lastStoreHoursJson = JSON.stringify({
                storeOpen: hrs.storeOpen,
                kind: hrs.kind,
                schedule: hrs.schedule,
                adminOnline: hrs.admin?.online ?? null,
                opensAtMs: hrs.admin?.opensAtMs ?? null,
                opensAtWib: hrs.admin?.opensAtWib ?? null,
                statusLabel: hrs.statusLabel,
                blockedHandlers: (hrs.blockedHandlers || []).map((b) => ({
                  handlerId: b.handlerId,
                  label: b.label,
                  blockLabel: b.blockLabel,
                  opensAtMs: b.purchaseBlock?.opensAtMs ?? null,
                })),
              });
            }
          }
        } catch {}
      }

      // Auto-sync katalog 1:1 berbasis diff:
      // - Jika API Key resmi aktif, cek perubahan stok/harga di RierBux tiap 10 menit (cuma ~2-3 detik, NOL beban Apps Script).
      // - Google Sheet HANYA ditulis ulang kalau ada item yang berubah status (mis. stok habis/aktif lagi) atau berubah harga,
      //   atau saat jadwal forced sync (CATALOG_SYNC_MS, default 6 jam) tercapai.
      const checkInterval = bot.apiKey ? catalogCheckMs : catalogSyncMs;
      const dueCheck = Date.now() - workerState.lastCatalogCheckAt >= checkInterval;
      const dueForced = Date.now() - workerState.lastCatalogSyncAt >= catalogSyncMs;
      if (dueCheck || dueForced) {
        workerState.lastCatalogCheckAt = Date.now();
        try {
          const cat = await syncCatalog(bot, { fetchAllDetails: true });
          if (!cat.stock) cat.stock = workerState.lastStock;
          if (cat.total_items > 0) {
            const { rows, skipped, fingerprint } = buildSheetCatalogRows(cat);
            const changed = !workerState.lastCatalogHash || fingerprint !== workerState.lastCatalogHash;
            if (changed || dueForced) {
              workerState.catalogRows = (await uploadCatalogToSheet(cat)) || rows.length;
              workerState.catalogSkipped = skipped;
              workerState.lastCatalogHash = fingerprint;
              workerState.lastCatalogSyncAt = Date.now();
              if (changed) {
                console.log(`🔄 [CATALOG SYNC 1:1] Perubahan stok/harga terdeteksi → Google Sheet diperbarui (${workerState.catalogRows} aktif, ${skipped} habis/nonaktif dilewati).`);
              }
            }
          }
        } catch (err) {
          console.error(`⚠️  [CATALOG CHECK] ${err.message}`);
        }
      }
      try {
        if (await sinkronKatalogCepat(workerState)) {
          console.log("🔄 [KATALOG CEPAT] Stok/status item berubah → Google Sheet diperbarui.");
        }
      } catch (err) {
        console.error(`⚠️  [KATALOG CEPAT] Gagal memperbarui Google Sheet: ${err.message}`);
      }

      workerState.lastPollAt = fmtWIB();
      // Hasil yang pernah gagal ditulis ke Sheet dikirim ulang dulu — ini bukti uang sudah keluar.
      try {
        await kurasHasilTertunda();
      } catch {}
      workerState.hasilTertunda = bacaHasilTertunda().length;
      // Kirim saldo/stock/jam buka ke Sheet HANYA saat berubah (atau maks tiap 5 menit) agar 99% poll read-only tanpa ScriptLock!
      const metaChanged =
        (workerState.lastSaldo && workerState.lastSaldo !== workerState.lastSentSaldo) ||
        (workerState.lastStockStr && workerState.lastStockStr !== workerState.lastSentStockStr) ||
        (workerState.lastStoreHoursStr && workerState.lastStoreHoursStr !== workerState.lastSentStoreHoursStr) ||
        (Date.now() - workerState.lastMetaPushAt >= 5 * 60_000);
      const pendingPayload = metaChanged
        ? {
            ...(workerState.lastSaldo ? { saldo: workerState.lastSaldo } : {}),
            ...(workerState.lastStockStr ? { stock_summary: workerState.lastStockStr } : {}),
            ...(workerState.lastStoreHoursStr ? { store_hours: workerState.lastStoreHoursStr } : {}),
            ...(workerState.lastStoreHoursJson ? { store_hours_json: workerState.lastStoreHoursJson } : {}),
          }
        : {};
      const pendingRes = await callSheetBridge("pending", pendingPayload);
      if (metaChanged) {
        workerState.lastSentSaldo = workerState.lastSaldo;
        workerState.lastSentStockStr = workerState.lastStockStr;
        workerState.lastSentStoreHoursStr = workerState.lastStoreHoursStr;
        workerState.lastMetaPushAt = Date.now();
      }
      const orders = Array.isArray(pendingRes.data) ? pendingRes.data : [];

      // Klaim yang jawabannya tidak pernah sampai WAJIB diperiksa ulang, bukan dilupakan. Apps Script
      // bisa saja sudah menulis PROCESSING walaupun jawabannya tidak kembali ke sini. Kalau ref-nya
      // sudah hilang dari antrean PENDING, berarti tulisan itu mendarat dan order ini milik kita.
      //
      // Tanpa pemulihan ini ordernya menggantung selamanya: statusnya tidak lagi PENDING (bot tidak
      // akan mengambilnya lagi) dan Order ID RB-... belum ada (poll delivery juga tidak melihatnya).
      // Itu yang menghilangkan order yas123ags2 / [Game Passes] Double Throw pada 10 Des 2026 —
      // tanpa satu pun alarm, dan tanpa uang keluar sepeser pun.
      const refMasihPending = new Set(orders.map((o) => o && o.ref).filter(Boolean));
      for (const [ref, ragu] of [...workerState.klaimRagu]) {
        workerState.klaimRagu.delete(ref);
        if (refMasihPending.has(ref)) {
          // Masih PENDING = klaimnya tidak mendarat. Biarkan alur normal mengklaimnya lagi.
          continue;
        }
        console.log(`♻️  [KLAIM PULIH] ref=${ref} → klaimnya ternyata mendarat di Sheet; order dikerjakan sekarang`);
        orders.push({ ...ragu.order, __klaimMilikKita: true });
      }

      for (const order of orders) {
        if (!workerState.running) break;
        if (!order.ref) continue;

        if (!order.__klaimMilikKita) {
          let claimRes;
          try {
            claimRes = await callSheetBridge("claim", { ref: order.ref });
          } catch (err) {
            if (err.jawabanTidakSampai) {
              workerState.klaimRagu.set(order.ref, { order, sejak: Date.now() });
              console.error(`⚠️  [KLAIM RAGU] ref=${order.ref} → jawaban tidak sampai (${err.message}); diperiksa ulang poll berikutnya`);
            } else {
              console.error(`⚠️  [KLAIM GAGAL] ref=${order.ref} → ${err.message}`);
            }
            continue;
          }
          if (!claimRes.claimed) {
            console.log(`⏭️  Skip ref=${order.ref} (sudah diklaim, status=${claimRes.status})`);
            continue;
          }
        }

        workerState.busy = true;
        console.log(`\n⚡ [ORDER] ref=${order.ref} | ${order.product_id}/${order.item_code} | target=${order.user_id}`);
        try {
          const spec = parseOrderSpec(order);
          const result = await bot.buyProduct(spec);
          let endingBal = null;
          try {
            const bAfter = await bot.getBalance();
            endingBal = bAfter.riercoins;
            if (endingBal !== null) workerState.lastSaldo = String(endingBal);
          } catch {}

          let initialStatus = "PROCESSING";
          let initialReason = "";
          try {
            const st = await bot.getOrderStatus(result.order.publicId);
            const classified = classifyDeliveryStatus(st);
            initialStatus = classified.status;
            initialReason = classified.reason;
          } catch {}

          if (initialStatus === "SUCCESS") {
            workerState.processed += 1;
            await reportResultToSheet({
              ref: order.ref,
              status: "SUCCESS",
              order: result.order,
              endingBalance: endingBal,
            });
            console.log(`✅ [SUCCESS] ref=${order.ref} | OrderID=#${result.order.publicId} | Sisa Saldo=${endingBal ?? "-"} RC`);
          } else if (initialStatus === "FAILED") {
            workerState.failed += 1;
            await reportResultToSheet({
              ref: order.ref,
              status: "FAILED",
              order: result.order,
              endingBalance: endingBal,
              error: initialReason || "Order gagal diproses di RierBux",
            });
            console.error(`❌ [FAILED] ref=${order.ref} | OrderID=#${result.order.publicId} → ${initialReason}`);
          } else {
            await reportResultToSheet({
              ref: order.ref,
              status: "PROCESSING",
              order: result.order,
              endingBalance: endingBal,
            });
            console.log(`⏳ [PROCESSING] ref=${order.ref} | OrderID=#${result.order.publicId} (paid, menunggu delivered di RierBux) | Sisa Saldo=${endingBal ?? "-"} RC`);
          }
        } catch (err) {
          workerState.failed += 1;
          const cleanErr = String(err.message || err).replace(/\s+/g, " ").slice(0, 300);
          console.error(`❌ [FAILED] ref=${order.ref} → ${cleanErr}`);
          await reportResultToSheet({
            ref: order.ref,
            status: "FAILED",
            order: {
              product: order.product || order.product_id,
              itemName: order.item || order.item_code,
              roblox: { username: order.user_id || "" },
            },
            error: cleanErr,
          });
        } finally {
          workerState.busy = false;
        }
      }

      // Poll status delivery untuk semua order yang masih PROCESSING di Google Sheet (bertahan meski container restart!)
      if (workerState.running && Date.now() - workerState.lastDeliveryPollAt >= deliveryPollMs) {
        workerState.lastDeliveryPollAt = Date.now();
        try {
          const procRes = await callSheetBridge("processing");
          const procRows = Array.isArray(procRes.data) ? procRes.data : [];
          workerState.processing = procRows.length;

          for (const row of procRows) {
            if (!workerState.running) break;
            if (!row.ref) continue;
            if (!row.t_id) {
              // Baris PROCESSING tanpa Order ID RB-... = yatim: sempat diklaim, hasilnya tidak pernah
              // ditulis. SENGAJA tidak dibeli ulang otomatis — pembeliannya bisa saja sudah terjadi
              // dan yang gagal cuma tulisan hasilnya, jadi beli ulang = belanja dua kali. Keputusan
              // itu milik manusia; GerbangAPI yang membunyikan alarmnya (rierbux_bot_mandek).
              if (!workerState.yatimDilaporkan.has(row.ref)) {
                workerState.yatimDilaporkan.add(row.ref);
                console.error(`🛑 [YATIM] ref=${row.ref} PROCESSING tanpa Order ID RB-... — periksa riwayat pembelian RierBux dulu sebelum Order Ulang`);
              }
              continue;
            }
            try {
              const st = await bot.getOrderStatus(row.t_id);
              const classified = classifyDeliveryStatus(st);
              if (!classified.final) continue;

              let endingBal = null;
              try {
                const bNow = await bot.getBalance();
                endingBal = bNow.riercoins;
                if (endingBal !== null) workerState.lastSaldo = String(endingBal);
              } catch {}

              if (classified.status === "SUCCESS") {
                let psLink = "";
                try {
                  const det = await bot.getOrderDetail(row.t_id);
                  const links = (det?.order?.items || det?.items || [])
                    .map((i) => i.deliveryInfo?.link)
                    .filter(Boolean);
                  if (links.length) psLink = links.join(" | ");
                } catch {}
                workerState.processed += 1;
                await reportResultToSheet({
                  ref: row.ref,
                  status: "SUCCESS",
                  order: {
                    publicId: row.t_id,
                    product: row.product,
                    itemName: row.item,
                    roblox: { username: row.player_id },
                    sn: psLink,
                    paidTotal: await bot.getPaidTotal(row.t_id),
                    expectedTotal: row.amount || undefined,
                    orderUrl: row.order_url,
                  },
                  endingBalance: endingBal,
                });
                console.log(`✅ [DELIVERED] ref=${row.ref} | OrderID=#${row.t_id} → SUCCESS${psLink ? ` | PS Link=${psLink}` : ""}`);
              } else {
                let failReason = classified.reason || "Order gagal dikirim di RierBux";
                try {
                  const det = await bot.getOrderDetail(row.t_id);
                  const itemErr = (det?.items || []).map((i) => i.failureReason).filter(Boolean).join("; ");
                  if (itemErr) failReason = `${failReason} — ${itemErr}`.slice(0, 300);
                } catch {}
                workerState.failed += 1;
                await reportResultToSheet({
                  ref: row.ref,
                  status: "FAILED",
                  order: {
                    publicId: row.t_id,
                    product: row.product,
                    itemName: row.item,
                    roblox: { username: row.player_id },
                    expectedTotal: row.amount || undefined,
                    orderUrl: row.order_url,
                  },
                  endingBalance: endingBal,
                  error: failReason,
                });
                console.error(`❌ [DELIVERY FAILED] ref=${row.ref} | OrderID=#${row.t_id} → ${failReason}`);
              }
            } catch (err) {
              console.error(`⚠️  [DELIVERY CHECK] ref=${row.ref} (#${row.t_id}): ${err.message}`);
            }
          }
        } catch (err) {
          // Jika Apps Script belum di-update dengan action "processing", tampilkan warning tanpa mengganggu antrean
          if (!String(err.message || "").includes("action tidak dikenal")) {
            console.error(`⚠️  [DELIVERY POLL ERROR] ${err.message}`);
          }
        }
      }
    } catch (err) {
      pollHadError = true;
      console.error(`⚠️  [POLL ERROR] ${err.message}`);
    }

    if (workerState.running) await new Promise((r) => setTimeout(r, pollHadError ? pollMs + 5000 : pollMs));
  }
}

module.exports = {
  callSheetBridge,
  kirimHasilKeSheet,
  kurasHasilTertunda,
  antrekanHasil,
  bacaHasilTertunda,
  sendOutboundWebhook,
  parseOrderSpec,
  formatGerbangBrand,
  normalizeProductSlug,
  isCatalogItemOrderable,
  buildSheetCatalogRows,
  sinkronKatalogCepat,
  cekItemKatalog,
  statusItemKatalog,
  classifyDeliveryStatus,
  uploadCatalogToSheet,
  reportResultToSheet,
  runWorker,
};
