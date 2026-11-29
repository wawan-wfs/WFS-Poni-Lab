import re
from datetime import datetime, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from shutil import which
from threading import Thread

from playwright.sync_api import expect, sync_playwright


FIXTURE = """
(() => {
  const defaults = {
    lyrics_enabled:false, home_lyrics:false, closed_song:'off', lyrics_layout:'under', lyrics_second:'none', lyrics_size:'normal', lyrics_bold:true, lyrics_art_bg:0,
    lyrics_width:'steady', lyrics_long_lines:'widen',
    lyrics_script:'original', lyrics_extra:'off', lyrics_translate_to:'English',
    notification_history:true, notification_days:3, notification_max:200,
    user_name:'', closed_display:{mode:'time',size:'normal',bold:false,left:'none',right:'none'},
    weather_enabled:true, weather_unit:'metric',
    keyboard:{enabled:true,lock_keys:true,input_language:true,caps_mark:false,language_mark:false},
    buddy:{enabled:false,character:'cat',palette:'ginger',side:'right',size:76,opacity:100,
      sleep:true,hide_open:false,auto_hide:true,chat:true},
    clock_format:'region', header_clock:true, open_on_hover:true, hover_delay:0, close_delay:450,
    media_enabled:true, music_progress:true, color_glow:true, haptics:true, battery_saving:'off',
    animations:{timer_outline:true, shelf_fly:true, tab_slide:true, shadow:'off', celebrate:true},
    hourly:{mode:'off', half:false, quiet:true, from:1320, to:360},
    module_shortcuts:true, module_order:['home','tasks','notes','calendar','timer','weather','worldclock','screentime','pomodoro','health'],
    hidden_modules:[], default_module:'home', remember_module:false, last_module:null,
    mirror_enabled:true, mirror_shape:'rounded',
    calendar_enabled:true, meeting_reminder_minutes:5, week_start:'windows',
    timer_presets:[], timer_remember:true, timer_then_break:false,
    todo: {late_minutes:0, snooze_minutes:10, trash_days:7},
    health: {water_goal:8, break_goal:6, mindful_goal:5, eye_duration:20, enabled:true,
      break_reminders:true, break_interval:50, water_reminders:false, water_interval:60, eye_breaks:false, eye_interval:20},
    battery:{enabled:true,show_percentage:true,icon:'bar',charging_activity:true,low_threshold:20},
    live:{enabled:true,rotate:true,timers:true,calendar:true,todo:true,bluetooth:true},
    bluetooth:{enabled:true,low_threshold:20},
    shelf:{enabled:true,open_on_drag:true,remove_after_drag:false,clipboard_enabled:false,clipboard_limit:30,
      drop_enabled:true,tiles:['shelf','zip','extract','copy'],quality:'medium'},
    bedtime_reminder:false, bedtime_chime_dnd:false,
    panel:{ direction:'auto', top_gap:0, position:50, width:200, height:32, opacity:100,
      enabled:true, display:'primary', lock_position:false, hide_in_fullscreen:true, auto_hide:false,
      standby_show:false, standby_secs:12, hide_button:false,
      expanded_width:680, expanded_height:196, tall_height:268, show_in_screenshots:true,
      warm_night:false, warmth:60 },
  };
  const read = () => JSON.parse(localStorage.getItem('test-settings')) || structuredClone(defaults);
  const save = value => localStorage.setItem('test-settings', JSON.stringify(value));
  const readChat = () => JSON.parse(localStorage.getItem('test-buddy-chat')) || {revision:0,model:'',active:null,conversations:[]};
  const readScreenTime = () => JSON.parse(localStorage.getItem('test-screen-time')) || {
    enabled:false, idle_seconds:120, excluded_apps:[],
  };
  const readSchedule = () => JSON.parse(localStorage.getItem('test-day-schedule')) || {
    wake_minute:420, bed_minute:1380,
  };
  const readPomodoro = () => JSON.parse(localStorage.getItem('test-pomodoro')) || {
    focus_minutes:25, short_minutes:5, long_minutes:15, cycle_length:4, auto_break:false, auto_focus:false,
    completion_sound:true, focus_sound:'off', focus_sound_volume:70, focus_sound_breaks:false,
  };
  const weatherCity = {name:'Jakarta', admin1:'Jakarta', country:'Indonesia', latitude:-6.2, longitude:106.8};
  const readWeather = () => JSON.parse(localStorage.getItem('test-weather-location') || 'null');
  const pomodoroState = settings => ({
    total_ms:settings.focus_minutes * 60000, remaining_ms:settings.focus_minutes * 60000,
    ends_at_ms:null, completed:[], cycle:0, phase:'focus', settings,
  });
  const bus = new BroadcastChannel('poni-settings-test');
  const listeners = new Map();
  bus.onmessage = ({data}) => {
    for (const listener of listeners.get(data.name) || []) listener({payload:data.payload});
  };

  window.__TAURI__ = {
    event: { listen: async (name, handler) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(handler);
      if (name === 'poni-toggle') window.testShortcut = () => handler({payload:null});
      if (name === 'poni-buddy-frame') window.testBuddyFrame = payload => handler({payload});
      if (name === 'poni-bedtime') window.testBedtime = () => handler({payload:{
        scheduled_for_ms:Date.now(), expires_at_ms:Date.now()+15000,
      }});
      return () => listeners.get(name).delete(handler);
    } },
    core: { invoke: async (command, args = {}) => {
      const settings = read();
      if (command === 'open_poni_settings') {
        window.open('/settings.html', 'poni-settings');
        return;
      }
      if (command === 'show_poni_module') {
        if (settings.hidden_modules.includes(args.module)) throw new Error('This module is not visible');
        bus.postMessage({name:'poni-settings-open-module',payload:args.module});
        return;
      }
      if (command === 'get_poni_settings') return settings;
      if (command === 'buddy_frame') return {visible:true,x:120,y:55,sleeping:false,music:false};
      if (command === 'notification_history' || command === 'update_notification_history' || command === 'clear_notification_snapshot') {
        let history = JSON.parse(localStorage.getItem('test-notification-history') || '[]');
        if (command === 'update_notification_history' && args.action === 'clear') history = [];
        if (command === 'clear_notification_snapshot') history = history.filter(item => !args.ids.includes(item.id));
        localStorage.setItem('test-notification-history', JSON.stringify(history));
        return history;
      }
      if (command === 'buddy_chat_view') return {tail_right:true,tail_y:16,thinking:false};
      if (command === 'close_buddy_chat') { setTimeout(() => window.close(), 50); return; }
      if (command === 'chat_state') return readChat();
      if (command === 'chat_model' || command === 'chat_send') {
        const chat = readChat();
        if (command === 'chat_model') chat.model = args.model;
        else {
          if (args.prompt === 'offline') throw new Error('Ollama is unavailable');
          if (args.conversationId !== chat.active) throw new Error('The active conversation changed');
          if (!chat.active) {
            chat.active = 'buddy-fixture';
            chat.conversations.push({id:chat.active,title:args.prompt,messages:[]});
          }
          const conversation = chat.conversations.find(item => item.id === chat.active);
          conversation.messages.push({role:'user',content:args.prompt}, {role:'assistant',content:'<b>Answer</b> to ' + args.prompt});
        }
        chat.revision++;
        localStorage.setItem('test-buddy-chat', JSON.stringify(chat));
        bus.postMessage({name:'poni-chat-changed',payload:chat});
        return chat;
      }
      if (command === 'choose_buddy_picture' || command === 'clear_buddy_picture') {
        settings.buddy.pictures ??= {};
        settings.buddy.pictures[args.kind] = command === 'clear_buddy_picture' ? null :
          {id:args.kind, name:args.kind + '.gif', mime:'image/gif'};
        save(settings);
        bus.postMessage({name:'poni-settings-changed',payload:settings});
        return settings;
      }
      if (command === 'buddy_picture') {
        return Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0));
      }
      if (command === 'buddy_open_chat' || command === 'drag_buddy') {
        const actions = JSON.parse(localStorage.getItem('test-buddy-actions') || '[]');
        localStorage.setItem('test-buddy-actions', JSON.stringify([...actions, args.phase || 'chat']));
        if (command === 'buddy_open_chat') window.open('/buddy-chat.html', 'buddy-chat');
        return;
      }
      if (command === 'get_day_schedule') return readSchedule();
      if (command === 'get_battery') return null;
      if (command === 'get_weather_location') return readWeather();
      if (command === 'search_weather_city') return args.query.toLowerCase() === 'jakarta' ? [weatherCity] : [];
      if (command === 'locate_weather') {
        if (localStorage.getItem('test-location-denied')) throw new Error('Windows denied location access');
        return {name:'Current location', latitude:-6.2, longitude:106.8};
      }
      if (command === 'open_control_settings') localStorage.setItem('test-control-settings', args.page);
      if (command === 'set_weather_location') {
        localStorage.setItem('test-weather-location', JSON.stringify(args.location));
        bus.postMessage({name:'poni-weather-location-changed',payload:args.location});
        return {weather_location:args.location};
      }
      if (command === 'weather_forecast') return {
        current:{time:'2026-11-28T20:15',temperature_2m:30,relative_humidity_2m:70,weather_code:2,wind_speed_10m:10,
          apparent_temperature:32,uv_index:0,surface_pressure:1011,is_day:0},
        daily:{time:Array.from({length:7},(_,i)=>i < 3 ? `2026-11-${28+i}` : `2026-12-0${i-2}`),
          temperature_2m_max:Array(7).fill(32),temperature_2m_min:Array(7).fill(24),weather_code:Array(7).fill(2),
          sunrise:['2026-11-28T05:20'],sunset:['2026-11-28T18:05']},
        hourly:{time:['19','20','21','22','23'].map(hour=>`2026-11-28T${hour}:00`).concat(['00','01','02'].map(hour=>`2026-11-29T${hour}:00`)),
          temperature_2m:Array(8).fill(29),weather_code:Array(8).fill(2),precipitation_probability:Array(8).fill(25),is_day:Array(8).fill(0)},
      };
      if (command === 'prayer_day') {
        const names = ['Imsak', 'Fajr', 'Sunrise', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'];
        return {meta:{timezone:'UTC'}, timings:Object.fromEntries(names.map((name, index) => [name,
          `${args.date}T${String(4 + index * 3).padStart(2, '0')}:00:00Z`]))};
      }
      if (command === 'bluetooth_devices') return { supported:true, adapter_present:true,
        devices:JSON.parse(localStorage.getItem('test-bluetooth-devices') || '[]') };
      if (command === 'claim_poni_greeting') {
        if (args.name !== settings.user_name || localStorage.getItem('test-greeting')) return false;
        localStorage.setItem('test-greeting', new Date().toISOString().slice(0, 10));
        return true;
      }
      if (command === 'bedtime_action') {
        localStorage.setItem('test-bedtime-action', args.action);
        return;
      }
      if (command === 'get_poni_startup') return localStorage.getItem('test-launch-at-login') === 'true';
      if (command === 'set_poni_startup') {
        localStorage.setItem('test-launch-at-login', args.enabled);
        return args.enabled;
      }
      if (command === 'get_poni_daylight') return [];
      if (command === 'preview_night_warmth') {
        bus.postMessage({name:'poni-night-warmth-preview',payload:args.strength});
        return;
      }
      if (command === 'get_pomodoro_settings') return readPomodoro();
      if (command === 'pomodoro_state') return pomodoroState(readPomodoro());
      if (command === 'pomodoro_settings') {
        const pomodoro = { ...readPomodoro(), ...args.settings };
        localStorage.setItem('test-pomodoro', JSON.stringify(pomodoro));
        bus.postMessage({name:'poni-pomodoro-settings-changed',payload:pomodoro});
        return pomodoroState(pomodoro);
      }
      if (command === 'get_screentime_preferences') return readScreenTime();
      if (command === 'set_screentime_preferences' || command === 'set_screentime_enabled') {
        const screenTime = readScreenTime();
        const patch = command === 'set_screentime_enabled' ? {enabled:args.enabled} : {...args.patch};
        if (patch.excluded_apps) {
          patch.excluded_apps = [...new Set(patch.excluded_apps.map(name => name.trim().toLowerCase()).filter(Boolean))];
        }
        Object.assign(screenTime, patch);
        localStorage.setItem('test-screen-time', JSON.stringify(screenTime));
        bus.postMessage({name:'poni-screentime-changed',payload:screenTime});
        return screenTime;
      }
      if (command === 'screentime_summary') return {
        available:true, enabled:readScreenTime().enabled, apps:[], hours:Array(24).fill(0), total:0, switches:0,
      };
      if (command === 'set_poni_shortcuts') {
        settings.shortcuts = {...(settings.shortcuts || {toggle:'Alt+N', snooze:'', minutes:30}), ...args.patch};
        save(settings);
        bus.postMessage({name:'poni-settings-changed',payload:settings});
        return settings;
      }
      if (command === 'set_poni_settings') {
        const { panel, todo, health, battery, bluetooth, keyboard, buddy, closed_display, live, shelf, animations, hourly, ...patch } = args.patch;
        Object.assign(settings, patch);
        if (panel) Object.assign(settings.panel, panel);
        if (todo) Object.assign(settings.todo, todo);
        if (health) Object.assign(settings.health, health);
        if (battery) Object.assign(settings.battery, battery);
        if (bluetooth) Object.assign(settings.bluetooth, bluetooth);
        if (keyboard) Object.assign(settings.keyboard, keyboard);
        if (buddy) Object.assign(settings.buddy, buddy);
        if (closed_display) Object.assign(settings.closed_display, closed_display);
        if (live) Object.assign(settings.live, live);
        if (shelf) Object.assign(settings.shelf, shelf);
        if (animations) Object.assign(settings.animations, animations);
        if (hourly) Object.assign(settings.hourly, hourly);
        settings.timer_presets.sort((a,b) => a-b);
        if (settings.hidden_modules.includes(settings.default_module)) {
          settings.default_module = settings.module_order.find(id => !settings.hidden_modules.includes(id));
        }
        save(settings);
        bus.postMessage({name:'poni-settings-changed',payload:settings});
        return settings;
      }
      if (command === 'remember_poni_module') {
        if (settings.remember_module && !settings.hidden_modules.includes(args.module)) {
          settings.last_module = args.module;
          save(settings);
        }
        return settings;
      }
      if (command === 'shortcut_status') return true;
      if (command === 'get_data' || command === 'set_day_schedule') {
        const schedule = readSchedule();
        if (command === 'set_day_schedule') {
          schedule.wake_minute = args.wake ?? schedule.wake_minute;
          schedule.bed_minute = args.bed ?? schedule.bed_minute;
          localStorage.setItem('test-day-schedule', JSON.stringify(schedule));
          bus.postMessage({name:'poni-day-schedule-changed',payload:schedule});
        }
        return {
          ...schedule, settings, last_greeting:localStorage.getItem('test-greeting'), tasks: [], notes: [], world_clocks: [], calendar_events: [],
          prayer_settings:JSON.parse(localStorage.getItem('test-prayer-settings') || 'null'),
          weather_location:readWeather(),
          timer:{total_ms:1500000,remaining_ms:1500000,ends_at_ms:null},
          stopwatch:{elapsed_ms:0,started_at_ms:null,laps:[]},
        };
      }
      if (command === 'panel_displays') return [{id:'monitor:fixture', label:'Display 1 · 1024 × 768'}];
      if (command === 'panel_open_apps') return ['notepad.exe', 'paint.exe'];
      if (command === 'keyboard_indicators') return {caps:false,num:false,scroll:false,layout:'00000409',
        language_code:'ENG', language_name:'English', layout_count:1,
        ...JSON.parse(localStorage.getItem('test-keyboard') || '{}')};
      if (command === 'set_panel_open') { sessionStorage.setItem('test-panel-state', JSON.stringify(args)); return; }
      if (command === 'move_panel') { sessionStorage.setItem('test-panel-move', JSON.stringify(args)); return; }
      if (command === 'health_state') return {today:{water:2, breaks:1, mindful:1}, last_break_ms:null, streak:1};
      if (command === 'current_media') return JSON.parse(localStorage.getItem('test-current-media') || 'null');
      if (command === 'lookup_lyrics') {
        const tracks = JSON.parse(localStorage.getItem('test-lyrics-lookups') || '[]');
        tracks.push(args.track);
        localStorage.setItem('test-lyrics-lookups', JSON.stringify(tracks));
        if (args.track.title === 'Unavailable') throw new Error('LRCLIB is unavailable');
        if (args.track.title === 'Romanization fixture') return {
          instrumental:false, plain:null, lines:[[0,'안녕하세요'], [18000,'English only']],
          romanized:['annyeonghaseyo', null],
        };
        if (args.track.title === 'Plain fixture') return {
          instrumental:false, lines:[], plain:'你好\\nEnglish only', plain_romanized:'ni hao\\nEnglish only',
        };
        return {instrumental:false, plain:null, lines:[[0,'First <line>'], [7000,'Second line'], [18000,'Last line'], [27000,'Wide text '.repeat(15)]]};
      }
      if (command === 'translate_lyrics') {
        const requests = JSON.parse(localStorage.getItem('test-lyric-translations') || '[]');
        requests.push(args);
        localStorage.setItem('test-lyric-translations', JSON.stringify(requests));
        if (args.model === 'offline') throw new Error('Ollama is unavailable');
        if (args.language === 'Indonesian') {
          await new Promise(resolve => { window.testFinishLyricTranslation = resolve; });
        }
        return args.lines.map(line => {
          if (line === 'English only') return null;
          if (args.language === 'English') return line === '你好' ? 'Hello' : 'Hello there';
          return line === '你好' ? 'Halo' : '<b>Halo</b>';
        });
      }
      if (command === 'media_control') { localStorage.setItem('test-media-control', args.action); return; }
      if (command === 'system_snapshot') return {cpu_percent:32.5, memory_used:3000, memory_total:8000,
        ...JSON.parse(localStorage.getItem('test-system-snapshot-extras') || '{}')};
      if (command === 'calendar_first_weekday') return 0;
    } },
  };
})();
"""


