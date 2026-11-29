(() => {
  'use strict';

  const toggle = document.querySelector('#home-lyrics-toggle');
  const home = document.querySelector('#home-lyrics');
  const status = home.querySelector('small');
  const list = home.querySelector('div');
  const inline = document.querySelector('#closed-lyric');
  const inlineLineBox = inline.firstElementChild;
  const inlineSecondBox = inline.querySelector('small');
  const art = inline.querySelector('img');
  const strip = document.querySelector('#closed-song');
  const stripTitle = strip.firstElementChild;
  const stripLine = strip.querySelector('.closed-lyrics');
  const stripExtra = strip.querySelector('#closed-lyric-extra');
  const surface = document.querySelector('#surface');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const measure = document.createElement('canvas').getContext('2d');
  const cache = new Map();
  const marquees = new WeakMap();
  const noLines = [];
  let activeEntry;
  let rendered;
  let adapted;
  let activeIndex = -1;
  let measured;
  let followed = 0;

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

  function lyricView(source, preferences) {
    if (!source) return null;
    const replace = preferences.lyrics_script === 'romanized';
    const accompany = !replace && preferences.lyrics_extra === 'romanized';
    if (adapted?.source === source && adapted.replace === replace && adapted.accompany === accompany) return adapted;
    const romanized = source.romanized || noLines;
    const lines = (replace || accompany) && romanized.length
      ? source.lines.map(([at, line], index) => [
        at, replace ? romanized[index] || line : line, accompany ? romanized[index] : null,
      ])
      : source.lines;
    const plain = replace ? source.plain_romanized || source.plain : source.plain;
    adapted = {source, replace, accompany, lines, plain, hasExtra:accompany && romanized.some(Boolean),
      plainExtra:accompany && plain && source.plain_romanized};
    return adapted;
  }

  function text(node, value) {
    const content = node.firstElementChild || node;
    if (content.textContent !== value) content.textContent = value;
    node.hidden = !value;
  }

  function font(node) {
    const style = getComputedStyle(node);
    return `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  }

  function widthOf(value, style) {
    measure.font = style;
    return measure.measureText(value).width;
  }

  function widthFor(view, index, position, preferences) {
    const {lines, hasExtra} = view;
    const inside = preferences.lyrics_layout === 'inline';
    const mainFont = font(inside ? inlineLineBox : stripLine);
    const second = hasExtra ? 'romanized' : inside ? preferences.lyrics_second : 'none';
    const subFont = second !== 'none' ? font(inside ? inlineSecondBox : stripExtra) : '';
    const key = JSON.stringify([inside, mainFont, subFont, second, preferences.lyrics_width, preferences.lyrics_long_lines]);
    if (measured?.lines !== lines || measured.key !== key) {
      const clockWidth = second === 'time' ? widthOf('00:00 PM', subFont) : 0;
      let widest = 0;
      const widths = lines.map(([, line, extra], index) => {
        let subWidth = clockWidth;
        if (extra) subWidth = widthOf(extra, subFont);
        else if (second === 'next') subWidth = widthOf(lines[index + 1]?.[1] || '', subFont);
        const width = Math.max(widthOf(line, mainFont), subWidth);
        widest = Math.max(widest, width);
        return width;
      });
      measured = {lines, key, widths, widest};
      followed = 0;
    }
    let width = measured.widest;
    if (preferences.lyrics_width === 'line') {
      const current = measured.widths[index] || 0;
      const next = lines[index + 1]?.[0] - position <= 600 ? measured.widths[index + 1] : 0;
      const desired = Math.max(current, next || 0);
      if (desired > followed || followed - desired > 24) followed = desired;
      width = followed;
    }
    const base = preferences.panel.width;
    if (inside && preferences.lyrics_long_lines === 'scroll') width = Math.min(width, base + 120);
    return Math.min(base + (inside ? 340 : 300), width + (inside ? 20 : 48));
  }

  function scrollOverflow(node, enabled, lineKey, remaining = Infinity) {
    const content = node.firstElementChild;
    const distance = enabled && !node.hidden ? Math.ceil(widthOf(content.textContent, font(node)) - node.clientWidth) : 0;
    const canScroll = distance > 1 && node.clientWidth > 0;
    const direction = canScroll && getComputedStyle(node).direction === 'rtl' ? 1 : -1;
    const key = canScroll ? JSON.stringify([lineKey, content.textContent, distance, direction]) : '';
    const previous = marquees.get(node);
    if ((previous?.key || '') === key) return;
    previous?.animation.cancel();
    node.classList.toggle('lyric-scrolling', canScroll);
    if (!canScroll) {
      marquees.delete(node);
      return;
    }
    const duration = Math.max(distance / 80, Math.min(distance / 30, remaining - 1.6)) * 1000;
    const animation = content.animate([{transform:'translateX(0)'}, {transform:`translateX(${direction * distance}px)`}],
      {duration, delay:1000, fill:'both'});
    marquees.set(node, {key, animation});
  }

  function scrollToLine(index) {
    const row = list.children[index];
    if (!row) return;
    list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
  }

  function appendRow(line, extra) {
    const row = document.createElement('p');
    row.textContent = line;
    if (extra && extra !== line) {
      const label = document.createElement('small');
      label.className = 'lyric-alternate';
      label.dir = 'auto';
      label.textContent = extra;
      row.append(label);
    }
    list.append(row);
  }

  function renderHome(entry, view, index, position, duration, playing) {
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
    if (rendered !== view) {
      rendered = view;
      activeIndex = -1;
      list.replaceChildren();
      if (view?.lines.length) {
        for (const [, line, extra] of view.lines) appendRow(line, extra);
      } else if (view?.plainExtra) {
        const extras = view.plainExtra.split('\n');
        view.plain.split('\n').forEach((line, i) => appendRow(line, extras[i]));
      } else if (view?.plain) {
        list.textContent = view.plain;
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
      for (const node of [inline, stripLine]) {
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
      const view = lyricView(entry?.result, preferences);
      const lines = view?.lines || noLines;
      const index = position == null ? -1 : indexAt(lines, position);
      if (showHome) renderHome(entry, view, index, position, media?.duration_ms, playing);

      const line = showClosedLyrics && position != null ? (lines[index]?.[1] || '') : '';
      const extra = line && lines[index]?.[2];
      const inlineLine = preferences.lyrics_layout === 'inline' ? line : '';
      let secondary = '';
      if (inlineLine) {
        if (view.hasExtra) secondary = extra;
        else if (preferences.lyrics_second === 'time') secondary = clock;
        else if (preferences.lyrics_second === 'next') secondary = lines[index + 1]?.[1];
      }
      const title = available && playing && (mode === 'song' || mode === 'both')
        ? [media.title, media.artist].filter(Boolean).join(' — ') : '';
      text(inlineLineBox, inlineLine);
      text(inlineSecondBox, secondary || '');
      inline.hidden = !inlineLine;
      art.hidden = !inlineLine || !artwork || !preferences.lyrics_art_bg;
      if (art.hidden) art.removeAttribute('src');
      else {
        if (art.src !== artwork) art.src = artwork;
        art.style.opacity = String(preferences.lyrics_art_bg / 100 * 0.55);
      }
      text(stripTitle, title);
      text(stripLine, inlineLine ? '' : line);
      text(stripExtra, !inlineLine && extra ? extra : '');
      const wasHidden = strip.hidden;
      const wasTall = strip.classList.contains('with-romanization');
      const tall = !stripTitle.hidden && !stripLine.hidden && !stripExtra.hidden;
      strip.classList.toggle('with-romanization', tall);
      strip.hidden = stripTitle.hidden && stripLine.hidden;
      let width = title ? Math.min(preferences.panel.width + 300, widthOf(title, font(stripTitle)) + 48) : 0;
      if (line || (showClosedLyrics && lines.length && position != null && preferences.lyrics_width === 'line')) {
        width = Math.max(width, widthFor(view, index, position, preferences));
      } else {
        followed = 0;
      }

      const motion = !reducedMotion.matches && !surface.classList.contains('power-saving');
      const scrollInline = motion && !inline.hidden && preferences.lyrics_long_lines === 'scroll';
      const end = lines[index + 1]?.[0] ?? media?.duration_ms ?? position;
      const remaining = (end - position + 300) / 1000;
      const lineKey = `${entry?.key}/${index}`;
      scrollOverflow(inlineLineBox, scrollInline, lineKey, remaining);
      scrollOverflow(inlineSecondBox, scrollInline, lineKey, remaining);
      scrollOverflow(stripTitle, motion && !strip.hidden, media?.track_id);
      return {width: Math.min(560, Math.ceil(width)), stripChanged: wasHidden !== strip.hidden || wasTall !== tall};
    },
  };
})();
