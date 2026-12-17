/*
 * DimensionAgent 鼠族（Ratkin Burrow）头像实时合成与鼠族命名引擎
 * 复刻 RimWorld Character Editor（角色编辑器）分层渲染与 CutoutComplex 双通道遮罩着色机制：
 *   身体 -> 服饰 -> 脸型（经典高清鼠脸 或 空白腮红脸 + FA 对称彩色宝石瞳/睫毛/眉/小虎牙）
 *        -> 纯鼠族少女发型（32款） -> 纯鼠族耳朵（仓鼠/家鼠/雪鼠/低地鼠/岩鼠/松鼠/实验鼠/田鼠） -> 可爱不遮脸发饰/帽子
 * 零外部依赖，纯原生 Canvas 毫秒级合成 + 内存缓存。
 */

const ASSETS_BASE = new URL('./ratkin-assets/', import.meta.url);
const PETS_BASE = new URL('./pet-sprites/', import.meta.url);
const LEADER_STORAGE_KEY = 'dimension.ratkin.leader.v1';

// 1. 用户 Character Editor 珍藏的三只旁聊鼠鼠小顾问
export const USER_RATKIN_PETS = Object.freeze([
  {
    key: 'chashugu',
    name: '茶树菇',
    role: '新船组顾问',
    desc: '蓝发碧蓝大眼 · 金鸢尾兰新船组',
    portraitUrl: new URL('chashugu.png', PETS_BASE).href,
    standUrl: new URL('chashugu-stand.png', PETS_BASE).href,
    sheetUrl: new URL('chashugu-sheet.png', PETS_BASE).href,
  },
  {
    key: 'xingren',
    name: '杏仁',
    role: '银发花茶顾问',
    desc: '银灰麻花辫翡翠瞳 · 金鸢尾兰礼服',
    portraitUrl: new URL('xingren.png', PETS_BASE).href,
    standUrl: new URL('xingren-stand.png', PETS_BASE).href,
    sheetUrl: new URL('xingren-sheet.png', PETS_BASE).href,
  },
  {
    key: 'jinyucao',
    name: '金鱼草',
    role: '白发星瞳顾问',
    desc: '纯白马尾冰蓝瞳小虎牙 · 金鸢尾兰风衣',
    portraitUrl: new URL('jinyucao.png', PETS_BASE).href,
    standUrl: new URL('jinyucao-stand.png', PETS_BASE).href,
    sheetUrl: new URL('jinyucao-sheet.png', PETS_BASE).href,
  },
]);

