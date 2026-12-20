"use strict";

// ---------- state ----------
const $ = (id) => document.getElementById(id);
const DOCS = "https://learn.microsoft.com/deployedge/microsoft-edge-policies/";
const STORE = "epg-state-v1";
const TOUR_KEY = "epg-tour-v1"; // set once the guided tour was shown
const SOURCES_KEY = "epg-template-sources"; // template repositories added in the page
const UPDATE_KEY = "epg-update-dismissed"; // newest release tag the user closed the banner for
const PLATFORMS = { linux: "Linux", windows: "Windows", mac: "macOS", all: "All platforms" };
const BROWSER = "Microsoft Edge";
// Where the policy files go, per target. The folders can be changed in the summary.
const TARGETS = {
  // On UniconOS / eLux every Microsoft Edge policy file goes to one managed folder.
  unicon: { label: "UniconOS / eLux", managed: "/setup/microsoft-edge/managed/", recommended: "/setup/microsoft-edge/managed/", managedOnly: true },
  // Microsoft Edge's own .deb and .rpm packages.
  linux: { label: "Other Linux", managed: "/etc/opt/edge/policies/managed/", recommended: "/etc/opt/edge/policies/recommended/" },
};
let templates = null;
let elux = null; // what eLux puts in the Edge managed folder itself (web/elux.json)
let currentMajor = 0;
let ready = false; // set once saved selections are restored, so startup doesn't overwrite them
let uid = 0;
const state = { platform: "linux", version: "latest", category: "", sortAsc: true, step: 1 };
const policies = new Map(); // name -> { def, enabled, level, value, supported, ... }

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// ---------- versions ----------
function entriesFor(def) {
  return state.platform === "all" ? def.supported : def.supported.filter((s) => s.platform === state.platform);
}

function isSupported(def) {
  const list = entriesFor(def);
  if (state.version === "latest") return list.some((s) => !s.until || s.until >= currentMajor);
  const v = Number(state.version);
  return list.some((s) => s.since <= v && (!s.until || v <= s.until));
}

function versionsFor() {
  let lo = Infinity;
  let hi = currentMajor;
  for (const p of policies.values()) {
    for (const s of entriesFor(p.def)) {
      lo = Math.min(lo, s.since);
      hi = Math.max(hi, s.since, s.until || 0);
    }
  }
  const out = [];
  for (let v = hi; v >= lo && isFinite(lo); v--) out.push(v);
  return out;
}

const PLAT_ORDER = ["linux", "windows", "mac"];
function compatLines(def) {
  const lines = [...def.supported]
    .sort((a, b) => PLAT_ORDER.indexOf(a.platform) - PLAT_ORDER.indexOf(b.platform))
    .map((s) => `${PLATFORMS[s.platform] || s.platform}${s.platform === "linux" ? " (from the macOS data)" : ""}: ${s.until ? `${s.since} until ${s.until}` : `${s.since} and later`}`);
  if (!def.supported.some((s) => s.platform === "linux")) lines.unshift(def.supported.some((s) => s.platform === "mac") ? "Linux: not supported (a macOS-only feature)" : "Linux: not supported (Windows only)");
  return lines;
}

// ---------- defaults & formatting ----------
function defaultValue(def) {
  if (def.example !== undefined && def.example !== null) return structuredClone(def.example);
  if (def.enum && def.type !== "list") return def.enum[0].value;
  switch (def.type) {
    case "boolean": return true;
    case "integer": return 0;
    case "string": return "";
    case "list": return [];
    default: return {};
  }
}

const TYPE_LABEL = { boolean: "Boolean", integer: "Integer", string: "String", list: "List of strings", dict: "Dictionary (JSON)", external: "External data reference (JSON)" };

function typeLabel(def) {
  if (def.enum && def.type === "integer") return "Integer, choice";
  if (def.enum && def.type === "string") return "String, choice";
  if (def.enum && def.type === "list") return "List, choice";
  if (takesList(def)) return "List (JSON)";
  return TYPE_LABEL[def.type];
}

// checkValue returns an error text, or "" when the value fits the policy's type.
function checkValue(def, v) {
  switch (def.type) {
    case "boolean": return typeof v === "boolean" ? "" : "must be true or false";
    case "integer": return Number.isInteger(v) ? "" : "must be a whole number";
    case "string": return typeof v === "string" ? "" : "must be a text value";
    case "list": return Array.isArray(v) && v.every((x) => typeof x === "string") ? "" : "must be a list of strings";
    default:
      // Some dictionary policies, such as ManagedBookmarks, take a JSON list.
      if (takesList(def)) return Array.isArray(v) ? "" : "must be a JSON list";
      return v && typeof v === "object" && !Array.isArray(v) ? "" : "must be a JSON object";
  }
}

// takesList: a dictionary policy whose value is a JSON list (the templates' example is one).
const takesList = (def) => (def.type === "dict" || def.type === "external") && Array.isArray(def.example);

function summarize(p) {
  if (!p.enabled) return { text: "Not configured", title: "" };
  const v = p.value;
  let text;
  const choice = p.def.enum && p.def.type !== "list" && p.def.enum.find((c) => c.value === v);
  if (typeof v === "boolean") text = v ? "Enabled" : "Disabled";
  else if (choice) text = `${choice.caption} (${JSON.stringify(v)})`;
  else if (typeof v === "string") text = v === "" ? "(empty)" : v;
  else if (typeof v === "number") text = String(v);
  else if (Array.isArray(v)) text = v.every((x) => typeof x !== "object") ? v.join(", ") || "(empty list)" : `${v.length} entries`;
  else if (v && typeof v === "object") text = Object.keys(v).join(", ") || "(empty)";
  else text = JSON.stringify(v);
  return { text, title: JSON.stringify(v, null, 2) };
}

// ---------- field builders ----------
// Each builder returns { el, get(errors) } and is built fresh for every edit.

function buildForm(def, value) {
  if (def.type === "boolean") return boolField(value);
  if (def.enum && def.type !== "list") return selectField(def.enum, value);
  if (def.type === "integer") return numberField(value);
  if (def.type === "string") return textField(value, def.example);
  if (def.type === "list") return def.enum ? multiField(def.enum, value) : listField(value, def.example);
  return jsonField(value, def.example, takesList(def));
}

function boolField(value) {
  const name = "b" + uid++;
  const box = el("div", "radios");
  const mk = (title, sub) => {
    const l = el("label");
    const r = el("input");
    r.type = "radio";
    r.name = name;
    l.append(r, el("span", null, title), el("small", null, sub));
    box.append(l);
    return r;
  };
  const on = mk("Enabled", "This setting will be set to true.");
  const off = mk("Disabled", "This setting will be set to false.");
  (value === false ? off : on).checked = true;
  return { el: box, get: () => on.checked };
}

function selectField(choices, value) {
  const sel = el("select");
  choices.forEach((c, i) => sel.append(new Option(`${c.caption} (${JSON.stringify(c.value)})`, String(i))));
  const idx = choices.findIndex((c) => c.value === value);
  sel.value = String(idx >= 0 ? idx : 0);
  const wrap = el("div");
  wrap.append(sel);
  return { el: wrap, get: () => choices[Number(sel.value)].value };
}

function textField(value, example) {
  const inp = el("input");
  inp.type = "text";
  inp.value = typeof value === "string" ? value : "";
  if (typeof example === "string") inp.placeholder = example;
  const wrap = el("div");
  wrap.append(inp);
  return { el: wrap, get: () => inp.value };
}

function numberField(value) {
  const inp = el("input");
  inp.type = "number";
  inp.step = "1";
  if (Number.isInteger(value)) inp.value = String(value);
  const wrap = el("div");
  wrap.append(inp);
  return {
    el: wrap,
    get: (errors) => {
      const n = Number(inp.value);
      if (inp.value === "" || !Number.isInteger(n)) { errors.push("Enter a whole number."); inp.classList.add("invalid"); return undefined; }
      inp.classList.remove("invalid");
      return n;
    },
  };
}

function listField(value, example) {
  const ta = el("textarea");
  ta.rows = Math.min(16, Math.max(5, (Array.isArray(value) ? value.length : 0) + 2));
  ta.value = Array.isArray(value) ? value.join("\n") : "";
  ta.placeholder = Array.isArray(example) && example.length ? example.join("\n") : "One value per line";
  const box = el("div");
  box.append(ta, el("p", "hint", "One value per line."));
  return { el: box, get: () => ta.value.split("\n").map((s) => s.trim()).filter(Boolean) };
}

function multiField(choices, value) {
  const box = el("div", "choices");
  const boxes = choices.map((c) => {
    const l = el("label");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = Array.isArray(value) && value.includes(c.value);
    l.title = JSON.stringify(c.value);
    l.append(cb, document.createTextNode(c.caption));
    box.append(l);
    return cb;
  });
  return { el: box, get: () => choices.filter((_, i) => boxes[i].checked).map((c) => c.value) };
}

