require("dotenv").config();
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const express = require("express");
const { Server } = require("socket.io");
const { MongoClient } = require("mongodb");
const QUIZ = require("./quiz-data");

const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI;
const DB_NAME = process.env.DB_NAME || "live_experiment";
const ADMIN_KEY = process.env.ADMIN_KEY;

if (!MONGODB_URI || !ADMIN_KEY) {
  console.error("MONGODB_URI dan ADMIN_KEY wajib diisi di file .env");
  process.exit(1);
}

const app = express();
const server = http.createServer(app);
app.disable("x-powered-by"); // jangan beri tahu penyerang framework yang dipakai
app.set("trust proxy", 1); // Railway berada di depan server; req.ip = IP klien

/* header keamanan: blokir clickjacking, sniffing tipe file, dan skrip dari domain lain */
const CSP = [
  "default-src 'self'",
  "script-src 'self' https://cdnjs.cloudflare.com",
  "worker-src 'self' blob: https://cdnjs.cloudflare.com", // worker PDF.js
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' ws: wss:", // socket.io ke server sendiri
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'"
].join("; ");
app.use((req, res, next) => {
  res.setHeader("Content-Security-Policy", CSP);
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  next();
});

// socket.io hanya menerima koneksi dari halaman situs ini sendiri (tanpa header Origin = klien non-browser, tetap boleh)
const io = new Server(server, {
  maxHttpBufferSize: 1e5, // payload maks ~100 KB
  allowRequest: (req, cb) => {
    const origin = req.headers.origin;
    if (!origin) return cb(null, true);
    try { cb(null, new URL(origin).host === req.headers.host); } catch (e) { cb(null, false); }
  }
});
app.get("/info.html", (req, res) => res.redirect("/")); // info sudah digabung ke index.html
app.use(express.static(path.join(__dirname, "public")));

/* ---------- helpers ---------- */
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();
const validAdmin = (key) => typeof key === "string" && crypto.timingSafeEqual(sha(key), sha(ADMIN_KEY));
const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const isUid = (v) => typeof v === "string" && /^[a-z0-9]{16,40}$/.test(v);
const noop = () => { };
// klien bisa mengirim apa saja sebagai argumen terakhir: kalau bukan fungsi, abaikan (dulu: TypeError -> seluruh server mati)
const safeAck = (a) => (typeof a === "function" ? a : noop);
// jaring pengaman: satu error tak tertangani tidak boleh mematikan server untuk semua peserta
process.on("unhandledRejection", (e) => console.error("unhandledRejection:", e && e.message));
process.on("uncaughtException", (e) => console.error("uncaughtException:", e && e.message));
const MAX_MS = 3600000; // batas wajar waktu satu permainan: 1 jam
/* game memilah: 12 benda, tiap jawaban benar ada jeda otomatis 1,2 detik, jadi satu permainan utuh
   mustahil di bawah ~10 detik. Skor di luar aturan ini ditolak supaya leaderboard berhadiah tidak mudah dipalsukan. */
const GAME_ITEMS = 12;
const MIN_GAME_MS = 10000;

/* batas percobaan: kunci admin salah 10x per IP -> dikunci 5 menit; peserta baru per IP dibatasi (satu kelas bisa berbagi IP kampus) */
const ipOf = (x) => String((x.headers && x.headers["x-forwarded-for"] || "").split(",").pop().trim() || x.address || x.ip || "?");
const adminFails = new Map(); // ip -> { n, until }
const ADMIN_MAX_FAILS = 10, ADMIN_LOCK_MS = 5 * 60 * 1000; // longgar: satu kelas bisa berbagi IP kampus dengan admin
function adminLocked(ip) { const f = adminFails.get(ip); return !!(f && f.until > Date.now()); }
function adminFail(ip) {
  const f = adminFails.get(ip) || { n: 0, until: 0 };
  f.n++; if (f.n >= ADMIN_MAX_FAILS) { f.until = Date.now() + ADMIN_LOCK_MS; f.n = 0; console.warn("admin dikunci sementara untuk", ip); }
  adminFails.set(ip, f);
}
const joinCount = new Map(); // ip -> { n, reset }
const JOIN_MAX = 300, JOIN_WINDOW_MS = 10 * 60 * 1000;
function joinAllowed(ip) {
  const now = Date.now(), j = joinCount.get(ip);
  if (!j || j.reset < now) { joinCount.set(ip, { n: 1, reset: now + JOIN_WINDOW_MS }); return true; }
  return ++j.n <= JOIN_MAX;
}
setInterval(() => { // bersihkan catatan lama supaya memori tidak terus bertambah
  const now = Date.now();
  adminFails.forEach((f, k) => { if (f.until < now && !f.n) adminFails.delete(k); });
  joinCount.forEach((j, k) => { if (j.reset < now) joinCount.delete(k); });
}, 10 * 60 * 1000).unref();
// cek kunci admin dari HTTP (header x-admin-key), dengan batas percobaan yang sama
function adminHttp(req, res) {
  const ip = ipOf(req);
  if (adminLocked(ip)) { res.status(429).json({ error: "Terlalu banyak percobaan. Coba lagi dalam 5 menit." }); return false; }
  if (!validAdmin(req.get("x-admin-key"))) { adminFail(ip); res.status(401).json({ error: "Unauthorized" }); return false; }
  return true;
}

