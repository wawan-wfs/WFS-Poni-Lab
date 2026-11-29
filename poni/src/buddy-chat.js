(() => {
  const {core, event} = window.__TAURI__;
  const reply = document.querySelector('#reply');
  const prompt = document.querySelector('input');
  const send = document.querySelector('#send');
  const expand = document.querySelector('#continue');
  const settingsButton = document.querySelector('#settings');
  let chat;
  let settings;
  let view;
  let sending = false;
  let commandError = '';
  let timer;

  function updateChat(next) {
    if (!chat || (next.revision ?? 0) >= (chat.revision ?? 0)) chat = next;
  }

  function render() {
    const notchOn = settings?.panel?.enabled !== false;
    const pending = sending || view?.thinking;
    const ready = notchOn && Boolean(chat?.model);
    const active = chat?.conversations.find(item => item.id === chat.active);
    const last = active?.messages.findLast(entry => entry.role === 'assistant');
    const greeting = {cat:'Meow', dog:'Woof', owl:'Hoo hoo'}[settings?.buddy?.character] || 'Meow';
    const name = settings?.user_name?.trim();
    let kind = 'hint';
    let message = 'Loading…';
    if (commandError) {
      message = commandError;
      kind = 'error';
    } else if (!notchOn) {
      message = 'Turn on Show Poni in Settings → General to talk to Buddy.';
    } else if (chat && !ready) {
      message = 'Set an installed Ollama model in AI Chat to talk to Buddy.';
    } else if (pending) {
      message = 'Thinking…';
    } else if (last) {
      message = last.content;
      kind = 'answer';
    } else if (ready) {
      message = `${greeting}${name ? ', ' + name : ''}! Ask me anything.`;
    }
    if (reply.textContent !== message) {
      reply.textContent = message;
      reply.scrollTop = 0;
    }
    reply.dataset.kind = kind;
    prompt.disabled = !ready || Boolean(pending);
    send.disabled = prompt.disabled || !prompt.value.trim();
    expand.disabled = !notchOn || settings?.hidden_modules?.includes('chat');
    settingsButton.hidden = notchOn;
    if (view) {
      document.body.dataset.tail = view.tail_right ? 'right' : 'left';
      document.body.style.setProperty('--tail-y', view.tail_y + 'px');
    }
  }

  function touch() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (sending || view?.thinking || document.querySelector('main:hover')
          || (document.hasFocus() && document.activeElement === prompt)) touch();
      else void close();
    }, 30_000);
  }

  async function close() {
    clearTimeout(timer);
    try { await core.invoke('close_buddy_chat'); }
    catch (error) { commandError = String(error); render(); }
  }

  function open(next) {
    view = next;
    commandError = '';
    render();
    if (!prompt.disabled) prompt.focus();
    touch();
  }

  async function handOff(command, args) {
    try {
      await core.invoke(command, args);
      await close();
    } catch (error) {
      commandError = String(error);
      render();
    }
  }

  document.querySelector('#close').addEventListener('click', () => void close());
  expand.addEventListener('click', () => void handOff('show_poni_module', {module:'chat'}));
  settingsButton.addEventListener('click', () => void handOff('open_poni_settings'));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing) void close();
  });
  document.querySelector('main').addEventListener('pointermove', touch);
  prompt.addEventListener('input', () => { touch(); render(); });
  document.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();
    if (send.disabled) return;
    const text = prompt.value.trim();
    sending = true;
    commandError = '';
    render();
    try {
      updateChat(await core.invoke('chat_send', {conversationId:chat.active, prompt:text}));
      prompt.value = '';
    } catch (error) {
      commandError = String(error);
    } finally {
      sending = false;
      render();
      if (!prompt.disabled && document.hasFocus()) prompt.focus();
      touch();
    }
  });

  async function initialize() {
    let receivedView = false;
    let receivedSettings = false;
    await event.listen('poni-chat-changed', ({payload}) => { updateChat(payload); render(); });
    await event.listen('poni-buddy-chat-open', ({payload}) => { receivedView = true; open(payload); });
    await event.listen('poni-buddy-chat-view', ({payload}) => { receivedView = true; view = payload; render(); });
    await event.listen('poni-settings-changed', ({payload}) => { receivedSettings = true; settings = payload; render(); });
    const [initialChat, initialSettings, initialView] = await Promise.all([
      core.invoke('chat_state'), core.invoke('get_poni_settings'), core.invoke('buddy_chat_view'),
    ]);
    updateChat(initialChat);
    if (!receivedSettings) settings = initialSettings;
    if (!receivedView && initialView) open(initialView);
    else {
      render();
      if (view && document.hasFocus() && !prompt.disabled) prompt.focus();
    }
  }

  render();
  void initialize().catch(error => { commandError = String(error); render(); });
})();
