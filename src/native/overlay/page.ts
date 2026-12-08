/**
 * zz: the overlay page, loaded as a data: URL into the overlay window
 *
 * Plain DOM: rows are kept by user id and only their classes change, so
 * speaking on and off does not reload avatars. Talks to the main process
 * through src/overlayPreload.ts (window.overlay).
 */
export const OVERLAY_PAGE = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  :root {
    --bg: rgba(14, 15, 18, 0.72);
    --bg-strong: rgba(14, 15, 18, 0.9);
    --text: #f2f2f4;
    --muted: #9a9ca5;
    --speaking: #46c46e;
    --danger: #ef5b5b;
    --accent: #f0a83a;
  }
  html, body {
    margin: 0;
    background: transparent;
    overflow: hidden;
    user-select: none;
    font: 13px/1.2 "Segoe UI", system-ui, sans-serif;
    color: var(--text);
  }
  #root {
    display: inline-flex;
    flex-direction: column;
    gap: 4px;
    padding: 6px;
    min-width: 0;
  }
  .bar {
    display: none;
    align-items: center;
    gap: 4px;
    padding: 4px;
    border-radius: 10px;
    min-width: 200px;
    background: var(--bg-strong);
    -webkit-app-region: drag;
  }
  body.interactive .bar { display: flex; }
  body.interactive #root {
    outline: 1px dashed rgba(240, 168, 58, 0.6);
    border-radius: 12px;
  }
  .bar .title {
    flex: 1;
    padding-inline: 6px;
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .bar button {
    -webkit-app-region: no-drag;
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: 8px;
    background: rgba(255, 255, 255, 0.08);
    color: var(--text);
    cursor: pointer;
    display: grid;
    place-items: center;
    padding: 0;
  }
  .bar button:hover { background: rgba(255, 255, 255, 0.16); }
  .bar button.on { background: rgba(239, 91, 91, 0.25); color: var(--danger); }
  .bar button.leave { color: var(--danger); }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 10px 3px 3px;
    border-radius: 999px;
    background: var(--bg);
    width: max-content;
    max-width: 240px;
    opacity: 0.75;
    transition: opacity 120ms;
  }
  .row.speaking { opacity: 1; }
  body.speaking-only .row:not(.speaking) { display: none; }
  body.interactive .row:not(.speaking) { display: flex; }
  .avatar {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    object-fit: cover;
    flex: none;
    background: #2a2c33;
    box-shadow: 0 0 0 2px transparent;
    transition: box-shadow 80ms;
  }
  .row.speaking .avatar { box-shadow: 0 0 0 2px var(--speaking); }
  .name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
  }
  .icons { display: flex; gap: 2px; color: var(--danger); }
  .icons > span { display: none; }
  .icons svg { width: 14px; height: 14px; display: block; }
  .row.muted:not(.deafened) .mic { display: block; }
  .row.deafened .headset { display: block; }
  .live {
    display: none;
    font-size: 9px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: #fff;
    background: #e5484d;
    padding: 1px 5px;
    border-radius: 4px;
  }
  .row.streaming .live { display: inline-block; }
  .hint {
    display: none;
    font-size: 11px;
    color: var(--muted);
    padding: 2px 6px;
  }
  body.interactive .hint { display: block; white-space: nowrap; }
</style>
</head>
<body>
<div id="root">
  <div class="bar">
    <span class="title"></span>
    <button data-action="mute" title="Mute"></button>
    <button data-action="deafen" title="Deafen"></button>
    <button data-action="leave" class="leave" title="Leave"></button>
  </div>
  <div id="rows"></div>
  <div class="hint"></div>