/* hadiah leaderboard memilah sampah (rupiah) dan pilihan e-wallet untuk pencairan */
const PRIZES = { 1: 100000, 2: 50000, 3: 25000 };
const EWALLETS = ["ShopeePay", "OVO", "DANA", "GoPay", "BCA"];
// normalisasi nomor: buang spasi/strip/titik, awalan +62 atau 62 jadi 0. Kembalikan null kalau formatnya tidak masuk akal.
function cleanWalletNumber(type, raw) {
  let n = String(raw || "").replace(/[\s.\-()]/g, "");
  if (!/^\+?\d+$/.test(n)) return null;
  if (type === "BCA") return /^\d{10}$/.test(n) ? n : null; // nomor rekening BCA: 10 digit
  n = n.replace(/^\+?62/, "0");
  return /^08\d{8,12}$/.test(n) ? n : null; // nomor HP yang terdaftar di e-wallet
}

/* Pre-task dan post-task memakai soal yang sama (quiz-data.js).
   Kunci jawaban hanya ada di server; browser menerima pertanyaan dan pilihan saja. */
const PUBLIC_QUIZ = QUIZ.map(({ q, o }) => ({ q, o }));

function cleanQuiz(d) {
  if (!d || typeof d !== "object" || !Array.isArray(d.jawaban) || d.jawaban.length !== QUIZ.length) return null;
  for (let i = 0; i < QUIZ.length; i++) {
    const j = d.jawaban[i];
    if (!Number.isInteger(j) || j < 0 || j >= QUIZ[i].o.length) return null;
  }
  const jawaban = d.jawaban.slice();
  const skor = jawaban.reduce((n, j, i) => n + (j === QUIZ[i].a ? 1 : 0), 0);
  return { jawaban, skor };
}

// hasil lengkap, dikirim hanya setelah post-task tersimpan: skor pre, skor post, skor terbaik
// latihan memilah, serta pembahasan tiap soal (jawaban pre dan post disandingkan dengan kunci)
function buildResult(doc) {
  if (!doc || !doc.post || !Array.isArray(doc.post.jawaban)) return null;
  const prePicks = doc.pre && Array.isArray(doc.pre.jawaban) ? doc.pre.jawaban : [];
  const g = doc.game && Number.isInteger(doc.game.best) ? doc.game : null;
  return {
    skor: doc.post.skor,
    preSkor: doc.pre && Number.isInteger(doc.pre.skor) ? doc.pre.skor : null,
    total: QUIZ.length,
    game: g ? { best: g.best, first: Number.isInteger(g.first) ? g.first : null, total: g.total, plays: g.plays || 0 } : null,
    review: QUIZ.map((it, i) => ({
      picked: doc.post.jawaban[i],
      prePicked: Number.isInteger(prePicks[i]) ? prePicks[i] : -1,
      a: it.a,
      t: it.t
    }))
  };
}

