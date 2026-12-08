// eslint-disable-next-line import/no-unresolved -- vite ?inline
import cyrillic from "@fontsource-variable/onest/files/onest-cyrillic-wght-normal.woff2?inline";
// eslint-disable-next-line import/no-unresolved -- vite ?inline
import latin from "@fontsource-variable/onest/files/onest-latin-wght-normal.woff2?inline";

/**
 * zz: the overlay page, loaded as a data: URL into the overlay window
 * (GameOverlay* artboards of the redesign canvas)
 *
 * Plain DOM: rows are kept by user id and only their classes change, so
 * speaking on and off does not reload avatars. Talks to the main process
 * through src/overlayPreload.ts (window.overlay).
 */

const ICON = {
  signal:
    '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#46c46e" stroke-width="2.6" stroke-linecap="round"><path d="M2 20h.01M7 20v-4M12 20v-8M17 20V8M22 4v16"/></svg>',
  micOff:
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 9v3a3 3 0 0 0 5.1 2.1M15 9.3V5a3 3 0 0 0-5.9-.7M19 11a7 7 0 0 1-1.2 3.9M5 11a7 7 0 0 0 11 5.7M12 19v3M3 3l18 18"/></svg>',
  headsetOff:
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a9 9 0 0 1 14.5-7.1M21 12v6M21 19a2 2 0 0 1-2 2h-1v-6h3zM3 19a2 2 0 0 0 2 2h1v-6H3zM3 3l18 18"/></svg>',
  mic: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4"/></svg>',
  headset:
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1v-6h3zM3 19a2 2 0 0 0 2 2h1v-6H3z"/></svg>',
  leave:
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 15c5-5 13-5 18 0l-2 3-4-1.5V14a10 10 0 0 0-6 0v2.5L5 18z"/></svg>',
  grip: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="#7e838d"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
  gear: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
};

