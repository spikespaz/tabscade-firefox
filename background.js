/**
 * @typedef {{ activeTabId: number | undefined }} TabGroupState
 * @typedef {(groupId: number, tabId: number) => void | Promise<void>} SetActiveTabListener
 */

/**
 * @param {number} windowId
 * @param {number} activeGroupId
 */
async function collapseInactiveGroups(windowId, activeGroupId) {
  const groups = await browser.tabGroups.query({ windowId, collapsed: false });
  const groupIds = groups
    .filter((group) => group.id !== activeGroupId)
    .map((group) => group.id);
  console.debug("collapse", groupIds);
  await Promise.allSettled(
    groupIds.map((id) => browser.tabGroups.update(id, { collapsed: true }))
  );
}

class TabGroupStates {
  static #storeKey = "tabGroups";

  /** @type {Promise<void> | undefined} */
  static #init = undefined;
  /** @type {Map<number, TabGroupState> | undefined} groupId -> TabGroupState */
  static #state = undefined;

  /**
   * @type {{
   *   setActiveTab: Set<SetActiveTabListener>,
   * }}
   */
  static listeners = {
    setActiveTab: new Set(),
  };

  static init() {
    if (this.#init !== undefined) return this.#init;

    this.#init = (async () => {
      if (this.#state !== undefined) return;

      const store = await browser.storage.local.get(this.#storeKey);
      const { [this.#storeKey]: data } = store;
      if (Array.isArray(data)) this.#state = new Map(data);
      else this.#state = new Map();

      let activeTabs = await browser.tabs.query({ active: true });
      for (const tab of activeTabs)
        if (tab.groupId != -1) this.#getState(tab.groupId).activeTabId = tab.id;

      void this.#store();
    })().catch((err) => {
      this.#init = undefined;
      throw err;
    });

    return this.#init;
  }

  static #debug(...params) {
    console.debug(`[${this.name}]`, ...params);
  }

  static installListeners() {
    browser.tabs.onActivated.addListener(async ({ tabId }) => {
      const { groupId } = await browser.tabs.get(tabId);
      this.#debug("tabs.onActivated", { tabId, groupId });
      if (groupId !== -1) await this.setActiveTab(groupId, tabId);
    });

    browser.tabs.onRemoved.addListener(async (tabId) => {
      this.#debug("tabs.onRemoved", { tabId });
      await this.deleteTab(tabId);
    });

    browser.tabs.onUpdated.addListener(
      async (tabId, { groupId }, tab) => {
        this.#debug("tabs.onUpdated", { tabId, groupId });
        if (groupId === -1) await this.deleteTab(tabId);
        else if (tab.active) {
          await this.deleteTab(tabId);
          await this.setActiveTab(groupId, tabId);
        }
      },
      { properties: ["groupId"] }
    );

    browser.tabGroups.onRemoved.addListener(async (group) => {
      this.#debug("tabGroups.onRemoved", { groupId: group.id });
      await this.delete(group.id);
    });
  }

  // TODO: Refactor to remove this, ensure that each `groupId` that can be queried already exists.
  static #getState(groupId) {
    let state = this.#state.get(groupId);
    if (state === undefined) {
      state = { activeTabId: undefined };
      this.#state.set(groupId, state);
    }
    return state;
  }

  static async #store() {
    await this.init();
    await browser.storage.local.set({
      [this.#storeKey]: Array.from(this.#state),
    });
  }

  static async get(groupId) {
    this.#debug("get", { groupId });
    await this.init();
    return this.#state.get(groupId);
  }

  static async delete(groupId) {
    this.#debug("delete", { groupId });
    await this.init();
    const ok = this.#state.delete(groupId);
    if (ok) void this.#store();
    return ok;
  }

  static async setActiveTab(groupId, tabId) {
    this.#debug("setActiveTab", { groupId, tabId });
    if (groupId === -1) return;
    await this.init();
    const state = this.#getState(groupId);
    if (state.activeTabId !== tabId) {
      state.activeTabId = tabId;
      void this.#store();
    }
    for (const listener of this.listeners.setActiveTab)
      await listener(groupId, tabId);
  }

  static async deleteTab(id) {
    this.#debug("deleteTab", { id });
    for (const [_, groupState] of await this.entries())
      if (groupState.activeTabId === id) {
        groupState.activeTabId = undefined;
        void this.#store();
        return;
      }
  }

  static async entries() {
    await this.init();
    return this.#state.entries();
  }
}

TabGroupStates.installListeners();
browser.runtime.onStartup.addListener(() => TabGroupStates.init());
browser.runtime.onInstalled.addListener(() => TabGroupStates.init());

TabGroupStates.listeners.setActiveTab.add(async (groupId, _) => {
  const { windowId } = await browser.tabGroups.get(groupId);
  await collapseInactiveGroups(windowId, groupId);
});

// Default behavior for ungrouped tabs is when an active tab is moved to another window,
// it will remain active on it's destination window.
// This is in contrast to the behavior for moving a group with an active tab;
// when moving a group which contains the active tab to another window, the group
// will be moved, however the destination window retains its prior active tab.
// This is inconsistent, so following is a fix.
//
// TODO: If a group has no active tabs when it is moved, don't expand it.
// TODO: If a group is collapsed when it is moved, don't expand it. Undecided if the active tab should be focused.

/**
 * @type {{
 *   init?: Promise<void>,
 *   attached: Set<number>,
 *   detached: Set<number>,
 * }}
 */
const activeTabIds = {
  attached: new Set(),
  detached: new Set(),
};

async function initActiveTabIds() {
  if (activeTabIds.init) return activeTabIds.init;
  activeTabIds.init = (async () => {
    const tabs = await browser.tabs.query({ active: true });
    activeTabIds.attached = new Set(tabs.map((tab) => tab.id));
  })();
  return activeTabIds.init;
}

browser.runtime.onStartup.addListener(initActiveTabIds);
browser.runtime.onInstalled.addListener(initActiveTabIds);

browser.tabs.onActivated.addListener(async ({ tabId, previousTabId }) => {
  console.log("[activeTabIds] tabs.onActivated", { tabId, previousTabId });
  await initActiveTabIds();
  activeTabIds.attached.add(tabId);
  if (previousTabId !== undefined) activeTabIds.attached.delete(previousTabId);
});

browser.tabs.onRemoved.addListener(async (tabId) => {
  console.log("[activeTabIds] tabs.onRemoved", { tabId });
  await initActiveTabIds();
  activeTabIds.attached.delete(tabId);
});

browser.tabs.onDetached.addListener(async (tabId) => {
  console.log("[activeTabIds] tabs.onDetached", { tabId });
  await initActiveTabIds();
  if (activeTabIds.attached.delete(tabId)) activeTabIds.detached.add(tabId);
});

browser.tabs.onAttached.addListener(async (tabId) => {
  console.log("[activeTabIds] tabs.onAttached", { tabId });
  await initActiveTabIds();
  if (activeTabIds.detached.delete(tabId))
    await browser.tabs.update(tabId, { active: true });
});
