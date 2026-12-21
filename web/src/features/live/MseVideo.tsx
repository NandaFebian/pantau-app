import { useEffect, useRef, useState } from 'react';
import { liveWsUrl } from '@/lib/api';
import { cn } from '@/lib/format';

// Player video live dari go2rtc lewat WebSocket /api/live/ws (MSE, fMP4 H.264/H.265).
// Alur sama dengan player resmi go2rtc (www/video-rtc.js):
//   kirim {type:'mse', value:'<codec yang didukung browser>'} → terima {type:'mse', value:'<mime>'}
//   → data fMP4 biner di-append ke SourceBuffer. {type:'error'} = gagal.
// Gagal apa pun (codec tidak didukung, go2rtc mati, kamera tidak bisa ditarik) → onFail,
// pemanggil kembali ke stream MJPEG bawaan.

const CODECS = [
  'avc1.640029', // H.264 high 4.1
  'avc1.64002A', // H.264 high 4.2
  'avc1.640033', // H.264 high 5.1
  'hvc1.1.6.L153.B0', // H.265 main (hanya bila browser mendukung)
];
const FIRST_DATA_TIMEOUT_MS = 15_000;
const MAX_PENDING_BYTES = 8 * 1024 * 1024;

type MediaSourceCtor = typeof MediaSource;

function mediaSourceCtor(): MediaSourceCtor | undefined {
  // Safari iOS/iPadOS hanya punya ManagedMediaSource
  return (window as unknown as { ManagedMediaSource?: MediaSourceCtor }).ManagedMediaSource || window.MediaSource;
}

export function MseVideo({ dvrId, ch, className, onFail }: { dvrId: number; ch: number; className?: string; onFail: (reason: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const onFailRef = useRef(onFail);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    onFailRef.current = onFail;
  }, [onFail]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let closed = false;
    let ws: WebSocket | null = null;
    let sb: SourceBuffer | null = null;
    const pending: ArrayBuffer[] = [];
    let pendingBytes = 0;

    const cleanup = () => {
      closed = true;
      clearTimeout(firstDataTimer);
      if (ws) {
        ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
        ws.close();
      }
      video.removeAttribute('src');
      video.load();
    };
    const fail = (reason: string) => {
      if (closed) return;
      cleanup();
      onFailRef.current(reason);
    };
    const firstDataTimer = setTimeout(() => fail('tidak ada data video'), FIRST_DATA_TIMEOUT_MS);

    const MS = mediaSourceCtor();
    if (!MS) {
      fail('browser tidak mendukung MSE');
      return cleanup;
    }

    const append = (data: ArrayBuffer) => {
      try {
        sb!.appendBuffer(data);
      } catch (e) {
        fail(`append: ${(e as Error).name}`);
      }
    };

    // Buang buffer lama dan jaga posisi putar dekat "live edge" (ambang sama dengan video-rtc.js).
    const updatePlayback = () => {
      const ranges = sb!.buffered;
      if (!ranges.length) return;
      const start = ranges.start(0);
      const end = ranges.end(ranges.length - 1);
      const cutoff = Math.max(end - 30, Math.min(end, video.currentTime) - 15);
      if (cutoff > start + 5) {
        sb!.remove(0, cutoff);
        return;
      }
      if (video.paused) video.play().catch(() => {});
      if (video.currentTime < start) video.currentTime = start;
      const gap = end - video.currentTime;
      if (gap > 5) video.currentTime = end - 0.5;
      else if (gap > 2) video.playbackRate = 1.1;
      else if (gap < 1) video.playbackRate = 1;
    };

    const onUpdateEnd = () => {
      if (closed) return;
      const next = pending.shift();
      if (next) {
        pendingBytes -= next.byteLength;
        append(next);
        return;
      }
      updatePlayback();
    };

    const ms = new MS();
    video.disableRemotePlayback = true; // wajib untuk ManagedMediaSource
    const objectUrl = URL.createObjectURL(ms);
    video.src = objectUrl;

    ms.addEventListener(
      'sourceopen',
      () => {
        URL.revokeObjectURL(objectUrl);
        if (closed) return;
        ws = new WebSocket(liveWsUrl(dvrId, ch));
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => {
          const codecs = CODECS.filter((c) => MS.isTypeSupported(`video/mp4; codecs="${c}"`)).join();
          ws!.send(JSON.stringify({ type: 'mse', value: codecs }));
        };
        ws.onmessage = (e) => {
          if (typeof e.data === 'string') {
            let msg: { type?: string; value?: string };
            try {
              msg = JSON.parse(e.data);
            } catch {
              return;
            }
            if (msg.type === 'mse' && !sb) {
              try {
                sb = ms.addSourceBuffer(msg.value || '');
                sb.mode = 'segments';
                sb.addEventListener('updateend', onUpdateEnd);
              } catch {
                fail(`codec tidak didukung: ${msg.value}`);
              }
            } else if (msg.type === 'error') {
              fail(msg.value || 'go2rtc error');
            }
            return;
          }
          if (!sb || closed) return;
          const data = e.data as ArrayBuffer;
          clearTimeout(firstDataTimer);
          if (!sb.updating && !pending.length) {
            append(data);
            return;
          }
          if (pendingBytes + data.byteLength > MAX_PENDING_BYTES) {
            fail('browser tertinggal');
            return;
          }
          pending.push(data);
          pendingBytes += data.byteLength;
        };
        ws.onclose = () => fail('koneksi stream terputus');
      },
      { once: true },
    );

    return cleanup;
  }, [dvrId, ch]);

  return (
    <video
      ref={videoRef}
      muted
      autoPlay
      playsInline
      onPlaying={() => setPlaying(true)}
      className={cn(className, 'transition-opacity', playing ? 'opacity-100' : 'opacity-0')}
    />
  );
}
