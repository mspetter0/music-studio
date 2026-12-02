import { useEffect, useRef, useState } from 'react';
import { actions, useStudio } from '../store';
import { formatDuration } from '../mr/search';
import { loadYouTubeApi, youtubeErrorMessage, type YTPlayer } from '../mr/youtubeApi';
import { SectionTitle } from './ui';
import type { MrKeyword, MrResult } from '../types';

const KEYWORDS: { value: MrKeyword; label: string; hint: string }[] = [
  { value: '노래방', label: '노래방', hint: '곡명 + 노래방' },
  { value: 'MR', label: 'MR', hint: '곡명 + MR' },
  { value: '반주', label: '반주', hint: '곡명 + 반주' },
  { value: 'TJ노래방', label: 'TJ', hint: 'TJ 노래방 영상만' },
  { value: '금영노래방', label: '금영', hint: '금영 노래방 영상만' },
  { value: '', label: '키워드 없이', hint: '입력한 제목 그대로' },
];

/**
 * Karaoke MR search: find a backing track by song title and use it right away.
 * - YouTube results play through the official IFrame embed and the vocal is recorded over them.
 * - Free instrumental results are downloaded (CORS-enabled CC audio) and decoded into an MR track.
 */
export function MrPanel() {
  const state = useStudio();
  const mr = state.mr;
  const [term, setTerm] = useState(mr.query);
  const playerRef = useRef<HTMLDivElement>(null);

  // a recent-search chip or a store-side search updates the box
  useEffect(() => {
    setTerm(mr.query);
  }, [mr.query]);

  useEffect(() => {
    if (mr.selected) playerRef.current?.scrollIntoView({ block: 'nearest' });
  }, [mr.selected?.id, mr.playerOpen]);

  const runSearch = (value?: string) => {
    const t = (value ?? term).trim();
    if (!t) return;
    setTerm(t);
    void actions.searchMr(t);
  };

  const recording = state.isRecording;

  return (
    <section className="panel mr-panel" data-test="mr-panel">
      <SectionTitle
        title="MR 검색"
        en="KARAOKE · MR"
        right={
          mr.recentSearches.length > 0 ? (
            <button className="mini-btn xs" onClick={() => actions.clearMrHistory()} type="button" title="최근 검색·사용 기록 지우기">
              기록 지우기
            </button>
          ) : undefined
        }
      />

      <div className="seg mr-tabs" role="tablist" aria-label="MR 검색 소스">
        <button
          type="button"
          role="tab"
          aria-selected={mr.tab === 'youtube'}
          className={mr.tab === 'youtube' ? 'on' : ''}
          data-test="mr-tab-youtube"
          onClick={() => actions.setMrTab('youtube')}
        >
          유튜브 노래방
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mr.tab === 'file'}
          className={mr.tab === 'file' ? 'on' : ''}
          data-test="mr-tab-file"
          onClick={() => actions.setMrTab('file')}
        >
          무료 반주 파일
        </button>
      </div>

      <div className="mr-search-row">
        <input
          className="mr-input"
          data-test="mr-search-input"
          value={term}
          placeholder={mr.tab === 'youtube' ? '곡 제목 (예: 아이유 좋은날)' : '영문 스타일·제목 (예: rock instrumental)'}
          onChange={(e) => setTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') runSearch();
          }}
          inputMode="search"
          aria-label="MR 검색어"
        />
        <button className="mini-btn solid" data-test="mr-search-btn" onClick={() => runSearch()} disabled={mr.status === 'loading'} type="button">
          {mr.status === 'loading' ? '검색 중' : '검색'}
        </button>
      </div>

      {mr.tab === 'youtube' && (
        <div className="mr-keywords" role="group" aria-label="검색 키워드">
          {KEYWORDS.map((k) => (
            <button
              key={k.label}
              type="button"
              title={k.hint}
              className={`mr-keyword ${mr.keyword === k.value ? 'on' : ''}`}
              data-test={`mr-keyword-${k.label}`}
              onClick={() => actions.setMrKeyword(k.value)}
            >
              {k.label}
            </button>
          ))}
        </div>
      )}

      <MrStatus />

      {mr.selected && (
        <div className="mr-player" ref={playerRef} data-test="mr-player-card">
          <div className="mr-player-head">
            <span className={`mr-badge ${mr.selected.source}`}>{mr.selected.source === 'youtube' ? 'YouTube' : mr.selected.provider ?? '파일'}</span>
            <span className="mr-player-title" title={mr.selected.title}>
              {mr.selected.title}
            </span>
            <button className="mini-btn xs" type="button" onClick={() => actions.stopMrPlayer()} data-test="mr-close">
              닫기
            </button>
          </div>

          {mr.selected.source === 'youtube' ? (
            mr.playerOpen ? (
              <MrYouTubePlayer
                key={`${mr.selected.videoId}:${mr.playToken}`}
                videoId={mr.selected.videoId as string}
                token={mr.playToken}
              />
            ) : (
              <button className="mr-poster" type="button" onClick={() => actions.replayMr()} data-test="mr-poster">
                <img src={mr.selected.thumbnail} alt="" />
                <span>▶ 반주 재생</span>
              </button>
            )
          ) : (
            <>
              <audio className="mr-audio" data-test="mr-audio" src={mr.selected.audioUrl} controls preload="none" />
              <div className="mr-file-meta">
                {mr.selected.channel}
                {mr.selected.license ? ` · ${mr.selected.license}` : ''}
                {mr.selected.pageUrl && (
                  <a href={mr.selected.pageUrl} target="_blank" rel="noreferrer">
                    원본
                  </a>
                )}
              </div>
            </>
          )}

          <div className="mr-actions">
            {mr.selected.source === 'youtube' ? (
              recording ? (
                <button className="mini-btn solid rec-live" type="button" data-test="mr-rec-stop" onClick={() => void actions.toggleRecord()}>
                  ■ 녹음 정지
                </button>
              ) : (
                <button className="mini-btn solid" type="button" data-test="mr-record" onClick={() => void actions.useMrForRecording()}>
                  🎙 이 반주에 맞춰 녹음
                </button>
              )
            ) : (
              <button
                className="mini-btn solid"
                type="button"
                data-test="mr-load-file"
                disabled={!!mr.fileBusyId}
                onClick={() => void actions.loadMrFile(mr.selected as MrResult)}
              >
                {mr.fileBusyId ? '불러오는 중…' : '＋ MR 트랙에 불러오기'}
              </button>
            )}
            {mr.selected.source === 'youtube' && (
              <>
                <button className="mini-btn" type="button" data-test="mr-replay" onClick={() => actions.replayMr()}>
                  ⟲ 처음부터
                </button>
                {mr.selected.pageUrl && (
                  <a className="mini-btn" href={mr.selected.pageUrl} target="_blank" rel="noreferrer">
                    유튜브
                  </a>
                )}
              </>
            )}
          </div>

          {mr.playerError && (
            <div className="mr-player-error" data-test="mr-player-error">
              <span>{mr.playerError}</span>
              {mr.selected.pageUrl && (
                <a className="mini-btn xs" href={mr.selected.pageUrl} target="_blank" rel="noreferrer">
                  유튜브에서 열기 ↗
                </a>
              )}
            </div>
          )}

          {mr.selected.source === 'youtube' && (
            <p className="hint-text">
              반주는 유튜브 공식 플레이어에서 재생되고, 마이크로 부른 목소리만 테이크로 녹음됩니다. 반주 소리는 믹스에 포함되지 않으니
              헤드폰으로 들으며 부르고, 완성하려면 아래 <b>무료 반주 파일</b>이나 직접 가진 MR 파일을 함께 쓰세요.
            </p>
          )}
        </div>
      )}

      {mr.status === 'done' && mr.results.length > 0 && (
        <div className="mr-results" data-test="mr-results">
          {[...mr.results]
            .sort((a, b) => Number(isBlocked(mr.blockedIds, a)) - Number(isBlocked(mr.blockedIds, b)))
            .map((r) => (
              <ResultRow key={r.id} result={r} selected={mr.selected?.id === r.id} />
            ))}
        </div>
      )}

      {(mr.recentPicks.length > 0 || mr.recentSearches.length > 0) && (
        <div className="mr-recents">
          {mr.recentSearches.length > 0 && (
            <div className="mr-recent-row">
              <span className="mr-recent-label">최근 검색</span>
              <div className="mr-recent-chips">
                {mr.recentSearches.map((s) => (
                  <button key={s} type="button" className="mr-chip" data-test="mr-recent" onClick={() => runSearch(s)}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {mr.recentPicks.length > 0 && (
            <div className="mr-recent-row">
              <span className="mr-recent-label">최근 사용한 MR</span>
              <div className="mr-recent-chips">
                {mr.recentPicks.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="mr-chip pick"
                    data-test="mr-recent-pick"
                    title={p.title}
                    onClick={() =>
                      actions.selectMr({
                        id: p.id,
                        source: p.source,
                        title: p.title,
                        channel: p.channel,
                        duration: 0,
                        thumbnail: p.videoId ? `https://i.ytimg.com/vi/${p.videoId}/mqdefault.jpg` : '',
                        videoId: p.videoId,
                        audioUrl: p.audioUrl,
                        pageUrl: p.videoId ? `https://youtu.be/${p.videoId}` : undefined,
                      })
                    }
                  >
                    {p.source === 'youtube' ? '▶ ' : '♪ '}
                    {p.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="mr-link-row">
        <input
          className="mr-input"
          data-test="mr-link-input"
          value={mr.linkInput}
          placeholder="유튜브 링크 직접 붙여넣기"
          onChange={(e) => actions.setMrLink(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') actions.openMrLink();
          }}
          aria-label="유튜브 링크"
        />
        <button className="mini-btn" type="button" data-test="mr-link-open" onClick={() => actions.openMrLink()}>
          열기
        </button>
      </div>
      <p className="hint-text">
        곡 제목만 넣으면 <b>MR</b> 반주 영상을 찾고, <b>노래방</b>·<b>TJ</b>·<b>금영</b>은 공식 노래방 영상을 찾습니다. TJ·금영 공식 채널은
        유튜브 밖 재생을 막아 둔 경우가 많아 ‘재생불가’로 표시됩니다. 반주는 유튜브 공식 플레이어로만 재생하며 오디오를 추출하지 않습니다.
      </p>
    </section>
  );
}

function MrStatus() {
  const { mr } = useStudio();
  if (mr.status === 'loading') {
    return (
      <div className="mr-status loading" data-test="mr-status">
        <span className="mr-spin" />
        {mr.tab === 'youtube' ? '노래방 MR을 찾는 중…' : '무료 반주 파일을 찾는 중…'}
      </div>
    );
  }
  if (mr.status === 'error') {
    return (
      <div className="mr-status error" data-test="mr-status">
        <b>검색에 실패했습니다.</b> {mr.error}
        <div className="mr-status-actions">
          <button className="mini-btn xs" type="button" onClick={() => void actions.searchMr()} data-test="mr-retry">
            다시 시도
          </button>
        </div>
      </div>
    );
  }
  if (mr.status === 'done') {
    return (
      <div className="mr-status done" data-test="mr-status">
        <b>{mr.results.length}건</b>
        {mr.via ? ` · ${mr.via}` : ''}
        {mr.results.length === 0 ? ' · 제목이나 키워드를 바꿔 보세요' : ''}
      </div>
    );
  }
  return (
    <p className="hint-text" data-test="mr-status">
      {mr.tab === 'youtube'
        ? '곡 제목으로 노래방 MR을 찾아 바로 재생하고, 그 반주에 맞춰 녹음할 수 있습니다.'
        : 'CC 라이선스 무료 반주 음원을 찾아 MR 트랙으로 바로 불러옵니다(분석·튠·믹싱 가능).'}
    </p>
  );
}

function isBlocked(blockedIds: string[], result: MrResult): boolean {
  return !!result.videoId && blockedIds.includes(result.videoId);
}

function ResultRow({ result, selected }: { result: MrResult; selected: boolean }) {
  const { mr } = useStudio();
  const busy = mr.fileBusyId === result.id;
  const blocked = isBlocked(mr.blockedIds, result);
  return (
    <div
      className={`mr-result ${selected ? 'sel' : ''}`}
      role="button"
      tabIndex={0}
      data-test="mr-result"
      onClick={() => actions.selectMr(result)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          actions.selectMr(result);
        }
      }}
    >
      {result.thumbnail ? <img className="mr-thumb" src={result.thumbnail} alt="" loading="lazy" /> : <span className="mr-thumb blank">♪</span>}
      <div className="mr-meta">
        <span className="mr-title" title={result.title}>
          {result.title}
        </span>
        <span className="mr-sub">
          {result.channel} · {formatDuration(result.duration)}
        </span>
      </div>
      <span className={`mr-badge ${result.source}`}>{result.source === 'youtube' ? 'YouTube' : (result.provider ?? '파일')}</span>
      {blocked && (
        <span className="mr-badge warn" title="이 브라우저에서 재생되지 않았던 영상입니다. 게시자가 유튜브 밖 재생을 막았을 수 있어요.">
          재생불가
        </span>
      )}
      {result.source === 'file' && (
        <button
          className="mini-btn xs"
          type="button"
          disabled={!!mr.fileBusyId}
          title="MR 트랙으로 바로 불러오기"
          data-test="mr-result-file"
          onClick={(e) => {
            e.stopPropagation();
            void actions.loadMrFile(result);
          }}
        >
          {busy ? '…' : '＋MR'}
        </button>
      )}
    </div>
  );
}

/**
 * The official YouTube embed, driven through the IFrame Player API so we can tell the user *why*
 * a backing cannot play (private video, owner blocked playback outside YouTube …).
 * If the API script itself cannot load, it falls back to a plain embed so playback still works.
 */
function MrYouTubePlayer({ videoId, token }: { videoId: string; token: number }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'api' | 'plain'>('api');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let player: YTPlayer | null = null;
    const fallback = window.setTimeout(() => {
      if (!cancelled && !player) setMode('plain');
    }, 9000);

    loadYouTubeApi()
      .then((YT) => {
        if (cancelled || !hostRef.current) return;
        window.clearTimeout(fallback);
        player = new YT.Player(hostRef.current, {
          videoId,
          host: 'https://www.youtube-nocookie.com',
          playerVars: { autoplay: 1, rel: 0, modestbranding: 1, playsinline: 1 },
          events: {
            onReady: (e: { target: YTPlayer }) => {
              if (cancelled) return;
              setReady(true);
              try {
                e.target.getIframe().setAttribute('data-test', 'mr-player');
                e.target.playVideo();
              } catch {
                /* the player still shows its own controls */
              }
            },
            onError: (e: { data: number }) => {
              const info = youtubeErrorMessage(e.data);
              actions.setMrPlayerError(info.text, info.blocked ? videoId : undefined);
            },
          },
        });
        if (cancelled) {
          try {
            player.destroy();
          } catch {
            /* ignore */
          }
        }
      })
      .catch(() => {
        if (!cancelled) setMode('plain');
      });

    return () => {
      cancelled = true;
      window.clearTimeout(fallback);
      try {
        player?.destroy();
      } catch {
        /* ignore */
      }
    };
  }, [videoId, token]);

  if (mode === 'plain') {
    return (
      <div className="mr-frame" data-test="mr-player-wrap">
        <iframe
          data-test="mr-player"
          src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0&modestbranding=1&playsinline=1`}
          title="MR 반주"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowFullScreen
          loading="eager"
        />
      </div>
    );
  }

  return (
    <div className="mr-frame" data-test="mr-player-wrap">
      <div className="mr-yt-host" ref={hostRef} />
      {!ready && <span className="mr-yt-loading">플레이어 불러오는 중…</span>}
    </div>
  );
}
