/**
 * Pembelian lewat API resmi RierBux (POST /api/v1/orders).
 *
 * Pesanan datang langsung dari GerbangAPI (POST /api/pesanan) atau dari baris PENDING di Google Sheet.
 * Keduanya dicatat ke disk per ref SEBELUM dibeli, dan ref itu dipakai sebagai Idempotency-Key. Jadi
 * pesanan yang jawabannya hilang dikirim ulang dengan key dan isi yang sama: RierBux mengembalikan
 * pesanan yang sudah jadi tanpa memotong RierCoins lagi.
 *
 * Google Sheet hanya catatan. Sheet yang lambat atau mati tidak menahan pembelian.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { parseOrderSpec } = require("./webhook.js");

const NAMA_BERKAS = "pesanan-api.json";
const NAMA_KUNCI = "pesanan-api.lock";
const CEK_STATUS_MS = 60_000;
const MENYERAH_MS = 10 * 60_000;
// Lewat ini pesanan bisa saja sudah di-Order Ulang operator, jadi tidak boleh dibeli lagi.
const BASI_MS = 30 * 60_000;
const SIMPAN_SELESAI_MS = 30 * 86400_000;
const JEDA_ULANG_MS = [3_000, 10_000, 30_000, 60_000, 120_000];
const PESAN_PERIKSA = "Pesanan mungkin sudah terbeli. Periksa riwayat pembelian RierBux sebelum Order Ulang";

// Ditolak sebelum RierBux memeriksa Idempotency-Key, jadi tidak membuktikan pesanannya belum jadi.
const KODE_AKSES = new Set(["missing_api_key", "invalid_api_key", "forbidden", "account_banned"]);

const gagalPasti = (pesan) => Object.assign(new Error(pesan), { pasti: true });
const ringkasGalat = (err) => String(err?.message || err).replace(/\s+/g, " ").slice(0, 300);

function hitungTotal({ unitPrice, discounts }, qty) {
  const subtotal = (Number(unitPrice) - Number(discounts?.item || 0)) * qty;
  return subtotal - Math.floor((subtotal * Number(discounts?.membershipBasisPoints || 0)) / 10000);
}

/** Terjemahkan satu baris order menjadi body POST /orders. Error ber-`pasti` = tidak akan pernah bisa dibeli. */
async function susunIsiPesanan(bot, order) {
  const spec = parseOrderSpec(order);
  const qty = Number(spec.quantity) || 1;
  let item;
  if (spec.type === "private-server") {
    if (!/^\d+$/.test(String(spec.placeId || ""))) throw gagalPasti("Place ID private server kosong atau bukan angka.");
    const game = (await bot.fetchV1(`/api/v1/private-servers/${spec.placeId}`)).data;
    if (!game?.productItemId) throw gagalPasti(`Private server untuk place ${spec.placeId} tidak dijual RierBux.`);
    // Harga jual dihitung dari item yang dipesan. Place ID isian pembeli bisa mengarah ke game yang lebih mahal.
    if (spec.itemId && Number(spec.itemId) !== Number(game.productItemId)) {
      throw gagalPasti(`Place ID ${spec.placeId} bukan private server yang dipesan (item ${spec.itemId}), belum ada yang dibeli.`);
    }
    item = { ...game, id: game.productItemId, deliveryMethod: "private-server" };
  } else {
    const slug = { "robux-5d": "robux-5-hari", "robux-transfer": "robux-transfer", "robux-instant": "robux-instan" }[spec.type] || spec.slug;
    if (!slug) throw gagalPasti("Kode produk RierBux kosong.");
    const semua = await bot.getAllV1Products({ product: slug });
    item = spec.itemId ? semua.find((x) => Number(x.id) === Number(spec.itemId)) : semua.length === 1 ? semua[0] : null;
    if (!item) throw gagalPasti(`Item ${spec.itemId || "(kosong)"} tidak ditemukan di '${slug}' RierBux.`);
  }

  const cara = item.deliveryMethod;
  const inputs = {};
  if (!["item-in-game", "private-server"].includes(cara)) {
    inputs.robloxUsername = String(spec.robloxUsername || "").trim().replace(/^@+/, "");
    if (!inputs.robloxUsername) throw gagalPasti("Username Roblox kosong.");
  }
  if (cara === "robux-transfer") inputs.parentApprovalAcknowledged = true;
  if (cara === "robux-instan") {
    if (String(spec.robloxPassword || "").length < 8) throw gagalPasti("Password Roblox kosong atau kurang dari 8 karakter, belum ada yang dibeli.");
    inputs.robloxPassword = spec.robloxPassword;
  }
  if (cara === "robux-5-hari") inputs.gamePassId = spec.gamePassId || (await cariGamePass(bot, inputs.robloxUsername, qty));
  return { items: [{ productItemId: Number(item.id), quantity: qty, inputs }], expectedTotal: hitungTotal(item, qty) };
}

