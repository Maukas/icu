"use strict";

const graphSvg = document.querySelector("#graph");
const tabList = document.querySelector("#tabList");
const metricRequests = document.querySelector("#metricRequests");
const metricDomains = document.querySelector("#metricDomains");
const metricLinks = document.querySelector("#metricLinks");
const metricFailures = document.querySelector("#metricFailures");
const selectedTitle = document.querySelector("#selectedTitle");
const selectedRequests = document.querySelector("#selectedRequests");
const selectedFailures = document.querySelector("#selectedFailures");
const selectedRole = document.querySelector("#selectedRole");
const typeList = document.querySelector("#typeList");
const requestList = document.querySelector("#requestList");
const pauseButton = document.querySelector("#pauseButton");
const clearAllButton = document.querySelector("#clearAllButton");
const typeFilter = document.querySelector("#typeFilter");
const zoomInButton = document.querySelector("#zoomInButton");
const zoomOutButton = document.querySelector("#zoomOutButton");
const zoomResetButton = document.querySelector("#zoomResetButton");
const blockButton = document.querySelector("#blockButton");
const blockedList = document.querySelector("#blockedList");

let blockedHosts = [];
let graphs = [];
let selectedTabId = new URLSearchParams(location.search).get("tabId") || "";
let selectedGraph = null;
let selectedNodeId = "";
let selectedNode = null;
let selectedResourceType = window.IcuGraphUtils.ALL_TYPES;
let typeSignature = "";
let paused = false;

const renderer = new window.ConnectionGraphRenderer(graphSvg, {
  maxNodes: 160,
  onSelect: showNodeDetails
});

function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
}

async function refresh() {
  const response = await sendMessage({ type: "GET_ALL_GRAPHS" });
  if (!response || !response.ok) {
    return;
  }

  graphs = response.graphs || [];
  blockedHosts = response.blockedHosts || [];
  paused = Boolean(response.paused);
  if (!selectedTabId && graphs.length) {
    selectedTabId = String(graphs[0].tabId);
  }
  selectedGraph = graphs.find((graph) => String(graph.tabId) === String(selectedTabId)) || graphs[0] || null;
  if (selectedGraph) {
    selectedTabId = String(selectedGraph.tabId);
  }

  updatePauseButton();
  populateTypeFilter();
  renderTabs();
  renderMetrics();
  renderSelectedGraph();
  renderBlockedHosts();
}

function renderTabs() {
  tabList.replaceChildren();

  if (!graphs.length) {
    const empty = document.createElement("div");
    empty.className = "tab-item";
    empty.innerHTML = '<span class="tab-title">Aucun onglet</span><span class="tab-host">Capture inactive</span>';
    tabList.appendChild(empty);
    return;
  }

  graphs.forEach((graph) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `tab-item ${String(graph.tabId) === String(selectedTabId) ? "is-active" : ""}`;
    button.innerHTML = `
      <span class="tab-title"></span>
      <span class="tab-host"></span>
    `;
    button.querySelector(".tab-title").textContent = graph.title || graph.pageHost || `Onglet ${graph.tabId}`;
    button.querySelector(".tab-host").textContent = `${graph.pageHost || "navigation"} - ${graph.totalRequests || 0} requetes`;
    button.addEventListener("click", () => {
      selectedTabId = String(graph.tabId);
      selectedGraph = graph;
      selectedNodeId = "";
      renderTabs();
      renderMetrics();
      renderSelectedGraph();
    });
    tabList.appendChild(button);
  });
}

function renderMetrics() {
  const graph = getVisibleGraph();
  const nodes = Object.values(graph.nodes || {}).filter((node) => node.id !== "__navigation__");
  const links = Object.values(graph.links || {});

  metricRequests.textContent = String(graph.totalRequests || 0);
  metricDomains.textContent = String(nodes.length);
  metricLinks.textContent = String(links.length);
  metricFailures.textContent = String(graph.failedRequests || 0);
}

