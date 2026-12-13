import React, { useEffect, useRef, useState } from "react";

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
  fmtSize,
  loadTrack,
  downloadLocal,
  redownloadTrack,
  enrichTrack,
  removeTrack,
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
            aria-label="YouTube URL"
            placeholder="Paste a YouTube URL…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && download()}
          />
          <button className="primary" onClick={download} disabled={!!busy}>Download</button>
        </div>
        <div className="library-controls">
          <input
            aria-label="Search library by title or artist"
            placeholder="Search by title or artist…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <label className="sort">
            Sort
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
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
                  onClick={() => loadTrack(t, activeDeck)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      loadTrack(t, activeDeck);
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
                <button onClick={() => loadTrack(t, 0)} disabled={!t.size} aria-label={`Load ${t.title || t.id} to deck A`} title={!t.size ? "Audio file missing" : "Load to deck A"}>TO A</button>
                <button onClick={() => loadTrack(t, 1)} disabled={!t.size} aria-label={`Load ${t.title || t.id} to deck B`} title={!t.size ? "Audio file missing" : "Load to deck B"}>TO B</button>
                {!t.size ? (
                  t.source_url ? (
                    <button className="primary" onClick={() => redownloadTrack(t)} disabled={!!busy} aria-label={`Re-download ${t.title || t.id}`} title={`Re-download from ${t.source_url}`}>RE-DL</button>
                  ) : null
                ) : (
                  <button onClick={() => downloadLocal(t)} disabled={!ready} aria-label={`Download local file for ${t.title || t.id}`} title="Download the local audio file">DL</button>
                )}
                <button
                  onClick={() => enrichTrack(t.id)}
                  disabled={!!busy}
                  aria-label={`Look up ${t.title || t.id} on MusicBrainz`}
                  title="Look up canonical metadata on MusicBrainz"
                >MB</button>
                <button
                  className="danger"
                  onClick={() => confirmDelete(t.id, t.title || t.id)}
                  aria-label={confirmId === t.id
                    ? `Confirm delete ${t.title || t.id}`
                    : `Delete ${t.title || t.id}`}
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
