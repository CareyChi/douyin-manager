// 词库匹配不占用渲染线程；仅接收当前账号的本地预览字段，不发网络请求。
import { flatter, judge, temper, wordFinder } from '../../../server/stance.js';

self.onmessage = ({ data: { people, sensitivity, words, customWords } }) => {
  const bio = [], flattery = [], tempers = [], keyword = [];
  const options = { sensitivity, find: wordFinder(words) };
  const custom = customWords.length ? wordFinder(customWords) : null;
  for (const [id, nickname, signature] of people) {
    if (judge({ nickname, signature }, options).hit) bio.push(id);
    else if (flatter({ nickname, signature }).hit) flattery.push(id);
    if (temper(signature).hit) tempers.push(id);
    if (custom && (custom(nickname).length || custom(signature).length)) keyword.push(id);
  }
  self.postMessage({ bio, flattery, temper: tempers, keyword });
};
