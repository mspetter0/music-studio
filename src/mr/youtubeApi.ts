/**
 * Loader for the official YouTube IFrame Player API.
 *
 * The API is only used to *know what happened* — whether the backing started and, when a video
 * refuses to play outside YouTube, which error the player reported. Playback itself is the
 * official embed; nothing is extracted.
 */
interface YTPlayer {
  playVideo: () => void;
  pauseVideo: () => void;
  destroy: () => void;
  getIframe: () => HTMLIFrameElement;
  getPlayerState: () => number;
}

interface YTNamespace {
  Player: new (el: HTMLElement, options: Record<string, unknown>) => YTPlayer;
  PlayerState: { PLAYING: number; PAUSED: number; ENDED: number; BUFFERING: number; CUED: number };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export type { YTPlayer, YTNamespace };

let pending: Promise<YTNamespace> | null = null;

export function loadYouTubeApi(): Promise<YTNamespace> {
  if (typeof window === 'undefined') return Promise.reject(new Error('no window'));
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (pending) return pending;

  pending = new Promise<YTNamespace>((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previous?.();
      if (window.YT?.Player) resolve(window.YT);
      else reject(new Error('YouTube API를 초기화하지 못했습니다'));
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      pending = null;
      reject(new Error('YouTube 플레이어 스크립트를 불러오지 못했습니다'));
    };
    document.head.appendChild(script);
  });
  return pending;
}

/** Korean explanation for the IFrame API error codes. */
export function youtubeErrorMessage(code: number): { text: string; blocked: boolean } {
  switch (code) {
    case 101:
      return {
        text: '이 영상은 게시자가 유튜브 밖(다른 사이트)에서의 재생을 막아 두었습니다. ‘유튜브에서 열기’로 보거나, 다른 결과를 골라 주세요.',
        blocked: true,
      };
    case 150:
      return {
        text: '이 영상을 여기서 재생할 수 없습니다. 게시자가 유튜브 밖 재생을 막아 두었거나, 이 브라우저가 영상 형식을 지원하지 않는 경우입니다. ‘유튜브에서 열기’로 확인해 주세요.',
        blocked: true,
      };
    case 100:
      return { text: '이 영상은 비공개이거나 삭제되어 재생할 수 없습니다. 다른 결과를 골라 주세요.', blocked: false };
    case 2:
      return { text: '영상 주소가 올바르지 않습니다. 유튜브 링크를 다시 확인해 주세요.', blocked: false };
    default:
      return { text: `이 영상을 재생할 수 없습니다 (오류 코드 ${code}). 다른 결과를 골라 주세요.`, blocked: false };
  }
}
