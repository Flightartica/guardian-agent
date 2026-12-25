# Progres dan serah terima

Terakhir diperbarui: 25 Desember 2026. Cara menjalankan ada di `README.md`; rancangan lengkap ada di `ROADMAP_PEMBANGUNAN.md`.

## Ringkasan

- [x] Langkah 1: demo lokal
- [x] Langkah 2: webhook GitHub dan izin lewat Telegram, sudah diuji dengan push nyata
- [x] Langkah 3: PR dan Issue otomatis, sudah diuji di repo sandbox nyata
- [x] Langkah 4: evaluasi dan re-plan, sudah diuji di repo nyata (3 PR di-merge, 2 di antaranya hasil re-plan)
- [ ] Tahap 3 dan 4 di roadmap (cloud, multi-worker)

Alur yang sudah berjalan dengan push GitHub nyata: push → webhook → scanner → insiden → izin di Telegram → lelang CNP → responder. Aksi responder masih dry-run kecuali `DRY_RUN=false`. Untuk PR nyata, alurnya berlanjut: verifikasi branch PR → re-plan bila perlu → merge → konfirmasi rotasi → selesai.

## Yang sudah selesai

- **Scanner** (`src/agents/scannerAgent.js`): AWS, OpenAI, GitHub, URL database, private key, dan kredensial generik, dengan cek entropy dan filter placeholder.
- **Lelang** (`src/core/cnp.js`): Vickrey dengan `REFUSE` saat penuh. Uji otomatis membandingkannya dengan `simulasi/sim.js` pada 300 kasus.
- **Coordinator** (`src/agents/coordinatorAgent.js`): prioritas, gerbang izin, lelang ulang saat semua penuh, dan pemulihan setelah restart.
- **Webhook** (`src/adapters/githubWebhook.js`, `src/core/pushQueue.js`): verifikasi HMAC, antrean yang tahan restart, percobaan ulang, dan penolakan pengiriman ganda.
- **Diff** (`src/adapters/githubApi.js`): setiap commit dipindai sendiri, sehingga secret yang ditambah lalu dihapus dalam satu push tetap ketahuan.
- **Telegram** (`src/adapters/telegramBot.js`): permintaan izin dengan tombol Setujui/Tolak, penolakan user tidak terdaftar, dan pengiriman susulan setelah gangguan atau restart.
- **Aksi GitHub** (`src/agents/secretResponder.js`, `src/core/secretFix.js`): branch `fix/secret-leak-<id>-<fingerprint>`, PR, dan Issue. Aman diulang setelah gangguan atau restart.
  - JS/TS dan Python: nilai diganti variabel lingkungan. `.env`: dihapus dari Git dan masuk `.gitignore`. Format lain atau baris yang rumit: hanya Issue.
- **Evaluator** (`src/agents/evaluatorAgent.js`): memindai seluruh branch PR, membuat insiden lanjutan prioritas 4 (maksimal 5 per verifikasi dan 2 tingkat), mendeteksi merge atau perbaikan manual, lalu meminta konfirmasi rotasi di Telegram. Diperiksa setiap 60 detik dan setelah setiap push.
- **Dashboard** (`public/`): insiden, antrean responder, dan pesan FIPA-ACL secara live.
- **Uji otomatis** (`test/`): 65 uji, dijalankan dengan `npm test`.

## Hasil uji nyata

Insiden pertama yang tuntas (25 Desember 2026): push sampai PR 35,6 detik, terdiri dari 26,6 detik menunggu izin dan 8,4 detik eksekusi, sisanya deteksi dan lelang. Dua insiden re-plan dieksekusi dalam 7,7 dan 8,2 detik. Ini hasil 3 insiden, bukan rata-rata kinerja, dan tidak sebanding dengan MTTR simulasi.

## Yang masih buatan

- Selama `DRY_RUN=true` (nilai bawaan), dan selalu untuk proyek demo, responder hanya menunggu sesuai lama kerja. Tidak ada yang diubah di GitHub.
- Kolom waktu eksekusi dan push sampai PR di dashboard hanya menghitung insiden yang benar-benar menghasilkan PR.
- Billing Monitor dan Cloud Responder belum ada.
- Rotasi key dikonfirmasi oleh manusia. Sistem tidak memeriksa ke AWS atau layanan lain apakah key benar-benar sudah dicabut.

## Keterbatasan yang diketahui

