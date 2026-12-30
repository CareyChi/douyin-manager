<script setup>
// 第一步：逐条勾选条件，参数直接在句子里改。
import { computed, nextTick, ref } from 'vue';
import { Check, ChevronDown, Clock, ScanSearch, X } from '@lucide/vue';
import SegmentedControl from './SegmentedControl.vue';
import UiButton from './UiButton.vue';
import UiSwitch from './UiSwitch.vue';
import { conditionColor, previewIncomplete, wordError, wordListError } from './cleanState.js';
import { formatDuration, formatNumber } from '../format.js';

const props = defineProps({
  /** 可直接修改：{conditions, mode, days, minFollowers, minWorks, protectMutual, customKeywords, sensitivity, scanPosts} */
  draft: { type: Object, required: true },
  /** 性别对立言论的补充词，可为空 */
  words: { type: Array, required: true },
  wordsChanged: Boolean,
  /** 每个条件按本地资料符合的人数 */
  counts: { type: Object, required: true },
  /** 当前组合下按本地资料符合的人数 */
  matched: { type: Number, default: 0 },
  mutualCount: Number,
  whitelistCount: Number,
  /** {requests, seconds}，均为 [最少, 最多] */
  estimate: Object,
  /** 关注正在同步时：{read, total}，可以等同步完自动扫描，也可以先扫描已读到的人 */
  reading: Object,
  busy: Boolean,
  /** 已有扫描在进行，新的会排队 */
  queued: Boolean,
  /** 正在改一个已经开始的扫描的条件 */
  revising: Boolean,
  previewPending: Boolean,
  previewError: String,
});
const emit = defineEmits(['start', 'words', 'reset-words']);
/** 扫描完不审核，直接取关 */
const direct = defineModel('direct', { type: Boolean });
/** 取关后取消收藏这些人的作品 */
const uncollect = defineModel('uncollect', { type: Boolean });

/** 句子由文字与参数拼成 */
const ROWS = [
  { key: 'canceled', parts: ['账号已经注销'] },
  { key: 'muted', parts: ['禁言中'] },
  { key: 'restricted', parts: ['禁止关注'] },
  { key: 'banned', parts: ['账号被封禁'] },
  { key: 'private', parts: ['私密账户'] },
  { key: 'zero', parts: ['主页无作品'] },
  { key: 'inactive', parts: ['超过', { param: 'days', label: '未更新天数' }, '天没有更新'] },
  { key: 'bio', parts: ['有性别对立或排斥男性的言论'] },
  { key: 'flattery', parts: ['夸捧、迎合女性的言论'] },
  { key: 'temper', parts: ['简介臭脾气'], tag: '玻璃心、脾气差等' },
  { key: 'business', parts: ['企业或营销号'] },
  { key: 'fewWorks', parts: ['作品少于', { param: 'minWorks', label: '作品数下限' }, '个'] },
  { key: 'lowFollowers', parts: ['粉丝少于', { param: 'minFollowers', label: '粉丝数下限' }, '人'] },
  { key: 'keyword', parts: ['昵称或简介含指定关键词'] },
  { key: 'notFollowingBack', parts: ['没有回关我'] },
];

const SENSITIVITY = [
  { value: 'low', label: '只找明显的' },
  { value: 'standard', label: '标准' },
  { value: 'high', label: '尽量多找' },
];

const root = ref(null);
const editing = ref(false);
const entry = ref({ bio: '', keyword: '' });
const errors = ref({ bio: '', keyword: '' });

const has = (key) => props.draft.conditions.includes(key);
const invalid = computed(() => ({ bio: props.words.filter(wordError), keyword: props.draft.customKeywords.filter(wordError) }));
const problem = computed(() => {
  if (!props.draft.conditions.length) return '请选择条件';
  if (has('keyword') && !props.draft.customKeywords.length) return '请添加关键词';
  if (has('bio') && wordListError(props.words)) return wordListError(props.words);
  if (has('keyword') && wordListError(props.draft.customKeywords)) return wordListError(props.draft.customKeywords);
  return '';
});

const range = ([least, most], format) => {
  const [a, b] = [format(least), format(most)];
  return a === b ? a : `${a}–${b}`;
};

