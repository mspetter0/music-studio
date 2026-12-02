/**
 * External AI audio engine adapters.
 *
 * These are deliberately *thin* adapters over the providers' REST contracts so a real
 * key can be plugged in later without touching the studio UI. The built-in DSP engine
 * stays the default and always works offline; an external engine is only used when the
 * user picked it in ⚙️ AI API 설정 and supplied a key.
 *
 * Provider facts used here (public docs, 2026):
 *  - Euphona  : base https://api.euphonaai.com/v1, `Authorization: Bearer eu_…`,
 *               async jobs (POST /files → signed upload, POST /masters | /vocal-tunings,
 *               GET /jobs/{id}, GET /jobs/{id}/events SSE).
 *  - RoEx Tonn: base https://tonn.roexaudio.com, `X-API-Key`, job-style endpoints
 *               (/masteringpreview, /retrievepreviewmaster, /retrievefinalmaster),
 *               input is a *publicly reachable* track URL, not an upload.
 *
 * Nothing here claims a charge-free or CORS-enabled call path: browser calls need the
 * provider to allow this origin, otherwise route them through a small proxy.
 */

export type ApiMode = 'builtin' | 'euphona' | 'roex';

export interface ApiSettings {
  mode: ApiMode;
  euphonaKey: string;
  roexKey: string;
  /** optional overrides, prefilled with the documented bases */
  euphonaBase: string;
  roexBase: string;
  /** public URL of the rendered mix, needed by Tonn */
  roexTrackUrl: string;
  roexStyle: string;
}

export const API_STORAGE_KEY = 'studio4.api.settings.v1';

export const DEFAULT_API_SETTINGS: ApiSettings = {
  mode: 'builtin',
  euphonaKey: '',
  roexKey: '',
  euphonaBase: 'https://api.euphonaai.com/v1',
  roexBase: 'https://tonn.roexaudio.com',
  roexTrackUrl: '',
  roexStyle: 'K_POP',
};

export const API_MODE_LABEL: Record<ApiMode, string> = {
  builtin: '무료 내장 DSP 엔진',
  euphona: 'Euphona API',
  roex: 'RoEx Tonn API',
};

export function loadApiSettings(): ApiSettings {
  try {
    const raw = localStorage.getItem(API_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_API_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<ApiSettings>;
    return { ...DEFAULT_API_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_API_SETTINGS };
  }
}

export function saveApiSettings(settings: ApiSettings): void {
  try {
    localStorage.setItem(API_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* storage may be unavailable (private mode) */
  }
}

export function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 10) return '•'.repeat(key.length);
  return `${key.slice(0, 4)}${'•'.repeat(Math.min(18, key.length - 8))}${key.slice(-4)}`;
}

/** A key is "ready" when the selected engine has something that looks like a credential. */
export function apiReady(settings: ApiSettings): boolean {
  if (settings.mode === 'euphona') return settings.euphonaKey.trim().length >= 12;
  if (settings.mode === 'roex') return settings.roexKey.trim().length >= 8;
  return true;
}

export function apiKeyMissingMessage(settings: ApiSettings): string | null {
  if (settings.mode === 'euphona' && settings.euphonaKey.trim().length < 12) {
    return 'Euphona API 키가 없습니다. 내장 엔진으로 처리합니다.';
  }
  if (settings.mode === 'roex' && settings.roexKey.trim().length < 8) {
    return 'RoEx Tonn API 키가 없습니다. 내장 엔진으로 처리합니다.';
  }
  return null;
}

export interface ExternalResult {
  blob: Blob;
  engine: ApiMode;
  logs: string[];
}

class ApiError extends Error {}

async function jsonOrThrow(res: Response, what: string): Promise<any> {
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const detail = body && typeof body === 'object' ? body.message || body.error?.message || JSON.stringify(body) : String(body ?? '');
    throw new ApiError(`${what} 실패 (HTTP ${res.status}) ${detail}`.trim());
  }
  return body;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Euphona: upload → mastering job → poll → download.
 * NOTE: request/response field names follow the published job contract loosely; when the
 * provider's OpenAPI document is at hand, pin the shapes here (single place to change).
 */