function renderSelectedGraph() {
  if (!selectedGraph) {
    renderer.render({ nodes: {}, links: {} });
    resetInspector();
    return;
  }

  const visibleGraph = getVisibleGraph();
  renderer.render(visibleGraph, { keepSelection: true });
  const nodes = visibleGraph.nodes || {};
  const node = selectedNodeId && nodes[selectedNodeId] ? nodes[selectedNodeId] : nodes[selectedGraph.pageHost];
  if (node) {
    renderer.setSelected(node.id);
    showNodeDetails(node);
    return;
  }
  resetInspector();
  renderRecentRequests(selectedGraph.requests || []);
}

function showNodeDetails(node) {
  selectedNode = node;
  selectedNodeId = node.id || "";
  selectedTitle.textContent = node.label || node.id || "Node";
  selectedRequests.textContent = String(node.count || 0);
  selectedFailures.textContent = String(node.failed || 0);
  selectedRole.textContent = roleLabel(node.role);
  renderTypePills(node.resourceTypes || {});
  updateBlockButton();
  renderRecentRequests((getVisibleGraph().requests || []).filter((request) => {
    return request.source === node.id || request.target === node.id;
  }));
}

function resetInspector() {
  selectedTitle.textContent = "Aucun node";
  selectedRequests.textContent = "0";
  selectedFailures.textContent = "0";
  selectedRole.textContent = "-";
  selectedNode = null;
  selectedNodeId = "";
  typeList.replaceChildren();
  requestList.replaceChildren();
  updateBlockButton();
}

function renderTypePills(types) {
  typeList.replaceChildren();
  const entries = Object.entries(types).sort((a, b) => b[1] - a[1]);
  if (!entries.length) {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = "aucun";
    typeList.appendChild(pill);
    return;
  }

  entries.slice(0, 10).forEach(([type, count]) => {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = `${type} ${count}`;
    typeList.appendChild(pill);
  });
}

function renderRecentRequests(requests) {
  requestList.replaceChildren();
  window.IcuGraphUtils.sortRequestsByType(requests).slice(0, 24).forEach((request) => {
    const item = document.createElement("article");
    item.className = "request-item";
    item.innerHTML = `
      <div class="request-line">
        <span class="request-host"></span>
        <span class="request-status"></span>
      </div>
      <div class="request-url"></div>
    `;
    item.querySelector(".request-host").textContent = `${request.source} -> ${request.target}`;
    item.querySelector(".request-status").textContent = `${request.resourceType || "other"} ${request.error || request.status || ""}`.trim();
    item.querySelector(".request-url").textContent = request.url || "";
    requestList.appendChild(item);
  });
}

function getVisibleGraph() {
  return window.IcuGraphUtils.filterGraphByResourceType(
    selectedGraph || { nodes: {}, links: {}, requests: [] },
    selectedResourceType
  );
}

function populateTypeFilter() {
  const types = window.IcuGraphUtils.availableResourceTypes(graphs);
  if (selectedResourceType !== window.IcuGraphUtils.ALL_TYPES && !types.includes(selectedResourceType)) {
    selectedResourceType = window.IcuGraphUtils.ALL_TYPES;
  }

  const nextSignature = [window.IcuGraphUtils.ALL_TYPES, ...types].join("|");
  if (nextSignature === typeSignature) {
    typeFilter.value = selectedResourceType;
    return;
  }

  typeSignature = nextSignature;
  typeFilter.replaceChildren();
  typeFilter.appendChild(createTypeOption(window.IcuGraphUtils.ALL_TYPES));
  types.forEach((type) => typeFilter.appendChild(createTypeOption(type)));
  typeFilter.value = selectedResourceType;
}

function createTypeOption(type) {
  const option = document.createElement("option");
  option.value = type;
  option.textContent = window.IcuGraphUtils.labelForType(type);
  return option;
}

