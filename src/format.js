const ORDER = ['conflict-likely', 'hot-file', 'same-file'];

/** @param {import('./overlaps.js').OverlapSide} s */
export function describeSide(s) {
  if (s.status === 'added') return 'added';
  if (s.status === 'deleted') return 'deleted';
  if (!s.ranges.length) return 'modified';
  const parts = s.ranges.map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`));
  return `${s.ranges.length === 1 && s.ranges[0][0] === s.ranges[0][1] ? 'line' : 'lines'} ${parts.join(', ')}`;
}

/** @param {import('./overlaps.js').Overlap[]} list */
export function formatReport(list) {
  if (!list.length) return 'No overlaps found.\n';
  const out = [];
  for (const level of ORDER) {
    const group = list.filter((o) => o.level === level);
    if (!group.length) continue;
    if (out.length) out.push('');
    out.push(`${level} (${group.length})`);
    for (const o of group) {
      out.push(`  ${o.file}`);
      const w = Math.max(...o.worktrees.map((s) => s.name.length));
      for (const s of o.worktrees) out.push(`    ${s.name.padEnd(w)}  ${describeSide(s)}`);
    }
  }
  return out.join('\n') + '\n';
}

/** One-file warning for the Claude Code hook. Only lists the other worktrees. */
export function formatWarning(o) {
  const others = o.worktrees.filter((s) => !s.self).map((s) => `${s.name} (${describeSide(s)})`).join('; ');
  const plan = o.worktrees.find((s) => s.self)?.planned;
  const lead = plan ? `${o.file}: you are about to edit ${describeSide({ status: 'modified', ranges: plan })}, already changed in another worktree: ` : `${o.file} was already changed in another worktree: `;
  return `worktree-overlap: ${lead}${others}. Level: ${o.level}. ` +
    'Coordinate with that work or edit different lines; run `worktree-overlap status` for the full picture.';
}
