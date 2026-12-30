# Kokpit

Monitoring resource dan trafik MikroTik lewat SNMP, untuk layar NOC. Satu proses Node.js dengan SQLite bawaan, tanpa build.

## Coba tanpa router

```
npm install
npm run simulasi
```

Buka http://127.0.0.1:3091 dan masuk sebagai `admin` / `kokpit-demo` atau `mitra` / `mitra-demo`. Data simulasi terpisah dari data asli. Ketik `panas`, `mati`, atau `normal` di terminal untuk memicu dan mengakhiri alarm.

## 1. Siapkan MikroTik

SNMP v2c. Ganti `IP_SERVER` dan `community-rahasia`:

```
/snmp community add name=community-rahasia addresses=IP_SERVER/32 read-access=yes write-access=no
/snmp set enabled=yes
/ip firewall filter add chain=input protocol=udp dst-port=161 src-address=IP_SERVER action=accept place-before=0 comment="SNMP Kokpit"
```

Community `public` bawaan sebaiknya dibatasi: `/snmp community set [find default=yes] addresses=127.0.0.1/32`.

SNMP v2c tidak terenkripsi. Kalau server berada di internet, hubungkan lewat VPN (WireGuard) atau pakai SNMP v3.

## 2. Pasang di aaPanel

1. **Node.js:** App Store, pasang *Node.js version manager*, lalu pasang Node.js **24** (minimal 22.13).
2. **Unggah:** salin proyek ini ke `/www/wwwroot/kokpit`, **tanpa** folder `node_modules` dan `data`.
3. **Pasang modul:** di Terminal, dalam folder itu, jalankan `npm install --omit=dev`.
4. **Jalankan:** Website, tab *Node project*, *Add Node project*.
   - Path: `/www/wwwroot/kokpit`
   - Run opt / startup: `start` (atau berkas `server.js`)
   - Port: `3090`
   - User: `www`, dan pastikan folder proyek dimiliki `www` supaya `data/` bisa dibuat
   - Aktifkan *Boot/Follow system startup*
5. **Domain:** isi domain di proyek itu, lalu aktifkan SSL. HTTPS juga diperlukan supaya browser bisa mencegah layar NOC tidur.

Nama menu dapat sedikit berbeda menurut versi aaPanel.

Port 3090 hanya terbuka untuk server itu sendiri (`127.0.0.1`), jadi tidak perlu dibuka di firewall. Untuk mengaksesnya langsung lewat IP di jaringan lokal tanpa domain, tambahkan variabel `HOST=0.0.0.0`.

Bila angka di layar tidak bergerak tetapi muncul setelah dimuat ulang, reverse proxy menahan siaran langsung. Tambahkan di konfigurasi Nginx situs, dalam blok `location` proxy:

```
proxy_buffering off;
proxy_read_timeout 1h;
```

## 3. Pemakaian pertama

1. Buka `data/SANDI-AWAL.txt` lewat File Manager untuk kata sandi `admin`. Masuk, lalu ganti lewat menu akun di kanan atas, *Ubah Password*. Berkas itu terhapus sendiri.
2. Menu **Perangkat**, *Tambah Perangkat*, *Uji Koneksi*, Simpan.
3. Tombol **Interface**: centang VLAN, isi bandwidth (Mbps), dan periksa arahnya.
4. Buka dashboard, **Edit Layout**, *Tambah Widget*.
5. Menu **Pengguna**: tambahkan mitra dan pilih akses dashboardnya.

**Arah interface.** *Pelanggan*: yang dikirim router (TX) adalah download pelanggan. *Uplink*: yang diterima router (RX) adalah download. Bila download dan upload terbalik, ganti arahnya. Riwayat sebelum diganti tidak ikut dibalik.

**Mitra** hanya menerima data dari widget di dashboardnya. Apa pun yang Anda tambahkan ke dashboard itu ikut terlihat olehnya.

## Layar NOC

- Tombol **Fullscreen** ada di setiap dashboard. Untuk bergantian otomatis, pilih *Rotasi* di bilah atas dan masuk dengan akun berperan NOC.
- **Display link** (Pengaturan dashboard) membuka satu dashboard tanpa login.
- Browser baru mengizinkan suara setelah satu klik di halaman. Supaya layar yang menyala sendiri langsung bersuara dan penuh:

```
chrome --kiosk --autoplay-policy=no-user-gesture-required "https://domain-anda/layar/TOKEN"
```

- *Bisukan* hanya berlaku di layar itu. Alarm baru tetap berbunyi.

**Kurva grafik** dihaluskan saat digambar. Tooltip, rata-rata, maksimum, dan persentil tetap memakai data asli.

## Perawatan

- **Cadangan:** `sqlite3 data/kokpit.db ".backup cadangan.db"`, atau hentikan proyek lalu salin folder `data`. Berkas ini memuat community SNMP, jadi simpan di tempat aman.
- **Lupa kata sandi:** `npm run reset-sandi -- admin`
- **Memperbarui:** timpa berkas proyek kecuali `data/`, jalankan `npm install --omit=dev`, lalu restart.
- **Uji:** `npm test`

| Variabel | Bawaan | Guna |
|---|---|---|
| `PORT` | `3090` | Port web |
| `HOST` | `127.0.0.1` | Alamat yang didengarkan |
| `DATA_DIR` | `./data` | Folder database |

Waktu harian pada grafik mengikuti zona waktu server. Pastikan server memakai zona waktu Anda, misalnya `Asia/Jakarta`.
