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
  let modelState;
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

  function setModel(model) {
    model ||= '';
    if (modelState?.model === model) return;
    modelState = model ? {model} : {
      model:'',
      error:'Choose a local Ollama model in AI Chat to translate lyrics.',
    };
    window.poniLyrics.onChange();
  }

  void window.__TAURI__?.event?.listen?.('poni-chat-changed', ({payload}) => setModel(payload.model));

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

  function plainLines(text) {
    return text ? text.split(/\r?\n/) : noLines;
  }

  function translationFor(entry, preferences) {
    const source = entry?.result;
    const mode = preferences.lyrics_extra;
    if ((mode !== 'translated' && mode !== 'both') || !source || source.instrumental ||
        (!source.lines.length && !source.plain?.trim())) return null;
    if (!modelState) {
      const loading = modelState = {pending:true};
      window.__TAURI__.core.invoke('chat_state').then(({model}) => {
        if (modelState === loading) setModel(model);
      }).catch(() => {
        if (modelState === loading) {
          modelState = {error:'Could not read the Ollama model from AI Chat.'};
          window.poniLyrics.onChange();
        }
      });
    }
    if (!modelState.model) return modelState;

    const model = modelState.model;
    const language = preferences.lyrics_translate_to || 'English';
    const key = JSON.stringify([model, language]);
    const jobs = entry.translations ??= new Map();
    const saved = jobs.get(key);
    if (saved && (!saved.error || Date.now() < saved.retryAt)) return saved;
    const job = {pending:true};
    jobs.set(key, job);
    if (jobs.size > 8) jobs.delete(jobs.keys().next().value);
    const lines = source.lines.length ? source.lines.map(([, text]) => text) : plainLines(source.plain);
    window.__TAURI__.core.invoke('translate_lyrics', {model, language, lines}).then(value => {
      if (!Array.isArray(value) || value.length !== lines.length) throw new Error('Translation did not match the lyrics.');
      job.lines = value;
    }).catch(error => {
      job.error = String(error);
      job.retryAt = Date.now() + 60_000;
    }).finally(() => {
      job.pending = false;
      window.poniLyrics.onChange();
    });
    return job;
  }

  function extraParts(line, romanized, translation) {
    const original = line.trim();
    const parts = [];
    for (const value of [romanized, translation]) {
      const part = value?.trim();
      if (part && part !== original && !parts.includes(part)) parts.push(part);
    }
    return parts;
  }

  function lyricView(source, preferences, translated) {
    if (!source) return null;
    const replace = preferences.lyrics_script === 'romanized';
    const mode = preferences.lyrics_extra;
    const accompany = !replace && (mode === 'romanized' || mode === 'both');
    if (adapted?.source === source && adapted.replace === replace && adapted.accompany === accompany &&
        adapted.translated === translated) return adapted;
    const romanized = source.romanized || noLines;
    const lines = ((replace || accompany) && romanized.length) || translated.length
      ? source.lines.map(([at, original], index) => {
        const line = replace ? romanized[index] || original : original;
        const parts = extraParts(line, accompany ? romanized[index] : null, translated[index]);
        return [at, line, parts.join(' · '), parts];
      })
      : source.lines;
    const plain = replace ? source.plain_romanized || source.plain : source.plain;
    const plainRomanized = accompany ? plainLines(source.plain_romanized) : noLines;
    const plainRows = !lines.length && (plainRomanized.length || translated.length)
      ? plainLines(plain).map((line, index) => [
        line, extraParts(line, plainRomanized[index], translated[index]),
      ])
      : noLines;
    adapted = {source, replace, accompany, translated, lines, plain, plainRows,
      hasExtra:lines.some(([, , extra]) => Boolean(extra))};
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
    const second = hasExtra ? 'extra' : inside ? preferences.lyrics_second : 'none';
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

  function appendRow(line, parts = noLines) {
    const row = document.createElement('p');
    row.textContent = line;
    for (const part of parts) {
      const label = document.createElement('small');
      label.className = 'lyric-alternate';
      label.dir = 'auto';
      label.textContent = part;
      row.append(label);
    }
    list.append(row);
  }

  function renderHome(entry, view, translation, index, position, duration, playing) {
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
    else if (translation?.pending) status.textContent = 'Translating lyrics…';
    else if (translation?.error) status.textContent = translation.error;
    else if (entry.result.lines.length) status.textContent = 'Synced lyrics';
    else status.textContent = entry.result.plain ? 'Not timed' : 'Lyrics are unavailable for this track.';
    if (rendered !== view) {
      rendered = view;
      activeIndex = -1;
      list.replaceChildren();
      if (view?.lines.length) {
        for (const [, line, , parts] of view.lines) appendRow(line, parts);
      } else if (view?.plainRows.some(([, parts]) => parts.length)) {
        for (const [line, parts] of view.plainRows) appendRow(line, parts);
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
      const translation = translationFor(entry, preferences);
      const view = lyricView(entry?.result, preferences, translation?.lines || noLines);
      const lines = view?.lines || noLines;
      const index = position == null ? -1 : indexAt(lines, position);
      if (showHome) renderHome(entry, view, translation, index, position, media?.duration_ms, playing);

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
      const wasTall = strip.classList.contains('with-lyric-extra');
      const tall = !stripTitle.hidden && !stripLine.hidden && !stripExtra.hidden;
      strip.classList.toggle('with-lyric-extra', tall);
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