function jsonField(value, example, list) {
  const ta = el("textarea");
  ta.value = JSON.stringify(value ?? (list ? [] : {}), null, 2);
  ta.rows = Math.min(24, Math.max(6, ta.value.split("\n").length + 1));
  const box = el("div");
  const kind = list ? "JSON list" : "JSON object";
  const hint = example ? `${kind}. Prefilled with the example from the policy templates; edit it to fit.` : `${kind}.`;
  box.append(ta, el("p", "hint", hint));
  return {
    el: box,
    get: (errors) => {
      try {
        const v = JSON.parse(ta.value);
        if (list && !Array.isArray(v)) throw new Error("the value must be a JSON list [ … ]");
        if (!list && (!v || typeof v !== "object" || Array.isArray(v))) throw new Error("the value must be a JSON object { … }");
        ta.classList.remove("invalid");
        return v;
      } catch (e) {
        ta.classList.add("invalid");
        errors.push(`Invalid JSON: ${e.message}`);
        return undefined;
      }
    },
  };
}

// ---------- policies & rows ----------
function buildPolicy(def) {
  const p = {
    def, name: def.name, enabled: false, value: undefined, expanded: false, supported: true,
    level: def.mandatory ? "mandatory" : "recommended",
    haystack: [def.name, def.caption, def.category, ...def.description].join(" ").toLowerCase(),
  };
  buildRow(p);
  return p;
}

function buildRow(p) {
  const tr = el("tr", "row");
  const tdC = el("td", "c-check");
  const cb = el("input");
  cb.type = "checkbox";
  cb.title = "Include this setting";
  tdC.append(cb);

  const tdE = el("td", "c-exp");
  const exp = el("button", "exp", "›");
  exp.type = "button";
  exp.title = "Show description";
  tdE.append(exp);

  const tdN = el("td", "c-name");
  tdN.title = `${p.name} — ${p.def.caption}`;
  tdN.append(document.createTextNode(p.name));
  if (p.def.deprecated) {
    const t = el("span", "tag warn", "deprecated");
    t.title = "This policy is deprecated and may be removed";
    tdN.append(t);
  }
  if (p.def.obsolete) {
    const t = el("span", "tag warn", "obsolete");
    t.title = "This policy no longer works in current versions of Microsoft Edge";
    tdN.append(t);
  }
  const review = el("span", "tag review", "check value");
  review.title = "This value came from a template as an example. Edit it to fit your environment.";
  review.hidden = true;
  const eluxTag = el("span", "tag elux", "eLux");
  eluxTag.hidden = true;
  tdN.append(review, eluxTag, el("span", "caption", p.def.caption));
  const lock = el("span", "lock");
  lock.innerHTML = LOCK_SVG;
  lock.hidden = true;
  tdN.prepend(lock);

  const tdV = el("td", "c-value");
  const tdL = el("td", "c-level");
  const tdA = el("td", "c-actions");
  const quick = el("button", "btn-link");
  quick.type = "button";
  quick.hidden = p.def.type !== "boolean";
  const edit = el("button", "btn-link", "Edit");
  edit.type = "button";
  tdA.append(quick, edit);
  tr.append(tdC, tdE, tdN, tdV, tdL, tdA);

  const detail = el("tr", "detail");
  detail.hidden = true;
  const dtd = el("td");
  dtd.colSpan = 4;
  const dt = el("div", "detail-text");
  dtd.append(dt);
  detail.append(el("td"), el("td"), dtd);

  Object.assign(p, { tr, detail, cb, lock, reviewTag: review, eluxTag, nameCell: tdN, dt, valueCell: tdV, levelCell: tdL, actions: tdA, quick });
  tr.addEventListener("mouseenter", (e) => showLockTip(p, e));
  tr.addEventListener("mousemove", moveLockTip);
  tr.addEventListener("mouseleave", hideLockTip);

  cb.addEventListener("change", () => {
    if (cb.checked && lockHits(p).length) { cb.checked = false; return; }
    p.enabled = cb.checked;
    if (p.enabled && p.value === undefined) p.value = defaultValue(p.def);
    changed();
  });
  exp.addEventListener("click", () => {
    p.expanded = !p.expanded;
    exp.classList.toggle("open", p.expanded);
    if (p.expanded) fillDescription(dt, p, true);
    detail.hidden = !p.expanded;
  });
  tdN.addEventListener("dblclick", () => openEditor(p));
  edit.addEventListener("click", () => openEditor(p));
  quick.addEventListener("click", () => {
    // Boolean policies flip between Enabled and Disabled in one click.
    p.value = p.value !== true;
    p.review = false;
    changed();
  });
}

function levelInfo(def) {
  if (!def.mandatory) return "Recommended only";
  return def.recommendable ? "Mandatory or recommended" : "Mandatory only";
}

function fillDescription(box, p, short) {
  box.replaceChildren();
  const def = p.def;
  let list = null;
  for (const para of def.description.length ? def.description : ["No description."]) {
    if (para.startsWith("• ")) {
      if (!list) { list = el("ul"); box.append(list); }
      list.append(el("li", null, para.slice(2)));
    } else {
      list = null;
      box.append(el("p", null, para));
    }
  }
  const ex = eluxSets(p.name);
  if (ex.length) box.append(el("p", "msg info", "eLux sets this itself: " + ex.map(eluxLine).join("; ") + ". Of two files that set it, Edge uses the one whose name sorts last."));
  if (elux && onUnicon() && elux.related[p.name]) box.append(el("p", "msg info", elux.related[p.name]));
  const hits = lockHits(p);
  if (hits.length) box.append(el("p", "msg warn", lockMessage(hits)));
  else if (def.locks) box.append(el("p", "muted", "Has no effect when: " + def.locks.map(lockCondition).join(" · ")));
  const meta = [`Type: ${typeLabel(def)}`, levelInfo(def)];
  if (def.features && "Dynamic Policy Refresh" in def.features) meta.push(def.features["Dynamic Policy Refresh"] ? "applies without restart" : "browser restart needed");
  if (def.features && "Per Profile" in def.features) meta.push(def.features["Per Profile"] ? "per profile" : "browser-wide");
  box.append(el("p", "muted", meta.join(" · ")));
  if (def.enum) box.append(el("p", "muted", "Options: " + def.enum.map((c) => `${JSON.stringify(c.value)} = ${c.caption}`).join(" · ")));
  if (short) box.append(el("p", "muted", "Applies to: " + compatLines(def).join(" · ")));
  const link = el("a", null, `Policy documentation for ${p.name} ↗`);
  link.href = DOCS + p.name.toLowerCase();
  link.target = "_blank";
  link.rel = "noopener";
  const lp = el("p");
  lp.append(link);
  box.append(lp);
}

function refreshRow(p) {
  p.cb.checked = p.enabled;
  p.tr.classList.toggle("on", p.enabled);
  p.reviewTag.hidden = !(p.enabled && p.review);
  const ex = eluxSets(p.name);
  p.eluxTag.hidden = !ex.length;
  p.eluxTag.title = ex.length ? "eLux sets this itself: " + ex.map(eluxLine).join("; ") : "";
  const s = summarize(p);
  p.valueCell.textContent = s.text;
  p.valueCell.title = s.title;
  // A setting that another selected setting switches off is greyed out and locked.
  // It can still be unticked or edited if it was selected before the conflict.
  const locked = lockHits(p).length > 0;
  const wasLocked = p.tr.classList.contains("locked");
  p.tr.classList.toggle("locked", locked);
  p.lock.hidden = !locked;
  p.cb.disabled = locked && !p.enabled;
  p.cb.title = locked && !p.enabled ? "Locked by a conflicting setting" : "Include this setting";
  if (locked) p.valueCell.title = "";
  p.nameCell.title = locked ? "" : `${p.name} — ${p.def.caption}`;
  if (p.expanded && locked !== wasLocked) fillDescription(p.dt, p, true);
  p.levelCell.replaceChildren();
  if (p.enabled) {
    const rec = p.level === "recommended";
    p.levelCell.append(el("span", rec ? "tag rec" : "tag man", rec ? "Recommended" : "Mandatory"));
  } else {
    p.levelCell.append(el("span", "muted small", levelInfo(p.def)));
  }
  p.levelCell.title = levelInfo(p.def);
  // Actions show only on selected rows.
  // A boolean's quick button offers the opposite of the current value.
  p.actions.classList.toggle("off", !p.enabled);
  if (p.def.type === "boolean") p.quick.textContent = p.value === true ? "Disable" : "Enable";
}

// ---------- conflicts ----------
// The server reads from the policy templates which settings make others have no
// effect (def.locks). A lock is active when the winning setting is selected and,
// for value rules, has that value.
const LOCK_SVG = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M8 1a3.5 3.5 0 0 0-3.5 3.5V7H4a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1h-.5V4.5A3.5 3.5 0 0 0 8 1Zm-2 3.5a2 2 0 1 1 4 0V7H6V4.5Z"/></svg>';

// usable: the setting exists in the chosen platform and version.
const usable = (p) => p.supported;

function lockHits(p) {
  if (!p.def.locks) return [];
  return p.def.locks.filter((l) => {
    const c = policies.get(l.by);
    return c && c.enabled && usable(c) && (l.when === "set" || c.value === l.value);
  });
}

function lockCondition(l) {
  if (l.when === "set") return `${l.by} is set`;
  const c = policies.get(l.by);
  return `${l.by} is ${c ? summarize({ def: c.def, enabled: true, value: l.value }).text : JSON.stringify(l.value)}`;
}

function lockMessage(hits) {
  return `No effect: ${hits.map(lockCondition).join(" and ")}, so ${BROWSER} ignores this setting.`;
}