export async function runEuphonaMaster(
  wav: Blob,
  settings: ApiSettings,
  opts: { onProgress?: (msg: string) => void; timeoutMs?: number } = {},
): Promise<ExternalResult> {
  const log = (m: string) => opts.onProgress?.(m);
  const base = settings.euphonaBase.replace(/\/$/, '');
  const key = settings.euphonaKey.trim();
  if (!key) throw new ApiError('Euphona API 키가 비어 있습니다.');
  const auth = { Authorization: `Bearer ${key}` };
  const timeout = opts.timeoutMs ?? 180_000;
  const started = Date.now();

  log('Euphona: 업로드 대상 생성');
  const fileRes = await fetch(`${base}/files`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: 'studio4-mix.wav', content_type: 'audio/wav', size: wav.size }),
  });
  const fileJson = await jsonOrThrow(fileRes, 'Euphona 파일 생성');
  const fileId: string = fileJson?.id ?? fileJson?.file_id;
  const uploadUrl: string = fileJson?.upload?.url ?? fileJson?.upload_url ?? fileJson?.url;
  if (!fileId || !uploadUrl) {
    throw new ApiError('Euphona 파일 생성 응답에 id/upload url이 없습니다. OpenAPI 스키마를 확인해 주세요.');
  }

  log('Euphona: 오디오 업로드');
  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'audio/wav', ...(fileJson?.upload?.headers ?? {}) },
    body: wav,
  });
  if (!putRes.ok) throw new ApiError(`Euphona 업로드 실패 (HTTP ${putRes.status})`);

  log('Euphona: 마스터링 작업 생성');
  const jobRes = await fetch(`${base}/masters`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      file_id: fileId,
      target_lufs: -14,
      output: { format: 'wav', sample_rate: 44100 },
    }),
  });
  const jobJson = await jsonOrThrow(jobRes, 'Euphona 마스터링 작업 생성');
  const jobId: string = jobJson?.id ?? jobJson?.job_id;
  if (!jobId) throw new ApiError('Euphona 작업 응답에 job id가 없습니다.');

  log('Euphona: 처리 대기');
  let resultFileId: string | undefined;
  for (;;) {
    if (Date.now() - started > timeout) throw new ApiError('Euphona 처리 시간 초과');
    await sleep(2000);
    const st = await jsonOrThrow(await fetch(`${base}/jobs/${jobId}`, { headers: auth }), 'Euphona 작업 조회');
    const status = String(st?.status ?? '');
    if (status === 'succeeded' || status === 'completed' || status === 'done') {
      resultFileId =
        st?.result?.file_id ?? st?.result?.output?.file_id ?? st?.result?.files?.[0]?.id ?? st?.result?.id;
      break;
    }
    if (status === 'failed' || status === 'error' || status === 'canceled') {
      throw new ApiError(`Euphona 작업 실패: ${status}`);
    }
    const pct = st?.progress?.fraction;
    if (typeof pct === 'number') log(`Euphona: 처리 중 ${Math.round(pct * 100)}%`);
  }
  if (!resultFileId) throw new ApiError('Euphona 결과 파일 id를 찾지 못했습니다.');

  log('Euphona: 결과 내려받기');
  const dl = await jsonOrThrow(await fetch(`${base}/files/${resultFileId}/download`, { headers: auth }), 'Euphona 결과 링크');
  const url = dl?.url ?? dl?.download_url;
  if (!url) throw new ApiError('Euphona 결과 다운로드 URL이 없습니다.');
  const audio = await fetch(url);
  if (!audio.ok) throw new ApiError(`Euphona 결과 다운로드 실패 (HTTP ${audio.status})`);
  return { blob: await audio.blob(), engine: 'euphona', logs: ['Euphona 마스터링 완료'] };
}

/**
 * RoEx Tonn: the API consumes a publicly reachable track URL. Without one we cannot
 * upload local audio from the browser, so the caller must provide `trackUrl`.
 */
