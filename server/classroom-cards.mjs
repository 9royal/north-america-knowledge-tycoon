import { PROPERTY_TILES, economyRules } from './property-economy.mjs';

export const ATTACK_CARD_EDITION = 158;
export const attackRules = room => room.data?.cardEdition === ATTACK_CARD_EDITION && room.data.economyEnabled === true;
export const newRules = room => attackRules(room) || (room.data?.cardEdition === 157 && room.data.economyEnabled === true);
const pick = (list, random) => list[Math.floor(random() * list.length)];
function shuffle(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
const decks = {
  chance: ['順風旅行','走錯路了','北美特快車','自由旅行','知識加倍','交通優惠'],
  fate: ['意外之財','載具維修','房屋維護','旅行補助','幸運通行','神祕寶箱']
};
const attackTitles = { chance: '金幣突襲', fate: '北極暴風雪' };

function draw(room, group, type, random) {
  const deck = ((group.decks ||= {})[type] ||= { cards: [] });
  if (!deck.cards.length) {
    deck.cards = shuffle(attackRules(room) ? [...decks[type], attackTitles[type]] : decks[type], random);
    if (deck.cards[0] === deck.last) deck.cards.push(deck.cards.shift());
  }
  return deck.last = deck.cards.shift();
}

function attackTarget(room, group, random) {
  const count = group.memberIds.length;
  // The server random source supplies unsigned 32-bit samples. Drop the
  // incomplete final bucket so every member has exactly the same probability.
  const range = 2 ** 32, limit = range - range % count;
  let sample;
  do { sample = Math.floor(random() * range); } while (sample >= limit);
  const id = group.memberIds[Math.floor(sample / (limit / count))];
  return room.data.players.find(player => player.id === id);
}

export function drawEvent(room, group, player, turn, random) {
  const type = [5,21].includes(turn.rolledPos) ? 'chance' : 'fate';
  const title = draw(room, group, type, random);
  const event = turn.event = { type, title };
  if (attackRules(room) && title === attackTitles[type]) {
    const target = attackTarget(room, group, random);
    event.negative = true;
    event.targetSeat = target.seat;
    event.targetCharacter = target.character;
    const label = `${String(target.seat).padStart(2, '0')} 號${target.id === player.id ? '（自己）' : ''}`;
    if (type === 'chance') {
      const paid = Math.min(target.coins, 5);
      target.coins -= paid;
      event.delta = paid ? -paid : 0;
      event.detail = `${label}被抽中，銀行收回 ${paid} 幣。`;
    } else {
      const self = target.id === player.id;
      event.fromPos = self ? turn.rolledPos : target.pos;
      event.toPos = (event.fromPos + 32 - 2) % 32;
      if (self) {
        event.step = -2;
        turn.finalPos = event.toPos;
      } else event.targetStep = -2;
      event.detail = `${label}被抽中，立即後退 2 格，照常答題。`;
    }
    return;
  }
  const perks = player.perks ||= {};
  const buildings = Object.values(group.properties || {}).filter(p => p.ownerId === player.id && p.level > 0).length;
  const prize = title === '神祕寶箱' ? pick(['黃金寶藏','旅遊津貼','建築補助券','載具優惠券','免繳通行券','知識獎勵券'], random) : null;
  const effect = prize || title;
  const amount = { 意外之財:10, 載具維修:-5, 房屋維護:-2, 旅行補助:5, 黃金寶藏:20, 旅遊津貼:10 }[effect];
  if (amount < 0 || effect === '走錯路了') {
    event.negative = true;
    event.targetSeat = player.seat;
    event.targetCharacter = player.character;
  }
  if (amount) {
    const unit = Math.max(1, Math.round(Math.abs(amount) * room.rules.reward / 10));
    event.delta = Math.max(-player.coins, Math.sign(amount) * unit * (effect === '房屋維護' ? buildings : 1));
    player.coins += event.delta;
    player.totalEarned += Math.max(0, event.delta);
    event.detail = (effect === '房屋維護' ? buildings + ' 棟小屋，' : '') +
      (amount > 0 ? '獲得 ' : '支付 ') + Math.abs(event.delta) + ' 幣，現金 ' + player.coins + ' 幣';
  } else if (effect === '順風旅行' || effect === '走錯路了') {
    event.step = effect === '順風旅行' ? 3 : -2;
    turn.finalPos = (turn.rolledPos + event.step + 32) % 32;
    event.detail = event.step > 0 ? '前進 3 格' : '後退 2 格';
  } else if (effect === '北美特快車') {
    turn.finalPos = event.target = pick([8,16,24], random);
    event.detail = '前往' + ({8:'美國',16:'加拿大',24:'格陵蘭'})[event.target] + '國旗格，依地主身分交易或付過路費，再挑戰當地題目。';
  } else if (effect === '自由旅行') {
    turn.status = 'choice'; turn.finalPos = null;
    turn.choiceTargets = shuffle(PROPERTY_TILES, random).slice(0,3);
    event.detail = '三選一，抵達後照常交易或付過路費。';
  } else if (effect === '知識加倍' || effect === '知識獎勵券') {
    turn.multiplier = effect === '知識加倍' ? 2 : 3;
    event.detail = '本題答對獎金 × ' + turn.multiplier + '，已領獎題目不重複發放。';
  } else if (effect === '幸運通行' || effect === '免繳通行券') {
    perks.pass = (perks.pass || 0) + 1;
    event.detail = '下次過路費全免，剩餘 ' + perks.pass + ' 次。';
  } else if (effect === '建築補助券') {
    perks.build = 50;
    event.detail = '下次蓋屋或加蓋半價，優惠不累計。';
  } else {
    perks.vehicle = Math.min(perks.vehicle || 100, effect === '交通優惠' ? 80 : 50);
    event.detail = '下次購車' + (perks.vehicle === 50 ? '半價' : '八折') + '，同類優惠取最優。';
  }
  if (prize) { event.prize = prize; event.detail = prize + '｜' + event.detail; }
}
export function price(player, type, nominal) {
  return Math.ceil(nominal * (player.perks?.[type] || 100) / 100);
}

// Each quote represents one sale. A whole plot includes every remaining floor.
export function quotes(room, player, group) {
  const items = [], rules = economyRules(room);
  const refund = (paid, rate) => Math.floor(paid * rate / 100);
  for (const vehicle of ['snowmobile','jeep']) {
    if (!player.ownedVehicles.includes(vehicle)) continue;
    const paid = player.vehiclePaid?.[vehicle] ?? room.rules[vehicle + 'Price'];
    items.push({ key:vehicle, label:vehicle === 'jeep' ? '吉普車' : '雪地摩托車', paid, amount:refund(paid,70) });
  }
  for (const [tile, p] of Object.entries(group?.properties || {})) {
    if (p.ownerId !== player.id) continue;
    const tileIndex = Number(tile);
    const floors = p.floors || [rules.housePrice, rules.upgradePrice].slice(0,p.level);
    if (p.level) {
      const paid = floors[p.level - 1];
      items.push({ key:'floor-' + tile + '-' + p.level, tileIndex, label:p.level === 2 ? '加蓋部分' : '小屋', paid, amount:refund(paid,50) });
    }
    items.push({ key:'plot-' + tile + '-' + p.level, tileIndex, label:p.level ? '土地含房屋' : '土地',
      paid:p.invested, amount:refund(rules.landPrice,70) + floors.reduce((n,v) => n + refund(v,50),0) });
  }
  return items;
}
export function sell(player, group, item) {
  if (item.tileIndex == null) {
    player.ownedVehicles = player.ownedVehicles.filter(v => v !== item.key);
    if (player.vehiclePaid) delete player.vehiclePaid[item.key];
    if (player.vehicle === item.key) {
      player.vehicle = player.ownedVehicles.at(-1);
      player.diceCount = Math.min(player.diceCount, { scooter:1, snowmobile:2, jeep:3 }[player.vehicle]);
    }
  } else if (item.key.startsWith('floor-')) {
    const p = group.properties[item.tileIndex];
    p.floors?.pop(); p.level--; p.invested -= item.paid;
  } else delete group.properties[item.tileIndex];
  player.coins += item.amount;
}
export function coverToll(room, player, group, required) {
  if (player.perks?.pass) { player.perks.pass--; return { waived:true, sales:[] }; }
  const sales = [];
  while (player.coins < required) {
    const short = required - player.coins;
    const options = quotes(room, player, group).filter(x => x.amount > 0);
    if (!options.length) break;
    // Smallest single sufficient refund, or largest available when still short.
    const sorted = options.sort((a,b) => a.amount - b.amount);
    const item = sorted.find(x => x.amount >= short) || sorted.at(-1);
    sell(player, group, item); sales.push(item);
  }
  return { waived:false, sales };
}
