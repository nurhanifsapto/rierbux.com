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

  fs.rmSync(dir,{recursive:true,force:true});
  console.log("\nSEMUA UJI LULUS");
})().catch(e=>{ console.error("GAGAL:",e.message); process.exit(1); });
