// Uji tahan-banting antrean hasil + pemulihan klaim ragu (webhook.js).
const http=require("http"), fs=require("fs"), os=require("os"), path=require("path"), assert=require("assert");

let mode="gagal", diterima=[];
const srv=http.createServer((req,res)=>{
  let b=""; req.on("data",c=>b+=c);
  req.on("end",()=>{
    const j=JSON.parse(b||"{}");
    if(mode==="gagal"){ res.writeHead(500,{"content-type":"application/json"}); return res.end(JSON.stringify({ok:false,error:"meledak"})); }
    diterima.push(j);
    res.writeHead(200,{"content-type":"application/json"}); res.end(JSON.stringify({ok:true,row:9}));
  });
});

(async()=>{
  await new Promise(r=>srv.listen(0,"127.0.0.1",r));
  const port=srv.address().port;
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"rbq-"));
  process.env.GSHEET_WEBHOOK_URL=`http://127.0.0.1:${port}/exec`;
  process.env.GSHEET_SECRET="rahasia-uji";
  process.env.RIERBUX_DATA_DIR=dir;
  delete process.env.WEBHOOK_CALLBACK_URL;

  const w=require("./webhook.js");

  // 1) Bridge mati total -> hasil TIDAK boleh hilang, harus mendarat di disk.
  await w.reportResultToSheet({
    ref:"TRXOD-UJI#1", status:"SUCCESS",
    order:{publicId:"RB-UJICOBA123", product:"throw-a-coin", itemName:"Double Throw", roblox:{username:"yas123ags2"}, expectedTotal:5900},
    endingBalance:280853,
  });
  let antre=w.bacaHasilTertunda();
  assert.strictEqual(antre.length,1,"hasil yang gagal kirim harus terantre di disk");
  assert.strictEqual(antre[0].ref,"TRXOD-UJI#1");
  assert.strictEqual(antre[0].t_id,"RB-UJICOBA123","Order ID RB-... wajib ikut terantre");
  assert.ok(fs.existsSync(path.join(dir,"hasil-tertunda.json")),"file antrean harus ada di RIERBUX_DATA_DIR");
  console.log("✓ hasil gagal-kirim tersimpan ke disk, tidak hilang");

  // 2) Satu ref tidak boleh menumpuk jadi banyak entri.
  await w.reportResultToSheet({ref:"TRXOD-UJI#1",status:"SUCCESS",order:{publicId:"RB-UJICOBA123"}});
  assert.strictEqual(w.bacaHasilTertunda().length,1,"satu ref = satu entri");
  console.log("✓ antrean tidak menggandakan ref yang sama");

  // 3) Bridge pulih -> antrean terkuras dan benar-benar terkirim sebagai action 'result'.
  mode="ok";
  const terkirim=await w.kurasHasilTertunda();
  assert.strictEqual(terkirim,1,"harus terkirim 1 hasil tertunda");
  assert.strictEqual(w.bacaHasilTertunda().length,0,"antrean harus kosong setelah terkirim");
  assert.strictEqual(diterima.length,1);
  assert.strictEqual(diterima[0].action,"result");
  assert.strictEqual(diterima[0].ref,"TRXOD-UJI#1");
  assert.strictEqual(diterima[0].t_id,"RB-UJICOBA123");
  assert.ok(!("_antre_sejak" in diterima[0]),"penanda internal tidak boleh ikut terkirim");
  console.log("✓ antrean terkuras ke Sheet begitu bridge pulih");

  // 4) Error yang jawabannya tidak sampai harus bertanda, supaya claim bisa dipulihkan.
  srv.close();
  let tertandai=null;
  try { await w.callSheetBridge("claim",{ref:"TRXOD-UJI#2"}); }
  catch(e){ tertandai=e.jawabanTidakSampai===true; }
  assert.strictEqual(tertandai,true,"error transport wajib bertanda jawabanTidakSampai");
  console.log("✓ error transport bertanda jawabanTidakSampai (bahan pemulihan klaim)");

  // 5) Format Brand GerbangAPI bersih tanpa "-" slug + info Join Server / Tanpa Join,
  //    dan parseOrderSpec harus tetap mengambil slug kanonis dari item_code & menormalisasi nama bersih.
  assert.strictEqual(w.formatGerbangBrand({ slug: "fish-it", name: "Fish It!", needsJoinServer: true }), "Fish It! (Join Server)");
  assert.strictEqual(w.formatGerbangBrand({ slug: "blox-fruits", name: "Blox Fruits", needsJoinServer: false }), "Blox Fruits (Tanpa Join)");
  assert.strictEqual(w.formatGerbangBrand({ slug: "robux-5-hari", name: "robux-5-hari", needsJoinServer: null }), "Robux 5 Hari");
  assert.strictEqual(w.formatGerbangBrand({ slug: "robux-instan", name: "robux-instan", needsJoinServer: null }), "Robux Instan");
  assert.strictEqual(w.formatGerbangBrand({ slug: "robux-transfer", name: "robux-transfer", needsJoinServer: null }), "Robux Transfer");
  assert.strictEqual(w.formatGerbangBrand({ slug: "private-server", name: "private-server", needsJoinServer: null }), "Private Server");
  assert.strictEqual(w.formatGerbangBrand({ slug: "drag-drive-simulator", name: "drag-drive-simulator", needsJoinServer: true }), "Drag Drive Simulator (Join Server)");
  assert.strictEqual(w.formatGerbangBrand({ slug: "sols-rng", name: "Sol's RNG", needsJoinServer: null, caraKirim: "chat" }), "Sol's RNG (Chat Admin)");
  assert.strictEqual(w.formatGerbangBrand({ slug: "blox-fruits", name: "Blox Fruits (Chat Admin)", needsJoinServer: false }), "Blox Fruits (Tanpa Join)");
  assert.strictEqual(w.parseOrderSpec({ product_id: "Steal an Egg (Chat Admin)", item_code: "55", user_id: "vocblanja" }).slug, "steal-an-egg");

  const sp1 = w.parseOrderSpec({ product_id: "Drag Drive Simulator (Join Server)", item_code: "drag-drive-simulator__1570", user_id: "vocblanja" });
  assert.strictEqual(sp1.type, "product");
  assert.strictEqual(sp1.slug, "drag-drive-simulator");
  assert.strictEqual(sp1.itemId, 1570);

  const sp2 = w.parseOrderSpec({ product_id: "Blox Fruits (Tanpa Join)", item_code: "blox-fruits__42", user_id: "vocblanja" });
  assert.strictEqual(sp2.type, "product");
  assert.strictEqual(sp2.slug, "blox-fruits");
  assert.strictEqual(sp2.itemId, 42);

  const sp3 = w.parseOrderSpec({ product_id: "Robux 5 Hari", item_code: "robux-5-hari__1", user_id: "vocblanja", zone_id: "100" });
  assert.strictEqual(sp3.type, "robux-5d");
  assert.strictEqual(sp3.quantity, 100);

  const sp4 = w.parseOrderSpec({ product_id: "Robux Transfer", item_code: "100", user_id: "vocblanja" });
  assert.strictEqual(sp4.type, "robux-transfer");
  assert.strictEqual(sp4.quantity, 100);

  const sp5 = w.parseOrderSpec({ product_id: "drag-drive-simulator", item_code: "drag-drive-simulator__1570", user_id: "vocblanja" });
  assert.strictEqual(sp5.slug, "drag-drive-simulator");
  assert.strictEqual(sp5.itemId, 1570);
  console.log("✓ formatGerbangBrand & parseOrderSpec (brand bersih + legacy slug) lulus");

  // 6) Filter stok habis / nonaktif 1:1 (blox-fruits__354 Venom stock=0 tidak boleh masuk Katalog Sheet!)
  //    kecuali penutupan jam malam ("Toko lagi tutup") agar 2000+ item tidak kosong tiap malam.
  assert.strictEqual(w.isCatalogItemOrderable({ id: 354, stock: 0, available: false, unavailableReason: "Stok habis" }), false);
  assert.strictEqual(w.isCatalogItemOrderable({ id: 3431, stock: null, available: false, unavailableReason: "Nggak tersedia" }), false);
  assert.strictEqual(w.isCatalogItemOrderable({ id: 2611, stock: null, available: false, unavailableReason: "Belum bisa order" }), false);
  assert.strictEqual(w.isCatalogItemOrderable({ id: 100, stock: 0, available: true }), false);
  assert.strictEqual(w.isCatalogItemOrderable({ id: 101, stock: 0, available: true, isPreorder: true }), true);
  assert.strictEqual(w.isCatalogItemOrderable({ id: 102, stock: null, available: false, unavailableReason: "Toko lagi tutup" }), true);
  assert.strictEqual(w.isCatalogItemOrderable({ id: 103, stock: 0, available: false, unavailableReason: "Toko lagi tutup" }), false);
  assert.strictEqual(w.isCatalogItemOrderable({ id: 356, stock: null, available: true }), true);
  assert.strictEqual(w.isCatalogItemOrderable({ id: 356, stock: null, available: true }, { isActive: false }), false);

  const built1 = w.buildSheetCatalogRows({
    products: [
      {
        slug: "blox-fruits",
        name: "Blox Fruits",
        needsJoinServer: false,
        items: [
          { id: 354, name: "Venom", variation: "Permanent Fruits", price: 242550, stock: 0, available: false, unavailableReason: "Stok habis" },
          { id: 356, name: "Gas", variation: "Permanent Fruits", price: 247500, stock: null, available: true },
        ],
      },
    ],
  });
  assert.strictEqual(built1.rows.length, 1, "hanya Gas yang aktif");
  assert.strictEqual(built1.skipped, 1, "Venom harus dilewati");
  assert.strictEqual(built1.rows[0].item_code, "blox-fruits__356");

  const built2 = w.buildSheetCatalogRows({
    products: [
      {
        slug: "blox-fruits",
        name: "Blox Fruits",
        needsJoinServer: false,
        items: [
          { id: 354, name: "Venom", variation: "Permanent Fruits", price: 242550, stock: 5, available: true },
          { id: 356, name: "Gas", variation: "Permanent Fruits", price: 247500, stock: null, available: true },
        ],
      },
    ],
  });
  assert.strictEqual(built2.rows.length, 2, "begitu Venom restock harus otomatis masuk lagi");
  assert.notStrictEqual(built1.fingerprint, built2.fingerprint, "fingerprint wajib berubah saat stok/harga berubah");
  console.log("✓ filter 1:1 stok habis/nonaktif & fingerprint diff-sync lulus");

  // 7) Jam buka & status operasional (parseContactSchedule + buildStoreHoursSummary)
  const rb = require("./rierbux.js");
  const sch1 = rb.parseContactSchedule('...{\\"close\\":\\"21:00\\",\\"open\\":\\"12:00\\"}...');
  assert.deepStrictEqual({ open: sch1.open, close: sch1.close, label: sch1.label }, { open: "12:00", close: "21:00", label: "12:00–21:00 WIB" });
  const sch2 = rb.parseContactSchedule('{"open":"09:30","close":"22:30"}');
  assert.strictEqual(sch2.label, "09:30–22:30 WIB");
  const sch3 = rb.parseContactSchedule('Jam operasional harian: 12:00–21:00 WIB');
  assert.strictEqual(sch3.label, "12:00–21:00 WIB");
  assert.strictEqual(rb.parseContactSchedule('{"open":"99:99","close":"25:00"}'), null);

  const sumOffline = rb.buildStoreHoursSummary({
    status: { storeOpen: true, admin: { online: false, opensAtMs: 1798174800000 }, notice: { kind: "update", message: "Test" } },
    schedule: sch1,
    stock: {
      manual: { handlerId: "robux-manual", total: 1000, status: "ready", purchaseBlock: null },
      handlerStocks: [
        { handlerId: "robux-5d", total: 0, status: "unavailable", purchaseBlock: { reason: "schedule", opensAtMs: 1798174800000 } },
        { handlerId: "robux-transfer", total: 500, status: "ready", purchaseBlock: { reason: "paused", label: "Sedang istirahat", shortLabel: "Istirahat", opensAtMs: null } },
      ],
    },
    nowMs: 1798121280000,
  });
  assert.strictEqual(sumOffline.kind, "admin-offline");
  assert.strictEqual(sumOffline.admin.opensAtTimeWib, "12:00 WIB");
  assert.strictEqual(sumOffline.shortLabel, "Admin Offline · Buka 12:00 WIB");
  assert.strictEqual(sumOffline.blockedHandlers.length, 2);
  assert.strictEqual(sumOffline.blockedHandlers[0].blockLabel, "Buka 12:00 WIB");
  assert.strictEqual(sumOffline.blockedHandlers[1].blockLabel, "Sedang istirahat");
  assert.ok(sumOffline.metaSummary.includes("12:00–21:00 WIB"), "metaSummary harus memuat jadwal harian");

  const sumLive = rb.buildStoreHoursSummary({
    status: { storeOpen: true, admin: { online: true, opensAtMs: null } },
    schedule: sch1,
    stock: null,
  });
  assert.strictEqual(sumLive.kind, "live");
  assert.strictEqual(sumLive.shortLabel, "Buka · Admin Online");

  const sumClosed = rb.buildStoreHoursSummary({
    status: { storeOpen: false, admin: { online: false, opensAtMs: null } },
    schedule: sch1,
    stock: null,
  });
  assert.strictEqual(sumClosed.kind, "closed");
  assert.strictEqual(sumClosed.shortLabel, "Toko Tutup");
  console.log("✓ parseContactSchedule & buildStoreHoursSummary (live/offline/closed/purchaseBlock) lulus");

  // 8) Gangguan sesaat (502) saat MEMBACA rierbux.com tidak boleh langsung menggagalkan order,
  //    tapi POST (checkout/bayar) TIDAK boleh diulang otomatis: bisa belanja dua kali.
  const hit = {};
  let sisa502 = 0;
  const situs = http.createServer((req, res) => {
    const k = `${req.method} ${req.url.split("?")[0]}`;
    hit[k] = (hit[k] || 0) + 1;
    req.resume();
    if (req.url === "/hilang") { res.writeHead(404); return res.end("tidak ada"); }
    if (req.method === "POST" || sisa502 > 0) { sisa502 -= 1; res.writeHead(502); return res.end("Bad gateway"); }
    if (req.url.startsWith("/api/")) { res.writeHead(200, { "content-type": "application/json" }); return res.end('{"data":{"riercoins":7}}'); }
    res.writeHead(200, { "content-type": "text/html" }); res.end("<html>ok</html>");
  });
  await new Promise((r) => situs.listen(0, "127.0.0.1", r));
  const bot = new rb.RierBuxBot({
    baseUrl: `http://127.0.0.1:${situs.address().port}`,
    apiKey: "uji",
    sessionPath: path.join(dir, "sesi-uji.json"),
    actionCachePath: path.join(dir, "aksi-uji.json"),
    readRetryDelaysMs: [1, 1, 1],
  });

  sisa502 = 2;
  assert.strictEqual((await bot.fetchPageRsc("/topup/robux-instan")).status, 200, "502 sesaat harus pulih");
  assert.strictEqual(hit["GET /topup/robux-instan"], 3);
  sisa502 = 1;
  assert.strictEqual((await bot.fetchJson("/api/roblox/check-username")).status, 200);
  sisa502 = 1;
  assert.strictEqual((await bot.getBalance()).riercoins, 7);

  sisa502 = 99;
  await assert.rejects(bot.fetchPageRsc("/mati"), /Gagal memuat halaman \/mati \(HTTP 502\)/);
  assert.strictEqual(hit["GET /mati"], 4, "percobaan ulang harus ada batasnya");
  sisa502 = 0;
  await assert.rejects(bot.fetchPageRsc("/hilang"), /HTTP 404/);
  assert.strictEqual(hit["GET /hilang"], 1, "404 bukan gangguan sesaat, jangan diulang");

  await assert.rejects(bot.callServerAction("/orders/RB-UJI", "payWithBalanceAction", {}, { requireAuth: false }), /HTTP 502/);
  assert.strictEqual(hit["POST /orders/RB-UJI"], 1, "pembayaran TIDAK boleh diulang otomatis");
  assert.strictEqual((await bot.fetchJson("/api/tulis", { method: "POST", body: {} })).status, 502);
  assert.strictEqual(hit["POST /api/tulis"], 1, "POST TIDAK boleh diulang otomatis");
  situs.close();
  console.log("✓ GET diulang saat 502 sesaat, POST checkout/bayar tetap sekali");

  // 9) Robux Transfer dipecah jadi beberapa nominal sesuai stok (bukan 1 item seharga 1 Robux).
  const stokTrf = (x) => ({ handlerStocks: [{ handlerId: "robux-transfer", total: 20000, maxOrder: 5000, minOrder: 10, status: "ready", purchaseBlock: null, ...x }] });
  const itemTrf = (x) => ({ id: 6083, name: "Robux Transfer", variation: "Default", unitPrice: 150, price: 139, minQuantity: 10, maxQuantity: 5000, stock: null, available: true, deliveryMethod: "robux-transfer", ...x });
  const katTrf = (stock, x) => ({ stock, products: [{ slug: "robux-transfer", name: "Robux Transfer", items: [itemTrf(x)] }] });
  const nominal = (kat, live) => w.buildSheetCatalogRows(kat, { stock: live }).rows.map((r) => Number(r.item_code.split("__")[2]));
  const SEMUA = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1500, 2000, 5000];

  const trf = w.buildSheetCatalogRows(katTrf(stokTrf()));
  assert.deepStrictEqual(trf.rows.map((r) => Number(r.item_code.split("__")[2])), SEMUA);
  assert.deepStrictEqual(trf.rows[9], { product_id: "Robux Transfer", product_name: "Robux Transfer", item_code: "robux-transfer__6083__1000", name: "1.000 Robux", amount: 139000, kind: "topup" });
  assert.deepStrictEqual(nominal(katTrf(stokTrf({ total: 850, maxOrder: 850 }))), [100, 200, 300, 400, 500, 600, 700, 800]);
  assert.deepStrictEqual(nominal(katTrf(stokTrf({ maxOrder: 300 }))), [100, 200, 300], "batas per order ikut dihormati");
  assert.deepStrictEqual(nominal(katTrf(stokTrf({ total: 0, maxOrder: 0, status: "out" }))), []);
  assert.deepStrictEqual(nominal(katTrf(stokTrf({ purchaseBlock: { label: "Toko lagi tutup" } }))), []);
  assert.deepStrictEqual(nominal(katTrf(null)), SEMUA, "stok tidak terbaca: pakai batas item");
  assert.deepStrictEqual(nominal(katTrf(stokTrf(), { available: false, unavailableReason: "Nggak tersedia" })), [], "produk dimatikan");
  assert.deepStrictEqual(nominal(katTrf(stokTrf({ total: 0, status: "out" }), { available: false, unavailableReason: "Stok habis" }), stokTrf()), SEMUA, "restock harus memunculkan lagi");
  // Slug produk di API resmi bisa beda; deliveryMethod yang menentukan, kodenya tetap kanonis.
  assert.strictEqual(w.buildSheetCatalogRows({ stock: stokTrf(), products: [{ slug: "robux", name: "Robux", items: [itemTrf()] }] }).rows[0].item_code, "robux-transfer__6083__100");

  const spN = w.parseOrderSpec({ product_id: "Robux Transfer", item_code: "robux-transfer__6083__500", user_id: "vocblanja", zone_id: "100" });
  assert.deepStrictEqual([spN.type, spN.itemId, spN.quantity], ["robux-transfer", 6083, 500], "zone_id tidak boleh mengubah nominal");
  const spId = w.parseOrderSpec({ product_id: "Robux Transfer", item_code: "robux-transfer__7000__500", user_id: "vocblanja" });
  assert.deepStrictEqual([spId.itemId, spId.quantity], [7000, 500], "ID item baru tidak boleh terbaca sebagai jumlah Robux");
  console.log("✓ Robux Transfer: nominal sesuai stok, jumlah terkunci dari item_code");

  // 10) Perubahan stok di antara dua sync langsung memperbarui Sheet, tanpa unggahan sia-sia.
  const unggahan = [];
  let bridgeMati = false;
  const bridge2 = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c));
    req.on("end", () => {
      if (bridgeMati) { res.writeHead(500); return res.end('{"ok":false,"error":"meledak"}'); }
      const j = JSON.parse(b); unggahan.push(j);
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, rows: j.items.length }));
    });
  });
  await new Promise((r) => bridge2.listen(0, "127.0.0.1", r));
  process.env.GSHEET_WEBHOOK_URL = `http://127.0.0.1:${bridge2.address().port}/exec`;
  const ws = { lastSaldo: "777", lastStock: stokTrf() };
  let jam = 1_000_000;
  assert.strictEqual(await w.sinkronKatalogCepat(ws, jam), false, "belum pernah unggah katalog: jangan apa-apa");
  await w.uploadCatalogToSheet({ ...katTrf(stokTrf()), riercoins: 111 });
  assert.strictEqual(await w.sinkronKatalogCepat(ws, jam), false, "stok sama: tidak ada unggahan");
  assert.strictEqual(unggahan.length, 1);
  ws.lastStock = stokTrf({ total: 400, maxOrder: 400 });
  assert.strictEqual(await w.sinkronKatalogCepat(ws, jam), true);
  assert.strictEqual(unggahan[1].items.length, 4);
  assert.strictEqual(unggahan[1].saldo_topup, "777", "saldo lama tidak boleh menimpa saldo terbaru");
  assert.ok(ws.lastCatalogHash, "hash ikut diperbarui supaya sync berikutnya tidak mengunggah ulang");
  ws.lastStock = stokTrf();
  assert.strictEqual(await w.sinkronKatalogCepat(ws, jam + 30_000), false, "jeda minimal 60 detik");
  bridgeMati = true;
  await assert.rejects(w.sinkronKatalogCepat(ws, jam + 61_000));
  bridgeMati = false;
  assert.strictEqual(await w.sinkronKatalogCepat(ws, jam + 130_000), false, "habis gagal, Apps Script diberi napas 5 menit");
  assert.strictEqual(await w.sinkronKatalogCepat(ws, jam + 362_000), true, "unggahan gagal harus dicoba lagi");
  assert.strictEqual(unggahan[2].items.length, SEMUA.length);
  bridge2.close();
  console.log("✓ stok berubah → nominal di Sheet ikut, hemat unggahan");

  // 11) Stok dicek lagi tepat sebelum beli; kalau kurang, berhenti SEBELUM checkout.
  const botBeli = (stock) => {
    const b = new rb.RierBuxBot({ sessionPath: path.join(dir, "sesi-uji2.json"), actionCachePath: path.join(dir, "aksi-uji2.json") });
    b.ensureAuth = async () => true;
    b.getProductDetail = async () => ({ pagePath: "/topup/robux-transfer", name: "Robux Transfer", allItems: [itemTrf()] });
    b.getStock = async () => { if (!stock) throw new Error("mati"); return stock; };
    b.checkRobloxUsername = async () => ({ valid: true, user: { id: 1, username: "uji", displayName: "uji" } });
    b.getBalance = async () => ({ riercoins: 1e9 });
    b.checkout = 0;
    b.checkoutRobuxTransfer = async () => { b.checkout += 1; return { publicId: null }; };
    return b;
  };
  const beli = { type: "robux-transfer", itemId: 6083, quantity: 500, robloxUsername: "uji", dryRun: false };
  for (const [stok, pola] of [[stokTrf({ total: 400, maxOrder: 400 }), /Stok Robux Transfer kurang: bisa 400, diminta 500/], [stokTrf({ purchaseBlock: { label: "Lagi istirahat" } }), /Lagi istirahat/]]) {
    const b = botBeli(stok);
    await assert.rejects(b.buyProduct(beli), pola);
    assert.strictEqual(b.checkout, 0, "tidak boleh sampai checkout");
  }
  for (const stok of [stokTrf(), null]) {
    const out = await botBeli(stok).buyProduct({ ...beli, dryRun: true });
    assert.deepStrictEqual([out.preview.quantity, out.preview.expectedTotal], [500, 69500]);
  }
  console.log("✓ stok kurang/ditutup → berhenti sebelum checkout");

  // 12) Sync SATU item (tombol ⟳ di GerbangAPI): dicek langsung ke RierBux, Sheet ikut diperbarui.
  const venom = (x) => ({ id: 354, name: "Venom", variation: "Permanent Fruits", unitPrice: 346500, price: 346500, stock: null, available: true, handler: "robux-manual", ...x });
  const gas = { id: 356, name: "Gas", variation: "Permanent Fruits", unitPrice: 247500, price: 247500, stock: null, available: true, handler: "robux-manual" };
  const stokManual = (x) => ({ manual: { handlerId: "robux-manual", total: 9, status: "ready", purchaseBlock: null, ...x }, handlerStocks: stokTrf().handlerStocks });
  let halaman = 0;
  const botItem = (items, { stock = stokManual(), v1 } = {}) => ({
    apiKey: v1 ? "uji" : "",
    getStock: async () => stock,
    getProductDetail: async (slug) => { halaman += 1; if (items instanceof Error) throw items; return { slug, name: "Blox Fruits", needsJoinServer: false, allItems: items }; },
    getAllV1Products: async () => v1,
    getLimitedsList: async () => ({ items: [{ slug: "bighead", name: "Bighead", unitPrice: 50000, readyStockCount: 1, available: true }] }),
    getPopularPrivateServers: async () => [{ productItemId: 77, name: "Brookhaven", unitPrice: 1000, stock: null, enabled: true }],
  });
  const cek = (bot, code) => { w.cekItemKatalog.lupakan(); return w.cekItemKatalog(bot, code); };

  assert.deepStrictEqual(await cek(botItem([venom(), gas]), "blox-fruits__354"), {
    code: "blox-fruits__354", available: true, reason: null, name: "[Permanent Fruits] Venom", brand: "Blox Fruits (Tanpa Join)", price: 346500,
  });
  const habis = await cek(botItem([venom({ stock: 0, available: false, unavailableReason: "Stok habis" }), gas]), "blox-fruits__354");
  assert.deepStrictEqual([habis.available, habis.reason], [false, "Stok habis"]);
  const hilang = await cek(botItem([gas]), "blox-fruits__354");
  assert.deepStrictEqual([hilang.available, hilang.reason], [false, "Item sudah tidak ada di RierBux"]);
  const tutup = await cek(botItem([venom()], { stock: stokManual({ status: "unavailable" }) }), "blox-fruits__354");
  assert.strictEqual(tutup.available, false, "status layanan RierBux ikut dihormati, sama seperti sync katalog");
  assert.strictEqual((await cek(botItem([venom()], { v1: [venom({ price: 300000 })] }), "blox-fruits__354")).price, 300000, "harga mengikuti API resmi, sama seperti sync katalog");
  assert.strictEqual((await cek(botItem([itemTrf()]), "robux-transfer__6083__500")).price, 69500);
  assert.strictEqual((await cek(botItem([]), "limited__bighead")).price, 50000);
  assert.strictEqual((await cek(botItem([]), "private-server__77")).available, true);
  // Gagal membaca BUKAN berarti habis: harus error, jangan menonaktifkan produk.
  await assert.rejects(cek(botItem(new Error("Gagal memuat halaman (HTTP 502)")), "blox-fruits__354"), /502/);
  await assert.rejects(cek(botItem([]), "blox-fruits__354"), /tidak terbaca/);
  await assert.rejects(cek(botItem([venom()]), "../../etc"), /Kode item/);
  // Sync massal dari GerbangAPI: item sebrand cukup satu kali buka halaman.
  halaman = 0;
  w.cekItemKatalog.lupakan();
  const botSebrand = botItem([venom(), gas]);
  await Promise.all([w.cekItemKatalog(botSebrand, "blox-fruits__354"), w.cekItemKatalog(botSebrand, "blox-fruits__356")]);
  assert.strictEqual(halaman, 1);

  const unggah3 = [];
  const bridge3 = http.createServer((req, res) => {
    let b = ""; req.on("data", (c) => (b += c));
    req.on("end", () => { unggah3.push(JSON.parse(b)); res.writeHead(200, { "content-type": "application/json" }); res.end('{"ok":true}'); });
  });
  await new Promise((r) => bridge3.listen(0, "127.0.0.1", r));
  process.env.GSHEET_WEBHOOK_URL = `http://127.0.0.1:${bridge3.address().port}/exec`;
  const kodeSheet = (u) => u.items.map((i) => i.item_code).sort();
  await w.uploadCatalogToSheet({ stock: null, products: [
    { slug: "blox-fruits", name: "Blox Fruits", needsJoinServer: false, items: [venom({ stock: 0, available: false }), gas] },
    { slug: "fish-it", name: "Fish It!", needsJoinServer: true, items: [{ id: 1, name: "VIP", price: 100, stock: null, available: true }] },
  ] });
  assert.deepStrictEqual(kodeSheet(unggah3[0]), ["blox-fruits__356", "fish-it__1"]);
  const { createDashboardServer } = require("./dashboard.js");
  const ws3 = {};
  const dash = createDashboardServer(botItem([venom(), gas]), { port: 0, host: "127.0.0.1", secret: "kunci", workerState: ws3 });
  await new Promise((r) => dash.server.listen(0, "127.0.0.1", r));
  const post = (body, key) => fetch(`http://127.0.0.1:${dash.server.address().port}/api/sync-item`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": key }, body: JSON.stringify(body) });
  w.cekItemKatalog.lupakan();
  assert.strictEqual((await post({ code: "blox-fruits__354" }, "salah")).status, 401);
  const jawab = await (await post({ code: "blox-fruits__354" }, "kunci")).json();
  assert.deepStrictEqual([jawab.ok, jawab.item.available, jawab.item.price], [true, true, 346500]);
  assert.strictEqual(await w.sinkronKatalogCepat(ws3, 5_000_000), true, "item yang aktif lagi harus masuk Sheet");
  assert.deepStrictEqual(kodeSheet(unggah3[1]), ["blox-fruits__354", "blox-fruits__356", "fish-it__1"], "produk lain tidak hilang");
  assert.strictEqual(await w.sinkronKatalogCepat(ws3, 9_000_000), false);
  dash.server.close(); dash.server.closeAllConnections();
  bridge3.close();
  console.log("✓ sync satu item: cek langsung ke RierBux, gangguan ≠ habis, Sheet ikut");

  // 12b) Status banyak item: hanya jawaban pasti yang boleh mengosongkan stok toko.
  const status = (bot, codes) => { w.cekItemKatalog.lupakan(); return w.statusItemKatalog(bot, codes); };
  const daftarGame = (ubah = []) => [...Array.from({ length: 60 }, (_, i) => ({ slug: `game-${i}`, isActive: true })), ...ubah];
  const kodeBF = ["blox-fruits__354", "blox-fruits__356", "blox-fruits__999"];
  halaman = 0;
  assert.deepStrictEqual(await status(botItem([venom({ stock: 0 , available: false, unavailableReason: "Stok habis" }), gas]), kodeBF), {
    items: [
      { code: kodeBF[0], available: false, reason: "Stok habis" },
      { code: kodeBF[1], available: true, reason: null },
      { code: kodeBF[2], available: false, reason: "Item sudah tidak ada di RierBux" },
    ],
    unknown: [],
  });
  assert.strictEqual(halaman, 1, "item segame cukup satu kali buka halaman");
  for (const [nama, daftar, nonaktif] of [
    ["hilang dari daftar", async () => daftarGame(), true],
    ["isActive=false", async () => daftarGame([{ slug: "blox-fruits", isActive: false }]), true],
    ["masih aktif", async () => daftarGame([{ slug: "blox-fruits", isActive: true }]), false],
    ["daftar tidak lengkap", async () => [{ slug: "x", isActive: true }], false],
    ["daftar cadangan", async () => daftarGame().map(({ slug }) => ({ slug })), false],
    ["daftar gagal dibaca", async () => { throw new Error("mati"); }, false],
  ]) {
    const h = await status({ ...botItem([]), getStoreProductsList: daftar }, kodeBF);
    assert.deepStrictEqual([h.items.length, h.unknown.length], nonaktif ? [3, 0] : [0, 3], nama);
    assert(h.items.every((x) => !x.available && x.reason === "Game nonaktif di RierBux"), nama);
  }
  const rusak = await status({ ...botItem(new Error("HTTP 502")), getStoreProductsList: async () => daftarGame() }, kodeBF);
  assert.deepStrictEqual([rusak.items.length, rusak.unknown.length], [0, 3], "gangguan bukan habis");
  const topupKosong = await status({ ...botItem([]), getStoreProductsList: async () => daftarGame() }, ["robux-instan__1"]);
  assert.strictEqual(topupKosong.unknown.length, 1, "topup tidak ada di daftar game");
  assert.strictEqual((await status(botItem([gas]), ["private-server__12345"])).unknown.length, 1);
  await assert.rejects(status(botItem([venom()], { stock: null }), kodeBF), /Status layanan/);
  {
    w.cekItemKatalog.lupakan();
    const d = createDashboardServer(botItem([venom(), gas]), { port: 0, host: "127.0.0.1", secret: "kunci" });
    await new Promise((r) => d.server.listen(0, "127.0.0.1", r));
    const kirim = (codes, key) => fetch(`http://127.0.0.1:${d.server.address().port}/api/items-status`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": key }, body: JSON.stringify({ codes }) });
    assert.strictEqual((await kirim(kodeBF, "salah")).status, 401);
    assert.strictEqual((await kirim([], "kunci")).status, 400);
    const j = await (await kirim(kodeBF, "kunci")).json();
    assert.deepStrictEqual([j.ok, j.items.length], [true, 3]);
    d.server.close(); d.server.closeAllConnections();
  }
  console.log("✓ status banyak item: habis/nonaktif pasti, gangguan masuk unknown");

  // 12c) Jam buka per game: tiap halaman produk membawa jedanya sendiri.
  {
    const BUKA = 1798779600000; // 1 Jan 2027 12:00 WIB
    const jeda = { reason: "paused", label: "Buka 1 Jan jam 12:00 WIB", shortLabel: "Buka 1 Jan", opensAtMs: BUKA };
    const layanan = `{"handlerId":"robux-5d","status":"ready","purchaseBlock":{"reason":"schedule","label":"Buka jam 09:00 WIB","opensAtMs":1}}`;
    const halamanGame = (props, blok = "") => `30:{"handlerStocks":[${layanan}]}\n${blok}a6:["$","$Lb4",null,{${props}"children":[{"variations":[{"id":1,"name":"Game Passes","items":[{"id":7900,"name":"Backfire Pro","unitPrice":5359,"stock":null},{"id":7901,"name":"Langka","unitPrice":1,"stock":0}]}]}]}]`;
    const nilai = `"value":{"productSlug":"drag-drive-simulator","isProductActive":true},`;
    const rujukan = `a4:["$","div",null,{"children":[["$","$Lb0",null,{"block":${JSON.stringify(jeda)},"compact":true}],false]}]\n`;
    const kasus = {
      rujukan: halamanGame(`"purchaseBlock":"$a4:props:children:0:props:block",${nilai}`, rujukan),
      langsung: halamanGame(`"purchaseBlock":${JSON.stringify(jeda)},${nilai}`),
      urutanLain: halamanGame(`${nilai}"purchaseBlock":${JSON.stringify(jeda)},`),
    };
    for (const [nama, rsc] of Object.entries(kasus)) assert.deepStrictEqual(rb.detectJedaProdukFromRsc(rsc), jeda, nama);
    assert.strictEqual(rb.detectJedaProdukFromRsc(halamanGame(`"purchaseBlock":null,${nilai}`)), null, "jeda layanan lain bukan jeda game ini");
    assert.strictEqual(rb.detectJedaProdukFromRsc(halamanGame("")), null);
    assert.ok(rb.detectJedaProdukFromRsc(halamanGame(`"purchaseBlock":"$zz:props:block",${nilai}`)), "rujukan tak terbaca tetap dianggap dijeda");

    const botHalaman = (rsc, v1) => {
      const b = new rb.RierBuxBot({ sessionPath: path.join(dir, "sesi-jeda.json"), actionCachePath: path.join(dir, "aksi-jeda.json") });
      b.apiKey = v1 ? "uji" : "";
      b.fetchPageRsc = async () => ({ rsc });
      b.getStock = async () => stokManual();
      b.getAllV1Products = async () => { if (v1 instanceof Error) throw v1; return v1; };
      return b;
    };
    const kode = ["drag-drive-simulator__7900", "drag-drive-simulator__7901"];
    const tutupGame = [
      { code: kode[0], available: false, reason: jeda.label, opens_at_ms: BUKA },
      { code: kode[1], available: false, reason: "Stok habis" },
    ];
    // API resmi hanya memberi teks jamnya; waktunya diambil dari halaman produk.
    const v1 = (available, unavailableReason) => ({ id: 7900, name: "Backfire Pro", variation: "Game Passes", price: 5359, stock: null, available, unavailableReason });
    const v1Tutup = [v1(false, jeda.label), { ...v1(false, "Stok habis"), id: 7901, stock: 0 }];
    assert.deepStrictEqual((await status(botHalaman(kasus.rujukan, new Error("HTTP 502")), kode)).items, tutupGame, "API gagal: jeda dibaca dari halaman");
    assert.deepStrictEqual((await status(botHalaman(kasus.rujukan, v1Tutup), kode)).items, tutupGame, "API resmi");
    assert.deepStrictEqual((await status(botHalaman(halamanGame(`"purchaseBlock":null,${nilai}`)), kode)).items[0], { code: kode[0], available: true, reason: null });
  }
  console.log("✓ jam buka per game: halaman produk & API resmi, habis ≠ tutup");

  // 13) Robux Instan: password dibaca dari Zone ID, dan bot tidak mengirim chat ke admin RierBux.
  const orderInstan = { ref: "TRXOD-X#1", product_id: "Robux Instan", item_code: "robux-instan__2612", user_id: "ujiuser" };
  const bacaZona = (zone_id) => { const s = w.parseOrderSpec({ ...orderInstan, zone_id }); return s.robloxPassword; };
  assert.deepStrictEqual(bacaZona("Password: rahasia;123\nBackup: kode11aa, 1234 5678"), "rahasia;123", "baris Backup tidak ikut jadi password");
  assert.deepStrictEqual(bacaZona("Password: 'a:b,c=1"), "'a:b,c=1", "tanda baca password tetap utuh");
  assert.deepStrictEqual(bacaZona("Password: 00123456"), "00123456");
  assert.deepStrictEqual(bacaZona("passlama1"), "passlama1", "isian manual tanpa label tetap jalan");
  assert.strictEqual(bacaZona(""), undefined);
  assert.strictEqual(w.parseOrderSpec({ item_code: "blox-fruits__354", user_id: "uji", zone_id: "2" }).quantity, 2, "produk lain tidak terpengaruh");

  // Payload checkout harus sama dengan form RierBux; field yang kurang ditolak "Validasi gagal".
  const aksi = [];
  const botInstan = Object.assign(new rb.RierBuxBot({ sessionPath: path.join(dir, "sesi-uji3.json"), actionCachePath: path.join(dir, "aksi-uji3.json") }), {
    ensureAuth: async () => true,
    getProductDetail: async () => ({ pagePath: "/topup/robux-instan", name: "Robux Instan", allItems: [{ id: 2612, name: "160 Robux", price: 28520, unitPrice: 30000, minQuantity: 1, maxQuantity: 5, available: true }] }),
    checkRobloxUsername: async () => ({ valid: true, user: { id: 99, username: "ujiuser", displayName: "Uji User" } }),
    getBalance: async () => ({ riercoins: 1e6 }),
    callServerAction: async (_, nama, isi) => { aksi.push([nama, isi]); throw new Error("stop sebelum bayar"); },
  });
  await assert.rejects(botInstan.buyProduct(w.parseOrderSpec({ ...orderInstan, zone_id: "Password: rahasia;123" })), /stop sebelum bayar/);
  assert.deepStrictEqual(aksi, [["checkoutInstantAction", { itemId: 2612, quantity: 1, expectedTotal: 28520, robloxUsername: "ujiuser", robloxUserId: 99, robloxDisplayName: "Uji User", robloxPassword: "rahasia;123" }]]);

  // "$" di awal teks punya arti khusus di Server Action: harus dikirim "$$", kalau tidak checkout error.
  const isiAksi = [];
  const fetchAsli = global.fetch;
  global.fetch = async (_, opsi) => { isiAksi.push(JSON.parse(opsi.body)[0]); return new Response('1:{"data":{}}', { status: 200 }); };
  try {
    const botAksi = new rb.RierBuxBot({ sessionPath: path.join(dir, "sesi-uji4.json"), actionCachePath: path.join(dir, "aksi-uji4.json") });
    botAksi.ensureAuth = async () => true;
    const kirimAksi = (isi) => botAksi.callServerAction("/uji", "checkoutInstantAction", isi);
    await botAksi.checkoutRobuxInstant({ itemId: 1, robloxUsername: "uji", robloxUserId: 9, robloxPassword: bacaZona("Password: $1a®/uji"), expectedTotal: 1 });
    assert.strictEqual(isiAksi.pop().robloxPassword, "$$1a®/uji", "password berawalan $ harus di-escape");
    await kirimAksi({ a: "$$x", b: "te$ngah", c: { d: ["$1", 2, null] }, e: "$undefined" });
    assert.deepStrictEqual(isiAksi.pop(), { a: "$$$x", b: "te$ngah", c: { d: ["$$1", 2, null] }, e: "$undefined" });
    await kirimAksi(undefined);
    assert.strictEqual(isiAksi.pop(), "$undefined", "penanda undefined tidak ikut di-escape");
  } finally { global.fetch = fetchAsli; }
  console.log("✓ teks berawalan $ (mis. password) sampai utuh ke RierBux");

  // Jalur lengkap lewat webhook langsung: password sampai ke pembelian, tidak ada
  // chat ke admin, dan tidak ada rahasia yang ikut ke jawaban maupun hasil di Sheet.
  const chat = [];
  const beliInstan = { type: "robux-instant", publicId: "RB-UJI123", itemName: "160 Robux", quantity: 1, roblox: { username: "ujiuser" } };
  let specDibeli = null;
  const laporan = [];
  const dashBeli = createDashboardServer(
    { sendChatMessage: async (m) => { chat.push(m); return {}; }, buyProduct: async (sp) => { specDibeli = sp; return { dryRun: false, order: beliInstan }; }, getBalance: async () => ({ riercoins: 1 }), getOrderStatus: async () => ({ paymentStatus: "paid", itemStatuses: ["pending"] }) },
    { port: 0, host: "127.0.0.1", secret: "kunci", reportResultToSheet: async (x) => laporan.push(x) }
  );
  await new Promise((r) => dashBeli.server.listen(0, "127.0.0.1", r));
  const urlBeli = `http://127.0.0.1:${dashBeli.server.address().port}`;
  const postBeli = (jalur, body) => fetch(urlBeli + jalur, { method: "POST", headers: { "content-type": "application/json", "x-api-key": "kunci" }, body: JSON.stringify(body) });
  const teksBeli = await (await postBeli("/webhook/order", { ...orderInstan, ref: "TRXOD-W#1", zone_id: "Password: rahasia;123\nBackup: kode11aa" })).text();
  assert.strictEqual(specDibeli.robloxPassword, "rahasia;123");
  assert.strictEqual(chat.length, 0, "pesanan tidak lagi dikabarkan ke chat admin RierBux");
  assert.ok(!/rahasia|kode11aa/.test(teksBeli + JSON.stringify(laporan)), "rahasia pembeli tidak boleh bocor ke jawaban/Sheet");
  dashBeli.server.close(); dashBeli.server.closeAllConnections();

  // Upload gambar/GIF chat sampai 3 MB harus lolos; yang kebesaran dijawab JSON, bukan koneksi putus.
  const dashUp = createDashboardServer({ uploadChatImage: async ({ buffer }) => ({ key: "k", byte: buffer.length }) }, { port: 0, host: "127.0.0.1", secret: "kunci" });
  await new Promise((r) => dashUp.server.listen(0, "127.0.0.1", r));
  const kirimBesar = async (jalur, byte) => {
    const r = await fetch(`http://127.0.0.1:${dashUp.server.address().port}${jalur}`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": "kunci" }, body: JSON.stringify({ mimeType: "image/gif", base64: Buffer.alloc(byte, 1).toString("base64") }) });
    return [r.status, await r.json()];
  };
  const tigaMB = 3 * 1024 * 1024;
  assert.deepStrictEqual(await kirimBesar("/api/chat/upload", tigaMB), [200, { ok: true, attachment: { key: "k", byte: tigaMB } }]);
  assert.deepStrictEqual(await kirimBesar("/api/chat/upload", 2 * tigaMB), [400, { ok: false, error: "Payload terlalu besar" }]);
  assert.deepStrictEqual(await kirimBesar("/api/chat/send", tigaMB), [400, { ok: false, error: "Payload terlalu besar" }], "endpoint lain tetap dibatasi 1 MB");
  dashUp.server.close(); dashUp.server.closeAllConnections();

  // GIF dikirim sebagai stiker: upload → buat → kirim → hapus dari daftar, dan bergiliran.
  const jejak = [];
  let daftarStiker = [{ id: 1, scope: "global" }, { id: 5, scope: "personal" }], idStiker = 10, kirimGagal = false;
  const botGif = Object.assign(new rb.RierBuxBot({ sessionPath: path.join(dir, "sesi-gif.json"), actionCachePath: path.join(dir, "aksi-gif.json") }), {
    uploadFile: async (f) => { jejak.push(`upload:${f.route}:${f.filename}`); return { key: "k" + f.buffer.length }; },
    getChatStickers: async () => daftarStiker,
    createPersonalStickers: async ([s]) => { jejak.push("buat:" + s.key); daftarStiker = [{ id: ++idStiker, scope: "personal" }, ...daftarStiker]; },
    sendChatMessage: async (m) => { jejak.push(`kirim:${m.stickerId}:${m.replyToMessageId}`); if (kirimGagal) throw new Error("ditolak"); return { id: 900 + m.stickerId }; },
    deletePersonalSticker: async (id) => { jejak.push("hapus:" + id); daftarStiker = daftarStiker.filter((s) => s.id !== id); },
  });
  const dashGif = createDashboardServer(botGif, { port: 0, host: "127.0.0.1", secret: "kunci" });
  await new Promise((r) => dashGif.server.listen(0, "127.0.0.1", r));
  const kirimGif = async (isi, key = "kunci", jalur = "/api/chat/gif") => {
    const r = await fetch(`http://127.0.0.1:${dashGif.server.address().port}${jalur}`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": key }, body: JSON.stringify(isi) });
    return [r.status, await r.json()];
  };
  const isiGif = (n) => ({ base64: Buffer.alloc(n, 1).toString("base64"), mimeType: "image/webp", width: 10, height: 20, replyToMessageId: 7 });
  const duaGif = await Promise.all([kirimGif(isiGif(1)), kirimGif(isiGif(1024 * 1024))]);
  assert.deepStrictEqual(duaGif.map(([st, j]) => [st, j.ok]), [[200, true], [200, true]]);
  assert.deepStrictEqual(jejak.map((j) => j.split(":")[0]), ["upload", "buat", "kirim", "hapus", "upload", "buat", "kirim", "hapus"], "dua operator bersamaan tidak saling silang");
  assert.ok(jejak.includes("upload:chat-sticker-images:stiker.webp") && jejak.includes("kirim:11:7"));
  kirimGagal = true;
  assert.deepStrictEqual(await kirimGif(isiGif(1)), [400, { ok: false, error: "ditolak" }]);
  assert.deepStrictEqual(daftarStiker.map((s) => s.id), [5, 1].reverse(), "stiker sementara selalu dihapus, stiker milik pengguna tetap ada");
  assert.strictEqual((await kirimGif({ ...isiGif(1), mimeType: "image/png" }))[0], 400);
  assert.strictEqual((await kirimGif(isiGif(1), "salah"))[0], 401);
  // Stiker milik pengguna: ditambah sambil GIF dikirim, dan tidak ikut terhapus.
  kirimGagal = false;
  const [tambah] = await Promise.all([
    kirimGif({ ...isiGif(1), mimeType: "image/png" }, "kunci", "/api/chat/stickers"),
    kirimGif(isiGif(1)),
  ]);
  assert.strictEqual(tambah[0], 200);
  assert.ok(daftarStiker.some((s) => s.id === tambah[1].sticker.id) && daftarStiker.length === 3, "hanya stiker GIF yang dihapus");
  const daftarJson = await (await fetch(`http://127.0.0.1:${dashGif.server.address().port}/api/chat/stickers`, { headers: { "x-api-key": "kunci" } })).json();
  assert.strictEqual(daftarJson.stickers.length, 3);
  assert.strictEqual((await kirimGif({ ...isiGif(1), mimeType: "image/svg+xml" }, "kunci", "/api/chat/stickers"))[0], 400);
  assert.strictEqual((await kirimGif(isiGif(1), "salah", "/api/chat/stickers"))[0], 401);
  dashGif.server.close(); dashGif.server.closeAllConnections();
  // Alasan penolakan RierBux sampai ke layar.
  const botTolak = Object.assign(new rb.RierBuxBot({ sessionPath: path.join(dir, "sesi-tolak.json"), actionCachePath: path.join(dir, "aksi-tolak.json") }), { fetchJson: async () => ({ ok: false, status: 400, json: { error: { type: "invalid_file_type" } } }) });
  await assert.rejects(botTolak.uploadChatImage({ mimeType: "image/gif", buffer: Buffer.from("x") }), /hanya boleh PNG atau JPG/);
  console.log("✓ GIF dikirim sebagai stiker sementara, bergiliran, dan alasan penolakan terbaca");
  console.log("✓ upload chat sampai 3 MB lolos, yang kebesaran dijawab dengan alasan");
  console.log("✓ Robux Instan: password dari Zone ID, tanpa chat ke admin, rahasia tidak bocor");

  // Cara kirim dibaca dari langkah di halaman produk; /game-servers hanya cadangan karena tidak
  // membedakan "Chat admin" dan kadang beda dengan halamannya (Des 2026: passiveDelivery jadi needsJoin).
  const langkah = (judul) => `["$","p",null,{"className":"font-semibold","children":"Bayar"}],["$","p",null,{"className":"font-semibold","children":"${judul}"}]`;
  assert.deepStrictEqual(["Join server", "Tinggal tunggu", "Chat admin", "Lainnya"].map((j) => rb.detectCaraKirimFromRsc(langkah(j))), ["join", "tunggu", "chat", null]);
  assert.deepStrictEqual(["Join server", "Tinggal tunggu", "Chat admin"].map((j) => rb.detectNeedsJoinServerFromRsc(langkah(j))), [true, false, null]);

  const server = (slug, x) => ({ id: 1, name: slug, slug, thumbnailPath: null, gameUrl: null, gamePrivateServerUrl: null, gamePrivateServerCode: null, ...x });
  const halamanServer = JSON.stringify({ products: [server("fish-it", { needsJoin: true }), server("blox-fruits", { needsJoin: false }), server("lama", { passiveDelivery: "gift" }), server("tanpa-field", {}), server("halaman-rusak", { needsJoin: false })] });
  const isiHalaman = { "fish-it": langkah("Tinggal tunggu"), "blox-fruits": langkah("Tinggal tunggu"), "sols-rng": langkah("Chat admin") };
  const botCara = Object.assign(new rb.RierBuxBot({ sessionPath: path.join(dir, "sesi-cara.json"), actionCachePath: path.join(dir, "aksi-cara.json") }), {
    fetchPageRsc: async () => ({ rsc: halamanServer }),
    fetchPageFlight: async (p) => { const h = isiHalaman[p.split("/").pop()]; if (!h) throw new Error("502"); return { rsc: h }; },
  });
  assert.deepStrictEqual((await botCara.getGameServers()).servers.map((s) => s.needsJoinServer), [true, false, false, null, false]);
  botCara.jar.size = () => 1;
  const baca = async () => Object.fromEntries(await rb.bacaCaraKirim(botCara, ["fish-it", "blox-fruits", "sols-rng", "halaman-rusak"]));
  assert.deepStrictEqual(await baca(), { "fish-it": "tunggu", "blox-fruits": "tunggu", "sols-rng": "chat", "halaman-rusak": "tunggu" }, "halaman produk menang atas /game-servers");
  isiHalaman["halaman-rusak"] = langkah("Chat admin");
  assert.strictEqual((await baca())["halaman-rusak"], "chat", "tebakan dari /game-servers tidak ikut tersimpan");
  const jamAsli = Date.now;
  Date.now = () => jamAsli() + 7 * 60 * 60_000;
  isiHalaman["fish-it"] = langkah("Join server"); delete isiHalaman["sols-rng"];
  const besok = await baca().finally(() => { Date.now = jamAsli; });
  assert.deepStrictEqual([besok["fish-it"], besok["sols-rng"]], ["join", "chat"], "dibaca ulang tiap 6 jam; yang gagal memakai nilai terakhir");
  console.log("✓ cara kirim (join / tinggal tunggu / chat admin) mengikuti halaman produk RierBux");

  // Harga yang dilaporkan = yang benar-benar dibayar. Diskon membership baru dipotong RierBux saat
  // checkout, jadi harga katalog (Lightning 220.500) lebih tinggi dari tagihannya (190.733).
  const pesanan = (x) => ({ publicId: "RB-HARGA1", orderItems: [{ totalPrice: 220500, itemDiscount: 0, promoCodeDiscount: 0, membershipDiscount: 29767, ...x }] });
  const botHarga = (x) => Object.assign(new rb.RierBuxBot({ sessionPath: path.join(dir, "sesi-harga.json"), actionCachePath: path.join(dir, "aksi-harga.json") }), { apiKey: "", ...x });
  const bayar = (orders) => botHarga({ getChatOrders: async () => ({ orders }) }).getPaidTotal("#RB-HARGA1");
  assert.strictEqual(await bayar([{ publicId: "RB-LAIN", orderItems: [{ totalPrice: 1 }] }, pesanan()]), 190733);
  assert.strictEqual(await bayar([pesanan({ itemDiscount: 500, promoCodeDiscount: 233, membershipDiscount: 0 })]), 219767);
  assert.strictEqual(await bayar([pesanan({ membershipDiscount: undefined })]), null, "diskon tidak terbaca: jangan menebak");
  assert.strictEqual(await bayar([{ publicId: "RB-HARGA1", orderItems: [] }]), null);
  assert.strictEqual(await bayar([]), null);
  assert.strictEqual(await botHarga({ getChatOrders: async () => { throw new Error("502"); } }).getPaidTotal("RB-HARGA1"), null, "gangguan tidak boleh menggagalkan order yang sudah dibayar");
  assert.strictEqual(await botHarga({ getChatOrders: () => new Promise(() => {}) }).getPaidTotal("RB-HARGA1", { timeoutMs: 20 }), null, "tidak boleh menahan laporan hasil");
  assert.strictEqual(await botHarga({ apiKey: "rb_x", fetchV1: async () => ({ data: { total: 190733 } }) }).getPaidTotal("RB-HARGA1"), 190733);
  assert.strictEqual(await botHarga({ apiKey: "rb_x", fetchV1: async () => { throw new Error("401"); }, getChatOrders: async () => ({ orders: [pesanan()] }) }).getPaidTotal("RB-HARGA1"), 190733);

  const beliHarga = (getChatOrders) => botHarga({
    ensureAuth: async () => true,
    getProductDetail: async () => ({ pagePath: "/products/blox-fruits", name: "Blox Fruits", allItems: [{ id: 346, name: "Lightning", price: 220500, unitPrice: 220500, minQuantity: 1 }] }),
    checkRobloxUsername: async () => ({ valid: true, user: { id: 9, username: "uji", displayName: "Uji" } }),
    getBalance: async () => ({ riercoins: 1e6 }),
    checkoutProduct: async (x) => { assert.strictEqual(x.expectedTotal, 220500, "checkout tetap memakai harga katalog"); return { publicId: "RB-HARGA1" }; },
    payWithBalance: async () => ({}),
    getChatOrders,
  }).buyProduct({ slug: "blox-fruits", itemId: 346, robloxUsername: "uji", dryRun: false });
  assert.strictEqual((await beliHarga(async () => ({ orders: [pesanan()] }))).order.paidTotal, 190733);
  assert.strictEqual((await beliHarga(async () => { throw new Error("502"); })).order.paidTotal, null);

  // Lewat worker: baris yang masih memuat harga katalog dikoreksi saat ordernya terkirim.
  const jalankanWorker = async (paid) => {
    const hasil = [];
    const sheet = http.createServer((req, res) => {
      let b = ""; req.on("data", (c) => (b += c));
      req.on("end", () => {
        const j = JSON.parse(b);
        if (j.action === "result") { hasil.push(j); status.running = false; }
        const data = j.action === "processing" ? [{ ref: "TRXOD-H#1", t_id: "RB-HARGA1", product: "Blox Fruits", item: "Lightning", player_id: "uji", amount: "220500", status: "PROCESSING" }] : [];
        res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, data }));
      });
    });
    await new Promise((r) => sheet.listen(0, "127.0.0.1", r));
    let status;
    const envAsli = { url: process.env.GSHEET_WEBHOOK_URL, poll: process.env.POLL_INTERVAL_MS };
    process.env.GSHEET_WEBHOOK_URL = `http://127.0.0.1:${sheet.address().port}/exec`;
    process.env.POLL_INTERVAL_MS = "2000";
    const pengaman = setTimeout(() => { status.running = false; }, 8000);
    try {
      await w.runWorker({
        getBalance: async () => ({ riercoins: 5 }), getStock: async () => null, getStoreStatus: async () => null,
        getOrderStatus: async () => ({ paymentStatus: "paid", itemStatuses: ["delivered"] }),
        getOrderDetail: async () => ({ order: { items: [] } }), getPaidTotal: async () => paid,
      }, { createDashboardServer: (_, o) => { status = o.workerState; return { start: async () => {}, server: { close() {} } }; }, syncCatalog: async () => ({ total_items: 0 }), fmtWIB: () => "" });
    } finally {
      clearTimeout(pengaman);
      process.env.GSHEET_WEBHOOK_URL = envAsli.url;
      if (envAsli.poll === undefined) delete process.env.POLL_INTERVAL_MS; else process.env.POLL_INTERVAL_MS = envAsli.poll;
      sheet.close(); sheet.closeAllConnections();
    }
    return hasil.map((h) => [h.status, h.amount]);
  };
  assert.deepStrictEqual(await jalankanWorker(190733), [["SUCCESS", "190733"]]);
  assert.deepStrictEqual(await jalankanWorker(null), [["SUCCESS", "220500"]], "harga akhir tidak terbaca: pakai yang sudah tercatat");
  console.log("✓ harga yang dilaporkan = yang dibayar setelah diskon membership");

  fs.rmSync(dir,{recursive:true,force:true});
  console.log("\nSEMUA UJI LULUS");
})().catch(e=>{ console.error("GAGAL:",e.message); process.exit(1); });
