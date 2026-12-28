/* 北美知識大亨 — local, individual classroom vehicle trial.
 * No DOM, network, shared room, or changes to the flash-mode points ledger.
 * All transition functions return a new state; callers save completed turns.
 */
(function (root) {
  'use strict';

  const DEFAULT_RULES = Object.freeze({ reward: 10, snowmobilePrice: 30, jeepPrice: 60 });
  const BOARD_SIZE = 32;
  const VEHICLES = Object.freeze([
    Object.freeze({ id: 'scooter', name: '滑板車', maxDice: 1 }),
    Object.freeze({ id: 'snowmobile', name: '雪地摩托車', maxDice: 2 }),
    Object.freeze({ id: 'jeep', name: '吉普車', maxDice: 3 })
  ]);
  const STORAGE_KEYS = Object.freeze({
    rules: 'NA_Knowledge_2026_classroom_rules_v1',
    progress: 'NA_Knowledge_2026_classroom_progress_v1'
  });
  const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const isWhole = value => Number.isSafeInteger(value) && value >= 0;
  const now = () => new Date().toISOString();
  const vehicleFor = id => VEHICLES.find(vehicle => vehicle.id === id);
  const defaultRules = () => ({ ...DEFAULT_RULES });

  function validStudentId(id) {
    if (typeof id !== 'string' || !/^[1-9]\d{4}$/.test(id)) return false;
    const grade = Number(id[0]);
    const classNumber = Number(id.slice(1, 3));
    const seat = Number(id.slice(3, 5));
    return classNumber >= 1 && classNumber <= (grade <= 6 ? 3 : 10)
      && seat >= 1 && seat <= (grade < 6 ? 30 : grade === 6 ? 33 : 40);
  }

  function validQuestionId(id) {
    return typeof id === 'string' && id.length > 0 && id.length <= 128 && id.trim() === id;
  }

  function validateRules(rules) {
    const errors = [];
    if (!isRecord(rules)) return { ok: false, rules: null, reason: 'invalid_rules', errors: ['rules_not_object'] };
    if (!Number.isInteger(rules.reward) || rules.reward < 1 || rules.reward > 1000) errors.push('reward_out_of_range');
    if (!Number.isInteger(rules.snowmobilePrice) || rules.snowmobilePrice < 1 || rules.snowmobilePrice > 100000) errors.push('snowmobile_price_out_of_range');
    if (!Number.isInteger(rules.jeepPrice) || rules.jeepPrice < 1 || rules.jeepPrice > 100000) errors.push('jeep_price_out_of_range');
    if (Number.isFinite(rules.reward) && Number.isFinite(rules.snowmobilePrice) && rules.snowmobilePrice < rules.reward) errors.push('snowmobile_price_below_reward');
    if (Number.isFinite(rules.snowmobilePrice) && Number.isFinite(rules.jeepPrice) && rules.jeepPrice < rules.snowmobilePrice) errors.push('jeep_price_below_snowmobile');
    if (errors.length) return { ok: false, rules: null, reason: 'invalid_rules', errors };
    return { ok: true, rules: { reward: rules.reward, snowmobilePrice: rules.snowmobilePrice, jeepPrice: rules.jeepPrice }, reason: 'valid' };
  }

  function getStorage(storage) {
    try {
      const value = storage === undefined ? root.localStorage : storage;
      if (!value || typeof value.getItem !== 'function' || typeof value.setItem !== 'function') {
        return { ok: false, storage: null, reason: 'storage_unavailable' };
      }
      return { ok: true, storage: value };
    } catch (_) {
      return { ok: false, storage: null, reason: 'storage_unavailable' };
    }
  }

  function readRules(storage) {
    const access = getStorage(storage);
    if (!access.ok) return { ok: false, rules: defaultRules(), reason: access.reason, fallback: true };
    let raw;
    try { raw = access.storage.getItem(STORAGE_KEYS.rules); }
    catch (_) { return { ok: false, rules: defaultRules(), reason: 'storage_read_failed', fallback: true }; }
    if (raw === null) return { ok: true, rules: defaultRules(), reason: 'defaults', fallback: false };
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (_) { return { ok: false, rules: defaultRules(), reason: 'invalid_rules_data', fallback: true }; }
    const checked = validateRules(parsed);
    if (!checked.ok) return { ok: false, rules: defaultRules(), reason: 'invalid_rules_data', fallback: true, errors: checked.errors };
    return { ok: true, rules: checked.rules, reason: 'loaded', fallback: false };
  }

  function saveRules(rules, storage) {
    const checked = validateRules(rules);
    if (!checked.ok) return checked;
    const access = getStorage(storage);
    if (!access.ok) return { ok: false, rules: checked.rules, reason: access.reason };
    try { access.storage.setItem(STORAGE_KEYS.rules, JSON.stringify(checked.rules)); }
    catch (_) { return { ok: false, rules: checked.rules, reason: 'storage_write_failed' }; }
    return { ok: true, rules: checked.rules, reason: 'saved' };
  }

  function createProgress(studentId, characterIndex) {
    if (!validStudentId(studentId)) throw new RangeError('invalid_student_id');
    if (!Number.isInteger(characterIndex) || characterIndex < 0 || characterIndex > 5) throw new RangeError('invalid_character');
    return {
      version: 1, studentId, character: characterIndex, vehicle: 'scooter',
      ownedVehicles: ['scooter'], coins: 0, totalEarned: 0, correct: 0,
      round: 0, pos: 0, lapProgress: 0, diceCount: 1, rewarded: [], seen: [], properties: [], vehicleInvestment: 0, updatedAt: now()
    };
  }

  function validateProgress(state) {
    if (!isRecord(state)) return { ok: false, state: null, reason: 'invalid_state', errors: ['state_not_object'] };
    const errors = [];
    if (state.version !== 1) errors.push('unsupported_version');
    if (!validStudentId(state.studentId)) errors.push('invalid_student_id');
    if (!Number.isInteger(state.character) || state.character < 0 || state.character > 5) errors.push('invalid_character');
    const vehicle = vehicleFor(state.vehicle);
    if (!vehicle) errors.push('unknown_vehicle');
    for (const key of ['coins', 'totalEarned', 'correct', 'round']) if (!isWhole(state[key])) errors.push('invalid_' + key);
    if (isWhole(state.coins) && isWhole(state.totalEarned) && state.coins > state.totalEarned) errors.push('coins_exceed_total_earned');
    if (!Number.isInteger(state.pos) || state.pos < 0 || state.pos >= BOARD_SIZE) errors.push('invalid_position');
    const lapProgress = state.lapProgress === undefined ? 0 : state.lapProgress;
    const lapRemainder = state.lapRemainder ?? (lapProgress < 0 ? lapProgress : state.pos);
    if (!Number.isSafeInteger(lapRemainder) || lapRemainder >= BOARD_SIZE) errors.push('invalid_lap_remainder');
    if (!Number.isSafeInteger(lapProgress) || lapProgress > BOARD_SIZE) errors.push('invalid_lap_progress');
    if (!Number.isInteger(state.diceCount) || state.diceCount < 1 || !vehicle || state.diceCount > vehicle.maxDice) errors.push('invalid_dice_count');
    const owned = state.ownedVehicles;
    if (!Array.isArray(owned) || !owned.length || owned.some(id => !vehicleFor(id)) || new Set(owned).size !== owned.length) {
      errors.push('invalid_owned_vehicles');
    } else {
      if (!owned.includes('scooter')) errors.push('scooter_missing');
      if (owned.includes('jeep') && !owned.includes('snowmobile')) errors.push('upgrade_order_invalid');
      if (!owned.includes(state.vehicle)) errors.push('equipped_vehicle_not_owned');
    }
    for (const key of ['rewarded', 'seen']) {
      if (!Array.isArray(state[key]) || state[key].some(id => !validQuestionId(id)) || new Set(state[key]).size !== state[key].length) errors.push('invalid_' + key);
    }
    const properties = state.properties === undefined ? [] : state.properties;
    if (!Array.isArray(properties) || properties.some(item => !isRecord(item) || !isPropertyTile(item.tileIndex) || !Number.isInteger(item.level) || item.level < 0 || item.level > 2 || !isWhole(item.invested)) || new Set(properties.map(item => item?.tileIndex)).size !== properties.length) errors.push('invalid_properties');
    if (state.vehicleInvestment !== undefined && state.vehicleInvestment !== null && !isWhole(state.vehicleInvestment)) errors.push('invalid_vehicle_investment');
    if (typeof state.updatedAt !== 'string' || state.updatedAt.length > 64 || !Number.isFinite(Date.parse(state.updatedAt))) errors.push('invalid_updated_at');
    if (errors.length) return { ok: false, state: null, reason: 'invalid_state', errors };
    return {
      ok: true, reason: 'valid', state: {
        version: 1, studentId: state.studentId, character: state.character, vehicle: state.vehicle,
        ownedVehicles: VEHICLES.filter(item => owned.includes(item.id)).map(item => item.id),
        coins: state.coins, totalEarned: state.totalEarned, correct: state.correct,
        round: state.round, pos: state.pos, lapProgress, lapRemainder, diceCount: state.diceCount,
        rewarded: state.rewarded.slice(), seen: state.seen.slice(),
        properties: properties.map(item => ({ tileIndex: item.tileIndex, level: item.level, invested: item.invested })),
        vehicleInvestment: state.vehicleInvestment ?? null, updatedAt: state.updatedAt
      }
    };
  }

  function readProgressMap(storage) {
    let raw;
    try { raw = storage.getItem(STORAGE_KEYS.progress); }
    catch (_) { return { ok: false, map: null, reason: 'storage_read_failed' }; }
    if (raw === null) return { ok: true, map: Object.create(null), reason: 'empty' };
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (_) { return { ok: false, map: null, reason: 'invalid_progress_data' }; }
    if (!isRecord(parsed)) return { ok: false, map: null, reason: 'invalid_progress_data' };
    const map = Object.create(null);
    for (const [id, entry] of Object.entries(parsed)) {
      const checked = validateProgress(entry);
      if (!validStudentId(id) || !checked.ok || checked.state.studentId !== id) {
        return { ok: false, map: null, reason: 'invalid_progress_data' };
      }
      map[id] = checked.state;
    }
    return { ok: true, map, reason: 'loaded' };
  }

  function readProgress(studentId, storage) {
    if (!validStudentId(studentId)) return { ok: false, state: null, reason: 'invalid_student_id' };
    const access = getStorage(storage);
    if (!access.ok) return { ok: false, state: null, reason: access.reason };
    const loaded = readProgressMap(access.storage);
    if (!loaded.ok) return { ok: false, state: null, reason: loaded.reason };
    if (!hasOwn(loaded.map, studentId)) return { ok: true, state: null, reason: 'not_found' };
    return { ok: true, state: loaded.map[studentId], reason: 'loaded' };
  }

  function writeProgress(state, storage) {
    const checked = validateProgress(state);
    if (!checked.ok) return checked;
    const next = { ...checked.state, updatedAt: now() };
    const access = getStorage(storage);
    if (!access.ok) return { ok: false, state: next, reason: access.reason };
    const loaded = readProgressMap(access.storage);
    // Do not replace a damaged map with an empty one: other students' records may be in it.
    if (!loaded.ok) return { ok: false, state: next, reason: loaded.reason };
    loaded.map[next.studentId] = next;
    try { access.storage.setItem(STORAGE_KEYS.progress, JSON.stringify(loaded.map)); }
    catch (_) { return { ok: false, state: next, reason: 'storage_write_failed' }; }
    return { ok: true, state: next, reason: 'saved' };
  }

  function award(state, questionId, correct, rules) {
    const checked = validateProgress(state);
    if (!checked.ok) return { ...checked, amount: 0 };
    const current = checked.state;
    if (!validQuestionId(questionId)) return { ok: false, state: current, amount: 0, reason: 'invalid_question_id' };
    if (typeof correct !== 'boolean') return { ok: false, state: current, amount: 0, reason: 'invalid_answer' };
    const config = validateRules(rules);
    if (!config.ok) return { ok: false, state: current, amount: 0, reason: config.reason, errors: config.errors };
    if (!correct) return { ok: true, state: current, amount: 0, reason: 'incorrect' };
    if (current.rewarded.includes(questionId)) return { ok: false, state: current, amount: 0, reason: 'duplicate_question' };
    const amount = config.rules.reward;
    if (!Number.isSafeInteger(current.coins + amount) || !Number.isSafeInteger(current.totalEarned + amount) || !Number.isSafeInteger(current.correct + 1)) {
      return { ok: false, state: current, amount: 0, reason: 'balance_overflow' };
    }
    return {
      ok: true, amount, reason: 'awarded', state: {
        ...current, coins: current.coins + amount, totalEarned: current.totalEarned + amount,
        correct: current.correct + 1, rewarded: [...current.rewarded, questionId], updatedAt: now()
      }
    };
  }

  function purchase(state, targetId, rules) {
    const checked = validateProgress(state);
    if (!checked.ok) return { ...checked, cost: 0 };
    const current = checked.state;
    const target = vehicleFor(targetId);
    if (!target) return { ok: false, state: current, cost: 0, reason: 'unknown_vehicle' };
    const config = validateRules(rules);
    if (!config.ok) return { ok: false, state: current, cost: 0, reason: config.reason, errors: config.errors };
    if (current.ownedVehicles.includes(targetId)) return { ok: false, state: current, cost: 0, reason: 'already_owned' };
    const index = VEHICLES.findIndex(vehicle => vehicle.id === targetId);
    if (index < 1 || !current.ownedVehicles.includes(VEHICLES[index - 1].id)) return { ok: false, state: current, cost: 0, reason: 'locked' };
    const cost = targetId === 'snowmobile' ? config.rules.snowmobilePrice : config.rules.jeepPrice;
    if (current.vehicleInvestment !== null && !Number.isSafeInteger(current.vehicleInvestment + cost)) return { ok: false, state: current, cost: 0, reason: 'balance_overflow' };
    if (current.coins < cost) return { ok: false, state: current, cost: 0, required: cost, reason: 'insufficient_coins' };
    return {
      ok: true, cost, reason: 'purchased', state: {
        ...current, coins: current.coins - cost, vehicle: targetId,
        vehicleInvestment: current.vehicleInvestment === null ? null : current.vehicleInvestment + cost,
        ownedVehicles: VEHICLES.filter(vehicle => vehicle.id === targetId || current.ownedVehicles.includes(vehicle.id)).map(vehicle => vehicle.id),
        diceCount: Math.min(current.diceCount, target.maxDice), updatedAt: now()
      }
    };
  }

  function recordTravel(state, steps, position) {
    // Once a complete forward lap is reached, later reverse legs keep it unlocked.
    const lapProgress = state.lapProgress === BOARD_SIZE ? BOARD_SIZE : Math.min(BOARD_SIZE, state.lapProgress + steps);
    // Keep this signed counter separate from the permanent land unlock.
    const distance = (state.lapRemainder ?? (state.lapProgress < 0 ? state.lapProgress : state.pos)) + steps;
    const laps = Math.max(0, Math.floor(distance / BOARD_SIZE));
    const bonus = 20 * laps;
    const coins = state.coins + bonus, totalEarned = state.totalEarned + bonus;
    if (!Number.isSafeInteger(coins) || !Number.isSafeInteger(totalEarned)) throw new RangeError('balance_limit');
    return { ...state, pos: position, lapProgress, lapRemainder: distance - laps * BOARD_SIZE, coins, totalEarned };
  }

  const isPropertyTile = index => Number.isInteger(index) && index >= 1 && index < BOARD_SIZE && ![5, 13, 21, 29].includes(index);
  function propertyOffer(state, tileIndex, rules) {
    const checked = validateProgress(state), config = validateRules(rules);
    if (!checked.ok || !config.ok || !isPropertyTile(tileIndex)) return null;
    const property = checked.state.properties.find(item => item.tileIndex === tileIndex);
    if (!property && checked.state.lapProgress < BOARD_SIZE) return { tileIndex, action: null, reason: 'first_lap_required' };
    const action = !property ? 'buy' : property.level === 0 ? 'build' : property.level === 1 ? 'upgrade' : null;
    const cost = action ? config.rules.reward * (action === 'upgrade' ? 3 : 2) : 0;
    return { tileIndex, level: property?.level ?? null, action, cost, canAfford: checked.state.coins >= cost,
      toll: Math.max(1, Math.floor(config.rules.reward * [0.4, 0.8, 1.2][property?.level || 0])) };
  }
  function tradeProperty(state, tileIndex, action, rules) {
    const checked = validateProgress(state);
    if (!checked.ok) return { ...checked, cost: 0 };
    const current = checked.state;
    if (current.pos !== tileIndex) return { ok: false, state: current, cost: 0, reason: 'not_current_tile' };
    const offer = propertyOffer(current, tileIndex, rules);
    if (!offer) return { ok: false, state: current, cost: 0, reason: 'invalid_property' };
    if (action === 'skip') return { ok: true, state: current, cost: 0, reason: 'skipped' };
    if (offer.reason === 'first_lap_required') return { ok: false, state: current, cost: 0, reason: offer.reason };
    if (!offer.action || offer.action !== action) return { ok: false, state: current, cost: 0, reason: 'invalid_property_action' };
    if (!offer.canAfford) return { ok: false, state: current, cost: 0, required: offer.cost, reason: 'insufficient_coins' };
    const properties = current.properties.map(item => ({ ...item }));
    const existing = properties.find(item => item.tileIndex === tileIndex);
    if (!Number.isSafeInteger(properties.reduce((sum,item) => sum + item.invested, 0) + offer.cost)) return { ok: false, state: current, cost: 0, reason: 'balance_overflow' };
    if (existing) { existing.level++; existing.invested += offer.cost; }
    else properties.push({ tileIndex, level: 0, invested: offer.cost });
    return { ok: true, reason: 'property_' + action, cost: offer.cost,
      type: { buy: 'landPurchase', build: 'houseBuild', upgrade: 'houseUpgrade' }[action],
      state: { ...current, coins: current.coins - offer.cost, properties, updatedAt: now() } };
  }
  function assetSummary(state) {
    const checked = validateProgress(state);
    if (!checked.ok) return null;
    const current = checked.state;
    const propertyValue = current.properties.reduce((sum, item) => sum + item.invested, 0);
    const vehicleValue = current.vehicleInvestment;
    return { coins: current.coins, propertyValue, vehicleValue,
      totalAssets: vehicleValue === null ? null : current.coins + propertyValue + vehicleValue,
      landCount: current.properties.length, houseCount: current.properties.filter(item => item.level > 0).length };
  }

  function equip(state, targetId) {
    const checked = validateProgress(state);
    if (!checked.ok) return checked;
    const current = checked.state;
    const target = vehicleFor(targetId);
    if (!target) return { ok: false, state: current, reason: 'unknown_vehicle' };
    if (!current.ownedVehicles.includes(targetId)) return { ok: false, state: current, reason: 'not_owned' };
    if (current.vehicle === targetId) return { ok: true, state: current, reason: 'already_equipped' };
    return {
      ok: true, reason: 'equipped', state: {
        ...current, vehicle: targetId, diceCount: Math.min(current.diceCount, target.maxDice), updatedAt: now()
      }
    };
  }

  function setDiceCount(state, count) {
    const checked = validateProgress(state);
    if (!checked.ok) return checked;
    const current = checked.state;
    if (!Number.isInteger(count) || count < 1 || count > vehicleFor(current.vehicle).maxDice) return { ok: false, state: current, reason: 'invalid_dice_count' };
    return { ok: true, reason: count === current.diceCount ? 'already_selected' : 'dice_count_set', state: { ...current, diceCount: count, updatedAt: count === current.diceCount ? current.updatedAt : now() } };
  }

  function rollDice(vehicleId, count, rng = Math.random) {
    const vehicle = vehicleFor(vehicleId);
    if (!vehicle) throw new RangeError('unknown_vehicle');
    if (!Number.isInteger(count) || count < 1 || count > vehicle.maxDice) throw new RangeError('invalid_dice_count');
    if (typeof rng !== 'function') throw new TypeError('invalid_rng');
    const faces = [];
    for (let index = 0; index < count; index++) {
      const value = rng();
      if (!Number.isFinite(value) || value < 0 || value >= 1) throw new RangeError('invalid_rng_value');
      faces.push(1 + Math.floor(value * 6));
    }
    return { faces, total: faces.reduce((sum, face) => sum + face, 0) };
  }

  root.NAClassroom = Object.freeze({
    DEFAULT_RULES, VEHICLES, STORAGE_KEYS, validateRules, readRules, saveRules,
    createProgress, readProgress, writeProgress, award, purchase, equip, setDiceCount, rollDice,
    recordTravel, propertyOffer, tradeProperty, assetSummary
  });
})(typeof globalThis !== 'undefined' ? globalThis : window);
