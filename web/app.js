"use strict";

// ---------- state ----------
const $ = (id) => document.getElementById(id);
const DOCS = "https://learn.microsoft.com/deployedge/microsoft-edge-policies/";
const STORE = "epg-state-v1";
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
  return TYPE_LABEL[def.type];
}

// checkValue returns an error text, or "" when the value fits the policy's type.
function checkValue(def, v) {
  switch (def.type) {
    case "boolean": return typeof v === "boolean" ? "" : "must be true or false";
    case "integer": return Number.isInteger(v) ? "" : "must be a whole number";
    case "string": return typeof v === "string" ? "" : "must be a text value";
    case "list": return Array.isArray(v) && v.every((x) => typeof x === "string") ? "" : "must be a list of strings";
    default: return v && typeof v === "object" ? "" : "must be JSON (an object or a list)";
  }
}

function summarize(p) {
  if (!p.enabled) return { text: "Not configured", title: "" };
  const v = p.value;
  let text;
  const choice = p.def.enum && p.def.type !== "list" && p.def.enum.find((c) => c.value === v);
  if (typeof v === "boolean") text = v ? "Enabled" : "Disabled";
  else if (choice) text = `${choice.caption} (${JSON.stringify(v)})`;
  else if (typeof v === "string") text = v === "" ? "(empty)" : v;
  else if (typeof v === "number") text = String(v);
  else if (Array.isArray(v) && v.every((x) => typeof x === "string")) text = v.join(", ") || "(empty list)";
  else if (Array.isArray(v)) text = `${v.length} item(s)`;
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
  return jsonField(value, def.example);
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

function jsonField(value, example) {
  const ta = el("textarea");
  ta.value = JSON.stringify(value ?? {}, null, 2);
  const kind = Array.isArray(value) ? "JSON list [ … ]" : "JSON object { … }";
  ta.rows = Math.min(24, Math.max(6, ta.value.split("\n").length + 1));
  const box = el("div");
  const hint = example ? `${kind}. Prefilled with the example from the policy templates; edit it to fit.` : `${kind}.`;
  box.append(ta, el("p", "hint", hint));
  return {
    el: box,
    get: (errors) => {
      try {
        const v = JSON.parse(ta.value);
        if (!v || typeof v !== "object") throw new Error("the value must be a JSON object { … } or list [ … ]");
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
  tdN.append(el("span", "caption", p.def.caption));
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

  Object.assign(p, { tr, detail, cb, lock, nameCell: tdN, dt, valueCell: tdV, levelCell: tdL, actions: tdA, quick });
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
  $("summaryRows").replaceChildren(...rows.map((p) => {
    const tr = el("tr", "row");
    const n = el("td", "c-name", p.name);
    n.title = p.def.caption;
    if (!p.supported) n.append(el("span", "tag warn", "not in this version"));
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
  if (warnings.length) msgs.push({ level: "warn", text: `Selected but not available in ${PLATFORMS[state.platform]} ${versionLabel()}, so left out: ${warnings.join(", ")}` });
  msgs.push({ level: "ok", text: one ? `${nm} settings in the file.` : `${nm} mandatory and ${nr} recommended settings.` });
  showMessages(msgs);
}

function showMessages(list) {
  $("messages").replaceChildren(...list.map((m) => el("p", "msg " + m.level, m.text)));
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
  let count = 0;
  for (const [name, value] of Object.entries(data)) {
    const p = policies.get(name);
    if (!p) { unknown.push(name); continue; }
    const err = checkValue(p.def, value);
    if (err) { invalid.push(`${name} (${err})`); continue; }
    p.value = value;
    p.enabled = true;
    p.level = level;
    if (level === "recommended" && !p.def.recommendable) { p.level = "mandatory"; levelChanged.push(name); }
    if (level === "mandatory" && !p.def.mandatory) { p.level = "recommended"; levelChanged.push(name); }
    count++;
  }
  return { count, unknown, invalid, levelChanged };
}

function importPolicies(obj, fileNameHint) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("The file is not a JSON object.");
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
    for (const p of policies.values()) if (p.enabled) sel[p.name] = { v: p.value, l: p.level };
    localStorage.setItem(STORE, JSON.stringify({
      platform: state.platform, version: state.version, target: $("target").value, folders, fileMode: $("fileMode").value,
      fileManaged: $("filenameManaged").value, fileRecommended: $("filenameRecommended").value, sel,
    }));
  } catch (_) { /* storage may be unavailable */ }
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
  const keep = saved || Object.fromEntries([...policies.values()].filter((p) => p.enabled).map((p) => [p.name, { v: p.value, l: p.level }]));
  templates = data;
  currentMajor = parseInt(String(data.version).split(".")[0], 10) || 0;
  policies.clear();
  for (const def of data.policies) policies.set(def.name, buildPolicy(def));
  for (const [name, s] of Object.entries(keep || {})) {
    const p = policies.get(name);
    if (!p || checkValue(p.def, s.v)) continue;
    p.enabled = true;
    p.value = s.v;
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
  $("target").addEventListener("change", () => { fillFolders(); renderSummary(); save(); });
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
    for (const p of policies.values()) p.enabled = false;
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
    if (!$("editor").hidden) {
      if (e.key === "Escape") cancelEditor();
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) saveEditor();
      return;
    }
    if (e.key === "/" && !typing) { e.preventDefault(); $("search").focus(); }
    if (e.key === "Escape" && document.activeElement === $("search")) { $("search").value = ""; renderTable(); }
  });
}

(async function main() {
  wire();
  checkUpdate();
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORE) || "null") || {}; } catch (_) { saved = {}; }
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
    render(await loadTemplates(false), saved.sel || {});
    ready = true;
    save();
  } catch (e) {
    $("schemaInfo").textContent = "Could not load the policy templates: " + e.message;
  }
})();