/** API resmi wajib diberi ID game pass; kalau pembeli tidak mengisinya, dicari lewat web seperti sebelumnya. */
async function cariGamePass(bot, username, qty) {
  const cek = await bot.checkRobloxUsername(username);
  if (!cek?.valid || !cek.user) throw gagalPasti(`Username Roblox '${username}' tidak valid / tidak ditemukan.`);
  const harga = Math.ceil(qty / 0.7);
  const gp = await bot.checkGamePass({ robloxUserId: cek.user.id, robloxUsername: cek.user.username, expectedPrice: harga });
  if (!gp?.valid || !gp.gamePassId) throw gagalPasti(`Game Pass Robux 5 Hari tidak valid (butuh harga ${harga} R$): ${gp?.message || gp?.reason || "tidak ditemukan"}`);
  return Number(gp.gamePassId);
}

/** Hasil akhir satu pesanan dari jawaban API v1. */
function klasifikasiPesanan(data) {
  const items = Array.isArray(data?.items) ? data.items : [];
  const sn = items.map((i) => i.privateServer?.link).filter(Boolean).join(" | ");
  const hasil = (status, alasan = "") => ({ status, alasan, sn });
  if (["failed", "canceled", "expired"].includes(data?.paymentStatus)) return hasil("FAILED", `Pembayaran ${data.paymentStatus}`);
  const batal = items.find((i) => ["canceled", "void"].includes(i.status));
  if (batal) {
    const dana = batal.refundedToRiercoins ? "dana balik ke RierCoins" : "dana belum terlihat balik ke RierCoins";
    return hasil("FAILED", `Status item di RierBux: ${batal.status}, ${dana}${batal.failureReason ? ` (${batal.failureReason})` : ""}`);
  }
  // failed BUKAN hasil akhir: uangnya masih di RierBux dan itemnya masih bisa dikirim. Melaporkannya
  // gagal membuat GerbangAPI membeli lagi ke supplier lain.
  const gagal = items.find((i) => i.status === "failed");
  if (gagal) {
    const langkah = gagal.retry ? "bisa dicoba lagi dari halaman pesanan RierBux" : "hubungi admin RierBux";
    return hasil("PROCESSING", `Item gagal dikirim: ${gagal.failureReason || "tanpa alasan"}. Uang masih di RierBux, ${langkah}`);
  }
  if (items.length && items.every((i) => i.status === "delivered")) return hasil("SUCCESS");
  return hasil("PROCESSING");
}

/**
 * @param sheet  (action, isi) => Promise, atau null kalau Google Sheet tidak dipakai
 * @param selesai  dipanggil dengan ringkasan pesanan saat statusnya jadi SUCCESS/FAILED
 */