const STYLE = `
@font-face {
  font-family: Onest;
  font-weight: 100 900;
  src: url(${latin}) format("woff2");
  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;
}
@font-face {
  font-family: Onest;
  font-weight: 100 900;
  src: url(${cyrillic}) format("woff2");
  unicode-range: U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116;
}
html, body {
  margin: 0;
  background: transparent;
  overflow: hidden;
  user-select: none;
  font: 13px/1.2 Onest, "Segoe UI", system-ui, sans-serif;
  color: #ecedef;
  -webkit-font-smoothing: antialiased;
}
button, input { font-family: inherit; }
#root {
  display: inline-flex;
  padding: 6px;
  --silent: 0.55;
  --speaking: 0.85;
  --av: 28px;
  --chip: 26px;
  --chip-font: 13px;
}
#root.small { --av: 20px; --chip: 22px; --chip-font: 12px; }
#root.interactive #passive, #root:not(.interactive) #control { display: none; }

/* in game: see-through list (GameOverlay, GameOverlayStates) */
#passive { display: flex; flex-direction: column; gap: 10px; padding: 4px; }
#rows { display: flex; flex-direction: column; gap: 10px; }
.head {
  display: flex; align-items: center; gap: 6px;
  height: 22px; padding: 0 8px; border-radius: 6px;
  background: rgba(11, 12, 14, 0.72);
  width: max-content;
  font-size: 11px; font-weight: 600; color: #a9adb6;
  opacity: var(--silent);
}
.row { display: flex; align-items: center; gap: 8px; opacity: var(--silent); }
.row.speaking { opacity: var(--speaking); }
#root.speaking-only .row:not(.speaking) { display: none; }
.avatar {
  display: block; flex: none;
  width: var(--av); height: var(--av);
  border-radius: 50%; object-fit: cover;
  background: #2a2c33;
  box-shadow: 0 0 0 2px #0b0c0e;
}
.speaking > .avatar { box-shadow: 0 0 0 2px #0b0c0e, 0 0 0 4px #46c46e; }
.chip {
  height: var(--chip);
  display: flex; align-items: center; gap: 6px;
  padding: 0 9px; border-radius: 7px;
  background: rgba(11, 12, 14, 0.72);
  font-size: var(--chip-font); font-weight: 500; color: #b4b8c0;
  white-space: nowrap; max-width: 220px;
}
.speaking > .chip { background: rgba(11, 12, 14, 0.82); font-weight: 600; color: #fff; }
.chip .name { overflow: hidden; text-overflow: ellipsis; }
.chip.empty { display: none; }
.state { display: none; width: 13px; height: 13px; color: #f05252; flex: none; }
.state svg { width: 13px; height: 13px; display: block; }
.muted:not(.deafened) .state.mic, .deafened .state.headset { display: block; }
.live {
  display: none;
  font-size: 9px; font-weight: 700; letter-spacing: 0.04em;
  color: #fff; background: #e5484d;
  padding: 2px 5px; border-radius: 4px;
}
.streaming .live { display: inline-block; }
.warning {
  display: none; align-items: center; gap: 6px;
  height: 26px; margin-top: 4px; padding: 0 9px; border-radius: 7px;
  background: rgba(58, 22, 24, 0.9);
  width: max-content;
  font-size: 12px; font-weight: 600; color: #ff9b9b;
  opacity: var(--speaking);
}
.warning.on { display: flex; }
.warning svg { width: 13px; height: 13px; display: block; }

/* the hotkey: the opaque card and its settings (GameOverlayQuick) */
#control { display: flex; gap: 12px; align-items: flex-start; }
#control > .col { display: flex; flex-direction: column; gap: 8px; }
.card {
  width: 264px; border-radius: 12px; overflow: hidden;
  background: rgba(18, 19, 22, 0.96);
  box-shadow: 0 0 0 1px #2a2d33;
}
.card-head {
  height: 48px; box-sizing: border-box;
  display: flex; align-items: center; gap: 8px;
  padding: 0 6px 0 8px;
  border-bottom: 1px solid #1f2126;
  -webkit-app-region: drag; cursor: move;
}
.card-head .titles { display: flex; flex-direction: column; min-width: 0; flex-grow: 1; }
.card-head .title { font-size: 13px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-head .sub { font-size: 11px; color: #7e838d; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-head .sub:empty { display: none; }
.gear {
  -webkit-app-region: no-drag;
  width: 32px; height: 32px; flex: none;
  border-radius: 8px; border: 0;
  background: transparent; color: #a9adb6;
  display: flex; align-items: center; justify-content: center;
  cursor: pointer;
}
.gear:hover { background: #23252b; }
.gear.open { background: #2a2416; color: #f5b544; }
.list { display: flex; flex-direction: column; gap: 2px; padding: 6px; }
.item {
  display: flex; align-items: center; gap: 10px;
  height: 36px; padding: 0 8px; border-radius: 8px;
}
.item .avatar { width: 24px; height: 24px; box-shadow: none; }
.item.speaking .avatar { box-shadow: 0 0 0 2px #121316, 0 0 0 4px #46c46e; }
.item .name { font-size: 13px; color: #a9adb6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.item.speaking .name { color: #ecedef; font-weight: 600; }
.item .end { margin-left: auto; display: flex; align-items: center; gap: 6px; }
.item .state { width: 14px; height: 14px; }
.item .state svg { width: 14px; height: 14px; }
.item .you { display: none; font-size: 11px; color: #7e838d; }
.item.self .you { display: inline; }
.buttons {
  display: flex; align-items: center; gap: 6px;
  padding: 8px; border-top: 1px solid #1f2126;
}
.buttons button {
  width: 40px; height: 40px; flex: none;
  border-radius: 10px; border: 0;
  background: #23252b; color: #ecedef;
  display: flex; align-items: center; justify-content: center;
  cursor: pointer;
}
.buttons button svg { width: 18px; height: 18px; display: block; }
.buttons button:hover { background: #2c2f36; }
.buttons button.off { background: #2a1b1d; color: #f05252; }
.buttons .leave { margin-left: auto; background: #e5484d; color: #fff; }
.buttons .leave:hover { background: #f05252; }
.hint {
  display: flex; align-items: center; gap: 6px;
  height: 26px; padding: 0 8px; border-radius: 7px;
  background: rgba(11, 12, 14, 0.82);
  width: max-content;
  font-size: 12px; color: #a9adb6;
}
kbd {
  font: inherit; font-size: 11px; font-weight: 600; color: #ecedef;
  padding: 1px 6px; border-radius: 4px;
  background: #23252b; border: 1px solid #2a2d33;
}
.pop {
  display: none;
  width: 296px; box-sizing: border-box;
  padding: 14px; border-radius: 12px;
  background: rgba(18, 19, 22, 0.98);
  box-shadow: 0 0 0 1px #2a2d33;
  flex-direction: column; gap: 14px;
}
.pop.open { display: flex; }
.pop h2 { margin: 0; font-size: 14px; font-weight: 600; }
.field { display: flex; flex-direction: column; gap: 6px; }
.field-label {
  display: flex; justify-content: space-between;
  font-size: 11px; font-weight: 700; letter-spacing: 0.06em;
  text-transform: uppercase; color: #7e838d;
}
.field-label b { color: #ecedef; font-weight: 600; letter-spacing: 0; }
.seg {
  display: grid; gap: 2px; padding: 2px;
  border-radius: 8px; background: #0e0f12; border: 1px solid #2a2d33;
}
.seg button {
  height: 30px; border: 0; border-radius: 6px;
  background: transparent; color: #a9adb6;
  font-size: 12px; font-weight: 500; white-space: nowrap;
  cursor: pointer;
}
.seg button:hover { color: #ecedef; }
.seg button[aria-checked="true"] { background: #2a2416; color: #f5b544; font-weight: 600; }
input[type="range"] { width: 100%; height: 24px; margin: 0; accent-color: #f5b544; cursor: pointer; }
.pop a { font-size: 13px; font-weight: 600; color: #f5b544; text-decoration: none; cursor: pointer; }
.pop a:hover { color: #ffd283; }
`;

