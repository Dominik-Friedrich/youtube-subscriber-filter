"use strict";
(() => {
  const { YSF } = globalThis;
  const $ = (id) => document.getElementById(id);
  const form = $("form");
  const ORIGINS = { origins: ["https://www.youtube.com/*"] };
  const CHECKBOXES = ["enabled", "includeShorts"];
  const NUMBERS = Object.keys(YSF.LIMITS);
  const MAX_ROWS = 300;

  let settings = YSF.DEFAULTS;
  let channels = [];
  let pauseTimer = 0;

  // --- Settings -----------------------------------------------------------

  function fillForm() {
    for (const name of CHECKBOXES) form.elements[name].checked = settings[name];
    for (const name of NUMBERS) {
      if (form.elements[name] !== document.activeElement) form.elements[name].value = settings[name];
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
        : `Hiding homepage videos from channels with fewer than ${settings.minSubscribers.toLocaleString()} subscribers.`;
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

  // --- Cached channels ----------------------------------------------------

  const cell = (text, className) => {
    const td = document.createElement("td");
    td.textContent = text;
    if (className) td.className = className;
    return td;
  };

  function renderRow(entry) {
    const row = document.createElement("tr");
    const link = document.createElement("a");
    link.href = "https://www.youtube.com/channel/" + entry.id;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = entry.title || entry.handle || entry.id;
    const name = cell("");
    name.append(link);

    const hidden = YSF.decide([entry], settings) === "hide";
    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.textContent = "Refresh";
    refresh.setAttribute("aria-label", "Refresh " + link.textContent);
    refresh.addEventListener("click", async () => {
      refresh.disabled = true;
      $("message").textContent = "";
      const result = await browser.runtime.sendMessage({ type: "ysf:refresh", id: entry.id });
      refresh.disabled = false;
      if (!result?.error) return; // storage.onChanged redraws the table
      $("message").textContent =
        result.error === "no-youtube-tab"
          ? "Open YouTube in a tab, then refresh again."
          : "Couldn't refresh that channel. Try again later.";
    });
    const actions = cell("");
    actions.append(refresh);

    row.append(
      name,
      cell(entry.count === null ? "Unknown" : entry.count.toLocaleString(), "number"),
      cell(hidden ? "Hidden" : "Shown", hidden ? "is-hidden" : ""),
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
    $("rows").replaceChildren(...matches.slice(0, MAX_ROWS).map(renderRow));
    $("empty").hidden = matches.length > 0 && matches.length <= MAX_ROWS;
    $("empty").textContent = !channels.length
      ? "Nothing cached yet. Open the YouTube homepage and channels will appear here."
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
    fillForm();
    renderChannels();
  }

  $("search").addEventListener("input", renderChannels);
  $("clear").addEventListener("click", async () => {
    await browser.runtime.sendMessage({ type: "ysf:clear-cache" });
    $("message").textContent = "Cache cleared.";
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
