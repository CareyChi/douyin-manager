import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, flatter, judge, wordFinder } from './stance.js';

const hit = (signature, o) => judge({ signature }, o).hit;

// 说法各不相同，多数不含任何固定短语。
const HOSTILE = [
  '男的别关注', '男生勿扰', '拒绝男粉', '男的勿扰谢谢', '本账号不欢迎男性', '男人请绕道', '男士止步', '看到男的就拉黑', '男粉一律不回关', '男的勿关(已婚中年男关注秒死)', '已婚，男的滚',
  '男的关注我直接踢', '不要男的来评论', '男生就不用私信了', '不加男的',
  '男士私信不回，感谢理解', '已婚 男士勿扰', '有对象，男生不要私信我了', '自由教练（只带女生）男生勿扰', '只回复女孩子和裙子相关', '请所有男性离我远点', '男人不要点进来', '谢绝一切男的', '男网友闭麦',
  '🚫男', '男❌', '❌男粉❌', '男 的 勿 扰', '男.生.别.来', '男的🚫关注', '南的勿扰', '楠生止步', 'nan的别关注', '男d勿扰', '男sheng勿扰', '男的勿rao',
  '蝻的滚', '拒絕男粉', '男生不要關注', '♂勿扰', '男的看见我请绕行', '只给女生看', '仅限女生关注', '只和姐妹互动，男的滚',
  '男人都是垃圾', '天下男人没一个好东西', '男的真恶心', '普信男退散', '下头男别来沾边', '男人不配', '男的都去死吧', '臭男人滚远点', '国男真的很普信',
  '不婚不育 女本位 警惕父权', '讨厌男生', '不想看到任何男的',
];
const NORMAL = [
  '', '记录生活', '男装批发 欢迎进店', '男生穿搭分享', '有男朋友勿扰', '已有男友，别来沾边', '男女勿扰，只想安静拍照', '男科医生王某，在线答疑', '男鞋女鞋都有，不要错过',
  '一个热爱篮球的男生', '国男篮加油，别输', '男团舞蹈翻跳 别忘了关注', '儿童男装女装', '勿扰 忙', '商务合作请私信 非诚勿扰', '不接广告，谢绝推销', '教你如何和男生聊天',
  '男宝妈妈的日常', '湖南的美食，别错过', '云南人在北京', '越南的风景 不要错过', '南方人 别来北方', '女生穿搭 欢迎关注', '女装店主 只做精品', '分享美食', '健身教练 男女学员都收',
  '反对女拳，抵制性别对立', '女拳勿扰', '情感主播 男女都可连麦', '男声翻唱', '男士护肤测评', '一个爱笑的女孩子', '独立女性 自由摄影师', '大女主短剧推荐', '暖男一枚 勿扰',
  '帅气男模走秀', '每天进步一点点 不要放弃', '军人 拒绝私聊', '退伍男兵 不要问我在哪当兵', '我是男的，别叫我姐', '猛男健身', '楠楠的小店', '郭楠 摄影师', '渣男语录',
  // 否定、只说某一种人、并列
  '没有丑男人只有懒男人', '嘴脏的男人请取关谢谢', '讨厌坏男人', '不媚男不媚女', '媚女媚男媚宅媚人类',
];

test('不同说法、谐音、拼音、繁体与夹符号都能识别', () => {
  assert.deepEqual(HOSTILE.filter(t => !hit(t)), []);
});

test('正常简介不误判，反对此类言论的人不命中', () => {
  assert.deepEqual(NORMAL.filter(t => hit(t)), []);
});

test('灵敏度越高命中越多；弱信号单独出现不算', () => {
  const all = [...HOSTILE, ...NORMAL];
  const [low, standard, high] = ['low', 'standard', 'high'].map(sensitivity => all.filter(t => hit(t, { sensitivity })).length);
  assert.ok(low < standard && standard < high);
  assert.equal(hit('女性主义者'), false);
  assert.equal(hit('只给女生看', { sensitivity: 'low' }), false);
});