def open_settings(page):
    with page.expect_popup() as opened:
        page.get_by_role('button', name='Settings', exact=True).click()
    popup = opened.value
    settings = popup.locator('#page-settings')
    expect(settings.get_by_role('heading', name='General', exact=True)).to_be_visible()
    return popup, settings


def test_settings(page):
    page.evaluate('window.testShortcut()')
    popup, settings = open_settings(page)

    search = settings.get_by_role('searchbox', name='Search settings')
    search.fill('mark late tasks')
    search.press('Enter')
    expect(settings.locator('#settings-todo-late')).to_be_focused()
    settings.locator('#settings-todo-late').select_option('3')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-todo-snooze').select_option('15')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-todo-trash-days').fill('12')
    expect(settings.get_by_role('status')).to_have_text('Saved')

    settings.locator('[data-section="dayprogress"]').click()
    expect(settings.locator('#settings-day-wake')).to_have_value('07:00')
    settings.locator('#settings-day-bed').fill('22:30')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-bedtime-reminder').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-bedtime-chime-dnd').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    page.evaluate('window.testBedtime()')
    expect(page.locator('#bedtime-reminder')).to_be_visible()
    page.locator('#bedtime-snooze').click()
    expect(page.locator('#bedtime-reminder')).to_be_hidden()
    assert page.evaluate("localStorage.getItem('test-bedtime-action')") == 'snooze'
    page.evaluate('window.testShortcut()')
    page.locator('[data-page="dayprogress"]').click()
    expect(page.locator('#day-bed-label')).to_have_text('22:30')
    page.locator('#day-wake').fill('06:15')
    page.locator('#day-schedule button[type="submit"]').click()
    expect(settings.locator('#settings-day-wake')).to_have_value('06:15')
    page.evaluate('window.testShortcut()')
    expect(page.locator('#closed')).to_be_visible()
    search.fill('closed notch width')
    search.press('Enter')
    width = settings.locator('#settings-notch-width')
    expect(width).to_be_focused()
    expect(width).to_have_attribute('min', '80')
    width.fill('250')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    expect(page.locator('#closed')).to_have_css('width', '250px')
    settings.locator('#settings-notch-height').fill('40')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    expect(page.locator('#closed')).to_have_css('height', '40px')
    settings.locator('#settings-notch-opacity').fill('45')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    expect(page.locator('#closed')).to_have_css('opacity', '0.45')
    settings.locator('#settings-notch-top-gap').fill('24')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    expect(page.locator('#closed')).to_have_css('border-top-left-radius', '999px')
    settings.get_by_role('button', name='Right', exact=True).click()
    expect(settings.locator('#settings-notch-position')).to_have_value('94')
    settings.locator('#settings-show-in-screenshots').uncheck()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-layout-direction').select_option('rtl')
    expect(page.locator('html')).to_have_attribute('dir', 'rtl')
    expect(popup.locator('html')).to_have_attribute('dir', 'rtl')
    settings.locator('#settings-layout-direction').select_option('ltr')
    expect(page.locator('html')).to_have_attribute('dir', 'ltr')
    settings.locator('#settings-launch-at-login').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    display = settings.locator('#settings-notch-display')
    display.select_option('monitor:fixture')
    expect(display).to_have_value('monitor:fixture')
    display.select_option('cursor')
    expect(display).to_have_value('cursor')
    display.select_option('primary')
    settings.locator('#settings-notch-enabled').uncheck()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    page.evaluate('window.testShortcut()')
    expect(page.locator('#open')).to_be_hidden()
    settings.locator('#settings-notch-enabled').check()
    settings.locator('#settings-notch-auto-hide').check()
    settings.locator('#settings-notch-standby').check()
    settings.locator('#settings-notch-standby-secs').fill('45')
    settings.locator('#settings-notch-standby-secs').press('Tab')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    expect(settings.locator('#settings-notch-standby-secs')).to_have_value('45')
    settings.locator('#settings-notch-auto-hide').uncheck()
    expect(settings.locator('#settings-notch-standby-secs')).to_be_disabled()
    settings.locator('#settings-notch-hide-button').check()
    page.evaluate('window.testShortcut()')
    expect(page.locator('#hide-notch')).to_be_visible()
    page.locator('#hide-notch').click()
    expect(page.locator('#closed')).to_have_attribute('aria-label', 'Bring Poni back')
    page.wait_for_function("JSON.parse(sessionStorage.getItem('test-panel-state')).tucked")
    page.locator('#closed').click()
    page.wait_for_function("!JSON.parse(sessionStorage.getItem('test-panel-state')).tucked")
    settings.locator('#settings-notch-hide-button').uncheck()
    settings.locator('#settings-toggle-shortcut').fill('Ctrl+Shift+Space')
    settings.locator('#settings-toggle-shortcut').press('Enter')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-snooze-shortcut').fill('Alt+Shift+P')
    settings.locator('#settings-snooze-shortcut').press('Enter')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-snooze-minutes').fill('75')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    assert page.evaluate("JSON.parse(localStorage.getItem('test-settings')).shortcuts") == {
        'toggle': 'Ctrl+Shift+Space', 'snooze': 'Alt+Shift+P', 'minutes': 75,
    }
    settings.locator('#settings-hour-chime').select_option('light')
    settings.locator('#settings-hour-chime-half').check()
    settings.locator('#settings-hour-chime-from').fill('21:15')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    assert page.evaluate("JSON.parse(localStorage.getItem('test-settings')).hourly.from") == 1275
    settings.locator('#settings-hour-chime').select_option('off')
    expect(settings.locator('#settings-hour-chime-half')).to_have_count(0)

    page.clock.set_fixed_time(datetime(2026, 11, 24, 12, tzinfo=timezone.utc))
    settings.locator('#settings-warm-night').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    surface = page.locator('#surface')
    expect(surface).to_have_css('--ambient-tint', '0.00%')
    settings.locator('#settings-night-warmth').fill('80')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    expect(surface).to_have_css('--ambient-tint', '8.00%')
    expect(surface).to_have_css('--ambient-tint', '0.00%')
    for hour, minute, second, amount in [(18, 22, 30, '4.00%'), (23, 0, 0, '8.00%'), (6, 45, 0, '0.00%')]:
        page.clock.set_fixed_time(datetime(2026, 11, 24, hour, minute, second, tzinfo=timezone.utc))
        page.evaluate("window.poniNightWarmth.configure(JSON.parse(localStorage.getItem('test-settings')).panel)")
        expect(surface).to_have_css('--ambient-tint', amount)

    search.fill('hover delay')
    settings.get_by_role('button', name='Hover delay', exact=False).click()
    expect(settings.locator('#settings-hover-delay')).to_be_focused()
    settings.locator('#settings-hover-delay').fill('620')
    expect(settings.locator('#settings-hover-delay')).to_have_value('620')
    expect(settings.locator('#settings-notch-width')).to_have_value('250')
    expect(settings.locator('#settings-notch-top-gap')).to_have_value('24')
    expect(settings.locator('#settings-notch-position')).to_have_value('94')
    expect(settings.locator('#settings-show-in-screenshots')).not_to_be_checked()
    expect(settings.locator('#settings-warm-night')).to_be_checked()
    expect(settings.locator('#settings-night-warmth')).to_have_value('80')
    expect(settings.locator('#settings-launch-at-login')).to_be_checked()
    settings.locator('#settings-launch-at-login').uncheck()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-clock-format').select_option('h24')
    expect(settings.locator('#settings-clock-format')).to_have_value('h24')
    settings.locator('#settings-header-clock').uncheck()
    expect(page.locator('#header-clock')).to_have_attribute('hidden', '')

    settings.locator('#settings-open-on-hover').uncheck()
    expect(settings.locator('#settings-hover-delay')).to_be_disabled()
    expect(settings.get_by_role('status')).to_have_text('Saved')

    settings.get_by_role('button', name='Modules', exact=True).click()
    settings.get_by_role('checkbox', name='Show Todo').uncheck()
    expect(page.locator('.tab[data-page="tasks"]')).to_have_attribute('hidden', '')

    settings.get_by_role('button', name='Move Weather up').click()
    page.wait_for_function("""
      document.querySelector('.tab[data-page="weather"]').nextElementSibling?.dataset.page === 'timer'
    """)
    settings.locator('#settings-default-module').select_option('weather')
    expect(settings.locator('#settings-default-module')).to_have_value('weather')

    search.fill('mirror shape')
    settings.get_by_role('button', name='Mirror shape', exact=False).click()
    expect(settings.locator('#settings-mirror-shape')).to_be_focused()
    settings.locator('#settings-mirror-shape').select_option('circle')
    expect(settings.locator('#settings-mirror-shape')).to_have_value('circle')

    search.fill('meeting reminder')
    settings.get_by_role('button', name='Meeting reminder', exact=False).click()
    reminder = settings.locator('#settings-meeting-reminder')
    expect(reminder).to_be_focused()
    expect(reminder).to_have_value('5')
    expect(reminder).to_have_attribute('max', '30')
    reminder.fill('0')
    expect(reminder).to_have_attribute('aria-valuetext', '0 minutes')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-week-start').select_option('monday')
    expect(settings.locator('#settings-week-start')).to_have_value('monday')
    settings.locator('#settings-calendar-enabled').uncheck()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    page.wait_for_function("document.querySelector('#page-home .calendar').hidden")
    settings.get_by_role('button', name='Open Calendar', exact=True).click()
    expect(page.locator('#page-calendar')).to_be_visible()

    expect(page.locator('#calendar-grid > span').first).to_have_text('Mon')

    search.fill('excluded apps')
    settings.get_by_role('button', name='Excluded apps', exact=False).click()
    excluded = settings.locator('#settings-screen-time-excluded')
    expect(excluded).to_be_focused()
    excluded.fill(' Steam.exe, keepass.exe, STEAM.exe')
    excluded.press('Enter')
    expect(excluded).to_have_value('steam.exe, keepass.exe')
    idle = settings.locator('#settings-screen-time-idle')
    expect(idle).to_have_value('120')
    expect(idle).to_have_attribute('min', '30')
    idle.fill('300')
    expect(idle).to_have_attribute('aria-valuetext', '300 seconds')
    tracking = settings.locator('#settings-screen-time-enabled')
    tracking.check()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.get_by_role('button', name='Open Screen Time', exact=True).click()
    panel_tracking = page.locator('#page-screentime .st-toggle')
    expect(panel_tracking).to_be_checked()
    panel_tracking.uncheck()
    expect(tracking).not_to_be_checked()

    search.fill('pomodoro cycle')
    settings.get_by_role('button', name='Focus sessions before a long break', exact=False).click()
    expect(settings.locator('#settings-pomo-cycle')).to_be_focused()
    settings.locator('#settings-pomo-focus').fill('55')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-pomo-auto-break').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    search.fill('suara selesai')
    settings.get_by_role('button', name='Completion sound', exact=False).click()
    expect(settings.locator('#settings-pomo-completion-sound')).to_be_focused()
    settings.locator('#settings-pomo-completion-sound').uncheck()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-pomo-sound').select_option('rain')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-pomo-volume').fill('65')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-pomo-break-sound').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')

    preset = settings.locator('#settings-timer-preset')
    for value in ('45', '10', '20'):
        preset.fill(value)
        preset.press('Enter')
        expect(settings.get_by_role('button', name=f'Remove {value} minute preset')).to_be_visible()
    settings.get_by_role('button', name='Remove 20 minute preset').click()
    expect(settings.get_by_role('button', name='Remove 20 minute preset')).to_have_count(0)
    settings.locator('#settings-timer-remember').uncheck()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-timer-then-break').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')

    page.locator('.tab[data-page="timer"]').click()
    expect(page.locator('#timer-presets button')).to_have_text(['10 min', '45 min'])
    expect(page.locator('#timer-minutes')).to_have_value('10')
    page.get_by_role('button', name='45 min', exact=True).click()
    expect(page.locator('#timer-display')).to_have_text('45:00')
    page.locator('.tab[data-page="pomodoro"]').click()
    expect(page.locator('[data-pomo-time]')).to_have_text('55:00')
    expect(page.locator('[data-pomo-sound]')).to_have_value('rain')

    search.fill('minum gelas')
    search.press('Enter')
    expect(settings.locator('#settings-health-water-goal')).to_be_focused()
    for field, value in [('water-goal', '10'), ('break-goal', '7'), ('mindful-goal', '9'), ('eye-duration', '35')]:
        settings.locator(f'#settings-health-{field}').fill(value)
        expect(settings.get_by_role('status')).to_have_text('Saved')
    for field, value in [('break-interval', '35'), ('water-interval', '45'), ('eye-interval', '30')]:
        settings.locator(f'#settings-health-{field}').fill(value)
        expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-health-enabled').uncheck()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-health-water-reminders').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-health-eye-breaks').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    page.locator('.tab[data-page="health"]').click()
    expect(page.locator('[data-health-measure="water"] strong')).to_have_text('2 / 10')
    expect(page.locator('[data-health-measure="breaks"] strong')).to_have_text('1 / 7')
    expect(page.locator('[data-health-measure="mindful"] strong')).to_have_text('1 / 9')
    page.get_by_role('button', name='Eye break', exact=True).click()
    expect(page.locator('.health-countdown')).to_have_text('35s')
    page.get_by_role('button', name='End', exact=True).click()
    settings.get_by_role('button', name='Battery', exact=True).click()
    expect(settings.locator('#battery-details')).to_contain_text('No battery detected')
    settings.locator('#settings-battery-icon').select_option('ring')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-battery-percentage').uncheck()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-battery-threshold').fill('27')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.get_by_role('button', name='Live Activities', exact=True).click()
    settings.locator('#settings-live-rotate').uncheck()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-live-calendar').uncheck()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-live-music').check()
    settings.locator('#settings-live-sneak-peek').check()
    settings.locator('#settings-live-hover-media').check()
    settings.locator('#settings-live-system').check()
    settings.locator('#settings-live-system-interval').select_option('30')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    page.evaluate("""async () => {
      if (!document.getElementById('open').hidden) window.testShortcut();
      const cover = document.createElement('canvas');
      cover.width = cover.height = 2;
      const brush = cover.getContext('2d');
      brush.fillStyle = '#cd2d1e';
      brush.fillRect(0,0,2,2);
      localStorage.setItem('test-current-media', JSON.stringify({
        title:'Live track', artist:'Fixture artist', playing:true, duration_ms:180000, position_ms:25000,
        track_id:'fixture-1', artwork:{jpeg:cover.toDataURL('image/jpeg').split(',')[1], accent:'#cd2d1e'}
      }));
      await refreshMedia();
    }""")
    expect(page.locator('#notch-live-title')).to_have_text('Live track')
    expect(page.locator('#closed .clock')).to_be_visible()
    page.locator('#closed').hover(position={'x': 10, 'y': 8})
    expect(page.locator('#closed-media-controls')).to_be_visible()
    page.locator('#closed-media-controls [data-media="next"]').click()
    assert page.evaluate("localStorage.getItem('test-media-control')") == 'next'
    page.evaluate("""async () => {
      const track = JSON.parse(localStorage.getItem('test-current-media'));
      track.title = 'Next live track';
      localStorage.setItem('test-current-media', JSON.stringify(track));
      await refreshMedia();
    }""")
    expect(page.locator('#music-peek')).to_have_text('Next live track — Fixture artist')
    page.evaluate("dismissMusicPeek(); sampleSystemPeek(Date.now() + 31000)")
    expect(page.locator('#notch-live-title')).to_have_text('CPU 33%')
    expect(page.locator('#notch-live-time')).to_have_text('RAM 38%')
    settings.locator('#settings-live-system').uncheck()
    expect(page.locator('#notch-live-title')).to_have_text('Next live track')
    settings.get_by_role('button', name='Media', exact=True).click()
    expect(page.locator('#closed-music-progress')).to_be_visible()
    expect(page.locator('#closed-media-artwork')).to_be_visible()
    expect(page.locator('#surface')).to_have_css('--album-accent', '#cd2d1e')
    settings.locator('#settings-media-color-glow').uncheck()
    assert not page.evaluate("document.getElementById('surface').classList.contains('album-glow')")
    settings.locator('#settings-media-progress').uncheck()
    expect(page.locator('#closed-music-progress')).to_be_hidden()
    settings.locator('#settings-media-enabled').uncheck()
    expect(page.locator('#page-home .media')).to_have_attribute('hidden', '')
    expect(settings.locator('#settings-media-progress')).to_be_disabled()
    settings.locator('#settings-media-enabled').check()
    expect(page.locator('#page-home .media')).not_to_have_attribute('hidden', '')
    settings.get_by_role('button', name='Animations', exact=True).click()
    settings.locator('#settings-animation-shadow').select_option('opening')
    expect(page.locator('#surface')).to_have_attribute('data-shadow', 'opening')
    settings.locator('#settings-animation-shadow').select_option('off')
    expect(page.locator('#surface')).to_have_attribute('data-shadow', 'off')
    page.evaluate("localStorage.removeItem('test-current-media'); refreshMedia()")

    popup.close()
    page.reload()
    closed = page.locator('#closed')
    closed.dispatch_event('pointerenter')
    expect(page.locator('#open')).to_be_hidden()
    closed.click()
    expect(page.locator('#page-weather')).to_be_visible()
    expect(page.locator('.tab[data-page="tasks"]')).to_be_hidden()
    expect(page.locator('#header-clock')).to_be_hidden()

    popup, settings = open_settings(page)
    settings.locator('[data-section="todo"]').click()
    expect(settings.locator('#settings-todo-late')).to_have_value('3')
    expect(settings.locator('#settings-todo-snooze')).to_have_value('15')
    expect(settings.locator('#settings-todo-trash-days')).to_have_value('12')
    settings.get_by_role('button', name='General', exact=True).click()
    expect(settings.locator('#settings-open-on-hover')).not_to_be_checked()
    expect(settings.locator('#settings-clock-format')).to_have_value('h24')
    expect(settings.locator('#settings-hover-delay')).to_have_value('620')
    settings.get_by_role('button', name='Mirror', exact=True).click()
    expect(settings.locator('#settings-mirror-shape')).to_have_value('circle')
    settings.get_by_role('button', name='Calendar', exact=True).click()
    expect(settings.locator('#settings-calendar-enabled')).not_to_be_checked()
    expect(settings.locator('#settings-week-start')).to_have_value('monday')
    expect(settings.locator('#settings-meeting-reminder')).to_have_value('0')
    settings.get_by_role('button', name='Screen Time', exact=True).click()
    expect(settings.locator('#settings-screen-time-idle')).to_have_value('300')
    expect(settings.locator('#settings-screen-time-excluded')).to_have_value('steam.exe, keepass.exe')
    expect(settings.locator('#settings-screen-time-enabled')).not_to_be_checked()
    settings.get_by_role('button', name='Pomodoro', exact=True).click()
    expect(settings.locator('#settings-pomo-focus')).to_have_value('55')
    expect(settings.locator('#settings-pomo-auto-break')).to_be_checked()
    expect(settings.locator('#settings-pomo-completion-sound')).not_to_be_checked()
    expect(settings.locator('#settings-pomo-sound')).to_have_value('rain')
    expect(settings.locator('#settings-pomo-volume')).to_have_value('65')
    expect(settings.locator('#settings-pomo-break-sound')).to_be_checked()
    expect(settings.locator('#settings-timer-remember')).not_to_be_checked()
    expect(settings.locator('#settings-timer-then-break')).to_be_checked()
    settings.get_by_role('button', name='Health', exact=True).click()
    expect(settings.locator('#settings-health-eye-duration')).to_have_value('35')
    expect(settings.locator('#settings-health-water-goal')).to_have_value('10')
    expect(settings.locator('#settings-health-break-interval')).to_have_value('35')
    expect(settings.locator('#settings-health-water-interval')).to_have_value('45')
    expect(settings.locator('#settings-health-eye-interval')).to_have_value('30')
    expect(settings.locator('#settings-health-water-reminders')).to_be_checked()
    expect(settings.locator('#settings-health-eye-breaks')).to_be_checked()
    expect(settings.locator('#settings-health-enabled')).not_to_be_checked()
    settings.get_by_role('button', name='Battery', exact=True).click()
    expect(settings.locator('#settings-battery-icon')).to_have_value('ring')
    expect(settings.locator('#settings-battery-percentage')).not_to_be_checked()
    expect(settings.locator('#settings-battery-threshold')).to_have_value('27')
    settings.get_by_role('button', name='Live Activities', exact=True).click()
    expect(settings.locator('#settings-live-rotate')).not_to_be_checked()
    expect(settings.locator('#settings-live-calendar')).not_to_be_checked()
    expect(settings.locator('#settings-live-timers')).to_be_checked()
    settings.get_by_role('button', name='Drop Actions & Shelf', exact=True).click()
    settings.get_by_role('button', name='Move ZIP up', exact=True).click()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    expect(settings.locator('#settings-shelf-tile-zip')).to_be_focused()
    assert page.evaluate("JSON.parse(localStorage.getItem('test-settings')).shelf.tiles[0]") == 'zip'
    settings.locator('#settings-shelf-quality').select_option('strong')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    assert page.evaluate("JSON.parse(localStorage.getItem('test-settings')).shelf.quality") == 'strong'
    settings.locator('#settings-shelf-remove-after-drag').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.locator('#settings-shelf-clipboard-enabled').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    limit = settings.locator('#settings-shelf-clipboard-limit')
    limit.fill('52')
    limit.press('Enter')
    page.wait_for_function("JSON.parse(localStorage.getItem('test-settings')).shelf.clipboard_limit === 52")
    expect(settings.get_by_role('status')).to_have_text('Saved')
    settings.get_by_role('button', name='Open Shelf', exact=True).click()
    expect(page.get_by_role('button', name='Clipboard', exact=True)).to_be_visible()
    page.locator('#close').click()

    settings.get_by_role('button', name='Modules', exact=True).click()
    settings.locator('#settings-remember-module').check()
    popup.close()
    page.locator('#closed').click()
    page.locator('.tab[data-page="calendar"]').click()
    page.wait_for_function("JSON.parse(localStorage.getItem('test-settings')).last_module === 'calendar'")
    page.reload()
    page.locator('#closed').click()
    expect(page.locator('#page-calendar')).to_be_visible()


