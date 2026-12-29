/* One presentation-only ranking contract, shared by students and teachers.
 * Server totals are authoritative; older individual (no-property) rooms have
 * fixed purchase prices and can be valued from owned vehicles. Never rank a
 * shared wallet as a student's property or use earned cash twice. */
(function (root) {
  'use strict';
  const valid = n => Number.isSafeInteger(n) && n >= 0;
  function total(room, player) {
    if (room?.assetMode !== 'individual' || !player) return null;
    if (valid(player.totalAssets)) return player.totalAssets;
    if (room.economyEnabled || !valid(player.coins) || !Array.isArray(player.ownedVehicles)) return null;
    const prices = room.rules || {};
    let value = player.coins;
    for (const vehicle of new Set(player.ownedVehicles)) {
      if (vehicle === 'scooter') continue;
      const price = vehicle === 'snowmobile' ? prices.snowmobilePrice : vehicle === 'jeep' ? prices.jeepPrice : null;
      if (!valid(price)) return null;
      value += price;
    }
    return valid(value) ? value : null;
  }
  function rank(room, members) {
    if (room?.assetMode !== 'individual' || !Array.isArray(members)) return [];
    let place = 0, previous = null;
    return members.map(player => ({ id: player.id, seat: player.seat, character: player.character,
      groupId: player.groupId, groupNumber: player.groupNumber, vehicle: player.vehicle, total: total(room, player) }))
      .sort((a,b) => (b.total ?? -1) - (a.total ?? -1) || a.seat - b.seat)
      .map(row => {
        if (row.total === null) return { ...row, rank: null };
        if (row.total !== previous) { place++; previous = row.total; }
        return { ...row, rank: place };
      });
  }
  function awards(room, players, groups) {
    const classRank = rank(room, players);
    const groupSlides = (groups || []).map(group => {
      const ids = new Set(group.memberIds || group.members?.map(p => p.id) || []);
      const ranking = rank(room, players.filter(p => ids.has(p.id)));
      return { name: group.name, ranking, winners: ranking.filter(p => p.rank === 1), complete: ranking.length > 0 && ranking.every(p => p.rank !== null) };
    }).filter(group => group.ranking.length);
    const brackets = new Map();
    for (const group of groupSlides) {
      const size = group.ranking.length;
      if (!brackets.has(size)) brackets.set(size, new Set());
      for (const row of group.ranking) brackets.get(size).add(row.id);
    }
    const divisions = [...brackets].sort(([a],[b]) => a-b).map(([size, ids]) => {
      const ranking = rank(room, players.filter(p => ids.has(p.id)));
      return { size, groupCount: ids.size / size, ranking, champion: ranking.filter(p => p.rank === 1),
        runnerUp: ranking.filter(p => p.rank === 2), complete: ranking.every(p => p.rank !== null) };
    });
    const single = divisions.length === 1 ? divisions[0] : null;
    return { groups: groupSlides, divisions, classRank: single ? classRank : [],
      champion: single?.champion || [], runnerUp: single?.runnerUp || [],
      complete: classRank.length > 0 && classRank.every(p => p.rank !== null) };
  }
  root.NAAssetHonors = Object.freeze({ total, rank, awards });
})(globalThis);