// 2. 鼠族模组女性特殊人物群主天团（全部采用纯正 RimWorld 鼠鼠小人分层合成，不含叙事者立绘与圆团子）
export const RATKIN_SPECIAL_LEADERS = Object.freeze([
  {
    id: 'helen_violet',
    name: '海伦·紫罗兰',
    title: '紫罗兰小姐 · 群主',
    subtitle: '鼠族乡村教师 · 银白双马尾',
    recipe: {
      head: 'rtu_normal',
      hair: 'rtu_twina',
      hairRgb: [236, 232, 246],
      ear: 'rk',
      earRgb: [228, 224, 242],
      outfits: ['rtu_coat'],
      outfitRgb: [244, 240, 252],
      hat: '',
    },
  },
  {
    id: 'rarein_snow',
    name: '瑞莱茵雪',
    title: '雪境旅鼠 · 群主',
    subtitle: '白色长发 · 红瞳 · 风雪斗篷',
    recipe: {
      faEye: 'normal',
      eyeRgb: [180, 48, 39],
      faBrow: 'normal',
      faMouth: 'normal',
      hair: 'rtu_longb',
      hairRgb: [255, 255, 255],
      ear: 'oa_snow',
      frontEarOffset: { inset: 3, drop: 4 },
      earRgb: [255, 246, 234],
      outfits: ['oa_apparel_a', 'oa_snowstorm_cloak'],
      hat: '',
    },
  },
  {
    id: 'chigusa',
    name: '千草·凤尾仙茶',
    title: '古堡贵妇 · 群主',
    subtitle: '维多利亚的港湾 · 玫瑰花饰',
    recipe: {
      head: 'lancy_normal',
      hair: 'rtu_rk_wavelonga',
      hairRgb: [236, 194, 146],
      ear: 'rk',
      earRgb: [228, 184, 136],
      outfits: ['vic_fengye'],
      hat: 'rtu_corsage',
    },
  },
  {
    id: 'aurelia',
    name: '奥蕾莉亚·金盏花',
    title: '王国骑士长 · 群主',
    subtitle: '仓鼠圆耳 · 金桂花冠领主',
    recipe: {
      head: 'rtu_wide',
      hair: 'rtu_ponya',
      hairRgb: [244, 206, 122],
      ear: 'ha',
      earRgb: [236, 192, 114],
      outfits: ['vic_junfu', 'rae_governor'],
      hat: 'rae_crown_a',
    },
  },
  {
    id: 'suzuran_oa',
    name: '铃兰·金鸢尾兰',
    title: '内宫执事 · 群主',
    subtitle: '金鸢尾兰宫廷 · 雪鼠花冠',
    recipe: {
      faEye: 'wide',
      eyeRgb: [132, 112, 212],
      faLid: 'cute',
      faBrow: 'normal',
      faMouth: 'normal',
      hair: 'rhe_lucca',
      hairRgb: [188, 178, 224],
      ear: 'oa_snow',
      earRgb: [188, 180, 222],
      outfits: ['oa_new_a'],
      hat: 'oa_new_hat_a',
    },
  },
  {
    id: 'hyacinth',
    name: '风信子',
    title: '游击队领袖 · 群主',
    subtitle: '鼠族地下城 · 黑发双马尾修女',
    recipe: {
      head: 'rtu_pointy',
      hair: 'rtu_twin5',
      hairRgb: [82, 78, 98],
      ear: 'oa_lowland',
      earRgb: [110, 104, 128],
      outfits: ['rtu_sister'],
      hat: 'rtu_sister_veil',
    },
  },
  {
    id: 'kira_greyclaw',
    name: '基拉·灰爪',
    title: '灰爪女侠 · 群主',
    subtitle: '鼠族传奇独行侠 · 灵动松鼠耳',
    recipe: {
      head: 'lancy_narrow',
      hair: 'rtu_rk_side_tail',
      hairRgb: [166, 172, 182],
      ear: 'sq',
      earRgb: [158, 164, 176],
      outfits: ['oa_new_c', 'rtu_apron'],
      outfitRgb: [205, 198, 214],
      hat: '',
    },
  },
  {
    id: 'honey_maid',
    name: '蜜糖·女仆长',
    title: '总管女仆长 · 群主',
    subtitle: '仓鼠圆耳 · 经典女仆装',
    recipe: {
      head: 'rtu_normal',
      hair: 'rhe_twintailr',
      hairRgb: [232, 172, 118],
      ear: 'ha',
      earRgb: [228, 166, 110],
      outfits: ['rae_maid_a'],
      hat: 'rtu_headband',
    },
  },
]);

// 3. 正宗鼠族模组（RatkinNamePlus + OA 金鸢尾兰）花草/坚果/自然芳名池
const RATKIN_GIVEN_NAMES = Object.freeze([
  '雪绒', '麦穗', '薄荷', '铃兰', '蔷薇', '山茶', '丁香', '雏菊',
  '薰衣草', '迷迭香', '洋甘菊', '茉莉', '柠檬', '鼠尾草', '木芙蓉', '凌霄',
  '海棠', '鸢尾', '矢车菊', '月见草', '风铃草', '忍冬', '白茶', '樱草',
  '松子', '栗子', '榛子', '开心果', '核桃', '可可', '香草', '肉桂',
  '莓果', '蓝莓', '覆盆子', '柑橘', '蜂蜜', '燕麦', '焦糖', '奶酪',
  '露珠', '新雨', '悠云', '微风', '霞光', '云杉', '紫菀', '满天星',
  '三叶草', '蒲公英', '向日葵', '水仙', '栀子', '芙蕖', '豆蔻', '桔梗',
  '青柠', '樱桃', '白桃', '桂花', '秋葵', '麦芽', '棉绒', '暖阳',
]);

