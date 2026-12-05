(() => {
  window.bookFieldIds = { index, matches, pairs };

  function index(entries) {
    const rows = [];
    const byBlock = new Map();
    const byGlobal = new Map();
    const parts = new Map();
    const headings = [];
    let part = "";
    let group = "";
    let local = 0;
    for (const entry of entries) {
      for (const [blockIndex, block] of entry.blocks.entries()) {
        const position = rows.length + 1;
        const level = block.type === "heading" ? block.level : 0;
        if (level && !block.statBlock) {
          while (headings.at(-1)?.level >= level) headings.pop();
        }
        const segment = level ? `h${level}-${position}` : `f-${position}`;
        const global = [...headings.map((heading) => heading.segment), segment].join(".");
        if (!block.statBlock && level === 1) {
          part = global;
          parts.set(part, block.text);
        }
        if (!block.statBlock && (level === 1 || level === 2)) {
          group = global;
          local = 0;
        }
        if (level && !block.statBlock) headings.push({ level, segment });
        const row = { global, local: ++local, part, group, position, entry, index: blockIndex, block };
        rows.push(row);
        byGlobal.set(global, row);
        byBlock.set(block, row);
      }
    }
    return { rows, byBlock, byGlobal, parts };
  }

  function matches(catalog, id, part) {
    id = id.trim().toLowerCase();
    const one = catalog.byGlobal.get(id);
    const rows = one ? [one] : /^[1-9]\d*$/.test(id) ? catalog.rows.filter((row) => row.local === Number(id)) : [];
    return rows.filter((row) => part === null || row.part === part);
  }

  // Pair local IDs only within one numbering sequence. Two exact IDs can
  // point across entries, as long as both are in the selected scope.
  function pairs(catalog, firstId, secondId, part) {
    const first = matches(catalog, firstId, part);
    const second = matches(catalog, secondId, part);
    const exactFirst = catalog.byGlobal.has(firstId.trim().toLowerCase());
    const exactSecond = catalog.byGlobal.has(secondId.trim().toLowerCase());
    if (exactFirst && exactSecond) {
      return first.length && second.length ? [[first[0], second[0]]] : [];
    }
    const left = new Map(first.map((row) => [row.group, row]));
    const right = new Map(second.map((row) => [row.group, row]));
    const groups = exactFirst ? [...left.keys()] : exactSecond ? [...right.keys()] : new Set([...left.keys(), ...right.keys()]);
    return Array.from(groups, (group) => [left.get(group), right.get(group)]);
  }
})();
