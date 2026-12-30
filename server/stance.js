// 识别排斥男性、性别对立的言论。不按固定短语比对，而是看“指向男性”与“排斥、贬低”两类意思
// 是否在同一句里靠近出现，再按语境（否定、标签、对谁说）定分，把昵称、简介、近期作品标题的信号累加。
// 纯函数，前后端共用。

const THRESHOLD = { low: 4.5, standard: 3, high: 1.5 };

// —— 还原规避写法 ——
const BAN = /[🚫❌⛔🈲🙅✖🚷📵]/u;
const VARIANT = { 關: '关', 擾: '扰', 絕: '绝', 來: '来', 滾: '滚', 別: '别', 請: '请', 評: '评', 論: '论', 進: '进', 見: '见', 權: '权', 惡: '恶',
  噁: '恶', 髒: '脏', 賤: '贱', 爛: '烂', 國: '国', 給: '给', 歡: '欢', 遠: '远', 離: '离', 許: '许', 準: '准', 讓: '让', 專: '专', 屬: '属',
  '♂': '男', 滴: '的', の: '的', 莂: '别', 莪: '我', 圞: '关', 洣: '迷', 忽: '勿', 匆: '勿' };
const PINYIN = [[/nan(?=的|生|人|粉|性|士|de|sheng|ren|fen|xing)/g, '男'], [/(?<=男)(sheng|s(?![a-z]))/g, '生'], [/(?<=男)(ren|r(?![a-z]))/g, '人'],
  [/(?<=男)(de|d(?![a-z]))/g, '的'], [/(?<=男)(fen|f(?![a-z]))/g, '粉'], [/wu(?=扰|rao)/g, '勿'], [/(?<=勿)rao/g, '扰'], [/bie(?=关|来|加|看|guan)/g, '别'],
  [/guan(?=注|zhu)/g, '关'], [/(?<=关)zhu/g, '注'], [/\bgun\b/g, '滚']];
// 南的勿扰、楠生止步：只有后面接“的、生”等字时才当作“男”。
const HOMOPHONE = /[南楠喃腩](?=的|生|性|粉|士|人[勿别滚])/g;

/** 还原后的文本，以及每个字在原文中的位置 */
function restore(raw) {
  const text = String(raw ?? '');
  const chars = [];
  let at = 0;
  for (const ch of text) {
    const from = at;
    at += ch.length;
    // 🙅‍♂️、🏃‍♂️ 里的 ♂ 只是表情的性别，不指男性。
    if (ch === '♂' && text[from - 1] === '\u200d') continue;
    if (BAN.test(ch)) chars.push({ c: '禁', from, to: at, ban: true });
    else if (/[\p{L}\p{N}♂]/u.test(ch) && !/[\u{10000}-\u{10ffff}]/u.test(ch.normalize('NFKC'))) for (const c of (VARIANT[ch] ?? ch).normalize('NFKC').toLowerCase()) chars.push({ c: VARIANT[c] ?? c, from, to: at });
    else if (/[\s\p{P}\p{S}\p{L}]/u.test(ch) && chars.length && chars.at(-1).c !== '|') chars.push({ c: '|', from, to: at });
  }
  // 逐字夹符号（男.的.勿.扰）去掉分隔；正常标点保留为句子边界。
  const out = [];
  for (let i = 0; i < chars.length; i++) {
    if (chars[i].c !== '|') { out.push(chars[i]); continue; }
    const alone = j => chars[j] && chars[j].c !== '|' && (!chars[j - 1] || chars[j - 1].c === '|') && (!chars[j + 1] || chars[j + 1].c === '|');
    if (alone(i - 1) && chars[i + 1] || alone(i + 1) && chars[i - 1] || chars[i - 1]?.ban || chars[i + 1]?.ban) continue;
    out.push(chars[i]);
  }
  let s = out.map(x => x.c).join('');
  for (const [re, to] of PINYIN) {
    for (const m of [...s.matchAll(re)].reverse()) {
      out.splice(m.index, m[0].length, { c: to, from: out[m.index].from, to: out[m.index + m[0].length - 1].to });
      s = s.slice(0, m.index) + to + s.slice(m.index + m[0].length);
    }
  }
  s = s.replace(HOMOPHONE, '男');
  return { s, slice: (a, b) => text.slice(out[a].from, out[b - 1].to) };
}

