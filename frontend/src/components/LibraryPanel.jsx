import React, { useEffect, useRef, useState } from "react";

const fmtDuration = (sec) => {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return null;
  const s = Math.floor(n);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function LibraryPanel({
  tracks,
  visibleTracks,
  loadedIds,
  activeDeck,
  urlInputRef,
  search,
  setSearch,
  sortBy,
  setSortBy,
  url,
  setUrl,
  download,
  busy,
  ready,
  enrichingId,
  fmtSize,
  mixMode = false,
  playTrackNow = null,
  loadTrack,
  downloadLocal,
  redownloadTrack,
  enrichTrack,
  removeTrack,
  searchResults = [],
  searching = false,
  onDownloadUrl = null,
  onClearSearchResults = null,
}) {
  const [confirmId, setConfirmId] = useState(null);
  const confirmTimer = useRef(null);
  useEffect(() => () => clearTimeout(confirmTimer.current), []);

  const confirmDelete = (id, title) => {
    clearTimeout(confirmTimer.current);
    if (confirmId === id) {
      setConfirmId(null);
      removeTrack(id);
      return;
    }
    setConfirmId(id);
    confirmTimer.current = setTimeout(() => setConfirmId(null), 4000);
  };

  return (
    <>
      <section className="library">
        <div className="urlbar">
          <input
            ref={urlInputRef}
            id="yt-url"
            name="yt-url"
            aria-label="YouTube URL or song search"
            placeholder="Paste a YouTube URL or search song / artist…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && download()}
          />
          <button className="primary" onClick={download} disabled={!!busy || searching}>
            {searching ? "Searching…" : url.trim().startsWith("http") || !url.trim() ? "Download" : "Search"}
          </button>
        </div>
        {searchResults.length > 0 && (
          <div className="yt-search-results" role="region" aria-label="YouTube search results">
            <div className="yt-search-head">
              <span className="mix-eyebrow">YOUTUBE SEARCH · {searchResults.length} RESULTS</span>
              {onClearSearchResults && (
                <button
                  type="button"
                  className="yt-search-clear danger"
                  onClick={onClearSearchResults}
                >
                  CLEAR
                </button>
              )}
            </div>
            <ul className="yt-search-list">
              {searchResults.map((r, idx) => {
                const dur = fmtDuration(r.duration);
                return (
                  <li className="yt-search-item" key={r.id || r.url || idx}>
                    <div className="yt-search-info">
                      <span className="yt-search-title" title={r.title}>{r.title}</span>
                      <span className="yt-search-meta">
                        {r.uploader || "YouTube"}
                        {dur ? ` · ${dur}` : ""}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="primary yt-search-dl"
                      disabled={!!busy}
                      aria-label={`Download ${r.title}`}
                      onClick={() => onDownloadUrl?.(r.url)}
                    >
                      DOWNLOAD
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <div className="library-controls">
          <input
            id="library-search"
            name="library-search"
            aria-label="Search library by title or artist"
            placeholder="Search by title or artist…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <label className="sort">
            Sort
            <select id="library-sort" name="library-sort" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
              <option value="title">Title</option>
              <option value="bpm">BPM</option>
              <option value="key">Key</option>
              <option value="recent">Recent</option>
            </select>
          </label>
          <span className="hint">{visibleTracks.length} / {tracks.length}</span>
        </div>
        <ul>
          {visibleTracks.map((t) => (
            <li key={t.id} className={loadedIds.has(t.id) ? "loaded" : ""}>
              <div className="track-main">
                <span
                  className="track-title"
                  role="button"
                  tabIndex={0}
                  title={t.title || t.id}
                  onClick={() => (mixMode && playTrackNow ? playTrackNow(t) : loadTrack(t, activeDeck))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      if (mixMode && playTrackNow) playTrackNow(t);
                      else loadTrack(t, activeDeck);
                    }
                  }}
                >{t.title || t.id}</span>
                {(t.artist || t.uploader) && (
                  <span className="track-sub">{t.artist || t.uploader}{t.album ? ` · ${t.album}` : ""}</span>
                )}
                {t.file ? <span className="track-file">{t.file}</span> : null}
              </div>
              <div className="track-tags">
                {loadedIds.has(t.id) && <span className="badge deck">loaded</span>}
                {!t.size && <span className="badge missing" title="Audio file missing from disk">no audio</span>}
                {t.bpm ? <span className="badge bpm">{Math.round(t.bpm)} BPM</span> : null}
                {t.camelot
                  ? <span className="badge key">{t.camelot}</span>
                  : t.key ? <span className="badge key">{t.key}</span> : null}
                {t.size ? <span className="badge" title={t.file ? `Local file: ${t.file}` : "Local file"}>{fmtSize(t.size)}</span> : null}
              </div>
              <div className="track-actions">
                {mixMode && playTrackNow ? (
                  <button
                    className="primary"
                    onClick={() => playTrackNow(t)}
                    disabled={!t.size}
                    aria-label={`Play ${t.title || t.id}`}
                    title={!t.size ? "Audio file missing" : "Play now in Mix Mode"}
                  >PLAY</button>
                ) : (
                  <>
                    <button onClick={() => loadTrack(t, 0)} disabled={!t.size} aria-label={`Load ${t.title || t.id} to deck A`} title={!t.size ? "Audio file missing" : "Load to deck A"}>TO A</button>
                    <button onClick={() => loadTrack(t, 1)} disabled={!t.size} aria-label={`Load ${t.title || t.id} to deck B`} title={!t.size ? "Audio file missing" : "Load to deck B"}>TO B</button>
                  </>
                )}
                {!t.size ? (
                  t.source_url ? (
                    <button className="primary" onClick={() => redownloadTrack(t)} disabled={!!busy} aria-label={`RE-DL: Re-download ${t.title || t.id}`} title={`Re-download from ${t.source_url}`}>RE-DL</button>
                  ) : null
                ) : (
                  <button onClick={() => downloadLocal(t)} disabled={!ready} aria-label={`DL: Download local file for ${t.title || t.id}`} title="Download the local audio file">DL</button>
                )}
                <button
                  onClick={() => enrichTrack(t.id)}
                  disabled={enrichingId === t.id}
                  aria-label={`MB: Look up ${t.title || t.id} on MusicBrainz`}
                  title="Look up canonical metadata on MusicBrainz"
                >{enrichingId === t.id ? "…" : "MB"}</button>
                <button
                  className="danger"
                  onClick={() => confirmDelete(t.id, t.title || t.id)}
                  aria-label={confirmId === t.id
                    ? `SURE?: Confirm delete ${t.title || t.id}`
                    : `DEL: Delete ${t.title || t.id}`}
                  title={confirmId === t.id ? "Click again to delete" : "Delete track"}
                >{confirmId === t.id ? "SURE?" : "DEL"}</button>
              </div>
            </li>
          ))}
          {!visibleTracks.length && (
            <li className="empty">
              {tracks.length ? (
                <span className="hint">No tracks match your search.</span>
              ) : (
                <div className="start-steps">
                  <span><b>1</b> Paste a YouTube link above</span>
                  <span><b>2</b> Download and analyze</span>
                  <span><b>3</b> Send it to deck A or B</span>
                </div>
              )}
            </li>
          )}
        </ul>
      </section>
    </>
  );
}

// Memoized: App passes stable handlers, so the list skips crossfader and
// AutoMix updates.
export default React.memo(LibraryPanel);