let lockTip = null;
function showLockTip(p, e) {
  const hits = lockHits(p);
  if (!hits.length) return;
  if (!lockTip) { lockTip = el("div", "lock-tip"); lockTip.setAttribute("role", "tooltip"); document.body.append(lockTip); }
  lockTip.replaceChildren(el("strong", null, lockMessage(hits)));
  for (const h of hits) lockTip.append(el("p", null, h.reason));
  lockTip.hidden = false;
  moveLockTip(e);
}
function moveLockTip(e) {
  if (!lockTip || lockTip.hidden) return;
  const pad = 14, w = lockTip.offsetWidth, h = lockTip.offsetHeight;
  const x = Math.min(e.clientX + pad, window.innerWidth - w - 8);
  const y = e.clientY + pad + h > window.innerHeight ? e.clientY - h - pad : e.clientY + pad;
  lockTip.style.left = `${Math.max(8, x)}px`;
  lockTip.style.top = `${Math.max(8, y)}px`;
}
function hideLockTip() { if (lockTip) lockTip.hidden = true; }

// ---------- filtering & table ----------
function applyVersion() {
  for (const p of policies.values()) p.supported = isSupported(p.def);
  $("subtitle").textContent = `${BROWSER} · ${PLATFORMS[state.platform]} ${versionLabel()}`;
  renderTable();
  if (!$("tplPanel").hidden) renderTemplates();
}

function visiblePolicies() {
  const terms = $("search").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const onlySel = $("onlySelected").checked;
  const list = [...policies.values()].filter((p) =>
    (p.supported || (onlySel && p.enabled)) &&
    (!onlySel || p.enabled) &&
    (!state.category || p.def.category === state.category) &&
    terms.every((t) => p.haystack.includes(t)));
  list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) * (state.sortAsc ? 1 : -1));
  return list;
}

function renderTable() {
  const list = visiblePolicies();
  const frag = document.createDocumentFragment();
  for (const p of list) { refreshRow(p); frag.append(p.tr, p.detail); }
  $("rows").replaceChildren(frag);
  $("emptyMsg").hidden = list.length > 0;
  renderCounts();
}

function renderCounts() {
  const sel = [...policies.values()].filter((p) => p.enabled);
  $("selCount").textContent = `${sel.length} selected`;
  $("nextBtn").disabled = sel.length === 0;
  const counts = {};
  for (const p of sel) counts[p.def.category] = (counts[p.def.category] || 0) + 1;
  const cats = [...new Set([...policies.values()].filter((p) => p.supported || p.enabled).map((p) => p.def.category))].sort();
  const items = [["", "All Settings", sel.length], ...cats.map((c) => [c, c, counts[c] || 0])];
  $("categories").replaceChildren(...items.map(([key, label, n]) => {
    const li = el("li", key === state.category ? "active" : "");
    li.append(el("span", null, label));
    if (n) li.append(el("span", "count", n));
    li.addEventListener("click", () => { state.category = key; renderTable(); });
    return li;
  }));
}

// Something about the selection or a value changed.
function changed() {
  renderTable();
  if (state.step === 2) renderSummary();
  save();
}

const versionLabel = () => (state.version === "latest" ? `(latest${currentMajor ? ", " + currentMajor : ""})` : state.version);

// ---------- edit panel ----------
let editing = null;

function openEditor(p) {
  const value = p.value !== undefined ? p.value : defaultValue(p.def);
  const form = buildForm(p.def, value);
  editing = { p, form };
  $("edName").textContent = `${p.name} · ${p.def.caption}`;
  const holder = el("div");
  if (p.def.type !== "boolean") holder.append(el("span", "field-label", `Value (${typeLabel(p.def)}):`));
  holder.append(form.el);
  $("edValue").replaceChildren(holder);
  $("edDefault").checked = false;
  $("edValue").classList.remove("off");
  $("edMandatory").checked = p.level === "mandatory";
  $("edRecommended").checked = p.level === "recommended";
  $("edMandatory").disabled = !p.def.mandatory;
  $("edRecommended").disabled = !p.def.recommendable;
  $("edMandatory").parentElement.title = p.def.mandatory ? "" : "This policy can only be recommended";
  $("edRecommended").parentElement.title = p.def.recommendable ? "" : "This policy can't be set as recommended";
  fillDescription($("edDesc"), p, false);
  $("edCompat").replaceChildren(...compatLines(p.def).map((t) => el("p", null, t)));
  if ($("edError")) $("edError").remove();
  $("editor").hidden = false;
  const first = holder.querySelector("input, select, textarea");
  if (first) first.focus();
}

function closeEditor() {
  $("editor").hidden = true;
  editing = null;
}

function editorError(text) {
  let e = $("edError");
  if (!e) {
    e = el("p", "msg error");
    e.id = "edError";
    $("edValue").after(e);
  }
  e.textContent = text;
}

function saveEditor() {
  const { p, form } = editing;
  if ($("edDefault").checked) {
    p.enabled = false;
  } else {
    const errs = [];
    const v = form.get(errs);
    if (errs.length) { editorError(errs.join(" · ")); return; }
    p.value = v;
    p.enabled = true;
    p.review = false;
    p.level = $("edRecommended").checked ? "recommended" : "mandatory";
  }
  closeEditor();
  changed();
}

function cancelEditor() {
  closeEditor();
}

// ---------- summary & output ----------
function buildOutput() {
  const files = { mandatory: {}, recommended: {} };
  const warnings = [];
  const names = [...policies.keys()].sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const p = policies.get(name);
    if (!p.enabled) continue;
    if (!p.supported) { warnings.push(name); continue; }
    files[oneFile() ? "mandatory" : p.level][name] = p.value;
  }
  return { files, warnings };
}

const oneFile = () => $("fileMode").value === "one";

// ---------- what eLux sets itself ----------
const onUnicon = () => $("target").value === "unicon";

// eluxSets lists the eLux files that set a policy, when the target is UniconOS.
function eluxSets(name) {
  if (!elux || !onUnicon()) return [];
  return elux.files.filter((f) => name in f.keys).map((f) => ({
    file: f.file,
    value: f.keys[name],
    when: (f.details && f.details[name]) || f.when,
  }));
}

const eluxLine = (e) => `${e.file}${e.value === null ? "" : " sets " + JSON.stringify(e.value)}, ${e.when}`;

// eluxClashes finds selected settings that eLux also sets to another value, and
// which file wins: Edge reads the folder in name order and the last file wins.
function eluxClashes(rows) {
  const out = [];
  for (const p of rows) {
    if (!p.supported) continue;
    const es = eluxSets(p.name).filter((e) => e.value === null || JSON.stringify(e.value) !== JSON.stringify(p.value));
    if (!es.length) continue;
    const mine = fileName(oneFile() ? "mandatory" : p.level);
    out.push({ name: p.name, es, mine, wins: es.every((e) => mine > e.file) });
  }
  return out;
}

const defaultFileName = (level) => `edge-${level === "mandatory" ? "policies" : "recommended"}.json`;

// The folders per target, as typed in the summary (or the defaults).
const folders = { unicon: {}, linux: {} };
const withSlash = (s) => (s && !s.endsWith("/") ? s + "/" : s);

function targetPaths() {
  const key = $("target").value;
  const t = TARGETS[key];
  const f = folders[key] || {};
  const managed = withSlash((f.managed || "").trim()) || t.managed;
  const recommended = t.managedOnly ? managed : withSlash((f.recommended || "").trim()) || t.recommended;
  return { ...t, managed, recommended, edited: managed !== t.managed || recommended !== t.recommended };
}

function fillFolders() {
  const t = targetPaths();
  $("folderManaged").value = t.managed;
  $("folderRecommended").value = t.recommended;
  $("folderRecommendedRow").hidden = !!t.managedOnly;
  $("folderManagedLabel").textContent = t.managedOnly ? "Folder on the device" : "Mandatory folder";
}

function fillTargets() {
  for (const o of $("target").options) o.textContent = TARGETS[o.value].label;
}

const fileText = (obj) => JSON.stringify(obj, null, 2) + "\n";

function fileName(level) {
  const input = level === "mandatory" ? $("filenameManaged") : $("filenameRecommended");
  let name = input.value.trim() || defaultFileName(level);
  if (!name.toLowerCase().endsWith(".json")) name += ".json";
  return name;
}