def test_closed_poni(page):
    page.evaluate('window.testShortcut()')
    popup, settings = open_settings(page)
    expect(page.locator('#closed')).to_be_visible()
    search = settings.get_by_role('searchbox', name='Search settings')
    search.fill('show poni the notch')
    search.press('Enter')
    expect(settings.locator('#settings-notch-enabled')).to_be_focused()
    search.fill('different gap for these apps')
    search.press('Enter')
    picker = settings.locator('#settings-gap-apps')
    expect(picker).to_be_focused()
    picker.select_option('notepad.exe')
    slider = settings.get_by_role('slider', name='notepad.exe')
    expect(slider).to_have_value('12')
    slider.press('End')
    expect(slider).to_have_attribute('aria-valuetext', '120 pixels')
    assert page.evaluate("JSON.parse(localStorage.getItem('test-settings')).panel.gap_apps") == [
        {'exe': 'notepad.exe', 'gap': 120}]
    settings.locator('.settings-app-gaps').get_by_role('button', name='Remove notepad.exe').click()
    expect(slider).to_have_count(0)
    search.fill('auto-hide while these apps are in front')
    search.press('Enter')
    settings.locator('#settings-auto-hide-apps').select_option('paint.exe')
    expect(settings.locator('#settings-notch-standby')).to_be_enabled()
    settings.locator('.settings-app-chips').get_by_role('button', name='Remove paint.exe').click()
    expect(settings.locator('#settings-notch-standby')).to_be_disabled()
    search.fill('clock size')
    search.press('Enter')
    expect(settings.locator('#settings-closed-middle')).to_be_focused()
    settings.locator('#settings-closed-mode-date').click()
    expect(page.locator('#closed-day')).to_be_visible()
    settings.locator('#settings-closed-size-xlarge').click()
    settings.locator('#settings-closed-bold').check()
    expect(page.locator('.closed-clock')).to_have_css('font-weight', '750')
    expect(page.locator('.closed-clock')).to_have_css('font-size', '18.25px')
    settings.locator('#settings-closed-left').click()
    settings.locator('#settings-closed-left-time').click()
    expect(page.locator('#closed-slot-left')).to_be_visible()
    page.wait_for_function("JSON.parse(sessionStorage.getItem('test-panel-state')).contentWidth > 200")
    settings.locator('#settings-closed-middle').click()
    settings.locator('#settings-closed-mode-off').click()
    expect(page.locator('.closed-clock')).to_be_hidden()
    settings.locator('#settings-closed-mode-date').click()
    expect(page.locator('.closed-clock')).to_be_visible()
    name = settings.get_by_role('textbox', name='Your name')
    name.fill('Poni Fixture')
    name.press('Enter')
    expect(page.locator('#greeting-text')).to_contain_text('Poni Fixture')
    expect(page.locator('#closed-greeting')).to_be_hidden(timeout=6500)
    page.reload()
    expect(page.locator('#closed-day')).to_be_visible()
    expect(page.locator('#closed-greeting')).to_be_hidden()

    def bluetooth_device(connected, battery):
        page.evaluate("""([connected,battery]) => {
          localStorage.setItem('test-bluetooth-devices', JSON.stringify([
            {id:'headphones-fixture', name:'Fixture Headphones', connected, battery, paired:true, kind:'Bluetooth LE device'},
          ]));
          window.dispatchEvent(new Event('focus'));
        }""", [connected, battery])

    settings.get_by_role('button', name='Bluetooth & Wi-Fi', exact=True).click()
    threshold = settings.locator('#settings-bluetooth-low')
    threshold.focus()
    threshold.press('End')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    bluetooth_device(True, 55)
    expect(page.locator('#notch-live-title')).to_have_text('Fixture Headphones')
    expect(page.locator('#notch-live-time')).to_have_text('55%')
    bluetooth_device(True, 50)
    expect(page.locator('#notch-live-time')).to_have_text('50% low')
    bluetooth_device(False, 50)
    expect(page.locator('#notch-live-time')).to_have_text('Disconnected')
    settings.locator('#settings-bluetooth-enabled').uncheck()
    expect(threshold).to_be_disabled()
    expect(page.locator('#notch-live')).to_be_hidden()

    page.evaluate("""() => {
      localStorage.setItem('test-system-snapshot-extras', JSON.stringify({disk_percent:61.2,
        wifi_percent:82, received_bits_per_second:24000000, sent_bits_per_second:640000}));
      localStorage.setItem('test-prayer-settings', JSON.stringify({location:{name:'Jakarta'}, method:20, school:0}));
    }""")
    search.fill('left side')
    search.press('Enter')
    settings.locator('#settings-closed-left-disk').click()
    expect(page.locator('#closed-slot-left')).to_have_text('Disk 61%', timeout=6500)
    settings.locator('#settings-closed-right').click()
    settings.locator('#settings-closed-right-net').click()
    expect(page.locator('#closed-slot-right .closed-slot-value')).to_have_text('↓24 M ↑640 K', timeout=7500)
    settings.locator('#settings-closed-left').click()
    settings.locator('#settings-closed-left-prayer').click()
    expect(page.locator('#closed-slot-left')).to_contain_text(re.compile(r'Fajr|Dhuhr|Asr|Maghrib|Isha'))
    popup.close()


