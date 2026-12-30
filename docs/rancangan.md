# Kokpit: rancangan

Tujuan: tim NOC melihat masalah router MikroTik dan VLAN dari jauh, 24 jam, dan mitra hanya melihat satu dashboard yang diizinkan.

## Keputusan
- Node.js 22.13+ satu proses, tanpa build. SQLite bawaan Node (`node:sqlite`), jadi tidak ada modul yang dikompilasi di server.
- SNMP v2c/v3. Trafik tiap 5 detik (counter 64-bit), resource tiap 10 detik.
- Data live lewat Server-Sent Events: cukup reverse proxy biasa.
- Riwayat bertingkat: mentah 2 hari, 5 menit 40 hari, 1 jam 400 hari, 1 hari 5 tahun. Tiap tingkat menyimpan rata-rata dan puncak.
- Interface dikenali dari nama, bukan ifIndex, karena ifIndex dapat berubah.
- Download/Upload dilihat dari pelanggan. Tiap interface punya arah: `customer` (TX router = download) atau `uplink` (RX router = download).

## Pendekatan yang dipertimbangkan
- Grafana + Prometheus + SNMP exporter: matang, tetapi tiga layanan dan tampilannya bukan milik sendiri.
- PHP + cron: mudah di aaPanel, tetapi cron minimal 1 menit sehingga tidak live.
- **Node.js + SQLite (dipilih)**: satu proses untuk poller dan web.

## Hak akses (ditegakkan di server)
| Peran | Melihat | Mengubah |
|---|---|---|
| admin | semua | semua |
| noc | semua dashboard, trafik, alarm | tidak |
| mitra | satu dashboard | tidak |
| display link | satu dashboard | tidak |

Untuk mitra dan display link, server menghitung daftar data dari isi panel dashboard. Data di luar daftar itu tidak dikirim. IP router dan community tidak pernah dikirim ke selain admin; community tidak pernah dikirim ke siapa pun.

## Alarm
Router tidak menjawab 3 kali berturut-turut, link putus, atau nilai melewati batas selama 30 detik. Kritis berbunyi berulang sampai dibisukan atau pulih; peringatan berbunyi sekali. "Bisukan" berlaku untuk layar itu saja, dan alarm baru tetap berbunyi.

## Tampilan
Tema gelap grafit netral (`#0b0d11`, panel `#12151b`), huruf Saira untuk angka dan Hanken Grotesk untuk teks. Download biru `#3b8eff`, upload mint `#1fae8a`. Kuning dan merah hanya untuk alarm. Gauge digital 60 bilah dengan penunjuk di tepi. Kurva dihaluskan hanya saat digambar; tooltip dan statistik memakai data asli.

Istilah: Perangkat, Interface, Widget, Layout, Ambang, Online/Offline, Warning/Critical.

## Yang wajib diuji
1. Mitra meminta data, dashboard, atau stream di luar izinnya: ditolak atau tidak ada di hasil.
2. Counter mundur setelah router reboot: tidak ada lonjakan palsu.
3. ifIndex berubah: interface tetap terbaca lewat namanya.
4. Router mati lalu hidup: alarm muncul dan selesai, grafik kosong pada jeda itu.
5. Sesi pengguna yang dihapus atau diubah langsung putus, termasuk stream.
