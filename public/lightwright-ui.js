/* Lightwright UI helpers. No dependencies, no network. Load before the app script. */
(function (global) {
  "use strict";
  const root = document.documentElement;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  };
  const media = (q) => global.matchMedia ? global.matchMedia(q) : { matches: false, addEventListener() {} };
  const light = media("(prefers-color-scheme: light)");
  const still = media("(prefers-reduced-motion: reduce)");

  /* theme: auto | night | day    glass: clear | solid    motion: auto | reduce | full */
  function get(name) {
    const v = store.get("lw-" + name);
    if (v) return v;
    return { theme: "night", glass: "clear", motion: "auto" }[name];
  }
  function apply() {
    const theme = get("theme") === "auto" ? (light.matches ? "day" : "night") : get("theme");
    root.dataset.theme = theme;
    root.dataset.glass = get("glass");
    const motion = get("motion"); // "auto" follows the device; a choice made in the app wins
    root.dataset.motion = motion === "auto" ? (still.matches ? "reduce" : "full") : motion;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === "day" ? "#edeff3" : "#0b0e14";
    document.dispatchEvent(new CustomEvent("lw-appearance"));
  }
  function set(name, value) { store.set("lw-" + name, value); apply(); }
  light.addEventListener("change", apply);
  still.addEventListener("change", apply);
  apply();

  /* Level strip. colours: array of CSS colours, or null for an unlit light. */
  function average(list, max) {
    if (list.length <= max) return list;
    return Array.from({ length: max }, (_, i) => list[Math.floor((i + 0.5) * list.length / max)]);
  }
  function levelStrip(host, opts) {
    host.classList.add("strip");
    const low = document.createElement("div"), high = document.createElement("div");
    const mark = document.createElement("div"), input = document.createElement("input");
    low.className = "px"; high.className = "px hi"; mark.className = "mark";
    Object.assign(input, { type: "range", min: 0, max: 100 });
    input.setAttribute("aria-label", opts.label);
    host.replaceChildren(low, high, mark, input);
    function draw(colours) {
      const list = average(colours && colours.length ? colours : [null], opts.max || 48);
      for (const layer of [low, high]) {
        while (layer.children.length > list.length) layer.lastChild.remove();
        while (layer.children.length < list.length) layer.append(document.createElement("i"));
        list.forEach((c, i) => { const s = layer.children[i]; s.className = c ? "" : "off"; s.style.background = c || ""; });
      }
      const unlit = list.every((c) => !c);
      high.hidden = mark.hidden = unlit;
      high.style.display = mark.style.display = unlit ? "none" : "";
    }
    function level(v) {
      input.value = v;
      input.setAttribute("aria-valuetext", Math.round(v) + "%");
      high.style.clipPath = "inset(0 " + (100 - v) + "% 0 0)";
      const pad = low.offsetLeft || 8;
      mark.style.left = "calc(" + pad + "px + (100% - " + pad * 2 + "px) * " + v / 100 + ")";
    }
    let held = false; // do not fight the finger with status updates
    input.addEventListener("pointerdown", () => { held = true; });
    for (const e of ["pointerup", "pointercancel", "blur"]) input.addEventListener(e, () => { held = false; });
    input.addEventListener("input", () => { level(+input.value); if (opts.onInput) opts.onInput(+input.value); });
    input.addEventListener("change", () => { if (opts.onChange) opts.onChange(+input.value); });
    draw(opts.colours); level(opts.level == null ? 100 : opts.level);
    return { draw, level(v) { if (!held) level(v); }, input };
  }

  /* Keeps the filled part of every .slider under its thumb. */
  function fill(el) {
    const p = (el.value - el.min) / ((el.max || 100) - el.min), w = el.offsetWidth || 1;
    el.style.setProperty("--v", ((p * (w - 34) + 17) / w * 100).toFixed(2) + "%");
  }
  document.addEventListener("input", (e) => { if (e.target.matches && e.target.matches(".slider")) fill(e.target); });
  function fillAll(scope) { (scope || document).querySelectorAll(".slider").forEach(fill); }

  global.LW = { get, set, apply, levelStrip, fillAll };
})(window);
