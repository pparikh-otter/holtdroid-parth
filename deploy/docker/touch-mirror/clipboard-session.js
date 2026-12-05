(() => {
function mount(path) {
  const session = path.match(/^\/session\/([\w-]+)\/([\w-]+)\/?$/)
  if (!session) return;

  const api = '/s/' + session[1] + '/' + session[2] + '/v1';
  const lifecycle = new AbortController();
  const control = document.createElement('div');
  const root = control.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      :host{position:fixed;right:1rem;top:1rem;z-index:9999;color:#f8fafc;font:14px system-ui}
      button,textarea{font:inherit}
      button{cursor:pointer;border:1px solid #444c5e;border-radius:7px;background:#202636;color:inherit;padding:.5rem .75rem}
      button:disabled{cursor:wait;opacity:.6}
      section{margin-top:.4rem;width:min(21rem,calc(100vw - 3rem));padding:.75rem;background:#141923;border:1px solid #444c5e;border-radius:9px;box-shadow:0 10px 28px #0008}
      label,textarea{display:block}
      textarea{box-sizing:border-box;width:100%;min-height:6rem;margin:.4rem 0 .6rem;padding:.6rem;border:1px solid #444c5e;border-radius:6px;background:#0c1018;color:inherit}
      p{margin:.55rem 0 0;line-height:1.4;color:#d5dcea}
      button[aria-pressed="true"]{border-color:#5ee0a3;background:#184b39}
      #mirror-status:not(:empty){margin-top:.35rem;padding:.25rem .5rem;background:#141923;border-radius:5px;text-align:right}
    </style>
    <button type="button" id="toggle" aria-expanded="false" aria-controls="panel">Phone clipboard</button>
    <button type="button" id="mirror" aria-pressed="false">Mirror touches</button>
    <p id="mirror-status" role="status"></p>
    <section id="panel" hidden>
      <label for="text">Clipboard text</label>
      <textarea id="text" autocomplete="off" spellcheck="false" placeholder="Paste your text here"></textarea>
      <button type="button" id="send">Paste into phone</button>
      <button type="button" id="read">Get from phone</button>
      <p id="status" role="status">Tap a text field on the phone before pasting.</p>
    </section>`;

  const toggle = root.querySelector('#toggle');
  const panel = root.querySelector('#panel');
  const text = root.querySelector('#text');
  const send = root.querySelector('#send');
  const read = root.querySelector('#read');
  const status = root.querySelector('#status');

  const show = (open) => {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) text.focus();
  };

  const request = async (path, body) => {
    const options = body === undefined ? { cache: 'no-store' } : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    };
    const response = await fetch(api + path, options);
    if (!response.ok) throw new Error('The phone is unavailable. Check that the session is ready.');
    if (response.status !== 204) return response.json();
  };

  async function paste(value) {
    if (!value) {
      show(true);
      status.textContent = 'Paste your text into the box first.';
      return;
    }
    send.disabled = true;
    try {
      await request('/device/input', { kind: 'text', text: value });
      text.value = '';
      status.textContent = 'Paste sent to the Android text field.';
    } catch (error) {
      show(true);
      status.textContent = error.message;
    } finally {
      send.disabled = false;
    }
  }

  toggle.onclick = () => show(panel.hidden);
  send.onclick = () => paste(text.value);
  read.onclick = async () => {
    read.disabled = true;
    try {
      const clipboard = await request('/clipboard');
      text.value = clipboard.text;
      text.focus();
      text.select();
      status.textContent = clipboard.text ? 'Use your browser’s copy shortcut to copy the selected text.' : 'The phone clipboard is empty.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      read.disabled = false;
    }
  };

  window.addEventListener('keydown', (event) => {
    if (!(event.target instanceof HTMLCanvasElement) || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'v') return;
    event.stopImmediatePropagation();
    if (!navigator.clipboard?.readText) return;
    event.preventDefault();
    navigator.clipboard.readText().then(paste, () => show(true));
  }, { capture: true, signal: lifecycle.signal });

  window.addEventListener('paste', (event) => {
    if (!(event.target instanceof HTMLCanvasElement)) return;
    event.preventDefault();
    void paste(event.clipboardData?.getData('text/plain'));
  }, { capture: true, signal: lifecycle.signal });

  const mirror = root.querySelector('#mirror');
  const mirrorStatus = root.querySelector('#mirror-status');
  let mirroring = false;
  let gesture;
  let queue = Promise.resolve();

  async function relayGesture(gesture) {
    const response = await fetch('http://127.0.0.1:8083/mirror', {
      method: 'POST', credentials: 'omit', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: session[2], peer: new URLSearchParams(location.search).get("mirror-peer"), gesture }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not reach the other phones.');
    return result;
  }

  mirror.onclick = async () => {
    mirroring = !mirroring;
    gesture = undefined;
    mirror.setAttribute('aria-pressed', String(mirroring));
    mirrorStatus.textContent = mirroring ? 'Looking for the other phone…' : '';
    if (!mirroring) return;
    try {
      const { targets } = await relayGesture();
      if (!mirroring) return;
      mirrorStatus.textContent = targets
        ? 'On. Tap or swipe on this phone.'
        : 'On. Waiting for another phone to be ready.';
    } catch {
      if (mirroring) mirrorStatus.textContent = 'Could not check the other phones.';
    }
  };

  function position(event, rect) {
    const clamp = (number) => Math.max(0, Math.min(1, number));
    return {
      x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height),
    };
  }

  window.addEventListener('pointerdown', (event) => {
    if (!mirroring || location.pathname !== session[0] || !event.isPrimary || event.button !== 0) return;
    if (!(event.target instanceof HTMLCanvasElement) || event.target.getAttribute('aria-label') !== 'Device screen') return;
    const rect = event.target.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    event.target.setPointerCapture(event.pointerId);
    gesture = { id: event.pointerId, rect, from: position(event, rect), started: event.timeStamp };
  }, { capture: true, signal: lifecycle.signal });

  window.addEventListener('pointermove', (event) => {
    if (gesture?.id === event.pointerId) event.stopImmediatePropagation();
  }, { capture: true, signal: lifecycle.signal });

  window.addEventListener('pointercancel', (event) => {
    if (gesture?.id !== event.pointerId) return;
    gesture = undefined;
    event.stopImmediatePropagation();
  }, { capture: true, signal: lifecycle.signal });

  window.addEventListener('pointerup', (event) => {
    if (!mirroring || gesture?.id !== event.pointerId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const { from, started, rect } = gesture;
    gesture = undefined;
    const to = position(event, rect);
    const distance = Math.hypot((to.x - from.x) * rect.width, (to.y - from.y) * rect.height);
    const durationMs = Math.round(Math.max(70, Math.min(10000, event.timeStamp - started)));
    const kind = distance >= 9 ? 'swipe' : durationMs >= 500 ? 'long-press' : 'tap';
    queue = queue.then(async () => {
      if (!mirroring || location.pathname !== session[0]) return;
      mirrorStatus.textContent = 'Mirroring…';
      const { targets, delivered } = await relayGesture({
        kind, x: from.x, y: from.y, x2: to.x, y2: to.y, durationMs,
      });
      if (!mirroring) return;
      if (!targets) {
        mirrorStatus.textContent = 'On. Waiting for another phone to be ready.';
      } else if (delivered === targets) {
        mirrorStatus.textContent = `Mirrored ${kind} to ${delivered} other phone${delivered === 1 ? '' : 's'}.`;
      } else {
        mirrorStatus.textContent = `Delivered to ${delivered} of ${targets} phones. Check that the other phones are ready.`;
      }
    }).catch(() => {
      if (mirroring) mirrorStatus.textContent = 'Could not mirror the gesture. Check the other phone.';
    });
  }, { capture: true, signal: lifecycle.signal });

  document.body.append(control);
  return () => {
    mirroring = false;
    lifecycle.abort();
    control.remove();
  };
}

let activePath;
let unmount;
function update() {
  if (activePath === location.pathname) return;
  unmount?.();
  activePath = location.pathname;
  unmount = mount(activePath);
}
update();
const observer = new MutationObserver(update);
observer.observe(document.getElementById('root') || document.body, { childList: true, subtree: true });
window.addEventListener('popstate', update);
})();
