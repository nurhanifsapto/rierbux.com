// Uji pembelian lewat API resmi RierBux (pesanan.js). RierBux dan Google Sheet ditiru server lokal.
const test = require("node:test");
const assert = require("node:assert");
const http = require("http"), fs = require("fs"), os = require("os"), path = require("path");

const dirSesi = fs.mkdtempSync(path.join(os.tmpdir(), "rbp-"));
process.env.RIERBUX_DATA_DIR = dirSesi;
delete process.env.RIERBUX_API_KEY;
const { RierBuxBot } = require("./rierbux.js");
const { buatMesinPesanan, klasifikasiPesanan, kunciAntrean } = require("./pesanan.js");
test.after(() => fs.rmSync(dirSesi, { recursive: true, force: true }));

const ITEM = {
  id: 1570, name: "100 Juta Cash", variation: "Cash", product: { slug: "drag-drive-simulator", name: "Drag Drive Simulator" },
  deliveryMethod: "gift-in-game", unitPrice: 10000, price: 9700, discounts: { item: 0, membershipBasisPoints: 300 }, available: true,
};
const pesananV1 = (ubah = {}, ubahItem = {}) => ({
  id: "RB-UJI1", paymentStatus: "paid", total: 9700,
  items: [{ id: 1, item: "100 Juta Cash", status: "pending", failureReason: null, privateServer: null, retry: null, refundedToRiercoins: false, ...ubahItem }], ...ubah,
});
const ORDER = { ref: "TRXOD-1#1", order_ref: "TRXOD-1", product_id: "Drag Drive Simulator (Join Server)", item_code: "drag-drive-simulator__1570", product: "Drag Drive Simulator", item: "100 Juta Cash", user_id: "vocblanja", zone_id: "" };
const galat = (status, code) => ({ status, body: { error: { code, message: `pesan ${code}` } } });

/** RierBux tiruan: menyimpan pesanan per Idempotency-Key seperti aslinya. */
async function siapkan(t, { produk = [ITEM], dir } = {}) {
  const s = { post: [], jadi: new Map(), jawabPost: null, pesanan: pesananV1(), produk, sheet: [], sheetMati: false, jam: 1_800_000_000_000, private: null };
  const srv = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", async () => {
      const u = new URL(req.url, "http://x");
      const kirim = (status, body, h = {}) => { res.writeHead(status, { "content-type": "application/json", ...h }); res.end(JSON.stringify(body)); };
      if (req.method === "POST" && u.pathname === "/api/v1/orders") {
        const key = req.headers["idempotency-key"], isi = JSON.parse(b);
        s.post.push({ key, isi, auth: req.headers.authorization });
        const j = s.jawabPost ? await s.jawabPost({ key, isi, ke: s.post.length }) : null;
        if (j?.tolak) return kirim(j.tolak.status, j.tolak.body, j.tolak.headers);
        if (!s.jadi.has(key)) s.jadi.set(key, isi); // baru di sini saldonya terpotong
        if (j?.putus) return req.socket.destroy();
        return kirim(200, { data: s.pesanan });
      }
      if (u.pathname === "/api/v1/products") {
        const cocok = s.produk.filter((p) => p.product.slug === u.searchParams.get("product"));
        return kirim(200, { data: { products: cocok, pagination: { hasNextPage: false } } });
      }
      if (u.pathname.startsWith("/api/v1/private-servers/")) return kirim(200, { data: s.private });
      if (u.pathname === "/api/v1/riercoins") return kirim(200, { data: { riercoins: 500000 } });
      if (u.pathname.startsWith("/api/v1/orders/")) return kirim(200, { data: s.pesanan });
      kirim(404, {});
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => { srv.close(); srv.closeAllConnections(); });
  s.dir = dir || fs.mkdtempSync(path.join(dirSesi, "d-"));
  s.bot = new RierBuxBot({ baseUrl: `http://127.0.0.1:${srv.address().port}`, apiKey: "rb_uji", readRetryDelaysMs: [] });
  s.mesin = () => buatMesinPesanan({
    bot: s.bot, dir: s.dir, sekarang: () => s.jam, log: () => {},
    sheet: async (action, isi) => { if (s.sheetMati) throw new Error("sheet mati"); s.sheet.push({ action, ...isi }); return { ok: true, row: 5 }; },
  });
  return s;
}
const maju = async (s, m, kali = 6) => { for (let i = 0; i < kali; i++) { await m.langkah(); s.jam += 130_000; } };