def test_weather_settings(page):
    page.evaluate('window.testShortcut()')
    popup, settings = open_settings(page)
    settings.locator('[data-section="weather"]').click()
    city = settings.get_by_role('searchbox', name='Search a city')
    city.fill('Jakarta')
    city.press('Enter')
    settings.get_by_role('button', name='Jakarta, Jakarta, Indonesia').click()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    page.evaluate('window.testShortcut()')
    weather_tab = page.locator('[data-page="weather"]')
    weather_tab.click()
    expect(page.locator('#weather-current')).to_contain_text('30°C')
    expect(page.locator('#weather-forecast')).to_have_attribute('data-sky', 'night')
    expect(page.locator('#weather-hourly .weather-cell')).to_have_count(7)
    expect(page.locator('#weather-hourly .weather-cell').first).to_contain_text('Now')
    expect(page.locator('#weather-days .weather-cell')).to_have_count(7)

    settings.locator('#settings-weather-unit').select_option('imperial')
    expect(page.locator('#weather-current')).to_contain_text('86°F')
    expect(page.locator('#weather-current')).to_contain_text('6 mph')
    settings.locator('#settings-weather-enabled').uncheck()
    expect(weather_tab).to_be_hidden()
    settings.locator('#settings-weather-enabled').check()
    expect(weather_tab).to_be_visible()

    page.evaluate("localStorage.setItem('test-location-denied','true')")
    locate = settings.get_by_role('button', name='Use my location')
    locate.click()
    settings.get_by_role('button', name='Open Windows Location settings').click()
    assert page.evaluate("localStorage.getItem('test-control-settings')") == 'location'
    page.evaluate("localStorage.removeItem('test-location-denied')")
    locate.click()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    page.wait_for_function("JSON.parse(localStorage.getItem('test-weather-location')).name === 'Current location'")
    popup.close()