// top 3 permainan PERTAMA (game.first): skor tertinggi dulu, seri dipecah waktu tercepat (game.firstMs), lalu nama.
// Data tanpa waktu dianggap paling lambat. Permainan ulang tidak dihitung, supaya adil bagi yang baru main sekali.
async function topScorers(uid) {
  const docs = await users.find(
    { "game.first": { $gte: 1 } },
    { projection: { nama: 1, "game.first": 1, "game.firstMs": 1, "game.total": 1, payout: 1 } }
  ).toArray();
  if (!docs.length) return null; // belum ada yang mencetak skor
  const ms = (d) => (Number.isInteger(d.game.firstMs) ? d.game.firstMs : Infinity);
  docs.sort((x, y) => (y.game.first - x.game.first) || (ms(x) - ms(y)) || String(x.nama).localeCompare(String(y.nama)));
  const rows = docs.map((d, i) => ({
    rank: i + 1, nama: d.nama, skor: d.game.first, total: d.game.total,
    ms: Number.isInteger(d.game.firstMs) ? d.game.firstMs : null, me: d._id === uid,
    prize: PRIZES[i + 1] || 0
  }));
  const mine = rows.find((r) => r.me);
  // data hadiah hanya untuk pemilik akun; nomor dikirim tersamar (4 digit terakhir)
  let winner = null;
  if (mine && mine.rank <= 3) {
    const pd = docs[mine.rank - 1].payout;
    winner = {
      rank: mine.rank, prize: mine.prize,
      payout: pd && pd.number ? { ewallet: pd.ewallet, last4: String(pd.number).slice(-4), len: String(pd.number).length } : null
    };
  }
  return { list: rows.slice(0, 3), myRank: mine ? mine.rank : null, count: rows.length, winner };
}

// hasil lengkap + peserta terbaik. Kegagalan mengambil peserta terbaik tidak boleh menggagalkan penyimpanan post-task.
async function resultFor(doc, uid) {
  const r = buildResult(doc);
  if (!r) return null;
  try { r.top = await topScorers(uid); } catch (e) { console.error("top:", e.message); r.top = null; }
  return r;
}

/* ---------- state + database ---------- */
let users, state, archive;
let phase = "wait"; // "wait" (waiting room, sesi materi) | "simulator" | "post"
let sessionId = crypto.randomBytes(8).toString("hex"); // berganti setiap admin menekan reset

let statsTimer = null;
function pushStats() {
  if (statsTimer) return; // gabungkan banyak event jadi satu update
  statsTimer = setTimeout(async () => {
    statsTimer = null;
    try {
      const [total, preDone, postDone, gameDone] = await Promise.all([
        users.countDocuments({}),
        users.countDocuments({ pre: { $exists: true } }),
        users.countDocuments({ post: { $exists: true } }),
        users.countDocuments({ "game.first": { $exists: true } })
      ]);
      const room = io.sockets.adapter.rooms.get("users");
      io.to("admins").emit("stats", { phase, online: room ? room.size : 0, total, preDone, postDone, gameDone });
    } catch (e) { console.error("stats:", e.message); }
  }, 300);
}