test("pesanan dibeli lewat API dengan ref sebagai Idempotency-Key", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  assert.strictEqual(m.terima(ORDER).status, "PROCESSING");
  await m.langkah();
  assert.strictEqual(s.post.length, 1);
  assert.strictEqual(s.post[0].key, "TRXOD-1#1");
  assert.strictEqual(s.post[0].auth, "Bearer rb_uji");
  assert.deepStrictEqual(s.post[0].isi, { items: [{ productItemId: 1570, quantity: 1, inputs: { robloxUsername: "vocblanja" } }], expectedTotal: 9700 });
  const [r] = m.lihat(["TRXOD-1#1"]);
  assert.deepStrictEqual([r.status, r.t_id, r.amount, r.ending_balance], ["PROCESSING", "RB-UJI1", "9700", "500000"]);
});

test("jawaban hilang setelah terbeli: dikirim ulang dengan key dan isi sama, terbeli sekali", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  s.jawabPost = ({ ke }) => (ke === 1 ? { putus: true } : null);
  m.terima(ORDER);
  await m.langkah();
  assert.strictEqual(m.lihat(["TRXOD-1#1"])[0].status, "PROCESSING", "jawaban hilang bukan berarti gagal");
  await maju(s, m, 2);
  assert.strictEqual(s.post.length, 2);
  assert.deepStrictEqual(s.post[1], s.post[0]);
  assert.strictEqual(s.jadi.size, 1);
  assert.strictEqual(m.lihat(["TRXOD-1#1"])[0].t_id, "RB-UJI1");
});

test("bot restart setelah jawaban hilang: lanjut dengan key dan isi yang sama walau harga berubah", async (t) => {
  const s = await siapkan(t);
  s.jawabPost = ({ ke }) => (ke === 1 ? { putus: true } : null);
  const m1 = s.mesin();
  m1.terima(ORDER);
  await m1.langkah();
  s.produk = [{ ...ITEM, unitPrice: 20000 }];
  s.jam += 130_000;
  const m2 = s.mesin();
  await m2.langkah();
  assert.deepStrictEqual(s.post[1], s.post[0]);
  assert.strictEqual(m2.lihat(["TRXOD-1#1"])[0].t_id, "RB-UJI1");
});

test("ref yang sama dikirim dua kali tetap satu pembelian", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  m.terima(ORDER); m.terima(ORDER);
  await maju(s, m, 2);
  assert.strictEqual(m.terima(ORDER).t_id, "RB-UJI1");
  await maju(s, m, 2);
  assert.strictEqual(s.post.length, 1);
});

test("ditolak RierBux = gagal pasti, tidak dikirim ulang", async (t) => {
  for (const [status, code] of [[402, "insufficient_riercoins"], [409, "out_of_stock"], [409, "item_unavailable"], [400, "bad_request"], [403, "forbidden"]]) {
    const s = await siapkan(t), m = s.mesin();
    s.jawabPost = () => ({ tolak: galat(status, code) });
    m.terima(ORDER);
    await maju(s, m, 3);
    const [r] = m.lihat(["TRXOD-1#1"]);
    assert.strictEqual(r.status, "FAILED", code);
    assert.match(r.error, new RegExp(code === "forbidden" ? "Bisa bikin pesanan" : `pesan ${code}`));
    assert.strictEqual(s.post.length, 1, code);
  }
});

test("penolakan izin setelah jawaban hilang tidak boleh disimpulkan gagal", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  s.jawabPost = ({ ke }) => (ke === 1 ? { putus: true } : { tolak: galat(401, "invalid_api_key") });
  m.terima(ORDER);
  await maju(s, m, 3);
  const [r] = m.lihat(["TRXOD-1#1"]);
  assert.strictEqual(r.status, "PROCESSING");
  assert.match(r.catatan, /mungkin sudah terbeli/i);
});

test("Idempotency-Key terpakai pesanan lain: diperiksa manusia, bukan gagal", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  s.jawabPost = () => ({ tolak: galat(409, "idempotency_key_reused") });
  m.terima(ORDER);
  await maju(s, m, 3);
  const [r] = m.lihat(["TRXOD-1#1"]);
  assert.deepStrictEqual([r.status, s.post.length], ["PROCESSING", 1]);
  assert.match(r.catatan, /mungkin sudah terbeli/i);
});