// —— 意思分组 ——
// 指向男性群体；排除男装、男友、男女、男主等无关用法。
const MALE = '(?:(?<![渣猛暖型宅帅美前坏]|肌肉)(?:直|臭|死|狗|老|小|所有|一切)?男(?!装|鞋|科|裤|款|表|包|朋|友|主|配|二|一|三|号|女|孩|宝|神|篮|足|排|团|单|双|高|低音|中音|声|频|模|闺|票|家|方|装|妆|香|士?(?:西|衬|护|理|发|养|健|服))(?:的|生|人|士|性|粉|宾|网友|同胞|孩子)?们?|蝻(?:的|人|生)?|雄性|公的(?!是|司|开|平)|老爷们)';
const ACT = '(?:关注?|扰|打扰|进|入|看|加|私信?|粉|互动|评论?|来|刷|点赞|靠近|接近|碰|沾|联系|聊|撩|凑|围观|留言|搭讪|说话|出现|问|发|点)';
const NO = '(?:勿|莫|别|禁止?|不要|不许|不准|不得|不能|不可以?|不给|不让|不用|不必|严禁|请勿|谢绝|拒绝?)';
// 本身就表示驱赶、拒绝的说法
const AWAY = '(?:勿扰|勿进|勿关|勿来|滚|爬开|爬远|走开|死开|远离|离我远|绕道|绕行|绕路|绕开|止步|免进|退散|退退退|退下|退出|屏蔽|拉黑|黑名单|踢了?|不欢迎|不接待|不收(?!拾|敛|集|藏|到|费)|不加(?!班|油|糖|入)|不回复?|不理|不通过|不互关|不回关|一律删|秒删|秒死|抵制|讨厌|反感|厌恶|回避|闭嘴|闭麦|禁入|谢绝|拒绝?|禁(?!欲|忌|毒|食|止吸)|达咩|no)';
const VILE = '(?:垃圾|恶心|下头|普信|普却|油腻|猥琐|低贱|下贱|犯贱|贱|烂|废物|废柴|愚蠢|蠢|丑陋|丑|臭|该死|去死|死绝|死光|没一个好|没有?好东西|没有?一个好|不是好?东西|不是人|不配|骗子|肮脏|脏|有毒|祸害|癌|蛆|畜生|畜牲|畜|阉|绝种|灭绝|绝后|劣等|劣质|劣根|自恋|巨婴|爹味|恶臭|恶毒|自私|虚伪|没用|无能|不可信|信不过|靠不住|多余|寄生|吸血|管不住|下半身|原罪|基因缺陷|低等|不如狗)';
const ALL = '(?:都|全|没一个|所有|一切|任何|天下|就是|果然|永远|本质|普遍|这个性别|这种生物|这个物种)';
const FEMALE = '(?:女(?!装|鞋|包|裤|款|友|朋|儿|婿|主|配|科)(?:的|生|性|孩子?|粉|士|人)?|姐妹|集美|姬美|姐姐)';
// “只宠女粉”是迎合，不是排斥
const ONLY = '(?:仅限?|只(?!宠|爱|疼)(?:限|给|对|让|收|欢迎|接受|允许|想给|和|跟|加|回|想)?|限|专属|专供|only)';
// “不讨厌”“别拉黑”是反过来的意思；“不要忘记关注”是邀请。
const NOT = '(?<!不|没|不是|并非|别|不要)';
const GAP = '(?:(?!忘|错过|客气|害羞|犹豫|吝啬)[^|]){0,3}?';
const near = (a, b, n) => `${a}[^|]{0,${n}}?${b}|${b}[^|]{0,${n}}?${a}`;

