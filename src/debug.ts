/**
 * Test hooks, installed only when the page is opened with `?debug=1`.
 *
 * The E2E suite feeds a known WAV into Chromium's fake capture device and needs the take exactly
 * as the recorder produced it (before any track FX), so it compares the recorded waveform with the
 * source sample by sample and checks clipping / sample rate / duration numerically.
 */
import { engine } from './audio/engine';
import { encodeWav } from './audio/wav';
import { store } from './store';

type DebugApi = {
  engine: typeof engine;
  sampleRate: () => number;
  /** ids of every registered buffer, newest last */
  bufferIds: () => string[];
  /** the buffer behind a clip id, as a base64 WAV */
  wavOfBuffer: (bufferId: string) => Promise<string> | string;
  /** base64 WAV of the most recent vocal take's own recording (not the rendered mix) */
  lastTakeWav: () => Promise<string> | string;
  /** measured features of a buffer: peak, rms, dc offset, clipped-sample count */
  statsOfBuffer: (bufferId: string) => Record<string, unknown>;
  /** the newest bounced file in the library as a base64 WAV (0 = newest) */
  libraryWav: (index?: number) => Promise<string>;
  /** microphone session state: open, gain, monitor level, limiter, context rate */
  mic: () => Record<string, unknown>;
  /** records the live master output (what the speakers receive) and returns it as a base64 WAV */
  captureLive: (seconds?: number) => Promise<string>;
};

function toBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < view.length; i += chunk) {
    s += String.fromCharCode.apply(null, Array.from(view.subarray(i, i + chunk)) as number[]);
  }
  return btoa(s);
}

async function blobBase64(blob: Blob): Promise<string> {
  return toBase64(await blob.arrayBuffer());
}

function lastVocalClipBufferId(): string | null {
  const state = store.state;
  const vocal = state.tracks.find((t) => t.kind === 'vocal');
  if (!vocal || !vocal.clips.length) return null;
  return vocal.clips[vocal.clips.length - 1].bufferId;
}

const api: DebugApi = {
  engine,
  sampleRate: () => engine.ctx?.sampleRate ?? 0,
  bufferIds: () => Array.from(engine.buffers.keys()),
  wavOfBuffer: (bufferId: string) => {
    const buf = engine.getBuffer(bufferId);
    if (!buf) throw new Error(`no buffer ${bufferId}`);
    return blobBase64(encodeWav(buf));
  },
  lastTakeWav: () => {
    const id = lastVocalClipBufferId();
    if (!id) throw new Error('no vocal take');
    return api.wavOfBuffer(id);
  },
  statsOfBuffer: (bufferId: string) => {
    const buf = engine.getBuffer(bufferId);
    if (!buf) throw new Error(`no buffer ${bufferId}`);
    let peak = 0;
    let sum = 0;
    let dc = 0;
    let clipped = 0;
    let n = 0;
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < d.length; i++) {
        const v = d[i];
        const a = Math.abs(v);
        if (a > peak) peak = a;
        if (a >= 0.999) clipped++;
        sum += v * v;
        dc += v;
        n++;
      }
    }
    return {
      sampleRate: buf.sampleRate,
      channels: buf.numberOfChannels,
      length: buf.length,
      duration: buf.duration,
      peak,
      rms: Math.sqrt(sum / Math.max(1, n)),
      dc: dc / Math.max(1, n),
      clipped,
    };
  },
  mic: () => ({
    open: engine.micOpen,
    gain: engine.inputGain,
    monitor: engine.monitorLevel,
    limiter: engine.limiterActive,
    sampleRate: engine.ctx?.sampleRate ?? 0,
    status: engine.micStatus,
  }),
  captureLive: async (seconds = 3) => {
    const ctx = engine.ctx;
    const out = engine.liveOutput;
    if (!ctx || !out) throw new Error('not playing');
    const dest = ctx.createMediaStreamDestination();
    out.connect(dest);
    const chunks: BlobPart[] = [];
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
    const rec = new MediaRecorder(dest.stream, { mimeType: mime });
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    const done = new Promise<Blob>((resolve) => {
      rec.onstop = () => resolve(new Blob(chunks, { type: mime }));
    });
    rec.start(100);
    await new Promise((r) => window.setTimeout(r, seconds * 1000));
    rec.stop();
    const blob = await done;
    try {
      out.disconnect(dest);
    } catch {
      /* noop */
    }
    const buffer = await engine.decodeFile(blob);
    return blobBase64(encodeWav(buffer));
  },
  libraryWav: async (index = 0) => {
    const item = store.state.library[index];
    if (!item) throw new Error('library is empty');
    const res = await fetch(item.url);
    return toBase64(await res.arrayBuffer());
  },
};

export function installDebug(): void {
  (window as unknown as { __studioDebug?: DebugApi }).__studioDebug = api;
}
