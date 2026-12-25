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

  fs.rmSync(dir,{recursive:true,force:true});
  console.log("\nSEMUA UJI LULUS");
})().catch(e=>{ console.error("GAGAL:",e.message); process.exit(1); });