// 温柔可爱系发色池（融合官方 Races_Rakinlike.xml 暖色系 + 少女粉/淡紫/奶油白/天蓝）
const RATKIN_HAIR_PALETTE = Object.freeze([
  [196, 148, 108], // 奶茶棕
  [236, 198, 136], // 奶油金
  [158, 114, 88],  // 栗子棕
  [242, 238, 232], // 奶霜白
  [234, 178, 188], // 樱花粉
  [184, 168, 218], // 浅紫罗兰
  [146, 172, 204], // 雾霾蓝
  [226, 152, 118], // 蜜桃橘
  [174, 178, 188], // 优雅银灰
  [116, 86, 74],   // 暖可可
  [216, 134, 146], // 玫瑰粉
  [156, 192, 168], // 浅薄荷
  [238, 214, 162], // 麦穗金
  [198, 132, 92],  // 焦糖松鼠
  [92, 98, 128],   // 夜空蓝灰
  [214, 176, 150], // 浅燕麦
]);

const RATKIN_EYE_PALETTE = Object.freeze([
  [112, 158, 224], // 蓝宝石
  [104, 182, 128], // 翡翠绿
  [174, 108, 196], // 紫罗兰
  [214, 122, 146], // 玫瑰红
  [218, 158, 86],  // 琥珀金
  [96, 178, 188],  // 碧波青
  [148, 92, 132],  // 莓果紫
  [198, 118, 92],  // 暖玛瑙
]);

const RATKIN_OUTFIT_TINTS = Object.freeze([
  [244, 238, 230],
  [232, 220, 240],
  [224, 238, 228],
  [246, 226, 224],
  [224, 232, 244],
  [244, 232, 208],
]);