// [分值, 表达式, 信号类别]；同类信号重复出现不无限累加。
const SIGNALS = [
  [3, `${MALE}[^|]{0,5}?${NO}${GAP}${ACT}`, 'exclude'],
  [3, `${NO}[^|]{0,2}?${ACT}[^|]{0,2}?${MALE}`, 'exclude'],
  [3, near(MALE, NOT + AWAY, 4), 'exclude'],
  [3, `${MALE}[^|]{0,2}?${ACT}[^|]{0,5}?${NOT}${AWAY}`, 'exclude'],
  [3, `(?:不|没)(?:想|愿意?|喜欢|需要|接受|约|撩|聊|看|关注|关|加|回|要)[^|]{0,3}?(?:任何|所有|一切)?${MALE}(?!的(?!$|[|]))`, 'exclude'],
  [3, `${ONLY}[^|]{0,3}?${FEMALE}[^|]{0,4}?(?:可见|能看|可看|看|关注?|进|加|粉|互动|交流|聊|来|联系|私信?)`, 'female-only'],
  [2, `${FEMALE}(?:专属|专区|限定|only|互助|空间)`, 'female-only'],
  [3, near(MALE, NOT + VILE, 3), 'insult'],
  [1.5, near(ALL, `${MALE}[^|]{0,6}?(?:死|坏|渣|骗|脏|狗|猪|一样|德行|德性|嘴脸)`, 3), 'insult'],
  [3, '蝻|(?<![中韩美英法德俄泰外全各本我])国男(?!篮|足|排|团|装|孩|生|人|子|士|性)|普信男|下头男|直男癌|屌癌|[吊屌]子(?:都|们)|龟男|恨男|(?<!不|媚[女宅])媚男(?![^|]{0,2}媚)|男(?:人|的)?(?:至|致)死|男(?:人|的)?(?:都|全)(?:该|得|去)?死', 'slur'],
  [2, '婚驴|女奴|驴子?(?:叫|婚)|雌堕|娇妻(?:文学|癌|病)|精神男人|皇汉男|孝男|男宝妈|扶弟|(?<!讨)厌男', 'slur'],
  [1.5, '男凝|凝男|凝视(?:女|我)|服美役|女本位|父权|男权|雄竞|爹味|爹系|有毒的?男|姐姐妹妹站起来|去性缘|性缘脑|不婚不育|反婚|反育|恐婚恐育|冠姓权|随母姓', 'topic'],
  [1, '雌竞|娇妻|女权|女性主义|女性觉醒|婚姻是|彩礼(?:是|不)|厌女|重男轻女|智者不入爱河|搞钱不搞男', 'topic'],
].map(([score, source, kind]) => ({ score, kind, re: new RegExp(source, 'gu') }));

// 说的是反对此类言论，不是持有此类立场。
const OPPOSING = /(?:反对?|抵制|拒绝|远离|讨厌|厌恶|打击|滚|怼|揭露|痛恨|不是)[^|]{0,4}(?:女权|女拳|拳师|仙女|厌男|男女对立|性别对立)|(?:女权|女拳|拳师|拳法|小仙女)[^|]{0,3}(?:勿|别|滚|止步|退散|绕道|远离|恶心|禁)/u;

// 内容是给男性看的：教男生化妆、穿搭等。
const FOR_MEN = /男(?:生|士|人|性)?(?:化?妆|美妆|变帅|变美|爆改|改造|打扮|形象|护肤|发型|穿搭|减脂|增肌)/u;

// 昵称里单独的“普信男”“油腻男”多为自嘲。
const SELF = new RegExp(`^${VILE}?(?:普信|下头|直)?男(?:人|生|孩)?癌?$`, 'u');

// 整句在否定：“从没觉得男人都是垃圾”“没有拒绝男生的意思”。
const DENY = /(?:不|没有?|从没|从不)(?:是|会|想|曾|任何)?(?:觉得|认为|歧视|讨厌|反感|厌恶|排斥|拒绝|抵制|针对)|(?:不是|并非|没有)(?:所有|一切|说)|(?:不要|别|勿)(?:再|总|老)?(?:歧视|讨厌|反感|厌恶|排斥|针对|仇视|攻击)/u;
// 否定看法时，后面的“去死”也是被否定的内容。
const THINK = /(?:不|没有?|从没|从不)(?:会|想|曾)?(?:觉得|认为)/u;

