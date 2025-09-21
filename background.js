/**
 * @param {number} windowId
 * @param {number} exceptGroupId
 */
async function collapseAllGroups(windowId, exceptGroupId) {
  let expanded = await browser.tabGroups.query({
    windowId,
    collapsed: false,
  });
  for (const group of expanded)
    if (group.id !== exceptGroupId)
      await browser.tabGroups.update(group.id, { collapsed: true });
}

browser.tabs.onCreated.addListener(async (tab) => {
  if (tab.groupId !== -1) await collapseAllGroups(tab.windowId, tab.groupId);
});

browser.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  let groupId = (await browser.tabs.get(tabId)).groupId;
  if (groupId !== -1) await collapseAllGroups(windowId, groupId);
});

browser.tabs.onMoved.addListener(async (tabId, moveInfo) => {
  let groupId = (await browser.tabs.get(tabId)).groupId;
  if (groupId !== -1) await collapseAllGroups(moveInfo.windowId, groupId);
});

browser.tabGroups.onMoved.addListener(async (group) => {
  await collapseAllGroups(group.windowId, group.id);
});

// Default behavior for ungrouped tabs is when an active tab is moved to another window,
// it will remain active on it's destination window.
// This is in contrast to the behavior for moving a group with an active tab;
// when moving a group which contains the active tab to another window, the group
// will be moved, however the destination window retains its prior active tab.
// This is inconsistent, so following is a fix.

class ActiveGroupedTabs {
  static #storeKey = "activeGroupedTabs";

  /** @type {Promise<void> | undefined} */
  static #init = undefined;
  /** @type {Map<number, number> | undefined} groupId -> tabId */
  static #state = undefined;

  static init() {
    if (this.#init !== undefined) return this.#init;

    this.#init = (async () => {
      if (this.#state !== undefined) return;

      const { [this.#storeKey]: data } = await browser.storage.local.get(
        this.#storeKey
      );
      if (data && typeof data === "object") {
        this.#state = new Map(
          Object.entries(data).map(([groupId, tabId]) => [
            Number(groupId),
            tabId,
          ])
        );
      } else {
        this.#state = new Map();
      }

      let activeTabs = await browser.tabs.query({ active: true });
      for (const tab of activeTabs)
        if (tab.groupId != -1) this.#state.set(tab.groupId, tab.id);

      void this.#store();
    })().catch((err) => {
      this.#init = undefined;
      throw err;
    });

    return this.#init;
  }

  static async #store() {
    await this.init();
    const data = Object.fromEntries(this.#state);
    await browser.storage.local.set({ [this.#storeKey]: data });
  }

  static async set(groupId, tabId) {
    console.debug("set", { groupId, tabId });
    await this.init();
    this.#state.set(groupId, tabId);
    void this.#store();
  }

  static async get(groupId) {
    console.debug("get", { groupId });
    await this.init();
    return this.#state.get(groupId);
  }

  static async delete(groupId) {
    console.debug("delete", { groupId });
    await this.init();
    const ok = this.#state.delete(groupId);
    if (ok) void this.#store();
    return ok;
  }

  static async entries() {
    await this.init();
    return this.#state.entries();
  }
}

browser.runtime.onStartup.addListener(() => ActiveGroupedTabs.init());
browser.runtime.onInstalled.addListener(() => ActiveGroupedTabs.init());

const suppressOnActivated = new Set();

browser.tabs.onCreated.addListener(async (tab) => {
  if (tab.id === undefined || !tab.active) return;
  console.debug("tabs.onCreated", { id: tab.id });
  suppressOnActivated.add(tab.id);
  if (tab.groupId !== -1) await ActiveGroupedTabs.set(tab.groupId, tab.id);
});

browser.tabs.onActivated.addListener(async ({ tabId }) => {
  if (suppressOnActivated.delete(tabId)) return;
  console.debug("tabs.onActivated", { id: tabId });
  const tab = await browser.tabs.get(tabId);
  if (tab.groupId !== -1) await ActiveGroupedTabs.set(tab.groupId, tab.id);
});

async function deleteGroupedTabId(id) {
  for (const [groupId, tabId] of await ActiveGroupedTabs.entries())
    if (tabId === id) await ActiveGroupedTabs.delete(groupId);
}

browser.tabs.onRemoved.addListener(async (tabId) => {
  console.debug("tabs.onRemoved", { id: tabId });
  await deleteGroupedTabId(tabId);
});

// Emits for `onDetached`, and `onMoved`.
browser.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!("groupId" in changeInfo)) return; // should not be undefined
  console.debug("tabs.onUpdated", {
    id: tabId,
    active: tab.active,
    groupId: changeInfo.groupId,
  });
  if (changeInfo.groupId == -1) await deleteGroupedTabId(tabId);
  else if (tab.active) await ActiveGroupedTabs.set(changeInfo.groupId, tabId);
});

browser.tabGroups.onRemoved.addListener(async (group) => {
  console.debug("tabGroups.onRemoved", { groupId: group.id });
  await ActiveGroupedTabs.delete(group.id);
});

// TODO: If a group has no active tabs when it is moved, don't expand it.
// TODO: If a group is collapsed when it is moved, don't expand it. Undecided if the active tab should be focused.
browser.tabGroups.onMoved.addListener(async (group) => {
  const activeTabId = await ActiveGroupedTabs.get(group.id);
  console.debug("tabGroups.onMoved", { groupId: group.id, activeTabId });
  if (activeTabId === undefined) return;
  const tab = await browser.tabs.get(activeTabId);
  if (tab.groupId === group.id && tab.windowId === group.windowId)
    await browser.tabs.update(tab.id, { active: true });
});

browser.tabGroups.onUpdated.addListener(async (group) => {
  console.debug("tabGroups.onUpdated", { groupId: group.id });
});