/* ---------- socket.io ---------- */
io.on("connection", (socket) => {
  /* user masuk / masuk kembali (refresh, sinyal putus) */
  socket.on("user:join", async (p, ack) => {
    ack = safeAck(ack);
    try {
      const uid = p && p.uid, nama = str(p && p.nama, 60);
      const sid = p && p.sid;
      if (!isUid(uid) || nama.length < 2) return ack({ ok: false, error: "Nama atau ID tidak valid." });
      if (sid) {
        if (sid !== sessionId) return ack({ ok: false, reset: true }); // browser dari sesi lama
      } else if (await users.findOne({ _id: uid }, { projection: { _id: 1 } })) {
        return ack({ ok: false, reset: true }); // ID lama tanpa tanda sesi
      } else if (!joinAllowed(ipOf(socket.handshake))) { // peserta baru: cegah pengisian database massal dari satu IP
        return ack({ ok: false, error: "Terlalu banyak peserta baru dari jaringan ini. Coba lagi beberapa menit lagi." });
      }
      socket.data.uid = uid;
      socket.data.sid = sessionId;
      socket.join("users");
      // upsert: dokumen dibuat sekali per User ID, selanjutnya hanya diperbarui
      await users.updateOne(
        { _id: uid },
        { $set: { nama, lastSeen: new Date() }, $setOnInsert: { createdAt: new Date() } },
        { upsert: true }
      );
      const doc = await users.findOne({ _id: uid }, { projection: { pre: 1, post: 1, game: 1 } });
      const result = await resultFor(doc, uid);
      ack({ ok: true, sid: sessionId, phase, hasPre: !!doc.pre, hasPost: !!doc.post, quiz: PUBLIC_QUIZ, result });
      pushStats();
    } catch (e) { console.error("join:", e.message); ack({ ok: false, error: "Server bermasalah." }); }
  });

  /* simpan pre-task: hanya sekali, tidak bisa ditimpa */
  socket.on("pre:submit", async (data, ack) => {
    ack = safeAck(ack);
    try {
      const uid = socket.data.uid;
      if (!uid) return ack({ ok: false, error: "Belum masuk sesi." });
      if (socket.data.sid !== sessionId) return ack({ ok: false, reset: true });
      const pre = cleanQuiz(data);
      if (!pre) return ack({ ok: false, error: "Jawaban belum lengkap atau tidak valid." });
      const r = await users.updateOne(
        { _id: uid, pre: { $exists: false } },
        { $set: { pre, preAt: new Date() } }
      );
      ack({ ok: true, duplicate: r.matchedCount === 0, phase }); // kirim ulang = aman
      pushStats();
    } catch (e) { console.error("pre:", e.message); ack({ ok: false, error: "Gagal menyimpan." }); }
  });

  /* simpan post-task: update dokumen yang sama, data pre-task tidak disentuh */
  socket.on("post:submit", async (data, ack) => {
    ack = safeAck(ack);
    try {
      const uid = socket.data.uid;
      if (!uid) return ack({ ok: false, error: "Belum masuk sesi." });
      if (socket.data.sid !== sessionId) return ack({ ok: false, reset: true });
      if (phase !== "post") return ack({ ok: false, error: "Post-task belum dibuka admin." });
      const post = cleanQuiz(data);
      if (!post) return ack({ ok: false, error: "Jawaban belum lengkap atau tidak valid." });
      const doc = await users.findOneAndUpdate(
        { _id: uid, pre: { $exists: true }, post: { $exists: false } },
        { $set: { post, postAt: new Date() } },
        { returnDocument: "after", projection: { pre: 1, post: 1, game: 1 } }
      );
      if (!doc) {
        const cur = await users.findOne({ _id: uid }, { projection: { pre: 1, post: 1, game: 1 } });
        if (cur && cur.post) return ack({ ok: true, duplicate: true, result: await resultFor(cur, uid) });
        return ack({ ok: false, error: "Selesaikan pre-task terlebih dahulu." });
      }
      ack({ ok: true, result: await resultFor(doc, uid) });
      pushStats();
    } catch (e) { console.error("post:", e.message); ack({ ok: false, error: "Gagal menyimpan." }); }
  });

  /* skor latihan memilah: simpan skor permainan pertama (sekali), skor terbaik pribadi, dan jumlah permainan.
     Setelah post-task tersimpan, skor tidak diubah lagi. */
  socket.on("game:score", async (data, ack) => {
    ack = safeAck(ack);
    try {
      const uid = socket.data.uid;
      if (!uid) return ack({ ok: false, error: "Belum masuk sesi." });
      if (socket.data.sid !== sessionId) return ack({ ok: false, reset: true });
      if (phase === "wait") return ack({ ok: false, error: "Simulasi belum dibuka admin." });
      const skor = data && data.skor, total = data && data.total;
      const ms = data && data.ms;
      // skor ikut menentukan hadiah: jumlah benda harus sesuai game, dan waktu wajib ada serta masuk akal
      if (!Number.isInteger(skor) || total !== GAME_ITEMS || skor < 0 || skor > total) {
        return ack({ ok: false, error: "Skor tidak valid." });
      }
      if (!Number.isInteger(ms) || ms < MIN_GAME_MS || ms > MAX_MS) return ack({ ok: false, error: "Waktu permainan tidak valid." });
      const msOk = ms;
      const mine = { _id: uid, pre: { $exists: true }, post: { $exists: false } };
      await users.updateOne({ ...mine, "game.first": { $exists: false } }, { $set: { "game.first": skor, "game.firstMs": msOk } });
      await users.updateOne(mine, { $max: { "game.best": skor }, $set: { "game.total": total, "game.lastAt": new Date() }, $inc: { "game.plays": 1 } });
      ack({ ok: true });
      pushStats();
    } catch (e) { console.error("game:", e.message); ack({ ok: false, error: "Gagal menyimpan." }); }
  });

  /* klaim hadiah top 3: simpan jenis e-wallet + nomor, sekali saja (tidak bisa ditimpa).
     Peringkat dihitung ulang di server, jadi tidak bisa dipalsukan dari browser. */
  socket.on("payout:save", async (data, ack) => {
    ack = safeAck(ack);
    try {
      const uid = socket.data.uid;
      if (!uid) return ack({ ok: false, error: "Belum masuk sesi." });
      if (socket.data.sid !== sessionId) return ack({ ok: false, reset: true });
      const ewallet = data && data.ewallet;
      if (!EWALLETS.includes(ewallet)) return ack({ ok: false, error: "Pilih jenis e-wallet." });
      const number = cleanWalletNumber(ewallet, data && data.number);
      if (!number) {
        return ack({ ok: false, error: ewallet === "BCA" ? "Nomor rekening BCA harus 10 digit." : "Nomor HP e-wallet tidak valid (contoh: 081234567890)." });
      }
      const doc = await users.findOne({ _id: uid }, { projection: { post: 1, payout: 1 } });
      if (!doc || !doc.post) return ack({ ok: false, error: "Selesaikan post-task terlebih dahulu." });
      if (doc.payout) return ack({ ok: true, duplicate: true, result: await resultFor(await users.findOne({ _id: uid }, { projection: { pre: 1, post: 1, game: 1 } }), uid) });
      const top = await topScorers(uid);
      if (!top || !top.winner) return ack({ ok: false, error: "Hadiah hanya untuk peserta top 3." });
      await users.updateOne(
        { _id: uid, payout: { $exists: false } },
        { $set: { payout: { ewallet, number, rank: top.winner.rank, prize: top.winner.prize, at: new Date() } } }
      );
      const fresh = await users.findOne({ _id: uid }, { projection: { pre: 1, post: 1, game: 1 } });
      ack({ ok: true, result: await resultFor(fresh, uid) });
      io.to("admins").emit("payouts:changed"); // panel admin menyegarkan tabel pencairan
    } catch (e) { console.error("payout:", e.message); ack({ ok: false, error: "Gagal menyimpan." }); }
  });

  /* ---- admin ---- */
  socket.on("admin:auth", (key, ack) => {
    ack = safeAck(ack);
    // dulu: putus koneksi setelah 5x salah, tapi bisa langsung sambung ulang dan menebak lagi. Sekarang dikunci per IP.
    const ip = ipOf(socket.handshake);
    if (adminLocked(ip)) { ack({ ok: false, locked: true }); return; }
    if (!validAdmin(key)) {
      adminFail(ip);
      ack({ ok: false, locked: adminLocked(ip) });
      return;
    }
    socket.data.admin = true;
    socket.join("admins");
    ack({ ok: true });
    pushStats();
  });

  socket.on("admin:set-phase", async (next, ack) => {
    ack = safeAck(ack);
    try {
      if (!socket.data.admin) return ack({ ok: false, error: "Unauthorized" });
      if (!["wait", "simulator", "post"].includes(next)) return ack({ ok: false, error: "Phase tidak valid" });
      phase = next;
      await state.updateOne({ _id: "session" }, { $set: { phase } }, { upsert: true });
      io.to("users").emit("phase:change", phase); // broadcast ke semua user aktif
      ack({ ok: true, phase });
      pushStats();
    } catch (e) { console.error("set-phase:", e.message); ack({ ok: false, error: "Server bermasalah." }); }
  });

  socket.on("admin:goto-info", (ack) => {
    ack = safeAck(ack);
    if (!socket.data.admin) return ack({ ok: false, error: "Unauthorized" });
    io.to("users").emit("goto:info");
    ack({ ok: true });
  });

  /* clear memory: arsipkan semua data user, hapus, lalu mulai sesi baru dari awal */
  socket.on("admin:reset", async (ack) => {
    ack = safeAck(ack);
    try {
      if (!socket.data.admin) return ack({ ok: false, error: "Unauthorized" });
      const docs = await users.find({}).toArray();
      if (docs.length) {
        const now = new Date();
        await archive.insertMany(docs.map(({ _id, ...rest }) => ({ ...rest, uid: _id, archivedAt: now })));
      }
      await users.deleteMany({});
      phase = "wait";
      sessionId = crypto.randomBytes(8).toString("hex");
      await state.updateOne({ _id: "session" }, { $set: { phase, sessionId } }, { upsert: true });
      io.to("users").emit("session:reset"); // semua user kembali ke Screen 0
      ack({ ok: true, cleared: docs.length });
      pushStats();
    } catch (e) { console.error("reset:", e.message); ack({ ok: false, error: "Server bermasalah." }); }
  });

  socket.on("disconnect", () => { if (socket.data.uid) pushStats(); });
});

