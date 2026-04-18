"use strict";

const graphSvg = document.querySelector("#graph");
const requestCount = document.querySelector("#requestCount");
const nodeCount = document.querySelector("#nodeCount");
const thirdPartyCount = document.querySelector("#thirdPartyCount");
const selectedTitle = document.querySelector("#selectedTitle");
const selectedRequests = document.querySelector("#selectedRequests");
const selectedFailures = document.querySelector("#selectedFailures");
const selectedRole = document.querySelector("#selectedRole");
const pauseButton = document.querySelector("#pauseButton");
const clearButton = document.querySelector("#clearButton");
const dashboardButton = document.querySelector("#dashboardButton");
const typeFilter = document.querySelector("#typeFilter");
const zoomInButton = document.querySelector("#zoomInButton");
const zoomOutButton = document.querySelector("#zoomOutButton");
const zoomResetButton = document.querySelector("#zoomResetButton");
const blockButton = document.querySelector("#blockButton");

let activeTab = null;
let blockedHosts = [];
let currentGraph = null;
let paused = false;
let selectedNode = null;
let selectedResourceType = window.IcuGraphUtils.ALL_TYPES;
let typeSignature = "";

const renderer = new window.ConnectionGraphRenderer(graphSvg, {
  compact: true,
  maxNodes: 70,
  onSelect: showNodeDetails
});

function sendMessage(message) {
  return chrome.runtime.sendMessage(message);
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function refresh() {
  activeTab = activeTab || await getActiveTab();
  if (!activeTab || !Number.isFinite(activeTab.id)) {
    return;
  }

  const response = await sendMessage({ type: "GET_GRAPH", tabId: activeTab.id });
  if (!response || !response.ok) {
    return;
  }

  paused = Boolean(response.paused);
  blockedHosts = response.blockedHosts || response.graph.blockedHosts || [];
  updatePauseButton();
  populateTypeFilter(response.graph);
  renderGraph(response.graph);
}

function renderGraph(graph) {
  currentGraph = graph;
  const visibleGraph = window.IcuGraphUtils.filterGraphByResourceType(graph, selectedResourceType);
  const nodes = Object.values(visibleGraph.nodes || {});
  const thirdPartyNodes = nodes.filter((node) => node.role === "third-party").length;

  requestCount.textContent = String(visibleGraph.totalRequests || 0);
  nodeCount.textContent = String(Math.max(0, nodes.length - (visibleGraph.nodes && visibleGraph.nodes.__navigation__ ? 1 : 0)));
  thirdPartyCount.textContent = String(thirdPartyNodes);
  renderer.render(visibleGraph, { keepSelection: true });
  if (selectedNode && visibleGraph.nodes && visibleGraph.nodes[selectedNode.id]) {
    showNodeDetails(visibleGraph.nodes[selectedNode.id]);
    renderer.setSelected(selectedNode.id);
  } else if (selectedNode) {
    resetSelectedNode();
  }
}

function showNodeDetails(node) {
  selectedNode = node;
  selectedTitle.textContent = node.label || node.id || "Node";
  selectedRequests.textContent = String(node.count || 0);
  selectedFailures.textContent = String(node.failed || 0);
  selectedRole.textContent = roleLabel(node.role);
  updateBlockButton();
}

function resetSelectedNode() {
  selectedNode = null;
  selectedTitle.textContent = "Aucun node";
  selectedRequests.textContent = "0";
  selectedFailures.textContent = "0";
  selectedRole.textContent = "-";
  updateBlockButton();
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

function populateTypeFilter(graph) {
  const types = window.IcuGraphUtils.availableResourceTypes(graph);
  if (selectedResourceType !== window.IcuGraphUtils.ALL_TYPES && !types.includes(selectedResourceType)) {
    selectedResourceType = window.IcuGraphUtils.ALL_TYPES;
  }

  const previousValue = typeFilter.value;
  const nextSignature = [window.IcuGraphUtils.ALL_TYPES, ...types].join("|");
  if (nextSignature === typeSignature) {
    typeFilter.value = selectedResourceType || previousValue || window.IcuGraphUtils.ALL_TYPES;
    return;
  }

  typeSignature = nextSignature;
  typeFilter.replaceChildren();
  typeFilter.appendChild(createTypeOption(window.IcuGraphUtils.ALL_TYPES));
  types.forEach((type) => typeFilter.appendChild(createTypeOption(type)));
  typeFilter.value = selectedResourceType || previousValue || window.IcuGraphUtils.ALL_TYPES;
}

function createTypeOption(type) {
  const option = document.createElement("option");
  option.value = type;
  option.textContent = window.IcuGraphUtils.labelForType(type);
  return option;
}

function updateBlockButton() {
  const canBlock = window.IcuGraphUtils.isBlockableNode(selectedNode);
  const isBlocked = canBlock && window.IcuGraphUtils.isHostBlocked(selectedNode.id, blockedHosts);
  blockButton.disabled = !canBlock;
  blockButton.classList.toggle("is-blocked", Boolean(isBlocked));
  blockButton.textContent = !canBlock ? "Blocage indisponible" : (isBlocked ? "Debloquer" : "Bloquer");
  blockButton.title = !canBlock ? "Selectionne un domaine de requete" : `${isBlocked ? "Debloquer" : "Bloquer"} ${selectedNode.id}`;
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
  if (currentGraph) {
    renderGraph(currentGraph);
  }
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
    updateBlockButton();
    refresh().catch(() => undefined);
  }
});

clearButton.addEventListener("click", async () => {
  activeTab = activeTab || await getActiveTab();
  if (!activeTab || !Number.isFinite(activeTab.id)) {
    return;
  }
  const response = await sendMessage({
    type: "CLEAR_TAB",
    tabId: activeTab.id,
    pageUrl: activeTab.url || "",
    title: activeTab.title || ""
  });
  if (response && response.ok) {
    renderGraph(response.graph);
  }
});

dashboardButton.addEventListener("click", async () => {
  activeTab = activeTab || await getActiveTab();
  await sendMessage({ type: "OPEN_DASHBOARD", tabId: activeTab && activeTab.id });
});

chrome.runtime.onMessage.addListener((message) => {
  if (message && message.type === "BLOCK_RULES_UPDATED") {
    blockedHosts = message.blockedHosts || blockedHosts;
    updateBlockButton();
  }
  if (message && message.type === "GRAPH_UPDATED") {
    refresh().catch(() => undefined);
  }
});

updateBlockButton();
refresh().catch(() => undefined);
setInterval(() => refresh().catch(() => undefined), 1500);
