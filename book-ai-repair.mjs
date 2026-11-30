// Shared, deterministic validation for AI proposals against an existing book.
// IDs address the exact package snapshot, not model-generated replacement data.
const fail = message => { throw new Error(message); };
const movable = new Set(['image', 'table', 'paragraph', 'list', 'link', 'divider']);
const text = block => block.text ?? block.title ?? '';
const protectedBlock = block => Boolean(block.statBlock);
const navHeading = block => block.type === 'heading' && Number(block.level) <= 2 && !protectedBlock(block);
export function repairEvidence(entries, scope = 'entry', current = 0) {
  const selected = entries.map((entry, i) => ({ entry, i })).filter(({ i }) => scope === 'book' || (scope === 'adjacent' ? Math.abs(i-current) <= 1 : i === current));
  return selected.map(({ entry, i }) => ({ id: `E${i+1}`, title: entry.title, blocks: entry.blocks.map((data, j) => ({ id: `E${i+1}B${j+1}`, data })) }));
}
export function validateRepairPlan(evidence, plan) {
  if (!plan || plan.status !== 'ready' || typeof plan.summary !== 'string' || !Array.isArray(plan.moves) || !Array.isArray(plan.headingEdits) || !Array.isArray(plan.issues)) fail('The AI did not return a complete repair proposal.');
  const locations = new Map(), entries = new Map();
  for (const entry of evidence) {
    if (entries.has(entry.id)) fail('Duplicate entry ID.');
    entries.set(entry.id, entry);
    for (const block of entry.blocks) {
      if (locations.has(block.id)) fail('Duplicate block ID.');
      locations.set(block.id, { entry, block });
    }
  }
  const changes = [], moved = new Set(), edited = new Set();
  for (const op of plan.moves) {
    const from = locations.get(op?.blockId), to = entries.get(op?.toEntryId);
    const before = op?.beforeBlockId === '' ? null : locations.get(op?.beforeBlockId);
    if (!from || !to || (op.beforeBlockId !== '' && !before) || (before && before.entry !== to) || moved.has(op.blockId) || op.blockId === op.beforeBlockId || typeof op.reason !== 'string' || !op.reason.trim()) fail('Invalid, duplicate, or out-of-scope block move.');
    if (!movable.has(from.block.data.type) || protectedBlock(from.block.data)) fail('Only intact, non-stat content blocks can be moved.');
    if (before && (protectedBlock(before.block.data) || navHeading(before.block.data))) fail('Move target would split a stat block or precede the navigation heading.');
    if (before && to.blocks.slice(to.blocks.indexOf(before.block)).some(b=>navHeading(b.data))) fail('Move target would precede the entry navigation heading.');
    moved.add(op.blockId);
    changes.push({ kind: 'move', label: `${from.block.data.type}: ${from.entry.title} → ${to.title}${before ? ` (before ${before.block.data.type})` : ' (end)'}`, reason: op.reason, fromEntry: from.entry.id, toEntry: to.id });
  }
  for (const op of plan.moves) if (moved.has(op.beforeBlockId)) fail('A move destination cannot itself be moved.');
  for (const op of plan.headingEdits) {
    const found = locations.get(op?.blockId), block = found?.block.data;
    if (!block || block.type !== 'heading' || protectedBlock(block) || navHeading(block) || !Number.isInteger(op.level) || op.level < 3 || op.level > 6 || edited.has(op.blockId) || typeof op.title !== 'string' || /[\r\n\uFFFD]/.test(op.title) || typeof op.reason !== 'string' || !op.reason.trim()) fail('Invalid or protected subordinate heading edit.');
    const original = text(block), replacement = op.title || original;
    if (original !== replacement && /https?:\/\/|\]\(/.test(original + replacement)) fail('Heading edits cannot alter linked titles.');
    edited.add(op.blockId);
    changes.push({ kind: 'heading', label: `${found.entry.title}: H${block.level} ${original} → H${op.level} ${replacement}`, reason: op.reason, fromEntry: found.entry.id, toEntry: found.entry.id });
  }
  for (const issue of plan.issues) if (!entries.has(issue?.entryId) || typeof issue.description !== 'string' || !issue.description.trim()) fail('Invalid repair issue.');
  return changes;
}
export function applyRepairPlan(entries, evidence, plan) {
  validateRepairPlan(evidence, plan);
  const index = new Map(), rows = entries.map((entry, i) => ({ entry, id: `E${i+1}`, blocks: entry.blocks.map((data, j) => ({ id: `E${i+1}B${j+1}`, data })) }));
  for (const row of rows) for (const block of row.blocks) index.set(block.id, { row, block });
  for (const edit of plan.headingEdits) {
    const found = index.get(edit.blockId), old = found.block.data;
    found.block.data = { ...old, level: edit.level, ...(edit.title ? { [Object.hasOwn(old,'text') ? 'text' : 'title']: edit.title } : {}) };
  }
  const detached = new Map();
  for (const move of plan.moves) {
    const found = index.get(move.blockId);
    found.row.blocks.splice(found.row.blocks.indexOf(found.block), 1);
    detached.set(move.blockId, found.block);
  }
  for (const move of plan.moves) {
    const target = rows.find(row => row.id === move.toEntryId);
    const at = move.beforeBlockId ? target.blocks.findIndex(block => block.id === move.beforeBlockId) : target.blocks.length;
    if (at < 0) fail('Move destination no longer exists.');
    target.blocks.splice(at, 0, detached.get(move.blockId));
  }
  if (rows.reduce((sum,row)=>sum+row.blocks.length,0) !== index.size) fail('Block preservation check failed.');
  return rows.map(({ entry, blocks }) => ({ ...entry, blocks: blocks.map(block => block.data) }));
}
