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

// Default behavior for ungrouped tabs is when an active tab is moved to another window,
// it will remain active on it's destination window.
// This is in contrast to the behavior for moving a group with an active tab;
// when moving a group which contains the active tab to another window, the group
// will be moved, however the destination window retains its prior active tab.
// This is inconsistent, so following is a fix.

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

browser.runtime.onStartup.addListener(() => TabGroupStates.init());
browser.runtime.onInstalled.addListener(() => TabGroupStates.init());

const suppressTabsOnActivated = new Set();

browser.tabs.onCreated.addListener(async (tab) => {
  if (tab.id === undefined || !tab.active) return;
  console.debug("tabs.onCreated", { id: tab.id, groupId: tab.groupId });
  suppressTabsOnActivated.add(tab.id);
  if (tab.groupId === -1) return;
  await Promise.allSettled([
    TabGroupStates.setActiveTab(tab.groupId, tab.id),
    collapseInactiveGroups(tab.windowId, tab.groupId),
  ]);
});

browser.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  if (suppressTabsOnActivated.delete(tabId)) return;
  const { groupId } = await browser.tabs.get(tabId);
  console.debug("tabs.onActivated", { id: tabId, groupId });
  if (groupId === -1) return;
  await Promise.allSettled([
    TabGroupStates.setActiveTab(groupId, tabId),
    collapseInactiveGroups(windowId, groupId),
  ]);
});

browser.tabs.onRemoved.addListener(async (tabId) => {
  console.debug("tabs.onRemoved", { id: tabId });
  await TabGroupStates.deleteTab(tabId);
});

browser.tabs.onUpdated.addListener(
  async (tabId, { groupId }, tab) => {
    console.debug("tabs.onUpdated", { id: tabId, active: tab.active, groupId });
    if (groupId === -1) await TabGroupStates.deleteTab(tabId);
    else if (tab.active)
      Promise.allSettled([
        await TabGroupStates.setActiveTab(groupId, tabId),
        await collapseInactiveGroups(tab.windowId, groupId),
      ]);
  },
  { properties: ["groupId"] }
);

browser.tabGroups.onRemoved.addListener(async (group) => {
  console.debug("tabGroups.onRemoved", { groupId: group.id });
  await TabGroupStates.delete(group.id);
});

// TODO: If a group has no active tabs when it is moved, don't expand it.
// TODO: If a group is collapsed when it is moved, don't expand it. Undecided if the active tab should be focused.
browser.tabGroups.onMoved.addListener(async (group) => {
  const { activeTabId } = await TabGroupStates.get(group.id);
  console.debug("tabGroups.onMoved", { groupId: group.id, activeTabId });
  await collapseInactiveGroups(group.windowId, group.id);
  if (activeTabId === undefined) return;
  const tab = await browser.tabs.get(activeTabId);
  if (tab.groupId === group.id && tab.windowId === group.windowId)
    await browser.tabs.update(tab.id, { active: true });
});

browser.tabGroups.onUpdated.addListener(async (group) => {
  console.debug("tabGroups.onUpdated", { groupId: group.id });
});