test("kena batas request: menunggu Retry-After lalu dibeli", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  s.jawabPost = ({ ke }) => (ke === 1 ? { tolak: { ...galat(429, "rate_limited"), headers: { "retry-after": "40" } } } : null);
  m.terima(ORDER);
  await m.langkah();
  s.jam += 30_000; await m.langkah();
  assert.strictEqual(s.post.length, 1, "belum waktunya");
  s.jam += 11_000; await m.langkah();
  assert.strictEqual(m.lihat(["TRXOD-1#1"])[0].t_id, "RB-UJI1");
});

test("harga naik di antara cek harga dan pesan: harga dibaca ulang", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  s.jawabPost = ({ isi }) => (isi.expectedTotal < 11640 ? { tolak: galat(409, "price_changed") } : null);
  m.terima(ORDER);
  await m.langkah();
  s.produk = [{ ...ITEM, unitPrice: 12000 }];
  await maju(s, m, 2);
  assert.deepStrictEqual(s.post.map((p) => p.isi.expectedTotal), [9700, 11640]);
  assert.strictEqual(m.lihat(["TRXOD-1#1"])[0].t_id, "RB-UJI1");
});

test("Roblox gangguan terus: menyerah setelah 10 menit tanpa pembelian", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  s.jawabPost = () => ({ tolak: galat(503, "roblox_unavailable") });
  m.terima(ORDER);
  await m.langkah();
  assert.strictEqual(m.lihat(["TRXOD-1#1"])[0].status, "PROCESSING");
  await maju(s, m, 8);
  assert.strictEqual(m.lihat(["TRXOD-1#1"])[0].status, "FAILED");
  assert.strictEqual(s.jadi.size, 0);
});

test("bot lama mati: pesanan basi tidak dibeli lagi, yang sempat dikirim diperiksa manusia", async (t) => {
  const s = await siapkan(t);
  s.mesin().terima(ORDER);
  s.jam += 31 * 60_000;
  const m = s.mesin();
  await m.langkah();
  assert.match(m.lihat([ORDER.ref])[0].error, /30 menit.*belum ada yang dibeli/);
  assert.strictEqual(s.post.length, 0);

  const s2 = await siapkan(t), m2 = s2.mesin();
  s2.jawabPost = () => ({ putus: true });
  m2.terima(ORDER);
  await m2.langkah();
  s2.jam += 31 * 60_000;
  await m2.langkah();
  assert.strictEqual(s2.post.length, 1, "tidak dikirim lagi");
  assert.match(m2.lihat([ORDER.ref])[0].catatan, /mungkin sudah terbeli/i);
});

test("bot mati tepat saat memesan: dianggap mungkin sudah terbeli", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  m.terima(ORDER);
  let isiDisk;
  s.jawabPost = () => { isiDisk ||= fs.readFileSync(path.join(s.dir, "pesanan-api.json"), "utf8"); return null; };
  await m.langkah();
  fs.writeFileSync(path.join(s.dir, "pesanan-api.json"), isiDisk); // keadaan disk saat proses mati
  s.jawabPost = () => ({ tolak: galat(403, "forbidden") });
  const m2 = s.mesin();
  await m2.langkah();
  assert.strictEqual(m2.lihat([ORDER.ref])[0].status, "PROCESSING");
  assert.match(m2.lihat([ORDER.ref])[0].catatan, /mungkin sudah terbeli/i);
});

