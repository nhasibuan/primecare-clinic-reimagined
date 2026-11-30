# Migrasi data MySQL → Neon Postgres

Runbook ini menutup celah terbesar cutover Neon: **skema sudah ada, data historis belum**.
Ikuti urutannya; setiap langkah punya bukti yang harus disimpan.

## 0. Prasyarat

- Akses baca ke MySQL lama (`DATABASE_URL_MYSQL` di mesin operator, bukan di repo).
- `.env` berisi `DATABASE_URL` (pooled Neon) dan `DATABASE_URL_UNPOOLED` (migrasi).
- `PII_ENCRYPTION_KEY` **sama** dengan yang dipakai produksi. Jika berbeda, data lama
  tidak akan bisa didekripsi setelah diimpor (envelope `v1:` dienkripsi dengan key itu).
- Backup logis terbaru MySQL ada dan **sudah diuji restore** (bukan hanya dibuat).

## 1. Terapkan skema ke Neon

```bash
pnpm db:push          # drizzle-kit generate + migrate (DATABASE_URL_UNPOOLED)
```

Kolom harus persis 12 tabel (`pnpm docs:verify` memeriksa angka ini).

## 2. Ekspor MySQL sebagai JSON

MySQL 8 menyusun array JSON per tabel. Jalankan dari mesin yang bisa menjangkau MySQL:

```bash
mkdir -p legacy-export && cd legacy-export
MYSQL="mysql -h \$DB_HOST -u \$DB_USER -p\$DB_PASS --batch --raw -N primecare"

$MYSQL -e "SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'openId',openId,'name',name,'email',email,'loginMethod',loginMethod,
  'role',role,'createdAt',createdAt,'updatedAt',updatedAt,'lastSignedIn',lastSignedIn)),
  JSON_ARRAY()) FROM users" > users.json

$MYSQL -e "SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'fullName',fullName,'contactNumber',contactNumber,'service',service,
  'preferredDate',preferredDate,'preferredTime',preferredTime,'note',note,
  'consentedAt',consentedAt,'status',status,'createdAt',createdAt,'updatedAt',updatedAt,
  'nik',nik,'tempatLahir',tempatLahir,'tanggalLahir',tanggalLahir,
  'alamatLengkap',alamatLengkap,'agama',agama,'email',email,'instagramUrl',instagramUrl)),
  JSON_ARRAY()) FROM appointment_requests" > appointment_requests.json

$MYSQL -e "SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
  'id',id,'queueNumber',queueNumber,'patientName',patientName,'poli',poli,
  'doctorName',doctorName,'appointmentRequestId',appointmentRequestId,'status',status,
  'queueDate',queueDate,'createdAt',createdAt,'updatedAt',updatedAt)),
  JSON_ARRAY()) FROM queue_entries" > queue_entries.json
```

> File ini berisi PII **plaintext** dari MySQL. Simpan di direktori ber-mode 700,
> pindahkan lewat `scp`/`rsync` terenkripsi, dan hapus setelah impor terverifikasi.

## 3. Uji transformasi tanpa menulis

```bash
pnpm legacy:import -- --dir ./legacy-export --dry-run
```

Output: jumlah baris sumber, jumlah yang bisa ditransformasi, dan daftar `reject`.
Reject berarti baris **tidak** akan diimpor — perbaiki datanya atau dokumentasikan
keputusan (mis. status tak dikenal), jangan diabaikan.

## 4. Impor

```bash
pnpm legacy:import -- --dir ./legacy-export --verify
```

- Id dipertahankan (`ON CONFLICT (id) DO NOTHING`) → idempoten, aman diulang.
- PII dienkripsi ulang dengan `encryptAppointmentPii` yang sama dengan runtime.
- Sequence `users`, `appointment_requests`, `queue_entries` dinaikkan ke `max(id)`.
- `--verify` membandingkan jumlah baris sumber vs target dan **exit 1** jika beda.

## 5. Bukti yang disimpan (lampirkan ke tiket cutover)

1. Output `--dry-run` (sumber vs transformable vs reject).
2. Output `--verify` (counts cocok).
3. `select count(*)` per tabel dari Neon + `max(id)`.
4. Satu baris appointment dan satu baris queue yang didekripsi lewat UI admin
   (bukti kunci PII benar), tanpa menyalin PII ke tiket.
5. Restore drill Neon (branch dari backup) yang berhasil boot + `/healthz` hijau.

## 6. Rollback

- Impor tidak menghapus apa pun. Rollback = hentikan aplikasi, arahkan
  `DATABASE_URL` kembali ke MySQL, deploy commit pra-cutover.
- Jangan menjalankan impor kedua kali setelah aplikasi menerima tulisan baru
  tanpa memeriksa `id` bentrok: `ON CONFLICT DO NOTHING` akan mempertahankan
  baris Neon (perilaku yang diinginkan), tetapi baris baru dari MySQL tidak
  otomatis bergabung.

## 7. Setelah cutover

- Nonaktifkan sementara `primecare-backup.timer` (MySQL) **hanya setelah**
  langkah 5 lengkap; simpan dump terakhir minimal 30 hari.
- Jadwalkan restore drill Neon bulanan (unit `primecare-restore-drill.*`
  diarahkan ke Neon).