function fnv1a(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makePrng(seedStr) {
  let s = fnv1a(seedStr) || 0x9e3779b9;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function getSelectedLeaderId() {
  try {
    const saved = localStorage.getItem(LEADER_STORAGE_KEY);
    if (saved && RATKIN_SPECIAL_LEADERS.some(l => l.id === saved)) return saved;
  } catch {}
  return RATKIN_SPECIAL_LEADERS[0].id;
}

export function setSelectedLeaderId(id) {
  const found = RATKIN_SPECIAL_LEADERS.find(l => l.id === id) || RATKIN_SPECIAL_LEADERS[0];
  try { localStorage.setItem(LEADER_STORAGE_KEY, found.id); } catch {}
  return found;
}

export function getSelectedLeader() {
  const id = getSelectedLeaderId();
  return RATKIN_SPECIAL_LEADERS.find(l => l.id === id) || RATKIN_SPECIAL_LEADERS[0];
}

export function cycleSelectedLeader() {
  const curId = getSelectedLeaderId();
  const idx = RATKIN_SPECIAL_LEADERS.findIndex(l => l.id === curId);
  const next = RATKIN_SPECIAL_LEADERS[(idx + 1) % RATKIN_SPECIAL_LEADERS.length];
  return setSelectedLeaderId(next.id);
}

export function inferRatkinJobTitle(item) {
  const rawName = String(item?.rosterName || item?.nickname || item?.role || '').toLowerCase();
  const mode = String(item?.agentType || item?.mode || '').toLowerCase();
  const src = String(item?.source || 'builtin').toLowerCase();
  const hasWord = re => re.test(rawName);
  if (hasWord(/(?:^|[^a-z])(front|frontend|ui|css)(?:$|[^a-z])/) || rawName.includes('前端')) return '前端工匠';
  if (hasWord(/(?:^|[^a-z])(back|backend|api|cpp|server)(?:$|[^a-z])/) || rawName.includes('后端')) return '后端工匠';
  if (hasWord(/(?:^|[^a-z])(review|reviewer|qa|test|tester|verify|verifier|audit|auditor)(?:$|[^a-z])/) || rawName.includes('验收') || rawName.includes('审查')) return '质检女仆';
  if (hasWord(/(?:^|[^a-z])(doc|docs|write|writer)(?:$|[^a-z])/) || rawName.includes('文档')) return '书吏鼠鼠';
  if (hasWord(/(?:^|[^a-z])(design|designer|art|artist)(?:$|[^a-z])/) || rawName.includes('美术') || rawName.includes('设计')) return '画师鼠鼠';
  if (mode === 'research' || mode === 'explorer' || hasWord(/(?:^|[^a-z])(explore|explorer|research|researcher)(?:$|[^a-z])/) || rawName.includes('调研') || rawName.includes('探索')) return '情报探子';
  if (src !== 'builtin') return '特派鼠使';
  if (mode === 'worker') return '工坊匠鼠';
  return item?.kind === 'swarm' ? '鼠族工匠' : '见习鼠鼠';
}

export function getRatkinDisplayProfile(item) {
  const seed = String(item?.id || item?.rosterName || item?.nickname || 'ratkin');
  const given = RATKIN_GIVEN_NAMES[fnv1a(`name:${seed}`) % RATKIN_GIVEN_NAMES.length];
  const rawNick = String(item?.nickname || item?.role || '').trim();
  const job = inferRatkinJobTitle(item);
  // If rawNick is already a meaningful Chinese name (not generic ascii slug), keep it as subtitle/job if different
  const isAsciiSlug = /^[a-z0-9_\-\s]+$/i.test(rawNick);
  const alreadyRatkin = RATKIN_GIVEN_NAMES.some(n => rawNick.includes(n));
  let displayName = '';
  if (alreadyRatkin) {
    displayName = rawNick.includes('·') ? rawNick : `${rawNick} · ${job}`;
  } else if (!rawNick || isAsciiSlug) {
    displayName = `${given} · ${job}`;
  } else {
    // Chinese role/nickname like "架构调研员" or "端到端验收" -> "麦穗 · 架构调研员"
    displayName = `${given} · ${rawNick}`;
  }
  const atHandle = item?.rosterName ? `@${item.rosterName}` : (isAsciiSlug && rawNick ? `@${rawNick}` : '');
  return {
    givenName: alreadyRatkin ? rawNick.split('·')[0].trim() : given,
    jobTitle: job,
    displayName,
    atHandle,
  };
}

// --- Asset loading & Canvas layered renderer ---

let manifestPromise = null;
const imageCache = new Map();
const renderedUrlCache = new Map();
const rerollCounterMap = new Map();

function loadManifest() {
  if (!manifestPromise) {
    const url = new URL('manifest.json', ASSETS_BASE).href;
    manifestPromise = fetch(url)
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return manifestPromise;
}

function loadAssetImage(relPath) {
  if (!relPath) return Promise.resolve(null);
  if (imageCache.has(relPath)) return imageCache.get(relPath);
  const url = new URL(relPath, ASSETS_BASE).href;
  const p = new Promise(resolve => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  imageCache.set(relPath, p);
  return p;
}

function tintImageToCanvas(img, primaryRgb, maskImg = null, secondaryRgb = [245, 192, 200], size = 160) {
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, size, size);
  const imgData = ctx.getImageData(0, 0, size, size);
  const d = imgData.data;
  const [pr, pg, pb] = primaryRgb;
  const [sr, sg, sb] = secondaryRgb;

  if (maskImg) {
    const mcv = document.createElement('canvas');
    mcv.width = size;
    mcv.height = size;
    const mctx = mcv.getContext('2d', { willReadFrequently: true });
    mctx.drawImage(maskImg, 0, 0, size, size);
    const md = mctx.getImageData(0, 0, size, size).data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      let rf = md[i] / 255;
      let gf = md[i + 1] / 255;
      const tot = rf + gf;
      let tr, tg, tb;
      if (tot > 0.01) {
        if (tot > 1) { rf /= tot; gf /= tot; }
        const nf = Math.max(0, 1 - rf - gf);
        tr = pr * rf + sr * gf + 255 * nf;
        tg = pg * rf + sg * gf + 255 * nf;
        tb = pb * rf + sb * gf + 255 * nf;
      } else {
        tr = pr; tg = pg; tb = pb;
      }
      d[i] = Math.min(255, (d[i] * tr) / 255);
      d[i + 1] = Math.min(255, (d[i + 1] * tg) / 255);
      d[i + 2] = Math.min(255, (d[i + 2] * tb) / 255);
    }
  } else {
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue;
      d[i] = Math.min(255, (d[i] * pr) / 255);
      d[i + 1] = Math.min(255, (d[i + 1] * pg) / 255);
      d[i + 2] = Math.min(255, (d[i + 2] * pb) / 255);
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return cv;
}

function buildRandomRecipe(manifest, seed) {
  const rng = makePrng(seed);
  const pick = arr => (arr && arr.length ? arr[Math.floor(rng() * arr.length)] : null);

  // Favor Hamster (ha), HouseMouse (rk), OA Snow (oa_snow), OA Lowland (oa_lowland), Squirrel (sq)
  const earWeighted = [
    ...manifest.ears,
    ...manifest.ears.filter(e => ['ha', 'rk', 'oa_snow', 'oa_lowland'].includes(e.id)),
  ];
  const ear = pick(earWeighted) || manifest.ears[0];
  const hair = pick(manifest.hairs);
  const hairRgb = pick(RATKIN_HAIR_PALETTE);
  const outfitObj = pick(manifest.outfits.filter(outfit => !outfit.leaderOnly));
  const outfitIds = outfitObj?.baseOutfit ? [outfitObj.baseOutfit, outfitObj.id] : outfitObj ? [outfitObj.id] : [];
  const useFaEyes = Boolean(manifest.blankHead && manifest.eyes.length && rng() < 0.52);

  const recipe = {
    hair: hair?.id || '',
    hairRgb,
    ear: ear?.id || 'rk',
    earRgb: hairRgb,
    outfits: outfitIds,
    outfitRgb: outfitObj?.tintable ? pick(RATKIN_OUTFIT_TINTS) : null,
    hat: rng() < 0.42 ? (pick(manifest.hats)?.id || '') : '',
  };

  if (useFaEyes) {
    const eyeObj = pick(manifest.eyes);
    recipe.faEye = eyeObj?.id || 'wide';
    recipe.eyeRgb = pick(RATKIN_EYE_PALETTE);
    recipe.faLid = pick(manifest.lids)?.id || 'cute';
    recipe.faBrow = pick(manifest.brows)?.id || 'normal';
    recipe.faMouth = rng() < 0.35 ? 'fang' : 'normal';
  } else {
    recipe.head = pick(manifest.heads)?.id || 'rtu_normal';
  }
  return recipe;
}

export function rerollRatkinSeed(seedKey) {
  const k = String(seedKey || '');
  const next = (rerollCounterMap.get(k) || 0) + 1;
  rerollCounterMap.set(k, next);
  return next;
}

export function getRerollNonce(seedKey) {
  return rerollCounterMap.get(String(seedKey || '')) || 0;
}

export async function renderRatkinAvatar(seedOrRecipe, { size = 128, variant = 'portrait', transparent = null, facing = 'south' } = {}) {
  const manifest = await loadManifest();
  if (!manifest) return '';

  const mode = variant === 'full' ? 'full' : 'portrait';
  const isTransparent = transparent !== null ? Boolean(transparent) : (mode === 'full');
  const isRecipeObj = seedOrRecipe && typeof seedOrRecipe === 'object';
  const cacheKey = isRecipeObj
    ? `recipe:${JSON.stringify(seedOrRecipe)}@${size}:${mode}:${facing}:${isTransparent ? 't' : 'p'}`
    : `seed:${String(seedOrRecipe)}#${getRerollNonce(seedOrRecipe)}@${size}:${mode}:${facing}:${isTransparent ? 't' : 'p'}`;
  if (renderedUrlCache.has(cacheKey)) return renderedUrlCache.get(cacheKey);

  const recipe = isRecipeObj
    ? seedOrRecipe
    : buildRandomRecipe(manifest, `${String(seedOrRecipe)}#${getRerollNonce(seedOrRecipe)}`);

  const findById = (arr, id) => (arr || []).find(x => x.id === id) || null;
  const fallbackOutfit = findById(manifest.outfits, 'rtu_frill');
  const selected = (recipe.outfits || []).map(id => findById(manifest.outfits, id)).filter(Boolean);
  const overlay = selected.find(outfit => outfit.layerOnly);
  const baseOutfit = (overlay ? findById(manifest.outfits, overlay.baseOutfit) :
    selected.find(outfit => !outfit.layerOnly)) || fallbackOutfit;
  const outfitObjs = [baseOutfit, overlay].filter(Boolean);
  const headObj = recipe.faEye ? null : (findById(manifest.heads, recipe.head) || manifest.heads[0]);
  const eyeObj = recipe.faEye ? (findById(manifest.eyes, recipe.faEye) || manifest.eyes[0]) : null;
  const lidObj = recipe.faEye && recipe.faLid ? findById(manifest.lids, recipe.faLid) : null;
  const browObj = recipe.faEye && recipe.faBrow ? findById(manifest.brows, recipe.faBrow) : null;
  const mouthObj = recipe.faEye && recipe.faMouth ? findById(manifest.mouths, recipe.faMouth) : null;
  const hairObj = findById(manifest.hairs, recipe.hair) || manifest.hairs[0];
  const earObj = findById(manifest.ears, recipe.ear) || manifest.ears[0];
  const hatObj = recipe.hat ? findById(manifest.hats, recipe.hat) : null;

  async function layer(file) {
    if (!file || mode === 'portrait' || facing === 'south' || manifest.directionFallback?.[facing]?.includes(file)) {
      return loadAssetImage(file);
    }
    const index = manifest.directionalLayers.indexOf(file);
    const atlas = await loadAssetImage('scene/' + facing + '.webp');
    if (!atlas || index < 0) return loadAssetImage(file);
    const key = facing + ':' + file;
    if (!imageCache.has(key)) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 128;
      tile.getContext('2d').drawImage(atlas, index % 10 * 128, Math.floor(index / 10) * 128, 128, 128, 0, 0, 128, 128);
      imageCache.set(key, tile);
    }
    return imageCache.get(key);
  }

  const [
    outfitImgs,
    headImg,
    blankImg,
    eyeImg,
    eyeMaskImg,
    eyeHiImg,
    lidImg,
    browImg,
    mouthImg,
    hairImg,
    earImg,
    earMaskImg,
    hatImg,
  ] = await Promise.all([
    Promise.all(outfitObjs.map(o => layer(o.file))),
    headObj ? layer(headObj.file) : Promise.resolve(null),
    recipe.faEye ? layer(manifest.blankHead) : Promise.resolve(null),
    eyeObj ? layer(eyeObj.file) : Promise.resolve(null),
    eyeObj?.mask ? layer(eyeObj.mask) : Promise.resolve(null),
    eyeObj?.hi ? layer(eyeObj.hi) : Promise.resolve(null),
    lidObj ? layer(lidObj.file) : Promise.resolve(null),
    browObj ? layer(browObj.file) : Promise.resolve(null),
    mouthObj ? layer(mouthObj.file) : Promise.resolve(null),
    hairObj ? layer(hairObj.file) : Promise.resolve(null),
    earObj ? layer(earObj.file) : Promise.resolve(null),
    earObj?.mask ? layer(earObj.mask) : Promise.resolve(null),
    hatObj ? layer(hatObj.file) : Promise.resolve(null),
  ]);

  // 1) Composite full-body 160x160 standing Ratkin on transparent offscreen canvas
  const FULL_S = manifest.size || 160;
  const stage = document.createElement('canvas');
  stage.width = FULL_S;
  stage.height = FULL_S;
  const sctx = stage.getContext('2d');
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';

  // Garments supply the body silhouette. A missing or open layer never reveals a bare base sprite.
  if (!outfitObjs.some((outfit, index) => !outfit.layerOnly && outfitImgs[index])) {
    const fallback = fallbackOutfit && await layer(fallbackOutfit.file);
    if (!fallback) return '';
    sctx.drawImage(fallback, 0, 0, FULL_S, FULL_S);
  }
  for (const oi of outfitImgs) {
    if (!oi) continue;
    if (recipe.outfitRgb) {
      sctx.drawImage(tintImageToCanvas(oi, recipe.outfitRgb, null, [255, 255, 255], FULL_S), 0, 0);
    } else {
      sctx.drawImage(oi, 0, 0, FULL_S, FULL_S);
    }
  }
  if (recipe.faEye && blankImg) {
    sctx.drawImage(blankImg, 0, 0, FULL_S, FULL_S);
    if (eyeImg) {
      const er = recipe.eyeRgb || [112, 158, 224];
      const el = recipe.eyeRgbLeft || er;
      sctx.drawImage(tintImageToCanvas(eyeImg, er, eyeMaskImg, el, FULL_S), 0, 0);
    }
    if (eyeHiImg) sctx.drawImage(eyeHiImg, 0, 0, FULL_S, FULL_S);
    if (lidImg) sctx.drawImage(lidImg, 0, 0, FULL_S, FULL_S);
    if (browImg) sctx.drawImage(tintImageToCanvas(browImg, recipe.hairRgb || [160, 120, 90], null, [255, 255, 255], FULL_S), 0, 0);
    if (mouthImg) sctx.drawImage(mouthImg, 0, 0, FULL_S, FULL_S);
  } else if (headImg) {
    sctx.drawImage(headImg, 0, 0, FULL_S, FULL_S);
  }
  if (hairImg) {
    sctx.drawImage(tintImageToCanvas(hairImg, recipe.hairRgb || [196, 148, 108], null, [255, 255, 255], FULL_S), 0, 0);
  }
  if (earImg) {
    const er = recipe.earRgb || recipe.hairRgb || [196, 148, 108];
    const ears = tintImageToCanvas(earImg, er, earMaskImg, [245, 192, 200], FULL_S);
    if (recipe.frontEarOffset && (mode === 'portrait' || facing === 'south')) {
      const { inset, drop } = recipe.frontEarOffset;
      const half = FULL_S / 2;
      sctx.drawImage(ears, 0, 0, half, FULL_S, inset, drop, half, FULL_S);
      sctx.drawImage(ears, half, 0, half, FULL_S, half - inset, drop, half, FULL_S);
    } else {
      sctx.drawImage(ears, 0, 0);
    }
  }
  if (hatImg) {
    sctx.drawImage(hatImg, 0, 0, FULL_S, FULL_S);
  }

  // 2) Output either full standing sprite (for Hive Yayo animations) or close-up portrait (for QQ avatars)
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (!isTransparent) {
    ctx.fillStyle = '#f5f1e8';
    ctx.fillRect(0, 0, size, size);
  }

  if (mode === 'portrait') {
    // Zoom crisply onto head + ears + shoulders (118x118 sub-rect from 160x160 full standing sprite)
    const sx = Math.round(FULL_S * 0.13);
    const sy = Math.round(FULL_S * 0.03);
    const sw = Math.round(FULL_S * 0.74);
    ctx.drawImage(stage, sx, sy, sw, sw, 0, 0, size, size);
  } else {
    ctx.drawImage(stage, 0, 0, size, size);
  }

  const dataUrl = cv.toDataURL('image/png');
  renderedUrlCache.set(cacheKey, dataUrl);
  if (renderedUrlCache.size > 240) {
    const firstKey = renderedUrlCache.keys().next().value;
    renderedUrlCache.delete(firstKey);
  }
  return dataUrl;
}

export function applyRatkinAvatarToImg(imgEl, seedOrRecipe, { size = 112, variant = 'portrait', transparent = null, facing = 'south' } = {}) {
  if (!imgEl) return;
  const reqToken = String(Date.now()) + ':' + Math.random();
  imgEl.dataset.rkReq = reqToken;
  void renderRatkinAvatar(seedOrRecipe, { size, variant, transparent, facing }).then(url => {
    if (url && imgEl.dataset.rkReq === reqToken) {
      imgEl.src = url;
      imgEl.classList.add('is-loaded');
    }
  });
}

// 4. RimWorld Yayo's Animation (Continued) 动作决策器：按实时工具与状态切换鼠鼠姿态
export function resolveRatkinMotion(item, { justDispatched = false, justCompleted = false, justPosted = false } = {}) {
  const st = String(item?.status || '').toLowerCase();
  if (['incomplete','needs_review','unconfirmed'].includes(st)) {
    return { animClass:'yayo-rest', actionLabel:st==='incomplete'?'未完成':st==='needs_review'?'待复核':'未确认', emote:'' };
  }
  if (st === 'errored' || st === 'failed') return {animClass:'yayo-panic',actionLabel:'遇到异常',emote:'!'};
  if (justDispatched) {
    return { animClass: 'yayo-cheer', actionLabel: '接单出发', emote: '★' };
  }
  if (justCompleted) {
    return { animClass: 'yayo-cheer', actionLabel: '交工汇报', emote: '✓' };
  }
  if (justPosted) {
    return { animClass: 'yayo-social', actionLabel: '群里发话', emote: '♪' };
  }
  if (st === 'killed' || st === 'shutdown' || st === 'cancelled') {
    return { animClass: 'yayo-rest', actionLabel: st === 'killed' ? '已撤离' : '已休息', emote: '' };
  }
  if (st === 'waiting') {
    return { animClass: 'yayo-sleep', facing: 'south', actionLabel: '待命打盹', emote: 'zZ' };
  }
  if (st === 'completed') {
    return { animClass: 'yayo-wiggle', actionLabel: '轻松待命', emote: '' };
  }

  // Busy (running / working / pending_init): inspect latest tool step like Yayo AnimationCore.AniStanding
  const steps = Array.isArray(item?.steps) ? item.steps : [];
  if (st === 'pending_init') return { animClass: 'yayo-walk', facing: 'east', actionLabel: '走向工位', emote: '' };
  if (st !== 'running' && st !== 'working') return { animClass: 'yayo-wiggle', actionLabel: '待命', emote: '' };
  const lastStep = steps.findLast(step => !['completed','failed','cancelled','done'].includes(step.status) && step.kind !== 'tool_end');
  const toolSig = `${lastStep?.actionCategory || ''} ${lastStep?.toolName || ''} ${lastStep?.verb || ''}`.toLowerCase();

  if (/(shell|command|exec|run_|terminal|build|test|compile|命令|运行|构建|测试)/.test(toolSig)) {
    return { station: 'assembly', facing: 'south', animClass: 'yayo-work', actionLabel: '工台调试', emote: '⚡' };
  }
  if (/(read|search|grep|glob|find|list|fetch|web|browser|inspect|读|搜索|查阅|浏览)/.test(toolSig)) {
    return { station: 'research', facing: 'south', animClass: 'yayo-research', actionLabel: '查阅资料', emote: '…' };
  }
  if (/(board|swarm|message|post|chat|ask|留言|发言|协作)/.test(toolSig)) {
    return { animClass: 'yayo-social', actionLabel: '歪头交流', emote: '♪' };
  }
  if (/(edit|write|patch|create|修改|写入|编辑)/.test(toolSig))
    return { station: 'assembly', facing: 'south', animClass: 'yayo-work', actionLabel: '加工制作', emote: '' };
  return { animClass: 'yayo-work', actionLabel: '专心干活', emote: '' };
}
