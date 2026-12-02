/**
 * Karaoke MR search backends.
 *
 * The app is a static site, so every search happens directly in the browser against free,
 * key-less, CORS-enabled APIs:
 *
 *  - YouTube karaoke videos through public Piped API mirrors (JSON search, `Access-Control-Allow-Origin: *`).
 *    The result is only ever *played* through the official YouTube IFrame embed. Nothing extracts or
 *    downloads YouTube audio — that would break YouTube's terms and is impossible in a browser anyway.
 *  - CC-licensed instrumental audio through the Openverse audio API (no key, CORS enabled). These are
 *    the results whose audio file can actually be decoded into an MR track.
 *
 * No API key is required anywhere, and nothing is proxied through a server of our own.
 */
import type { MrResult } from '../types';

const PIPED_APIS = [
  'https://api.piped.private.coffee',
  'https://pipedapi.ducks.party',
  'https://api.piped.projectsegfau.lt',
  'https://pipedapi.adminforge.de',
  'https://pipedapi.kavin.rocks',
];

const LAST_API_KEY = 'studio4.mr.api.v1';
const TIMEOUT_MS = 9000;

interface PipedItem {
  url?: string;
  title?: string;
  uploaderName?: string;
  duration?: number;
  thumbnail?: string;
  type?: string;
  views?: number;
}

/** Remembers the mirror that answered last so the next search starts with the fast one. */
function apiOrder(): string[] {
  let first: string | null = null;
  try {
    first = localStorage.getItem(LAST_API_KEY);
  } catch {
    first = null;
  }
  const rest = PIPED_APIS.filter((api) => api !== first);
  return first && PIPED_APIS.includes(first) ? [first, ...rest] : [...PIPED_APIS];
}

function rememberApi(api: string) {
  try {
    localStorage.setItem(LAST_API_KEY, api);
  } catch {
    /* private mode — the default order just keeps being used */
  }
}

export function parseYoutubeId(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(text)) return text;
  const patterns = [
    /(?:youtube\.com|youtube-nocookie\.com)\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)([a-zA-Z0-9_-]{11})/,
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
    /music\.youtube\.com\/(?:watch\?(?:.*&)?v=)([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) return m[1];
  }
  return null;
}

export function youtubeResultFromId(videoId: string, title?: string): MrResult {
  return {
    id: `yt:${videoId}`,
    source: 'youtube',
    title: title ?? `붙여넣은 MR · ${videoId.slice(0, 6)}`,
    channel: 'YouTube',
    duration: 0,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
    videoId,
    pageUrl: `https://youtu.be/${videoId}`,
  };
}

export function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return '길이 미확인';
  const s = Math.round(seconds);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function getJson(url: string, timeout = TIMEOUT_MS): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('JSON이 아닌 응답');
    }
  } finally {
    clearTimeout(timer);
  }
}

export interface MrSearchResponse {
  results: MrResult[];
  /** short label of the backend that answered, e.g. `YouTube · api.piped.private.coffee` */
  via: string;
}

/** Searches public YouTube karaoke videos (playback only, via the official embed). */
export async function searchKaraoke(query: string): Promise<MrSearchResponse> {
  const q = query.trim();
  const errors: string[] = [];
  const seen = new Set<string>();

  for (const api of apiOrder()) {
    const url = `${api}/search?q=${encodeURIComponent(q)}&filter=videos`;
    try {
      const data = (await getJson(url)) as { items?: PipedItem[] };
      const items = Array.isArray(data.items) ? data.items : null;
      if (!items) throw new Error('검색 응답 형식 오류');
      const results: MrResult[] = [];
      for (const item of items) {
        if (item.type && item.type !== 'stream') continue;
        const videoId = (item.url ?? '').match(/[?&]v=([a-zA-Z0-9_-]{11})/)?.[1];
        if (!videoId || seen.has(videoId)) continue;
        seen.add(videoId);
        results.push({
          id: `yt:${videoId}`,
          source: 'youtube',
          title: item.title || '(제목 없음)',
          channel: item.uploaderName || 'YouTube',
          duration: item.duration ?? 0,
          thumbnail: `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
          videoId,
          pageUrl: `https://youtu.be/${videoId}`,
        });
        if (results.length >= 24) break;
      }
      rememberApi(api);
      return { results, via: `YouTube · ${api.replace('https://', '')}` };
    } catch (err) {
      errors.push(`${api.replace('https://', '')} (${(err as Error).message})`);
      // next mirror
      await sleep(120);
    }
  }

  throw new Error(
    `노래방 검색 서버에 연결하지 못했습니다. 잠시 뒤 다시 시도하거나 아래에 유튜브 링크를 직접 붙여넣어 주세요. (${errors
      .slice(0, 2)
      .join(' / ')})`,
  );
}

interface OpenverseItem {
  id?: string;
  title?: string;
  creator?: string;
  duration?: number; // milliseconds
  url?: string;
  thumbnail?: string;
  foreign_landing_url?: string;
  provider?: string;
  license?: string;
  license_version?: string;
  filetype?: string;
}

/** Searches CC-licensed instrumental audio files that can be decoded into an MR track. */
export async function searchInstrumentals(query: string): Promise<MrSearchResponse> {
  const q = query.trim();
  const url =
    'https://api.openverse.org/v1/audio/?' +
    new URLSearchParams({ q, page_size: '20', license_type: 'all', category: 'music' }).toString();
  let data: { results?: OpenverseItem[] };
  try {
    data = (await getJson(url)) as { results?: OpenverseItem[] };
  } catch (err) {
    throw new Error(
      `무료 반주 파일 검색(Openverse)에 연결하지 못했습니다. (${(err as Error).message}) 잠시 뒤 다시 시도해 주세요.`,
    );
  }
  const items = Array.isArray(data.results) ? data.results : [];
  const results: MrResult[] = items
    .filter((item) => item.url && item.title)
    .map((item) => ({
      id: `ov:${item.id ?? item.url}`,
      source: 'file' as const,
      title: item.title as string,
      channel: item.creator || '익명',
      duration: item.duration ? item.duration / 1000 : 0,
      thumbnail: item.thumbnail || '',
      audioUrl: item.url,
      pageUrl: item.foreign_landing_url,
      provider: item.provider,
      license: item.license ? `${item.license.toUpperCase()} ${item.license_version ?? ''}`.trim() : undefined,
    }));
  return { results, via: 'Openverse · api.openverse.org' };
}

/** Fetches one instrumental file as a Blob (CORS-enabled hosts only), retrying once on a CDN hiccup. */
export async function fetchInstrumental(url: string): Promise<Blob> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(url, { mode: 'cors' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (!blob.size) throw new Error('빈 파일');
      if (blob.size > 45 * 1024 * 1024) throw new Error('파일이 너무 큽니다 (45MB 초과)');
      return blob;
    } catch (err) {
      lastError = err as Error;
      if (attempt === 0) await sleep(800);
    }
  }
  throw lastError ?? new Error('다운로드 실패');
}