</div>
<script>
  const ICONS = {
    mic: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"/></svg>',
    micOff: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 11h-2c0 .74-.16 1.43-.43 2.05l1.47 1.47A6.9 6.9 0 0 0 19 11Zm-4 .17V5a3 3 0 0 0-5.94-.6L15 10.34v.83ZM4.27 3 3 4.27l6 6V11a3 3 0 0 0 4.6 2.54l1.53 1.53A5 5 0 0 1 7 11H5a7 7 0 0 0 6 6.92V21h2v-3.08a6.9 6.9 0 0 0 3.32-1.35L19.73 20 21 18.73 4.27 3Z"/></svg>',
    headset: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3a9 9 0 0 0-9 9v7a2 2 0 0 0 2 2h3v-8H5v-1a7 7 0 0 1 14 0v1h-3v8h3a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9Z"/></svg>',
    headsetOff: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3.27 2 2 3.27l2.1 2.1A8.96 8.96 0 0 0 3 12v7a2 2 0 0 0 2 2h3v-8H5v-1c0-1.25.33-2.42.9-3.43L16 18.73V21h3c.2 0 .39-.03.57-.09L20.73 22 22 20.73 3.27 2ZM12 5a7 7 0 0 1 7 7v1h-3v1.17l5 5V12A9 9 0 0 0 7.5 4.2l1.46 1.46A6.96 6.96 0 0 1 12 5Z"/></svg>',
    leave: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85a1 1 0 0 1-1.41-.02L.29 13.08a1 1 0 0 1 0-1.41C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67a1 1 0 0 1 0 1.41l-2.48 2.47a1 1 0 0 1-1.41.02 11.3 11.3 0 0 0-2.66-1.85 1 1 0 0 1-.56-.9v-3.1A15 15 0 0 0 12 9Z"/></svg>',
  };

  const rowsEl = document.getElementById("rows");
  const rows = new Map();
  const bar = document.querySelector(".bar");
  const buttons = {
    mute: bar.querySelector('[data-action="mute"]'),
    deafen: bar.querySelector('[data-action="deafen"]'),
    leave: bar.querySelector('[data-action="leave"]'),
  };
  buttons.leave.innerHTML = ICONS.leave;
  for (const [action, button] of Object.entries(buttons)) {
    button.addEventListener("click", () => window.overlay.action(action));
  }

  function row(member) {
    let el = rows.get(member.id);
    if (!el) {
      el = document.createElement("div");
      el.className = "row";
      el.innerHTML =
        '<img class="avatar" alt="" draggable="false">' +
        '<span class="name"></span>' +
        '<span class="icons"><span class="mic">' + ICONS.micOff + '</span>' +
        '<span class="headset">' + ICONS.headsetOff + '</span></span>' +
        '<span class="live">LIVE</span>';
      el.querySelector(".avatar").addEventListener("error", (e) => {
        e.target.removeAttribute("src");
      });
      rows.set(member.id, el);
    }
    const img = el.querySelector(".avatar");
    if (member.avatar && img.dataset.src !== member.avatar) {
      img.dataset.src = member.avatar;
      img.src = member.avatar;
    }
    el.querySelector(".name").textContent = member.name;
    el.classList.toggle("speaking", !!member.speaking);
    el.classList.toggle("muted", !!member.muted);
    el.classList.toggle("deafened", !!member.deafened);
    el.classList.toggle("streaming", !!member.streaming);
    return el;
  }

  function render(state) {
    if (!state) return;
    document.body.classList.toggle("interactive", !!state.interactive);
    document.body.classList.toggle("speaking-only", !!state.speakingOnly);
    bar.querySelector(".title").textContent = state.channel || "";
    buttons.mute.innerHTML = state.muted ? ICONS.micOff : ICONS.mic;
    buttons.mute.classList.toggle("on", !!state.muted);
    buttons.mute.title = state.labels?.mute || "Mute";
    buttons.deafen.innerHTML = state.deafened ? ICONS.headsetOff : ICONS.headset;
    buttons.deafen.classList.toggle("on", !!state.deafened);
    buttons.deafen.title = state.labels?.deafen || "Deafen";
    buttons.leave.title = state.labels?.leave || "Leave";
    document.querySelector(".hint").textContent = state.labels?.hint || "";

    const seen = new Set();
    let previous = null;
    for (const member of state.members || []) {
      seen.add(member.id);
      const el = row(member);
      const next = previous ? previous.nextSibling : rowsEl.firstChild;
      if (next !== el) rowsEl.insertBefore(el, next);
      previous = el;
    }
    for (const [id, el] of rows) {
      if (!seen.has(id)) {
        el.remove();
        rows.delete(id);
      }
    }
  }

  window.overlay.onState(render);

  // the window follows the size of the content, so clicks next to it reach
  // the game even while the overlay takes the mouse
  const root = document.getElementById("root");
  new ResizeObserver(() => {
    const rect = root.getBoundingClientRect();
    window.overlay.size(Math.ceil(rect.width), Math.ceil(rect.height));
  }).observe(root);

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") window.overlay.action("unlock");
  });
</script>
</body>
</html>`;