- **Push saat server atau tunnel mati tidak dipindai.** GitHub tidak mengirim ulang otomatis. Kirim ulang lewat **Recent Deliveries → Redeliver** di halaman webhook.
- **Riwayat lama tidak dipindai.** Scanner hanya melihat commit baru; Evaluator hanya melihat isi terbaru branch PR.
- **Key yang sama di beberapa file dalam satu commit** dilaporkan sekali. File lainnya baru ditemukan Evaluator setelah PR dibuat, jadi tidak muncul selama dry-run.
- **Penggantian kode bekerja per baris.** Secret di string beberapa baris perlu dicek manusia, jadi setiap PR tetap harus ditinjau sebelum merge.
- **Nama variabel lingkungan hanya dicek per file.** Dua file dengan key berbeda bisa diusulkan memakai nama yang sama.
- **Issue rotasi tidak ditutup otomatis** setelah insiden selesai.
- **Lama kerja dalam tawaran lelang masih perkiraan** (`work` per jenis secret), bukan dari riwayat eksekusi nyata.
- **Q-Learning/SARSA hanya ada di `simulasi/`.** Sistem nyata memakai Vickrey dengan tawaran jujur.

## Pekerjaan berikutnya

### Tahap 3 (cloud)

Bagian ini mandiri dari Langkah 1–4, jadi bisa dikerjakan terpisah. Yang sudah tersedia: prioritas `idle` di `src/core/priority.js`, keahlian `cloud` tiap responder di `src/config.js`, dan aturan simulasinya di `billing()` pada `simulasi/sim.js`.

- [ ] Pilih emulator AWS: Moto server (Python, tanpa Docker) atau LocalStack (Docker). Jangan memakai akun AWS sungguhan.
- [ ] Buat `src/adapters/cloudApi.js` dengan `@aws-sdk/client-iam` dan `@aws-sdk/client-ec2` yang hanya boleh menuju alamat emulator.
- [ ] Buat tabel `billing_snapshots` dan `src/agents/billingAgent.js`: baseline biaya per proyek, dan `ALERT` setelah dua interval berturut-turut di atas ambang.
- [ ] Tabel `incidents` saat ini mewajibkan kolom khusus secret (`file_path`, `fingerprint`, dan lainnya). Sesuaikan dulu agar insiden biaya bisa disimpan.
- [ ] Buat `src/agents/cloudResponder.js`: snapshot lalu stop instance idle. `CoordinatorAgent.execute()` saat ini mengirim semua aksi nyata ke `SecretResponder`, jadi perlu dipilih menurut jenis insiden.
- [ ] Nonaktifkan access key yang bocor di emulator, lalu periksa statusnya di Evaluator.

Selesai jika: instance idle memicu alarm, disetujui, berhenti, dan biayanya terverifikasi turun; access key yang bocor berstatus `Inactive`.

### Tahap 4 (opsional)

- [ ] Perintah Telegram `/status`, `/pause`, dan `/resume`.
- [ ] Targeted CFP: hanya mengirim CFP ke responder yang tidak penuh.
- [ ] Worker terpisah dan Docker Compose, jika waktunya cukup.

### Sebelum presentasi akhir

Proposal, worksheet, dan slide tidak ada di repo ini; semuanya di https://github.com/azizsyan/secret-leak-guardian.

- [ ] Samakan angka 5 seed di proposal dan worksheet dengan hasil 30 seed di `simulasi/hasil`.
- [ ] Lengkapi nama kelompok dan semester di dokumen.

## Keputusan yang perlu dipertahankan

- **Nilai asli secret** tidak boleh masuk ke database, log, dashboard, atau Telegram. Pakai `src/core/masking.js`. Pencocokan ulang memakai fingerprint HMAC.
- **Proyek `prod` atau `shared`** selalu butuh izin manusia, dan diperiksa lagi tepat sebelum lelang.
- **Dashboard dan webhook memakai port berbeda.** Hanya port webhook yang dibuka lewat tunnel.
- **Izin dry-run tidak berlaku untuk aksi nyata.** Pemberi izin harus menekan tombol di pesan yang menyebut PR akan dibuat.
- **Pesan commit tidak disimpan**, karena bisa berisi secret.
- **PR bukan akhir insiden:** secret tetap ada di riwayat Git, jadi key tetap harus dirotasi.
- **File uji tidak boleh memuat key utuh.** Buat acak lewat `src/demo/generator.js` atau sambung dari potongan string.

## Cara bekerja bersama

1. Buat branch per pekerjaan, misal `git switch -c billing-monitor`.
2. Jalankan `npm test` sebelum push.
3. Buka PR ke `main`, lalu perbarui centang di file ini.
4. Arahkan `GITHUB_REPO` ke repo sandbox masing-masing, bukan repo kode ini. `npm run push:uji` menambah commit key palsu, dan bot membuat PR serta Issue yang menunjuk lokasi secret.
