/** DOM を組み立てる小さな補助 */

type Attrs = Record<string, string | number | boolean | ((e: any) => void) | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string | null | undefined)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  el.append(...children.filter((c): c is Node | string => c != null));
  return el;
}

const PATHS = {
  pen: 'M4 20l1-5L16 4l4 4L9 19z M14 6l4 4',
  eraser: 'M3 16l10-11 8 7-7 8H8z M8 10l8 7 M8 20h13',
  hand: 'M8 13V6a1.5 1.5 0 013 0v5-7a1.5 1.5 0 013 0v7-5.500a1.5 1.5 0 013 0V13v-4a1.500 1.500 0 013 0v6c0 4-3 6-6 6h-1c-3 0-4-1.5-8-7-1-2 1-3 2.500-1.500z',
  eye: 'M2 12s4-6.500 10-6.500S22 12 22 12s-4 6.500-10 6.500S2 12 2 12z M12 9.500a2.500 2.500 0 100 5 2.500 2.500 0 000-5z',
  eyeOff: 'M4 4l16 16',
  plus: 'M12 5v14 M5 12h14',
  p5: 'M12 4v16 M5 8l14 8 M19 8L5 16',
  copy: 'M9 9h11v11H9z M5 15H4V4h11v1',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13',
  merge: 'M12 3v11 M7 10l5 5 5-5 M4 20h16',
  up: 'M12 19V5 M6 11l6-6 6 6',
  down: 'M12 5v14 M6 13l6 6 6-6',
  play: 'M7 5l12 7-12 7z',
  stop: 'M6 6h12v12H6z',
  dice: 'M4 4h16v16H4z M8.500 8.500h.010 M15.500 15.500h.010 M12 12h.010 M15.500 8.500h.010 M8.500 15.500h.010',
  chevron: 'M6 9l6 6 6-6',
};

export function icon(name: keyof typeof PATHS): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}

export function iconButton(name: keyof typeof PATHS, title: string, onclick: () => void, extra: Attrs = {}) {
  const b = h('button', { type: 'button', class: 'icon-button', title, 'aria-label': title, onclick, ...extra });
  b.append(icon(name));
  return b;
}