/* ---------- export hasil (khusus admin) ---------- */
app.get("/api/export", async (req, res) => {
  if (!adminHttp(req, res)) return; // kunci admin + batas percobaan per IP
  try {
    const docs = await users.find({}).sort({ createdAt: 1 }).toArray();
    res.setHeader("Content-Disposition", 'attachment; filename="hasil.json"');
    res.json(docs);
  } catch (e) { res.status(500).json({ error: "Server bermasalah." }); }
});

/* ---------- data pencairan hadiah top 3 (khusus admin) ----------
   Berisi nomor e-wallet LENGKAP, jadi hanya lewat header x-admin-key (bukan lewat socket user). */
async function payoutRows() {
  const docs = await users.find(
    { "game.first": { $gte: 1 } },
    { projection: { nama: 1, "game.first": 1, "game.firstMs": 1, "game.total": 1, post: 1, payout: 1 } }
  ).toArray();
  const ms = (d) => (Number.isInteger(d.game.firstMs) ? d.game.firstMs : Infinity);
  docs.sort((x, y) => (y.game.first - x.game.first) || (ms(x) - ms(y)) || String(x.nama).localeCompare(String(y.nama)));
  const rows = [];
  docs.forEach((d, i) => {
    const rank = i + 1;
    if (rank > 3 && !d.payout) return; // di luar top 3 dan tidak pernah klaim: tidak perlu ditampilkan
    rows.push({
      rank, uid: d._id, nama: d.nama,
      skor: d.game.first, total: d.game.total,
      ms: Number.isInteger(d.game.firstMs) ? d.game.firstMs : null,
      prize: PRIZES[rank] || 0,
      postDone: !!d.post,
      status: d.payout ? "sudah" : "belum",
      ewallet: d.payout ? d.payout.ewallet : null,
      number: d.payout ? d.payout.number : null,
      claimedRank: d.payout ? d.payout.rank : null,
      claimedPrize: d.payout ? d.payout.prize : null,
      claimedAt: d.payout && d.payout.at ? new Date(d.payout.at).toISOString() : null
    });
  });
  return rows;
}