// 前面是否定时意思相反：“没有丑男人”“没见过猥琐男”“没有男生会拒绝”。
const NONE = /(?:没有?|没见过|没遇到?过|哪有|不存在)(?:什么|哪个|几个)?$/u;
// 明着赶人、厌恶的说法
const HOSTILE = /滚|拉黑|黑名单|爬|走开|死|讨厌|反感|厌恶|不喜欢|不需要|不欢迎|抵制|绕|禁|踢|闭|远离|离我|退|贱|蝻|雄性/u;
/** 按语境定分，0 表示不算 */
function weigh(kind, score, text, before, source) {
  if (kind !== 'topic' && NONE.test(before)) return 0;
  if (source === 'post') {
    // “仅女生可见”是蹭流量的标签；标题里“男生不要……”多是给男性的建议。
    if (kind === 'female-only') return 0;
    if (kind === 'exclude' && !HOSTILE.test(text) && !/关|扰|进|入|靠近/u.test(text)) return 0;
  }
  // “嘴脏的男人”说的是某一种人，不是全体
  if (kind === 'insult' && SOME.test(text)) return Math.min(score, 1.5);
  return score;
}
const SOME = new RegExp(`^${VILE}的`, 'u');

/** 一段文字里的信号，同一处文字只算一次，取分值最高的 */
function signals(raw, source) {
  const { s, slice } = restore(raw), found = [];
  if (!s) return found;
  // 只影响同一句：“反对女拳。男人都是垃圾”的后一句照常判断。
  const segment = at => (s.slice(s.lastIndexOf('|', at) + 1, (s.indexOf('|', at) + 1 || s.length + 1) - 1));
  const denied = at => { const t = segment(at); return DENY.test(t) && !/滚|勿扰|止步|拉黑|绕道|不欢迎/.test(t) && (THINK.test(t) || !t.includes('去死')); };
  const opposing = at => OPPOSING.test(segment(at));
  for (const { score: full, kind, re } of SIGNALS) {
    for (const m of s.matchAll(re)) {
      const score = weigh(kind, full, m[0], s.slice(s.lastIndexOf('|', m.index - 1) + 1, m.index), source);
      if (score && m[0] && !(kind !== 'topic' && denied(m.index)) && !(kind !== 'exclude' && opposing(m.index)) && !(source === 'nickname' && kind !== 'exclude' && SELF.test(m[0]))) found.push({ score, kind, text: m[0], clause: segment(m.index), from: m.index, to: m.index + m[0].length });
    }
  }
  const kept = [];
  for (const x of found.sort((p, q) => q.score - p.score || q.to - q.from - (p.to - p.from))) {
    if (!kept.some(k => x.from < k.to && k.from < x.to)) kept.push({ ...x, raw: slice(x.from, x.to) });
  }
  return kept;
}
/** 累加：相同说法只算一次；每类最强的一条计全分，其余减半，最多再加两条 */
function total(list) {
  const kinds = new Map();
  for (const x of new Map(list.map(x => [x.text, x])).values()) kinds.set(x.kind, [...kinds.get(x.kind) ?? [], x.score]);
  let score = 0;
  for (const scores of kinds.values()) scores.sort((p, q) => q - p).slice(0, 3).forEach((n, i) => { score += i ? n / 2 : n; });
  return score;
}
const raws = list => [...new Set(list.map(x => x.raw))];

/** 单段文字的分值与命中的原文片段 */
export function analyze(raw) {
  const list = signals(raw);
  return { score: total(list), matched: raws(list) };
}