function toggle(key) {
  const list = props.draft.conditions;
  props.draft.conditions = has(key) ? list.filter((k) => k !== key) : [...list, key];
  if (key === 'keyword' && has(key) && !props.draft.customKeywords.length) {
    nextTick(() => root.value.querySelector('[data-entry="keyword"]')?.focus());
  }
}

function setNumber(param, event) {
  const n = Math.floor(event.target.valueAsNumber);
  if (Number.isFinite(n) && n >= 0) props.draft[param] = n;
  event.target.value = props.draft[param];
}

const listOf = (key) => (key === 'bio' ? props.words : props.draft.customKeywords);
function write(key, list) {
  if (key === 'bio') emit('words', list);
  else props.draft.customKeywords = list;
}

function add(key) {
  const word = entry.value[key].trim();
  if (!word) return;
  errors.value[key] = listOf(key).includes(word) ? '' : wordListError([...listOf(key), word]);
  if (errors.value[key]) return;
  if (!listOf(key).includes(word)) write(key, [...listOf(key), word]);
  entry.value[key] = '';
}

const drop = (key, word) => write(key, listOf(key).filter((w) => w !== word));
// 有无效词条时直接展开，方便移除
const editorShown = (key) => (key === 'bio' ? editing.value || (has('bio') && invalid.value.bio.length > 0) : key === 'keyword' && has('keyword'));
const atLeast = (key) => previewIncomplete(key, props.draft);
/** 勾选的条件里有扫描后才能确定的 */
const partial = computed(() => props.draft.conditions.some(atLeast));
</script>