function buatMesinPesanan({ bot, dir, sheet = null, selesai = () => {}, sekarang = Date.now, log = console.log }) {
  const berkas = path.join(dir, NAMA_BERKAS);
  const daftar = muat();
  let sibuk = false;
  let mencatat = false;

  function muat() {
    let isi;
    try {
      isi = fs.readFileSync(berkas, "utf8");
    } catch (err) {
      if (err.code === "ENOENT") return new Map();
      throw err;
    }
    try {
      return new Map(JSON.parse(isi).map((p) => [p.ref, p]));
    } catch {
      const sisih = `${berkas}.rusak-${sekarang()}`;
      fs.renameSync(berkas, sisih);
      log(`🛑 [PESANAN] ${berkas} rusak, disisihkan ke ${sisih}`);
      return new Map();
    }
  }

  // Ditulis ke berkas sementara lalu diganti namanya: mati di tengah jalan tidak merusak daftar lama.
  function simpan() {
    fs.mkdirSync(dir, { recursive: true });
    const fd = fs.openSync(`${berkas}.tmp`, "w", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify([...daftar.values()]));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(`${berkas}.tmp`, berkas);
  }

  const ringkas = (p) => ({
    ref: p.ref,
    status: p.status,
    t_id: p.publicId || "",
    sn: p.sn || "",
    amount: p.total ? String(p.total) : "",
    ending_balance: p.saldo ?? "",
    error: p.status === "FAILED" ? p.alasan || "" : "",
    tahap: p.tahap,
    catatan: p.status === "PROCESSING" && p.tahap !== "antre" ? p.alasan || "" : "", // gangguan sesaat bukan catatan
    tunda: p.tahap === "antre" ? p.alasan || "" : "",
  });

  function terima(order, { barisAda = false } = {}) {
    const ref = String(order?.ref || "").trim();
    if (!ref || ref.length > 255) throw new Error("ref wajib diisi, maksimal 255 karakter.");
    const ada = daftar.get(ref);
    if (ada) return ringkas(ada);
    const { order_ref, product_id, item_code, product, item, user_id, zone_id } = order;
    const p = { ref, status: "PROCESSING", tahap: "antre", order: { order_ref, product_id, item_code, product, item, user_id, zone_id }, barisAda, dibuat: sekarang(), lagiPada: 0, percobaan: 0 };
    daftar.set(ref, p);
    try {
      simpan();
    } catch (err) {
      daftar.delete(ref); // belum tersimpan = belum diterima; pengirim boleh mencoba lagi
      throw err;
    }
    return ringkas(p);
  }

  function tamat(p, status, alasan) {
    Object.assign(p, { status, alasan, tahap: "selesai", selesaiPada: sekarang() });
    buangRahasia(p);
    log(`${status === "SUCCESS" ? "✅" : "❌"} [${status}] ref=${p.ref} | ${p.publicId ? `#${p.publicId}` : "belum ada pesanan"}${alasan ? ` → ${alasan}` : ""}`);
    selesai(ringkas(p));
  }

  function buangRahasia(p) {
    delete p.isi;
    delete p.order.zone_id;
  }

  function tundaUlang(p, err, jedaMs) {
    p.lagiPada = sekarang() + (jedaMs ?? JEDA_ULANG_MS[Math.min(p.percobaan, JEDA_ULANG_MS.length - 1)]);
    p.percobaan += 1;
    p.alasan = ringkasGalat(err);
    log(`🔁 [PESANAN] ref=${p.ref} → ${p.alasan}, dicoba lagi ${Math.round((p.lagiPada - sekarang()) / 1000)}d`);
  }

  function perluDiperiksa(p, err) {
    p.tahap = "periksa";
    p.alasan = `${PESAN_PERIKSA} (${ringkasGalat(err)})`;
    buangRahasia(p);
    log(`🛑 [PERIKSA] ref=${p.ref} → ${p.alasan}`);
  }

  function terapkan(p, data) {
    if (data.total) p.total = data.total;
    const { status, alasan, sn } = klasifikasiPesanan(data);
    if (sn) p.sn = sn;
    if (status !== "PROCESSING") return tamat(p, status, alasan);
    if (alasan && alasan !== p.alasan) log(`⚠️  [PESANAN] ref=${p.ref} #${p.publicId} → ${alasan}`);
    p.alasan = alasan;
  }

  async function beli(p) {
    const umur = sekarang() - p.dibuat;
    const lewatBatas = umur >= MENYERAH_MS;
    if (umur >= BASI_MS) {
      const sebab = p.alasan ? ` (terakhir: ${p.alasan})` : "";
      if (p.ragu) perluDiperiksa(p, `tidak ada jawaban pasti selama 30 menit${sebab}`);
      else tamat(p, "FAILED", `Tidak berhasil dipesan selama 30 menit, belum ada yang dibeli${sebab}`);
      return simpan();
    }
    if (!p.isi) {
      try {
        p.isi = await susunIsiPesanan(bot, { ref: p.ref, ...p.order });
      } catch (err) {
        // Belum ada yang dikirim ke RierBux, jadi menyerah di sini pasti belum terbeli.
        if (err.pasti || lewatBatas) tamat(p, "FAILED", ringkasGalat(err));
        else tundaUlang(p, err);
        return simpan();
      }
    }

    // Disimpan SEBELUM dikirim: isi yang dikirim ulang setelah restart harus sama persis, dan kalau
    // bot mati di tengah jalan pesanannya harus dianggap mungkin sudah jadi.
    const raguSebelumnya = Boolean(p.ragu);
    p.ragu = true;
    simpan();

    let data;
    try {
      data = await bot.buatPesananV1(p.isi, p.ref);
    } catch (err) {
      // Hanya kode dari RierBux yang berupa teks; batas waktu fetch memakai code angka (23).
      if (typeof err.code !== "string" || err.status === 500) {
        tundaUlang(p, err); // tanpa jawaban yang jelas: tetap ragu
      } else if (err.code === "rate_limited") {
        p.ragu = raguSebelumnya;
        tundaUlang(p, err, err.retryAfterMs);
      } else if (err.code === "roblox_unavailable" && !lewatBatas) {
        p.ragu = false;
        tundaUlang(p, err);
      } else if (err.code === "price_changed" && (p.ubahHarga || 0) < 3) {
        p.ubahHarga = (p.ubahHarga || 0) + 1;
        delete p.isi;
        p.ragu = false;
        tundaUlang(p, err);
      } else if (err.code === "idempotency_key_reused" || (raguSebelumnya && KODE_AKSES.has(err.code))) {
        perluDiperiksa(p, err);
      } else {
        const izin = err.code === "forbidden" ? "API key RierBux belum punya izin \"Bisa bikin pesanan\". " : "";
        tamat(p, "FAILED", izin + ringkasGalat(err));
      }
      return simpan();
    }

    p.publicId = data.id;
    p.tahap = "dibeli";
    p.lagiPada = sekarang() + CEK_STATUS_MS;
    p.alasan = "";
    buangRahasia(p);
    simpan(); // nomor RB aman di disk sebelum langkah lain yang bisa gagal
    log(`🛒 [DIBELI] ref=${p.ref} | #${p.publicId} | ${data.total} RC`);
    p.saldo = await bot.getBalance().then((b) => String(b.riercoins), () => undefined);
    terapkan(p, data);
    simpan();
  }

  async function cekStatus(p) {
    p.lagiPada = sekarang() + CEK_STATUS_MS;
    try {
      terapkan(p, (await bot.fetchV1(`/api/v1/orders/${encodeURIComponent(p.publicId)}`)).data || {});
    } catch (err) {
      return log(`⚠️  [CEK STATUS] ref=${p.ref} #${p.publicId}: ${ringkasGalat(err)}`);
    }
    simpan();
  }

  /** Satu putaran: beli yang antre, cek status yang sudah dibeli. */
  async function langkah() {
    if (sibuk) return;
    sibuk = true;
    try {
      for (const p of [...daftar.values()]) {
        if (p.tahap === "selesai") {
          if (sekarang() - p.selesaiPada > SIMPAN_SELESAI_MS) {
            daftar.delete(p.ref);
            simpan();
          }
          continue;
        }
        if (p.lagiPada > sekarang()) continue;
        if (p.tahap === "antre") await beli(p);
        else if (p.tahap === "dibeli") await cekStatus(p);
      }
    } finally {
      sibuk = false;
    }
  }

  /** Tulis perubahan ke Google Sheet. Yang gagal dicoba lagi di putaran berikutnya. */
  async function catatSheet() {
    if (!sheet || mencatat) return;
    mencatat = true;
    try {
      for (const p of [...daftar.values()]) {
        const r = ringkas(p);
        const versi = `${r.status}|${r.t_id}|${r.catatan}`;
        if (p.tahap === "antre" || p.tercatat === versi) continue;
        try {
          if (!p.barisAda) {
            const { zone_id, ...kolom } = p.order; // zone_id bisa berisi password
            await sheet("order", { ref: p.ref, ...kolom });
            p.barisAda = true;
            simpan();
          }
          await sheet("result", {
            ref: p.ref, status: r.status, t_id: r.t_id, trx_id: r.t_id, sn: r.sn, amount: r.amount, ending_balance: r.ending_balance,
            product: p.order.product || "", item: p.order.item || "", player_id: p.order.user_id || "",
            order_url: r.t_id ? `${bot.baseUrl}/orders/${r.t_id}` : "", error: r.error || r.catatan,
          });
          p.tercatat = versi;
          delete p.saldo; // saldo saat membeli, basi untuk catatan berikutnya
          simpan();
        } catch (err) {
          log(`⚠️  [CATATAN SHEET] ref=${p.ref}: ${ringkasGalat(err)}, dicoba lagi nanti`);
          if (err.jawabanTidakSampai) return; // Sheet-nya mati, yang lain pasti ikut gagal
          if (/ref tidak ditemukan/.test(err.message)) {
            p.barisAda = false; // barisnya dihapus dari Sheet: buat lagi di putaran berikutnya
            simpan();
          }
        }
      }
    } finally {
      mencatat = false;
    }
  }

  return {
    terima,
    langkah,
    catatSheet,
    punya: (ref) => daftar.has(ref),
    lihat: (refs) => refs.map((ref) => daftar.get(ref)).filter(Boolean).map(ringkas),
    berjalan: () => [...daftar.values()].filter((p) => p.tahap !== "selesai").length,
  };
}

/**
 * Satu folder antrean hanya boleh dipegang satu bot. Saat deploy, container baru menyala sebelum yang
 * lama mati; tanpa kunci ini keduanya saling menimpa daftar pesanan. Panggil SEBELUM buatMesinPesanan.
 * Kunci yang detaknya berhenti `basiMs` dianggap milik bot yang sudah mati.
 * @returns fungsi pelepas kunci (sinkron, aman dipanggil dari process "exit")
 */
async function kunciAntrean({ dir, jedaMs = 1_000, detakMs = 5_000, basiMs = 30_000, log = console.log, tersingkir = () => process.exit(1) }) {
  const berkas = path.join(dir, NAMA_KUNCI);
  const id = crypto.randomUUID();
  const milikKita = () => {
    try {
      return fs.readFileSync(berkas, "utf8") === id;
    } catch {
      return false;
    }
  };
  fs.mkdirSync(dir, { recursive: true });
  for (let menunggu = false; ; ) {
    try {
      fs.writeFileSync(berkas, id, { flag: "wx" });
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    }
    try {
      if (Date.now() - fs.statSync(berkas).mtimeMs > basiMs) {
        fs.unlinkSync(berkas);
        continue;
      }
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
      continue; // baru saja dilepas
    }
    if (!menunggu) log("⏳ [PESANAN] Bot lain masih memegang antrean, menunggu dilepas...");
    menunggu = true;
    await new Promise((r) => setTimeout(r, jedaMs));
  }
  const detak = setInterval(() => {
    if (milikKita()) return fs.utimesSync(berkas, new Date(), new Date());
    clearInterval(detak);
    log("🛑 [PESANAN] Antrean diambil alih bot lain, berhenti");
    tersingkir();
  }, detakMs);
  detak.unref();
  return () => {
    clearInterval(detak);
    if (milikKita()) fs.unlinkSync(berkas);
  };
}

module.exports = { buatMesinPesanan, klasifikasiPesanan, kunciAntrean };
