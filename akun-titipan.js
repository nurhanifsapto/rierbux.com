/**
 * Robux Instan butuh login ke akun Roblox pembeli: password dipakai saat checkout, lalu admin RierBux
 * baru mulai memproses setelah dikabari di chat (dan sering meminta backup code).
 *
 * GerbangAPI menitipkan password & backup code lewat POST /api/titip-akun TEPAT SEBELUM menulis baris
 * order, dicocokkan dengan ref yang sama. Sengaja tidak lewat Google Sheet dan tidak ditulis ke disk
 * maupun log: isinya kredensial akun orang lain. Akibatnya titipan hilang kalau bot restart; order
 * yang terkena gagal SEBELUM checkout, jadi aman di-Order Ulang.
 */
const crypto = require("crypto");

const UMUR_TITIPAN_MS = 6 * 60 * 60_000;
const MAKS_COBA_CHAT = 20;
const titipan = new Map(); // ref -> { password, kode, at }
let antreanChat = [];

function titipAkun({ ref, password, backup_codes: kode } = {}) {
  const kunci = String(ref || "").trim();
  if (!kunci || !password) throw new Error("ref dan password wajib diisi.");
  for (const [k, v] of titipan) if (Date.now() - v.at > UMUR_TITIPAN_MS) titipan.delete(k);
  const bersih = (Array.isArray(kode) ? kode : []).map((k) => String(k || "").trim()).filter(Boolean);
  titipan.set(kunci, { password: String(password), kode: [...new Set(bersih)], at: Date.now() });
}

/** Lengkapi spec Robux Instan dengan password titipan (sekali pakai). Mengembalikan backup code-nya. */
function pasangAkun(spec, ref) {
  if (spec.type !== "robux-instant") return [];
  const t = titipan.get(String(ref || "").trim());
  titipan.delete(String(ref || "").trim());
  if (t) spec.robloxPassword = t.password;
  if (!spec.robloxPassword) {
    throw new Error("Password Roblox tidak sampai ke bot (bot mungkin baru restart). Belum ada yang dibeli, aman untuk Order Ulang.");
  }
  return t ? t.kode : [];
}

/** Dipanggil setelah order dibayar: antrekan pesan ke admin RierBux. */
function antrekanChatAdmin(order, kode = []) {
  if (order?.type !== "robux-instant" || !order.publicId) return;
  const content = [
    "Halo kak, minta tolong proses pesanan Robux Instan ini ya 🙏",
    `No. pesanan: ${order.publicId}`,
    `Item: ${order.itemName}${order.quantity > 1 ? ` x${order.quantity}` : ""}`,
    `Username Roblox: ${order.roblox?.username || "-"}`,
    ...(kode.length ? [`Backup code: ${kode.join(", ")}`] : []),
  ].join("\n");
  // Nonce tetap per pesan: percobaan ulang setelah jawaban hilang tidak menggandakan pesan.
  antreanChat.push({ publicId: order.publicId, content, clientNonce: crypto.randomUUID(), coba: 0 });
}

/** Kirim pesan yang mengantre; yang gagal dicoba lagi pada panggilan berikutnya (tiap poll). */
async function kirimChatAdmin(bot) {
  const giliran = antreanChat;
  antreanChat = [];
  for (const p of giliran) {
    try {
      await bot.sendChatMessage({ content: p.content, clientNonce: p.clientNonce });
      console.log(`💬 [CHAT ADMIN] #${p.publicId} dikabarkan ke admin RierBux`);
    } catch (err) {
      p.coba += 1;
      if (p.coba < MAKS_COBA_CHAT) antreanChat.push(p);
      const lanjut = p.coba < MAKS_COBA_CHAT ? "dicoba lagi" : "BERHENTI dicoba, kabari admin manual lewat Chat RierBux";
      console.error(`⚠️  [CHAT ADMIN] #${p.publicId} gagal (${p.coba}/${MAKS_COBA_CHAT}): ${err.message} → ${lanjut}`);
    }
  }
}

module.exports = { titipAkun, pasangAkun, antrekanChatAdmin, kirimChatAdmin };