def test_keyboard_hud(page):
    page.evaluate('window.testShortcut()')
    popup, settings = open_settings(page)
    settings.get_by_role('button', name='HUD', exact=True).click()
    settings.locator('#settings-hud-caps-mark').check()
    settings.locator('#settings-hud-language-mark').check()
    caps = page.locator('#caps-lock-mark')
    language = page.locator('#input-language-mark')
    expect(caps).to_be_hidden()
    expect(language).to_be_hidden()

    def keyboard(**patch):
        page.evaluate("""patch => {
          const before = JSON.parse(localStorage.getItem('test-keyboard') || '{}');
          localStorage.setItem('test-keyboard', JSON.stringify({...before,...patch}));
        }""", patch)

    keyboard(caps=True, layout_count=2)
    expect(page.locator('#notch-live-title')).to_have_text('Caps Lock')
    expect(page.locator('#notch-live-time')).to_have_text('On')
    page.wait_for_function("JSON.parse(sessionStorage.getItem('test-panel-state')).briefReveal === true")
    expect(caps).to_be_visible()
    expect(language).to_have_text('ENG')

    keyboard(layout='00000421', language_code='IND', language_name='Indonesian')
    expect(page.locator('#notch-live-title')).to_have_text('Indonesian')
    expect(language).to_be_hidden()
    expect(language).to_be_visible()
    expect(language).to_have_text('IND')

    page.evaluate('window.testShortcut()')
    keyboard(num=True)
    expect(page.locator('#header-keyboard-hud')).to_have_text('Num Lock · On')
    expect(page.locator('#header-clock')).to_be_hidden()
    settings.locator('#settings-hud-enabled').uncheck()
    expect(settings.locator('#settings-hud-lock-keys')).to_be_disabled()
    expect(page.locator('#header-keyboard-hud')).to_be_hidden()
    expect(page.locator('#header-clock')).to_be_visible()
    page.evaluate('window.testShortcut()')
    expect(caps).to_be_visible()
    settings.locator('#settings-hud-caps-mark').uncheck()
    expect(caps).to_be_hidden()
    popup.close()


