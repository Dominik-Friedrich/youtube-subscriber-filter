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

    /** [key, entry] of everything stored under a prefix. */
    async #list(...prefixes) {
      const all = Object.entries(await this.storage.get(null));
      return prefixes.map((prefix) => all.filter(([key]) => key.startsWith(prefix)));
    }

    async clear() {
      const lists = await this.#list(YSF.CHANNEL_PREFIX, YSF.ALIAS_PREFIX);
      await this.storage.remove(lists.flat().map(([key]) => key));
    }

    /** Removes expired entries, then the oldest ones beyond the size limit. */
    async prune() {
      const settings = this.getSettings();
      const now = this.now();
      const remove = [];
      for (const list of await this.#list(YSF.CHANNEL_PREFIX, YSF.ALIAS_PREFIX)) {
        const fresh = [];
        for (const item of list) {
          if (YSF.isFresh(item[1], settings, now)) fresh.push(item);
          else remove.push(item[0]);
        }
        fresh.sort(([, a], [, b]) => b.fetchedAt - a.fetchedAt);
        remove.push(...fresh.slice(YSF.MAX_CACHED).map(([key]) => key));
      }
      if (remove.length) await this.storage.remove(remove);
    }
  };

  if (typeof module !== "undefined") module.exports = YSF;
})();
