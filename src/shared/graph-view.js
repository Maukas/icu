"use strict";

class ConnectionGraphRenderer {
  constructor(svg, options = {}) {
    this.svg = svg;
    this.options = {
      maxNodes: options.maxNodes || 120,
      compact: Boolean(options.compact),
      onZoom: options.onZoom || (() => undefined),
      onSelect: options.onSelect || (() => undefined)
    };
    this.positions = new Map();
    this.selectedId = "";
    this.graph = null;
    this.contentLayer = null;
    this.zoom = { scale: 1, x: 0, y: 0 };
    this.drag = { active: false, x: 0, y: 0 };
    this.resizeObserver = new ResizeObserver(() => {
      if (this.graph) {
        this.render(this.graph, { keepSelection: true });
      }
    });
    this.resizeObserver.observe(svg);
    this.bindInteractions();
  }

  setSelected(id) {
    this.selectedId = id || "";
    this.svg.querySelectorAll(".node").forEach((node) => {
      node.classList.toggle("is-selected", node.dataset.nodeId === this.selectedId);
    });
  }

  zoomIn() {
    this.zoomBy(1.2);
  }

  zoomOut() {
    this.zoomBy(0.84);
  }

  resetZoom() {
    this.zoom = { scale: 1, x: 0, y: 0 };
    this.applyZoom();
  }

  zoomBy(factor, centerX, centerY) {
    const bounds = this.svg.getBoundingClientRect();
    const cx = Number.isFinite(centerX) ? centerX : Math.max(1, bounds.width) / 2;
    const cy = Number.isFinite(centerY) ? centerY : Math.max(1, bounds.height) / 2;
    this.setZoom(this.zoom.scale * factor, cx, cy);
  }

  setZoom(nextScale, centerX, centerY) {
    const previousScale = this.zoom.scale;
    const scale = Math.max(0.45, Math.min(4, nextScale));
    const ratio = scale / previousScale;
    this.zoom.x = centerX - (centerX - this.zoom.x) * ratio;
    this.zoom.y = centerY - (centerY - this.zoom.y) * ratio;
    this.zoom.scale = scale;
    this.applyZoom();
  }

  panBy(deltaX, deltaY) {
    this.zoom.x += deltaX;
    this.zoom.y += deltaY;
    this.applyZoom();
  }

  applyZoom() {
    if (this.contentLayer) {
      this.contentLayer.setAttribute("transform", `translate(${this.zoom.x} ${this.zoom.y}) scale(${this.zoom.scale})`);
    }
    this.options.onZoom({ ...this.zoom });
  }

  bindInteractions() {
    this.svg.addEventListener("wheel", (event) => {
      if (!this.graph) {
        return;
      }
      event.preventDefault();
      const point = this.pointFromEvent(event);
      this.zoomBy(event.deltaY < 0 ? 1.12 : 0.89, point.x, point.y);
    }, { passive: false });

    this.svg.addEventListener("pointerdown", (event) => {
      if (!this.graph || event.button !== 0 || event.target.closest(".node")) {
        return;
      }
      this.drag = { active: true, x: event.clientX, y: event.clientY };
      this.svg.classList.add("is-panning");
      this.svg.setPointerCapture(event.pointerId);
    });

    this.svg.addEventListener("pointermove", (event) => {
      if (!this.drag.active) {
        return;
      }
      this.panBy(event.clientX - this.drag.x, event.clientY - this.drag.y);
      this.drag.x = event.clientX;
      this.drag.y = event.clientY;
    });

    this.svg.addEventListener("pointerup", (event) => {
      if (!this.drag.active) {
        return;
      }
      this.drag.active = false;
      this.svg.classList.remove("is-panning");
      this.svg.releasePointerCapture(event.pointerId);
    });

    this.svg.addEventListener("pointercancel", () => {
      this.drag.active = false;
      this.svg.classList.remove("is-panning");
    });
  }

  pointFromEvent(event) {
    const bounds = this.svg.getBoundingClientRect();
    const viewBox = this.svg.viewBox.baseVal;
    return {
      x: ((event.clientX - bounds.left) / Math.max(1, bounds.width)) * viewBox.width + viewBox.x,
      y: ((event.clientY - bounds.top) / Math.max(1, bounds.height)) * viewBox.height + viewBox.y
    };
  }

