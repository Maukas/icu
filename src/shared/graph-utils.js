"use strict";

(function () {
  const ALL_TYPES = "all";
  const TYPE_ORDER = [
    "main_frame",
    "sub_frame",
    "script",
    "stylesheet",
    "image",
    "font",
    "xmlhttprequest",
    "media",
    "websocket",
    "ping",
    "object",
    "csp_report",
    "other"
  ];

  const TYPE_LABELS = {
    all: "Tous les types",
    main_frame: "Page",
    sub_frame: "Frame",
    script: "Script",
    stylesheet: "CSS",
    image: "Image",
    font: "Font",
    xmlhttprequest: "XHR / fetch",
    media: "Media",
    websocket: "WebSocket",
    ping: "Ping",
    object: "Object",
    csp_report: "CSP",
    other: "Autre"
  };

  function clone(value) {
    if (typeof structuredClone === "function") {
      return structuredClone(value);
    }
    return JSON.parse(JSON.stringify(value));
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

  function typeSortValue(type) {
    const index = TYPE_ORDER.indexOf(type);
    return index === -1 ? TYPE_ORDER.length + 1 : index;
  }

  function labelForType(type) {
    return TYPE_LABELS[type] || type;
  }

  function availableResourceTypes(input) {
    const graphs = Array.isArray(input) ? input : [input];
    const types = new Set();

    graphs.filter(Boolean).forEach((graph) => {
      (graph.requests || []).forEach((request) => {
        if (request.resourceType) {
          types.add(request.resourceType);
        }
      });
      Object.values(graph.nodes || {}).forEach((node) => {
        Object.keys(node.resourceTypes || {}).forEach((type) => types.add(type));
      });
      Object.values(graph.links || {}).forEach((link) => {
        Object.keys(link.resourceTypes || {}).forEach((type) => types.add(type));
      });
    });

    return Array.from(types).sort((a, b) => {
      const order = typeSortValue(a) - typeSortValue(b);
      return order || a.localeCompare(b);
    });
  }

  function emptyNodeFrom(id, template = {}) {
    return {
      ...clone(template),
      id,
      label: template.label || id,
      role: template.role || "domain",
      count: 0,
      failed: 0,
      methods: {},
      resourceTypes: {},
      statusGroups: {},
      firstSeen: template.firstSeen || Date.now(),
      lastSeen: template.lastSeen || Date.now()
    };
  }

  function filterGraphByResourceType(graph, resourceType) {
    const sourceGraph = graph || { nodes: {}, links: {}, requests: [] };
    if (!resourceType || resourceType === ALL_TYPES) {
      return clone(sourceGraph);
    }

    const requests = (sourceGraph.requests || []).filter((request) => request.resourceType === resourceType);
    const filtered = {
      ...clone(sourceGraph),
      totalRequests: requests.length,
      failedRequests: 0,
      firstPartyRequests: 0,
      thirdPartyRequests: 0,
      nodes: {},
      links: {},
      requests: requests.slice()
    };

    function ensureNode(id) {
      if (!id) {
        return null;
      }
      if (!filtered.nodes[id]) {
        filtered.nodes[id] = emptyNodeFrom(id, (sourceGraph.nodes || {})[id]);
      }
      return filtered.nodes[id];
    }

    if (sourceGraph.pageHost) {
      const pageNode = ensureNode(sourceGraph.pageHost);
      if (pageNode) {
        pageNode.role = "page";
      }
    }

    requests.slice().reverse().forEach((request) => {
      const source = ensureNode(request.source);
      const target = ensureNode(request.target);
      const failed = Boolean(request.error) || Number(request.status || 0) >= 400;
      const firstParty = Boolean(request.firstParty);
      const key = linkKey(request.source, request.target);

      if (firstParty) {
        filtered.firstPartyRequests += 1;
      } else {
        filtered.thirdPartyRequests += 1;
      }
      if (failed) {
        filtered.failedRequests += 1;
      }

      [source, target].filter(Boolean).forEach((node) => {
        node.count += 1;
        node.lastSeen = request.timestamp || node.lastSeen;
        if (failed) {
          node.failed += 1;
        }
        bumpMetric(node.methods, request.method || "GET");
        bumpMetric(node.resourceTypes, resourceType);
        bumpMetric(node.statusGroups, statusGroup(Number(request.status || 0)));
      });

      if (!filtered.links[key]) {
        const template = (sourceGraph.links || {})[key] || {};
        filtered.links[key] = {
          ...clone(template),
          id: key,
          source: request.source,
          target: request.target,
          count: 0,
          failed: 0,
          methods: {},
          resourceTypes: {},
          statusGroups: {},
          firstSeen: request.timestamp || Date.now(),
          lastSeen: request.timestamp || Date.now()
        };
      }

      const link = filtered.links[key];
      link.count += 1;
      link.lastSeen = request.timestamp || link.lastSeen;
      if (failed) {
        link.failed += 1;
      }
      bumpMetric(link.methods, request.method || "GET");
      bumpMetric(link.resourceTypes, resourceType);
      bumpMetric(link.statusGroups, statusGroup(Number(request.status || 0)));
    });

    return filtered;
  }

  function sortRequestsByType(requests) {
    return (requests || []).slice().sort((a, b) => {
      const typeOrder = typeSortValue(a.resourceType) - typeSortValue(b.resourceType);
      if (typeOrder) {
        return typeOrder;
      }
      return Number(b.timestamp || 0) - Number(a.timestamp || 0);
    });
  }

  function isHostBlocked(host, blockedHosts) {
    if (!host) {
      return false;
    }
    return (blockedHosts || []).some((blockedHost) => {
      return host === blockedHost || host.endsWith(`.${blockedHost}`);
    });
  }

  function isBlockableNode(node) {
    return Boolean(node && node.id && node.id !== "__navigation__" && node.role !== "page");
  }

  window.IcuGraphUtils = {
    ALL_TYPES,
    availableResourceTypes,
    filterGraphByResourceType,
    isBlockableNode,
    isHostBlocked,
    labelForType,
    sortRequestsByType
  };
}());
