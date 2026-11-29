#!/bin/bash
###############################################
# setup-mediamtx.sh — Install & setup MediaMTX
# di Debian Linux untuk DVR Dashboard CCTV.
#
# Jalankan sebagai root:
#   sudo bash scripts/setup-mediamtx.sh
###############################################

set -e

MEDIAMTX_VERSION="${MEDIAMTX_VERSION:-1.9.3}"
MEDIAMTX_ARCH="linux_amd64"
INSTALL_DIR="/opt/mediamtx"
CONFIG_DIR="/etc/mediamtx"
SERVICE_USER="mediamtx"
SERVICE_NAME="mediamtx"

echo "============================================"
echo "  Setup MediaMTX v${MEDIAMTX_VERSION}"
echo "============================================"
echo ""

# 1. Cek running as root
if [ "$(id -u)" -ne 0 ]; then
  echo "❌ Script ini harus dijalankan sebagai root (sudo)"
  exit 1
fi

# 2. Download MediaMTX
echo "📥 Download MediaMTX v${MEDIAMTX_VERSION}..."
DOWNLOAD_URL="https://github.com/bluenviron/mediamtx/releases/download/v${MEDIAMTX_VERSION}/mediamtx_v${MEDIAMTX_VERSION}_${MEDIAMTX_ARCH}.tar.gz"
TMP_DIR=$(mktemp -d)
cd "$TMP_DIR"
wget -q "$DOWNLOAD_URL" -O mediamtx.tar.gz
tar xzf mediamtx.tar.gz
echo "✅ Download selesai"

# 3. Install binary
echo "📦 Install binary ke ${INSTALL_DIR}..."
mkdir -p "$INSTALL_DIR"
cp mediamtx "$INSTALL_DIR/mediamtx"
chmod +x "$INSTALL_DIR/mediamtx"
echo "✅ Binary terinstall"

# 4. Buat config directory
echo "📁 Setup config di ${CONFIG_DIR}..."
mkdir -p "$CONFIG_DIR"

# Copy config dari project (jika ada generated config, pakai itu)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
if [ -f "${PROJECT_DIR}/config/mediamtx-generated.yml" ]; then
  cp "${PROJECT_DIR}/config/mediamtx-generated.yml" "${CONFIG_DIR}/mediamtx.yml"
  echo "   Menggunakan config generated dari database"
elif [ -f "${PROJECT_DIR}/config/mediamtx.yml" ]; then
  cp "${PROJECT_DIR}/config/mediamtx.yml" "${CONFIG_DIR}/mediamtx.yml"
  echo "   Menggunakan config template (belum ada path kamera)"
else
  echo "   ⚠️ Tidak ditemukan file config, MediaMTX akan pakai default"
fi
echo "✅ Config siap"

# 5. Buat service user
echo "👤 Setup service user..."
if ! id "$SERVICE_USER" &>/dev/null; then
  useradd -r -s /usr/sbin/nologin -d "$INSTALL_DIR" "$SERVICE_USER"
  echo "   User '${SERVICE_USER}' dibuat"
else
  echo "   User '${SERVICE_USER}' sudah ada"
fi
chown -R "$SERVICE_USER:$SERVICE_USER" "$INSTALL_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$CONFIG_DIR"

# 6. Buat systemd service
echo "🔧 Setup systemd service..."
cat > "/etc/systemd/system/${SERVICE_NAME}.service" << EOF
[Unit]
Description=MediaMTX RTSP/WebRTC Streaming Server
After=network.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_USER}
ExecStart=${INSTALL_DIR}/mediamtx ${CONFIG_DIR}/mediamtx.yml
Restart=always
RestartSec=5
LimitNOFILE=65536

# Security hardening
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${CONFIG_DIR}
PrivateTmp=true

# Environment (jika diperlukan)
# Environment=MEDIAMTX_LOGLEVEL=info

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
echo "✅ Service '${SERVICE_NAME}' terdaftar"

# 7. Enable & start service
echo "🚀 Enable dan start service..."
systemctl enable "$SERVICE_NAME"
systemctl start "$SERVICE_NAME"

# Tunggu sebentar lalu cek status
sleep 2
if systemctl is-active --quiet "$SERVICE_NAME"; then
  echo "✅ MediaMTX berjalan!"
else
  echo "❌ MediaMTX gagal start. Cek log:"
  echo "   journalctl -u ${SERVICE_NAME} -n 20"
  exit 1
fi

# 8. Firewall rules (jika ufw aktif)
if command -v ufw &>/dev/null && ufw status | grep -q "active"; then
  echo "🔥 Setup firewall rules..."
  # WebRTC HTTP (di-proxy oleh Nginx, tidak perlu buka langsung)
  # ufw allow 8889/tcp comment "MediaMTX WebRTC HTTP"
  # WebRTC UDP media
  ufw allow 8189/udp comment "MediaMTX WebRTC UDP"
  echo "   ✅ Port 8189/udp dibuka untuk WebRTC media"
  echo "   ⚠️ Port 8554 (RTSP) dan 8889 (WebRTC API) TIDAK dibuka — hanya internal"
fi

# 9. Cleanup
rm -rf "$TMP_DIR"

echo ""
echo "============================================"
echo "  ✅ Setup MediaMTX selesai!"
echo "============================================"
echo ""
echo "  Binary:  ${INSTALL_DIR}/mediamtx"
echo "  Config:  ${CONFIG_DIR}/mediamtx.yml"
echo "  Service: systemctl {start|stop|restart|status} ${SERVICE_NAME}"
echo "  Logs:    journalctl -u ${SERVICE_NAME} -f"
echo ""
echo "  Port internal (jangan ekspos ke internet):"
echo "    8554/tcp  — RTSP server"
echo "    8889/tcp  — WebRTC HTTP API"
echo "    9997/tcp  — MediaMTX REST API"
echo ""
echo "  Port publik:"
echo "    8189/udp  — WebRTC media (ICE)"
echo ""
echo "  Langkah selanjutnya:"
echo "    1. Generate config dari database:"
echo "       cd ${PROJECT_DIR} && node scripts/generate-mediamtx-paths.js"
echo "    2. Copy config ke server:"
echo "       cp config/mediamtx-generated.yml ${CONFIG_DIR}/mediamtx.yml"
echo "    3. Restart MediaMTX:"
echo "       systemctl restart ${SERVICE_NAME}"
echo "    4. Setup Nginx reverse proxy (lihat config/nginx-cctv.conf)"
echo ""