function renderBlockedHosts() {
  blockedList.replaceChildren();
  if (!blockedHosts.length) {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = "aucun";
    blockedList.appendChild(pill);
    return;
  }

  blockedHosts.forEach((host) => {
    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "pill pill-button";
    pill.textContent = host;
    pill.title = `Debloquer ${host}`;
    pill.addEventListener("click", async () => {
      const response = await sendMessage({ type: "UNBLOCK_HOST", host });
      if (response && response.ok) {
        blockedHosts = response.blockedHosts || [];
        renderBlockedHosts();
        updateBlockButton();
        refresh().catch(() => undefined);
      }
    });
    blockedList.appendChild(pill);
  });
}

function updateBlockButton() {
  const canBlock = window.IcuGraphUtils.isBlockableNode(selectedNode);
  const isBlocked = canBlock && window.IcuGraphUtils.isHostBlocked(selectedNode.id, blockedHosts);
  blockButton.disabled = !canBlock;
  blockButton.classList.toggle("is-blocked", Boolean(isBlocked));
  blockButton.textContent = !canBlock ? "Blocage indisponible" : (isBlocked ? "Debloquer domaine" : "Bloquer domaine");
  blockButton.title = !canBlock ? "Selectionne un domaine de requete" : `${isBlocked ? "Debloquer" : "Bloquer"} ${selectedNode.id}`;
}

function roleLabel(role) {
  const labels = {
    page: "page",
    "first-party": "interne",
    "third-party": "tiers",
    source: "source",
    domain: "domaine"
  };
  return labels[role] || "domaine";
}

function updatePauseButton() {
  pauseButton.classList.toggle("is-active", paused);
  pauseButton.title = paused ? "Reprendre la capture" : "Mettre en pause";
  pauseButton.setAttribute("aria-label", pauseButton.title);
  pauseButton.innerHTML = paused
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7L8 5Z"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';
}

pauseButton.addEventListener("click", async () => {
  const response = await sendMessage({ type: "SET_PAUSED", paused: !paused });
  if (response && response.ok) {
    paused = Boolean(response.paused);
    updatePauseButton();
  }
});

typeFilter.addEventListener("change", () => {
  selectedResourceType = typeFilter.value || window.IcuGraphUtils.ALL_TYPES;
  selectedNodeId = "";
  selectedNode = null;
  renderMetrics();
  renderSelectedGraph();
});

zoomInButton.addEventListener("click", () => renderer.zoomIn());
zoomOutButton.addEventListener("click", () => renderer.zoomOut());
zoomResetButton.addEventListener("click", () => renderer.resetZoom());

blockButton.addEventListener("click", async () => {
  if (!window.IcuGraphUtils.isBlockableNode(selectedNode)) {
    return;
  }
  const isBlocked = window.IcuGraphUtils.isHostBlocked(selectedNode.id, blockedHosts);
  const response = await sendMessage({
    type: isBlocked ? "UNBLOCK_HOST" : "BLOCK_HOST",
    host: selectedNode.id
  });
  if (response && response.ok) {
    blockedHosts = response.blockedHosts || [];
    renderBlockedHosts();
    updateBlockButton();
    refresh().catch(() => undefined);
  }
});

clearAllButton.addEventListener("click", async () => {
  const response = await sendMessage({ type: "CLEAR_ALL" });
  if (response && response.ok) {
    graphs = [];
    selectedGraph = null;
    selectedTabId = "";
    selectedNodeId = "";
    selectedNode = null;
    renderTabs();
    renderMetrics();
    renderSelectedGraph();
    renderBlockedHosts();
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (message && message.type === "BLOCK_RULES_UPDATED") {
    blockedHosts = message.blockedHosts || blockedHosts;
    renderBlockedHosts();
    updateBlockButton();
  }
  if (message && message.type === "GRAPH_UPDATED") {
    refresh().catch(() => undefined);
  }
});

updateBlockButton();
refresh().catch(() => undefined);
setInterval(() => refresh().catch(() => undefined), 1800);
