// Puts freshly built nodes into a parent while changing as little as possible: where the old and new trees have the
// same shape, only text and attributes that differ are updated, so a screen reader keeps its place, a text selection
// stays put and nothing flickers. Where the shape differs, that part is replaced. Built for views without event
// listeners inside (the detail view): an old node that is kept keeps its old listeners.

function sameShape(a, b) {
  return a.nodeType === b.nodeType && a.nodeName === b.nodeName;
}

function patchAttributes(a, b) {
  for (const { name, value } of [...b.attributes]) {
    if (a.getAttribute(name) === value) continue;
    // The page's security policy refuses a style written as an attribute; the same through .style is allowed.
    if (name === "style" && a.style) a.style.cssText = b.style.cssText;
    else a.setAttribute(name, value);
  }
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
}

function patchNode(parent, a, b) {
  if (!sameShape(a, b)) {
    parent.replaceChild(b, a);
    return;
  }
  if (a.nodeType === 3) {
    if (a.data !== b.data) a.data = b.data;
    return;
  }
  if (a.nodeType === 1) {
    patchAttributes(a, b);
    patchChildren(a, [...b.childNodes]);
  }
}

// One kept node takes on another's attributes and content (the same kind of element).
export function patchInto(a, b) {
  patchAttributes(a, b);
  patchChildren(a, [...b.childNodes]);
}

// parent's children become `nodes` (an array of nodes not in the document).
export function patchChildren(parent, nodes) {
  const old = [...parent.childNodes];
  if (old.length !== nodes.length) {
    parent.replaceChildren(...nodes);
    return;
  }
  nodes.forEach((n, i) => patchNode(parent, old[i], n));
}

// The same for a list whose items have a name of their own (data-k): an item stays the same node wherever it goes, new
// ones are put in and only the ones that are gone leave. Lists inside lists too.
export function patchKeyed(parent, nodes) {
  const old = new Map([...parent.childNodes].map((n) => [n.dataset?.k, n]));
  const keep = nodes.map((n) => {
    const was = old.get(n.dataset.k);
    if (!was || !sameShape(was, n)) return n;
    const inside = [...n.childNodes];
    patchAttributes(was, n);
    if (inside.length && inside.every((c) => c.dataset?.k)) patchKeyed(was, inside);
    else patchChildren(was, inside);
    return was;
  });
  for (const n of [...parent.childNodes]) if (!keep.includes(n)) n.remove();
  keep.forEach((n, i) => {
    if (parent.childNodes[i] !== n) parent.insertBefore(n, parent.childNodes[i] || null);
  });
}
