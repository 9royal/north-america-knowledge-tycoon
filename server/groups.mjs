/** Balance a shuffled roster without dropping a student or creating empty teams. */
export function balancedRandomGroups(playerIds, requestedGroupCount, random = secureRandom) {
  if (!Array.isArray(playerIds) || playerIds.some(id => typeof id !== 'string' || !id.trim())) {
    throw new TypeError('playerIds must contain nonempty string IDs');
  }
  if (new Set(playerIds).size !== playerIds.length) throw new TypeError('Duplicate player ID');
  if (!Number.isInteger(requestedGroupCount) || requestedGroupCount < 1 || requestedGroupCount > 40) {
    throw new RangeError('Group count must be an integer from 1 to 40');
  }
  if (typeof random !== 'function') throw new TypeError('random must be a function');
  const shuffled = [...playerIds];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const value = random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw new RangeError('random must return a value in [0, 1)');
    const j = Math.floor(value * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const groupCount = Math.min(requestedGroupCount, shuffled.length);
  const groups = Array.from({ length: groupCount }, (_, index) => ({
    id: `g${index + 1}`, name: `第${index + 1}組`, playerIds: []
  }));
  // Round-robin allocation also randomizes the within-team playing order.
  shuffled.forEach((id, index) => groups[index % groupCount].playerIds.push(id));
  return { requestedGroupCount, groupCount, groups };
}

function secureRandom() {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return bytes[0] / 0x100000000;
}
