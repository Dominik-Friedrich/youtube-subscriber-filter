"use strict";
(() => {
  const { YSF } = globalThis;
  const $ = (id) => document.getElementById(id);
  const form = $("form");
  const ORIGINS = { origins: ["https://www.youtube.com/*"] };
  const CHECKBOXES = ["enabled", "includeShorts", ...YSF.PLACE_SETTINGS];
  const NUMBERS = Object.keys(YSF.LIMITS);
  const DURATIONS = { cacheHours: "cacheUnit", unknownCacheHours: "unknownCacheUnit" };
  const MAX_ROWS = 300;

  let settings = YSF.DEFAULTS;
  let channels = [];
  let allowed = new Map(); // channel ID -> whitelist entry
  let pauseTimer = 0;

  // --- Settings -----------------------------------------------------------

  /** The number field's limits depend on the unit; storage is always in hours. */
  function setDurationLimits(name) {
    const field = form.elements[name];
    const unitHours = YSF.UNIT_HOURS[form.elements[DURATIONS[name]].value];
    const [min, max] = YSF.LIMITS[name];
    field.min = Math.ceil((min / unitHours) * 100) / 100;
    field.max = Math.floor(max / unitHours);
    return unitHours;
  }

  function fillForm() {
    for (const name of CHECKBOXES) form.elements[name].checked = settings[name];
    for (const name of NUMBERS) {
      const field = form.elements[name];
      let value = settings[name];
      if (DURATIONS[name]) {
        form.elements[DURATIONS[name]].value = settings[DURATIONS[name]];
        value = Math.round((value / setDurationLimits(name)) * 100) / 100;
      }
      if (field !== document.activeElement) field.value = value;
    }
    form.elements.unknownPolicy.value = settings.unknownPolicy;
    showStatus();
  }

  function showStatus() {
    clearTimeout(pauseTimer);
    const left = settings.pausedUntil - Date.now();
    const paused = settings.enabled && left > 0;
    if (paused) pauseTimer = setTimeout(showStatus, Math.min(left + 100, 2 ** 31 - 1));
    const time = new Date(settings.pausedUntil).toLocaleTimeString([], { timeStyle: "short" });
    $("status").textContent = !settings.enabled
      ? "Filtering is off."
      : paused
        ? `Paused until ${time}.`
        : `Hiding videos from channels with fewer than ${settings.minSubscribers.toLocaleString()} subscribers.`;
    $("pause").textContent = paused ? "Resume now" : "Pause for 1 hour";
    $("pause").disabled = !settings.enabled;
  }

  async function save(changes) {
    settings = YSF.normalizeSettings({ ...settings, ...changes });
    await browser.storage.local.set({ [YSF.SETTINGS_KEY]: settings });
    $("saved").textContent = "Saved";
    setTimeout(() => ($("saved").textContent = ""), 1500);
    showStatus();
    renderChannels();
  }

  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("change", ({ target }) => {
    // Number and unit are saved together: 3 hours -> 3 days, not 0.13 days.
    const duration = Object.keys(DURATIONS).find((n) => [n, DURATIONS[n]].includes(target.name));
    if (duration) {
      const unitHours = setDurationLimits(duration);
      const field = form.elements[duration];
      if (!field.reportValidity()) return;
      const unit = DURATIONS[duration];
      save({ [duration]: field.valueAsNumber * unitHours, [unit]: form.elements[unit].value });
      return;
    }
    if (!target.name || !target.reportValidity()) return;
    const value =
      target.type === "checkbox" ? target.checked
      : target.type === "number" ? target.valueAsNumber
      : target.value;
    save({ [target.name]: value });
  });
  $("pause").addEventListener("click", () =>
    save({ pausedUntil: settings.pausedUntil > Date.now() ? 0 : Date.now() + 3_600_000 }),
  );
  $("defaults").addEventListener("click", async () => {
    await save(YSF.DEFAULTS);
    fillForm();
  });

  // --- Whitelist ----------------------------------------------------------

  const nameOf = (entry) => entry.title || entry.handle || entry.id;

  /**
   * Redraws a list without losing keyboard focus: it returns to the same control,
   * or to the one now in its place, or to `fallback`.
   */
  function redraw(container, nodes, fallback) {
    const focusable = () => [...container.querySelectorAll("a, button")];
    const index = focusable().indexOf(document.activeElement);
    const key = document.activeElement.dataset.key;
    container.replaceChildren(...nodes);
    if (index < 0) return;
    const now = focusable();
    const target = now.find((el) => el.dataset.key === key) || now[Math.min(index, now.length - 1)] || fallback;
    target.focus({ preventScroll: true });
  }

  function channelLink(entry) {
    const link = document.createElement("a");
    link.href = "https://www.youtube.com/channel/" + entry.id;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = nameOf(entry);
    link.dataset.key = "link:" + entry.id;
    return link;
  }

  function makeButton(text, label, id, onClick) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.setAttribute("aria-label", label);
    button.dataset.key = `${text}:${id}`;
    button.addEventListener("click", onClick);
    return button;
  }

  function renderAllowed() {
    const list = [...allowed.values()].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
    $("allow-total").textContent = list.length ? `(${list.length.toLocaleString()})` : "";
    redraw(
      $("allow-list"),
      list.map((entry) => {
        const item = document.createElement("li");
        const name = document.createElement("span");
        name.append(channelLink(entry));
        if (entry.handle && entry.handle !== nameOf(entry)) {
          const handle = document.createElement("small");
          handle.textContent = entry.handle;
          name.append(handle);
        }
        const remove = makeButton("Remove", `Remove ${nameOf(entry)} from the whitelist`, entry.id, () =>
          browser.storage.local.remove(YSF.ALLOW_PREFIX + entry.id),
        );
        item.append(name, remove);
        return item;
      }),
      $("allow-input"),
    );
  }

  /** Looks the channel up, then whitelists it. @returns the message to show */
  async function addToWhitelist(text) {
    const ref = YSF.parseChannelInput(text);
    if (!ref) return { error: "Enter an @handle, a channel link or a channel ID." };
    const found = await browser.runtime.sendMessage({ type: "ysf:lookup", ref });
    if (found?.error === "no-youtube-tab") {
      return { error: "Open YouTube in a tab, then add the channel again." };
    }
    if (found?.error === "not-found") {
      return { error: "YouTube has no channel with that name or ID." };
    }
    if (!found?.id || !(found.title || found.handle)) return { error: "Couldn't look up that channel. Try again in a minute." };
    const key = YSF.ALLOW_PREFIX + found.id;
    if ((await browser.storage.local.get(key))[key]) return { text: `${nameOf(found)} is already on the whitelist.` };
    await browser.storage.local.set(YSF.allowEntry(found));
    return { text: `Added ${nameOf(found)}.` };
  }

  $("allow-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    $("allow-add").disabled = true;
    $("allow-message").textContent = "Looking up…";
    const result = await addToWhitelist($("allow-input").value).catch(() => ({
      error: "Something went wrong. Try again.",
    }));
    $("allow-add").disabled = false;
    $("allow-message").textContent = result.error || result.text;
    if (!result.error) $("allow-input").value = "";
  });

  // --- Cached channels ----------------------------------------------------

  const cell = (text, className) => {
    const td = document.createElement("td");
    td.textContent = text;
    if (className) td.className = className;
    return td;
  };

  const refreshing = new Set(); // channel IDs

  async function refreshChannel(id) {
    if (refreshing.has(id)) return;
    refreshing.add(id);
    $("message").textContent = "";
    renderChannels();
    const result = await browser.runtime
      .sendMessage({ type: "ysf:refresh", id })
      .catch((error) => ({ error: String(error) }));
    refreshing.delete(id);
    renderChannels(); // storage.onChanged brings the new count
    if (!result?.error) return;
    $("message").textContent =
      result.error === "no-youtube-tab"
        ? "Open YouTube in a tab, then refresh again."
        : "Couldn't refresh that channel. Try again later.";
  }

  function renderRow(entry) {
    const row = document.createElement("tr");
    const name = cell("");
    name.append(channelLink(entry));

    const isAllowed = allowed.has(entry.id);
    const hidden = !isAllowed && YSF.decide([entry], settings) === "hide";
    const refresh = makeButton("Refresh", "Refresh " + nameOf(entry), entry.id, () => refreshChannel(entry.id));
    // Not `disabled`, which would drop the keyboard focus.
    refresh.setAttribute("aria-disabled", refreshing.has(entry.id));
    const buttons = document.createElement("div");
    buttons.className = "row-actions";
    if (!isAllowed) {
      buttons.append(
        makeButton("Whitelist", `Add ${nameOf(entry)} to the whitelist`, entry.id, () =>
          browser.storage.local.set(YSF.allowEntry(entry)),
        ),
      );
    }
    buttons.append(refresh);
    const actions = cell("");
    actions.append(buttons);

    row.append(
      name,
      cell(entry.count === null ? "Unknown" : entry.count.toLocaleString(), "number"),
      cell(isAllowed ? "Whitelisted" : hidden ? "Hidden" : "Shown", hidden ? "is-hidden" : ""),
      cell(new Date(entry.fetchedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })),
      actions,
    );
    return row;
  }

  function renderChannels() {
    const query = $("search").value.trim().toLowerCase();
    const matches = channels.filter((c) =>
      [c.title, c.handle, c.id].some((v) => v && v.toLowerCase().includes(query)),
    );
    $("total").textContent = channels.length ? `(${channels.length.toLocaleString()})` : "";
    redraw($("rows"), matches.slice(0, MAX_ROWS).map(renderRow), $("search"));
    $("empty").hidden = matches.length > 0 && matches.length <= MAX_ROWS;
    $("empty").textContent = !channels.length
      ? "Nothing cached yet. Open YouTube and channels will appear here."
      : !matches.length
        ? "No cached channel matches."
        : `Showing the ${MAX_ROWS} most recent. Search to find others.`;
    $("clear").disabled = !channels.length;
  }

  async function load() {
    const stored = await browser.storage.local.get(null);
    settings = YSF.normalizeSettings(stored[YSF.SETTINGS_KEY]);
    channels = Object.entries(stored)
      .filter(([key, entry]) => key.startsWith(YSF.CHANNEL_PREFIX) && YSF.isFresh(entry, settings))
      .map(([, entry]) => entry)
      .sort((a, b) => b.fetchedAt - a.fetchedAt);
    allowed = new Map(
      Object.entries(stored)
        .filter(([key]) => key.startsWith(YSF.ALLOW_PREFIX))
        .map(([, entry]) => [entry.id, entry]),
    );
    fillForm();
    renderAllowed();
    renderChannels();
  }

  $("search").addEventListener("input", renderChannels);
  $("clear").addEventListener("click", async () => {
    await browser.runtime.sendMessage({ type: "ysf:clear-cache" });
    $("message").textContent = "Cache cleared. The whitelist is unchanged.";
  });

  // --- Host permission (Firefox lets people withdraw it) ------------------

  async function checkPermission() {
    $("permission").hidden = await browser.permissions.contains(ORIGINS);
  }
  $("grant").addEventListener("click", () => browser.permissions.request(ORIGINS).then(checkPermission));
  browser.permissions.onAdded.addListener(checkPermission);
  browser.permissions.onRemoved.addListener(checkPermission);

  let reload = 0;
  browser.storage.onChanged.addListener(() => {
    clearTimeout(reload);
    reload = setTimeout(load, 100);
  });
  checkPermission();
  load();
})();