test('作品标题累积判断：单条不算，多条才算，并给出证据', () => {
  const titles = ['今天吃火锅', '男人都是垃圾系列', '普信男又来了', '为什么说婚姻是陷阱，警惕父权'];
  assert.equal(judge({ nickname: '小林', signature: '日常', titles: titles.slice(0, 2) }).hit, false);
  const r = judge({ nickname: '小林', signature: '日常', titles });
  assert.equal(r.hit, true);
  assert.equal(r.matched_posts.length, 3);
  assert.ok(r.matched_posts.every(p => p.matched.length && p.matched.every(m => p.title.includes(m))));
});

test('标题按语境判断：给男性看的内容、蹭流量的标签、跟风标题和否定句不算，同一句话重复多次只算一次', () => {
  const of = (...titles) => judge({ nickname: '小林', signature: '日常', titles }).hit;
  assert.equal(of('男生不收拾一下都不知道自己上限有多高 #男生化妆 #没有丑男人只有懒男人', '男生不收拾一下都不知道自己上限多高 #男生爆改 #没有丑男人只有懒男人', '男生大胆打扮起来 #男生变帅'), false);
  assert.equal(of('冬日暖洋 #美甲 #仅女生可见', '海莉甲 #仅女生可见', '小玉美甲 #仅女生可见'), false);
  assert.equal(of('没有男生会拒绝一件马登', '帅麻了！没有男生会拒绝GTAL'), false);
  assert.equal(of('没见过猥琐男 可以艾特一个我看看吗', '没见过猥琐男，帮忙艾特一个', '没见过猥琐男'), false);
  assert.equal(of('男生千万不要问女生这些问题', '男生不要发这种消息', '男人不要说话太直'), false);
  assert.equal(of('普信男', '普信男', '普信男'), false);
  assert.equal(of('一群普信男跳出来了', '男人都是垃圾', '男的真恶心'), true);
});

test('命中片段取自原文，可用于高亮；补充词支持模糊写法', () => {
  assert.deepEqual(analyze('你好 男.的.勿.扰').matched.filter(m => !'你好 男.的.勿.扰'.includes(m)), []);
  assert.ok(judge({ signature: '拳 击-姐姐' }, { keywords: ['拳击姐'] }).hit);
  assert.deepEqual(wordFinder(['单身猫', '拳击', 'ABC'])('我是单 身-猫，拳x击，a.b c'), ['单 身-猫', 'a.b c']);
  assert.deepEqual(wordFinder(['小猫相册', '苹果'])('小猫——相册 苹小果'), ['小猫——相册'], '两字的词不夹字');
  assert.throws(() => judge({}, { sensitivity: 'x' }), /灵敏度/);
});

test('真实写法中发现的边界：自嘲昵称、同一说法重复出现、生僻字符后的高亮位置', () => {
  assert.equal(judge({ nickname: '普信男', signature: '人人都笑话我' }).hit, false);
  assert.equal(judge({ nickname: '普信男勿扰', signature: '' }).hit, true);
  assert.equal(judge({ nickname: '小林', signature: '普信男真的很多' }).hit, true);
  assert.equal(judge({ nickname: '女本位小说爱好者', signature: '热爱女性主义的大女主小说' }).hit, false);
  assert.equal(judge({ nickname: '女本位', signature: '女本位课程' }).hit, false);
  assert.deepEqual(judge({ signature: '𓎩 谢谢喜欢𐑼 男士止步 🍠 Fan' }).matched, ['男士止步']);
});

test('长文本与大量用户耗时可接受', () => {
  const start = performance.now();
  for (let i = 0; i < 1500; i++) judge({ nickname: '用户' + i, signature: '记录生活，男生女生都欢迎来玩，不要忘记关注我哦。'.repeat(4) });
  assert.ok(performance.now() - start < 3000);
});