function renderSummary() {
  const { files, warnings } = buildOutput();
  const rows = [...policies.values()].filter((p) => p.enabled).sort((a, b) => a.name.localeCompare(b.name));
  const clashes = eluxClashes(rows);
  const clashOf = new Map(clashes.map((c) => [c.name, c]));
  $("summaryRows").replaceChildren(...rows.map((p) => {
    const tr = el("tr", "row");
    const n = el("td", "c-name", p.name);
    n.title = p.def.caption;
    if (!p.supported) n.append(el("span", "tag warn", "not in this version"));
    if (p.review) n.append(el("span", "tag review", "check value"));
    const cl = clashOf.get(p.name);
    if (cl) {
      const tg = el("span", cl.wins ? "tag warn" : "tag elux", cl.wins ? "overrides eLux" : "eLux wins");
      tg.title = (cl.wins ? "Your value replaces eLux's: " : "eLux's value is used, yours is ignored: ") + cl.es.map(eluxLine).join("; ");
      n.append(tg);
    }
    if (lockHits(p).length) {
      tr.classList.add("locked");
      const lk = el("span", "lock");
      lk.innerHTML = LOCK_SVG;
      n.prepend(lk);
      n.append(el("span", "tag warn", "no effect"));
      n.title = "";
      tr.addEventListener("mouseenter", (e) => showLockTip(p, e));
      tr.addEventListener("mousemove", moveLockTip);
      tr.addEventListener("mouseleave", hideLockTip);
    }
    const v = el("td", "c-value");
    const s = summarize(p);
    v.textContent = s.text;
    v.title = s.title;
    const l = el("td", "c-level");
    const rec = p.level === "recommended";
    l.append(el("span", rec ? "tag rec" : "tag man", rec ? "Recommended" : "Mandatory"));
    const a = el("td", "c-actions");
    const e = el("button", "btn-link", "Edit");
    e.type = "button";
    e.addEventListener("click", () => openEditor(p));
    const r = el("button", "btn-link", "Remove");
    r.type = "button";
    r.addEventListener("click", () => { p.enabled = false; changed(); });
    a.append(e, r);
    tr.append(n, v, l, a);
    return tr;
  }));
  $("summaryEmpty").hidden = rows.length > 0;

  const t = targetPaths();
  const one = oneFile();
  const nm = Object.keys(files.mandatory).length;
  const nr = Object.keys(files.recommended).length;
  const recSelected = rows.filter((p) => p.supported && p.level === "recommended").length;
  const titleM = $("titleManaged");
  titleM.replaceChildren(document.createTextNode(one ? "Policy file " : "Mandatory "));
  if (!one) titleM.append(el("span", "tag man", "mandatory"));
  $("filenameManaged").title = one ? "File name" : "File name for the mandatory settings";
  $("previewManaged").textContent = fileText(files.mandatory);
  $("previewRecommended").textContent = fileText(files.recommended);
  $("pathManaged").textContent = `Copy to ${t.managed}${fileName("mandatory")}`;
  $("pathRecommended").textContent = `Copy to ${t.recommended}${fileName("recommended")}`;
  $("outManaged").classList.toggle("empty-file", nm === 0);
  $("outRecommended").classList.toggle("empty-file", nr === 0);
  $("outRecommended").hidden = one || (nr === 0 && nm > 0);
  $("downloadHint").textContent = !one && nm && nr ? "Downloads both files." : "";
  let note = t.managedOnly
    ? `Upload every file to ${t.managed} on the devices with Scout (Files configured for transfer). You can upload one file or several; they all go in the same folder.`
    : `${BROWSER} reads mandatory settings from the managed folder and recommended settings from the recommended folder. These are the folders of Microsoft's .deb and .rpm packages.`;
  $("targetNote").textContent = note;

  const msgs = [];
  if ((t.managedOnly || one) && recSelected) {
    msgs.push({ level: "warn", text: t.managedOnly
      ? `${recSelected} setting(s) are marked Recommended, but every file in ${t.managed} is applied as mandatory, so users can't change them.`
      : `${recSelected} setting(s) are marked Recommended, but in one file they are applied with the level of the folder you copy it to. Choose separate files to keep the levels apart.` });
  }
  const locked = rows.filter((p) => p.supported && lockHits(p).length);
  if (locked.length) msgs.push({ level: "warn", text: `${locked.length} selected setting(s) have no effect because another selected setting overrides them: ${locked.map((p) => `${p.name} (by ${lockHits(p).map((h) => h.by).join(", ")})`).join(", ")}. ${BROWSER} ignores them; remove them or change the other setting.` });
  const toReview = rows.filter((p) => p.review).map((p) => p.name);
  if (toReview.length) msgs.push({ level: "warn", text: `Example values from a template, check them before you use the file: ${toReview.join(", ")}.` });
  const lost = clashes.filter((c) => !c.wins);
  const won = clashes.filter((c) => c.wins);
  const list = (cs) => cs.map((c) => `${c.name} (${c.es.map(eluxLine).join("; ")})`).join(", ");
  if (lost.length) msgs.push({ level: "warn",
    text: `eLux sets these itself. Edge reads the files in the folder in name order and the last one wins, and eLux's files sort after ${[...new Set(lost.map((c) => c.mine))].join(" and ")}, so eLux's value is used and yours is ignored: ${list(lost)}. To use your values, give your file a name that sorts after eLux's files. To keep eLux's, remove them from your file or set them in Scout.`,
    actions: [
      { label: `Use my values: rename to ${overrideName(lost[0].mine)}`, fn: () => renameForElux(lost, overrideName) },
      { label: `Keep eLux's: remove ${lost.length > 1 ? "these" : "it"} from my file`, fn: () => { for (const c of lost) policies.get(c.name).enabled = false; changed(); } },
    ] });
  if (won.length) msgs.push({ level: "warn",
    text: `Your file overrides values that eLux sets itself, because its name sorts after eLux's files: ${list(won)}. Make sure that's what you want, and check the result in edge://policy on a device.`,
    actions: [{ label: `Let eLux's values win: rename to ${deferName(won[0].mine)}`, fn: () => renameForElux(won, deferName) }] });
  if (warnings.length) msgs.push({ level: "warn", text: `Selected but not available in ${PLATFORMS[state.platform]} ${versionLabel()}, so left out: ${warnings.join(", ")}` });
  msgs.push({ level: "ok", text: one ? `${nm} settings in the file.` : `${nm} mandatory and ${nr} recommended settings.` });
  showMessages(msgs);
}

function showMessages(list) {
  $("messages").replaceChildren(...list.map((m) => {
    const p = el("p", "msg " + m.level, m.text);
    for (const a of m.actions || []) {
      const b = el("button", "btn-outline btn-small msg-action", a.label);
      b.type = "button";
      b.addEventListener("click", a.fn);
      p.append(b);
    }
    return p;
  }));
}

// File names for the eLux clash: one that sorts after all of eLux's files, so
// yours wins, and one that sorts before them, so eLux's win.
const ELUX_PREFIX = /^(zz|aa)[-_]/i;
const overrideName = (name) => "zz-" + name.replace(ELUX_PREFIX, "");
function deferName(name) {
  const base = name.replace(ELUX_PREFIX, "");
  const first = elux ? elux.files.map((f) => f.file).sort()[0] : "g";
  return base < first ? base : "aa-" + base;
}

// renameForElux renames the file(s) that hold the clashing settings.
function renameForElux(clashes, rename) {
  const levels = new Set(clashes.map((c) => (oneFile() ? "mandatory" : policies.get(c.name).level)));
  for (const level of levels) {
    const input = level === "mandatory" ? $("filenameManaged") : $("filenameRecommended");
    input.value = rename(fileName(level));
  }
  renderSummary();
  save();
}

function goStep(n) {
  state.step = n;
  $("step1").hidden = n !== 1;
  $("step2").hidden = n !== 2;
  $("foot1").hidden = n !== 1;
  $("foot2").hidden = n !== 2;
  document.querySelectorAll(".step").forEach((b) => {
    const s = Number(b.dataset.step);
    b.classList.toggle("active", s === n);
    b.classList.toggle("done", s < n);
  });
  if (n === 2) renderSummary();
}

function download(level) {
  const { files } = buildOutput();
  const a = el("a");
  a.href = URL.createObjectURL(new Blob([fileText(files[level])], { type: "application/json" }));
  a.download = fileName(level);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function copy(level) {
  try {
    await navigator.clipboard.writeText(fileText(buildOutput().files[level]));
    showMessages([{ level: "ok", text: "Copied to the clipboard." }]);
  } catch (e) {
    showMessages([{ level: "error", text: "Could not copy: " + e.message }]);
  }
}

// ---------- import / persistence ----------
// applySelection loads { name: value } into the selection with the given level.
function applySelection(data, level) {
  const unknown = [];
  const invalid = [];
  const levelChanged = [];
  const replaced = [];
  let count = 0;
  for (const [name, value] of Object.entries(data)) {
    const p = policies.get(name);
    if (!p) { unknown.push(name); continue; }
    const err = checkValue(p.def, value);
    if (err) { invalid.push(`${name} (${err})`); continue; }
    if (p.enabled && JSON.stringify(p.value) !== JSON.stringify(value)) replaced.push(name);
    p.value = value;
    p.enabled = true;
    p.review = false;
    p.level = level;
    if (level === "recommended" && !p.def.recommendable) { p.level = "mandatory"; levelChanged.push(name); }
    if (level === "mandatory" && !p.def.mandatory) { p.level = "recommended"; levelChanged.push(name); }
    count++;
  }
  return { count, unknown, invalid, levelChanged, replaced };
}

function importPolicies(obj, fileNameHint) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("The file is not a JSON object.");
  if (isTemplateFile(obj)) { applyTemplate(obj, false); return; }
  const data = obj.policies && typeof obj.policies === "object" && !Array.isArray(obj.policies) ? obj.policies : obj;
  const level = /recommend/i.test(fileNameHint || "") ? "recommended" : "mandatory";
  const r = applySelection(data, level);
  $("onlySelected").checked = true;
  state.category = "";
  changed();
  const unsupported = [...policies.values()].filter((p) => p.enabled && !p.supported).map((p) => p.name);
  const lines = [`Imported ${r.count} settings as ${level}. They were added to the current selection (use Clear all first to start over).`];
  if (level === "mandatory") lines.push("Tip: a file whose name contains \"recommended\" is imported as recommended settings.");
  if (r.levelChanged.length) lines.push(`Can't be ${level}, so set to the other level: ${r.levelChanged.join(", ")}.`);
  if (r.unknown.length) lines.push(`Not in the policy templates, skipped: ${r.unknown.join(", ")}.`);
  if (r.invalid.length) lines.push(`Wrong value type, skipped: ${r.invalid.join(", ")}.`);
  if (unsupported.length) lines.push(`Not available in ${PLATFORMS[state.platform]} ${versionLabel()} (pick another version to see them): ${unsupported.join(", ")}.`);
  alert(lines.join("\n\n"));
}