  render(graph, renderOptions = {}) {
    this.graph = graph || { nodes: {}, links: {} };
    if (!renderOptions.keepSelection) {
      this.selectedId = "";
    }

    const nodes = this.prepareNodes(this.graph);
    const nodeIds = new Set(nodes.map((node) => node.id));
    const links = Object.values(this.graph.links || {})
      .filter((link) => nodeIds.has(link.source) && nodeIds.has(link.target))
      .map((link) => ({ ...link }));

    if (!nodes.length) {
      this.renderEmpty();
      return;
    }

    const bounds = this.svg.getBoundingClientRect();
    const width = Math.max(320, Math.floor(bounds.width || 320));
    const height = Math.max(260, Math.floor(bounds.height || 260));

    this.svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this.layout(nodes, links, width, height);
    this.draw(nodes, links, width, height);
  }

  prepareNodes(graph) {
    const allNodes = Object.values(graph.nodes || {});
    const pageHost = graph.pageHost;
    const sorted = allNodes
      .map((node) => ({
        ...node,
        score: (node.role === "page" ? 100000 : 0) + (node.count || 0) * 10 + (node.failed || 0) * 6
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, this.options.maxNodes);

    return sorted.map((node) => {
      const role = node.id === pageHost ? "page" : node.role || "domain";
      return {
        ...node,
        role,
        radius: this.radiusFor(node, role)
      };
    });
  }

  radiusFor(node, role) {
    if (role === "page") {
      return this.options.compact ? 17 : 22;
    }
    const base = this.options.compact ? 6 : 8;
    const max = this.options.compact ? 16 : 22;
    return Math.min(max, base + Math.sqrt(Math.max(1, node.count || 1)) * 2.2);
  }

  layout(nodes, links, width, height) {
    const centerX = width / 2;
    const centerY = height / 2;
    const pageNode = nodes.find((node) => node.role === "page");
    const iterations = this.options.compact ? 90 : 140;

    nodes.forEach((node, index) => {
      const existing = this.positions.get(node.id);
      if (existing) {
        node.x = existing.x;
        node.y = existing.y;
      } else if (node.role === "page") {
        node.x = centerX;
        node.y = centerY;
      } else {
        const angle = this.hash(node.id) * Math.PI * 2;
        const ring = Math.min(width, height) * (0.22 + (index % 5) * 0.045);
        node.x = centerX + Math.cos(angle) * ring;
        node.y = centerY + Math.sin(angle) * ring;
      }
      node.vx = 0;
      node.vy = 0;
    });

    const nodeMap = new Map(nodes.map((node) => [node.id, node]));

    for (let tick = 0; tick < iterations; tick += 1) {
      links.forEach((link) => {
        const source = nodeMap.get(link.source);
        const target = nodeMap.get(link.target);
        if (!source || !target || source === target) {
          return;
        }

        const dx = target.x - source.x;
        const dy = target.y - source.y;
        const distance = Math.max(8, Math.hypot(dx, dy));
        const desired = source.role === "page" || target.role === "page" ? 118 : 92;
        const strength = Math.min(0.08, 0.022 + Math.log1p(link.count || 1) * 0.009);
        const force = (distance - desired) * strength;
        const fx = (dx / distance) * force;
        const fy = (dy / distance) * force;

        if (source.role !== "page") {
          source.vx += fx;
          source.vy += fy;
        }
        if (target.role !== "page") {
          target.vx -= fx;
          target.vy -= fy;
        }
      });

      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          const a = nodes[i];
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const distance = Math.max(4, Math.hypot(dx, dy));
          const minDistance = a.radius + b.radius + 20;
          const strength = distance < minDistance ? 0.48 : 0.12;
          const force = strength / distance;
          const fx = dx * force;
          const fy = dy * force;

          if (a.role !== "page") {
            a.vx -= fx;
            a.vy -= fy;
          }
          if (b.role !== "page") {
            b.vx += fx;
            b.vy += fy;
          }
        }
      }

      nodes.forEach((node) => {
        if (node.role === "page") {
          node.x += (centerX - node.x) * 0.28;
          node.y += (centerY - node.y) * 0.28;
          return;
        }

        const gravity = pageNode ? 0.012 : 0.018;
        node.vx += (centerX - node.x) * gravity;
        node.vy += (centerY - node.y) * gravity;
        node.vx *= 0.72;
        node.vy *= 0.72;
        node.x += node.vx;
        node.y += node.vy;
        node.x = Math.max(node.radius + 8, Math.min(width - node.radius - 8, node.x));
        node.y = Math.max(node.radius + 8, Math.min(height - node.radius - 8, node.y));
      });
    }

    nodes.forEach((node) => {
      this.positions.set(node.id, { x: node.x, y: node.y });
    });
  }

