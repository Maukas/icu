"use strict";

const STORAGE_KEY = "icuConnectionGraphState";
const MAX_REQUESTS_PER_TAB = 800;
const MAX_TABS = 20;
const BLOCK_RULE_ID_START = 1000;
const SAVE_DELAY_MS = 500;
const WEB_URL_FILTER = { urls: ["http://*/*", "https://*/*"] };
const BLOCKED_RESOURCE_TYPES = [
  "main_frame",
  "sub_frame",
  "stylesheet",
  "script",
  "image",
  "font",
  "object",
  "xmlhttprequest",
  "ping",
  "csp_report",
  "media",
  "websocket",
  "other"
];

let state = {
  tabs: {},
  blockedHosts: {},
  paused: false,
  updatedAt: Date.now()
};

const pendingRequests = new Map();
let saveTimer = null;
let stateReady = initializeState();

function sendRuntimeMessage(message) {
  chrome.runtime.sendMessage(message).catch(() => undefined);
}

async function initializeState() {
  await restoreState();
  await syncBlockRules().catch(() => undefined);
}

function restoreState() {
  return chrome.storage.local.get(STORAGE_KEY).then((stored) => {
    const nextState = stored[STORAGE_KEY];
    if (nextState && typeof nextState === "object") {
      state = {
        tabs: nextState.tabs && typeof nextState.tabs === "object" ? nextState.tabs : {},
        blockedHosts: normalizeBlockedHosts(nextState.blockedHosts),
        paused: Boolean(nextState.paused),
        updatedAt: nextState.updatedAt || Date.now()
      };
    }
  }).catch(() => {
    state = { tabs: {}, blockedHosts: {}, paused: false, updatedAt: Date.now() };
  });
}

function scheduleSave() {
  state.updatedAt = Date.now();
  if (saveTimer) {
    clearTimeout(saveTimer);
  }
  saveTimer = setTimeout(() => {
    saveTimer = null;
    chrome.storage.local.set({ [STORAGE_KEY]: state }).catch(() => undefined);
  }, SAVE_DELAY_MS);
}

function normalizeHost(hostname) {
  if (!hostname) {
    return "";
  }
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host.startsWith("www.") ? host.slice(4) : host;
}

function normalizeBlockedHost(value) {
  if (!value || typeof value !== "string") {
    return "";
  }

  const raw = value.trim().toLowerCase().replace(/^\*\./, "");
  if (!raw || raw === "__navigation__") {
    return "";
  }

  if (raw.includes("://")) {
    return getHost(raw);
  }

  try {
    return normalizeHost(new URL(`https://${raw}`).hostname);
  } catch {
    return "";
  }
}

function normalizeBlockedHosts(value) {
  const blockedHosts = {};
  const entries = Array.isArray(value)
    ? value.map((host) => [host, { host }])
    : Object.entries(value || {});

  entries.forEach(([key, entry]) => {
    const host = normalizeBlockedHost((entry && entry.host) || key);
    if (!host) {
      return;
    }
    const ruleId = Number(entry && entry.ruleId);
    blockedHosts[host] = {
      host,
      ruleId: Number.isFinite(ruleId) && ruleId >= BLOCK_RULE_ID_START ? ruleId : getNextRuleId(blockedHosts),
      createdAt: Number(entry && entry.createdAt) || Date.now()
    };
  });

  return blockedHosts;
}

function getHost(value) {
  if (!value || typeof value !== "string") {
    return "";
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "";
    }
    return normalizeHost(url.hostname);
  } catch {
    return "";
  }
}

function getOrigin(value) {
  if (!value || typeof value !== "string") {
    return "";
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "";
    }
    return url.origin;
  } catch {
    return "";
  }
}

function isWebUrl(value) {
  return Boolean(getHost(value));
}

