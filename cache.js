"use strict";
/* Local subscriber cache on browser.storage.local, keyed by canonical channel ID. */
(() => {
  const YSF = (globalThis.YSF = globalThis.YSF || {});

  YSF.ChannelCache = class {
    constructor({ storage, getSettings, now = Date.now }) {
      Object.assign(this, { storage, getSettings, now });
    }

    async #fresh(key) {
      const entry = (await this.storage.get(key))[key];
      return YSF.isFresh(entry, this.getSettings(), this.now()) ? entry : null;
    }

    getChannel(id) {
      return this.#fresh(YSF.CHANNEL_PREFIX + id);
    }

    putChannel(entry) {
      return this.storage.set({ [YSF.CHANNEL_PREFIX + entry.id]: entry });
    }

    async getAlias(path) {
      return (await this.#fresh(YSF.ALIAS_PREFIX + path))?.id ?? null;
    }

    putAlias(path, id) {
      return this.storage.set({ [YSF.ALIAS_PREFIX + path]: { id, fetchedAt: this.now() } });
    }

    async #keys(predicate) {
      const all = await this.storage.get(null);
      return Object.keys(all).filter(
        (key) =>
          (key.startsWith(YSF.CHANNEL_PREFIX) || key.startsWith(YSF.ALIAS_PREFIX)) &&
          predicate(all[key]),
      );
    }

    async clear() {
      await this.storage.remove(await this.#keys(() => true));
    }

    async prune() {
      const settings = this.getSettings();
      const now = this.now();
      await this.storage.remove(await this.#keys((e) => !YSF.isFresh(e, settings, now)));
    }
  };

  if (typeof module !== "undefined") module.exports = YSF;
})();