function save() {
  if (!ready) return;
  try {
    const sel = {};
    for (const p of policies.values()) if (p.enabled) sel[p.name] = p.review ? { v: p.value, l: p.level, r: 1 } : { v: p.value, l: p.level };
    localStorage.setItem(STORE, JSON.stringify({
      platform: state.platform, version: state.version, target: $("target").value, folders, fileMode: $("fileMode").value,
      fileManaged: $("filenameManaged").value, fileRecommended: $("filenameRecommended").value, sel,
    }));
  } catch (_) { /* storage may be unavailable */ }
}

// ---------- notice bar ----------
// showNotice puts a dismissable message under the header. actions: [[label, fn], …]
function showNotice(kind, title, lines = [], actions = []) {
  showBannerIn($("notice"), kind, (box) => {
    const t = el("div", "b-text");
    t.append(el("div", "b-title", title));
    if (lines.length) {
      const ul = el("ul");
      for (const l of lines) ul.append(el("li", null, l));
      t.append(ul);
    }
    const acts = el("div", "b-actions");
    for (const [label, fn] of actions) {
      const b = el("button", "btn-outline btn-small", label);
      b.type = "button";
      b.addEventListener("click", () => { hideNotice(); fn(); });
      acts.append(b);
    }
    const close = el("button", "icon-btn", "✕");
    close.type = "button";
    close.setAttribute("aria-label", "Dismiss");
    close.addEventListener("click", hideNotice);
    acts.append(close);
    box.append(el("span", "b-icon", kind === "warn" ? "⚠" : kind === "ok" ? "✓" : "ⓘ"), t, acts);
  });
}
function hideNotice() { $("notice").hidden = true; }

// ---------- templates ----------
// Ready-made policy sets from the community repository (see community.go).
let community = null; // { source, url, repo, reason, templates }

