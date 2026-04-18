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
const captureStatus = document.querySelector("#captureStatus");
const clearButton = document.querySelector("#clearButton");
const dashboardButton = document.querySelector("#dashboardButton");
const typeFilter = document.querySelector("#typeFilter");
const zoomInButton = document.querySelector("#zoomInButton");
const zoomOutButton = document.querySelector("#zoomOutButton");
const zoomResetButton = document.querySelector("#zoomResetButton");
const blockButton = document.querySelector("#blockButton");
const autoBlockToggle = document.querySelector("#autoBlockToggle");
const importEasyListsButton = document.querySelector("#importEasyListsButton");
const importStatus = document.querySelector("#importStatus");

let activeTab = null;
let autoBlockEnabled = false;
let autoBlocklistSize = 0;
let blockedHosts = [];
let currentGraph = null;
let importedMeta = null;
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
  autoBlockEnabled = Boolean(response.autoBlockEnabled || response.graph.autoBlockEnabled);
  autoBlocklistSize = Number(response.autoBlocklistSize || response.graph.autoBlocklistSize || 0);
  importedMeta = response.importedMeta || response.graph.importedMeta || null;
  blockedHosts = response.blockedHosts || response.graph.blockedHosts || [];
  updatePauseButton();
  updateAutoBlockToggle();
  updateImportStatus();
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
  captureStatus.classList.toggle("is-paused", paused);
  captureStatus.textContent = paused ? "Capture en pause" : "Capture active";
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

function updateAutoBlockToggle() {
  autoBlockToggle.checked = autoBlockEnabled;
  autoBlockToggle.title = autoBlockEnabled
    ? `Blocage auto actif: ${autoBlocklistSize} domaines integres`
    : `Blocage auto inactif: ${autoBlocklistSize} domaines integres`;
}

function updateImportStatus(message = "") {
  if (message) {
    importStatus.textContent = message;
    return;
  }
  if (!importedMeta || !importedMeta.hostCount) {
    importStatus.textContent = `Liste integree: ${autoBlocklistSize} domaines`;
    return;
  }
  const date = importedMeta.importedAt ? new Date(importedMeta.importedAt).toLocaleDateString("fr-CA") : "";
  const suffix = importedMeta.truncated ? " (limite atteinte)" : "";
  importStatus.textContent = `EasyList: ${importedMeta.hostCount} domaines${suffix}${date ? ` - ${date}` : ""}`;
}

pauseButton.addEventListener("click", async () => {
  const nextPaused = !paused;
  pauseButton.disabled = true;
  try {
    const response = await sendMessage({ type: "SET_PAUSED", paused: nextPaused });
    if (!response || !response.ok) {
      throw new Error((response && response.error) || "Pause impossible");
    }
    paused = Boolean(response.paused);
    updatePauseButton();
  } catch (error) {
    updateImportStatus(`Erreur pause: ${error.message}`);
  } finally {
    pauseButton.disabled = false;
  }
});

typeFilter.addEventListener("change", () => {
  selectedResourceType = typeFilter.value || window.IcuGraphUtils.ALL_TYPES;
  if (currentGraph) {
    renderGraph(currentGraph);
  }
});

autoBlockToggle.addEventListener("change", async () => {
  const requestedState = autoBlockToggle.checked;
  try {
    const response = await sendMessage({
      type: "SET_AUTO_BLOCK_ENABLED",
      enabled: requestedState
    });
    if (!response || !response.ok) {
      throw new Error((response && response.error) || "Activation impossible");
    }
    autoBlockEnabled = Boolean(response.autoBlockEnabled);
    autoBlocklistSize = Number(response.autoBlocklistSize || autoBlocklistSize);
    importedMeta = response.importedMeta || importedMeta;
    blockedHosts = response.blockedHosts || blockedHosts;
    updateAutoBlockToggle();
    updateImportStatus();
    updateBlockButton();
    refresh().catch(() => undefined);
  } catch (error) {
    autoBlockToggle.checked = autoBlockEnabled;
    updateImportStatus(`Erreur auto blocage: ${error.message}`);
  }
});

importEasyListsButton.addEventListener("click", async () => {
  importEasyListsButton.disabled = true;
  importEasyListsButton.textContent = "Import...";
  updateImportStatus("Telechargement EasyList/EasyPrivacy...");
  try {
    const response = await sendMessage({ type: "IMPORT_EASYLISTS" });
    if (!response || !response.ok) {
      throw new Error((response && response.error) || "Import impossible");
    }
    autoBlockEnabled = Boolean(response.autoBlockEnabled);
    autoBlocklistSize = Number(response.autoBlocklistSize || autoBlocklistSize);
    importedMeta = response.importedMeta || importedMeta;
    blockedHosts = response.blockedHosts || blockedHosts;
    updateAutoBlockToggle();
    updateImportStatus();
    updateBlockButton();
    refresh().catch(() => undefined);
  } catch (error) {
    updateImportStatus(`Erreur import: ${error.message}`);
  } finally {
    importEasyListsButton.disabled = false;
    importEasyListsButton.textContent = "Importer EasyList";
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
    autoBlockEnabled = Boolean(message.autoBlockEnabled);
    autoBlocklistSize = Number(message.autoBlocklistSize || autoBlocklistSize);
    importedMeta = message.importedMeta || importedMeta;
    blockedHosts = message.blockedHosts || blockedHosts;
    updateAutoBlockToggle();
    updateImportStatus();
    updateBlockButton();
  }
  if (message && message.type === "GRAPH_UPDATED") {
    refresh().catch(() => undefined);
  }
});

updateBlockButton();
updateImportStatus();
refresh().catch(() => undefined);
setInterval(() => refresh().catch(() => undefined), 1500);
