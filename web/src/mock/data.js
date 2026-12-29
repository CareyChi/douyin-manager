// 虚构数据。昵称、简介、作品全部随机拼出，图片是本地生成的 SVG。

let seed = 20261229;
export function random() {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
}
const int = (n) => Math.floor(random() * n);
const pick = (list) => list[int(list.length)];

const svg = (w, h, body) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${body}</svg>`)}`;
const hsl = (h, s, l) => `hsl(${h % 360} ${s}% ${l}%)`;

const avatars = Array.from({ length: 64 }, (_, i) => {
  const h = i * 47 + int(20);
  const shapes = [
    `<circle cx="${20 + int(56)}" cy="${60 + int(30)}" r="${26 + int(20)}" fill="${hsl(h + 40, 55, 72)}"/><circle cx="${30 + int(36)}" cy="${24 + int(24)}" r="${8 + int(12)}" fill="${hsl(h + 180, 45, 88)}"/>`,
    `<path d="M0 ${50 + int(30)} Q ${30 + int(30)} ${20 + int(30)} 96 ${44 + int(30)} V96 H0z" fill="${hsl(h + 60, 45, 34)}"/><circle cx="${60 + int(20)}" cy="${20 + int(14)}" r="11" fill="${hsl(h + 20, 70, 84)}"/>`,
    `<rect x="${14 + int(20)}" y="${30 + int(14)}" width="${36 + int(20)}" height="60" rx="24" fill="${hsl(h + 200, 40, 78)}"/><circle cx="${36 + int(24)}" cy="${28 + int(10)}" r="17" fill="${hsl(h + 200, 40, 90)}"/>`,
  ];
  return svg(96, 96, `<rect width="96" height="96" fill="${hsl(h, 38, 48 + int(14))}"/>${shapes[i % 3]}`);
});

const covers = Array.from({ length: 56 }, (_, i) => {
  const h = i * 67 + int(30);
  let body = `<rect width="180" height="240" fill="${hsl(h, 34, 30 + int(36))}"/>`;
  const style = i % 4;
  if (style === 0) body += `<circle cx="${50 + int(80)}" cy="${60 + int(50)}" r="${28 + int(30)}" fill="${hsl(h + 30, 70, 76)}"/><path d="M0 ${150 + int(30)} L${60 + int(40)} ${100 + int(30)} L180 ${170 + int(30)} V240 H0z" fill="${hsl(h + 200, 30, 22)}"/>`;
  if (style === 1) for (let k = 0; k < 5; k++) body += `<rect x="${k * 38 - 6}" y="${40 + int(100)}" width="30" height="240" rx="15" fill="${hsl(h + k * 14, 45, 45 + k * 8)}"/>`;
  if (style === 2) body += `<ellipse cx="90" cy="${150 + int(30)}" rx="${60 + int(20)}" ry="${40 + int(20)}" fill="${hsl(h + 160, 40, 82)}"/><ellipse cx="${70 + int(40)}" cy="${130 + int(20)}" rx="34" ry="22" fill="${hsl(h + 20, 66, 56)}"/>`;
  if (style === 3) body += `<path d="M-10 ${60 + int(40)} C 50 ${10 + int(40)}, 110 ${150 + int(40)}, 190 ${80 + int(40)} V250 H-10z" fill="${hsl(h + 40, 50, 62)}"/><path d="M-10 ${150 + int(40)} C 60 ${120 + int(30)}, 120 ${220 + int(20)}, 190 ${160 + int(30)} V250 H-10z" fill="${hsl(h + 90, 38, 36)}"/>`;
  return svg(180, 240, body);
});

const HEAD = ['山间', '雨后', '小林', '阿栀', '北岸', '橘子汽水', '慢半拍', '三点半', '南风', '盐系', '月台', '旧书店', '青柠', '河堤', '木子', '白茶', '鹿鸣', '晴天', '海盐', '薄荷', '阿澈', '松果', '纸飞机', '灯塔', '苏打', '柚子'];
const TAIL = ['日记', '研究所', '的厨房', '同学', '手作', '观察员', '在路上', '', '和猫', '相册', '小铺', '练习生', '放映室', '的周末', '笔记', '散步中'];
const SIGNATURES = ['记录生活里的小事', '拍照、做饭、发呆', '周末更新', '认真吃饭，好好睡觉', '手作爱好者 · 合作请私信', '这里什么都有一点', '山野徒步 | 胶片摄影', '', '', '慢慢来', '新品体验与分享，商务合作看主页'];
// 性别对立言论的不同说法：直说、谐音、夹符号
const BIO_HITS = ['只和姐妹交朋友，男生勿扰', '男的别关注', '拒绝男粉，谢谢', '记录穿搭。男.生.勿.扰', '楠的别关注，见到就移除', '男 の 勿 扰', '普信男退散', '下头男别来沾边', '喜欢在周末去郊外拍照，记录路上遇到的猫和云，偶尔写几句随笔，也分享做饭和收纳的心得，家里养了两盆薄荷和一只不爱理人的猫。另外说明一下，男生勿扰，合作请走私信，看到会尽量回复，回复慢请见谅。'];
const NAME_HITS = ['拒男粉的小林', '男的勿扰'];
const TITLE_HITS = ['男人没一个好东西', '下头男又来了', '普信男真的恶心', '拒*绝*男*粉，说了很多遍'];
/** 示例用户的作品标题，只给一部分用户；键为 sec_uid */
export const userTitles = new Map();
export const DAY = 86400;