<template>
  <div ref="root" class="setup">
    <header>
      <h2>{{ revising ? '改清理条件' : '清理哪些人' }}</h2>
      <SegmentedControl v-model="draft.mode" label="条件组合方式" :options="[{ value: 'any', label: '满足任一' }, { value: 'all', label: '同时满足' }]" />
    </header>

    <ul class="conditions">
      <li v-for="row in ROWS" :key="row.key" :class="{ on: has(row.key) }">
        <div class="row">
          <button type="button" class="box" role="checkbox" :aria-checked="has(row.key)" :aria-label="row.parts.map((p) => (typeof p === 'string' ? p : draft[p.param])).join('')" @click="toggle(row.key)">
            <Check v-if="has(row.key)" :size="14" aria-hidden="true" />
          </button>
          <div class="sentence" @click="toggle(row.key)">
            <span class="phrase swipe" :class="{ 'is-on': has(row.key) }">
              <template v-for="(part, i) in row.parts" :key="i">
                <span v-if="typeof part === 'string'">{{ part }}</span>
                <input
                  v-else
                  class="param"
                  type="number"
                  min="0"
                  :value="draft[part.param]"
                  :style="{ width: `${String(draft[part.param]).length + 1.2}ch` }"
                  :aria-label="part.label"
                  @click.stop
                  @input="$event.target.style.width = `${$event.target.value.length + 1.2}ch`"
                  @change="setNumber(part.param, $event)"
                  @keydown.enter="$event.target.blur()"
                />
              </template>
            </span>
            <span v-if="row.tag" class="tag">{{ row.tag }}</span>
            <button v-if="row.key === 'bio'" type="button" class="library" :aria-expanded="editing" @click.stop="editing = !editing">
              补充词 {{ words.length }}
              <ChevronDown :size="14" :class="{ up: editing }" aria-hidden="true" />
            </button>
          </div>
          <span class="count" :title="`本地资料中${atLeast(row.key) ? '至少' : ''}符合 ${counts[row.key]} 人`">
            <i v-if="has(row.key)" class="tint" :style="{ background: conditionColor(row.key) }" aria-hidden="true" />
            <span v-if="atLeast(row.key)" class="least">至少</span>{{ previewPending && ['bio', 'flattery', 'temper', 'keyword'].includes(row.key) ? '…' : formatNumber(counts[row.key]) }}
          </span>
        </div>

        <div v-if="row.key === 'bio' && has('bio')" class="options rise">
          <SegmentedControl v-model="draft.sensitivity" label="灵敏度" :options="SENSITIVITY" />
          <UiSwitch v-model="draft.scanPosts">也看近期作品标题<span class="aux">（更慢）</span></UiSwitch>
        </div>

        <div v-if="editorShown(row.key)" class="words rise">
          <span v-for="word in listOf(row.key)" :key="word" class="word" :class="{ bad: invalid[row.key].includes(word) }" :title="wordError(word) || undefined">
            {{ word }}
            <button type="button" :aria-label="`移除 ${word}`" @click="drop(row.key, word)"><X :size="12" aria-hidden="true" /></button>
          </span>
          <input
            v-model="entry[row.key]"
            type="text"
            :data-entry="row.key"
            placeholder="添加关键词"
            aria-label="添加关键词"
            @keydown.enter.prevent="add(row.key)"
            @blur="add(row.key)"
            @input="errors[row.key] = ''"
          />
          <button v-if="row.key === 'bio' && wordsChanged" type="button" class="reset" @click="emit('reset-words')">恢复默认</button>
          <p v-if="errors[row.key] || invalid[row.key].length" class="error" role="alert">{{ errors[row.key] || `无效词条：${invalid[row.key].join('、')}` }}</p>
        </div>
      </li>
    </ul>

    <div class="keep">
      <div class="line">
        <UiSwitch v-model="draft.protectMutual">保留互相关注的人</UiSwitch>
        <span class="count">{{ formatNumber(mutualCount) }}</span>
      </div>
      <div v-if="!revising" class="line">
        <UiSwitch v-model="direct">扫描完直接取关</UiSwitch>
      </div>
      <div v-if="!revising" class="line">
        <UiSwitch v-model="draft.alts">同步取关小号</UiSwitch>
      </div>
      <div v-if="!revising" class="line">
        <UiSwitch v-model="uncollect">同时取消收藏作品</UiSwitch>
      </div>
      <div class="line muted">
        <span>白名单里的人始终保留</span>
        <span class="count">{{ formatNumber(whitelistCount) }}</span>
      </div>
    </div>

    <footer>
      <p class="summary" aria-live="polite">
        <span v-if="reading && !revising" class="aux reading">关注还在同步，已读到 {{ formatNumber(reading.read) }}<template v-if="reading.total"> / {{ formatNumber(reading.total) }}</template> 人</span>
        <template v-if="problem">{{ problem }}</template>
        <template v-else-if="previewError">{{ previewError }}</template>
        <template v-else-if="previewPending">正在计算本地预览</template>
        <template v-else-if="revising">已查的人用已有资料重新判断，缺资料的重新读取</template>
        <template v-else>
          本地资料已符合{{ partial ? '至少' : '' }} <strong>{{ formatNumber(matched) }}</strong> 人<span v-if="partial" class="aux"> · 扫描后确定</span><template v-if="estimate"
            ><br /><span class="aux"><span class="unbroken">约 {{ range(estimate.requests, formatNumber) }} 次读取（仅计列表、资料和作品）</span> · <span class="unbroken">{{ range(estimate.seconds, formatDuration) }}</span></span></template
          >
        </template>
      </p>
      <div class="go">
        <UiButton v-if="revising" variant="solid" :icon="Check" :loading="busy" :disabled="Boolean(problem)" @click="emit('start', false)">应用</UiButton>
        <UiButton v-if="reading && !revising" variant="solid" :icon="Clock" :loading="busy" :disabled="Boolean(problem)" @click="emit('start', true)">同步完自动扫描</UiButton>
        <UiButton v-if="!revising" :variant="reading ? 'soft' : 'solid'" :icon="ScanSearch" :loading="busy" :disabled="Boolean(problem) || reading?.read === 0" @click="emit('start', false)">{{ queued ? '加入排队' : reading ? '先扫描已读到的' : '开始扫描' }}</UiButton>
      </div>
    </footer>
  </div>
</template>