def test_lyrics_settings(page):
    def seek(position):
        page.evaluate("""position => {
          const media = JSON.parse(localStorage.getItem('test-current-media'));
          Object.assign(media, {position_ms:position, playback_rate:0.01});
          localStorage.setItem('test-current-media', JSON.stringify(media));
          mediaSnapshot = media;
          mediaSampleAt = Date.now();
          renderLyrics();
        }""", position)

    page.evaluate("""() => {
      const cover = document.createElement('canvas');
      cover.width = cover.height = 2;
      localStorage.setItem('test-current-media', JSON.stringify({
        title:'Fixture track', artist:'Fixture artist', album:'Fixture album', position_ms:8000,
        duration_ms:30000, track_id:'fixture', playing:true,
        artwork:{jpeg:cover.toDataURL('image/jpeg').split(',')[1], accent:'#cd2d1e'}
      }));
    }""")
    page.evaluate('window.testShortcut()')
    popup, settings = open_settings(page)
    settings.get_by_role('button', name='Media', exact=True).click()
    expect(settings.locator('#settings-media-lyrics')).not_to_be_checked()
    settings.locator('#settings-media-lyrics').check()
    expect(settings.get_by_role('status')).to_have_text('Saved')
    page.evaluate('if (open.hidden) window.testShortcut()')
    expect(page.locator('#home-lyrics-toggle')).to_be_visible()
    assert page.evaluate("localStorage.getItem('test-lyrics-lookups')") is None
    page.locator('#home-lyrics-toggle').click()
    home = page.locator('#home-lyrics')
    expect(page.locator('#home-lyrics-toggle')).to_have_attribute('aria-expanded', 'true')
    assert page.evaluate("JSON.parse(localStorage.getItem('test-settings')).home_lyrics") is True
    expect(home.get_by_text('Synced lyrics')).to_be_visible()
    expect(home.get_by_text('First <line>', exact=True)).to_be_visible()
    expect(home.locator('[aria-current="true"]')).to_have_text('Second line')
    assert page.evaluate("JSON.parse(localStorage.getItem('test-lyrics-lookups'))") == [
        {'title':'Fixture track', 'artist':'Fixture artist', 'album':'Fixture album', 'durationMs':30000}
    ]
    seek(18000)
    expect(home.locator('[aria-current="true"]')).to_have_text('Last line')
    seek(8000)
    settings.locator('#settings-closed-song').select_option('both')
    page.evaluate('if (!open.hidden) window.testShortcut()')
    expect(page.locator('#closed-song')).to_contain_text('Fixture track — Fixture artist')
    expect(page.locator('#closed-song')).to_contain_text('Second line')
    page.wait_for_function("JSON.parse(sessionStorage.getItem('test-panel-state')).contentWidth >= 490")
    settings.locator('#settings-lyrics-layout').select_option('inline')
    settings.locator('#settings-lyrics-second').select_option('next')
    settings.locator('#settings-lyrics-size').select_option('large')
    settings.locator('#settings-lyrics-bold').uncheck()
    expect(page.locator('#closed-lyric')).to_contain_text('Second line')
    expect(page.locator('#closed-lyric small')).to_have_text('Last line')
    expect(page.locator('#closed-lyric')).to_have_css('font-size', '14px')
    expect(page.locator('#closed-song .closed-lyrics')).to_be_hidden()
    settings.locator('#settings-lyrics-art-bg').press('End')
    expect(page.locator('#closed-lyric img')).to_be_visible()
    expect(page.locator('#closed-lyric img')).to_have_css('opacity', '0.55')
    settings.locator('#settings-lyrics-second').select_option('none')
    saved_width = "() => JSON.parse(sessionStorage.getItem('test-panel-state')).contentWidth"
    page.wait_for_function(f"() => ({saved_width})() > 500")
    steady = page.evaluate(saved_width)
    seek(18000)
    expect(page.locator('#closed-lyric')).to_have_text('Last line')
    assert page.evaluate(saved_width) == steady

    settings.locator('#settings-lyrics-width').select_option('line')
    page.wait_for_function(f"() => ({saved_width})() < 300")
    seek(26600)
    page.wait_for_function(f"() => ({saved_width})() > 500")
    expect(page.locator('#closed-lyric')).to_have_text('Last line')
    seek(27500)
    expect(page.locator('#closed-lyric')).to_contain_text('Wide text')
    settings.locator('#settings-lyrics-long-lines').select_option('scroll')
    page.wait_for_function(f"() => ({saved_width})() <= 340")
    page.wait_for_function("document.querySelector('#closed-lyric .lyric-scrolling i')?.getAnimations().length === 1")
    page.emulate_media(reduced_motion='reduce')
    expect(page.locator('#closed-lyric .lyric-scrolling')).to_have_count(0)
    page.emulate_media(reduced_motion='no-preference')
    seek(8000)
    expect(page.locator('#closed-lyric')).to_have_text('Second line')
    expect(page.locator('#closed-lyric .lyric-scrolling')).to_have_count(0)
    page.evaluate("""async () => {
      const next = {...mediaSnapshot, title:'Unavailable', track_id:'unavailable'};
      localStorage.setItem('test-current-media', JSON.stringify(next));
      await refreshMedia();
    }""")
    expect(page.locator('#closed-lyric')).to_be_hidden()
    page.evaluate('if (open.hidden) window.testShortcut()')
    expect(home.get_by_text('LRCLIB is unavailable', exact=False)).to_be_visible()
    assert page.evaluate("JSON.parse(localStorage.getItem('test-lyrics-lookups')).length") == 2

    def track(title):
        page.evaluate("""async title => {
          const next = {...mediaSnapshot, title, track_id:title, position_ms:8000};
          localStorage.setItem('test-current-media', JSON.stringify(next));
          await refreshMedia();
        }""", title)

    track('Romanization fixture')
    script = settings.locator('#settings-lyrics-script')
    extra = settings.locator('#settings-lyrics-extra')
    expect(script).to_have_value('original')
    expect(extra).to_have_value('off')
    expect(home.locator('[aria-current="true"]')).to_have_text('안녕하세요')
    extra.select_option('romanized')
    expect(home.locator('[aria-current="true"] small')).to_have_text('annyeonghaseyo')
    settings.locator('#settings-lyrics-layout').select_option('under')
    page.evaluate('if (!open.hidden) window.testShortcut()')
    expect(page.locator('#closed-song .closed-lyrics')).to_have_text('안녕하세요')
    expect(page.locator('#closed-lyric-extra')).to_have_text('annyeonghaseyo')
    page.wait_for_function("JSON.parse(sessionStorage.getItem('test-panel-state')).alertHeight === 56")
    settings.locator('#settings-lyrics-layout').select_option('inline')
    expect(page.locator('#closed-lyric small')).to_have_text('annyeonghaseyo')
    expect(page.locator('#closed-lyric-extra')).to_be_hidden()
    page.wait_for_function("JSON.parse(sessionStorage.getItem('test-panel-state')).alertHeight === 44")
    script.select_option('romanized')
    expect(page.locator('#closed-lyric')).to_have_text('annyeonghaseyo')
    expect(page.locator('#closed-lyric small')).to_be_hidden()
    seek(18000)
    expect(page.locator('#closed-lyric')).to_have_text('English only')

    script.select_option('original')
    page.evaluate('if (open.hidden) window.testShortcut()')
    track('Plain fixture')
    expect(home.get_by_text('Not timed')).to_be_visible()
    expect(home.locator('p small')).to_have_text('ni hao')
    script.select_option('romanized')
    expect(home.locator('div')).to_have_text('ni hao English only')
    expect(home.locator('p small')).to_have_count(0)

    language = settings.locator('#settings-lyrics-translate-to')
    expect(language).to_be_disabled()
    extra.select_option('both')
    expect(language).to_have_value('English')
    expect(language.locator('option')).to_have_count(21)
    expect(home.get_by_text('Choose a local Ollama model', exact=False)).to_be_visible()
    assert page.evaluate("localStorage.getItem('test-lyric-translations')") is None
    popup.evaluate("window.__TAURI__.core.invoke('chat_model', {model:'qwen3:4b'})")
    expect(home.locator('p small')).to_have_text('Hello')
    script.select_option('original')
    expect(home.locator('p small')).to_have_text(['ni hao', 'Hello'])

    track('Romanization fixture')
    expect(home.locator('[aria-current="true"] small')).to_have_text(['annyeonghaseyo', 'Hello there'])
    language.select_option('Indonesian')
    expect(home.get_by_text('Translating lyrics…')).to_be_visible()
    expect(home.locator('[aria-current="true"] small')).to_have_text('annyeonghaseyo')
    language.select_option('English')
    expect(home.locator('[aria-current="true"] small')).to_have_text(['annyeonghaseyo', 'Hello there'])
    page.evaluate('window.testFinishLyricTranslation()')
    language.select_option('Indonesian')
    expect(home.locator('[aria-current="true"] small')).to_have_text(['annyeonghaseyo', '<b>Halo</b>'])
    expect(home.locator('p small b')).to_have_count(0)
    assert page.evaluate("JSON.parse(localStorage.getItem('test-lyric-translations'))") == [
        {'model':'qwen3:4b', 'language':'English', 'lines':['你好', 'English only']},
        {'model':'qwen3:4b', 'language':'English', 'lines':['안녕하세요', 'English only']},
        {'model':'qwen3:4b', 'language':'Indonesian', 'lines':['안녕하세요', 'English only']},
    ]
    settings.locator('#settings-lyrics-layout').select_option('under')
    page.evaluate('if (!open.hidden) window.testShortcut()')
    expect(page.locator('#closed-lyric-extra')).to_have_text('annyeonghaseyo · <b>Halo</b>')
    settings.locator('#settings-lyrics-layout').select_option('inline')
    expect(page.locator('#closed-lyric small')).to_have_text('annyeonghaseyo · <b>Halo</b>')
    script.select_option('romanized')
    expect(page.locator('#closed-lyric small')).to_have_text('<b>Halo</b>')
    extra.select_option('translated')
    expect(page.locator('#closed-lyric small')).to_have_text('<b>Halo</b>')

    page.evaluate('if (open.hidden) window.testShortcut()')
    popup.evaluate("window.__TAURI__.core.invoke('chat_model', {model:'offline'})")
    expect(home.get_by_text('Ollama is unavailable', exact=False)).to_be_visible()
    expect(home.locator('[aria-current="true"]')).to_have_text('annyeonghaseyo')
    expect(home.locator('[aria-current="true"] small')).to_have_count(0)
    assert page.evaluate("JSON.parse(localStorage.getItem('test-buddy-chat')).conversations") == []
    popup.close()


