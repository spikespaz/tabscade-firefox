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