app.get("/api/payouts", async (req, res) => {
  if (!adminHttp(req, res)) return; // kunci admin + batas percobaan per IP
  try { res.json({ rows: await payoutRows() }); }
  catch (e) { console.error("payouts:", e.message); res.status(500).json({ error: "Server bermasalah." }); }
});

// sel CSV: kutip ganda di-escape, dan awalan = + - @ dinetralkan supaya Excel tidak menjalankannya sebagai rumus
function csvCell(v) {
  let t = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return '"' + t.replace(/"/g, '""') + '"';
}
app.get("/api/payouts.csv", async (req, res) => {
  if (!adminHttp(req, res)) return; // kunci admin + batas percobaan per IP
  try {
    const rows = await payoutRows();
    const head = ["Peringkat", "Nama", "Skor", "Total soal", "Waktu (detik)", "Hadiah (Rp)", "Status data", "E-wallet", "Nomor", "Peringkat saat klaim", "Waktu klaim", "User ID"];
    const lines = [head.map(csvCell).join(",")];
    rows.forEach((r) => {
      const status = r.status === "sudah" ? "Sudah isi data" : (r.postDone ? "Belum isi data" : "Belum post-task");
      // nomor sudah divalidasi hanya angka: dibungkus ="..." agar Excel tidak membuang angka 0 di depan
      const num = r.number ? '="' + r.number + '"' : "";
      lines.push([
        r.rank, r.nama, r.skor, r.total, r.ms === null ? "" : (r.ms / 1000).toFixed(1), r.prize, status,
        r.ewallet || "", null, r.claimedRank || "", r.claimedAt || "", r.uid
      ].map((v, i) => (i === 8 ? num : csvCell(v))).join(","));
    });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="pencairan-top3.csv"');
    res.send("\ufeff" + lines.join("\r\n") + "\r\n");
  } catch (e) { console.error("payouts.csv:", e.message); res.status(500).json({ error: "Server bermasalah." }); }
});

/* halaman 404 yang ramah (setelah semua rute lain) */
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, "public", "404.html")));

/* ---------- start ---------- */
(async function start() {
  const client = new MongoClient(MONGODB_URI);
  await client.connect();
  const db = client.db(DB_NAME);
  users = db.collection("users");
  state = db.collection("state");
  archive = db.collection("users_archive");
  const saved = await state.findOne({ _id: "session" });
  if (saved && saved.phase) phase = saved.phase; // phase bertahan walau server restart
  if (saved && saved.sessionId) sessionId = saved.sessionId;
  else await state.updateOne({ _id: "session" }, { $set: { phase, sessionId } }, { upsert: true });
  server.listen(PORT, () => console.log("Server jalan di http://localhost:" + PORT + " (phase: " + phase + ")"));
})().catch((e) => { console.error("Gagal start:", e.message); process.exit(1); });