export function makeUsers(count, now) {
  return Array.from({ length: count }, (_, i) => {
    const roll = random();
    // 最近更新的分布：本周、本月、三个月内、更久、没有作品、未扫描
    const age = roll < 0.2 ? int(7) : roll < 0.39 ? 7 + int(23) : roll < 0.54 ? 30 + int(60) : roll < 0.74 ? 90 + int(700) : null;
    const zero = roll >= 0.74 && roll < 0.84;
    const checked = roll < 0.84;
    const hitBio = random() < 0.035;
    const long = i % 97 === 5;
    const nickname = long ? '一个名字特别特别长的用户用来检查省略号与换行是否正常工作的账号' : `${pick(HEAD)}${pick(TAIL)}${random() < 0.3 ? int(90) + 10 : ''}`;
    const signature = long ? '这是一段很长的简介。'.repeat(12) : hitBio ? pick(BIO_HITS) : pick(SIGNATURES);
    const canceled = i % 131 === 7;
    const banned = i % 167 === 11;
    // 有的只体现在作品标题里，简介和昵称看不出来
    if (!zero && i % 61 === 3) userTitles.set(`mock-u-${i + 1}`, [TITLE_HITS[i % TITLE_HITS.length], TITLE_HITS[(i + 1) % TITLE_HITS.length], '周末徒步记录']);
    return {
      sec_uid: `mock-u-${i + 1}`,
      uid: String(5000000 + i),
      nickname: canceled ? '账号已注销' : i % 113 === 8 ? NAME_HITS[i % NAME_HITS.length] : nickname,
      avatar: i % 211 === 3 ? '' : avatars[(i * 7) % avatars.length],
      signature,
      aweme_count: !checked ? null : zero ? 0 : 1 + int(300),
      follower_count: random() < 0.04 ? 20000 + int(900000) : int(3000),
      verify: i % 29 === 4 ? '虚构认证机构' : '',
      enterprise: i % 29 === 4,
      commerce: i % 41 === 9,
      secret: i % 19 === 2,
      canceled,
      banned,
      muted: i % 149 === 13,
      mutual: random() < 0.22,
      follower_status: random() < 0.3 ? 1 : 0,
      whitelisted: i % 89 === 1,
      last_post_at: age === null ? null : now - age * DAY - int(DAY),
      checked_at: checked ? now - int(DAY) : null,
    };
  });
}

const TITLES = ['傍晚的河堤', '第一次做可颂', '雨天的便利店', '周末徒步记录', '阳台上的番茄熟了', '旧相机修好了', '凌晨四点的菜市场', '给书架换个位置', '猫不肯下来', '海边的风很大', '一锅番茄牛腩', '城市屋顶看云', '练了三个月的字', '搬家前最后一晚', ''];

export function makeItems(start, count, now, { own = false, spanDays = 400 } = {}) {
  return Array.from({ length: count }, (_, i) => {
    const id = start + i;
    const invalid = !own && i % 37 === 11;
    // 作者少一些便于筛选；不同作者可能重名
    const author = 1 + int(80);
    return {
      aweme_id: String(id),
      type: i % 6 === 0 ? 68 : 0,
      title: i % 53 === 9 ? '一个很长的标题，'.repeat(10) : pick(TITLES),
      cover: covers[(id * 13) % covers.length],
      author_sec_uid: own ? 'mock-self' : `mock-u-${author}`,
      author_name: own ? '示例账号' : `${HEAD[(author % 40) % HEAD.length]}${TAIL[(author % 40) % TAIL.length]}`,
      created_at: now - Math.floor((i / count) * spanDays * DAY) - int(DAY),
      duration: 4000 + int(120000),
      stats: { play_count: Math.floor(random() ** 3 * 90000), digg_count: int(5000), comment_count: int(300), collect_count: int(200) },
      visibility: own ? (i % 7 === 3 ? 'private' : i % 11 === 5 ? 'friends' : 'public') : null,
      invalid,
      folder_id: null,
    };
  });
}

export const mockAvatar = (i) => avatars[i % avatars.length];
export const mockCover = (i) => covers[i % covers.length];