function ownSources() {
  try {
    const v = JSON.parse(localStorage.getItem(SOURCES_KEY) || "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch (_) { return []; }
}
function setOwnSources(list) {
  try { localStorage.setItem(SOURCES_KEY, JSON.stringify(list)); } catch (_) { /* storage may be unavailable */ }
}

async function loadCommunity(refresh) {
  $("tplSource").textContent = "Loading templates…";
  try {
    const q = new URLSearchParams();
    if (refresh) q.set("refresh", "1");
    for (const s of ownSources()) q.append("extra", s);
    const res = await fetch("/api/community-templates" + (q.size ? "?" + q : ""));
    if (!res.ok) throw new Error(await res.text());
    community = await res.json();
  } catch (e) {
    community = { source: "error", reason: e.message, templates: [], sources: [] };
  }
  $("tplRepoLink").href = community.repo || "https://github.com/mathiastornblom/browser-policy-templates";
  renderTemplates();
}

// A template without "browsers" fits every browser; this program is for Microsoft Edge ("edge").
const tplBrowsers = (t) => (Array.isArray(t.browsers) && t.browsers.length ? t.browsers : ["edge"]);
const tplFits = (t) => tplBrowsers(t).includes("edge");
const BROWSER_NAMES = { edge: "Microsoft Edge", chromium: "Chromium", chrome: "Google Chrome", firefox: "Firefox" };
const browserNames = (t) => tplBrowsers(t).map((b) => BROWSER_NAMES[b] || b).join(" or ");
const tplEntries = (t) => [
  ...Object.entries(t.policies || {}).map(([n, v]) => [n, v, "mandatory"]),
  ...Object.entries(t.recommended || {}).map(([n, v]) => [n, v, "recommended"]),
];

// tplCheck tells which settings of a template can't be used in the current browser, platform and version.
function tplCheck(t) {
  const out = { ok: 0, unknown: [], unavailable: [], invalid: [] };
  for (const [name, v] of tplEntries(t)) {
    const p = policies.get(name);
    if (!p) out.unknown.push(name);
    else if (checkValue(p.def, v)) out.invalid.push(name);
    else if (!p.supported) out.unavailable.push(name);
    else out.ok++;
  }
  return out;
}

function renderTemplates() {
  if (!community) return;
  const others = (community.sources || []).filter((x) => x.kind !== "community" && x.ok).length;
  const from = others ? ` from ${others + 1} sources` : "";
  const src = community.source === "live"
    ? `${community.templates.length} templates${from || " from the community repository"}`
    : community.source === "embedded"
      ? `${community.templates.length} templates${from}, community ones built in` + (community.reason ? ` (could not download the newest: ${community.reason})` : " (offline mode)")
      : `Could not load templates: ${community.reason}`;
  renderSources();
  $("tplSource").textContent = src;
  $("tplSource").title = community.url || "";
  const terms = $("tplSearch").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = community.templates.filter((t) => {
    const hay = [t.name, t.description, ...(t.tags || []), t.author || "", sourceOf(t).name || "", ...tplEntries(t).map((e) => e[0])].join(" ").toLowerCase();
    return terms.every((w) => hay.includes(w));
  });
  // Templates for the current browser first.
  list.sort((a, b) => Number(tplFits(b)) - Number(tplFits(a)));
  $("tplList").replaceChildren(...list.map(templateCard));
  if (!list.length) $("tplList").append(el("p", "empty", community.templates.length ? "No templates match." : "No templates available."));
}

const sourceOf = (t) => (community.sources || []).find((x) => x.id === t.source) || { id: t.source || "", name: "", kind: "community" };
const safeRepo = (u) => (typeof u === "string" && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(u) ? u : "");
const SOURCE_KIND = { community: "community repository", listed: "listed in the community repository", yours: "added by you" };

function renderSources() {
  const list = community.sources || [];
  $("tplSourceList").replaceChildren(...list.map((x) => {
    const li = el("li");
    const repo = safeRepo(x.repo);
    let name;
    if (repo) { name = el("a", "src-name", x.name); name.href = repo; name.target = "_blank"; name.rel = "noopener"; }
    else name = el("span", "src-name", x.name);
    li.append(name, el("span", "muted small", SOURCE_KIND[x.kind] || x.kind));
    li.append(x.ok ? el("span", "muted small", `${x.count} templates`) : el("span", "msg warn", x.reason || "Not read."));
    if (x.kind === "yours") {
      const rm = el("button", "btn-link small", "Remove");
      rm.type = "button";
      rm.addEventListener("click", () => {
        setOwnSources(ownSources().filter((v) => v !== x.name));
        loadCommunity(false);
      });
      li.append(rm);
    }
    return li;
  }));
}

function addSource() {
  const v = $("tplSourceInput").value.trim();
  if (!v) return;
  const own = ownSources();
  if (own.includes(v)) { $("tplSourceMsg").textContent = "That source is already in the list."; return; }
  own.push(v);
  setOwnSources(own);
  $("tplSourceInput").value = "";
  $("tplSourceMsg").textContent = "";
  loadCommunity(false);
}

function templateCard(t) {
  const fits = tplFits(t);
  const card = el("div", "tpl-card" + (fits ? "" : " off"));
  const h = el("h3", null, t.name);
  if (!fits) h.append(el("span", "tag warn", browserNames(t) + " only"));
  card.append(h, el("p", null, t.description || ""));
  if (t.tags && t.tags.length) {
    const tags = el("div", "tpl-tags");
    for (const g of t.tags) tags.append(el("span", null, g));
    card.append(tags);
  }
  const entries = tplEntries(t);
  const nm = Object.keys(t.policies || {}).length;
  const nr = entries.length - nm;
  const meta = [`${entries.length} settings` + (nr ? ` (${nm} mandatory, ${nr} recommended)` : "")];
  if (t.author) meta.push(`by ${t.author}`);
  const src = sourceOf(t);
  if (src.kind !== "community" && src.name) meta.push(`from ${src.name}${src.kind === "yours" ? " (added by you, not reviewed)" : ""}`);
  if (t.minVersion) meta.push(`for version ${t.minVersion} and later`);
  card.append(el("div", "tpl-meta", meta.join(" · ")));
  if (t.review && t.review.length) card.append(el("p", "msg warn", `Change before use: ${t.review.join(", ")}.`));
  if (t.notes) card.append(el("p", "muted", t.notes));
  const byElux = tplEntries(t).map(([n]) => n).filter((n) => eluxSets(n).length);
  if (byElux.length) card.append(el("p", "msg info", `eLux sets some of these itself: ${byElux.join(", ")}. The summary shows which value is used.`));
  if (fits) {
    const c = tplCheck(t);
    const skip = [];
    if (c.unavailable.length) skip.push(`not in ${PLATFORMS[state.platform]} ${versionLabel()}: ${c.unavailable.join(", ")}`);
    if (c.unknown.length) skip.push(`not in the policy templates: ${c.unknown.join(", ")}`);
    if (c.invalid.length) skip.push(`wrong value type: ${c.invalid.join(", ")}`);
    if (skip.length) card.append(el("p", "msg warn", "Some settings won't be used: " + skip.join("; ") + "."));
  } else {
    card.append(el("p", "muted small", `This template is for ${browserNames(t)}, not for Microsoft Edge.`));
  }

  const details = el("div");
  details.hidden = true;
  const table = el("table");
  for (const [name, v, level] of entries) {
    const tr = el("tr");
    const p = policies.get(name);
    const n = el("td", null, name);
    if (p) n.title = p.def.caption;
    const val = el("td", "v", p && !checkValue(p.def, v) ? summarize({ def: p.def, enabled: true, value: v }).text : JSON.stringify(v));
    const lv = el("td");
    lv.append(el("span", level === "recommended" ? "tag rec" : "tag man", level === "recommended" ? "Recommended" : "Mandatory"));
    if (p && p.enabled && JSON.stringify(p.value) !== JSON.stringify(v)) lv.append(el("span", "tag warn", "replaces your value"));
    tr.append(n, val, lv);
    table.append(tr);
  }
  details.append(table);

  const buttons = el("div", "tpl-buttons");
  const add = el("button", "btn-primary btn-small", "Add to selection");
  add.type = "button";
  add.disabled = !fits;
  add.addEventListener("click", () => applyTemplate(t, false));
  const repl = el("button", "btn-outline btn-small", "Replace selection");
  repl.type = "button";
  repl.disabled = !fits;
  repl.addEventListener("click", () => applyTemplate(t, true));
  const show = el("button", "btn-link small", "Show settings");
  show.type = "button";
  show.addEventListener("click", () => {
    details.hidden = !details.hidden;
    show.textContent = details.hidden ? "Show settings" : "Hide settings";
  });
  buttons.append(add, repl, show);
  card.append(buttons, details);
  return card;
}

function isTemplateFile(obj) {
  const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
  return typeof obj.id === "string" && typeof obj.name === "string" && (isObj(obj.policies) || isObj(obj.recommended));
}

// applyTemplate adds a template's settings to the selection, or replaces the selection with them.
function applyTemplate(t, replace) {
  if (!tplFits(t)) {
    showNotice("warn", `“${t.name}” is for ${browserNames(t)}, not for Microsoft Edge.`);
    return;
  }
  const selected = [...policies.values()].filter((p) => p.enabled);
  if (replace && selected.length && !confirm(`Replace your ${selected.length} selected settings with the template “${t.name}”?`)) return;
  if (replace) for (const p of selected) { p.enabled = false; p.review = false; }
  const m = applySelection(t.policies || {}, "mandatory");
  const r = applySelection(t.recommended || {}, "recommended");
  const review = (t.review || []).filter((n) => policies.get(n) && policies.get(n).enabled);
  for (const n of review) policies.get(n).review = true;
  closePanel("tplPanel");
  $("onlySelected").checked = true;
  $("search").value = "";
  state.category = "";
  goStep(1);
  changed();

  const count = m.count + r.count;
  const lines = [];
  if (review.length) lines.push(`Change these example values before you use the file (marked “check value”): ${review.join(", ")}.`);
  const replaced = [...m.replaced, ...r.replaced];
  if (replaced.length) lines.push(`Replaced your values of: ${replaced.join(", ")}.`);
  const changedLevel = [...m.levelChanged, ...r.levelChanged];
  if (changedLevel.length) lines.push(`Set to the other level, because the policy doesn't support the template's: ${changedLevel.join(", ")}.`);
  const unknown = [...m.unknown, ...r.unknown];
  if (unknown.length) lines.push(`Not in the policy templates, skipped: ${unknown.join(", ")}.`);
  const invalid = [...m.invalid, ...r.invalid];
  if (invalid.length) lines.push(`Wrong value type, skipped: ${invalid.join(", ")}.`);
  const names = new Set(tplEntries(t).map((e) => e[0]));
  const unsupported = [...policies.values()].filter((p) => names.has(p.name) && p.enabled && !p.supported).map((p) => p.name);
  if (unsupported.length) lines.push(`Not available in ${PLATFORMS[state.platform]} ${versionLabel()}, so left out of the file: ${unsupported.join(", ")}.`);
  showNotice(lines.length ? "warn" : "ok", `${replace ? "Replaced your selection with" : "Added"} the template “${t.name}”: ${count} settings.`, lines);
}

const slug = (s) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

// downloadTemplate saves the current selection in the community template format.
function downloadTemplate() {
  const name = $("tplName").value.trim();
  if (!name) { $("tplSaveMsg").textContent = "Give the template a name."; $("tplName").focus(); return; }
  const sel = [...policies.values()].filter((p) => p.enabled).sort((a, b) => a.name.localeCompare(b.name));
  if (!sel.length) { $("tplSaveMsg").textContent = "Select some settings first."; return; }
  const t = { id: slug(name) || "my-template", name, description: $("tplDesc").value.trim() };
  const tags = $("tplTags").value.split(",").map((x) => x.trim()).filter(Boolean);
  if (tags.length) t.tags = tags;
  t.browsers = ["edge"];
  if (state.version !== "latest") t.minVersion = Number(state.version);
  const review = sel.filter((p) => p.review).map((p) => p.name);
  if (review.length) t.review = review;
  for (const p of sel) {
    const key = p.level === "recommended" ? "recommended" : "policies";
    (t[key] ||= {})[p.name] = p.value;
  }
  const a = el("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(t, null, 2) + "\n"], { type: "application/json" }));
  a.download = `${t.id}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  $("tplSaveMsg").textContent = `Downloaded ${t.id}.json with ${sel.length} settings.`;
}

// ---------- panels ----------
function openPanel(id) {
  hideLockTip();
  $(id).hidden = false;
  if (id === "tplPanel") { renderTemplates(); $("tplSearch").focus(); }
  if (id === "helpPanel") $("helpClose").focus();
}
function closePanel(id) { $(id).hidden = true; }
const openPanelId = () => ["tplPanel", "helpPanel"].find((id) => !$(id).hidden);

// ---------- guided tour ----------
// Each step points at one or more elements; a step without targets is centred.
const TOUR = [
  { title: "Welcome", text: "This program builds managed-policy files for Microsoft Edge on Linux. You pick settings with tickboxes, and it writes the JSON file for you. This short tour shows the main parts; it takes about a minute." },
  { sel: ["#platform", "#version"], title: "Platform and version", text: "Choose what your devices run: Linux, and the Microsoft Edge version or Latest. Only settings that exist in that platform and version are listed and written to the file." },
  { sel: [".cats"], title: "Categories", text: "Browse settings by category. The number next to a category shows how many settings you picked there." },
  { sel: ["#search"], title: "Search", text: "Search names, captions, descriptions and categories. Press / to jump here from anywhere, Esc to clear." },
  { sel: ["#rows tr.row"], title: "A setting", text: "Tick the box to include a setting. › shows what it does and which versions support it. On/off settings get Enable and Disable buttons, and Edit opens a form for the value and the level (mandatory or recommended)." },
  { sel: ["#templatesBtn"], title: "Templates", text: "Start from a ready-made set, such as a kiosk, a shared PC or a privacy baseline. Templates come from a community repository on GitHub, and you can save your own selection as a template." },
  { sel: ["#importBtn"], title: "Import", text: "Load a policy file you made before, or drop it anywhere on the page. Your selection is also saved in this browser and comes back next time." },
  { sel: [".steps"], title: "Summary and download", text: "When you're done, click Next (bottom left) to go to the Summary. There you check the list, pick the target (UniconOS / eLux by default), name the file and download it." },
  { sel: ["#helpBtn"], title: "Help", text: "Open the help any time with this button or by pressing ?. You can restart this tour from there." },
];
let tourAt = -1;

function startTour() {
  closePanel("helpPanel");
  closePanel("tplPanel");
  if (!$("editor").hidden) cancelEditor();
  goStep(1);
  tourAt = 0;
  $("tour").hidden = false;
  showTourStep();
}

function endTour() {
  tourAt = -1;
  $("tour").hidden = true;
  try { localStorage.setItem(TOUR_KEY, "1"); } catch (_) { /* storage may be unavailable */ }
}

function tourRect(step) {
  if (!step.sel) return null;
  let r = null;
  for (const sel of step.sel) {
    const e = document.querySelector(sel);
    if (!e || !e.offsetParent) continue;
    const b = e.getBoundingClientRect();
    if (!b.width || !b.height) continue;
    r = r ? { left: Math.min(r.left, b.left), top: Math.min(r.top, b.top), right: Math.max(r.right, b.right), bottom: Math.max(r.bottom, b.bottom) }
      : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
  }
  if (!r) return null;
  // Keep tall targets (the category list) on screen.
  r.bottom = Math.min(r.bottom, window.innerHeight - 8);
  return r;
}

function showTourStep() {
  const step = TOUR[tourAt];
  $("tourStep").textContent = `${tourAt + 1} of ${TOUR.length}`;
  $("tourTitle").textContent = step.title;
  $("tourText").textContent = step.text;
  $("tourBack").disabled = tourAt === 0;
  $("tourNext").textContent = tourAt === TOUR.length - 1 ? "Done" : "Next";
  placeTour();
  $("tourNext").focus();
}

function placeTour() {
  if (tourAt < 0) return;
  const hole = $("tourHole");
  const card = $("tourCard");
  const r = tourRect(TOUR[tourAt]);
  const pad = 6;
  const cw = card.offsetWidth, ch = card.offsetHeight;
  const vw = window.innerWidth, vh = window.innerHeight;
  if (!r) {
    hole.classList.add("none");
    card.style.left = `${(vw - cw) / 2}px`;
    card.style.top = `${Math.max(12, (vh - ch) / 2.5)}px`;
    return;
  }
  hole.classList.remove("none");
  Object.assign(hole.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.right - r.left + 2 * pad}px`, height: `${r.bottom - r.top + 2 * pad}px` });
  let left, top;
  if (r.bottom + 14 + ch < vh) { top = r.bottom + 14; left = r.left; }           // below
  else if (r.top - 14 - ch > 0) { top = r.top - 14 - ch; left = r.left; }       // above
  else if (r.right + 14 + cw < vw) { left = r.right + 14; top = r.top; }        // right
  else { left = r.left - 14 - cw; top = r.top; }                                // left
  card.style.left = `${Math.min(Math.max(12, left), vw - cw - 12)}px`;
  card.style.top = `${Math.min(Math.max(12, top), vh - ch - 12)}px`;
}

function tourMove(d) {
  const n = tourAt + d;
  if (n < 0) return;
  if (n >= TOUR.length) { endTour(); return; }
  tourAt = n;
  showTourStep();
}

// ---------- setup ----------
function fillVersions(keep) {
  const sel = $("version");
  sel.replaceChildren(new Option("Latest", "latest"));
  for (const v of versionsFor()) sel.append(new Option(String(v), String(v)));
  sel.value = [...sel.options].some((o) => o.value === String(keep)) ? String(keep) : "latest";
  state.version = sel.value;
}

// ---------- new release banner ----------
// The program asks GitHub once per run for its releases. A banner names the
// newest one and shows the notes of every release since the running version.
async function checkUpdate() {
  let u;
  try { u = await (await fetch("/api/update")).json(); } catch (_) { return; }
  if (!u || !u.available) return;
  let dismissed = "";
  try { dismissed = localStorage.getItem(UPDATE_KEY) || ""; } catch (_) { /* storage may be unavailable */ }
  if (dismissed === u.latest) return;
  renderUpdate(u);
}

function renderUpdate(u) {
  showBannerIn($("updateBanner"), "update", (box) => {
    const t = el("div", "b-text");
    const more = u.newer.length > 1 ? ` ${u.newer.length} releases since yours.` : "";
    t.append(el("div", "b-title", `A new version is out: ${u.latest} (you have ${u.current}).${more}`));
    const d = el("details", "release-notes");
    d.append(el("summary", null, u.newer.length > 1 ? "What's new in these releases" : `What's new in ${u.latest}`));
    const list = el("div", "release-list");
    for (const r of u.newer) list.append(releaseBlock(r));
    d.append(list);
    t.append(d);
    const acts = el("div", "b-actions");
    const dl = safeLink(u.url, "Download " + u.latest, "btn-outline btn-small");
    if (dl) acts.append(dl);
    const close = el("button", "icon-btn", "✕");
    close.type = "button";
    close.title = `Hide until a version newer than ${u.latest} is out`;
    close.setAttribute("aria-label", "Dismiss");
    close.addEventListener("click", () => {
      try { localStorage.setItem(UPDATE_KEY, u.latest); } catch (_) { /* storage may be unavailable */ }
      $("updateBanner").hidden = true;
    });
    acts.append(close);
    box.append(el("span", "b-icon", "★"), t, acts);
  });
}

function releaseBlock(r) {
  const sec = el("section", "release");
  const h = el("div", "release-head");
  const title = r.name ? `${r.tag} · ${r.name}` : r.tag;
  h.append(safeLink(r.url, title) || el("span", null, title));
  if (r.published) {
    const d = new Date(r.published);
    if (!isNaN(d)) h.append(el("span", "muted small", " " + d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })));
  }
  sec.append(h);
  sec.append(renderNotes(r.notes || "No release notes."));
  return sec;
}

