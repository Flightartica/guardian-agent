# Roadmap Pembangunan: Secret & Cloud Cost Leak Guardian Agent

Dokumen ini adalah rencana pembangunan bertahap untuk mengembangkan rancangan **Secret & Cloud Cost Leak Guardian Agent** dari prototipe simulasi menjadi layanan multi-agen berbasis **Node.js** dengan notifikasi dan persetujuan manusia melalui **Telegram** yang dapat merespons environment nyata (GitHub dan Cloud/API).

---

## 1. Kondisi Awal (Baseline)

Referensi awal: [`azizsyan/secret-leak-guardian`](https://github.com/azizsyan/secret-leak-guardian)

### Yang Dipakai Ulang (*Reuse*)
* **Logika inti Multi-Agent (`prototipe/sim.js`):**
  * Klasifikasi prioritas insiden: `token terkait (4) > key dieksploitasi (3) > key bocor (2) > instance idle (1)`.
  * Mekanisme alokasi tugas **Contract Net Protocol (CNP)** dengan lelang **Vickrey (second-price)**, aturan `REFUSE` saat antrean penuh, dan pengecekan ulang slot sebelum `ACCEPT`.
  * Alur evaluasi pasca-tindakan dan **re-plan** prioritas 4 jika masih ditemukan akses tidak sah.
  * Struktur performatif pesan FIPA-ACL (`ALERT`, `CFP`, `PROPOSE`, `REFUSE`, `ACCEPT`, `REJECT`, `REQUEST`, `AGREE`, `INFORM`).
* **Fondasi Visualisasi (`prototipe/index.html` & `app.js`):**
  * Akan berevolusi dari simulator RNG menjadi **Live Monitoring Dashboard** yang menerima event insiden nyata secara real-time dari backend.

### Yang Diganti / Dibangun Baru
* Fungsi dunia sintetis (`world()`) dan eksekusi fiktif diganti dengan **konektor environment nyata**: GitHub Webhook/API, Secret Scanner nyata, Billing/Usage Poller, Cloud Containment API (dimulai via LocalStack/sandbox), Telegram Bot untuk Human-in-the-Loop (HITL), dan database persisten (SQLite).

> **Catatan housekeeping (non-blocking):** Sebelum presentasi akhir mata kuliah, samakan juga angka di dokumen `01_Proposal`, `02_AI AGENT DESIGN.txt`, dan `00_BACA_DULU.md` (masih hasil 5 seed) dengan hasil terbaru 30 seed di `simulasi/hasil/*.csv` & `03_Presentasi_Final.pptx`, serta lengkapi placeholder `[nama kelompok]` dan semester.

---

## 2. Tech Stack & Keputusan Teknis

| Komponen | Pilihan Teknologi | Alasan |
|---|---|---|
| Runtime & Backend | **Node.js (v22+)** + **Express** | Satu bahasa dengan `sim.js`, logika CNP & struktur event bisa dipakai ulang langsung. |
| Real-time Dashboard | **WebSocket (`ws`)** | Mengalirkan event FIPA-ACL & status insiden ke `index.html` secara live. |
| Database | **SQLite (`better-sqlite3`)** | Tanpa setup server DB, cukup 1 file lokal, cepat untuk menyimpan insiden, log pesan, baseline biaya, dan Q-table. |
| Human-in-the-Loop | **Telegram Bot API (`grammy`, long polling)** | Setup paling cepat (via `@BotFather`), mendukung tombol inline `Setujui` / `Tolak`, dan tidak butuh tunnel. |
| Integrasi GitHub | **GitHub Webhook** + **`@octokit/rest`** | Menangkap `push` commit secara real-time, membaca diff, membuat Issue, dan membuka Pull Request otomatis. |
| Secret Scanner | **Regex + Shannon Entropy** (Tahap 1) → **Gitleaks CLI** (opsional upgrade) | Ringan, bisa berjalan langsung di Node.js tanpa ketergantungan berat, dengan allowlist untuk key contoh (`EXAMPLE`, `dummy`). |
| Cloud Sandbox (Tahap 3) | **Moto server (Python)** atau **LocalStack (Docker)** + **`@aws-sdk/client-iam` & `client-ec2`** | Emulator API AWS tanpa risiko biaya. Perilakunya tidak sepenuhnya identik dengan AWS. Moto diusulkan karena tidak butuh Docker. |
| Webhook Tunnel (Dev/Demo) | **Cloudflare Tunnel (`cloudflared`)** / **ngrok** | Meneruskan webhook dari GitHub ke server Node.js di laptop saat demo. |

---

## 3. Arsitektur Target

```
                     ┌───────────────────────────┐
[GitHub Repo] ──────►│  Scanner Agent (Webhook)  │──┐
                     └───────────────────────────┘  │
                                                    │ ALERT
                     ┌───────────────────────────┐  ▼
[Cloud/API Usage] ──►│  Billing Agent (Poller)   ├──► ┌──────────────────────────┐
                     └───────────────────────────┘    │   Coordinator Agent      │
                                                      │  (Prioritas + CNP + DB)  │
                                                      └────┬────────────────┬────┘
                                                           │                │
                                            (prod/shared)  │                │ CFP / ACCEPT
                                                           ▼                ▼
                                              ┌──────────────────┐   ┌─────────────────────────┐
                                              │  Telegram Bot    │   │  Responder Agents       │
                                              │  (Human Approval)│   │  - Secret Responder     │
                                              │  [Setujui/Tolak] │   │  - Cloud Responder      │
                                              └──────────────────┘   └────────────┬────────────┘
                                                                                  │
                                                                                  ▼
                                                                   [Aksi Nyata: PR / Issue /
                                                                    Revoke Key / Stop Instance]
                                                                                  │
                                                                                  ▼
                                                                   ┌──────────────────────────┐
                                                                   │  Evaluator / Verifier    │
                                                                   │  (Cek ulang → Re-plan)   │
                                                                   └──────────────────────────┘
                                                                                  │
                                                                    (WebSocket)   ▼
                                                                   ┌──────────────────────────┐
                                                                   │  Live Web Dashboard      │
                                                                   └──────────────────────────┘
```

### Rencana Struktur Folder Proyek

```text
final-project/
├── README.md                       # Persiapan dan cara menjalankan
├── PROGRES.md                      # Status terkini dan pekerjaan berikutnya
├── ROADMAP_PEMBANGUNAN.md
├── package.json
├── .env.example
├── data/
│   └── guardian.db                 # SQLite database (tidak di-commit)
├── public/
│   ├── index.html                  # Live dashboard (adaptasi dari prototipe)
│   ├── app.js
│   └── style.css
├── scripts/                        # Pemicu demo dan push uji
├── simulasi/                       # Simulator dan eksperimen A–E
├── test/                           # Uji otomatis
└── src/
    ├── server.js                   # Entry point Express + WebSocket + Bot
    ├── config.js                   # Loader .env & daftar proyek
    ├── db/
    │   ├── schema.sql              # Definisi tabel SQLite
    │   └── repository.js           # Query insiden, pesan, baseline, approval
    ├── core/
    │   ├── cnp.js                  # Logika lelang Contract Net (Vickrey)
    │   ├── diff.js                 # Baris tambahan dari patch
    │   ├── pushQueue.js            # Antrean push yang tahan restart
    │   ├── secretFix.js            # Mengganti secret dengan variabel lingkungan
    │   ├── priority.js             # Aturan prioritas (1–4) & syarat HITL
    │   └── masking.js              # Utility masking secret agar tidak bocor di log/DB
    ├── agents/
    │   ├── scannerAgent.js         # Analisa diff commit (regex + entropy + allowlist)
    │   ├── billingAgent.js         # (Tahap 3) Polling usage/biaya & deteksi anomali
    │   ├── coordinatorAgent.js     # Orkestrasi insiden, HITL, lelang, re-plan
    │   ├── responderAgent.js       # Antrean dan tawaran tiap responder
    │   ├── secretResponder.js      # Buat Issue/PR + (Tahap 3) revoke key
    │   ├── cloudResponder.js       # (Tahap 3) snapshot + stop instance idle
    │   └── evaluatorAgent.js       # Verifikasi pasca-tindakan & pemicu re-plan
    └── adapters/
        ├── githubWebhook.js        # Verifikasi signature HMAC & parser payload push
        ├── githubApi.js            # Wrapper @octokit/rest (diff, branch, PR, Issue)
        ├── telegramBot.js          # Kirim alert, inline button Approve/Tolak, callback
        └── cloudApi.js             # (Tahap 3) Adapter AWS/LocalStack & usage API
```

---

## 4. Tahapan Pembangunan Bertahap

Prinsip pengerjaan: **bergerak dari read-only yang aman → aksi aman di Git → containment cloud → skala multi-worker**, sehingga di setiap tahap ada output nyata yang langsung bisa diuji dan didemokan.

**Urutan kerja Tahap 1 dan 2** (setiap langkah bisa didemokan sendiri):

- [x] **Langkah 1: demo lokal.** Scanner, prioritas, CNP Vickrey, SQLite, gerbang izin, dan dashboard live dengan push buatan. Aksi responder masih dry-run. Jalankan `npm run demo`.
- [x] **Langkah 2: Tahap 1 nyata.** Webhook GitHub dan izin lewat Telegram.
- [x] **Langkah 3: Tahap 2, aksi.** Branch, commit, Pull Request, dan Issue di repo sandbox.
- [x] **Langkah 4: Tahap 2, evaluasi.** Pindai ulang branch PR dan re-plan.

---

### Tahap 1 — Real Perceive + Telegram Human-in-the-Loop *(Target Progres Pertama)*
**Tujuan:** Agen hidup di environment nyata—mampu mendeteksi kebocoran secret dari `git push` sungguhan, menjalankan lelang CNP, dan meminta persetujuan manusia lewat Telegram (belum mengubah isi repo).

* **Yang dibangun:**
  - [x] Inisialisasi proyek Node.js (`package.json`, `.env.example`, Express, SQLite).
  - [x] Buat skema database SQLite (`projects`, `deliveries`, `incidents`, `agent_messages`, `approvals`).
  - [x] Implementasikan `githubWebhook.js` (`POST /webhook/github`) lengkap dengan verifikasi signature `X-Hub-Signature-256`. Webhook memakai port terpisah agar tunnel tidak ikut membuka dashboard.
  - [x] Ambil commit diff lewat GitHub API dan teruskan ke scanner.
  - [x] Implementasikan `scannerAgent.js`: deteksi pola secret (`AKIA`, `sk-proj-`, `ghp_`, `postgres://`, `private_key`) + cek Shannon entropy + filter kata kunci contoh (`EXAMPLE`, `YOUR_API_KEY`).
  - [x] Porting logika prioritas dan lelang **CNP Vickrey** dari `sim.js` ke `core/cnp.js` & `coordinatorAgent.js`.
  - [x] Implementasikan `telegramBot.js`: kirim pesan insiden (dengan secret ter-masking, misal `AKIA****75UI`) dan tombol inline **`✅ Setujui`** / **`❌ Tolak`**, serta simpan keputusan manusia ke DB.
  - [x] Sambungkan `public/index.html` ke backend via WebSocket agar daftar insiden & log pesan FIPA-ACL tampil secara live.

* **Output konkret:**
  1. Server backend Node.js yang aktif menerima webhook dari repo GitHub uji coba.
  2. Bot Telegram yang langsung mengirim alert + tombol approval beberapa detik setelah commit berisi key dummy di-push.
  3. Live Web Dashboard yang menampilkan alur kejadian sungguhan.

* **Cara uji (Definition of Done):**
  * Key uji harus acak dan palsu, bukan key `EXAMPLE` (disaring allowlist). Cek dulu bahwa push protection GitHub tidak menolak polanya.
  * Push file `.env` atau `config.py` berisi key dummy ke repo uji coba → dalam < 10 detik: insiden tercatat di SQLite, muncul di dashboard live, lelang CNP berjalan, dan pesan Telegram masuk dengan tombol `Setujui`/`Tolak` yang responsif mengubah status insiden di DB.

---

### Tahap 2 — Real Safe Action di GitHub + Evaluasi *(MVP Demo Hidup)*
**Tujuan:** Setelah disetujui manusia (atau otomatis untuk proyek `dev` non-shared), Responder Agent benar-benar bertindak di GitHub secara aman dan Evaluator memverifikasi hasilnya.

* **Yang dibangun:**
  - [x] Implementasikan `githubApi.js`: fungsi membuat branch baru (`fix/secret-leak-<id>`), commit perubahan, membuat **GitHub Issue**, dan membuka **Pull Request**.
  - [x] Implementasikan `secretResponder.js`:
    * Mode `DRY_RUN=false` (khusus repo sandbox): mengganti secret dengan placeholder sesuai bahasa (`process.env.X` untuk JS/TS, `os.environ["X"]` untuk Python). File `.env` dihapus dari Git dan ditambahkan ke `.gitignore`. Format lain cukup dibuatkan Issue. Lalu buka PR + Issue peringatan rotasi kredensial.
    * Commit yang SHA-nya dibuat bot sendiri diabaikan oleh webhook agar tidak terjadi loop.
    * Mengirim laporan hasil eksekusi (`INFORM selesai`) ke Coordinator & notifikasi ringkas ke Telegram (berisi link PR).
  - [x] Implementasikan `evaluatorAgent.js`: memeriksa status branch/commit dan memindai ulang file target setelah PR dibuat/di-merge; jika pola secret masih ditemukan di file lain pada branch PR, picu **re-plan** prioritas 4, maksimal 2 kali, lalu eskalasi ke Telegram.
  - [x] Tambahkan pencatatan metrik nyata di DB & dashboard: waktu deteksi, waktu tunggu manusia, dan waktu eksekusi secara terpisah (jangan dicampur dengan angka simulasi) dan riwayat lelang per responder.

* **Output konkret:**
  1. **Pull Request & Issue otomatis** muncul di GitHub begitu tombol **`✅ Setujui`** di Telegram ditekan (atau otomatis untuk repo `dev`).
  2. Notifikasi konfirmasi di Telegram berisi tautan PR dan status verifikasi.
  3. Jejak lengkap siklus `Perceive → Plan → Ask Human → Negotiate (CNP) → Act → Evaluate` tersimpan di SQLite.

* **Cara uji (Definition of Done):**
  * Push commit berisi key dummy ke repo sandbox `prod` → klik **`Setujui`** di Telegram → PR otomatis terbuat di GitHub tanpa campur tangan manual → secret tidak lagi hardcoded di branch PR → status insiden berubah menjadi `menunggu merge & rotasi`. Status `selesai` baru diberikan setelah merge dan konfirmasi rotasi, karena secret tetap ada di riwayat Git.

---

### Tahap 3 — Real Cloud Billing Monitor + Containment (LocalStack / Sandbox Cloud)
**Tujuan:** Menghidupkan sisi kedua dari rancangan (lonjakan biaya cloud & pencabutan key/stop instance nyata) dengan aman tanpa risiko tagihan cloud.

* **Yang dibangun:**
  - [ ] Siapkan environment **LocalStack** (Docker Compose) untuk menyimulasikan layanan **AWS IAM** dan **AWS EC2** dengan API AWS resmi (`@aws-sdk`).
  - [ ] Implementasikan `billingAgent.js`: cron job berkala (misal tiap 1–5 menit) membaca data penggunaan dari:
    * Sumber biaya/usage nyata yang tersedia di tim (misal OpenAI/Gemini API usage, GCP/AWS budget) **dan/atau** feed metrik dari instance aktif di LocalStack.
    * Hitung *rolling baseline* per proyek di tabel `billing_snapshots`, picu `ALERT` jika biaya melebihi baseline + ambang dua interval berturut-turut.
  - [ ] Implementasikan `cloudResponder.js` & perluas `secretResponder.js`:
    * **Revoke key nyata (di LocalStack / sandbox IAM):** Panggil `UpdateAccessKey(Status: 'Inactive')` untuk menonaktifkan key yang bocor.
    * **Stop instance idle (di LocalStack / sandbox EC2):** Buat snapshot lalu panggil `StopInstances` untuk instance `dev` yang idle (instance berlabel `env:prod` tetap wajib klik **`Setujui`** di Telegram).
  - [ ] Implementasikan **re-plan nyata** di `evaluatorAgent.js`: cek ulang daftar key aktif / usage log beberapa menit pasca-tindakan; jika masih ada key/token terkait aktif atau biaya belum turun, buat insiden lanjutan prioritas 4 dan kirim alert eskalasi ke Telegram.

* **Output konkret:**
  1. Sistem Guardian end-to-end (GitHub + Cloud Billing + IAM/EC2 containment) yang berjalan utuh di lingkungan sandbox nyata.
  2. Bukti log/audit bahwa access key benar-benar berstatus `Inactive` dan instance idle benar-benar berstatus `stopped` setelah insiden ditangani.

* **Cara uji (Definition of Done):**
  * Buat IAM access key di LocalStack lalu push ke repo uji → agent mendeteksi, melelang, dan menonaktifkan key tersebut di LocalStack (`Status: Inactive`).
  * Jalankan instance EC2 dummy bertag `env:dev` hingga memicu lonjakan biaya → Billing Agent memicu alert → Cloud Responder menghentikan instance → Evaluator memverifikasi biaya kembali normal.

---

### Tahap 4 — Multi-Worker Terdistribusi, Guardrails & Siap Pakai Tim
**Tujuan:** Menjadikan sistem tahan pakai untuk penggunaan rutin di proyek/lab mahasiswa serta menyambungkan mekanisme pembelajaran responder ke kondisi nyata.

* **Yang dibangun:**
  - [ ] Pisahkan Responder menjadi proses/worker independen (menggunakan **Redis + BullMQ** atau container terpisah) agar beban antrean saat menawar `CFP` merefleksikan beban eksekusi nyata.
  - [ ] Tambahkan **Targeted CFP** (Coordinator hanya mengirim CFP ke responder yang sesuai spesialisasi/tidak penuh) untuk mengatasi overhead pesan di beban tinggi.
  - [ ] Tambahkan **Adaptive Threshold** pada Billing Monitor (baseline menyesuaikan pola jam kerja/hari per proyek).
  - [ ] Tambahkan kontrol operasional via perintah Telegram:
    * `/status` — ringkasan insiden terbuka & status responder.
    * `/pause` & `/resume` — *kill-switch* cepat untuk mematikan/menyalakan auto-action.
    * `/dryrun on|off` — beralih antara mode simulasi aksi dan eksekusi nyata.
  - [ ] Kemas deployment dalam **`docker-compose.yml`** (Node backend + SQLite volume + opsional LocalStack/Redis).

* **Output konkret:**
  1. Paket deploy siap pakai (`docker-compose up`) lengkap dengan panduan pemasangan di repo GitHub & grup Telegram tim.

---

## 5. Rancangan Tabel Database Inti (SQLite)

Ini rancangan awal. Skema yang berlaku ada di `src/db/schema.sql`; `billing_snapshots`, `baseline_cost`, dan `threshold` belum dibuat (Tahap 3).

| Tabel | Kolom Penting | Fungsi |
|---|---|---|
| `projects` | `id`, `repo_full_name`, `env` (`dev`/`prod`), `shared` (`0`/`1`), `baseline_cost`, `threshold` | Profil risiko proyek untuk menentukan syarat HITL & ambang biaya. |
| `incidents` | `id`, `project_id`, `kind`, `priority`, `status`, `detected_by`, `summary`, `secret_masked`, `commit_sha`, `responder_id`, `pr_url`, `created_at`, `resolved_at` | Siklus hidup insiden, link bukti aksi, dan perhitungan MTTR nyata. |
| `agent_messages` | `id`, `incident_id`, `sender`, `receiver`, `performative`, `payload_json`, `created_at` | Log pesan FIPA-ACL untuk audit dan streaming ke Live Dashboard. |
| `approvals` | `id`, `incident_id`, `telegram_msg_id`, `decision` (`pending`/`approved`/`rejected`), `decided_by`, `decided_at` | Rekam jejak keputusan Human-in-the-Loop. |
| `billing_snapshots` | `id`, `project_id`, `provider`, `cost_value`, `captured_at` | Data historis untuk menghitung baseline & mendeteksi lonjakan biaya. |

---

## 6. Aturan Keamanan & Guardrails Wajib

Karena agen ini menangani kredensial dan akses produksi, aturan berikut **wajib diterapkan sejak Tahap 1**:

1. **Zero Plaintext Secret Storage:** Nilai secret asli tidak pernah ditulis ke SQLite, `console.log`, dashboard, ataupun pesan Telegram—selalu melewati `core/masking.js` (token panjang: 4 karakter awal & 4 karakter akhir; password, private key, dan nilai pendek disamarkan penuh). Pencocokan ulang memakai fingerprint HMAC.
2. **Webhook Signature Verification:** Setiap request ke `/webhook/github` wajib diverifikasi dengan HMAC-SHA256 (`GITHUB_WEBHOOK_SECRET`); request tanpa signature valid langsung ditolak (`401`).
3. **Telegram Access Control:** Hanya user ID di `TELEGRAM_ADMIN_USER_IDS` (`.env`) yang boleh menekan tombol `Setujui`/`Tolak` atau menjalankan perintah `/pause`.
4. **Safe Default (`DRY_RUN=true`):** Secara default, tindakan destruktif (revoke key / stop VM) berjalan dalam mode dry-run sampai secara eksplisit diaktifkan di environment sandbox.
5. **Production Hard Gate:** Setiap insiden pada proyek dengan `env = 'prod'` atau `shared = 1` wajib disetujui manusia sebelum dilelang; gerbang ini tidak boleh dilompati.

---

## 7. Checklist Persiapan Sebelum Mulai Coding Tahap 1

* [x] **Node.js v22+** terpasang di mesin pengembangan.
* [x] **Repo GitHub Sandbox** (1 repository **privat** kosong/uji coba khusus untuk tes push key dummy—jangan pakai repo produksi).
* [x] **GitHub Personal Access Token (Fine-grained)** khusus repo sandbox (izin: `Contents: Read & Write`, `Pull requests: Read & Write`, `Issues: Read & Write`).
* [x] **Bot Telegram** dibuat via `@BotFather` → catat `TELEGRAM_BOT_TOKEN` dan `TELEGRAM_ADMIN_USER_IDS`.
* [x] **`cloudflared`** atau **`ngrok`** terpasang untuk mengekspos `http://localhost:3001/webhook/github` saat pengujian lokal.