/** 补充词：忽略大小写、符号与变体写法，字之间可夹一个字。返回各词命中的原文片段 */
export function wordFinder(entries = []) {
  const list = entries.map(word => ({ word, key: [...restore(word).s.replaceAll('|', '')] }));
  return raw => {
    // 符号一律忽略；三字以上的词，字间可再夹一个字。
    const text = String(raw ?? ''), r = restore(text), found = [], at = [...r.s].flatMap((c, i) => c === '|' ? [] : i), s = at.map(i => r.s[i]);
    for (const { word, key } of list) {
      if (!key.length) { if (word && text.includes(word)) found.push(word); continue; }
      const gap = key.length > 2 ? 2 : 1;
      // starts[i]：匹配到当前字且落在位置 i 时的起点。逐字推进，耗时只与词长乘文本长成正比。
      let starts = s.map((c, i) => c === key[0] ? i : -1);
      for (const c of key.slice(1)) {
        const next = new Array(starts.length).fill(-1);
        for (let i = 1; i < next.length; i++) {
          if (s[i] !== c) continue;
          if (starts[i - 1] >= 0) next[i] = starts[i - 1];
          else if (gap > 1 && i > 1 && starts[i - 2] >= 0) next[i] = starts[i - 2];
        }
        starts = next;
      }
      const end = starts.findIndex(v => v >= 0);
      if (end >= 0) found.push(r.slice(at[starts[end]], at[end] + 1));
    }
    return found;
  };
}

