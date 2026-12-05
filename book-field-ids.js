(() => {
  window.bookFieldIds = { index, matches, pairs };

  function index(entries) {
    const rows = [];
    const byBlock = new Map();
    const byGlobal = new Map();
    const parts = new Map();
    let h1 = 0;
    let h2 = 0;
    let part = "";
    let local = 0;
    for (const entry of entries) {
      for (const [blockIndex, block] of entry.blocks.entries()) {
        const position = rows.length + 1;
        const level = block.type === "heading" && !block.statBlock ? block.level : 0;
        if (level === 1) {
          h1 += 1;
          h2 = 0;
          local = 0;
        } else if (level === 2) {
          h2 += 1;
          local = 0;
        }
        // Zero marks material before the first H1 or H2. Every field, including
        // the H1 and H2 themselves, uses the same three numeric components.
        const group = `${h1}.${h2}`;
        const global = `${group}.${++local}`;
        if (level === 1) {
          part = global;
          parts.set(part, block.text);
        }
        const row = { global, local, part, group, position, entry, index: blockIndex, block };
        rows.push(row);
        byGlobal.set(global, row);
        byBlock.set(block, row);
      }
    }
    return { rows, byBlock, byGlobal, parts };
  }

  function matches(catalog, id, part, group = null) {
    id = id.trim().toLowerCase();
    const one = catalog.byGlobal.get(id);
    const rows = one ? [one] : /^[1-9]\d*$/.test(id) ? catalog.rows.filter((row) => row.local === Number(id)) : [];
    return rows.filter((row) => (part === null || row.part === part) && (group === null || row.group === group));
  }

  // Pair local IDs only within one numbering sequence. Two exact IDs can
  // point across entries, as long as both are in the selected scope.
  function pairs(catalog, firstId, secondId, part, group = null) {
    const first = matches(catalog, firstId, part, group);
    const second = matches(catalog, secondId, part, group);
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