export async function runRoexMaster(
  trackUrl: string,
  settings: ApiSettings,
  opts: { onProgress?: (msg: string) => void; timeoutMs?: number } = {},
): Promise<ExternalResult> {
  const log = (m: string) => opts.onProgress?.(m);
  const base = settings.roexBase.replace(/\/$/, '');
  const key = settings.roexKey.trim();
  if (!key) throw new ApiError('RoEx Tonn API 키가 비어 있습니다.');
  if (!trackUrl) throw new ApiError('RoEx Tonn은 공개 오디오 URL이 필요합니다. 설정에서 곡 URL을 입력해 주세요.');
  const headers = { 'Content-Type': 'application/json', 'X-API-Key': key };
  const timeout = opts.timeoutMs ?? 180_000;
  const started = Date.now();

  log('Tonn: 마스터링 프리뷰 요청');
  const preview = await jsonOrThrow(
    await fetch(`${base}/masteringpreview`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        masteringData: {
          trackData: [{ trackURL: trackUrl }],
          musicalStyle: settings.roexStyle || 'K_POP',
          desiredLoudness: 'MEDIUM',
          forcedLoudness: true,
          forcedLoudnessInLUFS: -14,
          sampleRate: '44100',
        },
      }),
    }),
    'Tonn 마스터링 요청',
  );
  const taskId = preview?.masteringData?.masteringTaskId ?? preview?.masteringTaskId;
  if (!taskId) throw new ApiError('Tonn 응답에 masteringTaskId가 없습니다.');

  log('Tonn: 결과 대기');
  for (;;) {
    if (Date.now() - started > timeout) throw new ApiError('Tonn 처리 시간 초과');
    await sleep(3000);
    const res = await fetch(`${base}/retrievefinalmaster`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ masteringData: { masteringTaskId: taskId } }),
    });
    if (res.status === 202) {
      log('Tonn: 아직 처리 중');
      continue;
    }
    const body = await jsonOrThrow(res, 'Tonn 최종 마스터 조회');
    const url = body?.masteringData?.downloadURL ?? body?.downloadURL ?? body?.url;
    if (url) {
      const audio = await fetch(url);
      if (!audio.ok) throw new ApiError(`Tonn 결과 다운로드 실패 (HTTP ${audio.status})`);
      return { blob: await audio.blob(), engine: 'roex', logs: ['Tonn 마스터링 완료'] };
    }
  }
}

/** Lightweight credential check (no audio processing, no charge). */
export async function testConnection(settings: ApiSettings): Promise<{ ok: boolean; message: string }> {
  try {
    if (settings.mode === 'euphona') {
      if (!settings.euphonaKey.trim()) return { ok: false, message: '키를 먼저 입력해 주세요.' };
      const res = await fetch(`${settings.euphonaBase.replace(/\/$/, '')}/jobs?limit=1`, {
        headers: { Authorization: `Bearer ${settings.euphonaKey.trim()}` },
      });
      if (res.status === 401) return { ok: false, message: '키가 거부되었습니다 (401).' };
      if (!res.ok) return { ok: false, message: `응답 HTTP ${res.status}` };
      return { ok: true, message: 'Euphona 키가 확인되었습니다.' };
    }
    if (settings.mode === 'roex') {
      if (!settings.roexKey.trim()) return { ok: false, message: '키를 먼저 입력해 주세요.' };
      const res = await fetch(`${settings.roexBase.replace(/\/$/, '')}/account`, {
        headers: { 'X-API-Key': settings.roexKey.trim() },
      });
      if (res.status === 401 || res.status === 403) return { ok: false, message: `키가 거부되었습니다 (${res.status}).` };
      if (!res.ok) return { ok: false, message: `응답 HTTP ${res.status}` };
      return { ok: true, message: 'Tonn 키가 확인되었습니다.' };
    }
    return { ok: true, message: '내장 엔진은 항상 사용할 수 있습니다.' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: `연결 실패: ${msg} · 브라우저 CORS 또는 네트워크를 확인하거나 서버 프록시로 호출하세요.`,
    };
  }
}