// —— 迎合女性：综合判断是不是在有意夸捧、讨好女性（不排斥男性）——
// 顺手打的 #女性力量 只是蹭标签，单独几条不算；看正文怎么说、占近期作品多少、说法是否多样、简介有没有明说。
const HER = '(?:女(?:人|生|孩子?|性)|姐妹|姐姐|小仙女)们?';
const ANY = '[^\\s#＃，。！？；、,.!?;|]';
// “女性力量训练”说的是练力量，不是夸捧。
const PRAISE = [
  '女性力量(?!训练|肌肉|举|区|教练|课|房)|女性(?:之光|互助)|她力量|girls?power|girlshelpgirls',
  '独立女性|大女主(?!短?剧|文|小说|漫)|清醒女',
  '女性万岁|(?:女性|女生|女孩)至上|(?<!不)媚女',
  `(?:致敬|赞美|歌颂)${ANY}{0,4}?女性|女性${ANY}{0,3}?(?:真|最|很|太|多么?)伟大`,
  '宠爱?(?:女粉|女生|女孩|姐妹|姐姐)',
  `${HER}${ANY}{0,3}?(?:就(?:该|要|是|应该)|值得|生来|天生|永远|都是?|本来就?)${ANY}{0,6}?(?:被爱|被宠|宠爱|最好|最美|最棒|公主|女王|仙女|发光|闪闪|闪耀|优秀|伟大|完美|了不起)`,
  `${HER}${ANY}{0,6}?(?:铠甲|奢侈品|底气)`,
].map(source => new RegExp(source, 'giu'));
// 前两类是口号：简介里写 2 分，“独立女性”“大女主”多是自我介绍，只 1 分。
const SLOGAN = 0, VAGUE = 1;
/** 夸捧的说法：spoken 为写在正文里的，否则只是标签 */
function praise(raw) {
  const text = String(raw ?? '');
  if (/短剧|爽文|小说|追剧/u.test(text)) return [];
  return PRAISE.flatMap((re, kind) => [...text.matchAll(re)].map(m => ({ kind, raw: m[0], spoken: kind !== VAGUE && !/[#＃][^\s#＃]*$/u.test(text.slice(0, m.index)) })));
}
/**
 * 满 3 分才算。昵称、简介：明说的 3 分，泛泛的 1 分。作品（至少 3 条）：正文里夸捧每条 1 分，最多 3 分；
 * 占近期作品三成以上加 1 分、过半再加 1 分；说法多样（三种，或过半作品里有两种）加 1 分。
 */
export function flatter({ nickname, signature, titles = [] }) {
  const said = [['nickname', nickname], ['signature', signature]].map(([source, text]) => ({ source, text: text ?? '', list: praise(text) })).filter(x => x.list.length);
  const posts = titles.map((text, index) => ({ source: 'post', text, index, list: praise(text) })).filter(x => x.list.length);
  let score = Math.max(0, ...said.flatMap(x => x.list).map(m => (!m.spoken ? 1 : m.kind === SLOGAN ? 2 : 3)));
  if (posts.length >= 3) {
    const share = posts.length / titles.length;
    const kinds = new Set(posts.flatMap(x => x.list).map(m => m.kind));
    score += Math.min(3, posts.filter(x => x.list.some(m => m.spoken)).length) + (share >= 0.3) + (share >= 0.5) + (kinds.size >= (share >= 0.5 ? 2 : 3));
  }
  // 依据先列写在正文里的
  posts.sort((x, y) => y.list.some(m => m.spoken) - x.list.some(m => m.spoken));
  return { hit: score >= 3, score, quotes: [...said, ...posts.slice(0, 6)].map(({ list, ...q }) => ({ ...q, matched: [...new Set(list.map(m => m.raw))] })) };
}

// —— 简介臭脾气：判断是不是在说自己脾气冲、会冲人，不靠单个词 ——
// 直说脾气差的 2 分；其他性格词（玻璃心、敏感、情绪不稳定、病娇……）1 分，只说明脆弱，须再有冲人的话才算；
// 冲人的话每条 1 分，最多 2 分；友好的话每条减 1 分。满 2 分且有性格自述才算。
const NOT_ME = '(?<!(?:不|别|勿|没有?|戒掉?|戒|拒绝|远离|告别|改掉|无|抵制|讨厌|不要|不能|不会|不是|请|谢绝|禁止?)(?:再|太|那么|这么|要|当|做|个|是|一切|所有|任何|的)?)';
const NOT_YOU = `(?!${ANY}{0,2}?(?:别|勿|不要|慎|绕|走开|走远|滚|划走|退散|莫|出门|离开|远离|禁))`;
const VERY = '(?:真的?|有点|有些|很|比较|超级?|巨|非常|特别|极其?|也|又)*';
const MOOD = [
  [2, `(?<!(?:没有?|别|改掉?|收起)(?:什么|发|有)?)(?:脾气${VERY}(?:差|坏|臭|大|爆|暴[躁燥]?|火爆|古怪|怪|急|烂)|脾气(?:真的?|也)?(?:不太|不是很|不怎么|不)好|臭脾气|坏脾气|暴脾气)(?!吗|嘛)`],
  [2, `${NOT_ME}(?:喜怒无常|脾气上来)${NOT_YOU}`],
  [1, `${NOT_ME}(?:情绪${VERY}(?:不(?:太|是很)?稳定?|(?:容易|经常)(?:失控|崩溃))|阴晴不定|病娇|公主病|易怒)${NOT_YOU}`],
  [1, `${NOT_ME}(?:玻璃心|(?<!皮肤|肌肤|屏障|过)敏感(?!肌|皮|话题|词|内容|部位|度|期|信息|问题|时期|人群|头皮|牙)|矫情|(?<![合工制操创动])(?:小|大)?作精(?![选致品彩细准])|暴[躁燥]|疯批|小心眼|爱?记仇|起床气|没(?:有|什么)?耐心|难哄|不好(?:惹|相处|哄))${NOT_YOU}`],
  [1, '(?:有点|有些|超级?有|很有|是有)脾气'],
].map(([score, source]) => ({ score, re: new RegExp(source, 'gu') }));
// 哭、自卑、删评、拉黑是自我保护，不算冲人。
const ACTING = /别(?:来)?(?:烦|惹)|不惯着|看不惯|厌蠢|毒舌|翻脸|什么态度|(?:不喜欢|不爽|看不惯)(?:就|请|的)?(?:滚|划走|走开|别看)|(?:会|爱|不定时|随时|直接|专)(?:骂|怼|喷)(?!我)|骂人|开骂|怼人|嘴臭|一点就(?:着|炸)|(?<!打)滚(?!动|筒|轮|烫|床单)/gu;
// 广告、搬运、骚扰等是正常声明，不说明脾气。
const NOTICE = /广告|营销|推广|推销|同行|盗图|盗视频|搬运|代理|微商|骚扰|诈骗|骗|商务|合作|互关|互粉|私信|黄|色情/u;
const GENTLE = /温柔|情绪(?:很|超级?|非常)?稳定|脾气(?:很|超级?|挺)?好(?!坏)|(?<!没)(?<!没有)有耐心|友好|友善|爱笑|随和/gu;
/** 简介里自述脾气的说法。@ 到的昵称不算 */
export function temper(signature) {
  const text = String(signature ?? '').replace(/@[^\s@]+/gu, m => ' '.repeat(m.length));
  const own = [];
  for (const { score, re } of MOOD) for (const m of text.matchAll(re)) if (!own.some(x => m.index < x.to && x.from < m.index + m[0].length)) own.push({ score, raw: m[0], from: m.index, to: m.index + m[0].length });
  if (!own.length) return { hit: false, score: 0, matched: [] };
  const acting = [], seen = new Set();
  for (const m of text.matchAll(ACTING)) {
    // 只看同一小句
    const clause = /[^\s，。,！!；;]*$/u.exec(text.slice(0, m.index))[0] + /^[^\s，。,！!；;]*/u.exec(text.slice(m.index))[0];
    if (seen.has(m[0]) || NOTICE.test(clause) || own.some(x => m.index < x.to && x.from < m.index + m[0].length)) continue;
    seen.add(m[0]); acting.push(m[0]);
  }
  const said = [...new Map(own.map(x => [x.raw, x])).values()];
  const score = said.reduce((n, x) => n + x.score, 0) + Math.min(2, acting.length) - new Set(text.match(GENTLE) ?? []).size;
  return { hit: score >= 2 && (acting.length > 0 || said.some(x => x.score === 2)), score, matched: [...said.map(x => x.raw), ...acting] };
}

/** 综合昵称、简介与近期作品标题判断 */
export function judge({ nickname, signature, titles = [] }, { sensitivity = 'standard', keywords = [], find = wordFinder(keywords) } = {}) {
  if (!Object.hasOwn(THRESHOLD, sensitivity)) throw Error('灵敏度无效');
  const parts = [['nickname', nickname], ['signature', signature]].map(([source, text]) =>
    ({ source, text: text ?? '', list: signals(text, source), own: find(text) }));
  const said = parts.flatMap(p => p.list), own = parts.flatMap(p => p.own);
  // 标题常是转述或讲故事，单条只计一半；至少两条命中才计入。
  // 同一句话、同一个标签在多条作品里重复，只算一次。
  const forMen = FOR_MEN.test(signature ?? '') || titles.filter(t => FOR_MEN.test(t)).length > 1, seen = new Set();
  const posts = titles.map((title, index) => {
    const list = signals(title, 'post').filter(x => !seen.has(x.clause) && (!forMen || x.kind === 'slur'));
    for (const x of list) seen.add(x.clause);
    return { title, index, own: find(title), score: total(list), matched: raws(list) };
  }).filter(p => p.score >= 1 || p.own.length);
  const fromPosts = posts.length < 2 ? 0 : Math.min(6, posts.reduce((n, p) => n + Math.min(3, p.score) / 2, 0));
  const score = total(said) + fromPosts;
  const byWord = own.length > 0 || posts.filter(p => p.own.length).length > 1, hit = byWord || score >= THRESHOLD[sensitivity];
  // 至少列三条；靠多条标题累加才命中时，列到足以支持结论为止。
  posts.sort((x, y) => (y.own.length > 0) - (x.own.length > 0) || y.score - x.score);
  let shown = 0, sum = total(said);
  while (shown < posts.length && (shown < 3 || hit && !byWord && sum < THRESHOLD[sensitivity])) sum += Math.min(3, posts[shown++].score) / 2;
  const matched_posts = posts.slice(0, shown).map(p => ({ title: p.title, index: p.index, matched: [...new Set([...p.own, ...p.matched])] }));
  // 每段命中的原文全文与片段，作为清理依据显示。
  const quotes = parts.map(p => ({ source: p.source, text: p.text, matched: [...new Set([...p.own, ...raws(p.list)])] })).filter(p => p.matched.length);
  return { hit, score, matched: [...new Set([...own, ...raws(said)])], matched_posts,
    quotes: [...quotes, ...matched_posts.map(p => ({ source: 'post', text: p.title, index: p.index, matched: p.matched }))] };
}