def test_notification_settings(page):
    page.evaluate("""localStorage.setItem('test-notification-history', JSON.stringify([
      {id:'1', source:'timer', title:'One', body:'', created_at_ms:Date.now(), read:false},
      {id:'2', source:'todo', title:'Two', body:'', created_at_ms:Date.now(), read:false}
    ]))""")
    page.evaluate('window.testShortcut()')
    popup, settings = open_settings(page)
    settings.get_by_role('button', name='Notifications', exact=True).click()
    history = settings.locator('#settings-notification-history')
    expect(history).to_be_checked()
    expect(settings.get_by_text('2 notifications kept now')).to_be_visible()
    settings.get_by_role('button', name='Clear', exact=True).click()
    settings.get_by_role('button', name='Cancel', exact=True).click()
    expect(settings.get_by_text('2 notifications kept now')).to_be_visible()
    settings.get_by_role('button', name='Clear', exact=True).click()
    page.evaluate("""() => {
      const history = JSON.parse(localStorage.getItem('test-notification-history'));
      history.push({id:'3', source:'timer', title:'New', body:'', created_at_ms:Date.now(), read:false});
      localStorage.setItem('test-notification-history', JSON.stringify(history));
    }""")
    settings.get_by_role('button', name='Clear 2', exact=True).click()
    expect(settings.get_by_text('1 notification kept now')).to_be_visible()
    assert page.evaluate("JSON.parse(localStorage.getItem('test-notification-history')).map(item => item.id)") == ['3']
    days = settings.locator('#settings-notification_days')
    maximum = settings.locator('#settings-notification_max')
    days.fill('14')
    days.press('Enter')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    maximum.fill('50')
    maximum.press('Enter')
    expect(settings.get_by_role('status')).to_have_text('Saved')
    history.uncheck()
    expect(days).to_be_disabled()
    expect(maximum).to_be_disabled()
    history.check()
    expect(days).to_have_value('14')
    expect(maximum).to_have_value('50')
    popup.close()
    page.evaluate('window.testShortcut()')
    page.locator('[data-page="notifs"]').click()
    expect(page.locator('.nh-retention')).to_have_text('Poni reminders · Last 14 days · Up to 50 entries')