test("isi pesanan mengikuti cara kirim item", async (t) => {
  const kasus = [
    [{ ...ITEM, id: 9, deliveryMethod: "robux-transfer", unitPrice: 133, discounts: { item: 0, membershipBasisPoints: 300 }, product: { slug: "robux-transfer" } },
      { item_code: "robux-transfer__9__500" }, { productItemId: 9, quantity: 500, inputs: { robloxUsername: "vocblanja", parentApprovalAcknowledged: true } }, 64505],
    [{ ...ITEM, id: 5175, deliveryMethod: "robux-instan", product: { slug: "robux-instan" } },
      { item_code: "robux-instan__5175", zone_id: "Password: rahasia123\nBackup: 1, 2" }, { productItemId: 5175, quantity: 1, inputs: { robloxUsername: "vocblanja", robloxPassword: "rahasia123" } }, 9700],
    [{ ...ITEM, id: 7, deliveryMethod: "item-in-game", discounts: { item: 1000, membershipBasisPoints: 0 }, product: { slug: "sols-rng" } },
      { item_code: "sols-rng__7" }, { productItemId: 7, quantity: 1, inputs: {} }, 9000],
    [{ ...ITEM, id: 1, deliveryMethod: "robux-5-hari", unitPrice: 100, product: { slug: "robux-5-hari" } },
      { item_code: "robux-5-hari__1", zone_id: "1000:1234567" }, { productItemId: 1, quantity: 1000, inputs: { robloxUsername: "vocblanja", gamePassId: 1234567 } }, 97000],
  ];
  for (const [item, ubah, baris, total] of kasus) {
    const s = await siapkan(t, { produk: [item] }), m = s.mesin();
    m.terima({ ...ORDER, ...ubah });
    await m.langkah();
    assert.deepStrictEqual(s.post[0]?.isi, { items: [baris], expectedTotal: total }, item.deliveryMethod);
  }
});

test("private server dipesan dari place ID dan linknya jadi SN", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  s.private = { placeId: 99, name: "Game", productItemId: 321, unitPrice: 5000, price: 5000, discounts: { item: 0, membershipBasisPoints: 0 }, available: true };
  m.terima({ ...ORDER, product_id: "Private Server", item_code: "private-server__321", user_id: "99" });
  await m.langkah();
  assert.deepStrictEqual(s.post[0].isi, { items: [{ productItemId: 321, quantity: 1, inputs: {} }], expectedTotal: 5000 });
  s.pesanan = pesananV1({}, { status: "delivered", privateServer: { link: "https://roblox.com/share?x=1" } });
  s.jam += 60_000; await m.langkah();
  const [r] = m.lihat([ORDER.ref]);
  assert.deepStrictEqual([r.status, r.sn], ["SUCCESS", "https://roblox.com/share?x=1"]);
});

test("RierBux tidak menjawab sampai batas waktu: tetap ragu, bukan gagal", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  const asli = s.bot.buatPesananV1.bind(s.bot);
  s.bot.buatPesananV1 = (isi, key) => asli(isi, key, { timeoutMs: 50 });
  s.jawabPost = ({ ke }) => (ke === 1 ? new Promise((r) => setTimeout(r, 400)) : null);
  m.terima(ORDER);
  await m.langkah();
  assert.strictEqual(m.lihat([ORDER.ref])[0].status, "PROCESSING");
  await maju(s, m, 2);
  assert.deepStrictEqual([s.post.length, s.jadi.size, m.lihat([ORDER.ref])[0].t_id], [2, 1, "RB-UJI1"]);
});

test("permintaan baca yang menggantung diputus supaya pesanan lain tidak tertahan", async (t) => {
  const srv = http.createServer(() => {});
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  t.after(() => { srv.close(); srv.closeAllConnections(); });
  const bot = new RierBuxBot({ baseUrl: `http://127.0.0.1:${srv.address().port}`, apiKey: "rb_uji", readRetryDelaysMs: [], readTimeoutMs: 50 });
  await assert.rejects(bot.fetchV1("/api/v1/riercoins"));
});

test("Place ID pembeli mengarah ke game lain: ditolak, tidak dibeli", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  s.private = { placeId: 77, name: "Game mahal", productItemId: 5555, unitPrice: 750000, discounts: { item: 0, membershipBasisPoints: 0 } };
  m.terima({ ...ORDER, item_code: "private-server__812", user_id: "77" });
  await m.langkah();
  const [r] = m.lihat([ORDER.ref]);
  assert.strictEqual(r.status, "FAILED");
  assert.match(r.error, /812/);
  assert.strictEqual(s.post.length, 0);
});

