(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var KEY = "sim-guest";
  var STEP = "sim-step";   // "info" = peserta sudah lanjut dari latihan memilah ke info daur ulang
  var SCREENS = ["s0", "s1", "swait", "s2", "sinfo", "s3"];
  var PAGE_NAMES = { s0: "Masuk", s1: "Pre-task", swait: "Waiting room", s2: "Latihan memilah", sinfo: "Info daur ulang", s3: "Post-task" }; // DEMO
  var socket = io();

  /* identitas guest: User ID acak dibuat di browser, disimpan supaya refresh tidak membuat dokumen baru */
  function randId() {
    var a = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }
  var guest = null;
  try { guest = JSON.parse(localStorage.getItem(KEY)); } catch (e) { }
  if (!guest || !guest.uid || !guest.nama) guest = null;

  var phase = "wait", hasPre = false, hasPost = false;
  var quiz = null;          // pertanyaan dan pilihan dari server (tanpa kunci jawaban)
  var pilah = null, pilahTried = false;
  var current = null;
  function getStep() { try { return localStorage.getItem(STEP); } catch (e) { return null; } }
  function setStep(v) { try { if (v) localStorage.setItem(STEP, v); else localStorage.removeItem(STEP); } catch (e) { } }
  var playStart = null;     // waktu sentuhan pertama pada permainan yang sedang berjalan
  var lastTop = null;       // data leaderboard terbaru dari server (dipakai claim hadiah dan podium)

  /* ---------- kuis (dipakai pre-task dan post-task, desain sama dengan kuis di situs) ---------- */
  function makeQuiz(boxId, countId, errId) {
    var Q = { picks: [], cards: [] };
    Q.answered = function () { return Q.picks.filter(function (p) { return p >= 0; }).length; };
    Q.update = function () { $(countId).textContent = "Terjawab " + Q.answered() + " dari " + quiz.length; };
    Q.complete = function () { return !!quiz && Q.picks.length === quiz.length && Q.answered() === quiz.length; };
    Q.render = function () {
      var box = $(boxId);
      box.textContent = "";
      Q.picks = quiz.map(function () { return -1; });
      Q.cards = [];
      quiz.forEach(function (it, qi) {
        var card = document.createElement("div"); card.className = "q";
        var h = document.createElement("h3"); h.textContent = (qi + 1) + ". " + it.q; card.appendChild(h);
        var opts = document.createElement("div"); opts.className = "opts"; opts.setAttribute("role", "group");
        opts.setAttribute("aria-label", "Pilihan jawaban pertanyaan " + (qi + 1));
        var why = document.createElement("p"); why.className = "why-text"; why.setAttribute("aria-live", "polite");
        var btns = [];
        it.o.forEach(function (txt, oi) {
          var b = document.createElement("button"); b.type = "button"; b.className = "opt"; b.textContent = txt;
          b.setAttribute("aria-pressed", "false");
          b.addEventListener("click", function () {
            Q.picks[qi] = oi;
            $(errId).textContent = "";
            card.classList.remove("missing");
            btns.forEach(function (x, xi) {
              x.classList.toggle("picked", xi === oi);
              x.setAttribute("aria-pressed", xi === oi ? "true" : "false");
            });
            Q.update();
          });
          btns.push(b); opts.appendChild(b);
        });
        card.appendChild(opts); card.appendChild(why); box.appendChild(card);
        Q.cards.push({ btns: btns, why: why, el: card });
      });
      Q.update();
    };
    /* kuis belum lengkap: tandai soal yang belum dijawab, sebut nomornya, lalu gulir ke soal pertama yang terlewat */
    Q.flagMissing = function () {
      var miss = [];
      Q.picks.forEach(function (p, i) {
        var off = p < 0;
        if (Q.cards[i]) Q.cards[i].el.classList.toggle("missing", off);
        if (off) miss.push(i + 1);
      });
      if (!miss.length) return;
      $(errId).textContent = (miss.length === 1 ? "Pertanyaan nomor " + miss[0] + " belum dijawab."
        : "Pertanyaan nomor " + miss.slice(0, -1).join(", ") + " dan " + miss[miss.length - 1] + " belum dijawab.");
      var first = Q.cards[miss[0] - 1];
      if (first) {
        var calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        try { first.el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" }); } catch (e) { first.el.scrollIntoView(); }
        if (first.btns[0]) first.btns[0].focus({ preventScroll: true });
      }
    };
    Q.clear = function () { $(boxId).textContent = ""; $(countId).textContent = ""; Q.picks = []; Q.cards = []; };
    return Q;
  }
  var pre = makeQuiz("quiz-pre", "pre-count", "err1");
  var post = makeQuiz("quiz-post", "post-count", "err3");

  function ensureQuiz() {
    if (!quiz) return;
    if (!pre.cards.length) pre.render();
    if (!post.cards.length) post.render();
  }

  function fmtMs(ms) {
    if (ms == null) return "-";
    var d = ms / 1000;
    if (d < 60) return d.toFixed(1).replace(".", ",") + " dtk";
    return Math.floor(d / 60) + " mnt " + Math.round(d % 60) + " dtk";
  }

  /* hasil setelah post-task: skor pre, skor post, skor terbaik latihan memilah,
     lalu tandai jawaban benar dan salah beserta penjelasan dan jawaban pre-task di tiap soal */
  function showResult(r) {
    $("post-done").hidden = false;
    $("post-actions").hidden = true;
    $("post-intro").textContent = "Post-task selesai.";
    $("err3").textContent = "";
    if (!r) { $("res-grid").hidden = true; $("res-note").textContent = ""; $("res-top").hidden = true; lastTop = null; updateClaim(); return; }
    $("res-grid").hidden = false;
    $("res-pre").textContent = r.preSkor == null ? "-" : r.preSkor + " / " + r.total;
    $("res-post").textContent = r.skor + " / " + r.total;
    $("res-game").textContent = r.game ? r.game.best + " / " + r.game.total : "Belum main";
    if (r.preSkor == null) { $("res-note").textContent = ""; }
    else {
      var d = r.skor - r.preSkor;
      $("res-note").textContent = d > 0 ? "Skor post-task naik " + d + " poin dibanding pre-task."
        : d === 0 ? "Skor post-task sama dengan pre-task."
          : "Skor post-task turun " + (-d) + " poin dibanding pre-task.";
    }
    var t = r.top;
    lastTop = t || null;
    updateClaim();
    $("res-top").hidden = !t;
    if (t) {
      var ol = $("res-top-list"); ol.textContent = "";
      t.list.forEach(function (row) {
        var li = document.createElement("li"); if (row.me) li.className = "me";
        var rk = document.createElement("span"); rk.className = "rk"; rk.textContent = "#" + row.rank;
        var nm = document.createElement("span"); nm.className = "nm"; nm.textContent = row.nama + (row.me ? " (kamu)" : "");
        var sc = document.createElement("span"); sc.className = "sc"; sc.textContent = row.skor + " / " + row.total + " \u00b7 " + fmtMs(row.ms);
        li.appendChild(rk); li.appendChild(nm); li.appendChild(sc); ol.appendChild(li);
      });
      var note = "Dihitung dari permainan pertama. Skor sama dipecah waktu tercepat.";
      if (t.myRank && t.myRank > 3) note += " Peringkatmu: #" + t.myRank + " dari " + t.count + " peserta.";
      else if (!t.myRank && r.game && r.game.first != null) note += " Permainan pertamamu: " + r.game.first + " / " + r.game.total + ".";
      $("res-top-score").textContent = note;
    }
    r.review.forEach(function (rv, i) {
      var c = post.cards[i]; if (!c) return;
      c.btns.forEach(function (b, bi) {
        b.disabled = true;
        b.classList.remove("picked");
        b.setAttribute("aria-pressed", bi === rv.picked ? "true" : "false");
        if (bi === rv.a) b.classList.add("right");
        if (bi === rv.picked && rv.picked !== rv.a) b.classList.add("wrong");
      });
      c.why.textContent = "";
      c.why.appendChild(document.createTextNode((rv.picked === rv.a ? "Benar. " : "Belum tepat. ") + rv.t));
      if (quiz && quiz[i] && rv.prePicked >= 0 && quiz[i].o[rv.prePicked] !== undefined) {
        c.why.appendChild(document.createElement("br"));
        c.why.appendChild(document.createTextNode("Jawaban pre-task: " + quiz[i].o[rv.prePicked] + (rv.prePicked === rv.a ? " (tepat)" : " (belum tepat)")));
      }
    });
  }

  /* ---------- layar ---------- */
  function show(id) {
    SCREENS.forEach(function (x) { $(x).hidden = x !== id; });
    // DEMO: tandai halaman aktif dengan warna DAN teks "Kamu di sini", serta tampilkan di tombol melayang
    Array.prototype.forEach.call(document.querySelectorAll(".jump-btn[data-go]"), function (b) {
      var on = b.getAttribute("data-go") === id;
      b.classList.toggle("on", on);
      var tag = b.querySelector(".here");
      if (on) {
        b.setAttribute("aria-current", "page");
        if (!tag) { tag = document.createElement("span"); tag.className = "here"; tag.textContent = "Kamu di sini"; b.appendChild(tag); }
      } else {
        b.removeAttribute("aria-current");
        if (tag) tag.remove();
      }
    });
    if ($("jf-sub")) $("jf-sub").textContent = "Kamu di: " + (PAGE_NAMES[id] || "-");
    if ($("jump")) $("jump").hidden = !guest; // tombol Pindah halaman baru muncul setelah nama diisi
    var changed = current !== id;
    if (changed) { current = id; window.scrollTo(0, 0); }
    // adegan 3D dibuat sekali, saat layar latihan pertama kali tampil (ukuran kanvas baru bisa dibaca saat terlihat)
    if (id === "sinfo") { $("i-wait").hidden = hasPost; $("i-result").hidden = !hasPost; }
    if (id === "swait") {
      // DEMO: waiting room bisa dibuka tanpa pre-task, jadi teksnya menyesuaikan
      $("wait-title").textContent = hasPre ? "Pre-task selesai" : "Waiting room";
      $("wait-pre").textContent = hasPre ? "Jawaban pre-task kamu sudah tersimpan." : "Pre-task dilewati (mode demo).";
      initPdf();
    }
    document.title = (PAGE_NAMES[id] ? PAGE_NAMES[id] + " · " : "") + "Bank Sampah Simulator";
    // transisi pendek saat berganti layar (dimatikan oleh prefers-reduced-motion di style.css)
    if (changed) { var el = $(id); el.classList.remove("screen-in"); void el.offsetWidth; el.classList.add("screen-in"); }
    if (id === "s2" && !pilahTried && window.initPilah) {
      pilahTried = true;
      try { pilah = window.initPilah(); } catch (e) { console.error("3D:", e); }
    }
  }
  /* DEMO: tombol lewati (pre-task, waiting room, post-task) disimpan per browser.
     Perintah fase dari admin tetap berlaku dan menghapus lewati waiting room/post-task. */
  var SKIP = "demo-skip", skip = {};
  try { skip = JSON.parse(localStorage.getItem(SKIP)) || {}; } catch (e) { skip = {}; }
  function setSkip(k, v) {
    if (k) skip[k] = v; else skip = {};
    try { localStorage.setItem(SKIP, JSON.stringify(skip)); } catch (e) { }
  }
  function route() {
    if (!guest) return show("s0");
    if (!hasPre && !skip.pre) return show("s1");
    if (phase === "wait" && !skip.wait) return show("swait"); // waiting room: tunggu admin membuka simulasi
    if (phase === "post" && !skip.post) return show("s3");
    // urutan: pre-task, waiting room (swait), latihan memilah (s2), info daur ulang (sinfo), post-task (s3, dibuka admin)
    // yang sudah post-task ikut balik ke simulasi saat admin mengembalikan fase
    show(getStep() === "info" ? "sinfo" : "s2");
  }

  /* ---------- waiting room: pratinjau PDF materi ----------
     Dirender dengan PDF.js ke canvas, bukan iframe/embed, karena browser HP (iOS Safari, Chrome Android)
     tidak menampilkan semua halaman PDF di dalam iframe. PDF.js baru dimuat saat waiting room dibuka. */
  var PDF_URL = "BankSampah.pdf";
  var PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
  var PDFJS_WORKER = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  var pdfStarted = false, pdfDoc = null, pdfToken = 0, pdfWidth = 0, pdfTimer = null, pdfZoom = false;

  function pdfFail() {
    $("pdf-status").hidden = false;
    $("pdf-status").textContent = "Pratinjau tidak bisa dimuat. Tekan Buka PDF atau Unduh untuk membaca materinya.";
    pdfStarted = false; // boleh dicoba lagi saat waiting room dibuka berikutnya
  }
  function pdfRender() {
    if (!pdfDoc) return;
    var box = $("pdf-pages"), token = ++pdfToken;
    var w = Math.min(box.clientWidth || 320, 1600);
    pdfWidth = box.clientWidth;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var n = pdfDoc.numPages, i = 1;
    box.textContent = "";
    (function next() {
      if (token !== pdfToken || i > n) { if (token === pdfToken) $("pdf-status").hidden = true; return; }
      var num = i++;
      pdfDoc.getPage(num).then(function (page) {
        if (token !== pdfToken) return;
        var base = page.getViewport({ scale: 1 });
        var vp = page.getViewport({ scale: (w * dpr) / base.width });
        var cv = document.createElement("canvas");
        cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
        cv.className = "pdf-page";
        cv.setAttribute("role", "img");
        cv.setAttribute("aria-label", "Slide " + num + " dari " + n);
        box.appendChild(cv);
        return page.render({ canvasContext: cv.getContext("2d"), viewport: vp }).promise.then(next);
      }).catch(function (e) { console.error("pdf:", e); if (token === pdfToken) pdfFail(); });
    })();
  }
  function initPdf() {
    if (pdfStarted) { if (pdfDoc && $("pdf-pages").clientWidth !== pdfWidth) pdfRender(); return; }
    pdfStarted = true;
    $("pdf-status").hidden = false; $("pdf-status").textContent = "Memuat materi...";
    function open() {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
      window.pdfjsLib.getDocument(PDF_URL).promise.then(function (doc) { pdfDoc = doc; pdfRender(); }).catch(function (e) { console.error("pdf:", e); pdfFail(); });
    }
    if (window.pdfjsLib) return open();
    var sc = document.createElement("script");
    sc.src = PDFJS; sc.async = true; sc.onload = open; sc.onerror = pdfFail;
    document.head.appendChild(sc);
  }
  // putar layar HP / ubah ukuran jendela: render ulang supaya tetap tajam dan pas lebar
  window.addEventListener("resize", function () {
    clearTimeout(pdfTimer);
    pdfTimer = setTimeout(function () {
      if (!$("swait").hidden && pdfDoc && Math.abs($("pdf-pages").clientWidth - pdfWidth) > 20) pdfRender();
    }, 250);
  });
  // layar sempit: tombol Perbesar melebarkan slide (bisa digeser ke samping) supaya teks slide terbaca
  $("pdf-zoom").hidden = false;
  $("pdf-zoom").addEventListener("click", function () {
    pdfZoom = !pdfZoom;
    $("pdf-box").classList.toggle("zoomed", pdfZoom);
    $("pdf-zoom").setAttribute("aria-pressed", pdfZoom ? "true" : "false");
    $("pdf-zoom").textContent = pdfZoom ? "Perkecil" : "Perbesar";
    pdfRender();
  });

  /* kirim event dengan ack + timeout; aman dikirim ulang karena server menolak duplikat */
  function send(ev, payload, btn, errEl, onOk) {
    errEl.textContent = "";
    var old = btn.textContent;
    btn.disabled = true; btn.textContent = "Menyimpan...";
    socket.timeout(8000).emit(ev, payload, function (err, res) {
      btn.disabled = false; btn.textContent = old;
      if (err || !res) { errEl.textContent = "Koneksi bermasalah. Tekan Kirim jawaban lagi."; return; }
      if (res.reset) { resetLocal(); return; }
      if (!res.ok) { errEl.textContent = res.error || "Gagal menyimpan."; return; }
      onOk(res);
    });
  }

  /* sesi di-reset admin: hapus identitas lokal dan kembali ke layar nama */
  function resetLocal() {
    try { localStorage.removeItem(KEY); localStorage.removeItem("bsp-best"); } catch (e) { }
    setStep(null); setSkip(null);
    guest = null; phase = "wait"; hasPre = false; hasPost = false; quiz = null; playStart = null;
    $("f-gate").reset();
    pre.clear(); post.clear();
    lastTop = null; closeClaimUi(); updateClaim();
    $("post-done").hidden = true; $("post-actions").hidden = false;
    $("post-intro").textContent = "Jawab 10 pertanyaan yang sama seperti di awal. Pilih satu jawaban untuk tiap pertanyaan. Jawaban tidak bisa diubah setelah dikirim.";
    $("err1").textContent = ""; $("err3").textContent = "";
    $("err0").textContent = "Sesi dimulai ulang oleh admin. Masukkan namamu lagi.";
    if (pilah) pilah.restart();
    if (window.praktikReset) window.praktikReset();
    show("s0");
  }

  function join() {
    if (!guest) return;
    socket.emit("user:join", { uid: guest.uid, nama: guest.nama, sid: guest.sid }, function (res) {
      if (res && res.reset) { resetLocal(); return; }
      if (!res || !res.ok) { $("err0").textContent = (res && res.error) || "Gagal masuk sesi."; show("s0"); return; }
      if (res.sid && guest.sid !== res.sid) {
        guest.sid = res.sid;
        try { localStorage.setItem(KEY, JSON.stringify(guest)); } catch (e) { }
      }
      phase = res.phase; hasPre = res.hasPre; hasPost = res.hasPost;
      if (res.quiz && !quiz) quiz = res.quiz;
      ensureQuiz();
      if (hasPost) showResult(res.result);
      route();
      maybeTour(); // DEMO: panduan pertama kali setelah masuk
    });
  }

  socket.on("connect", function () { $("conn").textContent = "Terhubung"; $("conn").classList.remove("off"); join(); });
  socket.on("disconnect", function () { $("conn").textContent = "Menyambung ulang..."; $("conn").classList.add("off"); });
  socket.on("phase:change", function (p) { // perintah force redirect dari admin
    phase = p;
    setSkip("wait", false); setSkip("post", false); // perintah admin menang atas tombol lewati
    route();
    if (p === "post" && hasPost) join(); // yang sudah post-task: ambil ulang hasil supaya leaderboard terbaru
  });

  socket.on("goto:info", function () {
    if (guest && hasPost) show("sinfo");
  });

  socket.on("session:reset", resetLocal); // admin menekan clear memory

  /* waktu satu permainan: dari sentuhan/klik pertama di area game sampai selesai */
  function markStart() { if (playStart === null) playStart = Date.now(); }
  $("game").addEventListener("pointerdown", markStart, true);
  $("game").addEventListener("click", markStart, true); // keyboard

  /* skor + waktu latihan memilah dikirim ke server tiap selesai main (leaderboard hanya memakai permainan pertama) */
  window.addEventListener("pilah:finish", function (e) {
    if (!guest || !e.detail) return;
    var payload = { skor: e.detail.skor, total: e.detail.total };
    if (playStart !== null) payload.ms = Math.round(Date.now() - playStart);
    playStart = null;
    socket.timeout(8000).emit("game:score", payload, function (err, res) {
      if (!err && res && res.reset) resetLocal();
    });
  });

  /* Layar 0: nama */
  $("f-gate").addEventListener("submit", function (e) {
    e.preventDefault();
    var nama = $("nama").value.trim();
    if (nama.length < 2) { $("err0").textContent = "Nama minimal 2 karakter."; return; }
    try { localStorage.removeItem("bsp-best"); } catch (er) { } // skor terbaik milik peserta sebelumnya di perangkat ini
    setStep(null); setSkip(null);
    try { localStorage.removeItem(TOUR); } catch (er) { } // peserta/juri baru: tampilkan panduan lagi
    tourOpened = false;
    guest = { uid: randId(), nama: nama };
    try { localStorage.setItem(KEY, JSON.stringify(guest)); } catch (er) { }
    $("err0").textContent = "";
    if (socket.connected) join(); // kalau belum tersambung, handler "connect" yang memanggil join()
  });

  /* perpindahan latihan memilah <-> info daur ulang */
  $("g-next").addEventListener("click", function () { setStep("info"); route(); });
  $("i-back").addEventListener("click", function () { setStep(null); route(); });
  $("i-res").addEventListener("click", function () { show("s3"); });

  /* DEMO: tombol lewati */
  /* DEMO: aturan skor. Lewati = 10/10, kirim = sesuai jawaban, buka lewat menu Pindah halaman = mulai lagi dari 0 */
  function demoScore(kind, skor, cb) {
    socket.timeout(8000).emit("demo:set-score", { kind: kind, skor: skor }, function (err, res) {
      if (err || !res || !res.ok) return; // gagal: skor lama tetap, tidak menghalangi navigasi
      hasPre = res.hasPre; hasPost = res.hasPost;
      if (cb) cb(res);
    });
  }
  function resetPostUi() { // form post-task kosong lagi (pembahasan dan kunci jawaban disembunyikan)
    if (quiz) post.render();
    $("post-done").hidden = true; $("post-actions").hidden = false; $("err3").textContent = "";
    $("post-intro").textContent = "Jawab 10 pertanyaan yang sama seperti di awal. Pilih satu jawaban untuk tiap pertanyaan.";
  }
  // setelah pre-task selalu mampir ke waiting room (materi) dulu, apa pun fasenya
  $("skip-pre").addEventListener("click", function () { setSkip("pre", true); demoScore("pre", 10); show("swait"); });
  $("skip-wait").addEventListener("click", function () { setSkip("wait", true); route(); });
  $("skip-post").addEventListener("click", function () { // lewati = 10/10, langsung tampilkan hasil
    demoScore("post", 10, function (res) { showResult(res.result); window.scrollTo(0, 0); show("s3"); });
  });
  $("go-post").addEventListener("click", function () { show("s3"); });
  $("go-post2").addEventListener("click", function () { show("s3"); });
  $("res-back").addEventListener("click", function () { setSkip("post", true); setStep(null); route(); });

  /* DEMO: navigasi melayang, lompat ke halaman mana saja */

  /* ---------- DEMO: panduan interaktif (spotlight) ----------
     Layar digelapkan dan semua tombol diblokir, kecuali bagian yang dilingkari.
     Langkah "klik" baru maju setelah juri menekan bagian itu; Enter = tekan bagian itu (untuk keyboard).
     Muncul sekali per peserta setelah memasukkan nama; bisa dibuka lagi dari menu. */
  var TOUR = "demo-tour-done";
  var TOUR_STEPS = [
    { t: function () { return "Halo, " + (guest ? guest.nama : "juri") + "!"; },
      x: "Panduan ini menunjukkan alur peserta dari awal sampai akhir. Ikuti lingkarannya dan klik bagian yang ditunjuk." },
    // tiap halaman: dulu dijelaskan gunanya (Lanjut), baru diklik tombolnya
    { el: "#s1 .sec-head h1", t: "Halaman 1: Pre-task",
      x: "Gunanya mengukur pengetahuan awal peserta tentang bank sampah dan pemilahan, lewat 10 soal pilihan ganda. Skor ini nanti dibandingkan dengan post-task untuk melihat apakah simulasi membantu." },
    { el: "#skip-pre", click: true, t: "Halaman 1: Pre-task",
      x: "Di demo kamu tidak perlu menjawab. Klik Lewati pre-task." },
    { el: "#swait .sec-head h1", t: "Halaman 2: Waiting room",
      x: "Gunanya menahan semua peserta di titik yang sama selama sesi materi. Peserta membaca materi PDF, lalu admin membuka simulasi dan semua peserta pindah bersamaan secara real-time." },
    { el: "#skip-wait", click: true, t: "Halaman 2: Waiting room",
      x: "Di demo kamu tidak perlu menunggu admin. Klik Lewati, langsung ke simulasi." },
    { el: "#s2 .sec-head h1", t: "Halaman 3: Latihan memilah 3D",
      x: "Gunanya melatih memilah sampah secara langsung, bukan hanya membaca. Ada 12 benda kampus untuk dipilah ke 4 tong: tahan benda 3D lalu seret ke tong, atau pakai tombol tong. Skor percobaan pertama dan waktunya masuk leaderboard top 3." },
    { el: "#g-play", play: true, scroll: "#stage", t: "Coba dulu!",
      x: "Pilah 1 sampai 2 sampah, lalu tekan Lanjut." },
    { el: "#jump-fab", click: true, t: "Tombol Pindah halaman",
      x: "Tombol ini membawamu ke halaman mana saja tanpa menunggu admin. Klik tombolnya." },
    { el: '.jump-btn[data-go="sinfo"]', click: true, t: "Tombol Pindah halaman",
      x: "Klik Info daur ulang." },
    { el: "#sinfo .sec-head h1", t: "Halaman 4: Info daur ulang",
      x: "Gunanya menjelaskan cara kerja bank sampah: 5 langkah dari mengurangi sampah sampai menyetor dan memanfaatkan saldo, beserta manfaatnya." },
    { el: "#sinfo .flow", t: "Halaman 4: 5 langkah bank sampah",
      x: "Kurangi, pilah, bersihkan, setor, lalu manfaatkan. Urutan ini yang dilatih di seluruh simulasi." },
    { el: "#hitung .sec-head h2", t: "Halaman 4: Hitung setoran",
      x: "Kalkulator ini mengubah berat sampah per minggu menjadi perkiraan rupiah per minggu dan per bulan, supaya terasa bahwa sampah punya harga." },
    { el: "#hitung", play: true, t: "Coba kalkulatornya",
      x: "Ubah angka kg, lihat totalnya berubah. Gulir kalau perlu." },
    { el: "#daur .sec-head h2", t: "Halaman 4: Praktik daur ulang 3D",
      x: "Ada 4 praktik daur ulang 3D: pot dari botol, tempat pensil dari kaleng, kompos dari sisa makanan, dan ecobrick." },
    { el: "#d3-choose", play: true, pick: true, t: "Coba praktik daur ulang",
      x: "Pilih salah satu dari 4 praktik untuk dicoba." },
    // panel praktik yang sedang terbuka; teks panduan mengikuti instruksi praktik sampai selesai
    { el: "#d3-panel:not([hidden]), #k3-panel:not([hidden]), #c3-panel:not([hidden]), #e3-panel:not([hidden])",
      play: true, practice: true, t: "Ikuti langkahnya", x: "" },
    { el: "#nilai .sec-head h2", t: "Halaman 4: Kewargaan ekologis",
      x: "Menghubungkan kebiasaan memilah dengan tanggung jawab sebagai warga, dalam 4 fase dari tahu sampai berpartisipasi." },
    { el: "#go-post", click: true, t: "Halaman 4: Info daur ulang",
      x: "Selesai membaca? Klik Lanjut ke post-task." },
    { el: "#s3 .sec-head h1", t: "Halaman 5: Post-task & hasil",
      x: "Gunanya mengukur pemahaman setelah simulasi dengan 10 soal yang sama seperti pre-task. Setelah dikirim, peserta melihat skor sebelum vs sesudah, pembahasan tiap soal, dan leaderboard top 3." },
    { el: "#jump-fab", click: true, t: "Edit / kustomisasi",
      x: "Mau ganti nama atau mengubah skor tanpa mengulang dari awal? Buka menu lagi." },
    { el: "#jump-open-edit", click: true, t: "Edit / kustomisasi",
      x: "Klik Edit / kustomisasi." },
    { el: "#jump-edit", t: "Edit / kustomisasi",
      x: "Di sini kamu bisa ganti nama, serta edit skor pre-task, post-task, dan game percobaan pertama." },
    { go: "swait", t: "Panduan sudah selesai!",
      x: "Silakan explore sendiri! Skor pre-task kamu sudah diisi 10/10. Mau mencoba pre-task atau post-task sendiri? Buka lewat Pindah halaman: skornya mulai dari 0, Lewati = 10/10, Kirim = sesuai jawabanmu." }
  ];
  var tourAt = -1, tourOpened = false, tourTarget = null, playObs = null, calcTimer = null, calcToken = 0, dotTimer = null;
  function coachVisible(el) { return el && el.getClientRects().length > 0; }
  function coachPlace() {
    if (tourAt < 0) return;
    var ring = $("coach-ring"), tip = $("coach-tip"), pad = 8;
    var vw = window.innerWidth, vh = window.innerHeight;
    if (tourTarget) {
      var r = tourTarget.getBoundingClientRect();
      ring.style.left = (r.left - pad) + "px"; ring.style.top = (r.top - pad) + "px";
      ring.style.width = (r.width + pad * 2) + "px"; ring.style.height = (r.height + pad * 2) + "px";
      ring.style.borderRadius = r.height < 90 ? "999px" : "24px";
      // mode coba: area target bisa dipakai, sisa layar ditutup 4 penghalang; kartu diam di bawah layar
      var bl = document.querySelectorAll(".coach-b"), L = r.left - pad, T = r.top - pad, R = r.right + pad, B = r.bottom + pad;
      [[0, 0, vw, T], [0, B, vw, vh - B], [0, T, L, B - T], [R, T, vw - R, B - T]].forEach(function (q, k) {
        bl[k].style.cssText = "left:" + q[0] + "px;top:" + q[1] + "px;width:" + Math.max(0, q[2]) + "px;height:" + Math.max(0, q[3]) + "px";
      });
      if (TOUR_STEPS[tourAt].play) {
        tip.style.top = "8px"; // bar tipis di atas, supaya benda/area coba di tengah dan bawah tidak tertutup
        tip.style.left = Math.max(12, (vw - tip.offsetWidth) / 2) + "px";
        return;
      }
      var below = vh - r.bottom > tip.offsetHeight + 24 || r.top < tip.offsetHeight + 24;
      var top = below ? Math.min(r.bottom + pad + 14, vh - tip.offsetHeight - 12) : r.top - pad - 14 - tip.offsetHeight;
      tip.style.top = Math.max(12, Math.min(top, vh - tip.offsetHeight - 12)) + "px"; // kartu selalu di dalam layar
      tip.style.left = Math.max(12, Math.min(r.left + r.width / 2 - tip.offsetWidth / 2, vw - tip.offsetWidth - 12)) + "px";
    } else { // tanpa target: lingkaran kosong di tengah, kartu di tengah layar
      ring.style.left = vw / 2 + "px"; ring.style.top = vh / 2 + "px"; ring.style.width = "0px"; ring.style.height = "0px";
      tip.style.top = Math.max(12, (vh - tip.offsetHeight) / 2) + "px";
      tip.style.left = Math.max(12, (vw - tip.offsetWidth) / 2) + "px";
    }
  }
  function coachStep(i) {
    // game sudah selesai dimainkan: mulai ulang supaya langkah "Coba dulu" tetap bisa dicoba
    if (TOUR_STEPS[i] && TOUR_STEPS[i].el === "#g-play" && pilah && $("g-play").hidden) pilah.restart();
    // lewati langkah yang targetnya tidak tampil (misalnya fase diubah admin)
    while (i < TOUR_STEPS.length && TOUR_STEPS[i].el && !coachVisible(document.querySelector(TOUR_STEPS[i].el))) i++;
    if (i >= TOUR_STEPS.length) return tourEnd();
    tourAt = i;
    var s = TOUR_STEPS[i], last = i === TOUR_STEPS.length - 1;
    if (s.go) { jumpOpen(false, true); setStep(null); show(s.go); demoScore("pre", 10); } // akhir panduan: ke halaman materi, pre-task 10/10
    tourTarget = s.el ? document.querySelector(s.el) : null;
    $("coach-count").textContent = i === 0 ? "Panduan" : "Langkah " + i + " dari " + (TOUR_STEPS.length - 1);
    $("coach-title").textContent = typeof s.t === "function" ? s.t() : s.t;
    $("coach-text").textContent = s.x;
    $("coach-hint").hidden = !s.click;
    $("coach-next").hidden = !!s.click;
    $("coach-next").textContent = i === 0 ? "Mulai" : last ? "Selesai" : s.play ? "Lewati, lanjut" : "Lanjut"; // mode coba: jelas bisa dilewati
    $("coach-ring").classList.toggle("tap", !!s.click);
    $("coach").classList.toggle("play", !!s.play);
    document.body.classList.toggle("coach-on", !s.play); // mode coba: halaman boleh digulir
    if (playObs) { playObs.disconnect(); playObs = null; }
    if (calcTimer) { clearInterval(calcTimer); calcTimer = null; }
    if (dotTimer) { clearInterval(dotTimer); dotTimer = null; } $("coach-dot").hidden = true;
    $("coach-hint").innerHTML = 'Klik bagian yang dilingkari <span>(atau tekan Enter)</span>';
    if (s.el === "#g-play") { // game: tiap jawaban menambah tanda <b class="ok|no"> di #g-fb; 2 percobaan lalu kembali ke tur
      var tries = 0, right = 0, stepNow = i;
      playObs = new MutationObserver(function (muts) {
        muts.forEach(function (m) { Array.prototype.forEach.call(m.addedNodes, function (nd) {
          if (nd.tagName === "B") { tries++; if (nd.className === "ok") right++; }
        }); });
        if (!tries) return;
        $("coach-hint").hidden = false;
        if (tries < 2) { $("coach-hint").textContent = right ? "Bagus, tepat! Coba satu lagi." : "Belum tepat, coba satu lagi."; return; }
        playObs.disconnect(); playObs = null;
        $("coach").classList.remove("play"); document.body.classList.add("coach-on"); // kunci lagi layar
        $("coach-hint").textContent = right + " dari 2 tepat. Lanjut ke langkah berikutnya...";
        setTimeout(function () { if (tourAt === stepNow) coachStep(stepNow + 1); }, 1500); // sempat baca penjelasannya
      });
      playObs.observe($("g-fb"), { childList: true });
    }
    if (s.pick) { // pilih praktik: lanjut begitu satu pilihan diketuk
      var pickStep = i, pickTok = ++calcToken;
      $("d3-choose").addEventListener("click", function (e) {
        if (pickTok !== calcToken || tourAt !== pickStep || !e.target.closest(".d3-opt")) return;
        setTimeout(function () { if (tourAt === pickStep) coachStep(pickStep + 1); }, 500);
      }, { once: true });
    }
    if (s.practice) { // praktik: salin instruksi langkah saat ini ke bar, lanjut otomatis setelah praktik selesai
      var pStep = i, panel = tourTarget, pTok = ++calcToken;
      var mirror = function () {
        var h = panel.querySelector(".d3-instr h3"), p = panel.querySelector(".d3-instr p");
        $("coach-title").textContent = h ? h.textContent : "Ikuti langkahnya";
        $("coach-text").textContent = p && p.textContent ? p.textContent : "Ikuti petunjuk di adegan 3D.";
        coachPlace();
      };
      mirror();
      // lingkaran kecil mengikuti benda 3D yang harus diketuk/diseret sekarang
      var cv = panel.querySelector("canvas"), dot = $("coach-dot");
      dotTimer = setInterval(function () {
        var fn = cv && window.__d3t && window.__d3t[cv.id], pt = fn ? fn() : null, r = cv ? cv.getBoundingClientRect() : null;
        var ok = pt && r && pt.x >= r.left && pt.x <= r.right && pt.y >= r.top && pt.y <= r.bottom;
        dot.hidden = !ok;
        if (ok) { dot.style.left = pt.x + "px"; dot.style.top = pt.y + "px"; }
      }, 200);
      playObs = new MutationObserver(mirror);
      playObs.observe(panel.querySelector(".d3-instr") || panel, { childList: true, characterData: true, subtree: true });
      var done = function () {
        window.removeEventListener("daur3d:finish", done); window.removeEventListener("daur3d2:finish", done);
        window.removeEventListener("daur3d3:finish", done); window.removeEventListener("daur3d4:finish", done);
        if (pTok !== calcToken || tourAt !== pStep) return;
        if (playObs) { playObs.disconnect(); playObs = null; }
        $("coach").classList.remove("play"); document.body.classList.add("coach-on");
        $("coach-title").textContent = "Praktik selesai!";
        $("coach-text").textContent = "Mantap. Lanjut ke langkah berikutnya...";
        setTimeout(function () { if (tourAt === pStep) coachStep(pStep + 1); }, 1500);
      };
      ["daur3d:finish", "daur3d2:finish", "daur3d3:finish", "daur3d4:finish"].forEach(function (ev) { window.addEventListener(ev, done); });
    }
    if (s.el === "#hitung") { // kalkulator: setelah sentuhan pertama, beri 10 detik lalu kembali ke tur
      var calcStep = i, armed = false, tok = ++calcToken; // token: listener dari tur sebelumnya tidak ikut jalan
      var onTry = function () {
        if (armed || tok !== calcToken || tourAt !== calcStep) return;
        armed = true; var left = 10;
        $("coach-hint").hidden = false;
        var tick = function () {
          if (tourAt !== calcStep) return clearInterval(calcTimer);
          $("coach-hint").textContent = "Lanjut otomatis dalam " + left + " detik...";
          if (left-- <= 0) {
            clearInterval(calcTimer); calcTimer = null;
            $("coach").classList.remove("play"); document.body.classList.add("coach-on");
            coachStep(calcStep + 1);
          }
        };
        tick(); calcTimer = setInterval(tick, 1000);
      };
      $("hitung").addEventListener("input", onTry, { once: true });
      $("hitung").addEventListener("click", function (e) { if (e.target.closest("input,button")) onTry(); }, { once: true });
    }
    if (tourTarget && !tourTarget.closest("#jump")) {
      var calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      var tall = s.play || tourTarget.getBoundingClientRect().height > window.innerHeight * 0.7;
      tourTarget.style.scrollMarginTop = s.play ? "96px" : ""; // ruang untuk bar panduan di atas
      var sc = s.scroll ? document.querySelector(s.scroll) : tourTarget; // area yang perlu terlihat (mis. adegan 3D)
      sc.style.scrollMarginTop = s.play ? ($("coach-tip").offsetHeight + 24) + "px" : ""; // tepat di bawah bar panduan
      try { sc.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: tall ? "start" : "center" }); } catch (e) { sc.scrollIntoView(); }
      setTimeout(function () { // cadangan: kalau gulir halus tidak jalan, lompat langsung
        var q = sc.getBoundingClientRect();
        if (q.bottom < 0 || q.top > window.innerHeight) { sc.scrollIntoView({ block: tall ? "start" : "center" }); coachPlace(); }
      }, 900);
    }
    coachPlace(); setTimeout(coachPlace, 350); setTimeout(coachPlace, 700); setTimeout(coachPlace, 1100); // ikuti gulir halus
    (s.click ? $("coach-tip") : $("coach-next")).focus();
  }
  function tourOpen() {
    if (!guest) return; // panduan butuh peserta yang sudah masuk (soal pre-task dari server)
    jumpOpen(false, true);
    setStep(null); setSkip(null); // mulai bersih: lewati pre-task -> waiting room -> latihan memilah
    show("s1"); // mulai dari pre-task supaya tombol Lewati ada
    $("coach").hidden = false; document.body.classList.add("coach-on");
    coachStep(0);
  }
  function tourEnd(finished) {
    try { localStorage.setItem(TOUR, "1"); } catch (e) { }
    tourAt = -1; tourTarget = null;
    if (playObs) { playObs.disconnect(); playObs = null; }
    if (calcTimer) { clearInterval(calcTimer); calcTimer = null; }
    if (dotTimer) { clearInterval(dotTimer); dotTimer = null; } $("coach-dot").hidden = true;
    $("coach").hidden = true; $("coach").classList.remove("play"); document.body.classList.remove("coach-on");
    jumpOpen(false, true);
    if (finished) { window.scrollTo(0, 0); $("jump-fab").focus(); return; } // tetap di halaman materi untuk explore sendiri
    setStep(null); // dilewati: kembali ke pre-task
    show(guest ? "s1" : "s0"); window.scrollTo(0, 0);
  }
  function coachHit() { // bagian yang dilingkari ditekan: jalankan klik aslinya lalu lanjut
    var s = TOUR_STEPS[tourAt];
    if (!s || !s.click || !tourTarget) return;
    if (s.act) s.act(); else tourTarget.click();
    setTimeout(function () { coachStep(tourAt + 1); }, 700); // beri jeda supaya perpindahan halaman terlihat
  }
  $("coach").addEventListener("click", function (e) {
    e.stopPropagation(); // jangan sampai dianggap "klik di luar menu"
    if ($("coach-tip").contains(e.target) || !tourTarget) return;
    var r = tourTarget.getBoundingClientRect();
    if (e.clientX >= r.left - 8 && e.clientX <= r.right + 8 && e.clientY >= r.top - 8 && e.clientY <= r.bottom + 8) coachHit();
  });
  $("coach-next").addEventListener("click", function () { if (tourAt === TOUR_STEPS.length - 1) tourEnd(true); else coachStep(tourAt + 1); });
  $("coach-skip").addEventListener("click", function () { jumpOpen(false, true); tourEnd(); });
  document.addEventListener("keydown", function (e) {
    if (tourAt < 0) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); jumpOpen(false, true); tourEnd(); }
    else if (e.key === "Enter" && TOUR_STEPS[tourAt].click && document.activeElement === $("coach-tip")) { e.preventDefault(); coachHit(); }
    else if (e.key === "Tab") { // fokus tetap di kartu panduan
      var f = Array.prototype.filter.call($("coach-tip").querySelectorAll("button"), function (b) { return !b.hidden; });
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      else if (!$("coach-tip").contains(document.activeElement)) { e.preventDefault(); f[0].focus(); }
    }
  }, true);
  window.addEventListener("resize", coachPlace);
  window.addEventListener("scroll", coachPlace, { passive: true });
  $("jump-tour").addEventListener("click", function () { setTimeout(tourOpen, 50); });
  function maybeTour() {
    if (tourOpened || !guest) return;
    var done = false; try { done = !!localStorage.getItem(TOUR); } catch (e) { }
    if (done) return;
    tourOpened = true;
    setTimeout(tourOpen, 350); // tunggu layar berikutnya tampil dulu
  }

  function jumpPage(edit) { // menu utama <-> sub-menu Edit / kustomisasi
    $("jump-main").hidden = edit; $("jump-edit").hidden = !edit;
    var f = $(edit ? "jump-edit" : "jump-main").querySelector(".jump-btn" + (edit ? "" : ".on")) || $("jump-main").querySelector(".jump-btn");
    if (f && !$("jump-menu").hidden) f.focus();
  }
  $("jump-open-edit").addEventListener("click", function () { jumpPage(true); });
  $("jump-back-main").addEventListener("click", function () { jumpPage(false); $("jump-open-edit").focus(); });

  /* ---------- DEMO: edit nama / skor ---------- */
  var edKind = null;
  var ED = {
    name: { t: "Ganti nama", l: "Nama lengkap" },
    pre: { t: "Edit skor pre-task", l: "Skor pre-task (0 sampai 10)" },
    post: { t: "Edit skor post-task", l: "Skor post-task (0 sampai 10)" },
    game: { t: "Edit skor game", l: "Skor percobaan pertama (0 sampai 12)" }
  };
  Array.prototype.forEach.call(document.querySelectorAll("[data-edit]"), function (b) { // menu Edit dan tombol di layar hasil
    b.addEventListener("click", function () {
      edKind = b.getAttribute("data-edit");
      var isName = edKind === "name", v = $("ed-val");
      $("ed-title").textContent = ED[edKind].t; $("ed-lbl").textContent = ED[edKind].l;
      v.type = isName ? "text" : "number"; v.inputMode = isName ? "text" : "numeric";
      v.maxLength = isName ? 60 : 3; v.value = isName && guest ? guest.nama : "";
      $("ed-ms-row").hidden = edKind !== "game"; $("ed-ms").value = "";
      $("ed-err").textContent = "";
      jumpOpen(false, true);
      openDlg($("dlg-edit")); v.focus(); v.select();
    });
  });
  $("ed-cancel").addEventListener("click", function () { closeDlg($("dlg-edit")); $("jump-fab").focus(); });
  $("f-edit").addEventListener("submit", function (e) {
    e.preventDefault();
    var raw = $("ed-val").value.trim(), btn = $("ed-save"), err = $("ed-err");
    function done(msg) { btn.disabled = false; btn.textContent = "Simpan"; if (msg) err.textContent = msg; }
    if (edKind === "name") {
      if (raw.length < 2) { err.textContent = "Nama minimal 2 karakter."; return; }
      btn.disabled = true; btn.textContent = "Menyimpan...";
      // join ulang dengan User ID yang sama: server hanya memperbarui nama, data lain tetap
      socket.timeout(8000).emit("user:join", { uid: guest.uid, nama: raw, sid: guest.sid }, function (er, res) {
        if (er || !res) return done("Koneksi bermasalah. Coba lagi.");
        if (res.reset) { done(); closeDlg($("dlg-edit")); resetLocal(); return; }
        if (!res.ok) return done(res.error || "Gagal menyimpan.");
        guest.nama = raw;
        try { localStorage.setItem(KEY, JSON.stringify(guest)); } catch (x) { }
        if (hasPost) showResult(res.result);
        done(); closeDlg($("dlg-edit")); $("jump-fab").focus();
      });
      return;
    }
    if (!/^\d+$/.test(raw)) { err.textContent = "Isi dengan angka bulat, misalnya 7."; return; }
    var payload = { kind: edKind, skor: parseInt(raw, 10) };
    if (edKind === "game" && $("ed-ms").value !== "") payload.ms = Math.round(parseFloat($("ed-ms").value) * 1000);
    btn.disabled = true; btn.textContent = "Menyimpan...";
    socket.timeout(8000).emit("demo:set-score", payload, function (er, res) {
      if (er || !res) return done("Koneksi bermasalah. Coba lagi.");
      if (res.reset) { done(); closeDlg($("dlg-edit")); resetLocal(); return; }
      if (!res.ok) return done(res.error || "Gagal menyimpan.");
      hasPre = res.hasPre; hasPost = res.hasPost;
      if (hasPost) showResult(res.result);
      done(); closeDlg($("dlg-edit"));
      if (hasPost) show("s3"); // tunjukkan hasil yang baru diubah
      $("jump-fab").focus();
    });
  });

  function jumpOpen(open, keepFocus) {
    if (open) jumpPage(false);
    $("jump-menu").hidden = !open;
    $("jump-fab").setAttribute("aria-expanded", open ? "true" : "false");
    $("jf-main").textContent = open ? "Tutup menu" : "Pindah halaman";
    $("jump-err").textContent = "";
    if (open) {
      var first = $("jump-menu").querySelector(".jump-btn.on") || $("jump-menu").querySelector(".jump-btn");
      if (first) first.focus();
    } else if (!keepFocus) {
      $("jump-fab").focus();
    }
  }
  $("jump-fab").addEventListener("click", function () { jumpOpen($("jump-menu").hidden); });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !$("jump-menu").hidden) { jumpOpen(false); return; }
    // panah atas/bawah berpindah antar item menu
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !$("jump-menu").hidden && $("jump-menu").contains(document.activeElement)) {
      var items = Array.prototype.slice.call($("jump-menu").querySelectorAll(".jump-btn")).filter(function (x) { return x.offsetParent; });
      var i = items.indexOf(document.activeElement);
      items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
      e.preventDefault();
    }
  });
  document.addEventListener("click", function (e) { if (!$("jump").contains(e.target) && !$("jump-menu").hidden) jumpOpen(false, true); });
  Array.prototype.forEach.call(document.querySelectorAll(".jump-btn[data-go]"), function (b) {
    b.addEventListener("click", function () {
      var id = b.getAttribute("data-go");
      // pre-task dan post-task perlu nama dulu (soal dikirim server setelah masuk sesi)
      if ((id === "s1" || id === "s3") && (!guest || !quiz)) {
        $("err0").textContent = "Isi nama dulu untuk membuka " + (id === "s1" ? "pre-task" : "post-task") + ".";
        show("s0"); jumpOpen(false, true); $("nama").focus(); return;
      }
      // simulasi dan info: catat sebagai dilewati supaya tidak terlempar balik ke waiting room saat tersambung ulang
      if (id === "s2" || id === "sinfo") { setSkip("pre", true); setSkip("wait", true); setSkip("post", true); setStep(id === "sinfo" ? "info" : null); }
      // mengulang pre/post-task lewat menu: skor kembali 0 dan soal kosong lagi
      if (id === "s1") { demoScore("pre", 0); pre.render(); $("err1").textContent = ""; }
      if (id === "s3") { demoScore("post", 0); resetPostUi(); }
      show(id);
      jumpOpen(false);
    });
  });

  /* Layar 1: pre-task */
  $("f-pre").addEventListener("submit", function (e) {
    e.preventDefault();
    if (!pre.complete()) { pre.flagMissing(); return; }
    send("pre:submit", { jawaban: pre.picks }, $("b-pre"), $("err1"), function (res) {
      hasPre = true; phase = res.phase; show("swait"); // DEMO: materi dulu, lalu juri tekan Lewati
    });
  });

  /* Layar 3: post-task */
  $("f-post").addEventListener("submit", function (e) {
    e.preventDefault();
    if (!post.complete()) { post.flagMissing(); return; }
    send("post:submit", { jawaban: post.picks }, $("b-post"), $("err3"), function (res) {
      hasPost = true; showResult(res.result); window.scrollTo(0, 0); show("s3"); // DEMO: tetap di layar hasil walau fase bukan post
    });
  });

    /* pilihan praktik daur ulang: peserta memilih praktik mana yang dikerjakan lebih dulu, urutan bebas */
  var PRAKTIK = {
    botol: { panel: "d3-panel", reset: "d3-reset", nama: "pot dari botol bekas" },
    kaleng: { panel: "k3-panel", reset: "k3-reset", nama: "tempat pensil dari kaleng bekas" },
    kompos: { panel: "c3-panel", reset: "c3-reset", nama: "kompos dari sisa makanan" },
    ecobrick: { panel: "e3-panel", reset: "e3-reset", nama: "ecobrick dari bungkus plastik" }
  };
  var praktikNow = null, praktikDone = {};
  var pickBtns = document.querySelectorAll(".d3-opt");
  function praktikMsg() {
    var m = $("d3-pickmsg"), keys = Object.keys(PRAKTIK);
    var all = keys.every(function (k) { return praktikDone[k]; });
    if (all) { m.textContent = "Semua praktik sudah selesai. Lanjut baca materi di bawah, lalu tunggu instruksi admin."; return; }
    if (!praktikNow) { m.textContent = "Pilih salah satu praktik di atas untuk memulai."; return; }
    if (praktikDone[praktikNow]) {
      var other = keys.filter(function (k) { return k !== praktikNow && !praktikDone[k]; })[0];
      m.textContent = "Praktik ini selesai. Mau coba " + PRAKTIK[other].nama + " juga?";
      return;
    }
    m.textContent = "Kamu bisa berpindah praktik kapan saja. Kemajuan di tiap praktik tetap ada selama halaman ini terbuka.";
  }
  function choosePraktik(p, scroll) {
    praktikNow = p;
    Object.keys(PRAKTIK).forEach(function (k) { $(PRAKTIK[k].panel).hidden = k !== p; });
    Array.prototype.forEach.call(pickBtns, function (b) {
      var on = b.getAttribute("data-p") === p;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    });
    praktikMsg();
    if (scroll && p) {
      var el = $(PRAKTIK[p].panel), calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      try { el.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" }); } catch (e) { el.scrollIntoView(); }
    }
  }
  Array.prototype.forEach.call(pickBtns, function (b) {
    b.addEventListener("click", function () { choosePraktik(b.getAttribute("data-p"), true); });
  });
  function markPraktik(p) {
    praktikDone[p] = true;
    Array.prototype.forEach.call(pickBtns, function (b) {
      if (b.getAttribute("data-p") === p) b.querySelector(".tag").hidden = false;
    });
    praktikMsg();
  }
  window.addEventListener("daur3d:finish", function () { markPraktik("botol"); });
  window.addEventListener("daur3d2:finish", function () { markPraktik("kaleng"); });
  window.addEventListener("daur3d3:finish", function () { markPraktik("kompos"); });
  window.addEventListener("daur3d4:finish", function () { markPraktik("ecobrick"); });
  window.praktikReset = function () { // sesi dimulai ulang: kembalikan semua praktik dan pilihan ke awal
    praktikDone = {};
    Array.prototype.forEach.call(pickBtns, function (b) { b.querySelector(".tag").hidden = true; });
    Object.keys(PRAKTIK).forEach(function (k) { var b = $(PRAKTIK[k].reset); if (b) b.click(); });
    choosePraktik(null, false);
  };


  /* ---------- claim hadiah top 3 ----------
     Alur: tombol Claim hadiah -> pilih e-wallet + isi nomor -> popup "apakah ini nomor Anda?" ->
     simpan ke server -> layar penuh podium (rank, skor, waktu). Setelah tersimpan, tombol hanya membuka podium lagi. */
  var EWALLETS = ["ShopeePay", "OVO", "DANA", "GoPay", "BCA"];
  var walletType = null, walletNo = "";
  function rupiah(n) { return "Rp " + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "."); }
  function cleanNo(type, raw) { // sama dengan aturan server (server tetap memeriksa ulang)
    var n = String(raw || "").replace(/[\s.\-()]/g, "");
    if (!/^\+?\d+$/.test(n)) return null;
    if (type === "BCA") return /^\d{10}$/.test(n) ? n : null;
    n = n.replace(/^\+?62/, "0");
    return /^08\d{8,12}$/.test(n) ? n : null;
  }
  function fmtNo(n) { return n.replace(/(\d{4})(?=\d)/g, "$1 "); }
  /* alasan spesifik kenapa nomor ditolak (aturan sama dengan cleanNo), null kalau sudah benar */
  function whyBadNo(type, raw) {
    var n = String(raw || "").replace(/[\s.\-()]/g, ""), bca = type === "BCA";
    if (!n) return bca ? "Nomor rekening BCA masih kosong. Isi 10 digit angka." : "Nomor HP " + type + " masih kosong.";
    var bad = n.replace(/^\+/, "").replace(/\d/g, "");
    if (bad) {
      var uniq = bad.split("").filter(function (ch, k, a) { return a.indexOf(ch) === k; }).join(" ");
      return "Nomor hanya boleh berisi angka. Hapus karakter ini: " + uniq;
    }
    if (bca) {
      if (n.charAt(0) === "+") return "Nomor rekening BCA tidak memakai tanda +.";
      if (n.length < 10) return "Nomor rekening BCA kurang " + (10 - n.length) + " digit (sekarang " + n.length + ", harus 10).";
      if (n.length > 10) return "Nomor rekening BCA kelebihan " + (n.length - 10) + " digit (sekarang " + n.length + ", harus 10).";
      return null;
    }
    n = n.replace(/^\+?62/, "0");
    if (n.slice(0, 2) !== "08") return "Nomor HP harus diawali 08 atau +62. Nomormu diawali \"" + n.slice(0, 2) + "\".";
    if (n.length < 10) return "Nomor HP kurang " + (10 - n.length) + " digit (sekarang " + n.length + " digit, minimal 10).";
    if (n.length > 14) return "Nomor HP kelebihan " + (n.length - 14) + " digit (sekarang " + n.length + " digit, maksimal 14).";
    return null;
  }

  function updateClaim() {
    var w = lastTop && lastTop.winner;
    $("claim-box").hidden = !w;
    if (!w) return;
    $("claim-text").textContent = w.payout
      ? "Peringkat #" + w.rank + ", hadiah " + rupiah(w.prize) + ". Data " + w.payout.ewallet + " (\u2022\u2022\u2022\u2022 " + w.payout.last4 + ") sudah tersimpan."
      : "Kamu peringkat #" + w.rank + " dan berhak atas hadiah " + rupiah(w.prize) + ". Tekan tombol di bawah, isi e-wallet kamu, lalu lihat peringkatmu.";
    $("b-claim").textContent = w.payout ? "Lihat peringkatku" : "Claim hadiah";
  }

  var walletBtns = [];
  (function buildWalletOpts() {
    var box = $("wallet-opts");
    EWALLETS.forEach(function (name) {
      var b = document.createElement("button"); b.type = "button"; b.className = "opt"; b.textContent = name;
      b.setAttribute("aria-pressed", "false");
      b.addEventListener("click", function () {
        walletType = name;
        walletBtns.forEach(function (x) {
          var on = x === b; x.classList.toggle("picked", on); x.setAttribute("aria-pressed", on ? "true" : "false");
        });
        $("wallet-no-lbl").textContent = name === "BCA" ? "Nomor rekening BCA" : "Nomor HP " + name;
        $("wallet-no").placeholder = name === "BCA" ? "1234567890" : "081234567890";
        $("err-wallet").textContent = "";
      });
      walletBtns.push(b); box.appendChild(b);
    });
  })();

  function openDlg(d) { if (d.showModal) { if (!d.open) d.showModal(); } else d.setAttribute("open", ""); }
  function closeDlg(d) { if (d.close) { if (d.open) d.close(); } else d.removeAttribute("open"); }
  function closeClaimUi() {
    closeDlg($("dlg-wallet")); closeDlg($("dlg-confirm")); closePodium();
    walletType = null; walletNo = ""; $("wallet-no").value = ""; $("err-wallet").textContent = ""; $("err-confirm").textContent = "";
    walletBtns.forEach(function (x) { x.classList.remove("picked"); x.setAttribute("aria-pressed", "false"); });
  }

  /* layar penuh: pakai Fullscreen API kalau browser mengizinkan, kalau tidak tetap menutup seluruh layar lewat CSS */
  function openPodium() {
    var w = lastTop && lastTop.winner;
    if (!w) return;
    var me = lastTop.list.filter(function (r) { return r.me; })[0];
    if (!me) return;
    var medal = ["#ffc83d", "#cbd3e6", "#eba26b"][w.rank - 1];
    $("podium").querySelector(".pd-me").style.setProperty("--mc", medal);
    $("pd-rank").textContent = "#" + w.rank;
    $("pd-name").textContent = me.nama;
    $("pd-score").textContent = me.skor + " / " + me.total;
    $("pd-time").textContent = fmtMs(me.ms);
    $("pd-prize").textContent = rupiah(w.prize);
    $("pd-wallet").textContent = w.payout ? "Hadiah dikirim ke " + w.payout.ewallet + " \u2022\u2022\u2022\u2022 " + w.payout.last4 : "";
    var ol = $("pd-podium"); ol.textContent = "";
    lastTop.list.forEach(function (row) {
      var li = document.createElement("li"); li.setAttribute("data-rank", row.rank); if (row.me) li.className = "me";
      var who = document.createElement("div"); who.className = "pd-who";
      var nm = document.createElement("b"); nm.textContent = row.nama + (row.me ? " (kamu)" : "");
      var sc = document.createElement("small"); sc.textContent = row.skor + " / " + row.total + " \u00b7 " + fmtMs(row.ms);
      var pz = document.createElement("small"); pz.textContent = rupiah(row.prize);
      who.appendChild(nm); who.appendChild(sc); who.appendChild(pz);
      var blk = document.createElement("div"); blk.className = "pd-block"; blk.textContent = row.rank;
      li.appendChild(who); li.appendChild(blk); ol.appendChild(li);
    });
    $("podium").hidden = false;
    document.body.style.overflow = "hidden";
    var el = $("podium");
    try { var rq = el.requestFullscreen || el.webkitRequestFullscreen; if (rq) { var pr = rq.call(el); if (pr && pr.catch) pr.catch(function () { }); } } catch (e) { }
    $("pd-close").focus();
  }
  function closePodium() {
    if ($("podium").hidden) return;
    $("podium").hidden = true;
    document.body.style.overflow = "";
    try {
      var fs = document.fullscreenElement || document.webkitFullscreenElement;
      if (fs) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); }
    } catch (e) { }
  }
  $("pd-close").addEventListener("click", closePodium);
  // keluar dari fullscreen lewat tombol Esc browser: tutup juga overlay-nya supaya tidak tertinggal setengah layar
  function onFsChange() { if (!document.fullscreenElement && !document.webkitFullscreenElement && !$("podium").hidden) closePodium(); }
  document.addEventListener("fullscreenchange", onFsChange);
  document.addEventListener("webkitfullscreenchange", onFsChange);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !$("podium").hidden) closePodium(); });

  $("b-claim").addEventListener("click", function () {
    var w = lastTop && lastTop.winner;
    if (!w) return;
    if (w.payout) { openPodium(); return; }       // sudah pernah konfirmasi: langsung lihat peringkat
    $("dw-prize").textContent = "Peringkat #" + w.rank + ": hadiah " + rupiah(w.prize) + ". Isi data e-wallet untuk pencairan.";
    $("err-wallet").textContent = "";
    openDlg($("dlg-wallet"));
  });
  $("wallet-cancel").addEventListener("click", function () { closeDlg($("dlg-wallet")); });
  // pesan salah hilang begitu nomor diperbaiki
  $("wallet-no").addEventListener("input", function () {
    if (!$("err-wallet").textContent || !walletType) return;
    var why = whyBadNo(walletType, this.value);
    $("err-wallet").textContent = why || "";
    if (!why) this.removeAttribute("aria-invalid");
  });
  // DEMO: juri tidak perlu mengetik nomor sungguhan
  $("wallet-random").addEventListener("click", function () {
    if (!walletType) walletBtns[Math.floor(Math.random() * walletBtns.length)].click();
    var d = function (k) { var s = ""; while (s.length < k) s += Math.floor(Math.random() * 10); return s; };
    $("wallet-no").value = walletType === "BCA" ? d(10) : "08" + d(10);
    $("err-wallet").textContent = ""; $("wallet-no").removeAttribute("aria-invalid");
  });

  $("f-wallet").addEventListener("submit", function (e) {
    e.preventDefault();
    if (!walletType) { $("err-wallet").textContent = "Pilih jenis e-wallet dulu (ShopeePay, OVO, DANA, GoPay, atau BCA)."; walletBtns[0].focus(); return; }
    var why = whyBadNo(walletType, $("wallet-no").value), n = cleanNo(walletType, $("wallet-no").value);
    if (why || !n) {
      $("err-wallet").textContent = why || "Nomor belum sesuai format.";
      $("wallet-no").setAttribute("aria-invalid", "true"); $("wallet-no").focus();
      return;
    }
    $("wallet-no").removeAttribute("aria-invalid");
    walletNo = n;
    $("dc-type").textContent = walletType;
    $("dc-no").textContent = fmtNo(n);
    $("err-confirm").textContent = "";
    closeDlg($("dlg-wallet"));
    openDlg($("dlg-confirm"));
  });
  $("confirm-no").addEventListener("click", function () { closeDlg($("dlg-confirm")); openDlg($("dlg-wallet")); $("wallet-no").focus(); });

  $("confirm-yes").addEventListener("click", function () {
    var btn = $("confirm-yes"), old = btn.textContent;
    btn.disabled = true; btn.textContent = "Menyimpan...";
    $("err-confirm").textContent = "";
    // podium dibuka setelah server menyimpan (fullscreen masih dalam jendela aksi klik pengguna; kalau diblokir, overlay CSS tetap menutup layar)
    socket.timeout(8000).emit("payout:save", { ewallet: walletType, number: walletNo }, function (err, res) {
      btn.disabled = false; btn.textContent = old;
      if (err || !res) { $("err-confirm").textContent = "Koneksi bermasalah. Tekan Ya, ini nomor saya lagi."; return; }
      if (res.reset) { resetLocal(); return; }
      if (!res.ok) { $("err-confirm").textContent = res.error || "Gagal menyimpan."; return; }
      lastTop = res.result && res.result.top ? res.result.top : lastTop;
      updateClaim();
      closeDlg($("dlg-confirm"));
      walletNo = ""; $("wallet-no").value = "";
      openPodium();
    });
  });

  route();
})();
