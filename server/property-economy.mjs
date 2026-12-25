// Classroom property rules. Room JSON owns these assets; recess has no economy.
export const PROPERTY_TILES = Object.freeze(Array.from({ length: 32 }, (_, index) => index).filter(index => ![0, 5, 13, 21, 29].includes(index)));

export function economyEnabled(room) {
  return room.data.assetMode === 'individual' && room.data.economyEnabled === true;
}

export function economyRules(room) {
  const reward = room.rules.reward;
  return {
    landPrice: reward * 2, housePrice: reward * 2, upgradePrice: reward * 3,
    tolls: [4, 8, 12].map(factor => Math.max(1, Math.floor(reward * factor / 10))),
    maxLevel: 2
  };
}

export function propertyAt(group, tileIndex) {
  return group?.properties && Object.hasOwn(group.properties, String(tileIndex)) ? group.properties[tileIndex] : null;
}

export function publicProperties(room, group) {
  if (!economyEnabled(room)) return [];
  const rules = economyRules(room);
  return PROPERTY_TILES.flatMap(tileIndex => {
    const property = propertyAt(group, tileIndex);
    if (!property) return [];
    const owner = room.data.players.find(player => player.id === property.ownerId);
    return [{ tileIndex, ownerId: property.ownerId, ownerSeat: owner?.seat ?? null,
      ownerCharacter: owner?.character ?? null, level: property.level,
      invested: property.invested, toll: rules.tolls[property.level] }];
  });
}

export function assetTotals(room, player, group) {
  if (!economyEnabled(room)) return {};
  const properties = publicProperties(room, group).filter(property => property.ownerId === player.id);
  const propertyValue = properties.reduce((sum, property) => sum + property.invested, 0);
  const vehicleValue = (player.ownedVehicles.includes('snowmobile') ? (player.vehiclePaid?.snowmobile ?? room.rules.snowmobilePrice) : 0)
    + (player.ownedVehicles.includes('jeep') ? (player.vehiclePaid?.jeep ?? room.rules.jeepPrice) : 0);
  return {
    propertyValue, vehicleValue, totalAssets: player.coins + propertyValue + vehicleValue,
    landCount: properties.length, houseCount: properties.filter(property => property.level > 0).length,
    tollsPaid: player.tollsPaid || 0, tollsReceived: player.tollsReceived || 0
  };
}