test("baris Sheet yang hilang dibuat ulang dan tidak menahan catatan pesanan lain", async (t) => {
  const s = await siapkan(t);
  const baris = new Set(["lain"]), catatan = [];
  let tolakRef = null;
  const m = buatMesinPesanan({
    bot: s.bot, dir: s.dir, sekarang: () => s.jam, log: () => {},
    sheet: async (action, isi) => {
      if (isi.ref === tolakRef) throw new Error("isi ditolak");
      if (action === "order") { baris.add(isi.ref); return { ok: true }; }
      if (!baris.has(isi.ref)) throw new Error("ref tidak ditemukan di sheet");
      catatan.push(isi.ref);
    },
  });
  m.terima({ ...ORDER, ref: "hilang" }, { barisAda: true });
  m.terima({ ...ORDER, ref: "tolak" });
  m.terima({ ...ORDER, ref: "lain" }, { barisAda: true });
  tolakRef = "tolak";
  await m.langkah(); await m.catatSheet();
  assert.deepStrictEqual(catatan, ["lain"]);
  await m.catatSheet();
  assert.deepStrictEqual(catatan, ["lain", "hilang"]);
});

test("saldo hanya dicatat sekali, tidak menimpa saldo yang lebih baru", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  m.terima(ORDER, { barisAda: true });
  await m.langkah(); await m.catatSheet();
  s.pesanan = pesananV1({}, { status: "delivered" });
  s.jam += 60_000; await m.langkah(); await m.catatSheet();
  assert.deepStrictEqual(s.sheet.map((x) => x.ending_balance), ["500000", ""]);
});

test("pesanan yang belum terbeli memberi tahu kenapa masih ditunda", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  s.jawabPost = () => ({ tolak: galat(503, "roblox_unavailable") });
  m.terima(ORDER);
  await m.langkah();
  const [r] = m.lihat([ORDER.ref]);
  assert.deepStrictEqual([r.tahap, r.catatan], ["antre", ""]);
  assert.match(r.tunda, /roblox_unavailable/);
});

test("item tidak ada di RierBux atau password kosong: gagal tanpa memesan", async (t) => {
  const s = await siapkan(t, { produk: [] }), m = s.mesin();
  m.terima(ORDER);
  await m.langkah();
  assert.match(m.lihat([ORDER.ref])[0].error, /tidak ditemukan/);
  const s2 = await siapkan(t, { produk: [{ ...ITEM, id: 5175, deliveryMethod: "robux-instan", product: { slug: "robux-instan" } }] }), m2 = s2.mesin();
  m2.terima({ ...ORDER, item_code: "robux-instan__5175" });
  await m2.langkah();
  assert.match(m2.lihat([ORDER.ref])[0].error, /[Pp]assword/);
  assert.strictEqual(s.post.length + s2.post.length, 0);
});

test("password Roblox dihapus dari berkas begitu pesanan jadi dan tidak pernah ke Sheet", async (t) => {
  const s = await siapkan(t, { produk: [{ ...ITEM, id: 5175, deliveryMethod: "robux-instan", product: { slug: "robux-instan" } }] }), m = s.mesin();
  m.terima({ ...ORDER, item_code: "robux-instan__5175", zone_id: "Password: rahasia123" });
  await m.langkah(); await m.catatSheet();
  assert.ok(s.sheet.length > 0);
  assert.ok(!JSON.stringify(s.sheet).includes("rahasia123"));
  for (const f of fs.readdirSync(s.dir)) assert.ok(!fs.readFileSync(path.join(s.dir, f), "utf8").includes("rahasia123"), f);
  assert.ok(!JSON.stringify(m.lihat([ORDER.ref])).includes("rahasia123"));
});

test("Sheet cuma catatan: mati pun pesanan tetap dibeli, lalu dicatat menyusul", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  s.sheetMati = true;
  m.terima(ORDER);
  await m.langkah(); await m.catatSheet();
  assert.strictEqual(s.post.length, 1);
  s.sheetMati = false; s.jam += 120_000;
  s.pesanan = pesananV1({}, { status: "delivered" });
  await m.langkah(); await m.catatSheet();
  assert.deepStrictEqual(s.sheet.map((x) => [x.action, x.status, x.t_id]), [["order", undefined, undefined], ["result", "SUCCESS", "RB-UJI1"]]);
  await m.catatSheet();
  assert.strictEqual(s.sheet.length, 2, "tidak dicatat dua kali");
});

test("pesanan dari Sheet tidak menulis baris baru", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  m.terima(ORDER, { barisAda: true });
  await m.langkah(); await m.catatSheet();
  assert.deepStrictEqual(s.sheet.map((x) => [x.action, x.status]), [["result", "PROCESSING"]]);
});