  draw(nodes, links, width, height) {
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    this.svg.replaceChildren();

    const defs = this.createSvgElement("defs");
    const marker = this.createSvgElement("marker", {
      id: "arrow-head",
      viewBox: "0 0 10 10",
      refX: "9",
      refY: "5",
      markerWidth: "5",
      markerHeight: "5",
      orient: "auto-start-reverse"
    });
    marker.appendChild(this.createSvgElement("path", { d: "M 0 0 L 10 5 L 0 10 z", class: "arrow-path" }));
    defs.appendChild(marker);
    this.svg.appendChild(defs);

    const contentLayer = this.createSvgElement("g", { class: "viewport-content" });
    this.contentLayer = contentLayer;

    const linkLayer = this.createSvgElement("g", { class: "link-layer" });
    links.forEach((link) => {
      const source = nodeMap.get(link.source);
      const target = nodeMap.get(link.target);
      if (!source || !target || source === target) {
        return;
      }

      const line = this.createSvgElement("line", {
        class: `link ${link.failed ? "has-failures" : ""}`,
        x1: source.x,
        y1: source.y,
        x2: target.x,
        y2: target.y,
        "stroke-width": String(Math.min(7, 1.2 + Math.log1p(link.count || 1) * 1.2)),
        "marker-end": "url(#arrow-head)"
      });
      line.appendChild(this.createSvgElement("title", {}, `${source.label} -> ${target.label}: ${link.count} requete${link.count > 1 ? "s" : ""}`));
      linkLayer.appendChild(line);
    });
    contentLayer.appendChild(linkLayer);

    const nodeLayer = this.createSvgElement("g", { class: "node-layer" });
    nodes.forEach((node) => {
      const group = this.createSvgElement("g", {
        class: `node node-${node.role || "domain"} ${node.failed ? "has-failures" : ""} ${node.blocked ? "is-blocked" : ""} ${node.id === this.selectedId ? "is-selected" : ""}`,
        transform: `translate(${node.x} ${node.y})`,
        tabindex: "0",
        role: "button",
        "data-node-id": node.id
      });

      group.appendChild(this.createSvgElement("circle", {
        r: node.radius,
        class: "node-circle"
      }));
      group.appendChild(this.createSvgElement("title", {}, `${node.label}: ${node.count || 0} requete${node.count > 1 ? "s" : ""}${node.blocked ? " - bloque" : ""}`));

      const label = this.createSvgElement("text", {
        class: "node-label",
        y: node.radius + (this.options.compact ? 13 : 16),
        "text-anchor": "middle"
      }, this.trimLabel(node.label, this.options.compact ? 18 : 28));
      group.appendChild(label);

      group.addEventListener("click", () => {
        this.setSelected(node.id);
        this.options.onSelect(node);
      });
      group.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          this.setSelected(node.id);
          this.options.onSelect(node);
        }
      });

      nodeLayer.appendChild(group);
    });
    contentLayer.appendChild(nodeLayer);
    this.svg.appendChild(contentLayer);
    this.applyZoom();

    const border = this.createSvgElement("rect", {
      class: "viewport-border",
      x: "0.5",
      y: "0.5",
      width: String(width - 1),
      height: String(height - 1),
      rx: "8"
    });
    this.svg.appendChild(border);
  }

  renderEmpty() {
    const bounds = this.svg.getBoundingClientRect();
    const width = Math.max(320, Math.floor(bounds.width || 320));
    const height = Math.max(260, Math.floor(bounds.height || 260));
    this.svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this.svg.replaceChildren();
    this.contentLayer = null;

    const text = this.createSvgElement("text", {
      x: width / 2,
      y: height / 2,
      class: "empty-label",
      "text-anchor": "middle"
    }, "Aucune connexion detectee");
    this.svg.appendChild(text);
  }

  createSvgElement(name, attrs = {}, text = "") {
    const element = document.createElementNS("http://www.w3.org/2000/svg", name);
    Object.entries(attrs).forEach(([key, value]) => {
      element.setAttribute(key, value);
    });
    if (text) {
      element.textContent = text;
    }
    return element;
  }

  trimLabel(value, maxLength) {
    if (!value || value.length <= maxLength) {
      return value || "";
    }
    const half = Math.floor((maxLength - 1) / 2);
    return `${value.slice(0, half)}...${value.slice(-half)}`;
  }

  hash(value) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) {
      hash ^= value.charCodeAt(index);
      hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
    }
    return ((hash >>> 0) % 10000) / 10000;
  }
}

window.ConnectionGraphRenderer = ConnectionGraphRenderer;
