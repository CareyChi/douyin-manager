// 词库匹配不占用渲染线程；仅接收当前账号的本地预览字段，不发网络请求。
import { flatter, judge, wordFinder } from '../../../server/stance.js';

self.onmessage = ({ data: { people, sensitivity, words, customWords } }) => {
  const bio = [], flattery = [], keyword = [];
  const options = { sensitivity, find: wordFinder(words) };
  const custom = customWords.length ? wordFinder(customWords) : null;
  for (const [id, nickname, signature] of people) {
    if (judge({ nickname, signature }, options).hit) bio.push(id);
    else if (flatter({ nickname, signature }).hit) flattery.push(id);
    if (custom && (custom(nickname).length || custom(signature).length)) keyword.push(id);
  }
  self.postMessage({ bio, flattery, keyword });
};