test("status item menentukan hasil", () => {
  const k = (item, ubah) => { const r = klasifikasiPesanan(pesananV1(ubah, item)); return [r.status, r.alasan]; };
  assert.deepStrictEqual(k({ status: "pending" }), ["PROCESSING", ""]);
  assert.deepStrictEqual(k({ status: "delivered" }), ["SUCCESS", ""]);
  assert.deepStrictEqual(k({ status: "canceled", refundedToRiercoins: true }), ["FAILED", "Status item di RierBux: canceled, dana balik ke RierCoins"]);
  assert.match(k({ status: "canceled" })[1], /belum terlihat balik/);
  assert.strictEqual(k({ status: "void" }, { paymentStatus: "expired" })[0], "FAILED");
  // failed = uang masih di RierBux dan item masih bisa dikirim: bukan hasil akhir.
  const [st, alasan] = k({ status: "failed", failureReason: "Penerima belum join", retry: { canRetry: true } });
  assert.strictEqual(st, "PROCESSING");
  assert.match(alasan, /Penerima belum join/);
});

// Deploy menyalakan bot baru sebelum mematikan yang lama; keduanya memakai folder antrean yang sama.
test("bot baru menunggu bot lama melepas antrean", async (t) => {
  const s = await siapkan(t), opsi = { dir: s.dir, jedaMs: 10, log: () => {} };
  const lepas = await kunciAntrean(opsi);
  let masuk = false;
  const kedua = kunciAntrean(opsi).then((l) => { masuk = true; return l; });
  await new Promise((r) => setTimeout(r, 80));
  assert.strictEqual(masuk, false);
  lepas();
  (await kedua)();
  assert.ok(!fs.existsSync(path.join(s.dir, "pesanan-api.lock")));
});

test("kunci dari bot yang mati mendadak diambil alih, pemegang lama tidak ikut menghapusnya", async (t) => {
  const s = await siapkan(t), berkas = path.join(s.dir, "pesanan-api.lock");
  let tersingkir = 0;
  const lepasLama = await kunciAntrean({ dir: s.dir, jedaMs: 10, detakMs: 30, log: () => {}, tersingkir: () => { tersingkir += 1; } });
  fs.writeFileSync(berkas, "bot-lain");
  await new Promise((r) => setTimeout(r, 120));
  assert.strictEqual(tersingkir, 1, "pemegang yang kuncinya direbut harus berhenti");
  lepasLama();
  assert.ok(fs.existsSync(berkas));
  fs.utimesSync(berkas, new Date(0), new Date(0));
  (await kunciAntrean({ dir: s.dir, jedaMs: 10, log: () => {} }))();
  assert.ok(!fs.existsSync(berkas));
});

test("berkas antrean rusak disisihkan, bukan ditimpa", async (t) => {
  const s = await siapkan(t);
  fs.writeFileSync(path.join(s.dir, "pesanan-api.json"), "{rusak");
  const m = s.mesin();
  m.terima(ORDER);
  assert.ok(fs.readdirSync(s.dir).some((f) => f.startsWith("pesanan-api.json.rusak-")));
});

test("pesanan selesai dibuang dari berkas setelah 30 hari, yang berjalan tidak", async (t) => {
  const s = await siapkan(t), m = s.mesin();
  m.terima(ORDER);
  await m.langkah(); await m.catatSheet();
  s.jam += 40 * 86400_000; await m.langkah();
  assert.ok(m.punya(ORDER.ref), "masih diproses");
  s.pesanan = pesananV1({}, { status: "delivered" });
  s.jam += 60_000; await m.langkah(); await m.catatSheet();
  s.jam += 31 * 86400_000; await m.langkah();
  assert.ok(!m.punya(ORDER.ref));
});

