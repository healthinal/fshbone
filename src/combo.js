import { esc } from "./html.js";

// A text input with a menu that lists all options when opened and filters them once the user types.
//
// opts.key()             identifies the options to show, or null to not open
// opts.fetch(key)        loads the options for a key, once per key
// opts.groups(data, f)   returns { groups: [{ title, items: [{ html, value }] }], notes } for the filter text f
// opts.choose(value)     an item was chosen
// opts.enter(text)       Enter was pressed without a highlighted item
export function combo(input, box, opts) {
  const st = { key: undefined, data: null, items: [], active: -1, typed: false };

  async function open() {
    const key = opts.key();
    if (key == null) return;
    st.typed = false;
    box.hidden = false;
    if (st.key !== key) {
      st.key = key;
      st.data = null;
      box.innerHTML = `<div class="note">Loading …</div>`;
      try {
        st.data = await opts.fetch(key);
      } catch (e) {
        st.key = undefined;
        box.innerHTML = `<div class="note">${esc(e.message)}</div>`;
        return;
      }
    }
    draw();
  }

  function draw() {
    if (!st.data || box.hidden) return;
    const { groups, notes = [] } = opts.groups(st.data, st.typed ? input.value.trim().toLowerCase() : "");
    const html = [];
    st.items = [];
    st.active = -1;
    for (const g of groups.filter(g => g.items.length)) {
      if (g.title) html.push(`<div class="group">${esc(g.title)}</div>`);
      for (const it of g.items) {
        st.items.push(it.value);
        html.push(`<div class="item" data-i="${st.items.length - 1}">${it.html}</div>`);
      }
    }
    html.push(...notes.map(n => `<div class="note">${esc(n)}</div>`));
    if (!st.items.length) html.push(`<div class="note">No match. Press Enter to use what you typed.</div>`);
    box.innerHTML = html.join("");
  }

  function highlight(i) {
    const els = box.querySelectorAll(".item");
    if (!els.length) return;
    st.active = (i + els.length) % els.length;
    els.forEach((el, j) => el.classList.toggle("active", j === st.active));
    els[st.active].scrollIntoView({ block: "nearest" });
  }

  const close = () => { box.hidden = true; };
  const choose = v => { close(); opts.choose(v); };

  input.addEventListener("focus", open);
  input.addEventListener("click", () => { if (box.hidden) open(); });
  input.addEventListener("blur", close);
  input.addEventListener("input", () => {
    st.typed = true;
    if (box.hidden) open().then(draw); else draw();
  });
  input.addEventListener("keydown", ev => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (box.hidden) return open();
      highlight(st.active + (ev.key === "ArrowDown" ? 1 : -1));
    } else if (ev.key === "Escape") {
      close();
    } else if (ev.key === "Enter") {
      if (!box.hidden && st.active >= 0) choose(st.items[st.active]);
      else { close(); opts.enter(input.value.trim()); }
    }
  });
  // Keep the input focused while clicking in the menu.
  box.addEventListener("mousedown", ev => ev.preventDefault());
  box.addEventListener("click", ev => {
    const el = ev.target.closest(".item");
    if (el) choose(st.items[+el.dataset.i]);
  });
}
