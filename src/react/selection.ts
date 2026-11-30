import type { Core, EdgeSingular, SingularElementArgument } from 'cytoscape';
import { readViewport } from './camera';
import { paintedEdgeStroke } from '../paint';
import { edgePath, roundRect } from './DiffOverlay';

const ENTER_MS = 240;
const RING_WIDTH = 3;
const svgElement = <K extends keyof SVGElementTagNameMap>(tag: K) =>
  document.createElementNS('http://www.w3.org/2000/svg', tag);

function nativeEdgeStroke(edge: EdgeSingular) {
  const { zoom, pan } = readViewport(edge.cy());
  // Straight edges have no control points. Project only those the renderer actually supplies.
  const points = edge.controlPoints()?.map(p => ({ x: p.x * zoom + pan.x, y: p.y * zoom + pan.y })) ?? [];
  return { path: edgePath(edge.renderedSourceEndpoint(), points, edge.renderedTargetEndpoint()), width: edge.renderedWidth() };
}

/** The two panes use the same selection outline. Draw edge light behind the graph so the
 * original stroke, dashes and arrowheads stay visible, even through the entrance animation. */
export function installSelectionHalo(cy: Core, color: () => string, painted = () => false) {
  const svg = svgElement('svg');
  svg.classList.add('gb-selection');
  svg.setAttribute('aria-hidden', 'true');
  cy.container()!.before(svg);
  let shapes: (() => void)[] = [];
  let start = 0, progress = 1, raf = 0;

  function addShape(element: SingularElementArgument) {
    const haze = svgElement('path'), rim = svgElement('path');
    haze.setAttribute('stroke-opacity', '.22');
    svg.append(haze, rim);
    return () => {
      let path = '', core = 0;
      if (element.visible() && !element.removed()) {
        if (element.isNode()) {
          const pad = 5 + 14 * (1 - progress);
          const bb = element.renderedBoundingBox({ includeLabels: false, includeOverlays: false, includeUnderlays: false });
          const center = element.renderedPosition(), radius = element.renderedOuterWidth() / 2 + pad;
          path = element.isParent() ? roundRect(bb.x1 - pad, bb.y1 - pad, bb.w + 2 * pad, bb.h + 2 * pad, 10)
            : roundRect(center.x - radius, center.y - radius, 2 * radius, 2 * radius, radius);
        } else {
          const stroke = painted() ? paintedEdgeStroke(element) : nativeEdgeStroke(element);
          path = stroke.path;
          core = stroke.width;
        }
      }
      haze.setAttribute('d', path); rim.setAttribute('d', path);
      haze.setAttribute('stroke-width', String(core + RING_WIDTH * 3.5));
      rim.setAttribute('stroke-width', String(core ? core + 2 * RING_WIDTH : RING_WIDTH));
    };
  }
  function draw() {
    if (!shapes.length) return;
    const t = Math.min(1, (performance.now() - start) / ENTER_MS);
    progress = 1 - (1 - t) ** 3;
    svg.style.opacity = String(progress);
    svg.setAttribute('stroke', color());
    for (const shape of shapes) shape();
    if (t < 1 && !raf) raf = requestAnimationFrame(() => { raf = 0; draw(); });
  }
  function sync() {
    const selected = cy.$(':selected');
    const edges = selected.edges().filter(e => !e.hasClass('contains'));
    const nodes = selected.nodes().union(edges.connectedNodes());
    svg.style.zIndex = edges.length ? '0' : '3';
    svg.replaceChildren();
    shapes = edges.union(nodes).map(addShape);
    start = performance.now();
    draw();
  }
  cy.on('select unselect', sync);
  cy.on('render', draw);
  cy.one('destroy', () => { cancelAnimationFrame(raf); svg.remove(); });
  sync();
}