// ── Worker sungguhan: pintu HTTP untuk GerbangAPI + baris Sheet ──
async function jalankanWorker(t, s, { secret = "kunci-uji", pending = [] } = {}) {
  const { runWorker } = require("./webhook.js");
  const { createDashboardServer } = require("./dashboard.js");
  const panggilan = [];
  const sheet = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c));
    req.on("end", () => {
      const j = JSON.parse(b); panggilan.push(j);
      const jawab = j.action === "pending" ? { data: pending } : j.action === "processing" ? { data: [] } : j.action === "claim" ? { claimed: true } : { row: 7 };
      if (j.action === "claim") pending.length = 0;
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, ...jawab }));
    });
  });
  await new Promise((r) => sheet.listen(0, "127.0.0.1", r));
  const env = { GSHEET_WEBHOOK_URL: `http://127.0.0.1:${sheet.address().port}/exec`, GSHEET_SECRET: "s", DASHBOARD_SECRET: secret, POLL_INTERVAL_MS: "2000", RIERBUX_DATA_DIR: s.dir, HEALTH_PORT: "0", DASHBOARD_HOST: "127.0.0.1" };
  const asli = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  if (!secret) { delete process.env.DASHBOARD_SECRET; delete process.env.GSHEET_SECRET; }
  let status, dash;
  const jalan = runWorker(s.bot, {
    createDashboardServer: (bot, opsi) => { status = opsi.workerState; dash = createDashboardServer(bot, { ...opsi, port: 0, host: "127.0.0.1" }); return dash; },
    syncCatalog: async () => ({ total_items: 0, products: [] }), fmtWIB: () => "-",
  });
  while (!dash?.server.address()) await new Promise((r) => setTimeout(r, 10));
  t.after(async () => {
    status.running = false; await jalan;
    dash.server.close(); dash.server.closeAllConnections(); sheet.close(); sheet.closeAllConnections();
    for (const [k, v] of Object.entries(asli)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  });
  const url = `http://127.0.0.1:${dash.server.address().port}/api/pesanan`;
  return {
    panggilan, status, jalan,
    kirim: (isi, kunci = secret) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-api-key": kunci }, body: JSON.stringify(isi) }),
    lihat: async (...refs) => (await (await fetch(`${url}?${refs.map((r) => "ref=" + encodeURIComponent(r)).join("&")}`, { headers: { "x-api-key": secret } })).json()).pesanan,
  };
}
const tunggu = async (cek, pesan) => { for (let i = 0; i < 150; i++) { if (await cek()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(pesan); };

test("GerbangAPI mengirim pesanan langsung ke bot, Sheet hanya mencatat", async (t) => {
  const s = await siapkan(t), w = await jalankanWorker(t, s);
  assert.strictEqual((await w.kirim(ORDER, "salah")).status, 401);
  const res = await w.kirim(ORDER);
  assert.deepStrictEqual([res.status, (await res.json()).pesanan.status], [202, "PROCESSING"]);
  await tunggu(async () => (await w.lihat(ORDER.ref))[0]?.t_id === "RB-UJI1", "pesanan tidak dibeli");
  assert.deepStrictEqual((await w.lihat(ORDER.ref, "TIDAK-ADA#1")).map((p) => p.ref), [ORDER.ref]);
  await tunggu(() => w.panggilan.some((p) => p.action === "result" && p.t_id === "RB-UJI1"), "tidak dicatat ke Sheet");
  assert.ok(!w.panggilan.some((p) => p.action === "claim"));
  assert.strictEqual((await w.kirim({ ...ORDER, ref: "" })).status, 400);
});

test("baris PENDING di Sheet tetap dibeli lewat API, yang sudah diterima langsung dilewati", async (t) => {
  const s = await siapkan(t);
  s.mesin().terima(ORDER);
  const w = await jalankanWorker(t, s, { pending: [{ ...ORDER }, { ...ORDER, ref: "TRXOD-2#1" }] });
  await tunggu(() => s.post.length === 2, "pesanan Sheet tidak dibeli");
  assert.deepStrictEqual(s.post.map((p) => p.key).sort(), ["TRXOD-1#1", "TRXOD-2#1"]);
  assert.deepStrictEqual(w.panggilan.filter((p) => p.action === "claim").map((p) => p.ref), ["TRXOD-2#1"]);
});

test("bot yang sedang dimatikan menolak pesanan baru dan melepas antrean", async (t) => {
  const s = await siapkan(t), w = await jalankanWorker(t, s);
  const kunci = path.join(s.dir, "pesanan-api.lock");
  assert.ok(fs.existsSync(kunci));
  w.status.running = false;
  const res = await w.kirim(ORDER);
  assert.deepStrictEqual([res.status, (await res.json()).ok], [503, false]);
  await w.jalan;
  assert.ok(!fs.existsSync(kunci));
  assert.strictEqual(s.post.length, 0);
});

test("tanpa secret, pintu pesanan tertutup", async (t) => {
  const s = await siapkan(t), w = await jalankanWorker(t, s, { secret: "" });
  assert.strictEqual((await w.kirim(ORDER)).status, 503);
});