const SCRIPT = `
const ICON = ${JSON.stringify(ICON)};
const $ = (selector, scope) => (scope || document).querySelector(selector);
const root = $("#root");
const rowsEl = $("#rows");
const listEl = $("#list");
const rows = new Map();
const items = new Map();
let state = null;
let popOpen = false;

function setAvatar(img, url) {
  if (img.dataset.src === (url || "")) return;
  img.dataset.src = url || "";
  if (url) img.src = url; else img.removeAttribute("src");
}

function stateIcons() {
  return '<span class="state mic">' + ICON.micOff + '</span>' +
    '<span class="state headset">' + ICON.headsetOff + '</span>' +
    '<span class="live">LIVE</span>';
}

function flags(el, member) {
  el.classList.toggle("speaking", !!member.speaking);
  el.classList.toggle("muted", !!member.muted);
  el.classList.toggle("deafened", !!member.deafened);
  el.classList.toggle("streaming", !!member.streaming);
  el.classList.toggle("self", !!member.self);
}

function passiveRow(member) {
  let el = rows.get(member.id);
  if (!el) {
    el = document.createElement("div");
    el.className = "row";
    el.innerHTML = '<img class="avatar" alt="" draggable="false">' +
      '<span class="chip"><span class="name"></span>' + stateIcons() + '</span>';
    $(".avatar", el).addEventListener("error", (e) => e.target.removeAttribute("src"));
    rows.set(member.id, el);
  }
  setAvatar($(".avatar", el), member.avatar);
  flags(el, member);
  const names = state.settings.names;
  const showName = names === "always" || (names === "speaking" && member.speaking);
  const name = $(".name", el);
  name.textContent = member.name;
  name.style.display = showName ? "" : "none";
  const hasState = member.muted || member.deafened || member.streaming;
  $(".chip", el).classList.toggle("empty", !showName && !hasState);
  return el;
}

function cardItem(member) {
  let el = items.get(member.id);
  if (!el) {
    el = document.createElement("div");
    el.className = "item";
    el.innerHTML = '<img class="avatar" alt="" draggable="false"><span class="name"></span>' +
      '<span class="end">' + stateIcons() + '<span class="you"></span></span>';
    $(".avatar", el).addEventListener("error", (e) => e.target.removeAttribute("src"));
    items.set(member.id, el);
  }
  setAvatar($(".avatar", el), member.avatar);
  flags(el, member);
  $(".name", el).textContent = member.name;
  $(".you", el).textContent = state.labels.you || "";
  return el;
}

function place(container, map, members, make) {
  const seen = new Set();
  let previous = null;
  for (const member of members) {
    seen.add(member.id);
    const el = make(member);
    const next = previous ? previous.nextSibling : container.firstChild;
    if (next !== el) container.insertBefore(el, next);
    previous = el;
  }
  for (const [id, el] of map) {
    if (!seen.has(id)) { el.remove(); map.delete(id); }
  }
}

function segment(el, options, value, key, labels) {
  if (el.dataset.built !== "1") {
    el.dataset.built = "1";
    el.style.gridTemplateColumns = "repeat(" + options.length + ", minmax(0, 1fr))";
    for (const option of options) {
      const button = document.createElement("button");
      button.setAttribute("role", "radio");
      button.dataset.value = option;
      button.addEventListener("click", () => window.overlay.action("config", { [key]: option }));
      el.appendChild(button);
    }
  }
  for (const button of el.children) {
    button.setAttribute("aria-checked", String(button.dataset.value === String(value)));
    button.textContent = labels[button.dataset.value] || button.dataset.value;
  }
}

function hotkeyHint(L) {
  const hint = $(".hint");
  hint.textContent = "";
  hint.append(
    Object.assign(document.createElement("kbd"), { textContent: state.hotkey }),
    L.or || "",
    Object.assign(document.createElement("kbd"), { textContent: "Esc" }),
    L.back || "",
  );
}

function render() {
  if (!state) return;
  const L = state.labels || {};
  const S = state.settings;
  root.classList.toggle("interactive", !!state.interactive);
  root.classList.toggle("small", S.avatarSize === "small");
  root.classList.toggle("speaking-only", !!S.speakingOnly);
  root.style.setProperty("--silent", String(S.opacity / 100));
  root.style.setProperty("--speaking", String(Math.min(1, S.opacity / 100 + 0.3)));
  if (!state.interactive) popOpen = false;

  // in game
  $(".head .channel").textContent = state.channel +
    (S.speakingOnly ? " · " + state.members.length : "");
  place(rowsEl, rows, state.members, passiveRow);
  const warning = $(".warning");
  warning.classList.toggle("on", !!(state.deafened || state.muted));
  $(".warning .icon").innerHTML = state.deafened ? ICON.headsetOff : ICON.micOff;
  $(".warning .text").textContent = (state.deafened ? L.deafenedSelf : L.mutedSelf) || "";

  // card
  $(".card-head .title").textContent = state.channel;
  $(".card-head .sub").textContent = state.server || "";
  const gear = $(".gear");
  gear.classList.toggle("open", popOpen);
  gear.setAttribute("aria-expanded", String(popOpen));
  gear.setAttribute("aria-label", L.settings || "");
  gear.title = L.settings || "";
  place(listEl, items, state.members, cardItem);
  const mute = $(".buttons .mute");
  mute.innerHTML = state.muted ? ICON.micOff : ICON.mic;
  mute.classList.toggle("off", !!state.muted);
  mute.title = (state.muted ? L.unmute : L.mute) || "";
  mute.setAttribute("aria-label", mute.title);
  const deafen = $(".buttons .deafen");
  deafen.innerHTML = state.deafened ? ICON.headsetOff : ICON.headset;
  deafen.classList.toggle("off", !!state.deafened);
  deafen.title = (state.deafened ? L.undeafen : L.deafen) || "";
  deafen.setAttribute("aria-label", deafen.title);
  const leave = $(".buttons .leave");
  leave.title = L.leave || "";
  leave.setAttribute("aria-label", leave.title);
  hotkeyHint(L);

  // look
  $(".pop").classList.toggle("open", popOpen);
  $(".pop h2").textContent = L.look || "";
  $(".f-people .field-label span").textContent = L.people || "";
  $(".f-names .field-label span").textContent = L.names || "";
  $(".f-size .field-label span").textContent = L.avatars || "";
  $(".f-opacity .field-label span").textContent = L.opacity || "";
  $(".f-opacity .field-label b").textContent = S.opacity + "%";
  segment($(".f-people .seg"), ["all", "speaking"], S.speakingOnly ? "speaking" : "all",
    "overlayPeople", { all: L.peopleAll, speaking: L.peopleSpeaking });
  segment($(".f-names .seg"), ["always", "speaking", "never"], S.names,
    "overlayNames", { always: L.namesAlways, speaking: L.namesSpeaking, never: L.namesNever });
  segment($(".f-size .seg"), ["large", "small"], S.avatarSize,
    "overlayAvatarSize", { large: L.sizeLarge, small: L.sizeSmall });
  const range = $(".f-opacity input");
  if (document.activeElement !== range) range.value = String(S.opacity);
  range.setAttribute("aria-label", L.opacity || "");
  $(".pop a").textContent = L.allSettings || "";
}

window.overlay.onState((next) => { state = next; render(); });

$(".gear").addEventListener("click", () => { popOpen = !popOpen; render(); });
$(".buttons .mute").addEventListener("click", () => window.overlay.action("mute"));
$(".buttons .deafen").addEventListener("click", () => window.overlay.action("deafen"));
$(".buttons .leave").addEventListener("click", () => window.overlay.action("leave"));
$(".pop a").addEventListener("click", (e) => { e.preventDefault(); window.overlay.action("settings"); });
$(".f-opacity input").addEventListener("input", (e) =>
  window.overlay.action("config", { overlayOpacity: Number(e.target.value) }));

// the window follows the size of the content, so clicks next to it reach
// the game even while the overlay takes the mouse
new ResizeObserver(() => {
  const rect = root.getBoundingClientRect();
  window.overlay.size(Math.ceil(rect.width), Math.ceil(rect.height));
}).observe(root);

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") window.overlay.action("unlock");
});
`;

