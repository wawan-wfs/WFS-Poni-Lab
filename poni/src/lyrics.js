(() => {
  'use strict';

  const toggle = document.querySelector('#home-lyrics-toggle');
  const home = document.querySelector('#home-lyrics');
  const status = home.querySelector('small');
  const list = home.querySelector('div');
  const inline = document.querySelector('#closed-lyric');
  const art = inline.querySelector('img');
  const strip = document.querySelector('#closed-song');
  const cache = new Map();
  let activeEntry;
  let rendered;
  let activeIndex = -1;

  toggle.addEventListener('click', async () => {
    if (home.hidden && activeEntry?.error) cache.delete(activeEntry.key);
    toggle.disabled = true;
    try { await window.poniLyrics.onToggle(); }
    finally { toggle.disabled = false; }
  });

  function lookup(media) {
    const durationMs = media.duration_ms || null;
    const track = {title:media.title, artist:media.artist, album:media.album || null, durationMs};
    const key = JSON.stringify(track);
    let entry = cache.get(key);
    if (entry) return entry;
    entry = {key, pending:true};
    cache.set(key, entry);
    if (cache.size > 16) cache.delete(cache.keys().next().value);
    window.__TAURI__.core.invoke('lookup_lyrics', {track}).then(value => {
      entry.result = value;
    }).catch(error => {
      entry.error = String(error);
    }).finally(() => {
      entry.pending = false;
      window.poniLyrics.onChange();
    });
    return entry;
  }

  function indexAt(lines, position) {
    let lower = 0;
    let upper = lines.length;
    while (lower < upper) {
      const middle = Math.floor((lower + upper) / 2);
      if (lines[middle][0] <= position) lower = middle + 1;
      else upper = middle;
    }
    return lower - 1;
  }

  function text(node, value) {
    if (node.textContent !== value) node.textContent = value;
    node.hidden = !value;
  }

  function scrollToLine(index) {
    const row = list.children[index];
    if (!row) return;
    list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
  }

  function renderHome(entry, index, position, duration, playing) {
    if (!entry) {
      status.textContent = 'Play a track with a title and artist to see lyrics.';
      list.replaceChildren();
      rendered = null;
      return;
    }
    if (entry.pending) status.textContent = 'Looking up lyrics…';
    else if (entry.error) status.textContent = entry.error;
    else if (!entry.result) status.textContent = 'Lyrics are unavailable for this track.';
    else if (entry.result.instrumental) status.textContent = 'Instrumental';
    else if (entry.result.lines.length) status.textContent = 'Synced lyrics';
    else status.textContent = entry.result.plain ? 'Not timed' : 'Lyrics are unavailable for this track.';
    if (rendered !== entry.result) {
      rendered = entry.result;
      activeIndex = -1;
      list.replaceChildren();
      const lyrics = entry.result;
      if (lyrics?.lines.length) {
        for (const [, line] of lyrics.lines) {
          const row = document.createElement('p');
          row.textContent = line;
          list.append(row);
        }
      } else if (lyrics?.plain) {
        list.textContent = lyrics.plain;
      }
    }
    if (index !== activeIndex) {
      list.children[activeIndex]?.removeAttribute('aria-current');
      activeIndex = index;
      list.children[index]?.setAttribute('aria-current', 'true');
      scrollToLine(index);
    }
    if (rendered?.plain && !rendered.lines.length && duration > 0 && playing) {
      list.scrollTop = Math.min(1, position / duration) * (list.scrollHeight - list.clientHeight);
    }
  }

  window.poniLyrics = {
    onChange() {},
    update(preferences, media, position, clock, available, homeVisible, artwork) {
      const size = preferences.lyrics_size;
      for (const node of [inline, strip.lastElementChild]) {
        node.dataset.size = size;
        node.classList.toggle('bold', preferences.lyrics_bold);
      }
      toggle.hidden = !preferences.media_enabled;
      home.hidden = toggle.hidden || !preferences.lyrics_enabled || !preferences.home_lyrics;
      toggle.setAttribute('aria-expanded', String(!home.hidden));
      toggle.title = home.hidden ? 'Lyrics' : 'Back to the calendar';
      toggle.setAttribute('aria-label', toggle.title);
      const mode = preferences.closed_song;
      const playing = preferences.media_enabled && media?.playing;
      const showClosedLyrics = available && playing && (mode === 'lyric' || mode === 'both');
      const showHome = homeVisible && !home.hidden;
      const needLyrics = preferences.lyrics_enabled && (showHome || showClosedLyrics);
      const entry = needLyrics && media?.title && media.artist ? lookup(media) : null;
      if (entry) activeEntry = entry;
      const lines = entry?.result?.lines || [];
      const index = position == null ? -1 : indexAt(lines, position);
      if (showHome) renderHome(entry, index, position, media?.duration_ms, playing);

      const line = showClosedLyrics && position != null ? (lines[index]?.[1] || '') : '';
      const inlineLine = preferences.lyrics_layout === 'inline' ? line : '';
      const secondary = inlineLine && (preferences.lyrics_second === 'time' ? clock :
        preferences.lyrics_second === 'next' ? lines[index + 1]?.[1] : '');
      const title = available && playing && (mode === 'song' || mode === 'both')
        ? [media.title, media.artist].filter(Boolean).join(' — ') : '';
      text(inline.firstElementChild, inlineLine);
      text(inline.querySelector('small'), secondary || '');
      inline.hidden = !inlineLine;
      art.hidden = !inlineLine || !artwork || !preferences.lyrics_art_bg;
      if (art.hidden) art.removeAttribute('src');
      else {
        if (art.src !== artwork) art.src = artwork;
        art.style.opacity = String(preferences.lyrics_art_bg / 100 * 0.55);
      }
      text(strip.firstElementChild, title);
      text(strip.lastElementChild, inlineLine ? '' : line);
      const wasHidden = strip.hidden;
      strip.hidden = strip.firstElementChild.hidden && strip.lastElementChild.hidden;
      return wasHidden !== strip.hidden;
    },
  };
})();