def test_buddy(page):
    page.evaluate('window.testShortcut()')
    popup, settings = open_settings(page)
    settings.get_by_role('button', name='Buddy', exact=True).click()
    settings.locator('#settings-buddy-enabled').check()
    settings.locator('#settings-buddy-character').select_option('dog')
    settings.locator('#settings-buddy-palette').select_option('white')
    settings.locator('#settings-buddy-size').press('End')
    expect(settings.locator('#settings-buddy-size')).to_have_value('120')

    avatar = page.context.new_page()
    avatar.set_viewport_size({'width':160, 'height':160})
    avatar.goto(page.url.rsplit('/', 1)[0] + '/buddy.html')
    body = avatar.locator('body')
    expect(body).to_have_attribute('data-character', 'dog')
    expect(body).to_have_attribute('data-palette', 'white')
    expect(avatar.locator('#buddy-error')).to_be_hidden()
    canvas = avatar.locator('#buddy-scene')
    expect(canvas).to_have_css('width', '120px')
    expect(canvas).to_have_css('height', '120px')
    initial_pixels = canvas.screenshot(omit_background=True)
    assert len(initial_pixels) > 1500
    with avatar.expect_popup() as chat_opened:
        avatar.get_by_role('button', name='Chat with Buddy').click()
    bubble = chat_opened.value
    prompt = bubble.get_by_role('textbox', name='Message')
    expect(prompt).to_be_disabled()
    expect(bubble.get_by_role('status')).to_contain_text('Ollama model')
    page.evaluate("window.__TAURI__.core.invoke('chat_model', {model:'qwen3:4b'})")
    expect(prompt).to_be_enabled()
    expect(bubble.get_by_role('status')).to_have_text('Woof! Ask me anything.')
    prompt.fill('offline')
    prompt.press('Enter')
    expect(bubble.get_by_role('status')).to_contain_text('Ollama is unavailable')
    expect(prompt).to_have_value('offline')
    prompt.fill('Hello Buddy')
    prompt.press('Enter')
    expect(bubble.get_by_role('status')).to_have_text('<b>Answer</b> to Hello Buddy')
    expect(bubble.locator('#reply b')).to_have_count(0)
    with bubble.expect_event('close'):
        bubble.get_by_role('button', name='Continue in AI Chat').click()
    chat_tab = page.locator('#page-chat')
    expect(chat_tab.get_by_role('log')).to_contain_text('Hello Buddy')
    chat_tab.get_by_role('textbox', name='Message').fill('From the notch')
    chat_tab.get_by_role('button', name='Send').click()
    expect(chat_tab.get_by_role('log')).to_contain_text('From the notch')
    with avatar.expect_popup() as reopened:
        avatar.get_by_role('button', name='Chat with Buddy').click()
    bubble = reopened.value
    expect(bubble.get_by_role('status')).to_have_text('<b>Answer</b> to From the notch')
    with bubble.expect_event('close'):
        bubble.get_by_role('textbox', name='Message').press('Escape')
    avatar.evaluate("window.testBuddyFrame({visible:true,x:120,y:80,sleeping:true,music:false})")
    expect(avatar.locator('#buddy-sleep')).to_be_visible()
    settings.locator('#settings-buddy-character').select_option('owl')
    expect(body).to_have_attribute('data-character', 'owl')
    assert canvas.screenshot(omit_background=True) != initial_pixels
    settings.locator('#settings-buddy-side').select_option('free')
    expect(settings.locator('#settings-buddy-auto-hide')).to_be_disabled()
    expect(avatar.get_by_role('button', name='Move Buddy')).to_be_visible()
    avatar.mouse.move(75, 80)
    avatar.mouse.down()
    avatar.mouse.move(105, 108, steps=5)
    avatar.mouse.up()
    avatar.wait_for_function("JSON.parse(localStorage.getItem('test-buddy-actions')).slice(-2).join(',') === 'start,finish'")
    settings.locator('#settings-buddy-opacity').press('Home')
    expect(canvas).to_have_css('opacity', '0.2')
    settings.locator('#settings-buddy-character').select_option('image')
    expect(settings.get_by_text('idle.gif')).to_be_visible()
    expect(body).to_have_attribute('data-character', 'image')
    photo = avatar.locator('#buddy-picture')
    expect(photo).to_be_visible()
    expect(canvas).to_be_hidden()
    avatar.wait_for_function("document.querySelector('#buddy-picture').naturalWidth === 1")
    expect(photo).to_have_css('opacity', '0.2')
    initial_url = photo.get_attribute('src')
    settings.get_by_role('button', name='Choose while it dozes (optional)', exact=True).click()
    expect(settings.get_by_text('sleep.gif')).to_be_visible()
    expect(photo).not_to_have_attribute('src', initial_url)
    sleeping_url = photo.get_attribute('src')
    avatar.evaluate("window.testBuddyFrame({visible:true,x:120,y:80,sleeping:false,music:false})")
    expect(photo).not_to_have_attribute('src', sleeping_url)
    avatar.evaluate("window.testBuddyFrame({visible:true,x:120,y:80,sleeping:true,music:false})")
    expect(avatar.locator('#buddy-sleep')).to_be_visible()
    expect(photo).to_have_attribute('src', sleeping_url)
    avatar.evaluate("window.testBuddyFrame({visible:true,x:120,y:80,sleeping:false,music:false})")
    prior_idle_url = photo.get_attribute('src')
    settings.get_by_role('button', name='Choose while it talks (optional)', exact=True).click()
    expect(settings.get_by_text('talk.gif')).to_be_visible()
    expect(photo).not_to_have_attribute('src', prior_idle_url)
    new_idle_url = photo.get_attribute('src')
    avatar.evaluate("window.testBuddyFrame({visible:true,x:120,y:80,sleeping:false,thinking:true,talking:true})")
    expect(photo).not_to_have_attribute('src', new_idle_url)
    expect(photo).to_have_class('thinking')
    talking_url = photo.get_attribute('src')
    avatar.evaluate("window.testBuddyFrame({visible:true,x:120,y:80,sleeping:false,thinking:false,talking:true})")
    expect(photo).to_have_attribute('src', talking_url)
    expect(photo).to_have_class('')
    avatar.evaluate("window.testBuddyFrame({visible:true,x:120,y:80,sleeping:false,talking:false})")
    expect(photo).to_have_attribute('src', new_idle_url)
    settings.get_by_role('button', name='Remove picture', exact=True).click()
    expect(body).to_have_attribute('data-character', 'cat')
    expect(photo).to_be_hidden()
    expect(canvas).to_be_visible()
    settings.locator('#settings-buddy-chat').uncheck()
    settings.locator('#settings-buddy-enabled').uncheck()
    expect(avatar.get_by_role('button', name='Move Buddy')).to_be_hidden()
    avatar.close()
    popup.close()


def main():
    root = Path(__file__).resolve().parents[1]
    handler = partial(SimpleHTTPRequestHandler, directory=str(root / 'src'))
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as playwright:
                executable = which('chromium') or which('chromium-browser') or which('google-chrome')
                options = {'executable_path': executable} if executable else {}
                browser = playwright.chromium.launch(headless=True,
                    args=['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'], **options)
                for scenario in [test_settings, test_closed_poni, test_weather_settings, test_keyboard_hud, test_lyrics_settings, test_notification_settings, test_buddy]:
                    context = browser.new_context(viewport={'width': 900, 'height': 600}, locale='en-US', timezone_id='UTC')
                    context.set_default_timeout(7000)
                    errors = []
                    context.on('page', lambda page: page.on('pageerror', lambda error: errors.append(str(error))))
                    context.add_init_script(FIXTURE)
                    page = context.new_page()
                    page.goto(f'http://127.0.0.1:{server.server_port}/index.html')
                    scenario(page)
                    assert not errors, errors
                    context.close()
                browser.close()
        finally:
            server.shutdown()


if __name__ == '__main__':
    main()