test('否定、邀请与词边界不误判；前一句的反对不掩盖后一句', () => {
  for (const s of ['中国男孩', '不讨厌男人', '男生不要忘记关注我', '男生别错过点赞', '从不拒绝男粉', '反对女拳', '我从来没有觉得男人都是垃圾', '没有任何拒绝男生关注的意思', '请不要讨厌男人', '我不认为男人都应该去死']) {
    assert.equal(hit(s), false, s); assert.equal(hit(s, { sensitivity: 'high' }), false, s);
  }
  for (const s of ['反对女拳。男人都是垃圾', '国男真恶心', '讨厌男人', '男生不要关注我']) assert.equal(hit(s), true, s);
});

test('证据优先给出决定命中的标题，并带位置', () => {
  const titles = ['父权', '女本位', '男权', '甲苹果', '乙苹果'];
  const r = judge({ nickname: 'a', signature: '', titles }, { keywords: ['苹果'] });
  assert.equal(r.hit, true);
  assert.deepEqual(r.quotes.slice(0, 2).map(q => [q.text, q.index]), [['甲苹果', 3], ['乙苹果', 4]]);
});

test('重复字符组成的补充词不会卡死', () => {
  const start = performance.now();
  wordFinder(Array.from({ length: 256 }, () => 'a'.repeat(63) + 'b'))('a'.repeat(500));
  assert.ok(performance.now() - start < 3000);
});

test('靠多条标题累加才命中时，列出的标题足以支持结论', () => {
  const titles = ['警惕父权', '不婚不育', '服美役', '冠姓权', '今天吃火锅', '女本位'], r = judge({ nickname: 'a', signature: '', titles });
  assert.equal(r.hit, true);
  assert.ok(r.matched_posts.length > 3); assert.ok(judge({ nickname: 'a', titles: r.matched_posts.map(p => p.title) }).hit);
});

test('夸捧女性单独归类，不算性别对立；表情里的 ♂ 不指男性', () => {
  const titles = ['#女性肌肉力量 #女性力量训练的重要性', '#肌肉才是女生真正的奢侈品 #女性力量'];
  assert.equal(judge({ titles: [...titles, ...titles, ...titles] }).hit, false);
  assert.equal(flatter({ titles }).hit, false, '顺手打的标签不算');
  assert.equal(flatter({ titles: [...Array(4).fill('练背 #女性力量'), ...Array(16).fill('日常')] }).hit, false, '占比低');
  assert.equal(flatter({ titles: Array(20).fill('瑜伽 #女性力量') }).hit, false, '每条都带同一个标签');
  // 过半作品反复用多种说法；正文里夸捧三条
  const found = flatter({ nickname: '健身', signature: '每天训练', titles: [...Array(6).fill('练背 #女性力量'), ...Array(5).fill('练腿 #肌肉才是女生真正的奢侈品'), ...Array(6).fill('日常')] });
  assert.equal(found.hit, true);
  assert.equal(found.quotes.length, 6);
  const spoken = flatter({ titles: ['日常 #女性力量', '每个女生都是公主', '女孩子就该被宠爱', '致敬每一位女性', ...Array(16).fill('日常')] });
  assert.equal(spoken.hit, true);
  assert.deepEqual(spoken.quotes[0].matched, ['女生都是公主'], '正文里的依据排在前面');
  for (const t of ['只宠女粉', '女孩子就该被宠爱', '致敬每一位女性', '女人就是最美的']) assert.deepEqual([flatter({ signature: t }).hit, hit(t)], [true, false], t);
  for (const t of ['', '女生穿搭 欢迎关注', '独立女性 自由摄影师', '女性力量 健身教练', '大女主短剧推荐', '女孩子都爱喝的奶茶', '一个爱笑的女孩子', '力量训练教练']) assert.equal(flatter({ signature: t }).hit, false, t);
  assert.equal(flatter({ titles: Array(20).fill('大女主爽文一口气看到大结局') }).hit, false);
  for (const t of ['🙅🏻‍♂️没有团队', '男性禁食，女性这样吃', '🏃‍♂️ 不要停']) assert.equal(hit(t), false, t);
});