function sameSite(a, b) {
  if (!a || !b) {
    return false;
  }
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

function getBlockedHosts() {
  return Object.keys(state.blockedHosts || {}).sort();
}

function isBlockedHost(host) {
  return Boolean(host && state.blockedHosts && state.blockedHosts[host]);
}

function getNextRuleId(source = state.blockedHosts) {
  const maxRuleId = Object.values(source || {}).reduce((max, entry) => {
    const ruleId = Number(entry && entry.ruleId);
    return Number.isFinite(ruleId) ? Math.max(max, ruleId) : max;
  }, BLOCK_RULE_ID_START - 1);
  return maxRuleId + 1;
}

function createBlockRule(entry) {
  return {
    id: entry.ruleId,
    priority: 1,
    action: { type: "block" },
    condition: {
      requestDomains: [entry.host],
      resourceTypes: BLOCKED_RESOURCE_TYPES
    }
  };
}

async function syncBlockRules() {
  const rules = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = rules.map((rule) => rule.id);
  const addRules = Object.values(state.blockedHosts || {}).map(createBlockRule);
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

async function blockHost(value) {
  const host = normalizeBlockedHost(value);
  if (!host) {
    throw new Error("Invalid host");
  }
  if (!state.blockedHosts[host]) {
    state.blockedHosts[host] = {
      host,
      ruleId: getNextRuleId(),
      createdAt: Date.now()
    };
  }
  await syncBlockRules();
  scheduleSave();
  sendRuntimeMessage({ type: "BLOCK_RULES_UPDATED", blockedHosts: getBlockedHosts() });
  sendRuntimeMessage({ type: "GRAPH_UPDATED" });
  return host;
}

async function unblockHost(value) {
  const host = normalizeBlockedHost(value);
  if (!host) {
    throw new Error("Invalid host");
  }
  delete state.blockedHosts[host];
  await syncBlockRules();
  scheduleSave();
  sendRuntimeMessage({ type: "BLOCK_RULES_UPDATED", blockedHosts: getBlockedHosts() });
  sendRuntimeMessage({ type: "GRAPH_UPDATED" });
  return host;
}

function makeGraph(tabId, pageUrl = "", title = "") {
  const pageHost = getHost(pageUrl);
  const graph = {
    tabId,
    title: title || "",
    pageUrl: pageUrl || "",
    pageHost,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    totalRequests: 0,
    failedRequests: 0,
    firstPartyRequests: 0,
    thirdPartyRequests: 0,
    nodes: {},
    links: {},
    requests: []
  };

  if (pageHost) {
    ensureNode(graph, pageHost, "page", pageUrl);
  }

  return graph;
}

function getGraph(tabId, pageUrl = "", title = "") {
  if (!state.tabs[tabId]) {
    state.tabs[tabId] = makeGraph(tabId, pageUrl, title);
    pruneTabs();
  }

  const graph = state.tabs[tabId];
  if (title && graph.title !== title) {
    graph.title = title;
  }
  if (pageUrl && isWebUrl(pageUrl) && graph.pageUrl !== pageUrl) {
    graph.pageUrl = pageUrl;
    graph.pageHost = getHost(pageUrl);
    ensureNode(graph, graph.pageHost, "page", pageUrl);
  }

  return graph;
}

function resetGraph(tabId, pageUrl = "", title = "") {
  state.tabs[tabId] = makeGraph(tabId, pageUrl, title);
  pruneTabs();
  scheduleSave();
  sendRuntimeMessage({ type: "GRAPH_UPDATED", tabId });
  return state.tabs[tabId];
}

function ensureNode(graph, id, role = "domain", url = "") {
  if (!id) {
    return null;
  }
  if (!graph.nodes[id]) {
    graph.nodes[id] = {
      id,
      label: id === "__navigation__" ? "Navigation" : id,
      role,
      url: url || "",
      origin: getOrigin(url),
      count: 0,
      failed: 0,
      firstSeen: Date.now(),
      lastSeen: Date.now(),
      methods: {},
      resourceTypes: {},
      statusGroups: {}
    };
  }

  const node = graph.nodes[id];
  if (role === "page") {
    node.role = "page";
  }
  if (url && !node.url) {
    node.url = url;
    node.origin = getOrigin(url);
  }
  return node;
}

function statusGroup(statusCode) {
  if (!statusCode) {
    return "error";
  }
  return `${Math.floor(statusCode / 100)}xx`;
}

function bumpMetric(bucket, key, amount = 1) {
  const metricKey = key || "unknown";
  bucket[metricKey] = (bucket[metricKey] || 0) + amount;
}

function linkKey(source, target) {
  return `${source} -> ${target}`;
}

function pickSourceHost(details, graph, pending) {
  const pendingSource = pending && pending.sourceHost;
  const initiatorHost = getHost(details.initiator);
  const documentHost = getHost(details.documentUrl);
  const parentHost = getHost(details.parentFrameUrl);

  if (pendingSource) {
    return pendingSource;
  }
  if (initiatorHost) {
    return initiatorHost;
  }
  if (documentHost) {
    return documentHost;
  }
  if (parentHost) {
    return parentHost;
  }
  if (details.type === "main_frame") {
    return "__navigation__";
  }
  return graph.pageHost || "__navigation__";
}

function requestKey(details) {
  return `${details.tabId}:${details.requestId}`;
}

function recordRequest(details, extra = {}) {
  if (state.paused || details.tabId < 0 || !isWebUrl(details.url)) {
    return;
  }

  const pendingKey = requestKey(details);
  const pending = pendingRequests.get(pendingKey);
  pendingRequests.delete(pendingKey);

  const targetHost = getHost(details.url);
  if (!targetHost) {
    return;
  }

  const graph = getGraph(details.tabId);
  if (!graph.pageHost && details.type === "main_frame") {
    graph.pageUrl = details.url;
    graph.pageHost = targetHost;
    ensureNode(graph, targetHost, "page", details.url);
  }

  const sourceHost = pickSourceHost(details, graph, pending);
  const isFailed = Boolean(extra.error);
  const method = details.method || (pending && pending.method) || "GET";
  const resourceType = details.type || (pending && pending.resourceType) || "other";
  const status = extra.statusCode || details.statusCode || 0;
  const startedAt = pending && pending.startedAt ? pending.startedAt : details.timeStamp;
  const duration = startedAt ? Math.max(0, Math.round(details.timeStamp - startedAt)) : 0;
  const firstParty = sameSite(targetHost, graph.pageHost);
  const now = Date.now();

  const sourceNode = ensureNode(graph, sourceHost, sourceHost === "__navigation__" ? "source" : "domain");
  const targetNode = ensureNode(graph, targetHost, firstParty ? "first-party" : "third-party", details.url);
  const key = linkKey(sourceHost, targetHost);

  if (!graph.links[key]) {
    graph.links[key] = {
      id: key,
      source: sourceHost,
      target: targetHost,
      count: 0,
      failed: 0,
      methods: {},
      resourceTypes: {},
      statusGroups: {},
      firstSeen: now,
      lastSeen: now
    };
  }

  const link = graph.links[key];
  link.count += 1;
  link.lastSeen = now;
  graph.totalRequests += 1;
  graph.updatedAt = now;

  sourceNode.count += 1;
  sourceNode.lastSeen = now;
  targetNode.count += 1;
  targetNode.lastSeen = now;
  link.count = Math.max(link.count, 1);

  bumpMetric(sourceNode.methods, method);
  bumpMetric(targetNode.methods, method);
  bumpMetric(link.methods, method);
  bumpMetric(sourceNode.resourceTypes, resourceType);
  bumpMetric(targetNode.resourceTypes, resourceType);
  bumpMetric(link.resourceTypes, resourceType);
  bumpMetric(sourceNode.statusGroups, statusGroup(status));
  bumpMetric(targetNode.statusGroups, statusGroup(status));
  bumpMetric(link.statusGroups, statusGroup(status));

  if (firstParty) {
    graph.firstPartyRequests += 1;
  } else {
    graph.thirdPartyRequests += 1;
  }

  if (isFailed || status >= 400) {
    graph.failedRequests += 1;
    sourceNode.failed += 1;
    targetNode.failed += 1;
    link.failed += 1;
  }

  graph.requests.unshift({
    id: details.requestId,
    url: details.url,
    source: sourceHost,
    target: targetHost,
    method,
    resourceType,
    status,
    error: extra.error || "",
    duration,
    firstParty,
    timestamp: now
  });

  if (graph.requests.length > MAX_REQUESTS_PER_TAB) {
    graph.requests.length = MAX_REQUESTS_PER_TAB;
  }

  scheduleSave();
  sendRuntimeMessage({ type: "GRAPH_UPDATED", tabId: details.tabId });
}

function pruneTabs() {
  const entries = Object.entries(state.tabs);
  if (entries.length <= MAX_TABS) {
    return;
  }

  entries
    .sort((a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0))
    .slice(0, entries.length - MAX_TABS)
    .forEach(([tabId]) => {
      delete state.tabs[tabId];
    });
}

function getSerializableGraph(tabId) {
  const graph = state.tabs[tabId];
  return annotateGraph(graph ? structuredClone(graph) : makeGraph(tabId));
}

function getAllGraphs() {
  return Object.values(state.tabs)
    .map((graph) => annotateGraph(structuredClone(graph)))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function annotateGraph(graph) {
  graph.blockedHosts = getBlockedHosts();
  Object.values(graph.nodes || {}).forEach((node) => {
    node.blocked = isBlockedHost(node.id);
  });
  (graph.requests || []).forEach((request) => {
    request.blocked = isBlockedHost(request.target);
  });
  return graph;
}

chrome.webRequest.onBeforeRequest.addListener((details) => {
  stateReady.then(() => {
    if (state.paused || details.tabId < 0 || !isWebUrl(details.url)) {
      return;
    }

    if (details.type === "main_frame") {
      resetGraph(details.tabId, details.url);
    }

    const pageGraph = getGraph(details.tabId);
    pendingRequests.set(requestKey(details), {
      startedAt: details.timeStamp,
      method: details.method || "GET",
      resourceType: details.type || "other",
      sourceHost: getHost(details.initiator) || getHost(details.documentUrl) || getHost(details.parentFrameUrl) || (details.type === "main_frame" ? "__navigation__" : pageGraph.pageHost)
    });

    if (pendingRequests.size > 3000) {
      const staleKeys = Array.from(pendingRequests.keys()).slice(0, 500);
      staleKeys.forEach((key) => pendingRequests.delete(key));
    }
  });
}, WEB_URL_FILTER);

chrome.webRequest.onCompleted.addListener((details) => {
  stateReady.then(() => recordRequest(details));
}, WEB_URL_FILTER);

chrome.webRequest.onErrorOccurred.addListener((details) => {
  stateReady.then(() => recordRequest(details, { error: details.error || "Network error" }));
}, WEB_URL_FILTER);

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  stateReady.then(() => {
    const graph = state.tabs[tabId];
    if (!graph) {
      return;
    }
    if (changeInfo.title && graph.title !== changeInfo.title) {
      graph.title = changeInfo.title;
      graph.updatedAt = Date.now();
      scheduleSave();
    }
    if (changeInfo.url && isWebUrl(changeInfo.url)) {
      graph.pageUrl = changeInfo.url;
      graph.pageHost = getHost(changeInfo.url);
      ensureNode(graph, graph.pageHost, "page", changeInfo.url);
      graph.updatedAt = Date.now();
      scheduleSave();
    }
    if (tab && tab.title && graph.title !== tab.title) {
      graph.title = tab.title;
      graph.updatedAt = Date.now();
      scheduleSave();
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  stateReady.then(() => {
    delete state.tabs[tabId];
    scheduleSave();
    sendRuntimeMessage({ type: "GRAPH_UPDATED", tabId });
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  stateReady.then(async () => {
    const type = message && message.type;

    if (type === "GET_GRAPH") {
      sendResponse({
        ok: true,
        graph: getSerializableGraph(message.tabId),
        blockedHosts: getBlockedHosts(),
        paused: state.paused
      });
      return;
    }

    if (type === "GET_ALL_GRAPHS") {
      sendResponse({
        ok: true,
        graphs: getAllGraphs(),
        blockedHosts: getBlockedHosts(),
        paused: state.paused
      });
      return;
    }

    if (type === "CLEAR_TAB") {
      const graph = resetGraph(message.tabId, message.pageUrl || "", message.title || "");
      sendResponse({ ok: true, graph: annotateGraph(structuredClone(graph)), blockedHosts: getBlockedHosts(), paused: state.paused });
      return;
    }

    if (type === "CLEAR_ALL") {
      state.tabs = {};
      scheduleSave();
      sendRuntimeMessage({ type: "GRAPH_UPDATED" });
      sendResponse({ ok: true, graphs: [], blockedHosts: getBlockedHosts(), paused: state.paused });
      return;
    }

    if (type === "SET_PAUSED") {
      state.paused = Boolean(message.paused);
      scheduleSave();
      sendRuntimeMessage({ type: "GRAPH_UPDATED" });
      sendResponse({ ok: true, paused: state.paused });
      return;
    }

    if (type === "BLOCK_HOST") {
      const host = await blockHost(message.host);
      sendResponse({ ok: true, host, blockedHosts: getBlockedHosts() });
      return;
    }

    if (type === "UNBLOCK_HOST") {
      const host = await unblockHost(message.host);
      sendResponse({ ok: true, host, blockedHosts: getBlockedHosts() });
      return;
    }

    if (type === "OPEN_DASHBOARD") {
      const tabId = Number.isFinite(message.tabId) ? String(message.tabId) : "";
      const url = chrome.runtime.getURL(`src/dashboard/dashboard.html${tabId ? `?tabId=${encodeURIComponent(tabId)}` : ""}`);
      await chrome.tabs.create({ url });
      sendResponse({ ok: true });
      return;
    }

    sendResponse({ ok: false, error: "Unknown message type" });
  }).catch((error) => {
    sendResponse({ ok: false, error: error.message });
  });

  return true;
});