// safeLink makes a link that opens in a new tab, for https addresses only.
function safeLink(href, text, cls) {
  let u;
  try { u = new URL(href); } catch (_) { return null; }
  if (u.protocol !== "https:") return null;
  const a = el("a", cls || null, text);
  a.href = u.href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

// renderNotes turns GitHub release notes (a little Markdown) into elements,
// using text nodes only: headings, bullet lists, paragraphs, bold and links.
function renderNotes(md) {
  const out = el("div", "notes");
  let list = null;
  let para = null;
  for (const raw of md.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    if (!line) { list = null; para = null; continue; }
    let m;
    if ((m = line.match(/^#{1,6}\s+(.*)$/))) {
      list = null; para = null;
      const h = el("div", "notes-h");
      inline(h, m[1]);
      out.append(h);
    } else if ((m = line.match(/^[*-]\s+(.*)$/))) {
      para = null;
      if (!list) { list = el("ul"); out.append(list); }
      const li = el("li");
      inline(li, m[1]);
      list.append(li);
    } else {
      list = null;
      if (!para) { para = el("p"); out.append(para); } else para.append(document.createTextNode(" "));
      inline(para, line);
    }
  }
  return out;
}

// inline adds text with **bold** and bare https links to parent.
function inline(parent, text) {
  for (const part of text.split(/(\*\*[^*]+\*\*)/)) {
    if (!part) continue;
    const bold = part.startsWith("**") && part.endsWith("**") && part.length > 4;
    const target = bold ? el("strong") : parent;
    const body = bold ? part.slice(2, -2) : part;
    for (const bit of body.split(/(https:\/\/[^\s)]+)/)) {
      if (!bit) continue;
      if (bit.startsWith("https://")) {
        const a = safeLink(bit, shortLink(bit));
        target.append(a || document.createTextNode(bit));
      } else target.append(document.createTextNode(bit));
    }
    if (bold) parent.append(target);
  }
}

// shortLink shows pull requests as #12 and comparisons as v1.2.0...v1.3.0.
function shortLink(href) {
  let m;
  if ((m = href.match(/\/pull\/(\d+)\/?$/))) return "#" + m[1];
  if ((m = href.match(/\/compare\/([^/]+)$/))) return m[1];
  return href;
}

// ---------- download status ----------
let pollTimer = null;

const mb = (n) => (n / 1e6).toFixed(1) + " MB";
const hostOf = (u) => { try { return new URL(u).host; } catch (_) { return u; } };

function showBanner(kind, build) { showBannerIn($("dlBanner"), kind, build); }

function showBannerIn(b, kind, build) {
  b.className = "banner " + kind;
  b.replaceChildren();
  build(b);
  b.hidden = false;
}

function renderStatus(s) {
  const b = $("dlBanner");
  if (s.state === "downloading" || s.state === "idle") {
    showBanner("info", (box) => {
      const t = el("div", "b-text");
      t.append(el("span", "b-title", `Downloading the latest policy templates from ${hostOf(s.url || "")}…`));
      const parts = [];
      if (s.bytes) parts.push(mb(s.bytes));
      if (s.elapsed >= 1) parts.push(`${Math.round(s.elapsed)} s`);
      if (parts.length) t.append(document.createTextNode(" " + parts.join(", ")));
      if (s.elapsed > 12) t.append(el("div", "muted small", "This is taking longer than usual. If a firewall silently blocks the download, the built-in copy is used after the time-out."));
      box.append(el("div", "spinner"), t);
    });
    return;
  }
  if (s.state === "live") { b.hidden = true; return; }
  // state === "embedded"
  if (s.offline) {
    showBanner("info", (box) => {
      box.append(el("span", "b-icon", "ⓘ"), el("div", "b-text", `Offline mode (-offline): using the built-in policy templates ${s.version}. Start without -offline to get the newest policies.`));
    });
    return;
  }
  showBanner("warn", (box) => {
    const t = el("div", "b-text");
    t.append(el("div", "b-title", "Could not download the latest policy templates."));
    t.append(el("div", null, s.reason || "The download failed."));
    t.append(el("div", null, `Using the built-in copy instead (version ${s.version}, ${s.policies} policies). Policies added after that version are missing.`));
    const d = el("details");
    d.append(el("summary", null, "Details and how to fix it"));
    const ul = el("ul");
    const li1 = el("li", null, "Allow HTTPS access to ");
    li1.append(el("code", null, s.url), document.createTextNode(" in the firewall or proxy."));
    const li2 = el("li", null, "Behind a proxy, start the program with the ");
    li2.append(el("code", null, "HTTPS_PROXY"), document.createTextNode(" environment variable set, for example "), el("code", null, "HTTPS_PROXY=http://proxy.example:8080"), document.createTextNode("."));
    ul.append(li1, li2);
    d.append(ul);
    if (s.detail) { const p = el("p", "muted small", "Error: "); p.append(el("code", null, s.detail)); d.append(p); }
    t.append(d);
    const retry = el("button", "btn-outline btn-small", "Retry");
    retry.type = "button";
    retry.addEventListener("click", () => $("refreshSchema").click());
    box.append(el("span", "b-icon", "⚠"), t, retry);
  });
}

async function pollStatus() {
  clearTimeout(pollTimer);
  try {
    const s = await (await fetch("/api/status")).json();
    renderStatus(s);
    if (s.state === "downloading" || s.state === "idle") pollTimer = setTimeout(pollStatus, 400);
  } catch (_) {
    pollTimer = setTimeout(pollStatus, 1000);
  }
}

async function loadTemplates(refresh) {
  $("schemaInfo").textContent = refresh ? "Downloading policy templates…" : "Loading policy templates…";
  const req = fetch("/api/templates" + (refresh ? "?refresh=1" : ""));
  setTimeout(pollStatus, 50);
  const res = await req;
  await pollStatus();
  if (!res.ok) throw new Error(await res.text());
  const source = res.headers.get("X-Templates-Source");
  const err = res.headers.get("X-Templates-Error");
  const data = await res.json();
  let info = source === "live" ? `Policy templates ${data.version} (downloaded)` : `Built-in policy templates ${data.version}`;
  if (err) info += " · download failed, see the message above";
  info += ` · ${data.policies.length} policies`;
  $("schemaInfo").textContent = info;
  $("schemaInfo").title = info;
  return data;
}

function render(data, saved) {
  // Keep the current selection when the templates are reloaded.
  const keep = saved || Object.fromEntries([...policies.values()].filter((p) => p.enabled).map((p) => [p.name, { v: p.value, l: p.level, r: p.review ? 1 : 0 }]));
  templates = data;
  currentMajor = parseInt(String(data.version).split(".")[0], 10) || 0;
  policies.clear();
  for (const def of data.policies) policies.set(def.name, buildPolicy(def));
  for (const [name, s] of Object.entries(keep || {})) {
    const p = policies.get(name);
    if (!p || checkValue(p.def, s.v)) continue;
    p.enabled = true;
    p.value = s.v;
    p.review = !!s.r;
    if ((s.l === "recommended" && p.def.recommendable) || (s.l === "mandatory" && p.def.mandatory)) p.level = s.l;
  }
  fillVersions(state.version);
  applyVersion();
  if (state.step === 2) renderSummary();
}

async function importFile(file) {
  try { importPolicies(JSON.parse(await file.text()), file.name); }
  catch (err) { alert(`Could not import ${file.name}: ${err.message}`); }
}

function wire() {
  $("platform").addEventListener("change", () => {
    state.platform = $("platform").value;
    fillVersions(state.version);
    applyVersion();
    save();
  });
  $("version").addEventListener("change", () => { state.version = $("version").value; applyVersion(); save(); });
  $("search").addEventListener("input", renderTable);
  $("onlySelected").addEventListener("change", renderTable);
  $("sortBtn").addEventListener("click", () => {
    state.sortAsc = !state.sortAsc;
    $("sortIcon").textContent = state.sortAsc ? "↑" : "↓";
    renderTable();
  });
  $("target").addEventListener("change", () => { fillFolders(); renderSummary(); renderTable(); save(); });
  for (const [id, key] of [["folderManaged", "managed"], ["folderRecommended", "recommended"]]) {
    $(id).addEventListener("input", () => { folders[$("target").value][key] = $(id).value; renderSummary(); });
    $(id).addEventListener("change", save);
  }
  $("folderReset").addEventListener("click", () => { folders[$("target").value] = {}; fillFolders(); renderSummary(); save(); });
  $("fileMode").addEventListener("change", () => { renderSummary(); save(); });
  for (const id of ["filenameManaged", "filenameRecommended"]) {
    $(id).addEventListener("input", renderSummary);
    $(id).addEventListener("change", save);
  }
  $("nextBtn").addEventListener("click", () => goStep(2));
  $("backBtn").addEventListener("click", () => goStep(1));
  document.querySelectorAll(".step").forEach((b) => b.addEventListener("click", () => goStep(Number(b.dataset.step))));
  $("dlManaged").addEventListener("click", () => download("mandatory"));
  $("dlRecommended").addEventListener("click", () => download("recommended"));
  $("cpManaged").addEventListener("click", () => copy("mandatory"));
  $("cpRecommended").addEventListener("click", () => copy("recommended"));
  $("downloadBtn").addEventListener("click", () => {
    const { files } = buildOutput();
    const nm = Object.keys(files.mandatory).length;
    const nr = Object.keys(files.recommended).length;
    if (nm || !nr) download("mandatory");
    if (nr) setTimeout(() => download("recommended"), nm ? 400 : 0);
  });
  $("clearAll").addEventListener("click", () => {
    if (!confirm("Clear every selected setting?")) return;
    for (const p of policies.values()) { p.enabled = false; p.review = false; }
    changed();
  });
  $("importBtn").addEventListener("click", () => $("importFile").click());
  $("importFile").addEventListener("change", (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file) importFile(file);
  });
  $("refreshSchema").addEventListener("click", async () => {
    try { render(await loadTemplates(true)); }
    catch (e) { $("schemaInfo").textContent = "Could not load the policy templates: " + e.message; }
  });

  // Templates and help panels
  $("templatesBtn").addEventListener("click", () => openPanel("tplPanel"));
  $("helpBtn").addEventListener("click", () => openPanel("helpPanel"));
  $("tplClose").addEventListener("click", () => closePanel("tplPanel"));
  $("helpClose").addEventListener("click", () => closePanel("helpPanel"));
  for (const id of ["tplPanel", "helpPanel"]) $(id).addEventListener("click", (e) => { if (e.target === $(id)) closePanel(id); });
  $("tplSearch").addEventListener("input", renderTemplates);
  $("tplRefresh").addEventListener("click", () => loadCommunity(true));
  $("tplSourceAdd").addEventListener("click", addSource);
  $("tplSourceInput").addEventListener("keydown", (e) => { if (e.key === "Enter") addSource(); });
  $("tplDownload").addEventListener("click", downloadTemplate);
  $("tourBtn").addEventListener("click", startTour);

  // Guided tour
  $("tourNext").addEventListener("click", () => tourMove(1));
  $("tourBack").addEventListener("click", () => tourMove(-1));
  $("tourSkip").addEventListener("click", endTour);
  window.addEventListener("resize", placeTour);

  // Edit panel
  $("edSave").addEventListener("click", saveEditor);
  $("edCancel").addEventListener("click", cancelEditor);
  $("edClose").addEventListener("click", cancelEditor);
  $("editor").addEventListener("click", (e) => { if (e.target === $("editor")) cancelEditor(); });
  $("edDefault").addEventListener("change", () => $("edValue").classList.toggle("off", $("edDefault").checked));

  // Drag and drop a policy file anywhere to import it.
  document.addEventListener("dragover", (e) => e.preventDefault());
  document.addEventListener("drop", (e) => {
    e.preventDefault();
    const file = e.dataTransfer.files[0];
    if (file) importFile(file);
  });

  document.addEventListener("keydown", (e) => {
    const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName);
    if (tourAt >= 0) {
      if (e.key === "Escape") endTour();
      if (e.key === "ArrowRight") tourMove(1);
      if (e.key === "ArrowLeft") tourMove(-1);
      return;
    }
    const panel = openPanelId();
    if (panel) {
      if (e.key === "Escape") closePanel(panel);
      return;
    }
    if (!$("editor").hidden) {
      if (e.key === "Escape") cancelEditor();
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) saveEditor();
      return;
    }
    if (e.key === "/" && !typing) { e.preventDefault(); $("search").focus(); }
    if (e.key === "?" && !typing) { e.preventDefault(); openPanel("helpPanel"); }
    if (e.key === "Escape" && document.activeElement === $("search")) { $("search").value = ""; renderTable(); }
  });
}

