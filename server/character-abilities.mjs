import HINTS from './character-hints.json' with { type: 'json' };

// Character indices are shared with the existing art and registration UI.
export const ABILITIES = Object.freeze([
  { id: 'tom', name: '鬼點子', kind: 'movement' },
  { id: 'huck', name: '順流探路', kind: 'movement' },
  { id: 'zorro', name: '俠客迂迴', kind: 'movement' },
  { id: 'dorothy', name: '銀鞋引路', kind: 'movement' },
  { id: 'anne', name: '靈光一閃', kind: 'hint' },
  { id: 'jo', name: '改寫結局', kind: 'revision' }
].map(Object.freeze));

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const mod = value => (value % 32 + 32) % 32;

export function abilityFor(character) { return ABILITIES[character] || null; }

// Reading older individual rooms must not invent historical streaks or rewards.
export function abilityFields(player) {
  const ability = abilityFor(player.character);
  return {
    abilityId: ability?.id || null,
    abilityName: ability?.name || null,
    correctStreak: player.correctStreak === 1 ? 1 : 0,
    abilityReady: player.abilityReady === true,
    abilityTriggers: count(player.abilityTriggers),
    abilityUses: count(player.abilityUses),
    revisionAttempts: count(player.revisionAttempts),
    revisionCorrect: count(player.revisionCorrect)
  };
}

export function recordFirstAnswer(player, correct) {
  const current = abilityFields(player);
  player.correctStreak = correct ? current.correctStreak + 1 : 0;
  if (player.correctStreak < 2) return false;
  player.correctStreak = 0;
  player.abilityReady = true;
  player.abilityTriggers = current.abilityTriggers + 1;
  return true;
}

export function countAbilityUse(player, turn) {
  if (turn.abilityUsed) return;
  turn.abilityUsed = true;
  player.abilityUses = abilityFields(player).abilityUses + 1;
}

export function blizzardMovement(steps) {
  return Math.sign(steps) * Math.max(1, Math.abs(steps) - 2);
}

export function movementOptions(turn) {
  const faces = turn.faces.slice(), total = faces.reduce((sum, value) => sum + value, 0);
  const option = (id, label, steps, resultFaces = faces) => {
    if (turn.blizzard) {
      steps = blizzardMovement(steps);
      label += `（暴風雪後${steps < 0 ? '後退' : '前進'} ${Math.abs(steps)} 格）`;
    }
    return { id, label, steps, position: mod(turn.fromPos + steps), faces: resultFaces.slice() };
  };
  switch (turn.ability.id) {
    case 'tom': {
      const options = [option('original', '保留原點數', total)];
      if (turn.ability.reroll) {
        const changed = faces.slice();
        changed[turn.ability.reroll.dieIndex] = turn.ability.reroll.newValue;
        options.push(option('rerolled', '使用重擲點數', changed.reduce((sum, value) => sum + value, 0), changed));
      }
      return options;
    }
    case 'huck': return [option('normal', `前進 ${total} 格`, total), option('advance', `多前進 2 格，共 ${total + 2} 格`, total + 2)];
    case 'zorro': return [option('forward', `前進 ${total} 格`, total), option('backward', `後退 ${total} 格`, -total)];
    case 'dorothy': return [
      ...(total > 1 ? [option('shorter', `前進 ${total - 1} 格`, total - 1)] : []),
      option('normal', `前進 ${total} 格`, total),
      option('longer', `前進 ${total + 1} 格`, total + 1)
    ];
    default: return [];
  }
}

export function evidenceFor(question) {
  const hint = HINTS.version === 1 ? HINTS.hints?.[question.id] : null;
  if (!hint || hint.passage !== question.passage || hint.question !== question.question || hint.correct_index !== question.correct_index || !Array.isArray(hint.options) || !Array.isArray(question.options) || hint.options.length !== question.options.length || hint.options.some((option, index) => option !== question.options[index]) || !Array.isArray(hint.evidence) || hint.evidence.length < 1 || hint.evidence.length > 2) return [];
  if (hint.evidence.some(text => typeof text !== 'string' || !text.trim() || !question.passage.includes(text))) return [];
  return [...new Set(hint.evidence)];
}