export const OVERLAY_PAGE = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>${STYLE}</style>
</head>
<body>
<div id="root">
  <div id="passive">
    <div class="head">${ICON.signal}<span class="channel"></span></div>
    <div id="rows"></div>
    <div class="warning"><span class="icon"></span><span class="text"></span></div>
  </div>
  <div id="control">
    <div class="col">
      <section class="card">
        <div class="card-head">${ICON.grip}<div class="titles"><span class="title"></span><span class="sub"></span></div><button class="gear" aria-expanded="false">${ICON.gear}</button></div>
        <div class="list" id="list"></div>
        <div class="buttons"><button class="mute"></button><button class="deafen"></button><button class="leave">${ICON.leave}</button></div>
      </section>
      <div class="hint"></div>
    </div>
    <section class="pop">
      <h2></h2>
      <div class="field f-people"><div class="field-label"><span></span></div><div class="seg" role="radiogroup"></div></div>
      <div class="field f-names"><div class="field-label"><span></span></div><div class="seg" role="radiogroup"></div></div>
      <div class="field f-size"><div class="field-label"><span></span></div><div class="seg" role="radiogroup"></div></div>
      <div class="field f-opacity"><div class="field-label"><span></span><b></b></div><input type="range" min="20" max="100" step="5"></div>
      <a href="#"></a>
    </section>
  </div>
</div>
<script>${SCRIPT}</script>
</body>
</html>`;