// welcome starts the tour on the first run, and tells people who used an older
// version once about templates and the tour.
function welcome(firstRun) {
  let seen = true;
  try { seen = localStorage.getItem(TOUR_KEY) !== null; } catch (_) { /* storage may be unavailable */ }
  if (seen) return;
  if (firstRun) { startTour(); return; }
  try { localStorage.setItem(TOUR_KEY, "1"); } catch (_) { /* storage may be unavailable */ }
  showNotice("info", "New: ready-made templates, and a short tour of the program.", [], [["Take the tour", startTour], ["Open templates", () => openPanel("tplPanel")]]);
}

(async function main() {
  wire();
  checkUpdate();
  let saved = {};
  let firstRun = false;
  try {
    firstRun = localStorage.getItem(STORE) === null;
    saved = JSON.parse(localStorage.getItem(STORE) || "null") || {};
  } catch (_) { saved = {}; }
  if (saved.platform && PLATFORMS[saved.platform]) { state.platform = saved.platform; $("platform").value = saved.platform; }
  if (saved.version) state.version = saved.version;
  if (saved.target && TARGETS[saved.target]) $("target").value = saved.target;
  for (const k of Object.keys(folders)) if (saved.folders && saved.folders[k] && typeof saved.folders[k] === "object") folders[k] = saved.folders[k];
  fillTargets();
  fillFolders();
  if (saved.fileMode === "one" || saved.fileMode === "split") $("fileMode").value = saved.fileMode;
  if (saved.fileManaged) $("filenameManaged").value = saved.fileManaged;
  if (saved.fileRecommended) $("filenameRecommended").value = saved.fileRecommended;
  try {
    const communityLoad = loadCommunity(false);
    try { elux = await (await fetch("/elux.json")).json(); } catch (_) { elux = null; }
    render(await loadTemplates(false), saved.sel || {});
    ready = true;
    save();
    await communityLoad;
    welcome(firstRun);
  } catch (e) {
    $("schemaInfo").textContent = "Could not load the policy templates: " + e.message;
  }
})();
