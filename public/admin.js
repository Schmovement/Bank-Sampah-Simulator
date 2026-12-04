/* Panel admin. Dipisah dari admin.html supaya Content-Security-Policy bisa melarang skrip inline. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var socket = io(), key = "";

  function auth() {
    socket.emit("admin:auth", key, function (res) {
      if (res && res.ok) {
        $("login").hidden = true; $("panel").hidden = false; $("err").textContent = ""; loadPayouts();
      } else {
        key = "";
        $("err").textContent = res && res.locked
          ? "Terlalu banyak percobaan salah. Coba lagi dalam 5 menit."
          : "Kunci admin salah. Periksa huruf besar/kecil lalu coba lagi.";
      }
    });
  }
  $("login").addEventListener("submit", function (e) { e.preventDefault(); key = $("key").value; auth(); });
  socket.on("connect", function () { $("conn").textContent = "Terhubung"; $("conn").classList.remove("off"); if (key) auth(); }); // masuk ulang otomatis kalau koneksi putus
  socket.on("disconnect", function () { $("conn").textContent = "Menyambung ulang..."; $("conn").classList.add("off"); });

  socket.on("stats", function (s) {
    $("phase").textContent = s.phase === "post" ? "POST-TASK" : s.phase === "wait" ? "WAITING ROOM" : "SIMULATOR";
    $("online").textContent = s.online; $("total").textContent = s.total;
    $("pre").textContent = s.preDone; $("post").textContent = s.postDone;
    $("game").textContent = s.gameDone || 0;
  });

  var PHASE_LABEL = { wait: "Waiting Room", simulator: "Simulator", post: "Post-Task" };
  function setPhase(p) {
    $("err2").textContent = ""; $("ok2").textContent = "";
    socket.timeout(8000).emit("admin:set-phase", p, function (err, res) {
      if (err) { $("err2").textContent = "Server tidak menjawab. Periksa koneksi lalu coba lagi."; return; }
      if (!res || !res.ok) { $("err2").textContent = (res && res.error) || "Gagal mengubah fase. Coba lagi."; return; }
      $("ok2").textContent = "Fase diubah ke " + PHASE_LABEL[p] + ". Semua user aktif sudah dipindah.";
    });
  }
  $("b-sim").addEventListener("click", function () {
    if (confirm("Semua user di waiting room akan langsung dipindah ke Simulasi. Lanjut?")) setPhase("simulator");
  });
  $("b-wait").addEventListener("click", function () {
    if (confirm("Kembalikan fase ke Waiting Room? Semua user yang sudah selesai pre-task akan dipindah kembali ke waiting room.")) setPhase("wait");
  });
  $("b-post").addEventListener("click", function () {
    if (confirm("Semua user aktif akan langsung dipindah ke Post-Task. Lanjut?")) setPhase("post");
  });
  $("b-reset").addEventListener("click", function () {
    if (confirm("Kembalikan fase ke Simulator? Semua user, termasuk yang sudah selesai post-task, akan dipindah kembali ke simulasi.")) setPhase("simulator");
  });

  $("b-info").addEventListener("click", function () {
    $("err2").textContent = ""; $("ok2").textContent = "";
    socket.timeout(8000).emit("admin:goto-info", function (err, res) {
      if (err || !res || !res.ok) { $("err2").textContent = "Gagal mengirim perintah. Coba lagi."; return; }
      $("ok2").textContent = "User yang sudah post-task diarahkan ke halaman info.";
    });
  });

  /* clear memory: hapus semua data user dan mulai kuis dari awal */
  $("b-clear").addEventListener("click", function () {
    var t = prompt("Ini menghapus SEMUA data user dan mengembalikan semua orang ke halaman nama.\n(Data lama diarsipkan di database, tapi unduh JSON dulu untuk jaga-jaga.)\n\nKetik RESET untuk lanjut:");
    if (t !== "RESET") return;
    $("err2").textContent = ""; $("ok2").textContent = "";
    socket.emit("admin:reset", function (res) {
      if (res && res.ok) $("ok2").textContent = "Reset selesai. " + res.cleared + " data diarsipkan, kuis dimulai dari awal.";
      else $("err2").textContent = (res && res.error) || "Gagal reset.";
    });
  });

  /* ---------- pencairan hadiah top 3 ---------- */
  function fmtRp(n) { return "Rp " + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "."); }
  function fmtSec(ms) { return ms === null ? "-" : (ms / 1000).toFixed(1) + " dtk"; }
  function td(text, cls) { var c = document.createElement("td"); c.textContent = text; if (cls) c.className = cls; return c; }

  var lastRows = [];
  function renderPayouts(rows) {
    lastRows = rows;
    var body = $("pay-body"); body.textContent = "";
    if (!rows.length) { var tr0 = document.createElement("tr"); var c0 = td("Belum ada peserta yang mencetak skor."); c0.colSpan = 8; tr0.appendChild(c0); body.appendChild(tr0); return; }
    rows.forEach(function (r) {
      var tr = document.createElement("tr");
      tr.appendChild(td(r.rank, "num"));
      tr.appendChild(td(r.nama));
      tr.appendChild(td(r.skor + " / " + r.total, "num"));
      tr.appendChild(td(fmtSec(r.ms), "num"));
      tr.appendChild(td(r.prize ? fmtRp(r.prize) : "-", "num"));
      tr.appendChild(td(r.ewallet || "-"));
      tr.appendChild(td(r.number || "-", "num"));
      var st = document.createElement("td"), tag = document.createElement("span");
      tag.className = "pay-tag " + (r.status === "sudah" ? "ok" : "wait");
      tag.textContent = r.status === "sudah" ? "Sudah isi" : (r.postDone ? "Belum isi" : "Belum post-task");
      st.appendChild(tag);
      if (r.status === "sudah" && r.claimedRank !== r.rank) { // peringkat bergeser sejak klaim
        var note = document.createElement("small"); note.textContent = " klaim saat #" + r.claimedRank; st.appendChild(note);
      }
      tr.appendChild(st); body.appendChild(tr);
    });
  }
  function loadPayouts() {
    $("err-pay").textContent = "";
    fetch("/api/payouts", { headers: { "x-admin-key": key } })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) { renderPayouts(d.rows || []); })
      .catch(function () { $("err-pay").textContent = "Gagal memuat data pencairan."; });
  }
  $("b-pay-refresh").addEventListener("click", loadPayouts);
  $("b-pay-csv").addEventListener("click", function () {
    $("err-pay").textContent = "";
    fetch("/api/payouts.csv", { headers: { "x-admin-key": key } })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.blob(); })
      .then(function (b) {
        var a = document.createElement("a");
        a.href = URL.createObjectURL(b); a.download = "pencairan-top3.csv"; a.click();
      })
      .catch(function () { $("err-pay").textContent = "Gagal mengunduh CSV."; });
  });
  socket.on("payouts:changed", function () { loadPayouts(); if (!$("podium").hidden) setTimeout(renderPodium, 400); });

  /* podium top 3 (layar penuh), dipakai admin untuk menampilkan pemenang */
  function renderPodium() {
    var ol = $("pd-podium"); ol.textContent = "";
    lastRows.filter(function (r) { return r.rank <= 3; }).forEach(function (row) {
      var li = document.createElement("li"); li.setAttribute("data-rank", row.rank);
      var who = document.createElement("div"); who.className = "pd-who";
      var nm = document.createElement("b"); nm.textContent = row.nama;
      var sc = document.createElement("small"); sc.textContent = row.skor + " / " + row.total + " \u00b7 " + fmtSec(row.ms);
      var pz = document.createElement("small"); pz.textContent = fmtRp(row.prize);
      who.appendChild(nm); who.appendChild(sc); who.appendChild(pz);
      var blk = document.createElement("div"); blk.className = "pd-block"; blk.textContent = row.rank;
      li.appendChild(who); li.appendChild(blk); ol.appendChild(li);
    });
  }
  function openPodium() {
    renderPodium();
    $("podium").hidden = false; document.body.style.overflow = "hidden";
    var el = $("podium");
    try { var rq = el.requestFullscreen || el.webkitRequestFullscreen; if (rq) { var pr = rq.call(el); if (pr && pr.catch) pr.catch(function () { }); } } catch (e) { }
    $("pd-close").focus();
  }
  function closePodium() {
    if ($("podium").hidden) return;
    $("podium").hidden = true; document.body.style.overflow = "";
    try { var fs = document.fullscreenElement || document.webkitFullscreenElement; if (fs) (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch (e) { }
  }
  $("b-pay-podium").addEventListener("click", function () {
    // muat data terbaru dulu supaya podium tidak memakai data lama
    fetch("/api/payouts", { headers: { "x-admin-key": key } })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) { renderPayouts(d.rows || []); openPodium(); })
      .catch(function () { $("err-pay").textContent = "Gagal memuat podium."; });
  });
  $("pd-close").addEventListener("click", closePodium);
  document.addEventListener("fullscreenchange", function () { if (!document.fullscreenElement && !$("podium").hidden) closePodium(); });
  document.addEventListener("webkitfullscreenchange", function () { if (!document.webkitFullscreenElement && !$("podium").hidden) closePodium(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closePodium(); });

  $("b-dl").addEventListener("click", function () {
    fetch("/api/export", { headers: { "x-admin-key": key } })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.blob(); })
      .then(function (b) {
        var a = document.createElement("a");
        a.href = URL.createObjectURL(b); a.download = "hasil.json"; a.click();
      })
      .catch(function () { $("err2").textContent = "Gagal mengunduh data."; });
  });
})();