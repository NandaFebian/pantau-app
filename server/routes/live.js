// Info Live View untuk frontend. Video go2rtc sendiri lewat WebSocket, lihat lib/go2rtcProxy.js.
const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const { isGo2rtcEnabled } = require('../lib/go2rtcProxy');

const router = express.Router();

// GET /api/live/config — apakah mode stream memakai go2rtc (MSE) atau MJPEG bawaan
router.get('/config', authenticateToken, (req, res) => {
  res.json({ go2rtc: isGo2rtcEnabled() });
});

module.exports = router;