<style scoped>
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s4);
  margin-bottom: var(--s3);
}
h2 {
  font-size: var(--fs-head);
}
.row,
.line {
  display: flex;
  align-items: center;
  gap: var(--s3);
  min-height: 38px;
}
.box {
  display: grid;
  flex: none;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  box-shadow: inset 0 0 0 1.5px var(--text-2);
}
.on .box {
  background: var(--text);
  color: var(--bg);
  box-shadow: none;
}
.sentence {
  display: flex;
  flex: 1;
  align-items: center;
  gap: var(--s2);
  min-width: 0;
  cursor: pointer;
  font-size: var(--fs-lead);
}
.phrase {
  padding: 1px var(--s2);
  margin-left: calc(-1 * var(--s2));
  white-space: nowrap;
}
.on .phrase {
  font-weight: 700;
}
.param {
  appearance: textfield;
  box-sizing: content-box;
  min-width: 2ch;
  padding: 0 !important;
  margin: 0 var(--s1);
  border: 0 !important;
  border-bottom: 2px solid var(--text) !important;
  border-radius: 0 !important;
  background: transparent !important;
  color: var(--text);
  font-weight: 800;
  text-align: center;
}
.param::-webkit-inner-spin-button {
  appearance: none;
}
.tag {
  flex: none;
  padding: 0 6px;
  border: 1px dashed var(--text-2);
  border-radius: var(--r-cover);
  color: var(--text-2);
  font-size: var(--fs-aux);
}
.library {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 2px;
  padding: 0 var(--s1);
  border-radius: var(--r-cover);
  color: var(--text-2);
  font-size: var(--fs-aux);
}
.library:hover {
  color: var(--text);
}
.library svg {
  transition: transform var(--t-swipe) var(--ease);
}
.library .up {
  transform: rotate(180deg);
}
.count {
  flex: none;
  min-width: 40px;
  margin-left: auto;
  color: var(--text-2);
  text-align: right;
}
.on .count {
  color: var(--text);
  font-weight: 800;
}
/* 区间较长时只在分隔点换行 */
.unbroken {
  display: inline-block;
}
.least {
  margin-right: 2px;
  font-size: var(--fs-aux);
  font-weight: 400;
}
.options {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s2) var(--s4);
  padding: var(--s1) 0 var(--s2) 30px;
}
.words {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--s2);
  padding: var(--s1) 0 var(--s3) 30px;
}
.word {
  display: inline-flex;
  align-items: center;
  gap: var(--s1);
  max-width: 100%;
  padding: 3px var(--s1) 3px var(--s2);
  border-radius: var(--r-control);
  background: var(--surface);
  overflow-wrap: anywhere;
}
.word.bad {
  background: var(--danger-soft);
  color: var(--danger);
}
.word button {
  display: grid;
  flex: none;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  color: var(--text-2);
}
.word button:hover {
  background: var(--hover);
  color: var(--text);
}
.words input {
  width: 160px;
  padding: 3px var(--s2);
}
.reset {
  color: var(--text-2);
  font-size: var(--fs-aux);
  text-decoration: underline;
}
.error {
  flex-basis: 100%;
  color: var(--danger);
  font-size: var(--fs-aux);
}
.keep {
  margin-top: var(--s3);
  padding-top: var(--s2);
  border-top: 1px solid var(--line);
}
footer {
  position: sticky;
  bottom: 96px;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s4);
  margin-top: var(--s3);
  padding: var(--s3) 0;
  border-top: 1px solid var(--line);
  background: var(--bg);
}
/* 栏下方到控制条之间不露出后面的内容 */
footer::after {
  content: '';
  position: absolute;
  top: 100%;
  right: 0;
  left: 0;
  height: 96px;
  background: var(--bg);
}
.reading {
  display: block;
}
.summary {
  min-width: 0;
}
.summary strong {
  font-size: var(--fs-head);
}
.go {
  display: grid;
  flex: none;
  gap: var(--s2);
}
.go > :first-child {
  height: 44px;
  padding: 0 var(--s5);
  font-size: var(--fs-lead);
}
/* 矮窗口收紧行距，保护开关不用滚动就能看到 */
@media (max-height: 820px) {
  .row,
  .line {
    min-height: 31px;
  }
  header {
    margin-bottom: var(--s2);
  }
  .keep {
    margin-top: var(--s1);
    padding-top: var(--s1);
  }
  footer {
    bottom: 92px;
    margin-top: var(--s1);
    padding: var(--s2) 0;
  }
}
</style>
